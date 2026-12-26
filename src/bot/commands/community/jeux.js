import { EmbedBuilder, InteractionContextType, MessageFlags, SlashCommandBuilder } from 'discord.js';

const MEDALS = ['🥇', '🥈', '🥉'];
const points = n => `**${Number(n).toLocaleString('fr-FR')}** point${n > 1 ? 's' : ''}`;

export const data = new SlashCommandBuilder()
	.setName('jeux')
	.setDescription('Les mini-jeux du serveur, tes points et les meilleurs de la semaine')
	.setContexts(InteractionContextType.Guild);

export async function execute(interaction) {
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	const board = await interaction.client.core.channelFeatures.scoreboard(interaction.guildId, interaction.user.id);
	const embed = new EmbedBuilder().setColor(0xff9628).setTitle('🎮 Mini-jeux');
	embed.setDescription(board.top.length ? board.top.map((e, i) => `${MEDALS[i] ?? `**${i + 1}.**`} <@${e.userId}> · ${points(e.points)}`).join('\n') : 'Personne n’a encore marqué cette semaine : la première place est libre.');
	const mine = [
		board.week ? `Cette semaine : ${points(board.week.points)}, ${board.week.rank === 1 ? '1er' : `${board.week.rank}e`}` : 'Cette semaine : pas encore de point',
		board.all ? `Depuis le début : ${points(board.all.points)}, ${board.all.wins} manche${board.all.wins > 1 ? 's' : ''} gagnée${board.all.wins > 1 ? 's' : ''}` : null,
		board.streak ? `🔥 ${board.streak} jour${board.streak > 1 ? 's' : ''} de suite${board.playedToday ? '' : ' : joue aujourd’hui pour garder ta série'}` : null,
	];
	embed.addFields({ name: 'Toi', value: mine.filter(Boolean).join('\n') });
	const places = board.channels.slice(0, 20).map(c => `<#${c.channelId}> · ${c.label}`).join('\n');
	embed.addFields({ name: 'Où jouer', value: places || 'Aucun salon de jeu pour l’instant.' });
	await interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
}
