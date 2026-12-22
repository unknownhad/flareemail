import { dayMs, eventLimits, isDay, type CalendarEvent } from "../../shared/calendar";
import { HttpError, json, readJson } from "../security";
import type { Env } from "../types";

const endpoint = "/api/calendar/events";
const columns = "id, version, title, location, notes, all_day AS allDay, starts_at AS start, ends_at AS end";
type Row = Omit<CalendarEvent, "allDay"> & { allDay: number };
const present = (row: Row): CalendarEvent => ({ ...row, allDay: !!row.allDay });

function isInstant(value: unknown): value is string {
  return typeof value === "string" && /^[1-9]\d{3}-\d\d-\d\dT\d\d:\d\d:00\.000Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

function field(value: unknown, key: keyof typeof eventLimits) {
  if (typeof value !== "string" || value.length > eventLimits[key] ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value) || (key !== "notes" && /[\r\n\t]/.test(value))) {
    throw new HttpError(400, `Invalid event ${key}.`);
  }
  return value.trim();
}

function parseEvent(input: Record<string, unknown>) {
  const { allDay, start, end } = input;
  const title = field(input.title, "title");
  if (!title) throw new HttpError(400, "Enter an event title.");
  const valid = allDay ? isDay : isInstant;
  if (typeof allDay !== "boolean" || !valid(start) || !valid(end) || end <= start) {
    throw new HttpError(400, "Choose a valid start and a later end.");
  }
  return { title, location: field(input.location, "location"), notes: field(input.notes, "notes"), allDay, start, end };
}

async function listEvents(params: URLSearchParams, db: D1Database, userId: string) {
  // Local dates and the corresponding instants can have different offsets at
  // opposite ends of a month. The browser supplies both local midnights.
  const from = params.get("from"), to = params.get("to");
  const start = params.get("start") ?? `${from}T00:00:00.000Z`;
  const end = params.get("end") ?? `${to}T00:00:00.000Z`;
  const offset = Number(params.get("offset") ?? 0);
  if (!isDay(from) || !isDay(to) || from >= to || Date.parse(to) - Date.parse(from) > 42 * dayMs ||
    !isInstant(start) || !isInstant(end) || start >= end ||
    Math.abs(Date.parse(start) - Date.parse(from)) > dayMs || Math.abs(Date.parse(end) - Date.parse(to)) > dayMs ||
    !Number.isSafeInteger(offset) || offset < 0 || offset > 1000000) {
    throw new HttpError(400, "Choose a calendar range of up to six weeks.");
  }
  const { results } = await db.prepare(
    `SELECT ${columns} FROM calendar_events
     WHERE user_id=? AND ((all_day=1 AND starts_at < ? AND ends_at > ?) OR (all_day=0 AND starts_at < ? AND ends_at > ?))
     ORDER BY starts_at, id LIMIT 201 OFFSET ?`,
  ).bind(userId, to, from, end, start, offset).all<Row>();
  return json({ events: results.slice(0, 200).map(present), hasMore: results.length > 200 });
}

export async function handleCalendar(request: Request, env: Env, userId: string) {
  const { pathname, searchParams } = new URL(request.url);
  const db = env.MAIL_DB;
  if (pathname === endpoint && request.method === "GET") return listEvents(searchParams, db, userId);
  const id = pathname.match(/^\/api\/calendar\/events\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/)?.[1];
  if (!id || !["PUT", "DELETE"].includes(request.method)) throw new HttpError(404, "Calendar route not found.");

  const input = await readJson<Record<string, unknown>>(request, 32768);
  const deleting = request.method === "DELETE";
  const keys = deleting ? ["version"] : ["version", "title", "location", "notes", "allDay", "start", "end"];
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some((key) => !keys.includes(key)) ||
    typeof input.version !== "number" || !Number.isSafeInteger(input.version) || input.version < (deleting ? 1 : 0)) {
    throw new HttpError(400, "Invalid calendar change.");
  }
  const conflict = new HttpError(409, "This event changed or was deleted. Close the editor and refresh your calendar.");
  if (deleting) {
    const result = await db.prepare("DELETE FROM calendar_events WHERE user_id=? AND id=? AND version=?")
      .bind(userId, id, input.version).run();
    if (!result.meta.changes) throw conflict;
    return json({ ok: true });
  }

  const event = parseEvent(input);
  const fields = [event.title, event.location, event.notes, Number(event.allDay), event.start, event.end];
  // A stable client ID prevents duplicate creates on a lost response. Check
  // the version in the write itself so a stale tab can't overwrite an edit.
  const statement = input.version === 0
    ? db.prepare(`INSERT INTO calendar_events (user_id,id,version,title,location,notes,all_day,starts_at,ends_at)
        VALUES (?,?,1,?,?,?,?,?,?) ON CONFLICT(user_id,id) DO NOTHING RETURNING ${columns}`).bind(userId, id, ...fields)
    : db.prepare(`UPDATE calendar_events SET version=version+1,title=?,location=?,notes=?,all_day=?,starts_at=?,ends_at=?
        WHERE user_id=? AND id=? AND version=? RETURNING ${columns}`).bind(...fields, userId, id, input.version);
  const row = await statement.first<Row>();
  if (row) return json({ event: present(row) }, input.version === 0 ? 201 : 200);

  const existing = await db.prepare(`SELECT ${columns} FROM calendar_events WHERE user_id=? AND id=?`)
    .bind(userId, id).first<Row>();
  if (existing && existing.version === input.version + 1) {
    const current = present(existing);
    if ((Object.keys(event) as (keyof typeof event)[]).every((key) => current[key] === event[key])) {
      return json({ event: current });
    }
  }
  throw conflict;
}
