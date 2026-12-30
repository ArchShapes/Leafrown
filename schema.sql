-- Leafrown database schema (Cloudflare D1 / SQLite).
-- Fresh install: npx wrangler d1 execute leafrown --remote --file=schema.sql
-- Existing install: run migrations/2026-12-12-avatars-usernames.sql once.

CREATE TABLE IF NOT EXISTS users (
  id                  TEXT PRIMARY KEY,
  username            TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name                TEXT NOT NULL,
  bio                 TEXT NOT NULL DEFAULT '',
  pronouns            TEXT NOT NULL DEFAULT '',
  socials             TEXT NOT NULL DEFAULT '',
  password_hash       TEXT NOT NULL,
  created_at          INTEGER NOT NULL,
  username_changed_at INTEGER,
  banned_at           INTEGER,
  disabled_at         INTEGER,
  last_ip             TEXT,
  signup_ip_hash      TEXT,
  svg_strikes         INTEGER NOT NULL DEFAULT 0,
  svg_window_start    INTEGER,
  timed_out_until     INTEGER,
  email               TEXT,
  terms_version       INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email ON users(email) WHERE email IS NOT NULL;

CREATE TABLE IF NOT EXISTS signup_ips (
  ip_hash       TEXT PRIMARY KEY,
  account_count INTEGER NOT NULL DEFAULT 0,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS signup_attempts (
  ip_hash  TEXT PRIMARY KEY,
  tries    INTEGER NOT NULL DEFAULT 0,
  first_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ip_bans (
  ip        TEXT PRIMARY KEY,
  banned_at INTEGER NOT NULL
);

-- Staff given or removed in the terminal (username from users).
CREATE TABLE IF NOT EXISTS staff_access (
  username   TEXT PRIMARY KEY,
  allowed    INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Staff log: deletions, postings, bans, staff changes and the rest.
CREATE TABLE IF NOT EXISTS staff_logs (
  id             TEXT PRIMARY KEY,
  actor_id       TEXT,
  actor_username TEXT,
  action         TEXT NOT NULL,
  detail         TEXT NOT NULL DEFAULT '',
  created_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS staff_logs_created ON staff_logs(created_at DESC);

-- Verified badge given or removed in the terminal.
CREATE TABLE IF NOT EXISTS verified_access (
  username   TEXT PRIMARY KEY,
  allowed    INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS password_resets (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  code_hash   TEXT NOT NULL,
  expires_at  INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  used_at     INTEGER
);
CREATE INDEX IF NOT EXISTS password_resets_user ON password_resets(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS avatars (
  user_id    TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  image      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS posts (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  caption        TEXT NOT NULL DEFAULT '',
  tags           TEXT NOT NULL DEFAULT '',
  allow_comments INTEGER NOT NULL DEFAULT 1,
  allow_gifs     INTEGER NOT NULL DEFAULT 1,
  followers_only INTEGER NOT NULL DEFAULT 0,
  friends_only INTEGER NOT NULL DEFAULT 0,
  friends_comment INTEGER NOT NULL DEFAULT 0,
  image          TEXT,
  images         TEXT,
  as_brand       INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL,
  edited_at      INTEGER
);

CREATE TABLE IF NOT EXISTS reports (
  id          TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  post_id     TEXT,
  comment_id  TEXT,
  reason      TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS posts_created ON posts(created_at DESC);
CREATE INDEX IF NOT EXISTS posts_user ON posts(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS post_likes (
  post_id    TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (post_id, user_id)
);

CREATE TABLE IF NOT EXISTS post_dislikes (
  post_id    TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (post_id, user_id)
);

CREATE TABLE IF NOT EXISTS comment_likes (
  comment_id TEXT NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (comment_id, user_id)
);

CREATE TABLE IF NOT EXISTS comment_dislikes (
  comment_id TEXT NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (comment_id, user_id)
);

CREATE TABLE IF NOT EXISTS comments (
  id         TEXT PRIMARY KEY,
  post_id    TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id  TEXT,
  text       TEXT NOT NULL,
  gif_url    TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS comments_post ON comments(post_id, created_at);

CREATE TABLE IF NOT EXISTS follows (
  follower_id TEXT NOT NULL,
  followee_id TEXT NOT NULL,
  notify      INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (follower_id, followee_id)
);

CREATE TABLE IF NOT EXISTS friendships (
  id         TEXT PRIMARY KEY,
  from_id    TEXT NOT NULL,
  to_id      TEXT NOT NULL,
  status     TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  actor_id   TEXT NOT NULL,
  kind       TEXT NOT NULL,
  post_id    TEXT,
  comment_id TEXT,
  read       INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS comments_parent ON comments(parent_id);
CREATE INDEX IF NOT EXISTS follows_followee ON follows(followee_id, follower_id);
CREATE INDEX IF NOT EXISTS friendships_from ON friendships(from_id);
CREATE INDEX IF NOT EXISTS friendships_to ON friendships(to_id);
CREATE INDEX IF NOT EXISTS reports_created ON reports(created_at DESC);

CREATE TABLE IF NOT EXISTS user_settings (
  user_id               TEXT PRIMARY KEY,
  allow_comments        INTEGER NOT NULL DEFAULT 1,
  allow_friends         INTEGER NOT NULL DEFAULT 1,
  hide_from_search      INTEGER NOT NULL DEFAULT 0,
  allow_posts           INTEGER NOT NULL DEFAULT 1,
  hide_comments         INTEGER NOT NULL DEFAULT 0,
  filter_words          INTEGER NOT NULL DEFAULT 1,
  hide_filtered_words   INTEGER NOT NULL DEFAULT 0,
  desktop_notifications INTEGER NOT NULL DEFAULT 1,
  dm_non_friends        INTEGER NOT NULL DEFAULT 1,
  private_followers     INTEGER NOT NULL DEFAULT 0,
  private_following     INTEGER NOT NULL DEFAULT 0,
  developer_mode        INTEGER NOT NULL DEFAULT 0,
  social_links          INTEGER NOT NULL DEFAULT 0,
  font                  TEXT NOT NULL DEFAULT 'plus'
);

CREATE TABLE IF NOT EXISTS feedback (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  text       TEXT NOT NULL,
  image      TEXT,
  created_at INTEGER NOT NULL
);

-- Direct messages (staff only for now) live in a separate database.
-- Binding: DMS (database leafrown-dms). The two people in a chat see the
-- real words; the server only sends a thread to one of those two people.
CREATE TABLE IF NOT EXISTS dm_conversations (
  id         TEXT PRIMARY KEY,
  user_a     TEXT NOT NULL,
  user_b     TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_a, user_b)
);

CREATE TABLE IF NOT EXISTS dm_messages (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  sender_id       TEXT NOT NULL,
  body            TEXT NOT NULL DEFAULT '',
  gif_url         TEXT,
  created_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS dm_reads (
  conversation_id TEXT NOT NULL,
  user_id         TEXT NOT NULL,
  last_read_at    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (conversation_id, user_id)
);
