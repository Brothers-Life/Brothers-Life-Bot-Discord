import { Events } from 'discord.js';

export const name = Events.MessageBulkDelete;
// Same as one message deleted, for all of them at once
export async function execute(messages, channel) {
	if (!channel.guildId) return;
	await channel.client.core.channelFeatures.onDelete(channel.id, [...messages.keys()]);
}
