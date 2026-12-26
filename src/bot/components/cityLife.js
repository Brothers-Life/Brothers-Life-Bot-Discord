import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } from 'discord.js';
import { stopRow } from '../cityLifeUi.js';

// customId: cb:a:<messageId>:<answer> · cb:stop:<messageId>, in private messages (0: a test)
// Errors go up to interactionCreate.js, which tells the member
export const prefix = 'cb';

const Ephemeral = MessageFlags.Ephemeral;

export async function execute(interaction) {
	const [, action, rawId, key] = interaction.customId.split(':');
	const id = Number(rawId);
	const { cityLife } = interaction.client.core;

	if (action === 'a') {
		await interaction.deferUpdate();
		const { text, url } = await cityLife.answer(id, interaction.user.id, key);
		await interaction.editReply({ components: [stopRow(id)] });
		const components = url ? [new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Ouvrir un ticket').setURL(url))] : [];
		return interaction.followUp({ content: text, components, flags: Ephemeral });
	}
	if (action === 'stop') {
		await interaction.deferUpdate();
		const { text } = await cityLife.stop(id, interaction.user.id);
		// A test keeps its buttons: nothing was changed
		if (id) await interaction.editReply({ components: [] });
		return interaction.followUp({ content: text, flags: Ephemeral });
	}
}
