import { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';
import { renderLeaderboard } from '../core/statsCards.js';

const MEDALS = ['🥇', '🥈', '🥉'];
const color = hex => Number.parseInt(hex.slice(1), 16);
const cut = (value, max) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
const at = (ms, style) => `<t:${Math.round(ms / 1000)}:${style}>`;
export const amount = (value, unit) => `${Number(value).toLocaleString('fr-FR', { maximumFractionDigits: 2 })}${unit ? ` ${unit}` : ''}`;
const who = e => (e.userId ? `<@${e.userId}>` : `**${e.name}**`);
const place = n => MEDALS[n - 1] ?? `**${n}.**`;
const move = m => (m === null ? ' 🆕' : m > 0 ? ` 🔼${m}` : m < 0 ? ` 🔽${-m}` : '');
const NOUN = { players: ['joueur classé', 'joueurs classés'], gangs: ['groupe classé', 'groupes classés'], jobs: ['entreprise classée', 'entreprises classées'] };
const CYCLE = { day: 'Classement du jour', week: 'Classement de la semaine', month: 'Classement du mois', all: 'Depuis toujours', custom: 'Concours', once: 'Concours' };

// The message of a ranking (customId lb:me:<id>, lb:all:<id>:<page>)
export async function leaderboardPayload(view) {
	const embed = new EmbedBuilder().setColor(color(view.color)).setTitle(cut(`🏆 ${view.name}`, 256));
	const lines = [];
	if (view.description) lines.push(view.description, '');
	if (view.metrics.length > 1) lines.push(`**Le score :** ${view.metrics.map(m => `${m.label}${m.weight === 1 ? '' : ` × ${m.weight.toLocaleString('fr-FR')}`}`).join(' + ')}`, '');
	if (!view.entries.length) lines.push('Personne n’a encore de score : la première place est à prendre.');
	else lines.push(...view.entries.map(e => `${place(e.rank)} ${who(e)} · ${amount(e.value, view.unit)}${move(e.move)}`));
	embed.setDescription(cut(lines.join('\n'), 4096));
	if (view.prize) embed.addFields({ name: view.winners > 1 ? `🎁 Pour les ${view.winners} premiers` : '🎁 Pour le premier', value: cut(view.prize, 1024), inline: true });
	if (view.endsAt) embed.addFields({ name: '⏳ Fin', value: at(view.endsAt, 'R'), inline: true });
	if (view.champions.length) embed.addFields({ name: '👑 Tenant du titre', value: who(view.champions[0]), inline: true });
	if (view.tiers.length) embed.addFields({ name: '🎯 Paliers', value: cut(view.tiers.map(t => `${amount(t.score, view.unit)} : <@&${t.roleId}>`).join('\n'), 1024) });
	const [one, many] = NOUN[view.who];
	embed.setFooter({ text: `${view.total} ${view.total > 1 ? many : one} · mis à jour` }).setTimestamp(view.updatedAt);

	const files = [];
	if (view.image && view.entries.length) {
		// Without its picture the ranking is still readable
		const image = await renderLeaderboard({
			title: view.name, subtitle: CYCLE[view.cycle], accent: view.color,
			entries: view.entries.slice(0, 10).map(e => ({ name: e.name, avatar: e.avatar, value: e.value, label: amount(e.value, view.unit) })),
		}).catch(() => null);
		if (image) {
			files.push(new AttachmentBuilder(image, { name: 'classement.png' }));
			embed.setImage('attachment://classement.png');
		}
	}
	const buttons = [];
	if (view.who === 'players') buttons.push(new ButtonBuilder().setCustomId(`lb:me:${view.id}`).setLabel('Ma place').setEmoji('📍').setStyle(ButtonStyle.Primary));
	buttons.push(new ButtonBuilder().setCustomId(`lb:all:${view.id}:0`).setLabel('Classement complet').setEmoji('📜').setStyle(ButtonStyle.Secondary));
	return { embeds: [embed], files, attachments: [], components: [new ActionRowBuilder().addComponents(buttons)], allowedMentions: { parse: [] } };
}

const nth = n => (n === 1 ? '1er' : `${n}e`);
const gap = (a, b) => Math.round((a - b) * 100) / 100;

export function placePayload(p) {
	const embed = new EmbedBuilder().setColor(0xff9628).setTitle(cut(`📍 ${p.name}`, 256));
	const lines = [];
	if (p.who !== 'players') {lines.push('Ce classement oppose des groupes, pas des joueurs.');}
	else if (!p.me) {
		lines.push('Tu n’es pas encore dans ce classement.');
		if (p.last !== null && p.total) lines.push(`Le dernier classé est à **${amount(p.last, p.unit)}** : à toi de le passer.`);
		lines.push('-# Pour les données du jeu, ton compte Discord doit être relié à FiveM.');
	}
	else {
		lines.push(`Tu es **${nth(p.me.rank)}** sur ${p.total} avec **${amount(p.me.value, p.unit)}**.`, '');
		if (p.ahead) lines.push(`🎯 Il te manque **${amount(gap(p.ahead.value, p.me.value), p.unit)}** pour rattraper ${who(p.ahead)}.`);
		else lines.push('👑 Personne devant toi.');
		if (p.behind) lines.push(`👀 ${who(p.behind)} est à ${amount(gap(p.me.value, p.behind.value), p.unit)} derrière.`);
		if (p.nextTier) lines.push(`🏅 Encore ${amount(gap(p.nextTier.score, p.me.value), p.unit)} pour <@&${p.nextTier.roleId}>.`);
		if (p.wins) lines.push(`🏆 Déjà ${p.wins} victoire${p.wins > 1 ? 's' : ''} ici.`);
		if (p.parts.length) embed.addFields({ name: 'Ton score', value: cut(p.parts.map(x => `${x.label} : ${amount(x.value, x.unit)}`).join('\n'), 1024) });
	}
	if (p.endsAt) lines.push('', `Fin ${at(p.endsAt, 'R')}.`);
	return { embeds: [embed.setDescription(lines.join('\n'))], allowedMentions: { parse: [] } };
}

export function topPayload(t) {
	const lines = t.entries.map(e => `${place(e.rank)} ${who(e)} · ${amount(e.value, t.unit)}`);
	const embed = new EmbedBuilder().setColor(color(t.color)).setTitle(cut(`📜 ${t.name}`, 256))
		.setDescription(cut(lines.join('\n') || 'Personne n’a encore de score.', 4096))
		.setFooter({ text: `Page ${t.page + 1} sur ${t.pages} · ${t.total} au classement` });
	const row = new ActionRowBuilder().addComponents(
		new ButtonBuilder().setCustomId(`lb:page:${t.id}:${t.page - 1}`).setLabel('Précédent').setStyle(ButtonStyle.Secondary).setDisabled(t.page === 0),
		new ButtonBuilder().setCustomId(`lb:page:${t.id}:${t.page + 1}`).setLabel('Suivant').setStyle(ButtonStyle.Secondary).setDisabled(t.page >= t.pages - 1),
	);
	return { embeds: [embed], components: t.pages > 1 ? [row] : [], allowedMentions: { parse: [] } };
}
