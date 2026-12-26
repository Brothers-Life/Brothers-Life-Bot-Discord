import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import { ANSWERS } from '../core/cityLife.js';
import { buildEmbeds } from './messages.js';

const grey = (customId, label) => new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(ButtonStyle.Secondary);

// id: row of away_messages, 0 for a test
export const stopRow = id => new ActionRowBuilder().addComponents(grey(`cb:stop:${id}`, 'Ne plus recevoir'));

// The private message to someone away from the game (customIds cb:a:<id>:<key> and cb:stop:<id>)
export function awayPayload(payload, id) {
	return {
		content: payload.content || undefined,
		embeds: buildEmbeds(payload),
		components: [
			new ActionRowBuilder().addComponents(Object.entries(ANSWERS).map(([key, label]) => grey(`cb:a:${id}:${key}`, label))),
			stopRow(id),
		],
		allowedMentions: { parse: [] },
	};
}
