import { env as bindings } from "cloudflare:workers";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { createMimeMessage } from "mimetext";
import worker from "../worker/index";
import { authenticate, checkOrigin, downloadHeaders, readLimited, secureResponse } from "../worker/security";
import { enforceSendLimit, ingestEmail, receiveEmail, sendQueued } from "../worker/mail";
import { mailboxAddresses, normalizeEmail, searchQuery, validateSend } from "../worker/validation";
import type { Env, MailJob, MessageRow } from "../worker/types";
import { driveLimit, drivePartSize, singleUploadLimit } from "../shared/drive";
import { MAX_INLINE_IMAGE_BYTES } from "../shared/images";
import { PNG_BASE64, PNG_DATA_URL, pngBytes } from "./image-fixture";

const env = bindings as unknown as Env & { TEST_MIGRATIONS: D1Migration[] };

let keys: Awaited<ReturnType<typeof generateKeyPair>>;
let localKeys: ReturnType<typeof createLocalJWKSet>;
let token: string;
const queued: MailJob[] = [];
const send = vi.fn(async () => ({ messageId: "<provider-test@example.net>" }));
const testEnv = () => ({
  ...env,
  MAIL_QUEUE: { send: vi.fn(async (job: MailJob) => { queued.push(job); }) } as unknown as Queue<MailJob>,
  EMAIL: { send },
  ASSETS: { fetch: async () => new Response("PRIVATE APP", { headers: { "Content-Type": "text/html" } }) } as unknown as Fetcher,
});

async function signed(email = env.OWNER_EMAIL, overrides: Record<string, unknown> = {}, expiration = "1h") {
  return new SignJWT({ email, ...overrides })
    .setProtectedHeader({ alg: "RS256", kid: "test-key" })
    .setIssuer(env.ACCESS_TEAM_DOMAIN).setAudience(env.ACCESS_AUD)
    .setSubject(String(overrides.sub ?? "test-owner-id")).setIssuedAt().setExpirationTime(expiration).sign(keys.privateKey);
}

function request(path: string, init: RequestInit = {}, auth = token) {
  const headers = new Headers(init.headers);
  if (auth) headers.set("Cf-Access-Jwt-Assertion", auth);
  if (init.method && init.method !== "GET" && !headers.has("Origin")) headers.set("Origin", env.APP_ORIGIN);
  return new Request(`${env.APP_ORIGIN}${path}`, { ...init, headers });
}
function asJson(method: string, body: unknown): RequestInit {
  return { method, body: JSON.stringify(body), headers: { "Content-Type": "application/json" } };
}
const payload = { from: "me@example.com", to: ["recipient@example.net"], cc: [], bcc: [], subject: "A test conversation", text: "Hello from my private mailbox. searchablemango" };

function sendRequest(key: string, override: Record<string, unknown> = {}, withFile = false, auth = token) {
  const form = new FormData();
  form.append("message", JSON.stringify({ ...payload, ...override }));
  if (withFile) form.append("attachment", new File(["private attachment"], "notes.txt", { type: "text/plain" }));
  return request("/api/send", { method: "POST", headers: { "Idempotency-Key": key }, body: form }, auth);
}
function inbound(to = "me@example.com", raw?: string, attachmentFilename = "proof.txt", subject = "Inbound searchablepineapple") {
  const mime = createMimeMessage();
  mime.setSender({ name: "A real sender", addr: "sender@example.net" });
  mime.setTo(to);
  mime.setSubject(subject);
  mime.addMessage({ contentType: "text/plain", data: "A private message body." });
  mime.addMessage({ contentType: "text/html", data: '<p>Hello</p><img src="https://tracker.example/pixel"><script>alert(1)</script>' });
  mime.addAttachment({ filename: attachmentFilename, contentType: "text/plain", encoding: "base64", data: btoa("attachment proof") });
  const text = raw || mime.asRaw();
  return {
    from: "sender@example.net", to,
    raw: new Response(text).body!, rawSize: new TextEncoder().encode(text).length,
    headers: new Headers({ subject }),
    setReject: vi.fn(), forward: vi.fn(async () => undefined),
  } as unknown as ForwardableEmailMessage & { setReject: ReturnType<typeof vi.fn>; forward: ReturnType<typeof vi.fn> };
}

beforeAll(async () => {
  keys = await generateKeyPair("RS256", { extractable: true });
  const jwk = { ...await exportJWK(keys.publicKey), kid: "test-key", alg: "RS256", use: "sig" };
  localKeys = createLocalJWKSet({ keys: [jwk] });
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== `${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`) throw new Error("External network access is disabled in tests.");
    return Response.json({ keys: [jwk] });
  }));
  token = await signed();
  await applyD1Migrations(env.MAIL_DB, env.TEST_MIGRATIONS);
});
beforeEach(async () => {
  queued.length = 0;
  send.mockReset();
  send.mockResolvedValue({ messageId: "<provider-test@example.net>" });
  await env.MAIL_DB.batch(["attachments", "messages", "drafts", "rate_limits", "spam_rules", "calendar_events", "drive_files", "drive_cleanup"].map((table) => env.MAIL_DB.prepare(`DELETE FROM ${table}`)));
});

describe("authentication and privacy boundaries", () => {
  it("locks every page, API and download when Access is unconfigured", async () => {
    for (const path of ["/", "/favicon.svg", "/assets/app.js", "/api/session", "/api/messages/aaaaaaaa/raw"]) {
      const response = await worker.fetch(request(path), { ...testEnv(), ACCESS_AUD: "" });
      expect(response.status).toBe(503);
      expect(response.headers.get("Cache-Control")).toContain("no-store");
    }
  });
  it("does not trust an email header or unsigned claims", async () => {
    const response = await worker.fetch(request("/api/messages", {
      headers: { "Cf-Access-Authenticated-User-Email": env.OWNER_EMAIL },
    }, ""), testEnv());
    expect(response.status).toBe(401);
    await expect(authenticate(request("/", {}, "a.b.c"), testEnv(), localKeys)).rejects.toMatchObject({ status: 403 });
  });
  it("accepts a valid signed owner identity", async () => {
    expect(await authenticate(request("/"), testEnv(), localKeys)).toMatchObject({ id: "owner", login: env.OWNER_EMAIL });
    const response = await worker.fetch(request("/api/session"), testEnv());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ owner: env.OWNER_EMAIL, addresses: ["me@example.com", "support@example.com"] });
  });
  it("accepts a valid 24-hour session but never extends an expired token", async () => {
    const dayToken = await signed(env.OWNER_EMAIL, {}, "24h");
    expect(await authenticate(request("/", {}, dayToken), testEnv(), localKeys)).toMatchObject({ id: "owner", login: env.OWNER_EMAIL });
    const expired = await signed(env.OWNER_EMAIL, {}, "-1s");
    await expect(authenticate(request("/", {}, expired), testEnv(), localKeys)).rejects.toMatchObject({ status: 403 });
  });
  it("rejects valid tokens belonging to someone else", async () => {
    await expect(authenticate(request("/", {}, await signed("intruder@example.com")), testEnv(), localKeys)).rejects.toMatchObject({ status: 403 });
  });
  it("rejects wrong audience, expiry and issuer", async () => {
    for (const [claim, value] of [["aud", "different-audience"], ["iss", "https://evil.example"], ["exp", 1]] as const) {
      const invalid = await new SignJWT({ email: env.OWNER_EMAIL, sub: "owner", iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 1000, aud: env.ACCESS_AUD, iss: env.ACCESS_TEAM_DOMAIN, [claim]: value })
        .setProtectedHeader({ alg: "RS256", kid: "test-key" }).sign(keys.privateKey);
      await expect(authenticate(request("/", {}, invalid), testEnv(), localKeys)).rejects.toMatchObject({ status: 403 });
    }
  });
  it("rejects a signed identity without an expiry claim", async () => {
    const invalid = await new SignJWT({ email: env.OWNER_EMAIL })
      .setProtectedHeader({ alg: "RS256", kid: "test-key" })
      .setIssuer(env.ACCESS_TEAM_DOMAIN).setAudience(env.ACCESS_AUD).setSubject("owner").setIssuedAt().sign(keys.privateKey);
    await expect(authenticate(request("/", {}, invalid), testEnv(), localKeys)).rejects.toMatchObject({ status: 403 });
  });
  it("blocks alternate hostnames and cross-origin mutations", () => {
    expect(() => checkOrigin(new Request("https://bypass.workers.dev/api/session"), env)).toThrow();
    expect(() => checkOrigin(new Request(`${env.APP_ORIGIN}/api/send`, { method: "POST", headers: { Origin: "https://evil.example" } }), env)).toThrow();
    expect(() => checkOrigin(new Request(`${env.APP_ORIGIN}/api/send`, { method: "POST" }), env)).toThrow();
  });
  it("applies no-store, isolation and download safety headers", () => {
    const response = secureResponse(new Response("private"));
    expect(response.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    expect(response.headers.get("Content-Security-Policy")).toContain("img-src 'self' data: https:");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    const headers = downloadHeaders('evil"\r\n<script>.html');
    expect(headers["Content-Type"]).toBe("application/octet-stream");
    expect(headers["Content-Disposition"]).not.toMatch(/[\r\n]/);
  });
  it("keeps attacker-controlled Unicode filenames safe at the truncation boundary", () => {
    const headers = downloadHeaders(`${"a".repeat(179)}😀.txt`);
    expect(headers["Content-Disposition"]).toContain("%F0%9F%98%80");
    expect(() => downloadHeaders("\ud800")).not.toThrow();
    expect(headers["Content-Disposition"].length).toBeLessThan(2400);
  });
  it("limits streaming bodies even without Content-Length", async () => {
    await expect(readLimited(new Response("123456").body, 5)).rejects.toMatchObject({ status: 413 });
  });
});

describe("validation", () => {
  it("permits configured From addresses across domains, but never arbitrary aliases on those domains", () => {
    const multi = ["me@example.com", "contact@second.example"];
    expect(validateSend({ ...payload, from: "contact@second.example" }, multi).from).toBe("contact@second.example");
    expect(() => validateSend({ ...payload, from: "unlisted@second.example" }, multi)).toThrow();
  });
  it("allows only configured senders and rejects header injection", () => {
    const allowed = mailboxAddresses(env);
    expect(() => validateSend({ ...payload, from: "someone@example.org" }, allowed)).toThrow();
    expect(() => validateSend({ ...payload, subject: "hello\r\nBcc: evil@example.org" }, allowed)).toThrow();
    expect(() => normalizeEmail("Name <user@example.com>")).toThrow();
    expect(() => validateSend({ ...payload, cc: payload.to }, allowed)).toThrow();
    expect(validateSend(payload, allowed).from).toBe("me@example.com");
  });
  it("treats search terms as literals, not SQL or FTS operators", () => {
    expect(searchQuery('hello OR "world"')).toBe('"hello"* AND "OR"* AND """world"""*');
  });
});

describe("spam rules", () => {
  it("creates, lists, disables and deletes owner-only rules", async () => {
    const created = await worker.fetch(request("/api/spam/rules", asJson("POST", {
      field: "sender", operator: "equals", pattern: "sender@example.net", action: "spam",
    })), testEnv());
    expect(created.status).toBe(201);
    const rule = (await created.json() as { rule: { id: string; enabled: boolean } }).rule;
    expect(rule.enabled).toBe(true);

    const listed = await worker.fetch(request("/api/spam/rules"), testEnv());
    expect((await listed.json() as { rules: unknown[] }).rules).toHaveLength(1);
    const disabled = await worker.fetch(request(`/api/spam/rules/${rule.id}`, asJson("PATCH", { enabled: false })), testEnv());
    expect(disabled.status).toBe(200);
    const removed = await worker.fetch(request(`/api/spam/rules/${rule.id}`, { method: "DELETE" }), testEnv());
    expect(removed.status).toBe(200);
    expect((await (await worker.fetch(request("/api/spam/rules"), testEnv())).json() as { rules: unknown[] }).rules)
      .toHaveLength(0);
  });

  it("moves matching senders to Spam before they reach the inbox", async () => {
    const created = await worker.fetch(request("/api/spam/rules", asJson("POST", {
      field: "sender", operator: "equals", pattern: "sender@example.net", action: "spam",
    })), testEnv());
    expect(created.status).toBe(201);
    const message = inbound();
    await receiveEmail(message, testEnv());
    const row = await env.MAIL_DB.prepare("SELECT folder,spam_reason,spam_rule_id FROM messages").first();
    expect(row).toMatchObject({ folder: "spam", spam_reason: "Matched spam rule" });
    expect(row?.spam_rule_id).toBe((await created.json() as { rule: { id: string } }).rule.id);
    expect(queued).toHaveLength(1);
  });

  it("rejects matching subjects and never archives or forwards them", async () => {
    const created = await worker.fetch(request("/api/spam/rules", asJson("POST", {
      field: "subject", operator: "contains", pattern: "blocked offer", action: "reject",
    })), testEnv());
    expect(created.status).toBe(201);
    const message = inbound("me@example.com", undefined, "proof.txt", "A blocked offer");
    await receiveEmail(message, testEnv());
    expect(message.setReject).toHaveBeenCalledWith("Rejected by an owner-configured spam rule.");
    expect(message.forward).not.toHaveBeenCalled();
    expect(queued).toHaveLength(0);
    expect(await env.MAIL_DB.prepare("SELECT COUNT(*) AS n FROM messages").first<{ n: number }>())
      .toEqual({ n: 0 });
  });

  it("only evaluates IP rules when a trusted runtime source IP is supplied", async () => {
    await worker.fetch(request("/api/spam/rules", asJson("POST", {
      field: "source_ip", operator: "equals", pattern: "203.0.113.10", action: "reject",
    })), testEnv());
    const message = inbound() as ForwardableEmailMessage & { setReject: ReturnType<typeof vi.fn>; sourceIp?: string };
    message.sourceIp = "203.0.113.10";
    await receiveEmail(message, testEnv());
    expect(message.setReject).toHaveBeenCalled();
    expect(queued).toHaveLength(0);
  });
});

describe("inbound storage and reading", () => {
  it("keeps scoped totals correct through delivery, opening, bulk moves, restores and deletes", async () => {
    const app = testEnv();
    const stats = async (scope = "") => (await worker.fetch(request(`/api/stats${scope}`), app)).json();
    for (const [address, raw] of [["me@example.com", "a"], ["me@example.com", "b"], ["support@example.com", "a"], ["me@example.com", "a"]]) {
      await receiveEmail(inbound(address, raw), app);
    }
    expect(await stats()).toMatchObject({ folders: [{ folder: "inbox", total: 3, unread: 3 }] });
    const ids = queued.slice(0, 2).map((job) => job.id);
    await worker.fetch(request(`/api/messages/${ids[0]}/open`, asJson("POST", {})), app);
    expect(await stats("?mailbox=me%40example.com")).toMatchObject({ folders: [{ folder: "inbox", total: 2, unread: 1 }] });
    const update = (changes: object) => worker.fetch(request("/api/messages/bulk", asJson("POST", { ids, changes })), app);
    expect((await update({ unread: false, folder: "archive" })).status).toBe(200);
    expect(await stats()).toMatchObject({ folders: [{ folder: "archive", total: 2, unread: 0 }, { folder: "inbox", total: 1, unread: 1 }] });
    await update({ folder: "inbox", unread: true });
    await update({ folder: "inbox", unread: true });
    expect(await stats()).toMatchObject({ folders: [{ folder: "inbox", total: 3, unread: 3 }] });
    await env.MAIL_DB.prepare("DELETE FROM messages WHERE mailbox = ?").bind("me@example.com").run();
    expect(await stats("?mailbox=me%40example.com")).toMatchObject({ folders: [] });
  });
  it("combines unread and attachment filters with scoped search before pagination", async () => {
    const app = testEnv();
    const insert = env.MAIL_DB.prepare(`INSERT INTO messages
      (id,mailbox,direction,folder,status,subject,received_at,unread,attachment_count)
      VALUES (?,?,'inbound','inbox','ready','Quarterly report',?,?,?)`);
    await env.MAIL_DB.batch([
      insert.bind("report-target", "me@example.com", 1, 1, 2),
      insert.bind("report-other", "support@example.com", 2, 1, 1),
      insert.bind("report-read", "me@example.com", 3, 0, 1),
      ...Array.from({ length: 51 }, (_, i) => insert.bind(`report-${i}`, "me@example.com", i + 4, 1, 0)),
    ]);
    const response = await worker.fetch(request("/api/messages?folder=all&q=quarter&mailbox=me%40example.com&unread=1&attachments=1"), app);
    expect(await response.json()).toMatchObject({ messages: [{ id: "report-target" }], hasMore: false });
  });
  it("scopes messages, unread counts and drafts to configured domains", async () => {
    const multi = { ...testEnv(), MAILBOX_ADDRESSES: `${env.MAILBOX_ADDRESSES},contact@second.example,team@second.example` };
    for (const address of ["me@example.com", "contact@second.example", "team@second.example"]) await receiveEmail(inbound(address), multi);
    await worker.fetch(request("/api/drafts/domain-draft-001", asJson("PUT", { ...payload, from: "me@example.com", to: [] })), multi);
    await worker.fetch(request("/api/drafts/domain-draft-002", asJson("PUT", { ...payload, from: "contact@second.example", to: [] })), multi);
    const list = await worker.fetch(request("/api/messages?domain=second.example"), multi);
    expect((await list.json() as { messages: { mailbox: string }[] }).messages.map((message) => message.mailbox).sort())
      .toEqual(["contact@second.example", "team@second.example"]);
    const stats = await worker.fetch(request("/api/stats?domain=second.example"), multi);
    expect(await stats.json()).toMatchObject({ folders: [{ folder: "inbox", total: 2, unread: 2 }], drafts: 1 });
    const drafts = await worker.fetch(request("/api/drafts?domain=second.example"), multi);
    expect((await drafts.json() as { drafts: { from: string }[] }).drafts.map((draft) => draft.from)).toEqual(["contact@second.example"]);
    const filtered = await worker.fetch(request("/api/messages?domain=second.example&mailbox=team%40second.example"), multi);
    expect((await filtered.json() as { messages: unknown[] }).messages).toHaveLength(1);
    for (const endpoint of ["/api/messages", "/api/stats", "/api/drafts"]) {
      expect((await worker.fetch(request(`${endpoint}?domain=unconfigured.example`), multi)).status).toBe(400);
      expect((await worker.fetch(request(`${endpoint}?domain=second.example&mailbox=me%40example.com`), multi)).status).toBe(400);
    }
  });
  it("serves authenticated CID images as bounded raster data without marking mail read", async () => {
    const mime = createMimeMessage();
    mime.setSender("sender@example.net");
    mime.setTo("me@example.com");
    mime.setSubject("An attached inline logo");
    mime.addMessage({ contentType: "text/html", data: '<p>Hello</p><img src="cid:logo@example.net">' });
    mime.addAttachment({
      filename: "logo.png", contentType: "image/png", encoding: "base64", data: PNG_BASE64,
      inline: true, headers: { "Content-ID": "logo@example.net" },
    });
    await receiveEmail(inbound("me@example.com", mime.asRaw()), testEnv());
    const id = queued[0].id;
    await ingestEmail(id, testEnv());
    const detail = await worker.fetch(request(`/api/messages/${id}`), testEnv());
    const image = (await detail.json() as { attachments: { id: string; content_id: string }[] }).attachments[0];
    expect(image.content_id).toContain("logo@example.net");
    const path = `/api/messages/${id}/inline/${image.id}`;
    const preview = await worker.fetch(request(path), testEnv());
    expect(preview.status).toBe(200);
    expect(preview.headers.get("Cache-Control")).toContain("no-store");
    expect(await preview.json()).toEqual({ dataUrl: PNG_DATA_URL, width: 4, height: 4 });
    expect((await worker.fetch(request(path, {}, ""), testEnv())).status).toBe(401);
    await receiveEmail(inbound("support@example.com"), testEnv());
    const other = queued[1].id;
    expect((await worker.fetch(request(`/api/messages/${other}/inline/${image.id}`), testEnv())).status).toBe(404);
    expect(await env.MAIL_DB.prepare("SELECT unread FROM messages WHERE id=?").bind(id).first()).toEqual({ unread: 1 });
    expect(pngBytes()).toHaveLength(75);
  });
  it("refuses active or oversized inline attachments and leaves originals downloadable", async () => {
    await receiveEmail(inbound(), testEnv());
    const id = queued[0].id;
    await ingestEmail(id, testEnv());
    const attachment = await env.MAIL_DB.prepare("SELECT id,object_key FROM attachments WHERE message_id=?").bind(id)
      .first<{ id: string; object_key: string }>();
    const path = `/api/messages/${id}/inline/${attachment!.id}`;
    expect((await worker.fetch(request(path), testEnv())).status).toBe(415);
    await env.MAIL_DB.prepare("UPDATE attachments SET content_id='logo@example.net',content_type='image/png' WHERE id=?").bind(attachment!.id).run();
    await env.MAIL_BUCKET.put(attachment!.object_key, '<svg onload="alert(1)"></svg>');
    expect((await worker.fetch(request(path), testEnv())).status).toBe(415);
    await env.MAIL_DB.prepare("UPDATE attachments SET size=? WHERE id=?").bind(MAX_INLINE_IMAGE_BYTES + 1, attachment!.id).run();
    expect((await worker.fetch(request(path), testEnv())).status).toBe(413);
    await env.MAIL_DB.prepare("UPDATE attachments SET size=1 WHERE id=?").bind(attachment!.id).run();
    await env.MAIL_BUCKET.put(attachment!.object_key, new Uint8Array(MAX_INLINE_IMAGE_BYTES + 1));
    expect((await worker.fetch(request(path), testEnv())).status).toBe(413);
    expect((await worker.fetch(request(`/api/messages/${id}/raw`), testEnv())).status).toBe(200);
  });
  it("stores and filters another domain's configured mailbox while retaining the owner Gmail copy", async () => {
    const multi = { ...testEnv(), MAILBOX_ADDRESSES: `${env.MAILBOX_ADDRESSES},contact@second.example` };
    const message = inbound("contact@second.example");
    await receiveEmail(message, multi);
    expect(message.forward).toHaveBeenCalledWith("owner@example.net");
    await ingestEmail(queued[0].id, multi);
    const matching = await worker.fetch(request("/api/messages?folder=inbox&mailbox=contact%40second.example"), multi);
    expect((await matching.json() as { messages: { mailbox: string }[] }).messages)
      .toMatchObject([{ mailbox: "contact@second.example" }]);
    const other = await worker.fetch(request("/api/messages?folder=inbox&mailbox=me%40example.com"), multi);
    expect((await other.json() as { messages: unknown[] }).messages).toHaveLength(0);
  });
  it("archives MIME, processes attachments and preserves Gmail forwarding", async () => {
    const message = inbound();
    await receiveEmail(message, testEnv());
    expect(message.forward).toHaveBeenCalledWith("owner@example.net");
    expect(queued).toHaveLength(1);
    await ingestEmail(queued[0].id, testEnv());
    const list = await worker.fetch(request("/api/messages?folder=inbox&q=searchablepineapple"), testEnv());
    const data = await list.json() as { messages: MessageRow[] };
    expect(data.messages).toHaveLength(1);
    const id = data.messages[0].id;
    const detail = await worker.fetch(request(`/api/messages/${id}`), testEnv());
    const body = await detail.json() as { body: { text: string }; attachments: { id: string }[] };
    expect(body.body.text).toContain("private message");
    expect(body.attachments).toHaveLength(1);
    const download = await worker.fetch(request(`/api/messages/${id}/attachments/${body.attachments[0].id}`), testEnv());
    expect(new TextDecoder().decode(await download.arrayBuffer())).toBe("attachment proof");
    expect(download.headers.get("Content-Disposition")).toContain("attachment;");
    const raw = await worker.fetch(request(`/api/messages/${id}/raw`), testEnv());
    expect(new TextDecoder().decode(await raw.arrayBuffer())).toContain("MIME-Version");
  });
  it("marks an unread message read when its detail is opened", async () => {
    await receiveEmail(inbound(), testEnv());
    const id = queued[0].id;
    await ingestEmail(id, testEnv());
    expect(await env.MAIL_DB.prepare("SELECT unread FROM messages WHERE id=?").bind(id).first())
      .toEqual({ unread: 1 });

    const preview = await worker.fetch(request(`/api/messages/${id}`), testEnv());
    expect((await preview.json() as { unread: number }).unread).toBe(1);
    const detail = await worker.fetch(request(`/api/messages/${id}/open`, asJson("POST", {})), testEnv());
    expect(detail.status).toBe(200);
    expect((await detail.json() as { unread: number }).unread).toBe(0);
    expect(await env.MAIL_DB.prepare("SELECT unread FROM messages WHERE id=?").bind(id).first())
      .toEqual({ unread: 0 });
  });
  it("does not allow cross-origin or unauthenticated open and bulk actions", async () => {
    await receiveEmail(inbound(), testEnv());
    const id = queued[0].id;
    for (const [path, body] of [
      [`/api/messages/${id}/open`, {}],
      ["/api/messages/bulk", { ids: [id], changes: { unread: false } }],
    ] as const) {
      expect((await worker.fetch(request(path, {
        ...asJson("POST", body), headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
      }), testEnv())).status).toBe(403);
      expect((await worker.fetch(request(path, asJson("POST", body), ""), testEnv())).status).toBe(401);
    }
    expect(await env.MAIL_DB.prepare("SELECT unread FROM messages WHERE id=?").bind(id).first()).toEqual({ unread: 1 });
  });
  it("updates up to 50 selected messages without deleting original mail or attachments", async () => {
    await receiveEmail(inbound(), testEnv());
    await receiveEmail(inbound("support@example.com"), testEnv());
    const ids = queued.map((job) => job.id);
    for (const id of ids) await ingestEmail(id, testEnv());
    for (const changes of [{ unread: false }, { unread: true }, { folder: "spam" }, { folder: "trash" }]) {
      const response = await worker.fetch(request("/api/messages/bulk", asJson("POST", { ids, changes })), testEnv());
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true, updated: 2 });
    }
    const { results } = await env.MAIL_DB.prepare("SELECT folder,unread FROM messages").all();
    expect(results).toEqual([{ folder: "trash", unread: 1 }, { folder: "trash", unread: 1 }]);
    for (const id of ids) expect((await worker.fetch(request(`/api/messages/${id}/raw`), testEnv())).status).toBe(200);
    expect(await env.MAIL_DB.prepare("SELECT COUNT(*) AS total FROM attachments").first()).toEqual({ total: 2 });
  });
  it("rejects empty, duplicate, oversized or invalid bulk selections and changes", async () => {
    await receiveEmail(inbound(), testEnv());
    const id = queued[0].id;
    const invalid = [
      null, [], {}, { ids: [], changes: { unread: false } }, { ids: [id, id], changes: { unread: false } },
      { ids: Array.from({ length: 51 }, (_, index) => `message-${index}`), changes: { unread: false } },
      { ids: ["bad-id"], changes: { unread: false } }, { ids: [id], changes: { folder: "deleted" } },
      { ids: [id], changes: { unread: 0 } }, { ids: [id], changes: {} },
      { ids: [id], changes: null }, { ids: [id], changes: { raw_key: "anything" } },
      { ids: [id], changes: { unread: false }, all: true },
    ];
    for (const body of invalid) {
      expect((await worker.fetch(request("/api/messages/bulk", asJson("POST", body)), testEnv())).status).toBe(400);
    }
    expect(await env.MAIL_DB.prepare("SELECT folder,unread FROM messages").first()).toEqual({ folder: "inbox", unread: 1 });
  });
  it("does not partly update a selection containing a missing message", async () => {
    await receiveEmail(inbound(), testEnv());
    const id = queued[0].id;
    const response = await worker.fetch(request("/api/messages/bulk", asJson("POST", {
      ids: [id, "missing-message-001"], changes: { folder: "trash" },
    })), testEnv());
    expect(response.status).toBe(404);
    expect(await env.MAIL_DB.prepare("SELECT folder FROM messages WHERE id=?").bind(id).first()).toEqual({ folder: "inbox" });
  });
  it("accepts the full 50-message bulk bound in one database update", async () => {
    const ids = Array.from({ length: 50 }, (_, index) => `bulk-message-${String(index).padStart(3, "0")}`);
    await env.MAIL_DB.batch(ids.map((id) => env.MAIL_DB.prepare(
      "INSERT INTO messages (id,mailbox,direction,folder,status,received_at) VALUES (?,'me@example.com','inbound','inbox','pending',1)",
    ).bind(id)));
    expect((await worker.fetch(request("/api/messages/bulk", asJson("POST", { ids, changes: { unread: false } })), testEnv())).status).toBe(200);
    expect(await env.MAIL_DB.prepare("SELECT SUM(unread) AS unread,COUNT(*) AS total FROM messages").first()).toEqual({ unread: 0, total: 50 });
  });
  it("downloads an inbound attachment with a Unicode filename at the safe truncation boundary", async () => {
    await receiveEmail(inbound("me@example.com", undefined, `${"a".repeat(179)}😀.txt`), testEnv());
    await ingestEmail(queued[0].id, testEnv());
    const detail = await worker.fetch(request(`/api/messages/${queued[0].id}`), testEnv());
    const attachment = (await detail.json() as { attachments: { id: string }[] }).attachments[0];
    const download = await worker.fetch(request(`/api/messages/${queued[0].id}/attachments/${attachment.id}`), testEnv());
    expect(download.status).toBe(200);
    expect(download.headers.get("Content-Disposition")).toContain("%F0%9F%98%80");
    expect(new TextDecoder().decode(await download.arrayBuffer())).toBe("attachment proof");
  });
  it("rejects unknown aliases rather than capturing another person's mail", async () => {
    const message = inbound("family@example.com");
    await receiveEmail(message, testEnv());
    expect(message.setReject).toHaveBeenCalled();
    expect(message.forward).not.toHaveBeenCalled();
    expect(queued).toHaveLength(0);
  });
  it("deduplicates identical deliveries but not different content using the same Message-ID", async () => {
    const raw = "From: sender@example.net\r\nTo: me@example.com\r\nMessage-ID: <same@example.net>\r\nSubject: first\r\n\r\nbody";
    await receiveEmail(inbound("me@example.com", raw), testEnv());
    await receiveEmail(inbound("me@example.com", raw), testEnv());
    await receiveEmail(inbound("me@example.com", raw.replace("body", "different body")), testEnv());
    const count = await env.MAIL_DB.prepare("SELECT COUNT(*) AS n FROM messages").first<{ n: number }>();
    expect(count?.n).toBe(2);
  });
  it("falls back to synchronous indexing when the queue is unavailable", async () => {
    const failEnv = { ...testEnv(), MAIL_QUEUE: { send: async () => { throw new Error("queue unavailable"); } } as unknown as Queue<MailJob> };
    await receiveEmail(inbound(), failEnv);
    expect(await env.MAIL_DB.prepare("SELECT status FROM messages LIMIT 1").first()).toMatchObject({ status: "ready" });
  });
  it("retains the original when a MIME part-count limit rejects a multipart bomb", async () => {
    const boundary = "many-parts";
    const parts = Array.from({ length: 4096 }, (_, index) =>
      `--${boundary}\r\n\r\npart-${index}\r\n`).join("");
    const raw = [
      "From: sender@example.net",
      "To: me@example.com",
      "Subject: bounded multipart",
      "MIME-Version: 1.0",
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      "",
      parts,
      `--${boundary}--`,
      "",
    ].join("\r\n");
    await receiveEmail(inbound("me@example.com", raw), testEnv());
    const id = queued[0].id;
    await expect(ingestEmail(id, testEnv())).rejects.toThrow(/Maximum MIME part count/);
    expect(await env.MAIL_DB.prepare("SELECT status,error_code FROM messages WHERE id=?").bind(id).first())
      .toEqual({ status: "parse_error", error_code: "MIME_PARSE_FAILED" });
    expect((await worker.fetch(request(`/api/messages/${id}/raw`), testEnv())).status).toBe(200);
  });
  it("supports archive, star, unread and trash without deleting original content", async () => {
    await receiveEmail(inbound(), testEnv());
    const id = queued[0].id;
    await ingestEmail(id, testEnv());
    const response = await worker.fetch(request(`/api/messages/${id}`, asJson("PATCH", { folder: "archive", starred: true, unread: false })), testEnv());
    expect(response.status).toBe(200);
    expect(await env.MAIL_DB.prepare("SELECT folder,starred,unread FROM messages WHERE id=?").bind(id).first()).toEqual({ folder: "archive", starred: 1, unread: 0 });
    expect((await worker.fetch(request(`/api/messages/${id}/raw`), testEnv())).status).toBe(200);
  });
});

describe("workspace and private Drive", () => {
  const path = "/api/drive/files";
  let id: string;
  let file: string;
  beforeEach(() => {
    id = crypto.randomUUID();
    file = `${path}/${id}`;
  });
  const contents = async (response: Response) => new TextDecoder().decode(await response.arrayBuffer());
  const put = (name = "résumé.txt", body = "Hello", version = 0, at = file) => worker.fetch(request(at, {
    method: "PUT", body, headers: { "Content-Type": "application/octet-stream", "X-Flare-Name": encodeURIComponent(name), "X-Flare-Version": `${version}` },
  }), testEnv());
  const get = (url: string) => worker.fetch(request(url), testEnv());
  const patch = (fields: Record<string, unknown>) => worker.fetch(request(file, asJson("PATCH", fields)), testEnv());
  const remove = (version: number) => worker.fetch(request(file, asJson("DELETE", { version })), testEnv());

  it("protects every service, engine asset, file and download and isolates the editor", async () => {
    for (const url of ["/calls", "/drive", "/office", "/office/edit", "/office/edit?desktop=1", "/assets/office-engine.worker-example.js", "/office-engine/soffice.js", "/office-engine/soffice.wasm.0.bin", path, file, `${file}/download`, `${file}/upload`, `${file}/complete`]) {
      expect((await worker.fetch(request(url, {}, ""), testEnv())).status).toBe(401);
      expect((await worker.fetch(request(url, {}, await signed("other@example.com")), testEnv())).status).toBe(403);
      const response = await get(url);
      const editor = ["/office/edit?desktop=1", "/office-engine/soffice.js"].includes(url);
      if (url === "/office/edit") expect(response.headers.get("Content-Security-Policy")).toContain("img-src 'self' data: blob:;");
      expect(response.headers.get("Content-Security-Policy")?.includes("'wasm-unsafe-eval'")).toBe(editor);
      expect(response.headers.get("Content-Security-Policy")).not.toContain("'unsafe-eval'");
      expect(response.headers.get("Cross-Origin-Embedder-Policy")).toBe(editor ? "require-corp" : null);
      expect(response.headers.get("Permissions-Policy")).toContain("camera=(), microphone=()");
    }
    const cross = request(file, { method: "PUT", headers: { Origin: "https://other.example" } });
    expect((await worker.fetch(cross, testEnv())).status).toBe(403);
  });
  it("combines Drive file kinds with case-insensitive search and stable sorting", async () => {
    await put("Report.DOCX", "Document");
    await put("Annual report.rtf", "small", 0, `${path}/${crypto.randomUUID()}`);
    await put("Report.csv", "Name,Value", 0, `${path}/${crypto.randomUUID()}`);
    await put("Report.png", "Image", 0, `${path}/${crypto.randomUUID()}`);
    const list = async (query: string) => (await (await get(`${path}?${query}`)).json<{ files: { name: string }[] }>()).files.map(({ name }) => name);
    expect(await list("view=office&sort=name&q=REPORT")).toEqual(["Annual report.rtf", "Report.csv", "Report.DOCX"]);
    expect(await list("kind=documents&sort=size")).toEqual(["Report.DOCX", "Annual report.rtf"]);
    expect(await list("kind=spreadsheets")).toEqual(["Report.csv"]);
    expect((await get(`${path}?sort=other`)).status).toBe(400);
    expect((await get(`${path}?kind=other`)).status).toBe(400);
  });
  it("round-trips bytes, excludes R2 keys from metadata and checks revisions", async () => {
    const created = await put();
    expect(created.status).toBe(201);
    const data = await created.json<{ file: Record<string, unknown> }>();
    expect(data.file).toMatchObject({ name: "résumé.txt", size: 5, id, version: 1, trashed: false, starred: false });
    expect(data.file).not.toHaveProperty("object_key");
    expect(await (await get(file)).json()).toEqual(data);
    const download = await get(`${file}/download?version=1`);
    expect(download.headers.get("Content-Type")).toBe("application/octet-stream");
    expect(download.headers.get("Content-Disposition")).toContain("attachment;");
    expect(download.headers.get("Cache-Control")).toContain("no-store");
    expect(await contents(download)).toBe("Hello");
    expect((await put("replaced.md", "New content", 1)).status).toBe(200);
    expect((await put("conflict.txt", "Stale", 1)).status).toBe(409);
    expect((await put()).status).toBe(409);
    expect((await get(`${file}/download?version=1`)).status).toBe(409);
    expect(await contents(await get(`${file}/download`))).toBe("New content");
    expect((await env.MAIL_BUCKET.list({ prefix: `drive/${id}/` })).objects.length).toBe(1);
    expect(send).not.toHaveBeenCalled();
  });
  const startUpload = async (size: number, version = 0) => {
    const headers = {
      "X-Flare-Name": "video.mp4", "X-Flare-Size": String(size), "X-Flare-Version": String(version),
    };
    const response = await worker.fetch(request(`${file}/upload`, { method: "POST", headers }), testEnv());
    expect(response.status).toBe(201);
    const result = await response.json<{ nonce: string; uploadId: string }>();
    expect(result).not.toHaveProperty("key");
    return { ...headers, "X-Flare-Nonce": result.nonce, "X-Flare-Upload": result.uploadId };
  };
  const part = (headers: Record<string, string>, number: number, body: Uint8Array<ArrayBuffer>) =>
    worker.fetch(request(`${file}/upload?part=${number}`, {
      method: "PUT", body, headers: { ...headers, "Content-Type": "application/octet-stream" },
    }), testEnv());
  const complete = (headers: Record<string, string>, etags: string[]) => worker.fetch(request(`${file}/complete`, {
    method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(etags),
  }), testEnv());
  const abort = (headers: Record<string, string>) =>
    worker.fetch(request(`${file}/upload`, { method: "DELETE", headers }), testEnv());
  const range = (value: string, etag?: string) => worker.fetch(request(`${file}/download?version=1`, {
    headers: { Range: value, ...(etag && { "If-Range": etag }) },
  }), testEnv());

  it("publishes only complete multipart uploads and streams exact ranges across part boundaries", async () => {
    const size = 2 * drivePartSize + 5;
    const headers = await startUpload(size);
    const tags: string[] = [];
    const sendPart = async (number: number, bytes: Uint8Array<ArrayBuffer>) => {
      const result = await part(headers, number, bytes);
      expect(result.status).toBe(200);
      tags[number - 1] = (await result.json<{ etag: string }>()).etag;
    };
    const bytes = new Uint8Array(drivePartSize);
    await sendPart(1, bytes.fill(11));
    await sendPart(2, bytes.fill(22));
    expect((await get(file)).status).toBe(404);
    expect((await complete(headers, tags)).status).toBe(400);
    await sendPart(3, new Uint8Array(5).fill(33));
    const done = await complete(headers, tags);
    expect(done.status).toBe(201);
    expect(await done.json()).toMatchObject({ file: { id, size, name: "video.mp4", version: 1 } });
    const first = await range(`bytes=${drivePartSize - 1}-${drivePartSize + 1}`);
    expect(first.status).toBe(206);
    expect(first.headers.get("Content-Range")).toBe(`bytes ${drivePartSize - 1}-${drivePartSize + 1}/${size}`);
    expect([...new Uint8Array(await first.arrayBuffer())]).toEqual([11, 22, 22]);
    const last = await range("bytes=-6", first.headers.get("ETag")!);
    expect([...new Uint8Array(await last.arrayBuffer())]).toEqual([22, 33, 33, 33, 33, 33]);
    const full = await get(`${file}/download`);
    expect(full.headers.get("Accept-Ranges")).toBe("bytes");
    const reader = full.body!.getReader();
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
    }
    expect(received).toBe(size);
    expect((await env.MAIL_BUCKET.list({ prefix: `drive/${id}/` })).objects).toHaveLength(1);
  });
  it("enforces upload geometry, authenticated origin, cancellation and the 10 GiB upper bound", async () => {
    expect(driveLimit).toBe(10 * 1024 ** 3);
    const start = { method: "POST", headers: { "X-Flare-Name": "image.bin", "X-Flare-Version": "0", "X-Flare-Size": String(driveLimit + 1) } };
    const url = `${file}/upload`;
    expect((await worker.fetch(request(url, start, ""), testEnv())).status).toBe(401);
    expect((await worker.fetch(request(url, { ...start, headers: { ...start.headers, Origin: "https://other.example" } }), testEnv())).status).toBe(403);
    expect((await worker.fetch(request(url, start), testEnv())).status).toBe(413);
    const max = await startUpload(driveLimit);
    expect((await abort(max)).status).toBe(200);
    const headers = await startUpload(2 * drivePartSize + 1);
    for (const index of [0, 1, 2, 4, 1.5]) expect((await part(headers, index, new Uint8Array(1))).status).toBe(400);
    expect((await part(headers, 3, new Uint8Array(2))).status).toBe(413);
    expect((await part({ ...headers, "X-Flare-Nonce": "../mail" }, 3, new Uint8Array(1))).status).toBe(400);
    expect((await complete(headers, ["first", "second", ""])).status).toBe(400);
    expect((await part(headers, 3, new Uint8Array(1))).status).toBe(200);
    expect((await abort(headers)).status).toBe(200);
    expect((await part(headers, 3, new Uint8Array(1))).status).toBe(409);
    expect((await get(file)).status).toBe(404);
    expect((await env.MAIL_BUCKET.list({ prefix: `drive/${id}/` })).objects).toHaveLength(0);
  });
  it("binds multipart uploads to their original details and preserves a concurrent edit", async () => {
    await put();
    const headers = await startUpload(2 * drivePartSize + 1, 1);
    expect((await part({ ...headers, "X-Flare-Name": "something-else.mp4" }, 3, new Uint8Array(1))).status).toBe(409);
    const tags = [];
    for (const n of [1, 2, 3]) {
      const uploaded = await part(headers, n, new Uint8Array(n === 3 ? 1 : drivePartSize));
      tags.push((await uploaded.json<{ etag: string }>()).etag);
    }
    await put("new.txt", "Keep this version", 1);
    expect((await complete(headers, tags)).status).toBe(409);
    expect(await contents(await get(`${file}/download`))).toBe("Keep this version");
    expect((await env.MAIL_BUCKET.list({ prefix: `drive/${id}/` })).objects).toHaveLength(1);
  });
  it("handles the complete 10 GiB manifest and stores sizes above 32 bits", async () => {
    const headers = await startUpload(driveLimit);
    const tags = Array.from({ length: driveLimit / drivePartSize }, (_, i) => `${i}`.padStart(256, "x"));
    const finish = vi.fn(async (parts: R2UploadedPart[]) => {
      expect(parts).toHaveLength(1280);
      expect(parts.at(-1)).toEqual({ partNumber: 1280, etag: tags.at(-1) });
    });
    const bucket = {
      resumeMultipartUpload: (key: string) => ({
        complete: async (parts: R2UploadedPart[]) => {
          await finish(parts);
          return { key, size: driveLimit };
        },
      }),
    } as unknown as R2Bucket;
    const result = await worker.fetch(request(`${file}/complete`, {
      method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(tags),
    }), { ...testEnv(), MAIL_BUCKET: bucket });
    expect(result.status).toBe(201);
    expect(finish).toHaveBeenCalledOnce();
    expect(await (await get(file)).json()).toMatchObject({ file: { size: driveLimit } });
    await abort(headers);
  });
  it("handles suffix, open, invalid and stale download ranges", async () => {
    await put();
    expect(await contents(await range("bytes=1-"))).toBe("ello");
    expect(await contents(await range("bytes=3-99"))).toBe("lo");
    expect(await contents(await range("bytes=1-2", '"old"'))).toBe("Hello");
    for (const spec of ["bytes=3-2", "bytes=5-", "bytes=-0", "bytes=1-2,4-4", "bytes=-"]) {
      const response = await range(spec);
      expect(response.status).toBe(416);
      expect(response.headers.get("Content-Range")).toBe("bytes */5");
    }
  });
  it("filters, renames, stars, restores and only purges from Trash", async () => {
    await put();
    await put("photo.png", "other", 0, `${path}/${crypto.randomUUID()}`);
    expect(await (await get(`${path}?view=office`)).json()).toMatchObject({ files: [{ id }] });
    expect((await patch({ version: 1, name: "Sample.txt" })).status).toBe(200);
    expect((await patch({ version: 1, starred: true })).status).toBe(409);
    expect((await patch({ version: 2, starred: true })).status).toBe(200);
    expect(await (await get(`${path}?view=starred&q=sample`)).json()).toMatchObject({ files: [{ name: "Sample.txt", starred: true }] });
    expect((await remove(3)).status).toBe(409);
    expect((await patch({ version: 3, trashed: true })).status).toBe(200);
    expect((await get(`${file}/download`)).status).toBe(404);
    expect(await (await get(`${path}?view=trash`)).json()).toMatchObject({ files: [{ id, trashed: true }] });
    expect((await patch({ version: 4, trashed: false })).status).toBe(200);
    expect(await contents(await get(`${file}/download`))).toBe("Hello");
    await patch({ version: 5, trashed: true });
    expect((await remove(4)).status).toBe(409);
    expect((await remove(6)).status).toBe(200);
    expect((await env.MAIL_BUCKET.list({ prefix: `drive/${id}/` })).objects).toHaveLength(0);
    expect((await get(file)).status).toBe(404);
  });
  it("scopes reads and mutations by verified owner, including collisions on file ID", async () => {
    await put();
    await env.MAIL_DB.prepare("UPDATE drive_files SET owner=? WHERE id=?").bind("other@example.com", id).run();
    expect(await (await get(path)).json()).toEqual({ files: [], hasMore: false });
    expect((await get(file)).status).toBe(404);
    expect((await get(`${file}/download`)).status).toBe(404);
    expect((await patch({ name: "private", version: 1 })).status).toBe(409);
    expect((await put("other", "update", 1)).status).toBe(409);
    expect((await put()).status).toBe(409);
    expect((await env.MAIL_BUCKET.list({ prefix: `drive/${id}/` })).objects.length).toBe(1);
  });
  it("rejects malformed uploads, oversized files, arbitrary keys and invalid views", async () => {
    for (const name of ["", "..", "../file", "a\\b", "bad\nname", "x".repeat(161), "safe\u202etxt"]) expect((await put(name)).status).toBe(400);
    expect((await put("ok", "test", -1)).status).toBe(400);
    expect((await put("big", "a".repeat(singleUploadLimit + 1))).status).toBe(413);
    for (const input of [{ version: 1, object_key: "mail/body" }, { version: 0, name: "file" }, { version: 1, name: "../file" }, { version: 1, trashed: true, starred: false }]) {
      expect((await patch(input)).status).toBe(400);
    }
    expect((await get(`${path}?view=other`)).status).toBe(400);
    expect((await get(`${path}?offset=-1`)).status).toBe(400);
    expect((await get(`${file}/download/more`)).status).toBe(404);
  });
});

describe("personal calendar", () => {
  const endpoint = "/api/calendar/events";
  const eventPath = `${endpoint}/12345678-1234-4321-8000-000000000001`;
  const event = {
    title: "Studio visit", location: "Studio 2", notes: "<img src='https://example.net'>",
    allDay: false, start: "2026-03-08T06:30:00.000Z", end: "2026-03-08T07:30:00.000Z", version: 0,
  };
  const list = (query: string) => worker.fetch(request(`${endpoint}?${query}`), testEnv());
  const put = (changes: object = {}, path = eventPath) => worker.fetch(request(path, asJson("PUT", { ...event, ...changes })), testEnv());
  const remove = (version: number) => worker.fetch(request(eventPath, asJson("DELETE", { version })), testEnv());

  it("requires owner Access and same-origin changes for the calendar", async () => {
    for (const path of ["/calendar", endpoint]) {
      expect((await worker.fetch(request(path, {}, ""), testEnv())).status).toBe(401);
      expect((await worker.fetch(request(path, {}, await signed("other@example.com")), testEnv())).status).toBe(403);
    }
    const crossOrigin = request(eventPath, asJson("PUT", event));
    crossOrigin.headers.set("Origin", "https://different.example");
    expect((await worker.fetch(crossOrigin, testEnv())).status).toBe(403);
    expect((await worker.fetch(request(eventPath, asJson("DELETE", { version: 1 }), ""), testEnv())).status).toBe(401);
  });

  it("stores, retries, edits and deletes an event without sending any invitations", async () => {
    const created = await put();
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ event: { ...event, version: 1, id: eventPath.split("/").pop() } });
    expect((await put()).status).toBe(200);
    expect((await put({ title: "Conflicting create" })).status).toBe(409);
    const update = { version: 1, title: "Visit moved" };
    expect(await (await put(update)).json()).toMatchObject({ event: { version: 2 } });
    expect((await put(update)).status).toBe(200);
    expect((await put({ version: 1, title: "Stale edit" })).status).toBe(409);
    const events = await list("from=2026-03-01&to=2026-04-01");
    expect(events.headers.get("cache-control")).toContain("no-store");
    expect(await events.json()).toMatchObject({ events: [{ ...event, title: update.title, version: 2 }], hasMore: false });
    expect((await remove(1)).status).toBe(409);
    expect((await remove(2)).status).toBe(200);
    expect(await (await list("from=2026-03-01&to=2026-04-01")).json()).toEqual({ events: [], hasMore: false });
    expect(queued).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
  });

  it("includes overlapping events, respects DST boundaries and keeps all-day dates fixed", async () => {
    await put({ start: "2026-03-08T04:00:00.000Z", end: "2026-03-08T05:00:00.000Z" });
    await put({ title: "Late", start: "2026-03-09T03:00:00.000Z", end: "2026-03-09T05:00:00.000Z" }, `${endpoint}/${crypto.randomUUID()}`);
    await put({ title: "Holiday", allDay: true, start: "2026-03-07", end: "2026-03-09" }, `${endpoint}/${crypto.randomUUID()}`);
    await put({ title: "Tomorrow", allDay: true, start: "2026-03-09", end: "2026-03-10" }, `${endpoint}/${crypto.randomUUID()}`);
    const events = await list("from=2026-03-08&to=2026-03-09&start=2026-03-08T05:00:00.000Z&end=2026-03-09T04:00:00.000Z");
    expect(await events.json()).toMatchObject({ events: [{ title: "Holiday", allDay: true }, { title: "Late", allDay: false }] });
  });

  it("rejects missing or invalid dates, excessive ranges, invalid versions and oversized inputs", async () => {
    for (const query of ["", "from=2026-02-30&to=2026-03-04", "from=2026-01-01&to=2027-01-01",
      "from=2026-01-01&to=2026-01-03&start=2025-01-01T00:00:00.000Z"]) {
      expect((await list(query)).status).toBe(400);
    }
    for (const invalid of [{ title: " " }, { allDay: "yes" }, { version: -1 }, { version: 1.1 }, { title: "a\nb" },
      { notes: "a".repeat(4001) }, { location: [] }, { end: event.start }, { start: "2026-02-30T10:00:00.000Z" },
      { end: "2026-03-08" }, { allDay: true, start: "2026-02-30", end: "2026-03-05" }, { invite: "other@example.com" }]) {
      expect((await put(invalid)).status).toBe(400);
    }
    expect((await put({ notes: "a".repeat(33000) })).status).toBe(413);
    expect((await remove(0)).status).toBe(400);
  });
});

describe("outbound mail and drafts", () => {
  it("queues and archives an email with attachments, then records acceptance", async () => {
    const response = await worker.fetch(sendRequest("unique-message-key-001", {}, true), testEnv());
    expect(response.status).toBe(202);
    const result = await response.json() as { id: string };
    expect(queued).toEqual([{ kind: "send", id: result.id }]);
    await sendQueued(result.id, testEnv());
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]).toBeDefined();
    expect(await env.MAIL_DB.prepare("SELECT status,provider_message_id FROM messages WHERE id=?").bind(result.id).first())
      .toEqual({ status: "accepted", provider_message_id: "<provider-test@example.net>" });
    const list = await worker.fetch(request("/api/messages?folder=sent&q=searchablemango"), testEnv());
    expect((await list.json() as { messages: unknown[] }).messages).toHaveLength(1);
  });
  it("never sends the same idempotency key twice", async () => {
    const first = await worker.fetch(sendRequest("unique-message-key-002"), testEnv());
    const id = (await first.json() as { id: string }).id;
    const second = await worker.fetch(sendRequest("unique-message-key-002"), testEnv());
    expect(second.status).toBe(202);
    await sendQueued(id, testEnv());
    await sendQueued(id, testEnv());
    expect(send).toHaveBeenCalledTimes(1);
    const conflict = await worker.fetch(sendRequest("unique-message-key-002", { text: "different message" }), testEnv());
    expect(conflict.status).toBe(409);
  });
  it("does not retry sends with an ambiguous provider response", async () => {
    const response = await worker.fetch(sendRequest("unique-message-key-003"), testEnv());
    const id = (await response.json() as { id: string }).id;
    send.mockRejectedValueOnce(new Error("Network response lost"));
    await sendQueued(id, testEnv());
    await sendQueued(id, testEnv());
    expect(send).toHaveBeenCalledTimes(1);
    expect(await env.MAIL_DB.prepare("SELECT status FROM messages WHERE id=?").bind(id).first()).toMatchObject({ status: "send_unknown" });
  });
  it("supports Bcc-only sending without exposing Bcc as a To recipient", async () => {
    const response = await worker.fetch(sendRequest("unique-message-key-bcc", { to: [], bcc: ["hidden@example.net"] }), testEnv());
    expect(response.status).toBe(202);
    const id = (await response.json() as { id: string }).id;
    await sendQueued(id, testEnv());
    expect(send).toHaveBeenCalledTimes(1);
    const row = await env.MAIL_DB.prepare("SELECT to_json,bcc_json FROM messages WHERE id=?").bind(id).first();
    expect(row).toEqual({ to_json: "[]", bcc_json: '["hidden@example.net"]' });
  });
  it("refuses sending while the feature is locked", async () => {
    const response = await worker.fetch(sendRequest("unique-message-key-004"), { ...testEnv(), SENDING_ENABLED: "false" });
    expect(response.status).toBe(409);
    expect(send).not.toHaveBeenCalled();
  });
  it("enforces an atomic daily send budget", async () => {
    const limited = { ...testEnv(), DAILY_SEND_LIMIT: "2" };
    await enforceSendLimit(limited, env.OWNER_EMAIL);
    await enforceSendLimit(limited, env.OWNER_EMAIL);
    await expect(enforceSendLimit(limited, env.OWNER_EMAIL)).rejects.toMatchObject({ status: 429 });
  });
  it("saves, lists and deletes private server-side drafts", async () => {
    const id = "draft-message-001";
    expect((await worker.fetch(request(`/api/drafts/${id}`, asJson("PUT", { ...payload, to: [] })), testEnv())).status).toBe(200);
    const drafts = await worker.fetch(request("/api/drafts"), testEnv());
    expect((await drafts.json() as { drafts: unknown[] }).drafts).toHaveLength(1);
    expect((await worker.fetch(request(`/api/drafts/${id}`, { method: "DELETE" }), testEnv())).status).toBe(200);
  });
});

describe("private user accounts on one Worker", () => {
  const users = "/api/admin/users";
  const aliceLogin = "alice@example.net", bobLogin = "bob@example.net";
  const alice = "alice@example.com", other = "other@example.org", bob = "bob@example.com", spare = "spare@example.com";
  const runtime = () => ({ ...testEnv(), MEMBER_ADDRESSES: [alice, other, bob, spare].join(",") });
  const get = (auth: string, path: string) => worker.fetch(request(path, {}, auth), runtime());
  const change = (auth: string, path: string, method: string, value: unknown) =>
    worker.fetch(request(path, asJson(method, value), auth), runtime());
  const create = (login: string, addresses: string[]) => change(token, users, "POST", { login, addresses });
  let a: string, b: string, aliceId: string;
  beforeAll(async () => {
    a = await signed(aliceLogin.toUpperCase(), { sub: "person-a" });
    b = await signed(bobLogin, { sub: "person-b" });
  });
  beforeEach(async () => {
    await env.MAIL_DB.batch([
      env.MAIL_DB.prepare("DELETE FROM mailboxes WHERE user_id<>'owner'"),
      env.MAIL_DB.prepare("DELETE FROM workspace_users WHERE id<>'owner'"),
    ]);
    const first = await create(aliceLogin, [alice, other]);
    expect(first.status).toBe(201);
    aliceId = (await first.json<{ id: string }>()).id;
    expect((await create(bobLogin, [bob])).status).toBe(201);
  });

  it("binds an exact independent login to one Access subject, rechecking membership on assets and APIs", async () => {
    const session = await (await get(a, "/api/session")).json();
    expect(session).toMatchObject({ admin: false, owner: aliceLogin, addresses: [alice, other], workspace: `${aliceId}:1` });
    expect(JSON.stringify(session)).not.toContain(bob);
    expect(await (await get(token, "/api/session")).json()).toMatchObject({ admin: true, addresses: mailboxAddresses(env) });
    for (const auth of [
      await signed(aliceLogin, { sub: "replacement" }), await signed(bobLogin, { sub: "person-a" }),
      await signed(env.OWNER_EMAIL, { sub: "replacement" }), await signed("uninvited@example.net", { sub: "stranger" }),
      await signed(aliceLogin, { sub: "" }),
    ]) {
      expect((await get(auth, "/")).status).toBe(403);
      expect((await get(auth, "/api/session")).status).toBe(403);
    }
    expect((await get(b, "/office/edit")).status).toBe(200);
    expect((await get(b, users)).status).toBe(403);
    expect((await change(a, users, "POST", { login: "extra@example.net", addresses: [spare] })).status).toBe(403);
    expect((await change(b, `${users}/${aliceId}`, "PATCH", { active: false, revision: 1 })).status).toBe(403);
    expect((await worker.fetch(request("/api/calendar/events", { headers: { "X-Flare-Workspace": "owner:1" } }, a), runtime())).status).toBe(401);
    expect((await worker.fetch(request("/api/session", {}, a), { ...runtime(), MEMBER_ADDRESSES: bob })).status).toBe(403);
    expect((await worker.fetch(request("/api/session", {}, a), { ...runtime(), OWNER_EMAIL: aliceLogin })).status).toBe(403);
    expect((await worker.fetch(request("/api/session"), { ...runtime(), MEMBER_ADDRESSES: `me@example.com,${alice}` })).status).toBe(503);
  });

  it("requires the workspace on AJAX requests from pre-upgrade tabs after session bootstrap", async () => {
    const headers = { "X-Requested-With": "XMLHttpRequest" };
    const bootstrap = await worker.fetch(request("/api/session", { headers }, a), runtime());
    expect(bootstrap.status).toBe(200);
    const { workspace } = await bootstrap.json<{ workspace: string }>();
    const options = { ...asJson("PUT", { ...payload, from: alice }), headers: { ...headers, "Content-Type": "application/json" } };
    expect((await worker.fetch(request("/api/drafts/legacy-tab", options, a), runtime())).status).toBe(401);
    expect((await worker.fetch(request("/api/messages", { headers }, a), runtime())).status).toBe(401);
    expect((await worker.fetch(request("/api/messages", { headers: { ...headers, "X-Flare-Workspace": workspace } }, a), runtime())).status).toBe(200);
    expect(await env.MAIL_DB.prepare("SELECT COUNT(*) AS n FROM drafts").first("n")).toBe(0);
  });

  it("reserves logins and aliases transactionally and keeps the owner and forbidden addresses out of the pool", async () => {
    for (const login of [env.OWNER_EMAIL, env.FORWARD_TO, bob, "alias@example.org", "*@example.net"]) {
      expect((await create(login, [spare])).status).toBe(400);
    }
    for (const list of [[], [spare, spare.toUpperCase()], ["me@example.com"], ["unlisted@example.com"]]) {
      expect((await create("third@example.net", list)).status).toBe(400);
    }
    expect((await create(aliceLogin.toUpperCase(), [spare])).status).toBe(409);
    expect((await create("third@example.net", [spare, alice])).status).toBe(409);
    const directory = await (await get(token, users)).json<{ available: string[]; users: unknown[] }>();
    expect(directory.available).toEqual([spare]);
    expect(directory.users).toHaveLength(2);
    const attempts = await Promise.all(["third@example.net", "fourth@example.net"].map((login) => create(login, [spare])));
    expect(attempts.map((response) => response.status).sort()).toEqual([201, 409]);
    expect(await env.MAIL_DB.prepare("SELECT COUNT(*) AS n FROM workspace_users").first("n")).toBe(4);
    expect((await change(token, `${users}/owner`, "PATCH", { active: false, revision: 1 })).status).toBe(404);
  });

  it("routes identical MIME by envelope recipient and isolates FTS, counts, attachments, details and bulk edits", async () => {
    const mime = createMimeMessage();
    mime.setSender("writer@example.net");
    mime.setTo("me@example.com");
    mime.setSubject("Private blueberry");
    mime.addMessage({ contentType: "text/plain", data: "Confidential body" });
    mime.addAttachment({ filename: "test.txt", contentType: "text/plain", encoding: "base64", data: btoa("proof") });
    const raw = mime.asRaw();
    const incoming = [inbound(alice.toUpperCase(), raw), inbound(bob, raw), inbound("me@example.com", raw)];
    for (const message of incoming) await receiveEmail(message, runtime());
    const [aId, bId, ownerId] = queued.map((job) => job.id);
    expect(new Set([aId, bId, ownerId]).size).toBe(3);
    expect(incoming[0].forward).not.toHaveBeenCalled();
    expect(incoming[1].forward).not.toHaveBeenCalled();
    expect(incoming[2].forward).toHaveBeenCalledWith(env.FORWARD_TO);
    for (const job of queued) await ingestEmail(job.id, runtime());
    for (const [auth, id] of [[a, aId], [b, bId], [token, ownerId]]) {
      for (const query of ["", "?folder=all&q=blue&domain=example.com", "?unread=1&attachments=1"]) {
        expect(await (await get(auth, `/api/messages${query}`)).json()).toMatchObject({ messages: [{ id }], hasMore: false });
      }
      expect(await (await get(auth, "/api/stats")).json()).toEqual({ drafts: 0, folders: [{ folder: "inbox", total: 1, unread: 1 }] });
      expect((await get(auth, `/api/messages/${id}/attachments/${id}-0`)).status).toBe(200);
      for (const foreign of [aId, bId, ownerId].filter((value) => value !== id)) {
        const path = `/api/messages/${foreign}`;
        for (const suffix of ["", "/raw", `/attachments/${foreign}-0`, `/inline/${foreign}-0`]) {
          expect((await get(auth, path + suffix)).status).toBe(404);
        }
        expect((await change(auth, path + "/open", "POST", {})).status).toBe(404);
        expect((await change(auth, path, "PATCH", { unread: false })).status).toBe(404);
        expect((await change(auth, "/api/messages/bulk", "POST", { ids: [id, foreign], changes: { folder: "trash" } })).status).toBe(404);
      }
    }
    for (const path of ["/api/stats", "/api/messages", "/api/drafts"]) {
      expect((await get(b, `${path}?mailbox=${alice}`)).status).toBe(400);
      expect((await get(b, `${path}?domain=example.org`)).status).toBe(400);
    }
    expect(await env.MAIL_DB.prepare("SELECT COUNT(*) AS n FROM messages WHERE folder='inbox' AND unread=1").first("n")).toBe(3);
    await change(a, `/api/messages/${aId}`, "PATCH", { unread: false, folder: "archive" });
    expect(await (await get(b, "/api/stats")).json()).toMatchObject({ folders: [{ folder: "inbox", total: 1, unread: 1 }] });
  });

  it("never uses the owner's forward for unassigned mail or a member storage failure", async () => {
    const unassigned = inbound(spare);
    await receiveEmail(unassigned, runtime());
    expect(unassigned.setReject).toHaveBeenCalledOnce();
    expect(unassigned.forward).not.toHaveBeenCalled();
    const message = inbound(alice);
    const broken = { ...runtime(), MAIL_BUCKET: { put: async () => { throw new Error("Offline"); } } as unknown as R2Bucket };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try { await expect(receiveEmail(message, broken)).rejects.toThrow("Offline"); }
    finally { log.mockRestore(); }
    expect(message.forward).not.toHaveBeenCalled();
    expect(queued).toHaveLength(0);
  });

  it("keeps matching draft IDs, sender permissions, rate limits and send retries independent", async () => {
    const id = "shared-draft-01", path = `/api/drafts/${id}`;
    const key = "same-client-send-key";
    const submit = (auth: string, from: string, sendKey = key) => worker.fetch(
      sendRequest(sendKey, { from, draftId: id }, true, auth), { ...runtime(), DAILY_SEND_LIMIT: "1" });
    for (const [auth, from] of [[a, alice], [b, bob], [token, "me@example.com"]]) {
      expect((await change(auth, path, "PUT", { ...payload, from, text: from })).status).toBe(200);
      expect(await (await get(auth, "/api/drafts")).json()).toMatchObject({ drafts: [{ id, from, text: from }] });
      expect(await (await get(auth, "/api/stats")).json()).toMatchObject({ drafts: 1 });
    }
    for (const [auth, from] of [[a, bob], [b, alice], [token, alice], [a, "me@example.com"]]) {
      expect((await change(auth, path, "PUT", { ...payload, from })).status).toBe(403);
      expect((await submit(auth, from)).status).toBe(403);
    }
    expect((await submit(a, other)).status).toBe(202);
    expect(await (await get(a, "/api/drafts")).json()).toMatchObject({ drafts: [] });
    expect(await (await get(b, "/api/drafts")).json()).toMatchObject({ drafts: [{ text: bob }] });
    await change(a, path, "DELETE", {});
    expect(await (await get(token, "/api/drafts")).json()).toMatchObject({ drafts: [{ text: "me@example.com" }] });
    expect((await submit(b, bob)).status).toBe(202);
    expect((await submit(token, "me@example.com")).status).toBe(202);
    expect((await submit(a, alice, "different-send-key-2")).status).toBe(429);
    expect(await (await submit(b, bob)).json()).toMatchObject({ duplicate: true, id: queued[1].id });
    expect(new Set(queued.map((job) => job.id)).size).toBe(3);
    for (const job of queued) await sendQueued(job.id, runtime());
    expect(send).toHaveBeenCalledTimes(3);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ from: other }));
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ from: bob }));
  });

  it("applies only the recipient's spam rules and allows identical patterns for other users", async () => {
    const path = "/api/spam/rules";
    const rule = { field: "sender", operator: "equals", pattern: "sender@example.net", action: "reject" };
    const response = await change(a, path, "POST", rule);
    const id = (await response.json<{ rule: { id: string } }>()).rule.id;
    expect(await (await get(b, path)).json()).toEqual({ rules: [] });
    expect((await change(b, path, "POST", { ...rule, action: "spam" })).status).toBe(201);
    expect((await change(b, `${path}/${id}`, "PATCH", { enabled: false })).status).toBe(404);
    expect((await change(token, `${path}/${id}`, "DELETE", {})).status).toBe(404);
    const reject = inbound(other);
    await receiveEmail(reject, runtime());
    expect(reject.setReject).toHaveBeenCalledOnce();
    await receiveEmail(inbound(bob), runtime());
    await receiveEmail(inbound(), runtime());
    expect(await (await get(b, "/api/stats")).json()).toMatchObject({ folders: [{ folder: "spam", total: 1 }] });
    expect(await (await get(token, "/api/stats")).json()).toMatchObject({ folders: [{ folder: "inbox", total: 1 }] });
  });

  it("blocks suspended users and stops queued sends even after reactivation or a sender configuration change", async () => {
    const submit = (key: string) => worker.fetch(sendRequest(key, { from: alice }, false, a), runtime());
    const patch = (active: boolean, revision: number) => change(token, `${users}/${aliceId}`, "PATCH", { active, revision });
    expect((await submit("before-suspension")).status).toBe(202);
    expect((await patch(false, 1)).status).toBe(200);
    expect((await patch(true, 1)).status).toBe(409);
    for (const path of ["/", "/api/session", "/api/messages", "/api/drive/files"]) expect((await get(a, path)).status).toBe(403);
    expect((await submit("during-suspension")).status).toBe(403);
    const message = inbound(alice);
    await receiveEmail(message, runtime());
    expect(message.setReject).toHaveBeenCalledOnce();
    expect(message.forward).not.toHaveBeenCalled();
    expect((await create("other@example.net", [alice])).status).toBe(409);
    expect((await patch(true, 2)).status).toBe(200);
    await sendQueued(queued[0].id, runtime());
    expect((await submit("after-suspension-1")).status).toBe(202);
    await sendQueued(queued[1].id, { ...runtime(), MEMBER_ADDRESSES: bob });
    expect(send).not.toHaveBeenCalled();
    expect(await env.MAIL_DB.prepare("SELECT COUNT(*) AS n FROM messages WHERE error_code='SENDER_DISABLED'").first("n")).toBe(2);
    expect((await submit("after-suspension-2")).status).toBe(202);
    await sendQueued(queued[2].id, runtime());
    expect(send).toHaveBeenCalledOnce();
  });

  it("scopes timed meetings, all-day events, retries, edits and deletes even when event IDs coincide", async () => {
    const endpoint = "/api/calendar/events", path = `${endpoint}/${crypto.randomUUID()}`;
    const range = `${endpoint}?from=2027-01-01&to=2027-01-31`;
    const event = { title: "Alice meeting", notes: "Private", location: "https://demo.orange.cloudflare.dev/private",
      start: "2027-01-01T10:00:00.000Z", end: "2027-01-01T11:00:00.000Z", allDay: false, version: 0 };
    expect((await change(a, path, "PUT", event)).status).toBe(201);
    expect((await change(b, path, "PUT", { ...event, version: 1 })).status).toBe(409);
    expect((await change(b, path, "DELETE", { version: 1 })).status).toBe(409);
    expect(await (await get(b, range)).json()).toMatchObject({ events: [] });
    const day = { ...event, title: "Bob day", location: "", allDay: true, start: "2027-01-01", end: "2027-01-02" };
    expect((await change(b, path, "PUT", day)).status).toBe(201);
    expect((await change(b, path, "PUT", day)).status).toBe(200);
    expect(await (await get(token, range)).json()).toMatchObject({ events: [] });
    expect(await (await get(a, range)).json()).toMatchObject({ events: [{ title: event.title }] });
    expect(await (await get(b, range)).json()).toMatchObject({ events: [{ title: day.title }] });
    await change(b, path, "DELETE", { version: 1 });
    expect(await (await get(a, range)).json()).toMatchObject({ events: [{ title: event.title }] });
  });

  it("isolates Drive and Office downloads, search, trash and writes across real account IDs", async () => {
    const endpoint = "/api/drive/files", path = `${endpoint}/${crypto.randomUUID()}`;
    const put = (auth: string, version: number) => worker.fetch(request(path, {
      method: "PUT", body: "Private notes", headers: {
        "Content-Type": "application/octet-stream", "X-Flare-Name": "Notes.txt", "X-Flare-Version": `${version}`,
      },
    }, auth), runtime());
    expect((await put(a, 0)).status).toBe(201);
    for (const auth of [token, b]) {
      expect(await (await get(auth, `${endpoint}?q=notes&view=office`)).json()).toMatchObject({ files: [] });
      expect((await get(auth, path)).status).toBe(404);
      expect((await get(auth, `${path}/download?version=1`)).status).toBe(404);
      expect((await put(auth, 1)).status).toBe(409);
      expect((await change(auth, path, "PATCH", { version: 1, trashed: true })).status).toBe(409);
    }
    expect(new TextDecoder().decode(await (await get(a, `${path}/download`)).arrayBuffer())).toBe("Private notes");
    expect((await change(a, path, "PATCH", { version: 1, trashed: true })).status).toBe(200);
    expect((await change(b, path, "DELETE", { version: 2 })).status).toBe(409);
    expect(await (await get(b, `${endpoint}?view=trash`)).json()).toMatchObject({ files: [] });
    expect(await (await get(a, `${endpoint}?view=trash`)).json()).toMatchObject({ files: [{ name: "Notes.txt" }] });
  });
});
