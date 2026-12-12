-- Run once on an existing Leafrown database.
-- npx wrangler d1 execute leafrown --remote --file=migrations/2026-12-12-avatars-usernames.sql

CREATE TABLE IF NOT EXISTS avatars (
  user_id    TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  image      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

ALTER TABLE users ADD COLUMN username_changed_at INTEGER;
ALTER TABLE comments ADD COLUMN parent_id TEXT;
