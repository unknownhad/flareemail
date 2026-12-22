-- All pre-migration rows belong to the original installation. Bind its
-- independent login and Access subject on the first verified owner request.
CREATE TABLE workspace_users (
  id TEXT PRIMARY KEY,
  login TEXT COLLATE NOCASE UNIQUE,
  issuer TEXT,
  subject TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  revision INTEGER NOT NULL DEFAULT 1,
  UNIQUE (issuer, subject),
  CHECK (id = 'owner' OR login IS NOT NULL),
  CHECK ((issuer IS NULL) = (subject IS NULL)),
  CHECK (id <> 'owner' OR active = 1)
);
INSERT INTO workspace_users (id) VALUES ('owner');

-- An address stays reserved even when its account is suspended or the
-- deployment allowlist changes. No API transfers addresses or history.
CREATE TABLE mailboxes (
  address TEXT COLLATE NOCASE PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES workspace_users(id)
);
CREATE INDEX user_mailboxes ON mailboxes(user_id, address);
INSERT OR IGNORE INTO mailboxes SELECT DISTINCT lower(mailbox), 'owner' FROM messages;
INSERT OR IGNORE INTO mailboxes
  SELECT DISTINCT lower(json_extract(payload_json, '$.from')), 'owner'
  FROM drafts WHERE json_valid(payload_json) AND json_type(payload_json, '$.from') = 'text';

-- Keep the original message rowids (FTS), attachment references, immutable
-- R2 keys and in-flight queue IDs. Legacy inserts during rollout are owner-only.
ALTER TABLE messages ADD COLUMN user_id TEXT NOT NULL DEFAULT 'owner';
ALTER TABLE messages ADD COLUMN user_revision INTEGER NOT NULL DEFAULT 1;
CREATE INDEX user_folder_date ON messages(user_id, folder, received_at DESC, id DESC);
CREATE INDEX user_date ON messages(user_id, received_at DESC, id DESC);
CREATE INDEX user_starred_date ON messages(user_id, received_at DESC, id DESC) WHERE starred = 1;

DROP TRIGGER mail_counts_insert;
DROP TRIGGER mail_counts_delete;
DROP TRIGGER mail_counts_move;
DROP TRIGGER mail_counts_read;
ALTER TABLE mail_counts RENAME TO legacy_counts;
CREATE TABLE mail_counts (
  user_id TEXT NOT NULL,
  mailbox TEXT NOT NULL,
  folder TEXT NOT NULL,
  total INTEGER NOT NULL,
  unread INTEGER NOT NULL,
  PRIMARY KEY (user_id, mailbox, folder)
);
INSERT INTO mail_counts SELECT 'owner', mailbox, folder, total, unread FROM legacy_counts;
DROP TABLE legacy_counts;
CREATE TRIGGER mail_counts_insert AFTER INSERT ON messages BEGIN
  INSERT INTO mail_counts VALUES (NEW.user_id, NEW.mailbox, NEW.folder, 1, NEW.unread)
  ON CONFLICT(user_id, mailbox, folder) DO UPDATE SET total = total + 1, unread = unread + NEW.unread;
END;
CREATE TRIGGER mail_counts_delete AFTER DELETE ON messages BEGIN
  UPDATE mail_counts SET total = total - 1, unread = unread - OLD.unread
  WHERE user_id = OLD.user_id AND mailbox = OLD.mailbox AND folder = OLD.folder;
END;
CREATE TRIGGER mail_counts_change AFTER UPDATE OF user_id, mailbox, folder, unread ON messages
WHEN OLD.user_id <> NEW.user_id OR OLD.mailbox <> NEW.mailbox OR OLD.folder <> NEW.folder OR OLD.unread <> NEW.unread BEGIN
  UPDATE mail_counts SET total = total - 1, unread = unread - OLD.unread
  WHERE user_id = OLD.user_id AND mailbox = OLD.mailbox AND folder = OLD.folder;
  INSERT INTO mail_counts VALUES (NEW.user_id, NEW.mailbox, NEW.folder, 1, NEW.unread)
  ON CONFLICT(user_id, mailbox, folder) DO UPDATE SET total = total + 1, unread = unread + NEW.unread;
END;

-- Client-chosen identifiers are local to one workspace.
ALTER TABLE drafts RENAME TO legacy_drafts;
CREATE TABLE drafts (
  id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  user_id TEXT NOT NULL DEFAULT 'owner' REFERENCES workspace_users(id),
  PRIMARY KEY (user_id, id)
);
INSERT INTO drafts (id, payload_json, updated_at) SELECT id, payload_json, updated_at FROM legacy_drafts;
DROP TABLE legacy_drafts;
CREATE INDEX user_drafts ON drafts(user_id, updated_at DESC, id DESC);

ALTER TABLE spam_rules ADD COLUMN user_id TEXT NOT NULL DEFAULT 'owner';
DROP INDEX spam_rules_unique;
CREATE UNIQUE INDEX spam_rules_unique ON spam_rules(user_id, field, operator, pattern);
CREATE INDEX user_spam_enabled ON spam_rules(user_id, enabled, created_at);

ALTER TABLE calendar_events RENAME TO legacy_events;
CREATE TABLE calendar_events (
  id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  title TEXT NOT NULL,
  location TEXT NOT NULL,
  notes TEXT NOT NULL,
  all_day INTEGER NOT NULL CHECK (all_day IN (0,1)),
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL CHECK (ends_at > starts_at),
  user_id TEXT NOT NULL DEFAULT 'owner' REFERENCES workspace_users(id),
  PRIMARY KEY (user_id, id)
);
INSERT INTO calendar_events (id, version, title, location, notes, all_day, starts_at, ends_at)
  SELECT id, version, title, location, notes, all_day, starts_at, ends_at FROM legacy_events;
DROP TABLE legacy_events;
CREATE INDEX user_events_range ON calendar_events(user_id, all_day, ends_at, starts_at);

-- Only adopt legacy Drive rows matching the verified original owner. File
-- versions and R2 objects stay in place; members always use generated IDs.
CREATE TRIGGER bind_owner_drive AFTER UPDATE OF login ON workspace_users
WHEN NEW.id = 'owner' AND OLD.login IS NULL AND NEW.login IS NOT NULL BEGIN
  UPDATE drive_files SET owner = 'owner' WHERE owner = NEW.login COLLATE NOCASE;
END;
