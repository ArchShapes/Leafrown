-- Add free-text pronouns to profiles.
ALTER TABLE users ADD COLUMN pronouns TEXT NOT NULL DEFAULT '';
