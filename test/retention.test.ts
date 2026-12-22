import { env } from "cloudflare:workers";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { resolveAccount } from "../worker/accounts";
import { handleApi } from "../worker/api";
import worker from "../worker/index";
import { ingestEmail, receiveEmail } from "../worker/inbound";
import { sendQueued } from "../worker/outbound";
import type { Env, MailJob } from "../worker/types";

const bindings = env as unknown as Env & { TEST_MIGRATIONS: D1Migration[] };
const db = bindings.MAIL_DB, bucket = bindings.MAIL_BUCKET;
const day = 86400000;
const jobs: MailJob[] = [];
const send = vi.fn(async () => ({ messageId: "accepted" }));
const runtime: Env = {
  ...bindings, FORWARD_TO: "", MEMBER_ADDRESSES: "member@example.com",
  MAIL_QUEUE: { send: async (job: MailJob) => { jobs.push(job); } } as unknown as Queue<MailJob>,
  EMAIL: { send },
};
const tick = (scheduledTime: number) => worker.scheduled({ scheduledTime } as ScheduledController, runtime);
const started = (id: string) => db.prepare("SELECT retention_started_at FROM messages WHERE id=?")
  .bind(id).first<number>("retention_started_at");
const count = () => db.prepare("SELECT COUNT(*) AS n FROM messages").first<number>("n");
const prefix = (id: string) => `messages/${id}/`;
const stored = async (id: string) => (await bucket.list({ prefix: prefix(id) })).objects.map((object) => object.key);
const headers = { "Content-Type": "application/json" };
async function api(path: string, init: RequestInit = {}) {
  const account = await resolveAccount(runtime, bindings.OWNER_EMAIL, bindings.ACCESS_TEAM_DOMAIN, "owner-id");
  return handleApi(new Request(`${bindings.APP_ORIGIN}/api/${path}`, init), runtime, account);
}
const move = (id: string, folder: string) => api(`messages/${id}`, {
  method: "PATCH", headers, body: JSON.stringify({ folder }),
});
const bulk = (ids: string[], folder: string) => api("messages/bulk", {
  method: "POST", headers, body: JSON.stringify({ ids, changes: { folder } }),
});
const incoming = (auth: string, to = "me@example.com") => {
  const raw = [
    `Authentication-Results: mx.cloudflare.net; ${auth}`,
    "Authentication-Results: sender.example.org; dmarc=pass",
    "From: writer@example.net", "To: me@example.com", "Subject: Expirytest",
    'Content-Type: multipart/mixed; boundary="b"', "", "--b", "Content-Type: text/plain", "", "Private note",
    "--b", "Content-Type: text/plain", 'Content-Disposition: attachment; filename="proof.txt"', "", "Private attachment",
    "--b--", "",
  ].join("\r\n");
  return {
    to, from: "writer@example.net", raw: new Response(raw).body, rawSize: raw.length,
    headers: new Headers({ subject: "Expirytest", "Authentication-Results": "mx.cloudflare.net; spf=pass; dmarc=pass" }),
    setReject: vi.fn(), forward: vi.fn(),
  } as unknown as ForwardableEmailMessage;
};

beforeAll(async () => {
  await applyD1Migrations(db, bindings.TEST_MIGRATIONS);
  await api("admin/users", { method: "POST", headers, body: JSON.stringify({
    login: "member@example.net", addresses: ["member@example.com"],
  }) });
});
beforeEach(async () => {
  jobs.length = 0;
  send.mockClear();
  await db.batch(["messages", "mail_cleanup", "retired_sends", "spam_rules"].map((table) => db.prepare(`DELETE FROM ${table}`)));
});
afterEach(() => { vi.restoreAllMocks(); });

it("files explicit authentication failures at receipt and purges only due Spam after 30 days", async () => {
  const message = incoming("spf=pass; dkim=fail");
  await receiveEmail(message, runtime);
  expect(message.setReject).not.toHaveBeenCalled();
  const id = jobs[0].id;
  const since = (await started(id))!;
  expect(since).toBeGreaterThan(0);
  expect(await db.prepare("SELECT folder,spam_reason FROM messages").first())
    .toEqual({ folder: "spam", spam_reason: "Cloudflare reported DKIM failure" });
  await ingestEmail(id, runtime);
  expect(await stored(id)).toHaveLength(3);
  await receiveEmail(incoming("spf=pass; dkim=none", "member@example.com"), runtime);
  const keep = jobs[1].id;
  await ingestEmail(keep, runtime);
  await bucket.put("drive/untouched/revision", "keep");
  await tick(since + 30 * day - 1);
  expect(await count()).toBe(2);
  await tick(since + 30 * day);
  expect(await count()).toBe(1);
  expect(await stored(id)).toEqual([]);
  expect(await stored(keep)).toHaveLength(3);
  expect(await bucket.head("drive/untouched/revision")).toBeTruthy();
  expect(await db.prepare("SELECT COUNT(*) AS n FROM attachments WHERE message_id=?").bind(id).first("n")).toBe(0);
  expect(await db.prepare("SELECT COUNT(*) AS n FROM messages_fts WHERE messages_fts MATCH 'Expirytest'").first("n")).toBe(1);
  expect(await (await api("stats")).json()).toEqual({ folders: [], drafts: 0 });
  await expect(api(`messages/${id}/raw`)).rejects.toMatchObject({ status: 404 });
  await ingestEmail(id, runtime);
  expect(await stored(id)).toEqual([]);
});

it("starts the clock on single and bulk moves, preserves it for flag edits, and cancels it on restore", async () => {
  const insert = db.prepare(`INSERT INTO messages(id,mailbox,direction,folder,status,received_at)
    VALUES (?,'me@example.com','inbound','inbox','ready',1)`);
  const ids = ["old-message-a", "old-message-b"];
  await db.batch(ids.map((id) => insert.bind(id)));
  await bulk(ids, "trash");
  const since = (await started(ids[0]))!;
  expect(since).toBeGreaterThan(Date.now() - 60000);
  await db.prepare("UPDATE messages SET retention_started_at=? WHERE id=?").bind(since - 5 * day, ids[1]).run();
  await bulk(ids, "trash");
  expect(await started(ids[1])).toBe(since - 5 * day);
  await api(`messages/${ids[1]}`, { method: "PATCH", headers, body: JSON.stringify({ starred: true, unread: false }) });
  expect(await started(ids[1])).toBe(since - 5 * day);
  await move(ids[1], "spam");
  expect(await started(ids[1])).toBeGreaterThanOrEqual(since);
  await move(ids[1], "archive");
  expect(await started(ids[1])).toBeNull();
  await tick(since + 90 * day - 1);
  expect(await count()).toBe(2);
  await tick(since + 90 * day);
  expect(await count()).toBe(1);
  expect(await db.prepare("SELECT id FROM messages").first("id")).toBe(ids[1]);
  await bulk([ids[1]], "spam");
  await bulk([ids[1]], "inbox");
  await tick(since + 200 * day);
  expect(await count()).toBe(1);
});

it("retries failed R2 deletion without touching a later delivery with identical bytes", async () => {
  const raw = "spf=fail; dkim=none";
  await receiveEmail(incoming(raw), runtime);
  const id = jobs[0].id;
  await ingestEmail(id, runtime);
  const due = (await started(id))! + 30 * day;
  vi.spyOn(bucket, "delete").mockRejectedValueOnce(new Error("Temporary outage"));
  await expect(tick(due)).rejects.toThrow("Pending deletions will retry");
  expect(await count()).toBe(0);
  expect(await stored(id)).toHaveLength(3);
  expect(await db.prepare("SELECT attempts FROM mail_cleanup WHERE id=?").bind(id).first("attempts")).toBe(1);
  await receiveEmail(incoming(raw), runtime);
  const newId = jobs[1].id;
  expect(newId).not.toBe(id);
  await ingestEmail(newId, runtime);
  await move(newId, "inbox");
  await tick(due + 300000);
  expect(await stored(id)).toEqual([]);
  expect(await stored(newId)).toHaveLength(3);
  expect(await db.prepare("SELECT * FROM mail_cleanup").first()).toBeNull();
});

it("collects late attachment writes from a parser that started before expiry", async () => {
  await receiveEmail(incoming("dkim=fail; spf=pass", "member@example.com"), runtime);
  const id = jobs[0].id;
  await db.prepare("UPDATE messages SET retention_started_at=1 WHERE id=?").bind(id).run();
  const now = Date.now();
  await tick(now);
  expect(await count()).toBe(0);
  expect(await stored(id)).toHaveLength(1);
  await bucket.put(`${prefix(id)}attachments/0`, "last write from the running parser");
  await tick(now + 21 * 60000);
  expect(await stored(id)).toEqual([]);
  expect(await db.prepare("SELECT * FROM mail_cleanup").first()).toBeNull();
});

it("retries removal of an unused duplicate prefix while keeping the live message intact", async () => {
  await receiveEmail(incoming("dkim=pass"), runtime);
  const id = jobs[0].id;
  await ingestEmail(id, runtime);
  vi.spyOn(bucket, "delete").mockRejectedValueOnce(new Error("Unavailable"));
  await receiveEmail(incoming("dkim=pass"), runtime);
  const unused = await db.prepare("SELECT id FROM mail_cleanup").first<string>("id");
  expect(unused).toBeTruthy();
  expect(unused).not.toBe(id);
  expect(await stored(unused!)).toHaveLength(1);
  await tick(Date.now());
  expect(await stored(unused!)).toEqual([]);
  expect(await stored(id)).toHaveLength(3);
  expect(await count()).toBe(1);
});

it("cleans up outgoing MIME, content, payload and attachments without allowing replay of an expired send", async () => {
  async function submit() {
    const form = new FormData();
    form.set("message", JSON.stringify({ from: "me@example.com", to: ["friend@example.org"], text: "Private" }));
    form.append("attachment", new File(["outgoing"], "out.txt", { type: "text/plain" }));
    return api("send", { method: "POST", headers: { "Idempotency-Key": "retained-sent-key" }, body: form });
  }
  await submit();
  const id = jobs[0].id;
  await move(id, "trash");
  const due = (await started(id))! + 90 * day;
  // A delayed queue job still needs the payload. Cleanup may proceed only
  // after the send has reached a terminal status.
  await tick(due);
  expect(await stored(id)).toHaveLength(4);
  expect(await db.prepare("SELECT status FROM messages WHERE id=?").bind(id).first("status")).toBe("queued");
  await sendQueued(id, runtime);
  await tick(due);
  await tick(due);
  expect(await stored(id)).toEqual([]);
  expect(await count()).toBe(0);
  await expect(submit()).rejects.toMatchObject({ status: 409 });
  await sendQueued(id, runtime);
  expect(send).toHaveBeenCalledOnce();
});

it("protects in-flight sends in both folders without holding up other expired messages", async () => {
  const insert = db.prepare(`INSERT INTO messages(id,mailbox,direction,folder,status,received_at,retention_started_at)
    VALUES (?,'me@example.com','outbound',?,?,1,1)`);
  await db.batch([
    insert.bind("preparing-id", "spam", "preparing"),
    insert.bind("sending-id", "trash", "sending"),
    insert.bind("completed-id", "spam", "send_failed"),
  ]);
  await tick(100 * day);
  expect((await db.prepare("SELECT id FROM messages ORDER BY id").all()).results)
    .toEqual([{ id: "preparing-id" }, { id: "sending-id" }]);
  await db.prepare("UPDATE messages SET status='send_unknown'").run();
  await tick(100 * day);
  expect(await count()).toBe(0);
});

it("does not confirm a restore when expiration commits before the update", async () => {
  await db.prepare(`INSERT INTO messages(id,mailbox,direction,folder,status,received_at,retention_started_at)
    VALUES ('racing-mail','me@example.com','inbound','trash','ready',1,1)`).run();
  // Hold the PATCH body until the handler starts reading it. This leaves
  // time for the scheduled event to remove the selected row.
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      await tick(100 * day);
      controller.enqueue(new TextEncoder().encode('{"folder":"inbox"}'));
      controller.close();
    },
  }, { highWaterMark: 0 });
  await expect(api("messages/racing-mail", { method: "PATCH", headers, body })).rejects.toMatchObject({ status: 404 });
  expect(await count()).toBe(0);
});

it("drains a backlog in bounded batches and never expires other folders", async () => {
  const insert = db.prepare(`INSERT INTO messages(id,mailbox,direction,folder,status,received_at,retention_started_at)
    VALUES (?,'me@example.com','inbound',?,'ready',1,1)`);
  await db.batch(Array.from({ length: 20 }, (_, i) => insert.bind(`expired-item-${i}`, i % 2 ? "spam" : "trash")));
  await db.batch(["archive", "sent", "inbox"].map((folder) => insert.bind(`retained-${folder}`, folder)));
  await tick(100 * day);
  expect(await count()).toBe(8);
  await tick(100 * day);
  expect(await count()).toBe(3);
  expect(await db.prepare("SELECT * FROM mail_cleanup").first()).toBeNull();
});
