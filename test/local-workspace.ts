import { expect, test as base } from "@playwright/test";
import { readD1Migrations } from "@cloudflare/vitest-plugin";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { handleApi } from "../worker/api";
import { resolveAccount } from "../worker/accounts";
import { HttpError } from "../worker/security";
import type { Env, MailJob } from "../worker/types";
import { captureUploads } from "./browser-uploads";

type Workspace = { db: D1Database; bucket: R2Bucket; jobs: MailJob[]; signIn(login: string): void };

// Connect the browser to the real API handlers, migrations and disposable
// storage. The Worker entry point and Access checks have their own Vitest
// suite. No account, private installation config or network provider is used.
export const test = base.extend<{ workspace: Workspace }>({
  workspace: [async ({ context, page, baseURL }, use) => {
    const mf = new Miniflare(convertV4MiniflareOptions({
      script: "export default {}", modules: true, cf: false, compatibilityDate: "2026-11-30",
      d1Databases: ["MAIL_DB"], r2Buckets: ["MAIL_BUCKET"],
    }));
    const errors: string[] = [];
    try {
      const db = await mf.getD1Database("MAIL_DB") as unknown as D1Database;
      const bucket = await mf.getR2Bucket("MAIL_BUCKET") as unknown as R2Bucket;
      for (const { queries } of await readD1Migrations("./migrations")) {
        await db.batch(queries.map((sql) => db.prepare(sql)));
      }
      const jobs: MailJob[] = [];
      const runtime: Env = {
        MAIL_DB: db, MAIL_BUCKET: bucket,
        MAIL_QUEUE: { async send(job: MailJob) { jobs.push(job); } } as unknown as Queue<MailJob>,
        EMAIL: { async send() { throw new Error("Unexpected delivery attempt"); } },
        ASSETS: { async fetch() { throw new Error("Unexpected asset request"); } } as unknown as Fetcher,
        APP_ORIGIN: new URL(baseURL!).origin, FORWARD_TO: "", ACCESS_AUD: "", ACCESS_TEAM_DOMAIN: "",
        OWNER_EMAIL: "owner@example.net", MAILBOX_ADDRESSES: "me@example.com,team@example.org",
        MEMBER_ADDRESSES: "alice@example.com,bob@example.com",
        SENDING_ENABLED: "true", DAILY_SEND_LIMIT: "100",
      };
      let login = runtime.OWNER_EMAIL;
      await captureUploads(page);
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("crash", () => errors.push("Browser page crashed"));
      await context.route(/^https?:\/\//, async (route) => {
        const source = route.request();
        const url = new URL(source.url());
        if (url.origin !== new URL(baseURL!).origin) {
          errors.push(`Unexpected external request to ${url.origin}`);
          return route.abort();
        }
        if (!url.pathname.startsWith("/api/")) return route.continue();
        const bytes = source.postDataBuffer();
        // Node's reconstructed request has no workerd stream-length metadata.
        // Use the bounded upload path here. Vitest covers native streams.
        const headers = new Headers(source.headers());
        headers.delete("Content-Length");
        const request = new Request(url, {
          method: source.method(), headers,
          body: bytes ? new Uint8Array(bytes) : undefined,
        });
        try {
          const account = await resolveAccount(runtime, login, "test-issuer", `test-${login}`);
          const response = await handleApi(request, runtime, account);
          await route.fulfill({
            status: response.status, headers: Object.fromEntries(response.headers),
            body: Buffer.from(await response.arrayBuffer()),
          });
        } catch (error) {
          if (!(error instanceof HttpError)) throw error;
          await route.fulfill({ status: error.status, json: { error: error.message } });
        }
      });
      await use({ db, bucket, jobs, signIn(value) { login = value; } });
    } finally {
      await context.unrouteAll({ behavior: "wait" });
      await mf.dispose();
    }
    expect(errors).toEqual([]);
  }, { auto: true }],
});

export { expect };
