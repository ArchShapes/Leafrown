-- Direct messages live in their own database (binding DMS, database
-- leafrown-dms), apart from the main Leafrown database.
-- Message text is stored hashed, one-way. The plain text is not kept.
CREATE TABLE IF NOT EXISTS dm_conversations (
  id         TEXT PRIMARY KEY,
  user_a     TEXT NOT NULL,
  user_b     TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_a, user_b)
);
CREATE INDEX IF NOT EXISTS dm_conv_b ON dm_conversations(user_b, updated_at DESC);

CREATE TABLE IF NOT EXISTS dm_messages (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  sender_id       TEXT NOT NULL,
  body_hash       TEXT NOT NULL,
  body_len        INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS dm_msg_conv ON dm_messages(conversation_id, created_at);

CREATE TABLE IF NOT EXISTS dm_reads (
  conversation_id TEXT NOT NULL,
  user_id         TEXT NOT NULL,
  last_read_at    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (conversation_id, user_id)
);
