import { env } from "cloudflare:workers";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { expect, it } from "vitest";
import type { Env } from "../worker/types";

it("upgrades an existing mailbox and backfills each address without changing mail", async () => {
  const { MAIL_DB: db, TEST_MIGRATIONS: migrations } = env as unknown as Env & { TEST_MIGRATIONS: D1Migration[] };
  await applyD1Migrations(db, migrations.slice(0, 2));
  const message = db.prepare(`INSERT INTO messages (id,mailbox,direction,folder,status,subject,received_at,unread,size)
    VALUES (?,?,'inbound',?,'ready','Before upgrade',1000,?,100)`);
  await db.batch([
    message.bind("message-1", "me@example.com", "inbox", 1),
    message.bind("message-2", "me@example.com", "inbox", 0),
    message.bind("message-3", "me@example.com", "archive", 0),
    message.bind("message-4", "support@example.com", "inbox", 1),
  ]);
  await applyD1Migrations(db, migrations);
  expect((await db.prepare("SELECT mailbox,folder,total,unread FROM mail_counts WHERE user_id='owner' ORDER BY mailbox,folder").all()).results).toEqual([
    { mailbox: "me@example.com", folder: "archive", total: 1, unread: 0 },
    { mailbox: "me@example.com", folder: "inbox", total: 2, unread: 1 },
    { mailbox: "support@example.com", folder: "inbox", total: 1, unread: 1 },
  ]);
  expect(await db.prepare("SELECT COUNT(*) AS n FROM messages WHERE subject='Before upgrade'").first("n")).toBe(4);
  expect(await db.prepare("SELECT COUNT(*) AS n FROM calendar_events").first("n")).toBe(0);
});
