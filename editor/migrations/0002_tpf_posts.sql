-- Migration 0002: tpf_posts, the TPF Instagram queue (Phase 1 of the automation-bot SRS).
-- Mirrored in editor/schema.sql, which the Worker runs on first request. Idempotent (IF NOT EXISTS).
-- Apply by hand: wrangler d1 execute <DB> --remote --file=migrations/0002_tpf_posts.sql
-- Rules for this file: full-line comments only, and no semicolon inside any comment
-- (the Worker splits schema.sql on semicolons after dropping comment lines).
--
-- COLUMN CONTRACT (code against exactly this)
--   id           TEXT PK   lowercase hex sha1 (40 chars) of story_url + '|' + date, where date is the
--                          run date as YYYY-MM-DD (UTC). Python: hashlib.sha1(f"{url}|{date}".encode()).hexdigest()
--   story_url    TEXT      canonical source article URL. UNIQUE: one post per story, ever.
--                          Insert with INSERT ... ON CONFLICT(story_url) DO NOTHING to skip repeats.
--   headline     TEXT      poster headline as rendered
--   caption      TEXT      Instagram caption body, without hashtags
--   hashtags     TEXT      JSON array of strings, each with its leading '#', e.g. ["#Pakistan","#News"]. Never NULL, use [] when empty.
--   design       TEXT      TPF design / template id used to render (e.g. 'quote', 'photo')
--   renderer     TEXT      'html' (default, tpf_render) or 'editor' (Fabric editor renderer)
--   r2_key       TEXT      R2 object key of the JPEG: tpf/<YYYY-MM-DD>/<id>.jpg (same date as in id).
--                          Image bytes live ONLY in R2, never in D1.
--   width        INTEGER   pixel width of the stored JPEG (1080 for TPF)
--   height       INTEGER   pixel height of the stored JPEG (1350 for TPF)
--   bytes        INTEGER   size of the stored JPEG in bytes
--   sha256       TEXT      lowercase hex sha256 (64 chars) of the stored JPEG bytes
--   status       TEXT      one of pending | approved | rejected | posted | failed. Default 'pending'.
--                          Flow: pending -> approved -> posted, pending -> rejected, approved -> failed.
--   ig_media_id  TEXT NULL Instagram media id, set only when status = 'posted'
--   error        TEXT NULL last error message, set when status = 'failed', else NULL
--   created_at   INTEGER   Unix epoch milliseconds (JS Date.now(), Python int(time.time()*1000))
--   updated_at   INTEGER   Unix epoch milliseconds, set on every UPDATE
--
-- Indexes: idx_tpf_posts_status_created (status, created_at) for queue listing,
--          idx_tpf_posts_story_url UNIQUE (story_url) for de-duplication.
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
