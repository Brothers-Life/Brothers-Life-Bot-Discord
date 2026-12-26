import { MessageFlags } from 'discord.js';
import { placePayload, topPayload } from '../leaderboardsUi.js';

// customId: lb:me:<id> · lb:all:<id>:0 (opens the full ranking, only for the member) · lb:page:<id>:<page> (turns its pages)
export const prefix = 'lb';

export async function execute(interaction) {
	const [, action, id, page] = interaction.customId.split(':');
	const { leaderboards } = interaction.client.core;
	if (action === 'page') {
		await interaction.deferUpdate();
		return interaction.editReply(topPayload(await leaderboards.top(interaction.guildId, Number(id), { page: Number(page) })));
	}
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	if (action === 'me') return interaction.editReply(placePayload(await leaderboards.placeOf(interaction.guildId, Number(id), interaction.user.id)));
	return interaction.editReply(topPayload(await leaderboards.top(interaction.guildId, Number(id), { page: Number(page) || 0 })));
}
