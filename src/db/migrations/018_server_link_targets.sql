-- A message of links posted in several servers at once. The first place stays in the columns of the board
-- (guild_id, channel_id, discord_id, extra_ids, last_hash, last_error, synced_at); the others are here, each
-- with its own messages: [{ guildId, channelId, ids, hash, error, syncedAt }]
ALTER TABLE server_link_boards ADD COLUMN IF NOT EXISTS targets TEXT NOT NULL DEFAULT '[]';
