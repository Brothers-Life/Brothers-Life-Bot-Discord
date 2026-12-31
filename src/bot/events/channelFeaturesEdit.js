import { Events } from 'discord.js';

export const name = Events.MessageUpdate;
// A message of a mini-game changed into a forbidden word
export async function execute(oldMessage, message) {
	if (!message.guildId || !message.author || message.partial || oldMessage.content === message.content) return;
	await message.client.core.channelFeatures.onEdit({
		channelId: message.channelId,
		messageId: message.id,
		authorId: message.author.id,
		bot: message.author.bot || Boolean(message.webhookId),
		self: message.author.id === message.client.user.id,
		content: message.content ?? '',
	});
}
