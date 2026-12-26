import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';

const color = hex => Number.parseInt(hex.slice(1), 16);
const cut = (value, max) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
const at = (ms, style) => `<t:${Math.round(ms / 1000)}:${style}>`;
const number = n => Number(n).toLocaleString('fr-FR', { maximumFractionDigits: 1 });
const weeks = n => `${n} semaine${n > 1 ? 's' : ''}`;
const people = n => `${n} membre${n > 1 ? 's' : ''}`;

// The message of the week (customId qt:me)
export function questBoardPayload(view) {
	const embed = new EmbedBuilder().setColor(color(view.color)).setTitle('🎯 Les quêtes de la semaine')
		.setDescription(cut([
			...view.quests.map((x, i) => `**${i + 1}.** ${x.text}${x.done ? ` · fait par ${people(x.done)}` : ''}`),
			'', `Termine-les toutes avant ${at(view.endsAt, 'F')} (${at(view.endsAt, 'R')}), puis recommence chaque semaine pour garder ta série.`,
		].join('\n'), 4096));
	const gains = [
		...(view.weeklyRoleId ? [`Semaine terminée : <@&${view.weeklyRoleId}>`] : []),
		...view.streakRewards.map(r => `🔥 ${weeks(r.weeks)} de suite : <@&${r.roleId}>`),
	];
	if (gains.length) embed.addFields({ name: '🎁 À gagner', value: cut(gains.join('\n'), 1024) });
	if (view.finished) {
		const more = view.finished - view.latest.length;
		embed.addFields({ name: `✅ Terminées par ${people(view.finished)}`, value: cut(view.latest.map(p => `<@${p.userId}>`).join(' ') + (more > 0 ? ` et ${more} de plus` : ''), 1024) });
	}
	if (view.streaks.length) embed.addFields({ name: '🔥 Plus longues séries', value: view.streaks.map(s => `<@${s.userId}> · ${weeks(s.streak)}`).join('\n') });
	return {
		embeds: [embed],
		components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('qt:me').setLabel('Où j’en suis').setEmoji('📍').setStyle(ButtonStyle.Primary))],
		allowedMentions: { parse: [] },
	};
}

const bar = (value, target) => {
	const full = Math.min(10, Math.floor((value / target) * 10));
	return '▰'.repeat(full) + '▱'.repeat(10 - full);
};

export function questProgressPayload(view) {
	const lines = view.quests.map(x => `${x.done ? '✅' : '⬜'} **${x.text}**\n${bar(x.done ? x.target : x.value, x.target)} ${number(x.done ? x.target : x.value)} / ${number(x.target)}`);
	const left = view.quests.filter(x => !x.done).length;
	lines.push('', view.completed ? `Semaine terminée, bravo ! Prochaines quêtes ${at(view.endsAt, 'R')}.` : `Encore ${left} quête${left > 1 ? 's' : ''}, fin ${at(view.endsAt, 'R')}.`);
	if (!view.linked) lines.push('', '⚠️ Aucun compte du jeu n’est lié à ton Discord : ton temps en ville ne peut pas compter. Lance FiveM avec Discord ouvert, puis reconnecte-toi.');
	const embed = new EmbedBuilder().setColor(color(view.color)).setTitle('🎯 Tes quêtes').setDescription(lines.join('\n'))
		.addFields({ name: '🔥 Ta série', value: view.streak ? `${weeks(view.streak)}${view.best > view.streak ? ` (record : ${view.best})` : ''}` : 'Pas encore commencée', inline: true });
	if (view.next) embed.addFields({ name: 'Prochaine récompense', value: `<@&${view.next.roleId}> à ${weeks(view.next.weeks)}`, inline: true });
	return { embeds: [embed.setFooter({ text: 'Les chiffres arrivent avec quelques minutes de retard' })], allowedMentions: { parse: [] } };
}
