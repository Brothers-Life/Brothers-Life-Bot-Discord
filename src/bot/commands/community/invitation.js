import { EmbedBuilder, InteractionContextType, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { AppError, ValidationError } from '../../../core/errors.js';

const BOARDS = [{ name: 'Depuis toujours', value: 'all' }, { name: 'Ce mois-ci', value: 'month' }, { name: 'Concours en cours', value: 'contest' }];
const MEDALS = ['🥇', '🥈', '🥉'];
const AMBER = 0xff9628;
const invitations = n => `**${n}** point${n > 1 ? 's' : ''}`;

export const data = new SlashCommandBuilder()
	.setName('invitation')
	.setDescription('Invite des membres et grimpe dans le classement')
	.setContexts(InteractionContextType.Guild)
	.addSubcommand(s => s.setName('creer').setDescription('Obtenir ton lien d’invitation perso'))
	.addSubcommand(s => s.setName('top').setDescription('Classement des membres qui invitent le plus')
		.addStringOption(o => o.setName('classement').setDescription('Quel classement (par défaut : le concours en cours, sinon depuis toujours)').addChoices(...BOARDS)))
	.addSubcommand(s => s.setName('moi').setDescription('Ton score, ton rang et ton lien')
		.addUserOption(o => o.setName('membre').setDescription('Voir le score d’un autre membre')));

const boardTitle = (board) => {
	if (board.kind === 'contest') return `🏆 Concours : ${board.contest.name}`;
	if (board.kind === 'month') return `🏆 Invitations de ${board.label}`;
	return '🏆 Classement des invitations';
};

async function top(interaction, invites) {
	const asked = interaction.options.getString('classement');
	let board = await invites.board(interaction.guildId, asked ?? 'contest');
	if (!board && asked === 'contest') throw new ValidationError('aucun concours d’invitations n’est en cours sur ce serveur.');
	board ??= await invites.board(interaction.guildId, 'all');
	const ranked = board.entries.filter(e => e.count > 0);
	const lines = ranked.slice(0, 15).map((e, i) => `${MEDALS[i] ?? `**${i + 1}.**`} <@${e.userId}> : ${invitations(e.count)}`);
	const embed = new EmbedBuilder().setColor(AMBER).setTitle(boardTitle(board))
		.setDescription(lines.length ? lines.join('\n') : 'Personne n’a encore invité de membre qui compte. Lance-toi avec `/invitation creer` !');
	if (board.contest) {
		const end = Math.round(board.contest.endsAt / 1000);
		embed.addFields({ name: '🎁 À gagner', value: board.contest.prize, inline: true }, { name: board.contest.state === 'scheduled' ? 'Début' : 'Fin', value: board.contest.state === 'scheduled' ? `<t:${Math.round(board.contest.startsAt / 1000)}:R>` : `<t:${end}:R>`, inline: true });
	}
	const mine = ranked.find(e => e.userId === interaction.user.id);
	embed.setFooter({ text: mine ? `Tu es ${mine.rank}${mine.rank === 1 ? 'er' : 'e'} avec ${mine.count} point${mine.count > 1 ? 's' : ''}` : 'Ton lien perso : /invitation creer' });
	await interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
}

const scoreLine = (entry) => {
	const parts = [`${invitations(entry.count)}${entry.rank ? ` · rang **#${entry.rank}**` : ''}`];
	if (entry.doubled) parts.push(`${entry.doubled} doublée${entry.doubled > 1 ? 's' : ''} (a joué sur le serveur)`);
	if (entry.pending) parts.push(`${entry.pending} en attente`);
	if (entry.rejected) parts.push(`${entry.rejected} non comptée${entry.rejected > 1 ? 's' : ''}`);
	return parts.join(' · ');
};

async function me(interaction, invites) {
	const user = interaction.options.getUser('membre') ?? interaction.user;
	const self = user.id === interaction.user.id;
	const view = await invites.member(interaction.guildId, user.id);
	const embed = new EmbedBuilder().setColor(AMBER).setAuthor({ name: `Invitations de ${user.globalName ?? user.username}`, iconURL: user.displayAvatarURL({ size: 64 }) })
		.addFields({ name: 'Depuis toujours', value: scoreLine(view.boards.all) }, { name: `Ce mois-ci (${view.boards.month.label})`, value: scoreLine(view.boards.month) });
	if (view.boards.contest) embed.addFields({ name: `Concours « ${view.boards.contest.contest.name} »`, value: scoreLine(view.boards.contest) });
	if (self) {
		embed.setDescription(view.link ? `Ton lien : ${view.link.url}` : 'Tu n’as pas encore de lien perso : `/invitation creer`.');
		// Why some arrivals do not count, for the member's own invitations only
		const refused = (await invites.invitees(interaction.guildId, user.id, 'all')).filter(j => !j.counts).slice(0, 8);
		if (refused.length) embed.addFields({ name: 'Pas comptées', value: refused.map(j => `<@${j.userId}> : ${j.reasonLabel}`).join('\n') });
	}
	await interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
}

export async function execute(interaction) {
	const { invites } = interaction.client.core;
	const sub = interaction.options.getSubcommand();
	await interaction.deferReply(sub === 'top' ? {} : { flags: MessageFlags.Ephemeral });
	try {
		if (!(await invites.config(interaction.guildId)).enabled) throw new ValidationError('le classement des invitations n’est pas activé sur ce serveur.');
		if (sub === 'top') return await top(interaction, invites);
		if (sub === 'moi') return await me(interaction, invites);
		const link = await invites.createLink(interaction.guildId, interaction.user.id);
		const bonus = (await invites.config(interaction.guildId)).rules.playBonus;
		const contest = (await invites.board(interaction.guildId, 'contest'))?.contest;
		return await interaction.editReply([
			`${link.created ? 'Voici ton lien d’invitation perso' : 'Ton lien d’invitation perso'} : ${link.url}`,
			'Chaque membre qui rejoint avec ce lien (et qui reste) te rapporte un point. Les invitations que tu crées toi-même dans Discord comptent aussi.',
			bonus.enabled ? `Bonus : un invité qui joue au moins ${bonus.minutes} min sur le serveur FiveM compte double.` : '',
			contest?.state === 'running' ? `🏆 Concours en cours : **${contest.name}**, à gagner : ${contest.prize} (fin <t:${Math.round(contest.endsAt / 1000)}:R>).` : '',
			'Ton score : `/invitation moi` · le classement : `/invitation top`.',
		].filter(Boolean).join('\n'));
	}
	catch (error) {
		if (!(error instanceof AppError)) throw error;
		const message = error.message.charAt(0).toLowerCase() + error.message.slice(1);
		await interaction.editReply(`Impossible : ${message}`);
	}
}
