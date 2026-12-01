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
-- tpf_posts: TPF Instagram queue. Mirror of migrations/0002_tpf_posts.sql, which holds the full
-- column contract. Summary: id = sha1 hex of story_url + '|' + YYYY-MM-DD, hashtags = JSON array,
-- JPEG bytes only in R2 at tpf/<YYYY-MM-DD>/<id>.jpg (never in D1), created_at and updated_at in
-- Unix epoch milliseconds, status in pending | approved | rejected | posted | failed.
CREATE TABLE IF NOT EXISTS tpf_posts (
  id TEXT PRIMARY KEY,
  story_url TEXT NOT NULL,
  headline TEXT NOT NULL DEFAULT '',
  caption TEXT NOT NULL DEFAULT '',
  hashtags TEXT NOT NULL DEFAULT '[]',
  design TEXT NOT NULL DEFAULT '',
  renderer TEXT NOT NULL DEFAULT 'html',
  r2_key TEXT NOT NULL,
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','posted','failed')),
  ig_media_id TEXT NULL,
  error TEXT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tpf_posts_status_created ON tpf_posts (status, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_tpf_posts_story_url ON tpf_posts (story_url);
-- tpf_ig: Instagram publishing state per tpf_posts row (1:1, same id). Created by the publish route.
-- posted_at is set once; a row with posted_at set is never published again.
CREATE TABLE IF NOT EXISTS tpf_ig (
  id TEXT PRIMARY KEY,
  container_id TEXT NULL,
  permalink TEXT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  posted_at INTEGER NULL,
  lock_until INTEGER NULL,
  updated_at INTEGER NOT NULL
);
-- tpf_settings: small key/value store. Key ig_token holds JSON {token, refreshed_at, expires_at} (Unix ms).
CREATE TABLE IF NOT EXISTS tpf_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
