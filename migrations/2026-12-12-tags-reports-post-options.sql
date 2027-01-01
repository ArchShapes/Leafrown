-- Tags, per-post comment options, reports, and viewer Hide comments.
ALTER TABLE posts ADD COLUMN tags TEXT NOT NULL DEFAULT '';
ALTER TABLE posts ADD COLUMN allow_comments INTEGER NOT NULL DEFAULT 1;
ALTER TABLE posts ADD COLUMN allow_gifs INTEGER NOT NULL DEFAULT 1;
ALTER TABLE posts ADD COLUMN followers_only INTEGER NOT NULL DEFAULT 0;
ALTER TABLE user_settings ADD COLUMN hide_comments INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY, reporter_id TEXT NOT NULL, target_kind TEXT NOT NULL,
  post_id TEXT, comment_id TEXT, reason TEXT NOT NULL, created_at INTEGER NOT NULL
);
