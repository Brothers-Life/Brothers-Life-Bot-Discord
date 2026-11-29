-- Live view of a player's game screen from the panel: one row per viewing (who watched whom, when, how it ended).
-- The video itself is never stored: it is relayed from the game to the viewer while the viewing lasts.
CREATE TABLE IF NOT EXISTS tel_screen_sessions (
	id TEXT PRIMARY KEY,
	ts TIMESTAMPTZ NOT NULL DEFAULT now(),
	citizenid TEXT NOT NULL,
	player_name TEXT,
	viewer_id TEXT NOT NULL,
	viewer_name TEXT,
	key_hash TEXT,
	command_id BIGINT,
	status TEXT NOT NULL DEFAULT 'pending', -- pending | asked | live | ended
	started_at TIMESTAMPTZ,
	ended_at TIMESTAMPTZ,
	reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_tel_screen_sessions_ts ON tel_screen_sessions (ts DESC);
CREATE INDEX IF NOT EXISTS idx_tel_screen_sessions_open ON tel_screen_sessions (citizenid) WHERE status <> 'ended';
