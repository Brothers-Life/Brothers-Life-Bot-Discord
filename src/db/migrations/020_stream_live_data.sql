-- A live keeps what its end message needs (name, link, picture, account) and when its message was last refreshed
ALTER TABLE stream_state ADD COLUMN IF NOT EXISTS live_data TEXT NOT NULL DEFAULT '{}';
