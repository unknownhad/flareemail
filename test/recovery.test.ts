import { env } from "cloudflare:workers";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { handleApi } from "../worker/api";
import { resolveAccount } from "../worker/accounts";
import { consumeJobs } from "../worker/jobs";
import { receiveEmail } from "../worker/inbound";
import type { Env, MailJob, OutboundMessage } from "../worker/types";
import { calendarText } from "../src/calendar/ical";
import type { CalendarEvent } from "../shared/calendar";
import type { DrivePage } from "../shared/drive";

// Exercise the application handlers with migrated, local D1 and R2 bindings.
// Delivery and forwarding end at spies. No provider or account is required.
const bindings = env as unknown as Env & { TEST_MIGRATIONS: D1Migration[] };
const db = bindings.MAIL_DB;
const bucket = bindings.MAIL_BUCKET;
const enqueue = vi.fn(async (_job: MailJob) => {});
const deliver = vi.fn(async (_message: OutboundMessage) => ({ messageId: "<receipt@example.org>" }));
const local = {
  ...bindings, MAIL_QUEUE: { send: enqueue } as unknown as Queue<MailJob>, EMAIL: { send: deliver },
};

beforeAll(() => applyD1Migrations(db, bindings.TEST_MIGRATIONS));
beforeEach(async () => {
  await db.batch(["messages", "drafts", "rate_limits", "calendar_events", "drive_files", "drive_cleanup"]
    .map((table) => db.prepare(`DELETE FROM ${table}`)));
});
afterEach(() => {
  vi.restoreAllMocks();
  enqueue.mockReset();
  deliver.mockReset();
});

async function api(path: string, init?: RequestInit) {
  const account = await resolveAccount(local, bindings.OWNER_EMAIL, bindings.ACCESS_TEAM_DOMAIN, "test-owner-id");
  return handleApi(new Request(`${bindings.APP_ORIGIN}/api/${path}`, init), local, account);
}
async function downloadText(path: string) {
  return new TextDecoder().decode(await (await api(path)).arrayBuffer());
}
function change(path: string, method: string, value: unknown) {
  return api(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) });
}
function job(body: MailJob) {
  return { body, ack: vi.fn(), retry: vi.fn() };
}
async function consume(...messages: ReturnType<typeof job>[]) {
  await consumeJobs({ messages } as unknown as MessageBatch<MailJob>, local);
}

const draft = {
  draftId: "recovery-draft-01", from: "me@example.com", to: ["recipient@example.net"],
  subject: "Release notes", text: "Review the attached copy.",
};
async function submit() {
  const form = new FormData();
  form.set("message", JSON.stringify(draft));
  form.append("attachment", new File(["version one"], "notes.txt", { type: "text/plain" }));
  return api("send", { method: "POST", headers: { "Idempotency-Key": "recovery-send-key-001" }, body: form });
}

const raw = "From: writer@example.org\r\nTo: me@example.com\r\nSubject: Notes\r\n\r\nProject timeline";
function incoming(forward = vi.fn()) {
  return {
    to: draft.from, from: "writer@example.org", headers: new Headers({ subject: "Notes" }),
    rawSize: raw.length, raw: new Response(raw).body!, forward,
  } as unknown as ForwardableEmailMessage;
}

describe("mail recovery", () => {
  it("retains unread state when the indexed body is unavailable, and opens it after recovery", async () => {
    const forward = vi.fn();
    await receiveEmail(incoming(forward), local);
    const [queued] = enqueue.mock.calls[0];
    await consume(job(queued));
    const key = `messages/${queued.id}/content.json`;
    const contents = await (await bucket.get(key))!.text();
    await bucket.delete(key);
    const path = `messages/${queued.id}`;
    await expect(change(`${path}/open`, "POST", {})).rejects.toMatchObject({ status: 503 });
    expect(await db.prepare("SELECT unread FROM messages").first("unread")).toBe(1);
    expect(await downloadText(`${path}/raw`)).toBe(raw);
    await bucket.put(key, contents);
    expect(await (await change(`${path}/open`, "POST", {})).json()).toMatchObject({
      unread: 0, body: { text: expect.stringContaining("Project timeline") },
    });
    expect(forward).toHaveBeenCalledTimes(1);
  });

  it("keeps a readable original and indexes mail when the independent safety copy fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const forward = vi.fn().mockRejectedValueOnce(new Error("Forward failed"));
    await receiveEmail(incoming(forward), local);
    const [queued] = enqueue.mock.calls[0];
    await consume(job(queued), job(queued));
    expect(await db.prepare("SELECT status,forward_status FROM messages").first())
      .toEqual({ status: "ready", forward_status: "failed" });
    expect(await downloadText(`messages/${queued.id}/raw`)).toBe(raw);
    expect(forward).toHaveBeenCalledExactlyOnceWith(bindings.FORWARD_TO);
    expect(log).toHaveBeenCalledOnce();
    expect(JSON.stringify(log.mock.calls)).not.toContain("writer@example.org");
  });

  it("falls back to a verified forward on storage failure and reports failure if neither copy succeeds", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(bucket, "put").mockRejectedValue(new Error("Storage offline"));
    const forward = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("Undeliverable"));
    await expect(receiveEmail(incoming(forward), local)).resolves.toBeUndefined();
    await expect(receiveEmail(incoming(forward), local)).rejects.toThrow("Storage offline");
    expect(forward).toHaveBeenCalledTimes(2);
    expect(enqueue).not.toHaveBeenCalled();
    expect(await db.prepare("SELECT * FROM messages").first()).toBeNull();
  });

  it("retains the saved draft when outgoing attachment storage fails before enqueue", async () => {
    await change(`drafts/${draft.draftId}`, "PUT", draft);
    vi.spyOn(bucket, "put").mockRejectedValueOnce(new Error("Write unavailable"));
    await expect(submit()).rejects.toThrow("Write unavailable");
    expect(await (await api("drafts")).json()).toMatchObject({ drafts: [{ id: draft.draftId, text: draft.text }] });
    expect(await db.prepare("SELECT status,error_code FROM messages").first())
      .toEqual({ status: "send_failed", error_code: "PREPARATION_FAILED" });
    expect(enqueue).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
  });

  it("stops queued mail if sending is disabled before consumption", async () => {
    await submit();
    const message = job(enqueue.mock.calls[0][0]);
    await consumeJobs({ messages: [message] } as unknown as MessageBatch<MailJob>, { ...local, SENDING_ENABLED: "false" });
    expect(message.ack).toHaveBeenCalledOnce();
    expect(await db.prepare("SELECT status,error_code FROM messages").first())
      .toEqual({ status: "send_failed", error_code: "SENDING_DISABLED" });
    await consume(job(message.body));
    expect(deliver).not.toHaveBeenCalled();
  });

  it("requeues an archived send after a lost queue response without duplicating the draft or attachments", async () => {
    await change(`drafts/${draft.draftId}`, "PUT", draft);
    enqueue.mockRejectedValueOnce(new Error("Queue acknowledgement lost"));
    await expect(submit()).rejects.toThrow("acknowledgement lost");
    const [original] = enqueue.mock.calls[0];
    expect(await (await submit()).json()).toEqual({ id: original.id, status: "queued", duplicate: true });
    expect(enqueue.mock.calls[1][0]).toEqual(original);
    const first = job(original), second = job(original);
    await consume(first, second);
    expect(first.ack).toHaveBeenCalledOnce();
    expect(second.ack).toHaveBeenCalledOnce();
    expect(deliver).toHaveBeenCalledOnce();
    expect(deliver.mock.calls[0][0].attachments).toMatchObject([{ filename: "notes.txt", content: btoa("version one") }]);
    expect(await db.prepare("SELECT COUNT(*) AS n FROM drafts").first("n")).toBe(0);
    expect(await db.prepare("SELECT COUNT(*) AS n FROM attachments").first("n")).toBe(1);
    expect(await (await submit()).json()).toMatchObject({ status: "accepted", duplicate: true });
    expect(enqueue).toHaveBeenCalledTimes(2);
  });

  it("retries a transient storage read before delivery, then submits the message only once", async () => {
    await submit();
    const [queued] = enqueue.mock.calls[0];
    const attempt = job(queued);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(bucket, "get").mockRejectedValueOnce(new Error("Temporary storage outage"));
    await consume(attempt);
    expect(attempt.retry).toHaveBeenCalledWith({ delaySeconds: 30 });
    expect(attempt.ack).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
    expect(await db.prepare("SELECT status FROM messages").first("status")).toBe("queued");
    await consume(job(queued), job(queued));
    expect(deliver).toHaveBeenCalledOnce();
    expect(await db.prepare("SELECT status FROM messages").first("status")).toBe("accepted");
  });

  it("allows only one consumer to claim delivery when two copies are processed concurrently", async () => {
    await submit();
    const [queued] = enqueue.mock.calls[0];
    const first = job(queued), second = job(queued);
    await Promise.all([consume(first), consume(second)]);
    expect(deliver).toHaveBeenCalledOnce();
    expect(first.ack).toHaveBeenCalledOnce();
    expect(second.ack).toHaveBeenCalledOnce();
    expect(await db.prepare("SELECT status FROM messages").first("status")).toBe("accepted");
  });

  it.each([
    ["E_INTERNAL_SERVER_ERROR", "send_unknown"],
    ["E_INVALID_RECIPIENT", "send_failed"],
  ])("does not repeat delivery after the provider returns %s", async (code, status) => {
    await submit();
    deliver.mockRejectedValueOnce(Object.assign(new Error("Provider rejected this request"), { code }));
    const [queued] = enqueue.mock.calls[0];
    const first = job(queued);
    await consume(first, job(queued));
    expect(first.retry).not.toHaveBeenCalled();
    expect(first.ack).toHaveBeenCalledOnce();
    expect(deliver).toHaveBeenCalledOnce();
    expect(await (await submit()).json()).toMatchObject({ status, duplicate: true });
    expect(enqueue).toHaveBeenCalledOnce();
  });

  it("keeps a failed job from holding up the rest of a queue batch", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await submit();
    await db.prepare(`INSERT INTO messages(id, mailbox, direction, folder, status, received_at, raw_key)
      VALUES ('missing-raw', ?, 'inbound', 'inbox', 'pending', 100, 'messages/missing-raw/original.eml')`).bind(draft.from).run();
    const missing = job({ kind: "ingest", id: "missing-raw" });
    const valid = job(enqueue.mock.calls[0][0]);
    await consume(missing, valid);
    expect(missing.retry).toHaveBeenCalledOnce();
    expect(missing.ack).not.toHaveBeenCalled();
    expect(valid.ack).toHaveBeenCalledOnce();
    expect(valid.retry).not.toHaveBeenCalled();
    expect(deliver).toHaveBeenCalledOnce();
  });
});

describe("Drive storage recovery", () => {
  const id = crypto.randomUUID();
  const path = `drive/files/${id}`;
  const put = (version: number, body: string) => api(path, {
    method: "PUT", body, headers: {
      "Content-Type": "application/octet-stream", "X-Flare-Name": "Notes.txt", "X-Flare-Version": String(version),
    },
  });
  const key = () => db.prepare("SELECT object_key FROM drive_files WHERE id=?").bind(id).first<string>("object_key");

  it("keeps the winning revision when two editors save the same version", async () => {
    await put(0, "draft");
    const old = (await key())!;
    const writes = await Promise.allSettled([put(1, "one"), put(1, "two")]);
    expect(writes.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(writes.find((r) => r.status === "rejected")?.reason).toMatchObject({ status: 409 });
    expect(await downloadText(`${path}/download?version=2`)).toBe(writes[0].status === "fulfilled" ? "one" : "two");
    expect(await bucket.head(old)).toBeNull();
    expect(await bucket.head((await key())!)).not.toBeNull();
    await expect(api(`${path}/download?version=1`)).rejects.toMatchObject({ status: 409 });
  });

  it("retires obsolete bytes on the next write if the first cleanup fails", async () => {
    await put(0, "original");
    const old = await key();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(bucket, "delete").mockRejectedValueOnce(new Error("Try later"));
    expect((await put(1, "second")).status).toBe(200);
    expect(await db.prepare("SELECT object_key FROM drive_cleanup").first("object_key")).toBe(old);
    expect(await downloadText(`${path}/download`)).toBe("second");
    await put(2, "third");
    expect(await bucket.head(old!)).toBeNull();
    expect(await db.prepare("SELECT * FROM drive_cleanup").first()).toBeNull();
    expect(await downloadText(`${path}/download`)).toBe("third");
  });

  it("distinguishes empty files from missing bytes and unsatisfiable ranges", async () => {
    await put(0, "");
    const response = await api(`${path}/download`);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Length")).toBe("0");
    expect((await response.arrayBuffer()).byteLength).toBe(0);
    const partial = await api(`${path}/download`, { headers: { Range: "bytes=0-" } });
    expect(partial.status).toBe(416);
    expect(partial.headers.get("Content-Range")).toBe("bytes */0");
    await bucket.delete((await key())!);
    await expect(api(`${path}/download`)).rejects.toMatchObject({ status: 503 });
    expect(await (await api(path)).json()).toMatchObject({ file: { id, version: 1, size: 0 } });
  });
});

describe("stable paging across equal timestamps", () => {
  it("returns all matching mail, draft and Drive IDs exactly once across the page boundary", async () => {
    const ids = Array.from({ length: 53 }, () => crypto.randomUUID());
    const mail = db.prepare(`INSERT INTO messages(id, mailbox, direction, folder, status, subject, received_at)
      VALUES (?, ?, 'inbound', 'inbox', 'ready', 'Planning notes', 1000)`);
    const file = db.prepare(`INSERT INTO drive_files(id, owner, name, object_key, size, modified, version)
      VALUES (?, ?, 'Plan.txt', ?, 42, 1000, 1)`);
    const insertDraft = db.prepare("INSERT INTO drafts(id,payload_json,updated_at) VALUES (?,?,1000)");
    await db.batch(ids.map((id) => mail.bind(id, draft.from)));
    await db.batch(ids.map((id) => file.bind(id, "owner", `drive/${id}/revision`)));
    await db.batch(ids.map((id) => insertDraft.bind(id, JSON.stringify({ ...draft, draftId: id }))));
    await insertDraft.bind("other-mailbox", JSON.stringify({ ...draft, from: "other@example.org" })).run();
    const pages = async (offset: number) => {
      const messages = await (await api(`messages?q=plan&unread=1&offset=${offset}`)).json<{ messages: { id: string }[]; hasMore: boolean }>();
      const drafts = await (await api(`drafts?mailbox=${draft.from}&offset=${offset}`)).json<{ drafts: { id: string }[]; hasMore: boolean }>();
      const drive = await (await api(`drive/files?sort=size&kind=notes&offset=${offset}`)).json<DrivePage>();
      for (const page of [messages, drafts, drive]) expect(page.hasMore).toBe(offset === 0);
      return { mail: messages.messages.map((m) => m.id), drafts: drafts.drafts.map((d) => d.id), drive: drive.files.map((f) => f.id) };
    };
    const first = await pages(0), last = await pages(50);
    expect(first.mail).toHaveLength(50);
    expect(first.drafts).toHaveLength(50);
    expect(first.drive).toHaveLength(50);
    expect(first.drive.concat(last.drive)).toEqual([...ids].sort());
    expect(first.mail.concat(last.mail)).toEqual([...ids].sort().reverse());
    expect(first.drafts.concat(last.drafts)).toEqual([...ids].sort().reverse());
    for (const name of ["messages", "drafts"]) {
      for (const offset of ["-1", "0.5", "invalid", "1000001"]) {
        await expect(api(`${name}?offset=${offset}`)).rejects.toMatchObject({ status: 400 });
      }
    }
  });

  it("keeps calendar events past the 200th row in a combined iCalendar export", async () => {
    const ids = Array.from({ length: 201 }, () => crypto.randomUUID());
    const insert = db.prepare(`INSERT INTO calendar_events VALUES (?, 1, 'Planning', '', '', 1, '2028-02-29', '2028-03-01', 'owner')`);
    await db.batch(ids.map((id) => insert.bind(id)));
    const page = async (offset: number) => (await api(`calendar/events?from=2028-02-01&to=2028-03-01&offset=${offset}`))
      .json<{ events: CalendarEvent[]; hasMore: boolean }>();
    const first = await page(0);
    expect(first.hasMore).toBe(true);
    expect(first.events).toHaveLength(200);
    const last = await page(first.events.length);
    expect(last.hasMore).toBe(false);
    const calendar = calendarText([...first.events, ...last.events]);
    expect(calendar.split("\r\n").filter((line) => line.startsWith("UID:"))).toEqual(ids.sort().map((id) => `UID:${id}`));
  });
});
