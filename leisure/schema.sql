-- Private snapshots. Only the operator can publish or grant read access.
CREATE TABLE IF NOT EXISTS readers (
  kind TEXT NOT NULL CHECK (kind IN ('device','account')),
  subject TEXT NOT NULL,
  owner TEXT NOT NULL,
  PRIMARY KEY (kind, subject)
);

CREATE TABLE IF NOT EXISTS tickets (
  snapshot TEXT NOT NULL,
  number INTEGER NOT NULL,
  uuid TEXT NOT NULL,
  status TEXT NOT NULL,
  archived INTEGER NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (snapshot, number),
  UNIQUE (snapshot, uuid)
);

CREATE TABLE IF NOT EXISTS uploads (
  digest TEXT PRIMARY KEY,
  bytes INTEGER NOT NULL CHECK (bytes >= 0)
);

CREATE TABLE IF NOT EXISTS current_snapshot (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  digest TEXT NOT NULL,
  captured TEXT NOT NULL,
  total INTEGER NOT NULL CHECK (total > 0)
);

-- Leisure organization tables stored alongside tickets. Keyed by immutable
-- ticket UUID so cycles, folders and tags survive snapshot refreshes.
CREATE TABLE IF NOT EXISTS cycles (
  id TEXT PRIMARY KEY,
  number INTEGER NOT NULL UNIQUE CHECK (number > 0),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS folders (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  description TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT 'pine',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tags (
  name TEXT PRIMARY KEY COLLATE NOCASE,
  color TEXT NOT NULL DEFAULT 'slate',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ticket_cycles (
  uuid TEXT PRIMARY KEY,
  cycle_id TEXT NOT NULL REFERENCES cycles(id) ON DELETE CASCADE,
  assigned_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ticket_folders (
  uuid TEXT PRIMARY KEY,
  folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
  assigned_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ticket_tags (
  uuid TEXT NOT NULL,
  tag TEXT NOT NULL COLLATE NOCASE,
  assigned_at TEXT NOT NULL,
  PRIMARY KEY (uuid, tag)
);

CREATE INDEX IF NOT EXISTS idx_ticket_cycles_cycle ON ticket_cycles(cycle_id);
CREATE INDEX IF NOT EXISTS idx_ticket_folders_folder ON ticket_folders(folder_id);
CREATE INDEX IF NOT EXISTS idx_ticket_tags_tag ON ticket_tags(tag);

-- Tickets created directly in Leisure (using AQU-### numbering).
-- Stored separately from mirrored Linear snapshots so they survive syncs.
CREATE TABLE IF NOT EXISTS local_tickets (
  uuid TEXT PRIMARY KEY,
  number INTEGER NOT NULL UNIQUE CHECK (number > 0),
  status TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_local_tickets_number ON local_tickets(number DESC);
