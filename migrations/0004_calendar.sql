-- Timed events use UTC ISO instants. All-day events use calendar dates so
-- travelling between time zones never moves them. Both end values are exclusive.
CREATE TABLE calendar_events (
  id TEXT PRIMARY KEY,
  version INTEGER NOT NULL CHECK (version > 0),
  title TEXT NOT NULL,
  location TEXT NOT NULL,
  notes TEXT NOT NULL,
  all_day INTEGER NOT NULL CHECK (all_day IN (0, 1)),
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL CHECK (ends_at > starts_at)
);
CREATE INDEX calendar_events_range ON calendar_events (all_day, ends_at, starts_at);
