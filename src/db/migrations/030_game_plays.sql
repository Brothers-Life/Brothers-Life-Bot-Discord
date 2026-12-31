-- What each message of a mini-game gave: a deleted message gives its points back. Kept a few weeks (channelFeatures.tick).
CREATE TABLE IF NOT EXISTS channel_game_plays (
	message_id TEXT NOT NULL,
	game TEXT NOT NULL,
	guild_id TEXT NOT NULL,
	user_id TEXT NOT NULL,
	day TEXT NOT NULL,
	points BIGINT NOT NULL,
	wins BIGINT NOT NULL,
	PRIMARY KEY (message_id, game)
);
