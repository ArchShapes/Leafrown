-- Direct messages: the two people in a chat see the real words.
-- Only the sender and the other person can read a thread (checked on the
-- server on every request). The hashed copies stay out here: old hashed
-- messages cannot be read back, so their words are empty. New messages
-- store their words in body.

ALTER TABLE dm_messages ADD COLUMN body TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS dm_msg_conv ON dm_messages(conversation_id, created_at);
