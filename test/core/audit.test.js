import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestCore, ALICE, BOB, MAIN } from '../helpers.js';

test('staff actions: filtered by origin and by text, counted by member and by kind', async () => {
	const { core } = await createTestCore();
	const { audit } = core;
	const before = (await audit.query({ limit: 200 })).length;
	await audit.record({ actorId: ALICE, source: 'panel', action: 'sanctions.ban', guildId: MAIN, target: '300000000000000009', details: { user: 'lea', reason: 'Insultes 100% gratuites' } });
	await audit.record({ actorId: ALICE, source: 'bot', action: 'sanctions.warn', guildId: MAIN, target: '300000000000000009', details: { user: 'lea', reason: 'Spam' } });
	await audit.record({ actorId: BOB, source: 'panel', action: 'ranks.update', target: '4', details: { name: 'Modo', level: [30, 40] } });
	await audit.record({ actorId: 'system', source: 'system', action: 'staff_sync.member', guildId: MAIN, target: ALICE, details: { added: ['Modo'] } });

	const actions = async filter => (await audit.query(filter)).map(e => e.action);
	assert.equal((await audit.query({ limit: 200 })).length, before + 4);
	assert.deepEqual(await actions({ source: 'bot', actorId: ALICE }), ['sanctions.warn']);
	assert.deepEqual(await actions({ source: 'panel', actorId: ALICE }), ['sanctions.ban']);
	assert.deepEqual(await actions({ search: 'insultes' }), ['sanctions.ban'], 'text of the details, whatever the case');
	assert.deepEqual(await actions({ search: 'modo', actorId: BOB }), ['ranks.update']);
	assert.deepEqual(await actions({ search: '300000000000000009', action: 'sanctions' }), ['sanctions.warn', 'sanctions.ban'], 'the target too');
	// % and _ are text, not wildcards
	assert.deepEqual(await actions({ search: '100%' }), ['sanctions.ban']);
	assert.deepEqual(await actions({ search: '1_0' }), []);
	assert.deepEqual(await actions({ source: 'nonsense', actorId: BOB }), ['ranks.update'], 'an unknown origin filters nothing');

	const summary = await audit.summary({ from: Date.now() - 60_000 });
	assert.deepEqual(summary.actors.filter(a => [ALICE, BOB].includes(a.actorId)).map(a => [a.actorId, a.count]), [[ALICE, 2], [BOB, 1]]);
	assert.ok(!summary.actors.some(a => a.actorId === 'system'), 'the bot itself is not ranked');
	assert.equal(summary.categories.find(c => c.category === 'sanctions').count, 2);
	const mine = await audit.summary({ from: Date.now() - 60_000, actorId: BOB });
	assert.deepEqual([mine.total, mine.categories], [1, [{ category: 'ranks', count: 1 }]]);
	assert.equal((await audit.summary({ from: Date.now() + 60_000 })).total, 0);
});
