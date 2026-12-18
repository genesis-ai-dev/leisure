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
