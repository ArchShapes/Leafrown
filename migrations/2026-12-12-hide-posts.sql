-- Hide posts setting (Parental Controls). Safe to run more than once
-- only on a fresh database; on an existing one the column add fails
-- if it already exists, so run it once.
ALTER TABLE user_settings ADD COLUMN allow_posts INTEGER NOT NULL DEFAULT 1;
