import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { withNetwork, ALICE, BOB, MAIN, OTHER } from '../helpers.js';
import { analyzeRetention, createRetention } from '../../src/core/retention.js';
import { createFivemMirror } from '../../src/core/fivem/mirror.js';
import { ValidationError } from '../../src/core/errors.js';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-26T12:00:00Z');
const ago = days => NOW - days * DAY;
const day = at => new Date(at).toISOString().slice(0, 10);
const step = (report, key) => report.steps.find(s => s.key === key);

test('retention: judged only once the whole window is over', () => {
	const activity = new Map([
		['a', [{ day: day(ago(38)), spoke: true }, { day: day(ago(31)), played: true }, { day: day(ago(2)), voice: true }]],
		['b', [{ day: day(ago(39)), spoke: true }]],
	]);
	const report = analyzeRetention([
		{ userId: 'a', joinedAt: ago(40), leftAt: null },
		{ userId: 'b', joinedAt: ago(40), leftAt: ago(38) },
		{ userId: 'c', joinedAt: ago(2), leftAt: null },
	], activity, NOW);
	assert.deepEqual([report.total, report.present], [3, 2]);
	assert.deepEqual(step(report, 'd1'), { key: 'd1', days: 1, eligible: 2, active: 2, readyAt: null });
	assert.deepEqual(step(report, 'd7'), { key: 'd7', days: 7, eligible: 2, active: 1, readyAt: null });
	// Nothing between the 30th and the 36th day
	assert.deepEqual(step(report, 'd30'), { key: 'd30', days: 30, eligible: 2, active: 0, readyAt: null });
	assert.equal(report.departures.buckets.find(b => b.key === 'three').count, 1);
	assert.deepEqual(report.quiet.map(p => p.userId), ['c']);
	assert.equal(report.firsts.find(f => f.key === 'spoke').count, 2);
	assert.deepEqual(report.compare.find(c => c.key === 'spoke').no, { total: 1, active: 0 }, 'b spoke on the first day, a on the third');
});

test('retention: the share still there never goes up, and recent arrivals do not distort it', () => {
	const report = analyzeRetention([
		{ userId: 'a', joinedAt: ago(20), leftAt: ago(18.5) }, { userId: 'b', joinedAt: ago(20), leftAt: null },
		{ userId: 'c', joinedAt: ago(0.5), leftAt: null },
	], new Map(), NOW);
	const at = n => report.survival.find(s => s.day === n)?.percent;
	assert.deepEqual([at(0), at(1), at(2), at(20)], [100, 100, 50, 50]);
	assert.equal(at(21), undefined);
	const empty = analyzeRetention([], new Map(), NOW);
	assert.deepEqual([empty.total, empty.survival.length, empty.steps[0].readyAt], [0, 0, null]);
});

test('retention: a result not possible yet says when it will be', () => {
	const report = analyzeRetention([{ userId: 'a', joinedAt: ago(10), leftAt: null }], new Map(), NOW);
	assert.equal(step(report, 'd1').readyAt, null);
	assert.equal(day(step(report, 'd30').readyAt), day(ago(10) + 37 * DAY));
});

async function setup() {
	const ctx = await withNetwork();
	const retention = createRetention({
		db: ctx.db, network: ctx.core.network, cache: { wrap: (_key, _opts, build) => build() }, executor: ctx.executor,
		mirror: createFivemMirror({ db: ctx.db, logger: { warn: () => undefined } }), logger: { warn: () => undefined }, now: () => NOW,
	});
	const join = ctx.db.prepare('INSERT INTO invite_joins (guild_id, user_id, bot, rejoin, joined_at, left_at) VALUES (?, ?, ?, ?, ?, ?)');
	return { ...ctx, retention, join };
}

test('retention: one arrival per person, no bots, no returning members', async () => {
	const { retention, join, db, executor } = await setup();
	const [bot, back] = ['300000000000000061', '300000000000000062'];
	executor.guildMembers.set(MAIN, [{ id: bot, username: 'robot', bot: true }]);
	await join.run(MAIN, ALICE, 0, 0, ago(20), ago(19));
	await join.run(MAIN, ALICE, 0, 1, ago(15), null);
	await join.run(OTHER, ALICE, 0, 0, ago(5), null);
	await join.run(MAIN, BOB, 1, 0, ago(20), null);
	await join.run(MAIN, bot, 0, 0, ago(20), null);
	await join.run(MAIN, back, 0, 1, ago(20), null);
	await db.prepare('INSERT INTO stats_activity (guild_id, day, user_id, channel_id, messages, voice_seconds) VALUES (?, ?, ?, ?, ?, ?)').run(MAIN, day(ago(12)), ALICE, '1', 3, 0);
	const report = await retention.report({ guildId: MAIN });
	assert.deepEqual([report.total, report.present, report.since], [1, 1, ago(20)]);
	assert.equal(step(report, 'd7').active, 1);
	assert.equal((await retention.report({ guildId: 'all' })).total, 1);
	assert.equal((await retention.report({ guildId: OTHER, days: 30 })).total, 1);
	await assert.rejects(retention.report({ guildId: '123456789012345678' }), ValidationError);
});

test('retention: arrivals of the journal are taken over once, without any inviter', async () => {
	const { join, db } = await setup();
	const event = db.prepare('INSERT INTO events (at, guild_id, category, type, user_id, summary) VALUES (?, ?, \'members\', ?, ?, \'x\')');
	await event.run(ago(28), MAIN, 'member_join', ALICE);
	await event.run(ago(27), MAIN, 'member_leave', ALICE);
	await event.run(ago(26), MAIN, 'member_join', ALICE);
	await event.run(ago(10), MAIN, 'member_join', BOB);
	await join.run(MAIN, BOB, 0, 0, ago(10), null);
	const sql = await readFile(new URL('../../src/db/migrations/028_retention_quests.sql', import.meta.url), 'utf8');
	await db.prepare(sql.slice(sql.indexOf('INSERT INTO invite_joins'), sql.indexOf(';'))).run();
	const rows = await db.prepare('SELECT user_id AS "userId", inviter_id AS inviter, rejoin, joined_at AS joined, left_at AS "left" FROM invite_joins ORDER BY joined_at').all();
	assert.deepEqual(rows, [
		{ userId: ALICE, inviter: null, rejoin: 0, joined: ago(28), left: ago(27) },
		{ userId: ALICE, inviter: null, rejoin: 1, joined: ago(26), left: null },
		{ userId: BOB, inviter: null, rejoin: 0, joined: ago(10), left: null },
	]);
});
