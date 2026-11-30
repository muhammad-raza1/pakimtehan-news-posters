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
