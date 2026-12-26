import { Events } from 'discord.js';

// The bot joins in when someone wishes a welcome in a channel chosen on the panel
export const name = Events.MessageCreate;
export async function execute(message) {
	if (!message.guild || !message.author || message.system || message.author.id === message.client.user.id || !message.content) return;
	const { author } = message;
	await message.client.core.onboarding.onMessage({
		guildId: message.guild.id, channelId: message.channelId, messageId: message.id, content: message.content, isReply: Boolean(message.reference),
		author: { id: author.id, username: author.username, globalName: author.globalName, avatarUrl: author.displayAvatarURL({ extension: 'png', size: 256 }), createdAt: author.createdTimestamp, bot: author.bot },
	});
}
