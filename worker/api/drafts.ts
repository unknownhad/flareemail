import { HttpError, json, readJson } from "../security";
import type { Env } from "../types";
import { validId, validateSend } from "../validation";
import { mailboxFilter, pageOffset } from "./common";

export async function handleDrafts(request: Request, env: Env): Promise<Response | undefined> {
  const url = new URL(request.url);
  const { pathname } = url;
  const { method } = request;
  if (pathname === "/api/drafts" && method === "GET") {
    const scope = mailboxFilter(url, env, "json_extract(payload_json,'$.from')");
    const { results } = await env.MAIL_DB.prepare(
      `SELECT * FROM drafts${scope.where.length ? ` WHERE ${scope.where.join(" AND ")}` : ""}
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
    const payload = validateSend(await readJson(request), env, true);
    const serialized = JSON.stringify(payload);
    await env.MAIL_DB.prepare(
      "INSERT INTO drafts(id,payload_json,updated_at) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET payload_json=?,updated_at=?",
    ).bind(id, serialized, Date.now(), serialized, Date.now()).run();
    return json({ id });
  }
  if (method === "DELETE") {
    await env.MAIL_DB.prepare("DELETE FROM drafts WHERE id=?").bind(id).run();
    return json({ ok: true });
  }
  throw new HttpError(404, "Not found.");
}
