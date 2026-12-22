import { HttpError } from "../security";
import type { Account, Env, MessageRow } from "../types";
import { FOLDERS } from "../constants";
import { validId } from "../validation";

export const SUMMARY_COLUMNS = `id,mailbox,direction,folder,status,from_address,from_name,to_json,cc_json,
  subject,snippet,received_at,unread,starred,size,attachment_count,error_code,forward_status,
  spam_reason,blocked_remote_count`;

export { FOLDERS };

export function pageOffset(url: URL) {
  const offset = Number(url.searchParams.get("offset") || 0);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1000000) {
    throw new HttpError(400, "Invalid offset.");
  }
  return offset;
}

export function mailboxFilter(url: URL, account: Account, column: "mailbox" | "json_extract(payload_json,'$.from')" = "mailbox") {
  const { addresses } = account;
  const domain = (url.searchParams.get("domain") || "").trim().toLowerCase();
  const mailbox = url.searchParams.get("mailbox") || "";
  if (domain && !addresses.some((address) => address.split("@")[1] === domain)) {
    throw new HttpError(400, "This mail domain is not configured.");
  }
  if (mailbox && (!addresses.includes(mailbox) || (domain && mailbox.split("@")[1] !== domain))) {
    throw new HttpError(400, "Invalid mailbox for this domain.");
  }
  const selected = mailbox ? [mailbox] : domain ? addresses.filter((address) => address.split("@")[1] === domain) : [];
  const where = ["user_id=?"], params = [account.id];
  if (selected.length) {
    where.push(`${column} IN (SELECT value FROM json_each(?))`);
    params.push(JSON.stringify(selected));
  }
  return { where, params };
}

export function summary(row: Record<string, unknown>) {
  const { to_json, cc_json, bcc_json, ...rest } = row;
  return {
    ...rest,
    to: JSON.parse(String(to_json || "[]")),
    cc: JSON.parse(String(cc_json || "[]")),
    ...(bcc_json !== undefined && { bcc: JSON.parse(String(bcc_json || "[]")) }),
  };
}

export async function messageRow(id: string, env: Env, userId: string) {
  const row = await env.MAIL_DB.prepare("SELECT * FROM messages WHERE user_id=? AND id=?")
    .bind(userId, validId(id)).first<MessageRow>();
  if (!row) throw new HttpError(404, "Message not found.");
  return row;
}
