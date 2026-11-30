-- TPF editor D1 schema. Idempotent: the Worker runs these statements on first request, so `db:init` is optional.
-- Statements are split on ';' at runtime, so keep one statement per ';' and no ';' inside comments.
CREATE TABLE IF NOT EXISTS templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  meta TEXT NOT NULL DEFAULT '{}',
  json TEXT NOT NULL,
  thumb TEXT NOT NULL DEFAULT '',
  published INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_templates_updated_at ON templates (updated_at);
CREATE TABLE IF NOT EXISTS posters (
  id TEXT PRIMARY KEY,
  headline TEXT NOT NULL DEFAULT '',
  kicker TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  date TEXT NOT NULL DEFAULT '',
  story TEXT NOT NULL DEFAULT '{}',
  template_id TEXT NOT NULL DEFAULT '',
  template_name TEXT NOT NULL DEFAULT '',
  engine TEXT NOT NULL DEFAULT 'editor',
  file_key TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_posters_created_at ON posters (created_at);
