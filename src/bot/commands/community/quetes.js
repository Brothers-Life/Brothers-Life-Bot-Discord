import { InteractionContextType, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { questProgressPayload } from '../../questsUi.js';

export const data = new SlashCommandBuilder()
	.setName('quetes')
	.setDescription('Les quêtes de la semaine : où tu en es, et ta série')
	.setContexts(InteractionContextType.Guild);

export async function execute(interaction) {
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	await interaction.editReply(questProgressPayload(await interaction.client.core.quests.progressOf(interaction.guildId, interaction.user.id)));
}
