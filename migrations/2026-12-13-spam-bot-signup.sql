CREATE TABLE IF NOT EXISTS signup_attempts (
  ip_hash  TEXT PRIMARY KEY,
  tries    INTEGER NOT NULL DEFAULT 0,
  first_at INTEGER NOT NULL
);
