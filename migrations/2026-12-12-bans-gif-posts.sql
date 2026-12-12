-- Bans and GIF posts.
ALTER TABLE users ADD COLUMN banned_at INTEGER;
ALTER TABLE posts ADD COLUMN gif_url TEXT;

-- GIF database (leafrown-gifs). Run on the GIF database.
CREATE TABLE IF NOT EXISTS post_gifs (
  post_id TEXT PRIMARY KEY, image TEXT NOT NULL, created_at INTEGER NOT NULL);
