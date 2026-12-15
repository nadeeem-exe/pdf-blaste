CREATE TABLE IF NOT EXISTS scans (
  id UUID PRIMARY KEY,
  owner_uid TEXT NOT NULL,
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
  page_count INTEGER NOT NULL CHECK (page_count BETWEEN 1 AND 20),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, owner_uid)
);

CREATE INDEX IF NOT EXISTS scans_owner_created_idx
  ON scans (owner_uid, created_at DESC);

CREATE TABLE IF NOT EXISTS scan_files (
  id UUID PRIMARY KEY,
  scan_id UUID NOT NULL,
  owner_uid TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('image', 'pdf')),
  original_name TEXT NOT NULL CHECK (char_length(original_name) BETWEEN 1 AND 120),
  content_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
  object_key TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (scan_id, owner_uid)
    REFERENCES scans (id, owner_uid)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS scan_files_owner_scan_idx
  ON scan_files (owner_uid, scan_id);
