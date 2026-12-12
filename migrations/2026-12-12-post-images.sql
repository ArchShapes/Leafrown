-- Multi-photo posts: one extra column holds the extra photos as JSON.
ALTER TABLE posts ADD COLUMN images TEXT;
