import { InteractionContextType, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { ValidationError } from '../../../core/errors.js';
import { placePayload, topPayload } from '../../leaderboardsUi.js';

export const data = new SlashCommandBuilder()
	.setName('classement')
	.setDescription('Les classements et concours en cours, et ta place')
	.setContexts(InteractionContextType.Guild)
	.addSubcommand(s => s.setName('moi').setDescription('Ta place, et ce qu’il te manque pour passer devant')
		.addStringOption(o => o.setName('classement').setDescription('Lequel').setAutocomplete(true)))
	.addSubcommand(s => s.setName('voir').setDescription('Voir un classement en entier')
		.addStringOption(o => o.setName('classement').setDescription('Lequel').setAutocomplete(true)));

export async function autocomplete(interaction) {
	const typed = interaction.options.getFocused().toLowerCase();
	const boards = await interaction.client.core.leaderboards.boards(interaction.guildId);
	await interaction.respond(boards.filter(b => b.name.toLowerCase().includes(typed)).slice(0, 25).map(b => ({ name: b.name, value: String(b.id) })));
}

export async function execute(interaction) {
	const { leaderboards } = interaction.client.core;
	const sub = interaction.options.getSubcommand();
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	const boards = await leaderboards.boards(interaction.guildId);
	if (!boards.length) throw new ValidationError('aucun classement n’est en cours sur ce serveur.');
	const asked = interaction.options.getString('classement');
	const board = asked
		? boards.find(b => String(b.id) === asked) ?? boards.find(b => b.name.toLowerCase() === asked.toLowerCase())
		: (sub === 'moi' ? boards.find(b => b.who === 'players') : null) ?? boards[0];
	if (!board) throw new ValidationError('ce classement n’existe pas : choisis-le dans la liste proposée.');
	await interaction.editReply(sub === 'moi'
		? placePayload(await leaderboards.placeOf(interaction.guildId, board.id, interaction.user.id))
		: topPayload(await leaderboards.top(interaction.guildId, board.id)));
}
