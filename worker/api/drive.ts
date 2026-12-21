import {
  documentTypes, driveEndpoint, driveLimit, fileGroups, fileId, fileOrders, textTypes, validName, type DriveFile,
} from "../../shared/drive";
import { downloadHeaders, HttpError, json, readJson, readLimited } from "../security";
import type { Env } from "../types";

const columns = "id, version, name, size, modified, starred, trashed";
type Row = Omit<DriveFile, "starred" | "trashed"> & { starred: number; trashed: number };
const present = (row: Row): DriveFile => ({ ...row, starred: !!row.starred, trashed: !!row.trashed });
const conflict = () => new HttpError(409, "This file changed or was deleted. Refresh Drive or save a copy.");
const missing = () => new HttpError(404, "File not found.");

async function list(db: D1Database, owner: string, params: URLSearchParams) {
  const view = params.get("view") ?? "all";
  const search = (params.get("q") ?? "").trim();
  const offset = Number(params.get("offset") ?? 0);
  const kind = params.get("kind") || "";
  const order = params.get("sort") || "modified";
  if (!["all", "office", "starred", "trash"].includes(view) || !Number.isSafeInteger(offset) ||
      (kind && !Object.hasOwn(fileGroups, kind)) || !fileOrders.some((item) => item === order) ||
      offset < 0 || offset > 1000000 || search.length > 160) throw new HttpError(400, "Invalid Drive filter.");
  const where = ["owner=?", "trashed=?"];
  const values: (number | string)[] = [owner, Number(view === "trash")];
  if (view === "starred") where.push("starred=1");
  if (kind || view === "office") {
    const formats = kind ? fileGroups[kind as keyof typeof fileGroups] : [...documentTypes, ...textTypes];
    where.push(`(${formats.map(() => "name LIKE ?").join(" OR ")})`);
    values.push(...formats.map((suffix) => `%.${suffix}`));
  }
  if (search) {
    where.push("instr(lower(name), lower(?)) > 0");
    values.push(search);
  }
  const sort = order === "name" ? "name COLLATE NOCASE" : order === "size" ? "size DESC" : "modified DESC";
  const { results } = await db.prepare(
    `SELECT ${columns} FROM drive_files WHERE ${where.join(" AND ")} ORDER BY ${sort}, id LIMIT 51 OFFSET ?`,
  ).bind(...values, offset).all<Row>();
  return json({ files: results.slice(0, 50).map(present), hasMore: results.length > 50 });
}

async function cleanup(env: Env) {
  try {
    const { results } = await env.MAIL_DB.prepare("SELECT object_key FROM drive_cleanup LIMIT 16").all<{ object_key: string }>();
    if (!results.length) return;
    const keys = results.map((row) => row.object_key);
    if (!keys.every((key) => key.startsWith("drive/"))) throw new Error();
    await env.MAIL_BUCKET.delete(keys);
    await env.MAIL_DB.prepare(`DELETE FROM drive_cleanup WHERE object_key IN (${keys.map(() => "?").join(",")})`).bind(...keys).run();
  } catch {
    console.warn(JSON.stringify({ event: "drive_cleanup_pending" }));
  }
}

async function write(request: Request, env: Env, owner: string, id: string) {
  const version = Number(request.headers.get("X-Flare-Version") ?? -1);
  let name: string;
  try { name = decodeURIComponent(request.headers.get("X-Flare-Name") || ""); }
  catch { throw new HttpError(400, "Invalid file name."); }
  if (!validName(name) || version < 0 || !Number.isSafeInteger(version)) throw new HttpError(400, "Invalid file name or version.");
  if (request.headers.get("Content-Type") !== "application/octet-stream") throw new HttpError(415, "Expected a file.");
  if (Number(request.headers.get("Content-Length")) > driveLimit) throw new HttpError(413, "Files can be up to 16 MiB.");
  const bytes = await readLimited(request.body, driveLimit, "Files can be up to 16 MiB.");
  const key = `drive/${id}/${crypto.randomUUID()}`;
  await env.MAIL_BUCKET.put(key, bytes);
  // Never delete the new object on an ambiguous D1 transport error. Only an
  // explicit lost compare-and-swap proves that this object wasn't adopted.
  const db = env.MAIL_DB;
  const fields = [name, key, bytes.byteLength, Date.now(), owner, id];
  const row = await (version === 0
    ? db.prepare(`INSERT INTO drive_files(name, object_key, size, modified, owner, id, version)
        VALUES (?,?,?,?,?,?,1) ON CONFLICT(id) DO NOTHING RETURNING ${columns}`).bind(...fields)
    : db.prepare(`UPDATE drive_files SET name=?,object_key=?,size=?,modified=?,version=version+1
        WHERE owner=? AND id=? AND version=? AND trashed=0 RETURNING ${columns}`).bind(...fields, version)
  ).first<Row>();
  if (!row) {
    await db.prepare("INSERT INTO drive_cleanup VALUES (?)").bind(key).run();
    await cleanup(env);
    throw conflict();
  }
  await cleanup(env);
  return json({ file: present(row) }, version ? 200 : 201);
}

export async function handleDrive(request: Request, env: Env, owner: string) {
  const { pathname, searchParams } = new URL(request.url);
  const db = env.MAIL_DB;
  const method = request.method;
  if (pathname === driveEndpoint && method === "GET") return list(db, owner, searchParams);
  const [id, action, ...extra] = pathname.slice(driveEndpoint.length + 1).split("/");
  if (!pathname.startsWith(`${driveEndpoint}/`) || !fileId.test(id) || extra.length) throw missing();
  if (method === "GET") {
    if (action && action !== "download") throw missing();
    const row = await db.prepare(`SELECT ${columns},object_key FROM drive_files WHERE owner=? AND id=? AND trashed=0`)
      .bind(owner, id).first<Row & { object_key: string }>();
    if (!row) throw missing();
    const { object_key, ...file } = row;
    if (!action) return json({ file: present(file) });
    if (searchParams.has("version") && Number(searchParams.get("version")) !== row.version) throw conflict();
    if (!object_key.startsWith(`drive/${id}/`)) throw missing();
    const object = await env.MAIL_BUCKET.get(object_key);
    if (!object || object.size !== row.size) throw new HttpError(503, "File contents unavailable. Try again later.");
    return new Response(object.body, { headers: downloadHeaders(row.name) });
  }
  if (action !== undefined) throw missing();
  if (method === "PUT") return write(request, env, owner, id);
  if (method !== "PATCH" && method !== "DELETE") throw missing();
  const input = await readJson<Record<string, unknown>>(request, 2048);
  const version = input?.version;
  if (!Number.isSafeInteger(version) || typeof version !== "number" || version < 1) throw new HttpError(400, "Invalid file version.");
  const keys = Object.keys(input);
  if (method === "DELETE" && keys.length === 1) {
    const result = await db.prepare("DELETE FROM drive_files WHERE owner=? AND id=? AND version=? AND trashed=1")
      .bind(owner, id, version).run();
    if (!result.meta.changes) throw conflict();
    await cleanup(env);
    return json({ ok: true });
  }
  const field = keys.find((key) => key !== "version");
  if (method !== "PATCH" || keys.length !== 2 || !field || !["name", "starred", "trashed"].includes(field) ||
      (field === "name" ? !validName(input.name) : typeof input[field] !== "boolean")) {
    throw new HttpError(400, "Invalid file change.");
  }
  const row = await db.prepare(`UPDATE drive_files SET ${field}=?,modified=?,version=version+1
    WHERE owner=? AND id=? AND version=? AND trashed=? RETURNING ${columns}`)
    .bind(field === "name" ? input.name : Number(input[field]), Date.now(), owner, id, version,
      Number(field === "trashed" && !input.trashed)).first<Row>();
  if (!row) throw conflict();
  return json({ file: present(row) });
}
