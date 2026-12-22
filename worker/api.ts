import { handleDrafts } from "./api/drafts";
import { handleCalendar } from "./api/calendar";
import { handleDrive } from "./api/drive";
import { handleMessages } from "./api/messages";
import { submitMessage } from "./api/send";
import { handleSpam } from "./api/spam";
import { handleUsers } from "./api/users";
import { HttpError, json } from "./security";
import type { Account, Env } from "./types";
import { MAX_ATTACHMENTS } from "./constants";
import { OWNER } from "./accounts";
import { mailboxFilter } from "./api/common";

export async function handleApi(request: Request, env: Env, account: Account) {
  const url = new URL(request.url);
  const { pathname } = url;
  const { method } = request;
  const workspace = `${account.id}:${account.revision}`;
  const expected = request.headers.get("X-Flare-Workspace");
  // An old tab can outlive a change of Access cookies. This precondition
  // can reject a request but can never select its identity or grant access.
  // The single-user browser client also sent X-Requested-With. Require it
  // to reload after deployment before it can read or save workspace data.
  const bootstrap = pathname === "/api/session" && method === "GET";
  const ajax = request.headers.get("X-Requested-With") === "XMLHttpRequest";
  if (expected !== null ? expected !== workspace : ajax && !bootstrap) {
    throw new HttpError(401, "The signed-in account changed. Reload to open your workspace.");
  }

  if (bootstrap) {
    return json({
      owner: account.login,
      workspace,
      admin: account.id === OWNER,
      addresses: account.addresses,
      sendingEnabled: env.SENDING_ENABLED === "true",
      maxAttachmentBytes: MAX_ATTACHMENTS,
      version: "0.1.0",
    });
  }

  if (pathname.startsWith("/api/admin/")) return handleUsers(request, env, account);

  if (pathname === "/api/stats" && method === "GET") {
    const messages = mailboxFilter(url, account);
    const draftScope = mailboxFilter(url, account, "json_extract(payload_json,'$.from')");
    const { results } = await env.MAIL_DB.prepare(
      `SELECT folder, SUM(total) AS total, SUM(unread) AS unread FROM mail_counts
       WHERE ${[...messages.where, "total > 0"].join(" AND ")} GROUP BY folder`,
    ).bind(...messages.params).all();
    const drafts = await env.MAIL_DB.prepare(
      `SELECT COUNT(*) AS total FROM drafts WHERE ${draftScope.where.join(" AND ")}`,
    ).bind(...draftScope.params).first<{ total: number }>();
    return json({ folders: results, drafts: drafts?.total || 0 });
  }

  if (pathname.startsWith("/api/calendar/")) return handleCalendar(request, env, account.id);
  if (pathname.startsWith("/api/drive/")) return handleDrive(request, env, account.id);

  const spamResponse = await handleSpam(request, env, account.id);
  if (spamResponse) return spamResponse;

  const messageResponse = await handleMessages(request, env, account);
  if (messageResponse) return messageResponse;

  if (pathname === "/api/send" && method === "POST") {
    return submitMessage(request, env, account);
  }

  const draftResponse = await handleDrafts(request, env, account);
  if (draftResponse) return draftResponse;

  throw new HttpError(404, "Not found.");
}
