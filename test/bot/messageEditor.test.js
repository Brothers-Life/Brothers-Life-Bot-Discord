import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MessageFlags } from 'discord.js';
import { editBody, readMessage, summarize } from '../../src/bot/messageEditor.js';
import { normalizeEdit, parseMessageLink } from '../../src/core/botMessages.js';

const IMAGE = 'https://cdn.discordapp.com/attachments/610000000000000001/620000000000000001/logo.png?ex=1&is=2';
const message = (extra = {}) => ({
	id: '630000000000000001', channelId: '610000000000000001', guildId: '900000000000000001', url: 'https://discord.com/x', createdTimestamp: 5, editedTimestamp: null,
	content: 'Salut', attachments: new Map(), flags: { has: () => false },
	embeds: [
		{ data: { type: 'rich', title: 'Un', image: { url: IMAGE }, timestamp: '2026-01-01T00:00:00.000Z', author: { name: 'Moi', url: 'https://a.fr' } } },
		{ data: { type: 'link', title: 'Aperçu d’un lien' } },
		{ data: { type: 'rich', title: 'Deux', color: 0xff9628 } },
	],
	components: [
		{ type: 1, components: [{ type: 2, style: 1, custom_id: 'ticket:open:1', label: 'Ouvrir', emoji: { id: '640000000000000001', name: 'logo' } }, { type: 2, style: 5, url: 'https://b.fr', label: 'Site' }] },
		{ type: 1, components: [{ type: 3, custom_id: 'rr:pick:1', placeholder: 'Choisis', options: [{ value: 'a', label: 'A' }] }] },
	],
	...extra,
});

test('message editor: nothing changed, nothing broken', () => {
	const { payload } = readMessage(message());
	assert.deepEqual(payload.embeds.map(e => e.title), ['Un', 'Deux'], 'link previews left out');
	const body = editBody(message(), normalizeEdit(payload));
	assert.deepEqual(body.components, message().components);
	assert.equal(body.embeds[0].image.url, 'attachment://logo.png', 'an image sent with the message stays in its embed');
	assert.equal(body.embeds[0].timestamp, '2026-01-01T00:00:00.000Z', 'the original date');
	assert.equal(body.embeds[0].author.url, 'https://a.fr');
	assert.equal('color' in body.embeds[0], false, 'no color stays no color');
	assert.equal(body.embeds[1].color, 0xff9628);
});

test('message editor: texts, buttons and menus change, the ids stay', () => {
	const { payload } = readMessage(message());
	const [open] = payload.buttons;
	const body = editBody(message(), normalizeEdit({
		...payload, content: 'Bonjour', embeds: [payload.embeds[1]],
		// The link is dropped, a new one added; leaving out an action button does not remove it
		buttons: [{ ...open, label: 'Créer', style: 'success' }, { key: null, label: 'Forum', url: 'https://c.fr', emoji: '🔗' }],
		menus: [{ ...payload.menus[0], placeholder: 'Ton choix', options: [{ value: 'a', label: 'Alpha', description: 'La première', emoji: null }] }],
	}));
	assert.equal(body.content, 'Bonjour');
	assert.deepEqual(body.embeds.map(e => e.title), ['Deux']);
	assert.deepEqual(body.components[0].components.map(c => [c.custom_id ?? c.url, c.label]), [['ticket:open:1', 'Créer'], ['https://c.fr', 'Forum']]);
	assert.equal(body.components[0].components[0].style, 3);
	assert.deepEqual(body.components[1].components[0].options, [{ value: 'a', label: 'Alpha', description: 'La première' }]);
	assert.equal(editBody(message(), normalizeEdit({ ...payload, buttons: [] })).components[0].components.length, 1);
});

test('message editor: previews of links kept, unsupported and empty messages refused', () => {
	const plain = message({ embeds: [{ data: { type: 'link', title: 'x' } }], components: [] });
	assert.equal('embeds' in editBody(plain, normalizeEdit(readMessage(plain).payload)), false);
	const v2 = message({ flags: { has: f => f === MessageFlags.IsComponentsV2 } });
	assert.equal(readMessage(v2).editable, false);
	assert.throws(() => editBody(v2, normalizeEdit({ content: 'x' })), /ne peut pas être modifié/);
	assert.throws(() => normalizeEdit({ content: ' ' }), /vide/);
	assert.throws(() => normalizeEdit({ content: 'x', buttons: [{ label: 'x', url: 'javascript:alert(1)' }] }), /Lien de bouton invalide/);
	assert.equal(summarize(message()).embeds, 2);
});

test('message links', () => {
	assert.deepEqual(parseMessageLink(' https://ptb.discord.com/channels/900000000000000001/610000000000000001/630000000000000001 '), { guildId: '900000000000000001', channelId: '610000000000000001', messageId: '630000000000000001' });
	assert.throws(() => parseMessageLink('https://discord.com/channels/@me/610000000000000001/630000000000000001'), /message privé/);
	assert.throws(() => parseMessageLink('bonjour'), /Lien invalide/);
});
