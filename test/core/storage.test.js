import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openTestDb } from '../db.js';
import { createSettings } from '../../src/db/index.js';
import { createPrincipal } from '../../src/core/permissions.js';
import { ForbiddenError, ValidationError } from '../../src/core/errors.js';
import { createStorage, growthPerDay, storageLevel } from '../../src/core/storage.js';

const admin = { ...createPrincipal({ id: '100000000000000001', permissions: ['panel.access', 'status.view', 'status.manage'] }), source: 'panel' };
const viewer = { ...createPrincipal({ id: '100000000000000002', permissions: ['panel.access', 'status.view'] }), source: 'panel' };
const HOUR = 3600_000;
const DAY = 24 * HOUR;

async function setup({ config = {}, now = () => Date.now() } = {}) {
	const db = await openTestDb();
	const settings = createSettings(db);
	const calls = { notifications: [], logs: [], audit: [] };
	const storage = createStorage({
		db, settings, config, now,
		cache: { memory: async () => ({ used: 5_000_000, max: 0 }) },
		archives: { totals: async () => ({ parts: 2, rows: 40_000, rawBytes: 30_000_000, bytes: 1_500_000 }) },
		audit: { record: async e => calls.audit.push(e) },
		logs: { log: async (guildId, category, message) => calls.logs.push({ guildId, category, message }) },
		notify: n => calls.notifications.push(n),
		logger: { warn: () => undefined },
	});
	return { db, settings, storage, calls };
}

test('growth: least squares over the samples, null with too few or too short', () => {
	assert.equal(growthPerDay([{ t: 0, bytes: 1 }]), null);
	assert.equal(growthPerDay([{ t: 0, bytes: 1 }, { t: HOUR, bytes: 2 }]), null);
	const samples = Array.from({ length: 25 }, (_, i) => ({ t: i * HOUR, bytes: 1000 + i * 100 }));
	assert.equal(Math.round(growthPerDay(samples)), 2400);
	assert.equal(storageLevel({ pct: 95, daysLeft: null }, { warnPct: 80, dangerPct: 90 }), 'danger');
	assert.equal(storageLevel({ pct: 85, daysLeft: null }, { warnPct: 80, dangerPct: 90 }), 'warn');
	assert.equal(storageLevel({ pct: 40, daysLeft: 5 }, { warnPct: 80, dangerPct: 90 }), 'warn');
	assert.equal(storageLevel({ pct: null, daysLeft: null }, { warnPct: 80, dangerPct: 90 }), 'ok');
});

test('report: size against the quota, growth from the hourly samples, biggest tables, Redis and archives', async () => {
	let clock = Date.now();
	const { db, storage } = await setup({ config: { DATABASE_QUOTA_MB: '100000' }, now: () => clock });
	// Two days of samples growing by 10 Mo a day
	for (let i = 48; i > 0; i--) await db.raw('INSERT INTO storage_samples (ts, db_bytes) VALUES (to_timestamp($1 / 1000.0), pg_database_size(current_database()) - $2)', [clock - i * HOUR, Math.round(i * 10_485_760 / 24)]);
	assert.equal(await storage.sample(), true);
	assert.equal(await storage.sample(), false, 'once an hour');
	const r = await storage.report();
	assert.equal(r.quota, 100000 * 1048576);
	assert.ok(r.pct < 1);
	assert.equal(r.level, 'ok');
	assert.ok(Math.abs(r.growthPerDay - 10_485_760) < 1_048_576, `growth ${r.growthPerDay}`);
	assert.ok(r.daysLeft > 1000 && r.fullAt > clock);
	assert.ok(r.tables.length > 0 && r.tables.every(t => typeof t.bytes === 'number'));
	assert.deepEqual(r.redis, { used: 5_000_000, max: 0 });
	assert.equal(r.archives.rows, 40_000);
	assert.ok(r.history.length >= 2);
	clock += 2 * HOUR;
	assert.equal(await storage.sample(), true);
});

test('tick: alert when the level goes up, not again at the same level, again a day later at danger', async () => {
	let clock = Date.now();
	const { storage, calls } = await setup({ config: { DATABASE_QUOTA_MB: '1' }, now: () => clock });
	assert.equal(await storage.tick(), 'danger');
	assert.equal(calls.notifications.length, 1);
	assert.deepEqual({ ...calls.notifications[0], body: undefined }, { type: 'storage_alert', permission: 'status.view', title: 'Base de données presque pleine', body: undefined, url: '/status' });
	assert.equal(calls.logs[0].category, 'system');
	await storage.tick();
	assert.equal(calls.notifications.length, 1);
	clock += DAY + HOUR;
	await storage.tick();
	assert.equal(calls.notifications.length, 2);
});

test('config: quota and thresholds checked, status.manage needed, audited', async () => {
	const { storage, calls } = await setup();
	await assert.rejects(storage.setConfig(viewer, { quotaMb: 10240 }), ForbiddenError);
	await assert.rejects(storage.setConfig(admin, { quotaMb: 5 }), ValidationError);
	await assert.rejects(storage.setConfig(admin, { warnPct: 95, dangerPct: 90 }), ValidationError);
	const cfg = await storage.setConfig(admin, { quotaMb: 10240, warnPct: 75 });
	assert.deepEqual(cfg, { quotaMb: 10240, warnPct: 75, dangerPct: 90 });
	assert.equal(calls.audit[0].action, 'system.storage_config');
	assert.equal((await storage.report()).quota, 10240 * 1048576);
	assert.equal((await storage.setConfig(admin, { quotaMb: null })).quotaMb, null);
});

test('compaction: needs the quota and the room, runs in the background, one at a time', async () => {
	const { db, storage, calls } = await setup();
	await assert.rejects(storage.compact(viewer, 'storage_samples'), ForbiddenError);
	await assert.rejects(storage.compact(admin, 'storage_samples'), /quota/);
	await storage.setConfig(admin, { quotaMb: 100_000 });
	await assert.rejects(storage.compact(admin, 'pas une table'), ValidationError);
	await assert.rejects(storage.compact(admin, 'absent_table'), ValidationError);
	await db.raw('INSERT INTO storage_samples (ts, db_bytes) SELECT now() - make_interval(hours => i), i FROM generate_series(1, 500) AS i');
	await db.raw('DELETE FROM storage_samples WHERE db_bytes > 10');
	const started = await storage.compact(admin, 'storage_samples');
	assert.equal(started.state, 'running');
	let state = started;
	for (let i = 0; i < 100 && state.state === 'running'; i++) {
		await new Promise(resolve => setTimeout(resolve, 50));
		state = await storage.compactionState();
	}
	assert.equal(state.state, 'done', state.error);
	assert.ok(state.after <= state.before);
	assert.equal(calls.audit.at(-1).action, 'system.storage_compact');
	assert.equal((await db.raw('SELECT COUNT(*)::int AS n FROM storage_samples')).rows[0].n, 10);
	// A running one blocks the next
	await db.raw('UPDATE settings SET value = $1 WHERE key = \'storage.compaction\'', [JSON.stringify({ state: 'running', table: 'x', startedAt: Date.now() })]);
	await assert.rejects(storage.compact(admin, 'storage_samples'), /déjà en cours/);
});

test('night compaction: the table with the most free room is compacted by itself at night, once a week', async () => {
	const night = new Date();
	night.setUTCHours(3, 0, 0, 0);
	let clock = night.getTime();
	const db = await openTestDb();
	const settings = createSettings(db);
	const logged = [];
	const storage = createStorage({
		db, settings, now: () => clock, config: { DATABASE_QUOTA_MB: '100000' },
		logs: { log: async (guildId, category, message) => logged.push(message) },
		logger: { warn: () => undefined },
		autoCompact: { hours: [3, 4, 5], minBytes: 0, share: 0.3, everyMs: 7 * DAY },
	});
	// A table left mostly empty by the cleaning
	await db.raw('INSERT INTO storage_samples (ts, db_bytes) SELECT now() - make_interval(mins => i), i FROM generate_series(1, 20000) AS i');
	await db.raw('DELETE FROM storage_samples WHERE db_bytes > 10');
	await db.raw('ANALYZE storage_samples');
	const started = await storage.autoCompactTick();
	assert.equal(started.table, 'storage_samples');
	assert.ok(await started.done > 0);
	assert.equal((await storage.compactionState()).state, 'done');
	await new Promise(resolve => setTimeout(resolve, 50));
	assert.equal(logged[0].title, 'Table de la base compactée');
	// Not twice the same night, and never by day
	assert.equal(await storage.autoCompactTick(), null);
	clock += 12 * HOUR;
	assert.equal(await storage.autoCompactTick(), null);
});
