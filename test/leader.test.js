import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLeader, saveHandover, takeHandover } from '../src/app/leader.js';
import { openTestDb } from './db.js';

const silent = { info: () => undefined, warn: () => undefined, error: () => undefined };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

test('one active bot: the second waits, takes over on release; handover read once', async () => {
	const db = await openTestDb();
	const make = onLost => createLeader({ options: db.options, logger: silent, lock: 'test_leader_1', onLost });
	const first = make();
	const second = make();
	assert.deepEqual(await first.acquire(), { waited: false, closed: false });
	let taken = null;
	const waiting = second.acquire().then((r) => { taken = r; });
	await pause(300);
	assert.equal(taken, null);
	// Waiting must not hold a snapshot for hours: nothing could be cleaned in the database meanwhile
	const { rows } = await db.raw('SELECT query FROM pg_stat_activity WHERE application_name LIKE \'brl-leader:%\' AND datname = current_database() AND state <> \'idle\' AND query LIKE \'%pg_advisory_lock%\'');
	assert.equal(rows.length, 0);
	await saveHandover(db, { handled: ['a'], music: [] });
	await first.release();
	await waiting;
	assert.deepEqual(taken, { waited: true, closed: false });
	assert.deepEqual(await takeHandover(db), { handled: ['a'], music: [] });
	assert.equal(await takeHandover(db), null);
	await second.release();
});

test('a bot stopped while waiting gives up; a cut session takes its lock back', async () => {
	const db = await openTestDb();
	let lost = false;
	const first = createLeader({ options: db.options, logger: silent, lock: 'test_leader_2', onLost: () => { lost = true; } });
	const second = createLeader({ options: db.options, logger: silent, lock: 'test_leader_2' });
	await first.acquire();
	const waiting = second.acquire();
	await pause(200);
	await second.release();
	assert.equal((await waiting).closed, true);
	await db.raw('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name LIKE \'brl-leader:%\' AND datname = current_database()');
	for (let i = 0; i < 100 && (i < 5 || !first.held); i++) await pause(50);
	assert.equal(first.held, true);
	assert.equal(lost, false);
	await first.release();
});
