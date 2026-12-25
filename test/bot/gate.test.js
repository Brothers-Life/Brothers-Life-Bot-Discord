import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGate, packetKey } from '../../src/bot/gate.js';

const message = id => ({ t: 'MESSAGE_CREATE', d: { id } });

test('two bots receive the same events: each one is handled once across the handover', async () => {
	const done = [];
	const handler = who => async id => { done.push(`${who}:${id}`); };
	const old = createGate({ active: false });
	old.open([]);
	const next = createGate({ active: false });
	const receive = (gate, who, id) => {
		gate.packet(message(id));
		gate.run('messageCreate', handler(who), [id]);
	};
	for (const id of ['1', '2']) {
		receive(old, 'old', id);
		receive(next, 'next', id);
	}
	const handled = old.close();
	receive(old, 'old', '3');
	receive(next, 'next', '3');
	assert.equal(next.open(handled), 1);
	receive(next, 'next', '4');
	assert.deepEqual(done, ['old:1', 'old:2', 'next:3', 'next:4']);
});

test('nothing left by the previous bot: the waiting events are dropped, and old ones never replayed', () => {
	let clock = 0;
	const done = [];
	const gate = createGate({ active: false, now: () => clock });
	gate.packet(message('1'));
	gate.run('messageCreate', () => done.push('1'), []);
	assert.equal(gate.open(null), 0);
	const other = createGate({ active: false, now: () => clock });
	other.packet(message('1'));
	other.run('messageCreate', () => done.push('late'), []);
	clock = 60_000;
	assert.equal(other.open([]), 0);
	assert.deepEqual(done, []);
	assert.equal(packetKey({ t: 'GUILD_MEMBER_ADD', d: { user: { id: '1' } } }), packetKey({ t: 'GUILD_MEMBER_ADD', d: { user: { id: '1' } } }));
});

test('a failing handler is logged, settle waits for the running ones', async () => {
	const errors = [];
	const gate = createGate({ logger: { error: (...args) => errors.push(args) } });
	let finished = false;
	gate.run('x', async () => { throw new Error('boom'); }, []);
	gate.run('y', async () => {
		await new Promise(resolve => setTimeout(resolve, 30));
		finished = true;
	}, []);
	await gate.settle(2000);
	assert.equal(finished, true);
	assert.equal(errors.length, 1);
});

test('a packet changed by discord.js after its arrival (circular) is still handled, with the same key', async () => {
	const gate = createGate({ active: false });
	const packet = { t: 'MESSAGE_UPDATE', d: { id: '1', author: { id: '2' }, member: {} } };
	const key = packetKey(structuredClone(packet));
	gate.packet(packet);
	packet.d.member.user = packet.d.author;
	packet.d.author.member = packet.d.member;
	let ran = 0;
	gate.run('messageUpdate', () => { ran += 1; }, []);
	assert.equal(gate.open([]), 1);
	await gate.settle(100);
	assert.equal(ran, 1);
	assert.deepEqual(gate.close(), [key]);
});
