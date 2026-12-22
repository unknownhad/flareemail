import { HttpError, json, readJson } from "../security";
import type { Account, Env } from "../types";
import { validId, validateSend } from "../validation";
import { mailboxFilter, pageOffset } from "./common";

export async function handleDrafts(request: Request, env: Env, account: Account): Promise<Response | undefined> {
  const url = new URL(request.url);
  const { pathname } = url;
  const { method } = request;
  if (pathname === "/api/drafts" && method === "GET") {
    const scope = mailboxFilter(url, account, "json_extract(payload_json,'$.from')");
    const { results } = await env.MAIL_DB.prepare(
      `SELECT id,updated_at,payload_json FROM drafts WHERE ${scope.where.join(" AND ")}
       ORDER BY updated_at DESC,id DESC LIMIT 51 OFFSET ?`,
    ).bind(...scope.params, pageOffset(url)).all();
    return json({
      hasMore: results.length > 50,
      drafts: results.slice(0, 50).map((draft) => ({
        id: draft.id,
        updatedAt: draft.updated_at,
        ...JSON.parse(String(draft.payload_json)),
      })),
    });
  }

  const match = pathname.match(/^\/api\/drafts\/([a-zA-Z0-9-]+)$/);
  if (!match) return undefined;
  const id = validId(match[1]);
  if (method === "PUT") {
    const payload = validateSend(await readJson(request), account.addresses, true);
    const serialized = JSON.stringify(payload);
    await env.MAIL_DB.prepare(
      `INSERT INTO drafts(user_id,id,payload_json,updated_at) VALUES (?,?,?,?)
       ON CONFLICT(user_id,id) DO UPDATE SET payload_json=excluded.payload_json,updated_at=excluded.updated_at`,
    ).bind(account.id, id, serialized, Date.now()).run();
    return json({ id });
  }
  if (method === "DELETE") {
    await env.MAIL_DB.prepare("DELETE FROM drafts WHERE user_id=? AND id=?").bind(account.id, id).run();
    return json({ ok: true });
  }
  throw new HttpError(404, "Not found.");
}
