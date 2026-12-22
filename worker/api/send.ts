import { archiveOutbound, enforceSendLimit } from "../outbound";
import { base64 } from "../encoding";
import { hash } from "../crypto";
import { HttpError, json, readLimited } from "../security";
import type { Account, Env, OutboundAttachment } from "../types";
import { OWNER } from "../accounts";
import { MAX_ATTACHMENTS, MAX_REQUEST } from "../constants";
import { safeFilename } from "../encoding";
import { validateSend } from "../validation";

export async function submitMessage(request: Request, env: Env, account: Account) {
  if (env.SENDING_ENABLED !== "true") {
    throw new HttpError(409, "Sending is locked until Email Sending onboarding and permitted use are confirmed.");
  }

  const sendKey = request.headers.get("Idempotency-Key") || "";
  if (!/^[a-zA-Z0-9-]{16,80}$/.test(sendKey)) throw new HttpError(400, "A unique send key is required.");
  const contentType = request.headers.get("Content-Type") || "";
  if (!/^multipart\/form-data(?:\s*;|$)/i.test(contentType)) {
    throw new HttpError(415, "Expected a message upload.");
  }

  const bytes = await readLimited(request.body, MAX_REQUEST);
  let form: FormData;
  try {
    form = await new Response(bytes, { headers: { "Content-Type": contentType } }).formData();
  } catch {
    throw new HttpError(400, "Invalid message upload.");
  }

  const message = form.get("message");
  if (typeof message !== "string") throw new HttpError(400, "Missing message.");
  let input: unknown;
  try {
    input = JSON.parse(message);
  } catch {
    throw new HttpError(400, "Invalid message.");
  }
  const payload = validateSend(input, account.addresses);
  const attachments = await parseAttachments(form);
  const payloadHash = await hash(JSON.stringify({ payload, attachments }));
  // Legacy owner keys and rate buckets remain valid across the upgrade.
  // The client key alphabet excludes the namespace separator.
  const storedKey = account.id === OWNER ? sendKey : `${account.id}:${sendKey}`;
  const id = await hash(account.id === OWNER ? `${account.login}:${sendKey}` : `outbound:${storedKey}`);

  const claim = await env.MAIL_DB.prepare(
    `INSERT OR IGNORE INTO messages
     (id,mailbox,direction,folder,status,from_address,to_json,cc_json,bcc_json,subject,snippet,
      search_text,received_at,unread,size,send_key,payload_hash,in_reply_to,references_header,user_id,user_revision)
     SELECT ?,?,'outbound','sent','preparing',?,?,?,?,?,?,?,?,0,?,?,?,?,?,?,?
     WHERE NOT EXISTS (SELECT 1 FROM retired_sends WHERE id=?) RETURNING id`,
  ).bind(id, payload.from, payload.from, JSON.stringify(payload.to), JSON.stringify(payload.cc),
    JSON.stringify(payload.bcc), payload.subject, payload.text.replace(/\s+/g, " ").slice(0, 200),
    payload.text, Date.now(), bytes.byteLength, storedKey, payloadHash,
    payload.inReplyTo || "", payload.references || "", account.id, account.revision, id).first();

  if (!claim) return duplicateSend(storedKey, payloadHash, env, account.id);

  try {
    await enforceSendLimit(env, account.id === OWNER ? account.login : account.id);
    await archiveOutbound(id, payload, attachments, env, account.id);
  } catch (error) {
    await env.MAIL_DB.prepare("UPDATE messages SET status='send_failed',error_code='PREPARATION_FAILED' WHERE user_id=? AND id=?")
      .bind(account.id, id).run();
    throw error;
  }
  await env.MAIL_QUEUE.send({ kind: "send", id });
  return json({ id, status: "queued" }, 202);
}

async function parseAttachments(form: FormData): Promise<OutboundAttachment[]> {
  const files = form.getAll("attachment");
  if (files.length > 10) throw new HttpError(400, "Attach at most 10 files.");

  let total = 0;
  const attachments: OutboundAttachment[] = [];
  for (const file of files) {
    if (typeof file === "string") throw new HttpError(400, "Invalid attachment.");
    total += file.size;
    if (total > MAX_ATTACHMENTS) throw new HttpError(413, "Attachments must total at most 10 MiB.");
    attachments.push({
      filename: safeFilename(file.name),
      type: /^[\w.+-]+\/[\w.+-]+$/.test(file.type) ? file.type : "application/octet-stream",
      content: base64(new Uint8Array(await file.arrayBuffer())),
      disposition: "attachment",
    });
  }
  return attachments;
}

async function duplicateSend(sendKey: string, payloadHash: string, env: Env, userId: string) {
  const existing = await env.MAIL_DB.prepare("SELECT id,status,payload_hash FROM messages WHERE user_id=? AND send_key=?")
    .bind(userId, sendKey).first<{ id: string; status: string; payload_hash: string }>();
  if (!existing || existing.payload_hash !== payloadHash) {
    throw new HttpError(409, "This send key belongs to a different message.");
  }
  if (existing.status === "queued") await env.MAIL_QUEUE.send({ kind: "send", id: existing.id });
  return json({ id: existing.id, status: existing.status, duplicate: true }, 202);
}
