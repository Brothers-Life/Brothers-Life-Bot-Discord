import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, ModalBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
import { emojiOf } from './messages.js';

const color = hex => Number.parseInt(hex.slice(1), 16);
const cut = (value, max) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

// The message members use (customId rr:pick:<panelId> for the menu, rr:get:<panelId>:<roleId> for the buttons).
// panel: the settings, with the name to show of each role in entries[].label
export function rolePanelPayload(panel) {
	const embed = new EmbedBuilder().setColor(color(panel.color)).setTitle(panel.title);
	let description = panel.description;
	if (panel.listRoles) {
		const lines = panel.entries.map(e => `${e.emoji && emojiOf(e.emoji) ? `${e.emoji} ` : ''}<@&${e.roleId}>${e.description ? ` · ${e.description}` : ''}${e.mode === 'review' ? ' · *validé par le staff*' : ''}`);
		description = [description, lines.join('\n')].filter(Boolean).join('\n\n');
	}
	if (description) embed.setDescription(cut(description, 4096));
	if (panel.imageUrl) embed.setImage(panel.imageUrl);
	if (panel.maxRoles) embed.setFooter({ text: panel.maxRoles === 1 ? 'Un seul rôle possible : un nouveau choix remplace l’ancien.' : `${panel.maxRoles} rôles maximum.` });

	const components = [];
	if (panel.display === 'buttons') {
		const buttons = panel.entries.slice(0, 25).map((e) => {
			const button = new ButtonBuilder().setCustomId(`rr:get:${panel.id}:${e.roleId}`).setLabel(cut(e.label, 80)).setStyle(e.mode === 'review' ? ButtonStyle.Primary : ButtonStyle.Secondary);
			if (emojiOf(e.emoji)) button.setEmoji(emojiOf(e.emoji));
			return button;
		});
		for (let i = 0; i < buttons.length; i += 5) components.push(new ActionRowBuilder().addComponents(buttons.slice(i, i + 5)));
	}
	else {
		components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`rr:pick:${panel.id}`).setPlaceholder('Choisis un rôle').addOptions(panel.entries.slice(0, 25).map((e) => {
			const option = { label: cut(e.label, 100), value: e.roleId, description: cut(e.description || (e.mode === 'review' ? 'Demande validée par le staff' : 'Donné tout de suite'), 100) };
			if (emojiOf(e.emoji)) option.emoji = emojiOf(e.emoji);
			return option;
		}))));
	}
	return { embeds: [embed], components, allowedMentions: { parse: [] } };
}

const STATUS = {
	pending: { color: 0xf5a524, label: '⏳ En attente' },
	approved: { color: 0x3ba55d, label: '✅ Acceptée' },
	rejected: { color: 0xed4245, label: '❌ Refusée' },
	cancelled: { color: 0x4f545c, label: '⚫ Annulée' },
};

// The request in the staff channel (customId rr:ok:<id>, rr:no:<id>)
export function roleClaimPayload({ claim, guildName }) {
	const status = STATUS[claim.status] ?? STATUS.pending;
	const embed = new EmbedBuilder().setColor(status.color).setTitle(cut(`Demande de rôle : ${claim.roleName}`, 256))
		.setDescription(`<@${claim.userId}>${guildName ? ` sur **${guildName}**` : ''}${claim.days ? ` · pour ${claim.days} jour${claim.days > 1 ? 's' : ''}` : ''}`)
		.setFooter({ text: `Demande #${claim.id}` })
		.setTimestamp(new Date(claim.createdAt));
	for (const { question, answer } of claim.answers) embed.addFields({ name: cut(question, 256), value: cut(answer, 1000) });
	embed.addFields({ name: 'Statut', value: claim.reviewedBy && claim.status !== 'pending' ? `${status.label} par <@${claim.reviewedBy}>` : status.label });
	if (claim.reason && claim.status !== 'pending') embed.addFields({ name: 'Raison', value: cut(claim.reason, 500) });
	const components = claim.status === 'pending' ? [new ActionRowBuilder().addComponents(
		new ButtonBuilder().setCustomId(`rr:ok:${claim.id}`).setStyle(ButtonStyle.Success).setLabel('Accepter').setEmoji('✅'),
		new ButtonBuilder().setCustomId(`rr:no:${claim.id}`).setStyle(ButtonStyle.Danger).setLabel('Refuser').setEmoji('❌'),
	)] : [];
	return { embeds: [embed], components };
}

export function roleRequestModal({ panelId, roleId, label, questions }) {
	return new ModalBuilder().setCustomId(`rr:form:${panelId}:${roleId}`).setTitle(cut(`Demander : ${label}`, 45)).addComponents(questions.map((question, i) => new ActionRowBuilder().addComponents(
		new TextInputBuilder().setCustomId(`q${i}`).setLabel(question.label).setRequired(question.required).setMaxLength(question.long ? 1000 : 200)
			.setStyle(question.long ? TextInputStyle.Paragraph : TextInputStyle.Short),
	)));
}

export function roleRefusalModal(claimId) {
	return new ModalBuilder().setCustomId(`rr:noform:${claimId}`).setTitle('Refuser la demande').addComponents(
		new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('reason').setLabel('Raison (facultatif, envoyée en MP)')
			.setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(500)),
	);
}

const oneButton = (customId, label) => [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(ButtonStyle.Secondary))];

// What the member sees after picking a role they hold, or already asked for
export function heldPayload({ panelId, roleId, removable }) {
	return removable
		? { content: `Tu as déjà le rôle <@&${roleId}>.`, components: oneButton(`rr:drop:${panelId}:${roleId}`, 'Retirer ce rôle'), allowedMentions: { parse: [] } }
		: { content: `Tu as déjà le rôle <@&${roleId}>.`, allowedMentions: { parse: [] } };
}

export function pendingPayload(claimId) {
	return { content: 'Ta demande pour ce rôle attend déjà la réponse du staff.', components: oneButton(`rr:cancel:${claimId}`, 'Annuler ma demande') };
}
