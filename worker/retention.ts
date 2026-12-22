import { retentionMs } from "../shared/retention";
import type { Env } from "./types";

const batchSize = 15;

// One atomic decision per batch. A restore that commits first cancels
// expiration. The FTS, count, attachment and cleanup triggers run together.
export async function expireMail(env: Env, now: number) {
  const db = env.MAIL_DB;
  await db.prepare(`DELETE FROM messages WHERE id IN (
      SELECT id FROM messages
      WHERE ((folder='trash' AND retention_started_at<=?)
         OR (folder='spam' AND retention_started_at<=?))
        AND NOT (direction='outbound' AND status IN ('preparing','queued','sending'))
      ORDER BY retention_started_at, id LIMIT ?
    )`).bind(now - retentionMs.trash, now - retentionMs.spam, batchSize).run();

  // Each prefix contains only this message's original, body, outbound
  // payload and attachments, including any partially archived objects.
  // Keep failed or truncated work for another tick. R2 deletes are idempotent.
  const { results } = await db.prepare(`SELECT id FROM mail_cleanup
    WHERE ready_at<=? AND NOT EXISTS (SELECT 1 FROM messages WHERE messages.id=mail_cleanup.id)
    ORDER BY attempts, rowid LIMIT ?`).bind(now, batchSize).all<{ id: string }>();
  if (!results.length) return;
  const cleanup = await Promise.allSettled(results.map(async ({ id }) => {
    if (!/^[a-zA-Z0-9-]{8,80}$/.test(id)) throw new Error("Invalid mail cleanup identifier.");
    const prefix = `messages/${id}/`;
    const page = await env.MAIL_BUCKET.list({ prefix, limit: 1000 });
    const keys = page.objects.map((object) => object.key);
    if (!keys.every((key) => key.startsWith(prefix))) throw new Error("Unexpected mail cleanup prefix.");
    if (keys.length) await env.MAIL_BUCKET.delete(keys);
    return !page.truncated;
  }));
  const complete: string[] = [], remaining: string[] = [];
  cleanup.forEach((result, i) => {
    (result.status === "fulfilled" && result.value ? complete : remaining).push(results[i].id);
  });
  await db.batch([
    db.prepare("DELETE FROM mail_cleanup WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(complete)),
    db.prepare("UPDATE mail_cleanup SET attempts=attempts+1 WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(remaining)),
  ]);
  if (cleanup.some((result) => result.status === "rejected")) throw new Error("Mail cleanup incomplete. Pending deletions will retry.");
}
