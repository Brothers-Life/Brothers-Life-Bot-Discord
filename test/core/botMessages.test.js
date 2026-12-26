import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withNetwork, ALICE, MAIN, OTHER } from '../helpers.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../../src/core/errors.js';

const CHANNEL = '610000000000000501';
const ID = '630000000000000501';
const where = { guildId: MAIN, channelId: CHANNEL, messageId: ID };

async function setup() {
	const ctx = await withNetwork();
	ctx.warnings = [];
	ctx.executor.botMessages.set(ID, { id: ID, guildId: MAIN, channelId: CHANNEL, editable: true, attachments: [], payload: { content: 'Avant', embeds: [], buttons: [], menus: [] } });
	return { ...ctx, messages: ctx.core.botMessages };
}

test('bot messages: found by link, edited, the previous text kept', async () => {
	const { messages, owner, executor, core } = await setup();
	const found = await messages.find(owner, `https://discord.com/channels/${MAIN}/${CHANNEL}/${ID}`);
	assert.deepEqual(found.owners, []);
	const edited = await messages.edit(owner, where, { content: 'Après' });
	assert.equal(edited.payload.content, 'Après');
	assert.equal(executor.botMessageEdits.length, 1);
	assert.equal(edited.versions[0].payload.content, 'Avant');
	assert.equal(edited.versions[0].editedBy, owner.id);
	for (let i = 0; i < 12; i++) await messages.edit(owner, where, { content: `v${i}` });
	assert.equal((await core.db.prepare('SELECT COUNT(*) AS n FROM bot_message_edits').get()).n, 10, 'the last ten only');
	assert.equal((await core.db.prepare('SELECT COUNT(*) AS n FROM audit_log WHERE action = \'botmessages.edit\'').get()).n, 13);
});

test('bot messages: only its own, on the network, with the permission', async () => {
	const { messages, owner, executor } = await setup();
	await assert.rejects(messages.get({ id: ALICE, can: () => false }, where), ForbiddenError);
	await assert.rejects(messages.edit({ id: ALICE, can: () => false }, where, { content: 'x' }), ForbiddenError);
	await assert.rejects(messages.get(owner, { ...where, guildId: OTHER }), ValidationError);
	await assert.rejects(messages.get(owner, { ...where, messageId: '630000000000000999' }), NotFoundError);
	executor.botMessages.set('630000000000000998', 'not_mine');
	await assert.rejects(messages.get(owner, { ...where, messageId: '630000000000000998' }), /pas été envoyé par le bot/);
});

test('bot messages: tells which part of the bot rewrites the message, log channels left out of the search', async () => {
	const { messages, owner, core, executor } = await setup();
	const warned = [];
	const { createBotMessages } = await import('../../src/core/botMessages.js');
	const strict = createBotMessages({ db: core.db, network: core.network, audit: core.audit, executor, logger: { warn: (...a) => warned.push(a.join(' ')) } });
	await core.db.prepare('INSERT INTO built_messages (name, payload, message_id, created_by, created_at, updated_at) VALUES (\'x\', \'{}\', ?, \'1\', 0, 0)').run(ID);
	assert.deepEqual((await strict.get(owner, where)).owners, [{ label: 'Créateur d’embeds', url: '/embeds' }]);
	assert.deepEqual(warned, [], 'every table looked at exists');
	await core.db.prepare('INSERT INTO log_routes (guild_id, category, channel_id) VALUES (?, \'system\', ?)').run(MAIN, CHANNEL);
	assert.deepEqual((await messages.list(owner, { guildId: MAIN })).options.skip, [CHANNEL]);
	assert.deepEqual((await messages.list(owner, { guildId: MAIN, channelId: CHANNEL })).options.skip, []);
});
