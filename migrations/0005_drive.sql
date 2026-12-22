-- Client file IDs survive edits. Every revision has its own immutable R2 object.
CREATE TABLE drive_files (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE CHECK (object_key LIKE 'drive/%'),
  size INTEGER NOT NULL CHECK (size >= 0),
  modified INTEGER NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  starred INTEGER NOT NULL DEFAULT 0 CHECK (starred IN (0,1)),
  trashed INTEGER NOT NULL DEFAULT 0 CHECK (trashed IN (0,1))
);
CREATE INDEX drive_by_owner ON drive_files (owner, trashed, modified DESC, id);

-- Retire bytes only after the metadata change commits. Retry failed R2 cleanup
-- on subsequent writes without ever deleting a concurrent editor's revision.
CREATE TABLE drive_cleanup (
  object_key TEXT PRIMARY KEY CHECK (object_key LIKE 'drive/%')
);
CREATE TRIGGER drive_replaced AFTER UPDATE OF object_key ON drive_files
WHEN OLD.object_key <> NEW.object_key BEGIN
  INSERT INTO drive_cleanup VALUES (OLD.object_key);
END;
CREATE TRIGGER drive_removed AFTER DELETE ON drive_files BEGIN
  INSERT INTO drive_cleanup VALUES (OLD.object_key);
END;
