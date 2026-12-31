import { Events } from 'discord.js';

export const name = Events.MessageDelete;
// A message of a mini-game deleted: it no longer counts
export async function execute(message) {
	if (!message.guildId) return;
	await message.client.core.channelFeatures.onDelete(message.channelId, message.id);
}
