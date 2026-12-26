import { MessageFlags } from 'discord.js';
import { questProgressPayload } from '../questsUi.js';

// customId: qt:me
export const prefix = 'qt';

export async function execute(interaction) {
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	await interaction.editReply(questProgressPayload(await interaction.client.core.quests.progressOf(interaction.guildId, interaction.user.id)));
}
