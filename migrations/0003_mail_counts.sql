-- The UI polls every ten seconds. Count per mailbox and folder so refreshes
-- read a handful of rows even after years of mail have accumulated.
CREATE TABLE mail_counts (
  mailbox TEXT NOT NULL,
  folder TEXT NOT NULL,
  total INTEGER NOT NULL,
  unread INTEGER NOT NULL,
  PRIMARY KEY (mailbox, folder)
);

INSERT INTO mail_counts (mailbox, folder, total, unread)
SELECT mailbox, folder, COUNT(*), SUM(unread) FROM messages GROUP BY mailbox, folder;

CREATE TRIGGER mail_counts_insert AFTER INSERT ON messages BEGIN
  INSERT INTO mail_counts VALUES (NEW.mailbox, NEW.folder, 1, NEW.unread)
  ON CONFLICT(mailbox, folder) DO UPDATE SET total = total + 1, unread = unread + NEW.unread;
END;

CREATE TRIGGER mail_counts_delete AFTER DELETE ON messages BEGIN
  UPDATE mail_counts SET total = total - 1, unread = unread - OLD.unread
  WHERE mailbox = OLD.mailbox AND folder = OLD.folder;
END;

CREATE TRIGGER mail_counts_move AFTER UPDATE OF mailbox, folder ON messages
WHEN OLD.mailbox <> NEW.mailbox OR OLD.folder <> NEW.folder BEGIN
  UPDATE mail_counts SET total = total - 1, unread = unread - OLD.unread
  WHERE mailbox = OLD.mailbox AND folder = OLD.folder;
  INSERT INTO mail_counts VALUES (NEW.mailbox, NEW.folder, 1, NEW.unread)
  ON CONFLICT(mailbox, folder) DO UPDATE SET total = total + 1, unread = unread + NEW.unread;
END;

CREATE TRIGGER mail_counts_read AFTER UPDATE OF unread ON messages
WHEN OLD.unread <> NEW.unread AND OLD.mailbox = NEW.mailbox AND OLD.folder = NEW.folder BEGIN
  UPDATE mail_counts SET unread = unread + NEW.unread - OLD.unread
  WHERE mailbox = NEW.mailbox AND folder = NEW.folder;
END;

CREATE INDEX messages_unread_date ON messages(received_at DESC, id DESC) WHERE unread = 1;
CREATE INDEX messages_attachments_date ON messages(received_at DESC, id DESC) WHERE attachment_count > 0;
