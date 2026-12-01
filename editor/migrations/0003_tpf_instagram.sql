-- Migration 0003: tpf_ig (Instagram publish state) and tpf_settings (stored IG token).
-- Mirrored in editor/schema.sql, which the Worker runs on first request. Idempotent (IF NOT EXISTS).
-- Apply by hand: wrangler d1 execute <DB> --remote --file=migrations/0003_tpf_instagram.sql
-- Rules for this file: full-line comments only, and no semicolon inside any comment.
-- tpf_posts is NOT altered (SQLite cannot ADD COLUMN IF NOT EXISTS); all new state lives in these tables.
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
