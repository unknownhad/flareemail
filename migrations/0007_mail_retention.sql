-- We do not know when old messages entered Trash or Spam. Give them a full
-- retention period starting at upgrade, regardless of the original mail date.
ALTER TABLE messages ADD COLUMN retention_started_at INTEGER;
UPDATE messages SET retention_started_at=CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE folder IN ('trash','spam');
CREATE INDEX messages_retention ON messages(folder, retention_started_at) WHERE retention_started_at IS NOT NULL;

CREATE TRIGGER start_mail_retention AFTER INSERT ON messages
WHEN NEW.folder IN ('trash','spam') AND NEW.retention_started_at IS NULL BEGIN
  UPDATE messages SET retention_started_at=CAST(unixepoch('subsec') * 1000 AS INTEGER) WHERE id=NEW.id;
END;
CREATE TRIGGER move_mail_retention AFTER UPDATE OF folder ON messages
WHEN NEW.folder <> OLD.folder BEGIN
  UPDATE messages SET retention_started_at=CASE WHEN NEW.folder IN ('trash','spam')
    THEN CAST(unixepoch('subsec') * 1000 AS INTEGER) ELSE NULL END WHERE id=NEW.id;
END;

-- Repeated deliveries still deduplicate, but a fresh delivery after expiry
-- must never reuse an R2 prefix awaiting deletion. Legacy IDs were the digest.
ALTER TABLE messages ADD COLUMN delivery_key TEXT;
CREATE UNIQUE INDEX messages_inbound_delivery ON messages(coalesce(delivery_key,id)) WHERE direction='inbound';

-- Stage the immutable prefix atomically with D1 removal. Only the opaque
-- send-ID digest survives cleanup, preventing a delayed client retry from
-- submitting an already expired outbound message again.
CREATE TABLE mail_cleanup (
  id TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL DEFAULT 0,
  ready_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX mail_cleanup_attempts ON mail_cleanup(attempts);
CREATE TABLE retired_sends (id TEXT PRIMARY KEY);
CREATE TRIGGER retire_mail AFTER DELETE ON messages
WHEN OLD.folder IN ('trash','spam') BEGIN
  -- A queue consumer that already loaded a pending message can still be
  -- writing its attachments. Let that invocation finish before listing R2.
  -- Any later consumer will find no message and return immediately.
  INSERT OR IGNORE INTO mail_cleanup(id,ready_at) VALUES(OLD.id,
    CASE WHEN OLD.direction='inbound' AND OLD.status<>'ready'
      THEN (unixepoch() + 1200) * 1000 ELSE 0 END);
  INSERT OR IGNORE INTO retired_sends(id) SELECT OLD.id WHERE OLD.direction='outbound';
END;
