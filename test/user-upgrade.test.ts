import { env } from "cloudflare:workers";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { expect, it } from "vitest";
import { handleApi } from "../worker/api";
import { resolveAccount } from "../worker/accounts";
import { expireMail } from "../worker/retention";
import type { Account, Env } from "../worker/types";

it("upgrades a populated 0005 installation, preserving owner history, FTS, files and a full grace period", async () => {
  const local = { ...env as unknown as Env & { TEST_MIGRATIONS: D1Migration[] },
    MEMBER_ADDRESSES: "alice@example.com,former@example.com" };
  const { MAIL_DB: db, MAIL_BUCKET: bucket, TEST_MIGRATIONS: migrations } = local;
  await applyD1Migrations(db, migrations.slice(0, 5));
  const file = crypto.randomUUID(), key = `drive/${file}/revision`;
  const object = "messages/old-mail/attachments/0";
  const spamKey = "messages/old-spam/original.eml", trashKey = "messages/old-trash/original.eml";
  const mail = db.prepare(`INSERT INTO messages (id,mailbox,direction,folder,status,subject,received_at)
    VALUES (?,?,'inbound',?,'ready','Originalwork',1)`);
  await db.batch([
    mail.bind("old-mail", "me@example.com", "inbox"),
    mail.bind("old-spam", "former@example.com", "spam"),
    mail.bind("old-trash", "me@example.com", "trash"),
    db.prepare("UPDATE messages SET raw_key=? WHERE id='old-spam'").bind(spamKey),
    db.prepare("UPDATE messages SET raw_key=? WHERE id='old-trash'").bind(trashKey),
    db.prepare("INSERT INTO attachments VALUES ('proof-01','old-mail','proof.txt','text/plain',5,?,NULL)").bind(object),
    db.prepare("INSERT INTO drafts VALUES ('old-draft',?,1)").bind(JSON.stringify({ from: "me@example.com", text: "Legacy" })),
    db.prepare("INSERT INTO spam_rules VALUES ('old-rule','subject','contains','sale','spam',1,1)"),
    db.prepare("INSERT INTO calendar_events VALUES (?,1,'Old booking','','',1,'2027-01-01','2027-01-02')").bind(crypto.randomUUID()),
    db.prepare("INSERT INTO drive_files VALUES (?,?,'old.txt',?,5,1,3,0,0)").bind(file, local.OWNER_EMAIL, key),
    db.prepare("INSERT INTO drive_files VALUES (?,'other@example.net','unrelated.txt','drive/other/key',0,1,1,0,0)")
      .bind(crypto.randomUUID()),
  ]);
  await Promise.all([bucket.put(key, "notes"), bucket.put(object, "proof"),
    bucket.put(spamKey, "old spam"), bucket.put(trashKey, "old trash")]);
  const previous = await db.prepare("SELECT rowid,id FROM messages ORDER BY id").all();
  const start = Date.now();
  await applyD1Migrations(db, migrations);
  expect((await db.prepare("SELECT rowid,id FROM messages WHERE user_id='owner' ORDER BY id").all()).results)
    .toEqual(previous.results);
  const since = await db.prepare("SELECT min(retention_started_at) AS t FROM messages").first<number>("t");
  expect(since).toBeGreaterThanOrEqual(start - 1000);
  await expireMail(local, since! + 30 * 86400000 - 1);
  expect(await db.prepare("SELECT count(*) AS n FROM messages").first("n")).toBe(3);
  expect(await db.prepare("SELECT count(*) AS n FROM messages WHERE retention_started_at IS NOT NULL").first("n")).toBe(2);

  const owner = await resolveAccount(local, local.OWNER_EMAIL, local.ACCESS_TEAM_DOMAIN, "original-owner");
  const api = (account: Account, path: string, init?: RequestInit) =>
    handleApi(new Request(`${local.APP_ORIGIN}/api/${path}`, init), local, account);
  const assign = (address: string) => api(owner, "admin/users", { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ login: "alice@example.net", addresses: [address] }) });
  await expect(assign("former@example.com")).rejects.toMatchObject({ status: 409 });
  expect((await assign("alice@example.com")).status).toBe(201);
  const member = await resolveAccount(local, "alice@example.net", local.ACCESS_TEAM_DOMAIN, "new-member");
  const events = "calendar/events?from=2027-01-01&to=2027-01-31";
  expect(await (await api(owner, "messages?q=Original")).json()).toMatchObject({ messages: [{ id: "old-mail" }] });
  expect(await (await api(owner, "stats")).json()).toMatchObject({ drafts: 1, folders: [
    { folder: "inbox", total: 1 }, { folder: "spam", total: 1 }, { folder: "trash", total: 1 },
  ] });
  expect(await (await api(owner, "drafts")).json()).toMatchObject({ drafts: [{ text: "Legacy" }] });
  expect(await (await api(owner, "spam/rules")).json()).toMatchObject({ rules: [{ pattern: "sale" }] });
  expect(await (await api(owner, events)).json()).toMatchObject({ events: [{ title: "Old booking" }] });
  expect(await (await api(owner, "drive/files")).json()).toMatchObject({ files: [{ name: "old.txt", version: 3 }] });
  for (const [path, text] of [[`drive/files/${file}/download`, "notes"], ["messages/old-mail/attachments/proof-01", "proof"]]) {
    expect(new TextDecoder().decode(await (await api(owner, path)).arrayBuffer())).toBe(text);
    await expect(api(member, path)).rejects.toMatchObject({ status: 404 });
  }
  expect(await (await api(member, "stats")).json()).toEqual({ folders: [], drafts: 0 });
  for (const [path, field] of [["messages?q=Original", "messages"], ["drafts", "drafts"], ["spam/rules", "rules"],
    [events, "events"], ["drive/files", "files"]]) {
    expect(await (await api(member, path)).json()).toMatchObject({ [field]: [] });
  }
  await expireMail(local, since! + 30 * 86400000);
  expect(await bucket.head(spamKey)).toBeNull();
  expect(await bucket.head(trashKey)).toBeTruthy();
  await expireMail(local, since! + 90 * 86400000);
  expect(await bucket.head(trashKey)).toBeNull();
  expect(await bucket.head(key)).toBeTruthy();
  expect(await bucket.head(object)).toBeTruthy();
  expect(await db.prepare("SELECT count(*) AS n FROM messages_fts WHERE messages_fts MATCH 'Originalwork'").first("n")).toBe(1);
  // Losing the last message at a former address cannot make it available for reassignment.
  expect(await (await api(owner, "admin/users")).json()).toMatchObject({ available: [] });
  expect(await db.prepare("PRAGMA foreign_key_check").all()).toMatchObject({ results: [] });
});
