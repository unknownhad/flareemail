import { chromium, expect } from "@playwright/test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSetupServer } from "../installer/server.mjs";
import { projectRoot } from "../installer/paths.mjs";
import { inspectPublicFile, inspectText } from "./scan-public.mjs";

// This is a documentation fixture, not a Cloudflare client. Control-plane
// writes and CLI commands fail even if a screenshot step clicks the wrong button.
const accountId = "a".repeat(32);
const api = async (path, method = "GET") => {
  if (method !== "GET") throw new Error("Documentation fixtures cannot change Cloudflare resources.");
  const url = new URL(path, "https://example.invalid");
  if (url.pathname === "/accounts") return [{ id: accountId, name: "Example account" }];
  if (url.pathname === `/accounts/${accountId}`) return { id: accountId };
  if (url.pathname === "/zones") return [{ id: "b".repeat(32), name: "example.com" }];
  if (url.pathname.endsWith("/email/routing/addresses")) return [{ email: "owner@example.net", verified: true }];
  if (url.pathname.endsWith("/r2/buckets")) return { buckets: [] };
  if (["/workers/scripts", "/workers/domains", "/d1/database", "/queues"].some((suffix) => url.pathname.endsWith(suffix))) return [];
  throw new Error("Unexpected documentation fixture endpoint.");
};
const noCommand = async () => { throw new Error("Documentation fixtures cannot run Cloudflare commands."); };
const auth = {
  mode: "", oauth: { status: "idle" },
  async useToken() { this.mode = "token"; },
  async getToken() { throw new Error("No real credentials are available to documentation fixtures."); },
  clear() { this.mode = ""; },
};

const home = await mkdtemp(join(tmpdir(), "emailflare-docs-"));
const destination = join(projectRoot, "docs/screenshots");
await mkdir(destination, { recursive: true });
const app = await createSetupServer({ port: 0, home, auth, api, command: noCommand, fetcher: noCommand });
let browser;
try {
  browser = await chromium.launch(process.platform === "win32" ? { channel: "msedge" } : {});
  const context = await browser.newContext({ viewport: { width: 1120, height: 900 }, deviceScaleFactor: 1, locale: "en-US", serviceWorkers: "block" });
  const errors = [];
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === app.origin) return route.continue();
    errors.push("A non-local browser request was blocked.");
    return route.abort();
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  const screenshot = async (target, name) => {
    await expect(page.locator("#token")).toHaveValue("");
    await expect(page.locator("#error")).toBeHidden();
    await target.locator("h2").click();
    await page.mouse.move(0, 0);
    const text = await target.evaluate((el) => [el.innerText, ...Array.from(el.querySelectorAll("input,textarea"), (field) => field.value)].join("\n"));
    expect(inspectText(text)).toEqual([]);
    const bytes = await target.screenshot({ path: join(destination, name), animations: "disabled", scale: "css", caret: "hide" });
    expect(inspectPublicFile(`docs/screenshots/${name}`, bytes)).toEqual([]);
  };

  await page.goto(app.launchURL);
  await page.getByText("Or use a scoped API token", { exact: true }).click();
  await screenshot(page.locator('[aria-labelledby="connect-heading"]'), "setup-01-connect.png");

  // The input is ignored by the fixture and cleared by the real installer UI.
  await page.getByLabel("Cloudflare API token", { exact: true }).fill(`synthetic-${"x".repeat(40)}`);
  await page.getByRole("button", { name: "Connect token", exact: true }).click();
  await page.locator("#auth-state").filter({ hasText: "Connected" }).waitFor();
  await page.getByRole("button", { name: "Load Cloudflare accounts" }).click();
  await page.getByRole("button", { name: "Example account", exact: true }).click();
  await page.locator("#name").fill("emailflare-demo");
  await page.locator("#hostname").fill("inbox.example.com");
  await page.locator("#ownerEmail").fill("owner@example.net");
  await page.locator("#addresses").fill("me@example.com\ntest@example.com");
  await page.locator("#memberAddresses").fill("jordan@example.com, maya@example.com, design@example.com");
  await page.locator("#forwardTo").fill("owner@example.net");
  await page.locator("#teamDomain").fill("https://example-team.cloudflareaccess.com");
  await page.locator("#audience").fill("exampleaudiencetag123456789");
  await screenshot(page.locator('[aria-labelledby="configure-heading"]'), "setup-02-settings.png");

  await page.getByRole("button", { name: "Preview installation", exact: false }).click();
  await page.locator("#preview-card").waitFor({ state: "visible" });
  await page.locator("#accessConfirmed").check();
  await page.locator("#install-confirm").fill("INSTALL emailflare-demo");
  await screenshot(page.locator("#preview-card"), "setup-03-review.png");

  // Do not deploy or connect routes: show the controls the owner uses afterwards.
  await page.locator("#mail-instance").fill("emailflare-demo");
  await page.locator("#route-addresses").fill("test@example.com");
  await screenshot(page.locator("section.card").filter({ has: page.getByRole("heading", { name: "Connect receiving addresses" }) }), "setup-04-verify.png");
  if (errors.length) throw new Error("The documentation fixture produced browser errors.");
  console.log("Captured four setup screenshots with synthetic data. No Cloudflare resources were accessed or changed.");
} finally {
  await browser?.close();
  auth.clear();
  await new Promise((resolve) => app.server.close(resolve));
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
