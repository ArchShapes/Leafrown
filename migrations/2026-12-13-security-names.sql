-- Security pass: account IP count, SVG strikes and timeouts.
-- The app also adds these on its own when it starts.

ALTER TABLE users ADD COLUMN signup_ip_hash TEXT;
ALTER TABLE users ADD COLUMN svg_strikes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN svg_window_start INTEGER;
ALTER TABLE users ADD COLUMN timed_out_until INTEGER;

CREATE TABLE IF NOT EXISTS signup_ips (
  ip_hash       TEXT PRIMARY KEY,
  account_count INTEGER NOT NULL DEFAULT 0,
  updated_at    INTEGER NOT NULL
);
