import { Events } from 'discord.js';

// The panel of a suggestion / bug box stays under the last message of its channel
export const name = Events.MessageCreate;
export async function execute(message) {
	if (!message.guild || !message.author || message.system || message.webhookId) return;
	if (message.author.bot) {
		// Of the bots, only our own suggestions and bugs count: neither panels nor sticky messages (they would answer each other)
		if (message.author.id !== message.client.user.id) return;
		const ids = message.components.flatMap(row => row.components ?? []).map(c => c.customId ?? '');
		if (!ids.some(id => id.startsWith('fb:') && !id.startsWith('fb:open'))) return;
	}
	await message.client.core.feedback.onMessage({ channelId: message.channelId });
}
