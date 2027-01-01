-- Filter preference + parental lock, and speed indexes.
-- The app also adds these on its own when it starts.
ALTER TABLE user_settings ADD COLUMN filter_words INTEGER NOT NULL DEFAULT 1;
ALTER TABLE user_settings ADD COLUMN hide_filtered_words INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS comments_parent ON comments(parent_id);
CREATE INDEX IF NOT EXISTS follows_followee ON follows(followee_id, follower_id);
CREATE INDEX IF NOT EXISTS friendships_from ON friendships(from_id);
CREATE INDEX IF NOT EXISTS friendships_to ON friendships(to_id);
CREATE INDEX IF NOT EXISTS reports_created ON reports(created_at DESC);
CREATE INDEX IF NOT EXISTS post_likes_user ON post_likes(user_id);
CREATE INDEX IF NOT EXISTS post_dislikes_user ON post_dislikes(user_id);
CREATE INDEX IF NOT EXISTS comment_likes_user ON comment_likes(user_id);
CREATE INDEX IF NOT EXISTS comment_dislikes_user ON comment_dislikes(user_id);
