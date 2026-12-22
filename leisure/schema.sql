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

-- Custom workflow statuses (ordered by position). When empty, Leisure uses its
-- built-in default workflow statuses until the first customization write.
CREATE TABLE IF NOT EXISTS statuses (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  category TEXT NOT NULL DEFAULT 'todo' CHECK (category IN ('triage','backlog','todo','in_progress','done','canceled')),
  color TEXT NOT NULL DEFAULT 'slate',
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_statuses_position ON statuses(position ASC);

-- Assignable people directory (username-first, optional display name, email, avatar picture).
CREATE TABLE IF NOT EXISTS people (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  avatar TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT 'pine',
  created_at TEXT NOT NULL
);

-- Automatic ticket cluster analysis (TF-IDF + tags/project/relations).
CREATE TABLE IF NOT EXISTS cluster_meta (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  fingerprint TEXT NOT NULL DEFAULT '',
  include_archived INTEGER NOT NULL DEFAULT 0,
  ticket_count INTEGER NOT NULL DEFAULT 0,
  cluster_count INTEGER NOT NULL DEFAULT 0,
  clustered_count INTEGER NOT NULL DEFAULT 0,
  unclustered_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS clusters (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT 'teal',
  keywords TEXT NOT NULL DEFAULT '[]',
  top_tags TEXT NOT NULL DEFAULT '[]',
  top_project TEXT NOT NULL DEFAULT '',
  size INTEGER NOT NULL DEFAULT 0,
  cohesion REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ticket_clusters (
  uuid TEXT PRIMARY KEY,
  cluster_id TEXT NOT NULL REFERENCES clusters(id) ON DELETE CASCADE,
  score REAL NOT NULL DEFAULT 0,
  neighbors TEXT NOT NULL DEFAULT '[]',
  assigned_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ticket_clusters_cluster ON ticket_clusters(cluster_id);

-- File and screenshot attachments uploaded directly to Leisure tickets.
-- Keyed by immutable ticket UUID so attachments survive snapshot refreshes.
CREATE TABLE IF NOT EXISTS ticket_attachments (
  id TEXT PRIMARY KEY,
  ticket_uuid TEXT NOT NULL,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL CHECK (size >= 0),
  sha256 TEXT NOT NULL,
  storage TEXT NOT NULL DEFAULT 'inline' CHECK (storage IN ('r2', 'local', 'inline')),
  storage_key TEXT NOT NULL DEFAULT '',
  data BLOB,
  uploaded_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ticket_attachments_ticket
  ON ticket_attachments(ticket_uuid, created_at ASC);

-- Pulse: leadership metrics shown at /pulse on the dashboard.
-- Partner usage numbers arrive through POST /v1/pulse/metrics (one row per
-- partner, product, metric and month, overwritten on each report).
CREATE TABLE IF NOT EXISTS partners (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  key_partner INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- partner_id is '' for numbers that belong to no single partner.
CREATE TABLE IF NOT EXISTS partner_metrics (
  partner_id TEXT NOT NULL DEFAULT '',
  product TEXT NOT NULL CHECK (product IN ('aquilla','langquest','codex')),
  metric TEXT NOT NULL CHECK (metric IN
    ('cells_translated','projects_started','bible_projects_started','bible_projects_running')),
  month TEXT NOT NULL CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
  value INTEGER NOT NULL CHECK (value >= 0),
  source TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (partner_id, product, metric, month)
);

CREATE INDEX IF NOT EXISTS idx_partner_metrics_month ON partner_metrics(month);

-- Commercial revenue, one row per payment or invoice line. Amounts are in cents.
CREATE TABLE IF NOT EXISTS revenue_entries (
  id TEXT PRIMARY KEY,
  partner_id TEXT NOT NULL REFERENCES partners(id),
  month TEXT NOT NULL CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  kind TEXT NOT NULL DEFAULT 'other' CHECK (kind IN ('platform','support','build','other')),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_revenue_entries_month ON revenue_entries(month);

-- Promises made to partners, with one owner and a due date each.
CREATE TABLE IF NOT EXISTS deliverables (
  id TEXT PRIMARY KEY,
  partner_id TEXT NOT NULL REFERENCES partners(id),
  title TEXT NOT NULL,
  owner TEXT NOT NULL DEFAULT '',
  due_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','shipped','dropped')),
  shipped_at TEXT NOT NULL DEFAULT '',
  ticket TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_deliverables_due ON deliverables(status, due_date);

-- Quarterly rocks.
CREATE TABLE IF NOT EXISTS rocks (
  id TEXT PRIMARY KEY,
  year INTEGER NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  quarter INTEGER NOT NULL CHECK (quarter BETWEEN 1 AND 4),
  title TEXT NOT NULL,
  owner TEXT NOT NULL DEFAULT '',
  done_means TEXT NOT NULL DEFAULT '',
  goal TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'on_track' CHECK (status IN ('on_track','off_track','done','dropped')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rocks_year ON rocks(year, quarter);
