-- Direct messages, step 2: rebuild the messages table with only the words.
-- Run the plain step 1 first (adds the body column). This step drops the
-- old hash and length columns. Old hashed messages keep an empty body:
-- their words cannot be read back.

CREATE TABLE dm_messages_new (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  sender_id       TEXT NOT NULL,
  body            TEXT NOT NULL DEFAULT '',
  created_at      INTEGER NOT NULL
);

INSERT INTO dm_messages_new (id, conversation_id, sender_id, body, created_at)
SELECT id, conversation_id, sender_id, body, created_at FROM dm_messages;

DROP TABLE dm_messages;

ALTER TABLE dm_messages_new RENAME TO dm_messages;

CREATE INDEX IF NOT EXISTS dm_msg_conv ON dm_messages(conversation_id, created_at);
