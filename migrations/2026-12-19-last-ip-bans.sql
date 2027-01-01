-- Last IP on each account, and IP bans.
ALTER TABLE users ADD COLUMN last_ip TEXT;
CREATE TABLE IF NOT EXISTS ip_bans (
  ip        TEXT PRIMARY KEY,
  banned_at INTEGER NOT NULL
);
