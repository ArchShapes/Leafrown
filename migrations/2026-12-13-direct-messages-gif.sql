-- Direct messages can carry a GIF now. Old rows stay as they are.
ALTER TABLE dm_messages ADD COLUMN gif_url TEXT;
