import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { openTestDb } from '../db.js';
import { createSettings } from '../../src/db/index.js';
import { createPrincipal } from '../../src/core/permissions.js';
import { ForbiddenError, ValidationError } from '../../src/core/errors.js';
import { createTelemetry, tokenFromHeader, parsePerf } from '../../src/core/telemetry/index.js';
import { scrub, isSensitiveKey } from '../../src/core/telemetry/privacy.js';
import { JOURNAL } from '../../src/core/telemetry/searchIndexes.js';
import { registerTelemetryIngestRoutes } from '../../src/web/routes/telemetry.js';

const LICENSE = 'license:0123456789abcdef0123456789abcdef01234567';
const IP = '82.64.12.34';
const CID = 'ABC12345';
const OTHER_CID = 'XYZ98765';

const ALL = ['panel.access', 'telemetry.view', 'telemetry.economy', 'telemetry.logs', 'telemetry.announce', 'telemetry.manage'];
const admin = { ...createPrincipal({ id: '100000000000000001', permissions: ALL }), source: 'panel' };
const viewer = { ...createPrincipal({ id: '100000000000000002', permissions: ['panel.access', 'telemetry.view'] }), source: 'panel' };

const services = [];
after(() => {
	for (const s of services) s.close();
});

async function setup({ config = {}, fetchImpl } = {}) {
	const db = await openTestDb();
	const settings = createSettings(db);
	const calls = { logs: [], categories: [], notifications: [], types: [], audit: [], warnings: [] };
	const logs = {
		registerCategory: (key, label, types) => calls.categories.push({ key, label, types }),
		log: async (guildId, category, message, type) => {
			calls.logs.push({ guildId, category, message, type });
			return ['700000000000000001'];
		},
	};
	const notifications = {
		registerType: (key, def) => calls.types.push({ key, ...def }),
		push: async n => {
			calls.notifications.push(n);
		},
	};
	const audit = { record: async entry => calls.audit.push(entry) };
	const logger = { warn: (...args) => calls.warnings.push(args.join(' ')), error: () => undefined, info: () => undefined };
	const telemetry = createTelemetry({ db, settings, logs, notifications, audit, config, logger, fetchImpl: fetchImpl ?? (async () => new Response(null, { status: 404 })) });
	services.push(telemetry);
	return { db, settings, telemetry, calls };
}

const ago = minutes => Date.now() - minutes * 60_000;

// What bl_telemetry sends in a few minutes of play
function realisticBatch() {
	return {
		events: [
			{ type: 'session_start', src: 5, player_name: 'Jean_Dupont', ts: ago(30), data: { license: LICENSE } },
			{ type: 'event', subtype: 'character_loaded', src: 5, citizenid: CID, player_name: 'Jean Dupont', ts: ago(29), data: { license: LICENSE } },
			{ type: 'player_snapshot', citizenid: CID, player_name: 'Jean Dupont', src: 5, ts: ago(25), data: { job: 'police', job_grade: 2, gang: 'none', cash: 1200, bank: 50000, crypto: 1.5, online: true, extra: { inventory: [{ n: 'water', c: 3 }, { n: 'bread', c: 1 }] } } },
			{ type: 'economy_snapshot', ts: ago(25), data: { player_count: 12, chars_total: 340, total_cash: 1_500_000, total_bank: 42_000_000, total_crypto: 12.5, society_total: 3_000_000 } },
			{ type: 'purchase', citizenid: CID, player_name: 'Jean Dupont', ts: ago(20), data: { shop: '24/7 Grove', item: 'water', label: 'Eau', qty: 2, unit_price: 5, total: 10, currency: 'cash' } },
			{ type: 'death', src: 5, citizenid: CID, player_name: 'Jean Dupont', ts: ago(15), data: { cause: 'balle', weapon: 'WEAPON_PISTOL', killer_cid: OTHER_CID, killer_name: 'Marc Martin', x: 100.5, y: -200.25, z: 30, screenshot_url: 'https://cdn.example.com/shots/0123456789abcdef0123456789abcdef.jpg' } },
			{ type: 'event', subtype: 'chat', src: 5, citizenid: CID, player_name: 'Jean Dupont', ts: ago(14), data: { message: 'Bonjour à tous' } },
			{ type: 'event', subtype: 'command', src: 5, citizenid: CID, player_name: 'Jean Dupont', ts: ago(13), data: { message: '/me sourit' } },
			{ type: 'event', subtype: 'bank_flow', citizenid: CID, ts: ago(12), data: { kind: 'transfer', from_cid: CID, to_cid: OTHER_CID, amount: 1500, note: 'loyer' } },
			{ type: 'vehicle_snapshot', citizenid: CID, ts: ago(11), data: { plate: 'AB123CD', model: 'sultan', garage: 'pillbox', state: 1 } },
			{ type: 'admin_action', ts: ago(10), data: { action: 'kick', admin_name: 'Modo', target_cid: OTHER_CID, target_name: 'Marc Martin', reason: 'HRP', extra: {} } },
			{ type: 'game_log', subtype: 'admindash_sanctions', citizenid: OTHER_CID, player_name: 'Marc Martin', ts: ago(9), data: { action: 'ban', admin: 'Modo', reason: 'cheat', target_ip: IP } },
			{ type: 'event', subtype: 'explosion', src: 5, citizenid: CID, player_name: 'Jean Dupont', ts: ago(8), data: { explosion_type: 7, x: 1, y: 2, z: 3 } },
			{ type: 'anticheat', src: 5, citizenid: CID, player_name: 'Jean Dupont', ts: ago(7), data: { reason: 'noclip', details: { vitesse: 42, ip: IP } } },
			{ type: 'perf_snapshot', data: { window_s: 300, players_online: 12, global: { n: 40, fps: 58.5, min: 22, worst: 80, hist: [1, 2, 10, 20, 7] }, entities: { vehicles: { total: 150, top: [{ model: 123, n: 4 }] } }, zones: [{ key: '1:2', n: 10, fps: 40, min: 20, worst: 90, obj: 300, peds: 20, veh: 10, x: 250, y: 500 }], interiors: [{ key: '9876', n: 6, fps: 30, min: 15, worst: 120, obj: 900, peds: 4, veh: 0, x: 10, y: 20, z: 30, players: 2 }], players: [{ cid: CID, name: 'Jean Dupont', n: 5, fps: 25.5, min: 12, worst: 100, obj: 400, ping: 180 }] } },
			{ type: 'profiler_snapshot', data: { span_ms: 10000, total_ms: 800, frames: 300, resources: [{ name: 'qbx_core', ms: 600, n: 1200 }, { name: 'ox_inventory', ms: 100, n: 50 }], top: [] } },
			{ type: 'db_snapshot', data: { name: '_tables', label: 'Tables', kind: 'tables', columns: ['table', 'lignes', 'octets'], rows: [['players', 340, 1048576], ['player_vehicles', 900, 524288]] } },
			{ type: 'db_snapshot', data: { name: '_resources', label: 'Ressources', kind: 'internal', columns: ['name', 'state', 'version', 'x', 'map', 'data', 'client', 'server', 'files'], rows: [['qbx_core', 'started', '1.0', '', 0, 0, 3, 5, 10], ['my_mlo', 'started', '1.0', '', 1, 2, 0, 0, 80]] } },
			{ type: 'db_snapshot', data: { name: 'license_map', label: 'Empreintes', kind: 'hidden', columns: ['cid', 'license', 'name'], rows: [[CID, 'h1', 'Jean Dupont'], [OTHER_CID, 'h2', 'Marc Martin'], ['ALT00001', 'h1', 'Jean Alt']] } },
			{ type: 'db_snapshot', data: { name: 'last_bans', label: 'Derniers bans', kind: 'table', pos: 3, columns: ['name', 'license', 'reason'], rows: [['Marc Martin', LICENSE, 'cheat']] } },
		],
		logs: [
			{ ts: ago(6), line: `[qbx_core] Player Jean_Dupont connecting from ${IP} (${LICENSE})`, labels: { channel: 'qbx_core', level: 'info', source: 'console' } },
			{ ts: ago(5), line: 'SCRIPT ERROR: @bl_shops/server.lua:12: attempt to index a nil value', labels: { channel: 'bl_shops', level: 'error', source: 'console' } },
			{ ts: ago(4), line: 'server thread hitch warning: timer interval of 312 milliseconds', labels: { channel: 'citizen-server-impl', level: 'warn', source: 'console' } },
		],
	};
}

test('privacy helpers: sensitive keys, masked identifiers, screenshot links kept', () => {
	for (const key of ['license', 'license2', 'ip', 'target_ip', 'steam_id', 'hwid', 'discord', 'tokens', 'identifier', 'xbl', 'live']) assert.ok(isSensitiveKey(key), key);
	for (const key of ['online', 'ping', 'players', 'ts', 'citizenid', 'shipping', 'delivered']) assert.ok(!isSensitiveKey(key), key);
	const out = scrub({ line: `from ${IP}:30120 ${LICENSE} steam:110000112345678`, nested: [{ license: 'x', ok: 1 }], screenshot_url: 'https://x/0123456789abcdef0123456789abcdef.jpg', at: new Date(0) });
	assert.ok(!out.line.includes(IP) && !out.line.includes('license:') && !out.line.includes('steam:'));
	assert.deepEqual(out.nested, [{ ok: 1 }]);
	assert.equal(out.screenshot_url, 'https://x/0123456789abcdef0123456789abcdef.jpg');
	assert.ok(out.at instanceof Date);
});

test('ingest token: Bearer and Basic accepted, anything else refused, never returned in clear', async () => {
	const { telemetry, calls } = await setup();
	assert.equal(await telemetry.checkIngest('Bearer anything'), false, 'no token configured: everything refused');
	assert.equal(tokenFromHeader(undefined), null);
	await assert.rejects(telemetry.generateIngestToken(viewer), ForbiddenError);
	const { token } = await telemetry.generateIngestToken(admin);
	assert.ok(token.length >= 40);
	assert.equal(await telemetry.checkIngest(`Bearer ${token}`), true);
	assert.equal(await telemetry.checkIngest(`Basic ${Buffer.from(`fivem:${token}`).toString('base64')}`), true);
	assert.equal(await telemetry.checkIngest(`Bearer ${token}x`), false);
	assert.equal(await telemetry.checkIngest(token), false);
	assert.equal(await telemetry.checkIngest('Basic !!!'), false);
	const cfg = await telemetry.config(admin);
	assert.equal(cfg.hasIngestToken, true);
	assert.equal(cfg.ingestTokenEnd, token.slice(-4));
	assert.ok(!JSON.stringify(cfg).includes(token));
	assert.ok(calls.audit.some(a => a.action === 'telemetry.token'));

	// Environment fallback (TELEMETRY_INGEST_TOKEN), until a token is set from the panel
	const env = await setup({ config: { TELEMETRY_INGEST_TOKEN: 'env-token-0123456789' } });
	assert.equal(await env.telemetry.checkIngest('Bearer env-token-0123456789'), true);
});

test('config: validated, partial updates, audit', async () => {
	const { telemetry, calls } = await setup();
	await assert.rejects(telemetry.config(viewer), ForbiddenError);
	await assert.rejects(telemetry.setConfig(admin, { fivemBase: 'ftp://x' }), ValidationError);
	await assert.rejects(telemetry.setConfig(admin, { fivemBase: 'http://169.254.169.254' }), ValidationError);
	await assert.rejects(telemetry.setConfig(admin, { timezone: 'Mars/Olympus' }), ValidationError);
	await assert.rejects(telemetry.setConfig(admin, { retention: { nope: 3 } }), ValidationError);
	await assert.rejects(telemetry.setConfig(admin, { ingestToken: 'short' }), ValidationError);
	const cfg = await telemetry.setConfig(admin, { fivemBase: 'http://192.168.1.10:30120/', alerts: { moneyJump: 500000 }, retention: { server_logs: 7 }, timezone: 'America/Montreal', ingestToken: 'my-own-token-1234567890' });
	assert.equal(cfg.fivemBase, 'http://192.168.1.10:30120');
	assert.equal(cfg.alerts.moneyJump, 500000);
	assert.equal(cfg.alerts.errors5min, 25);
	assert.equal(cfg.retention.server_logs, 7);
	assert.equal(cfg.retention.events, 180);
	// Game logs never kept longer than the cap (fixed 5 GB database disk)
	assert.equal((await telemetry.setConfig(admin, { retention: { events: 400, server_logs: 400 } })).retention.events, 365);
	assert.equal((await telemetry.config(admin)).retention.server_logs, 30);
	await telemetry.setConfig(admin, { retention: { server_logs: 7 } });
	assert.equal(cfg.timezone, 'America/Montreal');
	assert.equal(cfg.ingestToken, undefined);
	assert.equal(await telemetry.checkIngest('Bearer my-own-token-1234567890'), true);
	const again = await telemetry.setConfig(admin, { alerts: { errors5min: 10 } });
	assert.equal(again.alerts.moneyJump, 500000, 'other settings kept');
	assert.equal(again.hasIngestToken, true);
	assert.equal(calls.audit.filter(a => a.action === 'telemetry.config').length, 4);
	assert.ok(calls.categories.some(c => c.key === 'telemetry' && c.types.anticheat));
	assert.ok(calls.types.some(t => t.key === 'telemetry_alert' && t.permission === 'telemetry.view'));
});

test('a realistic batch fills every table; sessions join the character; identifiers stay out of the views', async () => {
	const { db, telemetry, calls } = await setup();
	const out = await telemetry.ingestBatch(realisticBatch());
	assert.deepEqual(out, { ok: true, events: 20, logs: 3 });
	const count = async table => Number((await db.raw(`SELECT COUNT(*) AS n FROM ${table}`)).rows[0].n);
	assert.equal(await count('tel_economy_snapshots'), 1);
	assert.equal(await count('tel_player_snapshots'), 1);
	assert.equal(await count('tel_purchases'), 1);
	assert.equal(await count('tel_deaths'), 1);
	assert.equal(await count('tel_vehicles_owned'), 1);
	assert.equal(await count('tel_admin_actions'), 1);
	assert.equal(await count('tel_server_logs'), 3);
	assert.equal(await count('tel_perf_windows'), 1);
	assert.equal(await count('tel_perf_buckets'), 3);
	assert.equal(await count('tel_profiler_runs'), 1);
	assert.equal(await count('tel_db_snapshots'), 4);
	assert.equal(await count('tel_db_table_stats'), 2);
	// The table sizes are kept once an hour: a second reading right after adds nothing
	await telemetry.ingestBatch({ events: [{ type: 'db_snapshot', data: { name: '_tables', label: 'Tables', kind: 'tables', columns: ['table', 'lignes', 'octets'], rows: [['players', 341, 1048576], ['player_vehicles', 900, 524288]] } }] });
	assert.equal(await count('tel_db_table_stats'), 2);
	// db_snapshot, perf_snapshot and profiler_snapshot are not copied into tel_events
	assert.equal(await count('tel_events'), 14);
	assert.deepEqual(calls.warnings, [], 'no query failed');

	// The session opened at connection is now the character's; the license stays in tel_sessions only
	const session = (await db.raw('SELECT * FROM tel_sessions')).rows[0];
	assert.equal(session.citizenid, CID);
	assert.equal(session.player_name, 'Jean Dupont');
	assert.equal(session.license, LICENSE);
	const stored = (await db.raw('SELECT data::text AS d FROM tel_events')).rows.map(r => r.d).join('\n');
	assert.ok(!stored.includes(LICENSE) && !stored.includes(IP), 'event data stored without license nor IP');

	await telemetry.ingestBatch({ events: [{ type: 'session_end', src: 5, citizenid: CID, ts: ago(1), data: { reason: 'Exiting', license: LICENSE } }] });
	const ended = (await db.raw('SELECT * FROM tel_sessions')).rows[0];
	assert.equal(ended.drop_reason, 'Exiting');
	assert.ok(ended.end_ts instanceof Date);
	assert.ok(Math.abs(ended.duration_min - 29) < 0.5);

	// Every view: nothing sensitive in what the panel gets
	const results = {
		overview: await telemetry.overview(admin, { hours: 24 }),
		economy: await telemetry.economy(admin, {}),
		players: await telemetry.players(admin, { q: 'jean' }),
		player: await telemetry.player(admin, { cid: CID }),
		logs: await telemetry.logs(admin, {}),
		admin: await telemetry.admin(admin),
		db: await telemetry.db(admin),
		deathmap: await telemetry.deathmap(admin, {}),
		insights: await telemetry.insights(admin, { days: 7 }),
		timeline: await telemetry.timeline(admin, { cid: CID }),
		linked: await telemetry.linked(admin, { cid: CID }),
		search: await telemetry.search(admin, { q: 'Grove' }),
		trace: await telemetry.trace(admin, { cid: CID, ts: new Date(ago(12)).toISOString() }),
		inflation: await telemetry.inflation(admin, {}),
		scripts: await telemetry.scripts(admin),
		staff: await telemetry.staff(admin, {}),
		perf: await telemetry.perf(admin, {}),
		alerts: await telemetry.alerts(admin),
		anomalies: await telemetry.anomalies(admin, {}),
	};
	assert.deepEqual(calls.warnings, [], 'no view query failed');
	const text = JSON.stringify(results);
	assert.ok(!text.includes(LICENSE) && !text.includes('license:'), 'no license returned');
	assert.ok(!text.includes(IP), 'no IP returned');
	assert.ok(!/"license"/.test(text) && !/"ip"/.test(text) && !/"target_ip"/.test(text));

	// A few shapes
	assert.equal(results.economy.latest.total_bank, 42_000_000);
	assert.equal(results.economy.purchases[0].article, 'Eau');
	assert.equal(results.economy.flows[0].amount, 1500);
	assert.equal(results.players.players[0].citizenid, CID);
	assert.deepEqual(results.player.inventory.map(i => i.name), ['water', 'bread']);
	assert.equal(results.player.ident.job, 'police');
	assert.equal(results.player.deaths[0].screenshot_url, 'https://cdn.example.com/shots/0123456789abcdef0123456789abcdef.jpg');
	assert.equal(results.player.sessions.length, 1);
	assert.ok(results.logs.logs.length === 3 && results.logs.chat.length === 2);
	assert.equal(results.admin.actions[0].action, 'kick');
	assert.deepEqual(results.db.tables.map(t => t.name), ['players', 'player_vehicles']);
	assert.deepEqual(results.db.snapshots.map(s => s.name), ['last_bans'], 'hidden, internal and _ snapshots left out');
	assert.deepEqual(results.db.snapshots[0].columns, ['name', 'reason'], 'license column dropped');
	assert.deepEqual(results.db.snapshots[0].rows, [['Marc Martin', 'cheat']]);
	assert.equal(results.deathmap.points.length, 1);
	assert.equal(results.insights.tz, 'Europe/Paris');
	const kinds = results.timeline.items.map(i => i.kind);
	for (const kind of ['session_start', 'session_end', 'death', 'purchase', 'bank_flow', 'chat', 'command', 'explosion', 'character_loaded', 'alert']) assert.ok(kinds.includes(kind), kind);
	assert.ok(!kinds.includes('player_snapshot'));
	assert.deepEqual(results.linked.players.map(p => p.citizenid), ['ALT00001']);
	assert.equal(results.linked.players[0].via, 'même licence');
	assert.equal(results.search.events.length, 0);
	assert.equal(results.search.logs.length, 0);
	assert.equal((await telemetry.search(admin, { q: 'bl_shops' })).logs.length, 1);
	assert.equal((await telemetry.search(admin, { q: 'Bonjour' })).chat.length, 1);
	assert.equal(results.trace.flows.length, 1);
	assert.equal(results.trace.before.cash, 1200);
	assert.equal(results.scripts.resources[0].channel, 'bl_shops');
	assert.equal(results.scripts.hitches.count, 1);
	assert.equal(results.scripts.hitches.worst, 312);
	assert.ok(results.staff.items.some(i => i.source === 'txAdmin' && i.category === 'kick'));
	assert.ok(results.staff.items.some(i => i.source === 'admindash_sanctions' && i.category === 'ban' && i.actor === 'Modo'));
	assert.equal(results.perf.clients.fps, 58.5);
	assert.equal(results.perf.profiler.resources[0].name, 'qbx_core');
	assert.equal(results.perf.installed.total, 2);
	assert.ok(results.perf.recommendations.some(r => r.title.includes('qbx_core')));
	assert.ok(results.perf.recommendations.some(r => r.title.includes('Intérieur')));
	assert.equal(results.alerts.alerts[0].kind, 'anticheat');
	assert.equal(results.alerts.config.moneyJump, 1_000_000);
});

test('search: parts on their own, quotes, looped invoices left out, same answers with the indexes', async () => {
	const { db, telemetry, calls } = await setup();
	await telemetry.ingestBatch(realisticBatch());
	const add = (subtype, data, ts) => db.raw('INSERT INTO tel_events (ts, type, subtype, data) VALUES ($1, \'game_log\', $2, $3)', [ts, subtype, JSON.stringify(data)]);
	const recent = new Date(ago(60 * 24 * 3));
	await add('job_safe_log', { item: 'Le "gros" coffre' }, recent);
	await add('sky_phone_billing_invoices', { title: 'Réparation' }, '2026-12-01T10:00:00Z');
	const check = async () => {
		const players = await telemetry.search(admin, { q: 'Jean', part: 'players' });
		assert.deepEqual([players.players.length, players.events.length, players.logs.length], [1, 0, 0]);
		assert.equal((await telemetry.search(admin, { q: '"gros"', part: 'events' })).events.length, 1);
		assert.equal((await telemetry.search(admin, { q: '"gros"', part: 'events', days: 1 })).events.length, 0);
		assert.equal((await telemetry.search(admin, { q: 'Réparation', days: 90 })).events.length, 0);
		const console_ = await telemetry.search(admin, { q: 'bl_shops', part: 'console' });
		assert.deepEqual([console_.logs.length, console_.players.length, console_.covered], [1, 0, { logs: null, chat: null, events: null }]);
		assert.equal((await telemetry.logs(admin, { q: 'hitch', level: 'warn' })).logs.length, 1);
		assert.equal((await telemetry.logs(admin, { q: 'hitch', level: 'error' })).logs.length, 0);
	};
	await check();
	const built = await telemetry.searchIndexTick();
	assert.equal(built.length, 5, calls.warnings.join('\n'));
	assert.deepEqual(await telemetry.searchIndexTick(), [], 'built once');
	await check();
	// The planner may use them: the conditions of the queries are the ones of the indexes
	const plan = await db.transaction(async () => {
		await db.raw('SET LOCAL enable_seqscan = off');
		await db.raw('SET LOCAL enable_indexscan = off');
		// Smaller, so preferred on a table of a few rows
		await db.raw('DROP INDEX idx_tel_events_journal');
		return (await db.raw(`EXPLAIN SELECT 1 FROM tel_events WHERE ${JOURNAL} AND (data::text ILIKE '%coffre%' OR player_name ILIKE '%coffre%' OR citizenid ILIKE '%coffre%')`)).rows.map(r => r['QUERY PLAN']).join('\n');
	})();
	assert.match(plan, /idx_tel_events_text/);
	assert.deepEqual(calls.warnings, []);
});

test('permissions: each view checks its permission; search hides console and chat without telemetry.logs', async () => {
	const { telemetry } = await setup();
	await telemetry.ingestBatch(realisticBatch());
	await assert.rejects(telemetry.overview(null), ForbiddenError);
	await assert.rejects(telemetry.overview({ id: '1', can: () => false }), ForbiddenError);
	for (const method of ['economy', 'anomalies', 'inflation']) await assert.rejects(telemetry[method](viewer, {}), ForbiddenError, method);
	await assert.rejects(telemetry.trace(viewer, { cid: CID }), ForbiddenError);
	await assert.rejects(telemetry.logs(viewer, {}), ForbiddenError);
	await assert.rejects(telemetry.createCommand(viewer, { message: 'x' }), ForbiddenError);
	await assert.rejects(telemetry.setConfig(viewer, {}), ForbiddenError);
	assert.throws(() => telemetry.subscribe(null, () => undefined), ForbiddenError);
	const found = await telemetry.search(viewer, { q: 'Jean' });
	assert.ok(found.players.length === 1);
	assert.deepEqual(found.logs, []);
	assert.deepEqual(found.chat, []);
	await assert.rejects(telemetry.search(viewer, { q: 'J' }), ValidationError);
	await assert.rejects(telemetry.player(viewer, {}), ValidationError);
	await assert.rejects(telemetry.timeline(viewer, { cid: CID, before: 'pas une date' }), ValidationError);
});

test('anticheat event: alert stored, sent as a telemetry log and a panel notification, repeats counted on it', async () => {
	const { db, telemetry, calls } = await setup();
	const event = { type: 'anticheat', src: 7, citizenid: CID, player_name: 'Jean Dupont', data: { reason: 'noclip', details: { vitesse: 42, ip: IP } } };
	await telemetry.ingestBatch({ events: [{ ...event, ts: ago(3) }] });
	await telemetry.ingestBatch({ events: [{ ...event, ts: ago(2) }, { ...event, ts: ago(1) }] });
	const alerts = (await db.raw('SELECT * FROM tel_alerts')).rows;
	assert.equal(alerts.length, 1);
	// One row: first time, last time, how many, the time of each
	assert.equal(alerts[0].count, 3);
	assert.equal(alerts[0].data.times.length, 3);
	assert.ok(new Date(alerts[0].last_ts) > new Date(alerts[0].ts));
	const events = (await db.raw('SELECT data FROM tel_events WHERE type = \'anticheat\'')).rows;
	assert.equal(events.length, 1);
	assert.equal(events[0].data.count, 3);
	assert.equal(alerts[0].kind, 'anticheat');
	assert.equal(alerts[0].severity, 'critical');
	assert.equal(alerts[0].notified, true);
	assert.equal(alerts[0].title, 'Anticheat : Jean Dupont — noclip');
	assert.ok(alerts[0].detail.includes('vitesse : 42'));
	assert.ok(!JSON.stringify(alerts[0]).includes(IP));
	assert.equal(calls.logs.length, 1);
	assert.equal(calls.logs[0].guildId, null);
	assert.equal(calls.logs[0].category, 'telemetry');
	assert.equal(calls.logs[0].type, 'anticheat');
	assert.equal(calls.logs[0].message.color, 'danger');
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(calls.notifications.length, 1);
	assert.deepEqual({ ...calls.notifications[0], body: undefined }, { type: 'telemetry_alert', permission: 'telemetry.view', title: alerts[0].title, body: undefined, url: '/telemetry/alerts' });
});

test('alert engine: anticheat console lines, error burst, money jump, server down and back', async () => {
	let serverUp = true;
	const fetchImpl = async (url) => {
		if (!serverUp) throw new Error('ECONNREFUSED');
		if (url.endsWith('/perf/')) return new Response('tickTime_count{name="svMain"} 100\ntickTime_sum{name="svMain"} 1.5\ntickTime_bucket{name="svMain",le="0.005"} 80\ntickTime_bucket{name="svMain",le="+Inf"} 100\n');
		return Response.json({ clients: 12, sv_maxclients: 64 });
	};
	const { db, telemetry, calls } = await setup({ fetchImpl });
	await telemetry.setConfig(admin, { fivemBase: 'http://127.0.0.1:30120', alerts: { errors5min: 3, moneyJump: 1_000_000 } });

	// The scraper reads /perf/ and /dynamic.json
	assert.equal(await telemetry.scrapeTick(), true);
	await telemetry.scrapeTick();
	const metrics = (await db.raw('SELECT metric, thread, le, value FROM tel_perf_metrics ORDER BY metric, le')).rows;
	assert.ok(metrics.some(m => m.metric === 'players_online' && m.value === 12));
	assert.ok(metrics.some(m => m.metric === 'tick_count' && m.thread === 'svMain' && m.value === 100));
	assert.ok(!metrics.some(m => m.metric === 'tick_bucket'), 'histogram buckets are not stored');
	assert.ok(metrics.some(m => m.metric === 'server_up' && m.value === 1));
	assert.ok(telemetry.health().lastScrapeOk);

	// First pass: sets the cursors, nothing raised
	await telemetry.alertsTick();
	assert.equal(calls.logs.length, 0);

	// Two anticheat lines, a burst of errors, a money jump of 2 M
	await telemetry.ingestBatch({
		logs: [
			{ line: '^1[anticheat] Jean detected: godmode', labels: { channel: 'bl_anticheat', level: 'warn' } },
			{ line: '[anticheat] Marc flagged: speedhack', labels: { channel: 'bl_anticheat', level: 'error' } },
			{ line: 'ok', labels: { channel: 'bl_anticheat', level: 'info' } },
			...[1, 2, 3].map(i => ({ line: `SCRIPT ERROR ${i}`, labels: { channel: 'bl_shops', level: 'error' } })),
		],
		events: [
			{ type: 'player_snapshot', citizenid: CID, player_name: 'Jean Dupont', ts: ago(10), data: { cash: 1000, bank: 10000, online: true } },
			{ type: 'player_snapshot', citizenid: CID, player_name: 'Jean Dupont', ts: Date.now() - 1000, data: { cash: 1000, bank: 2_010_000, online: true } },
		],
	});
	await telemetry.alertsTick();
	const kinds = (await db.raw('SELECT kind, title FROM tel_alerts ORDER BY id')).rows;
	assert.deepEqual(kinds.map(k => k.kind).sort(), ['anticheat', 'error_burst', 'money_jump']);
	assert.equal(kinds.find(k => k.kind === 'anticheat').title, 'Anticheat (console)');
	assert.equal((await db.raw('SELECT count FROM tel_alerts WHERE kind = \'anticheat\'')).rows[0].count, 2);
	assert.equal(kinds.find(k => k.kind === 'error_burst').title, '4 erreurs console en 5 minutes');
	assert.ok(kinds.find(k => k.kind === 'money_jump').title.startsWith('Saut d’argent : Jean Dupont +2'));
	assert.deepEqual(calls.logs.map(l => l.type).sort(), ['anticheat', 'error_burst', 'money_jump']);

	// The anomalies view finds the same jump
	const anomalies = await telemetry.anomalies(admin, { hours: 1 });
	assert.equal(anomalies.players[0].citizenid, CID);
	assert.equal(anomalies.players[0].jump, 2_000_000);

	// Nothing new: nothing raised (cooldowns, cursors)
	await telemetry.alertsTick();
	assert.equal(calls.logs.length, 3);

	// Server down (two failed readings), then back
	serverUp = false;
	await telemetry.scrapeTick();
	await telemetry.scrapeTick();
	await telemetry.alertsTick();
	serverUp = true;
	await telemetry.scrapeTick();
	await telemetry.alertsTick();
	assert.deepEqual(calls.logs.slice(3).map(l => [l.type, l.message.color]), [['server_down', 'danger'], ['server_up', 'success']]);
	assert.deepEqual(calls.warnings, []);
});

test('announcements: created from the panel, picked up by FiveM, acknowledged', async () => {
	const { telemetry, calls } = await setup();
	await assert.rejects(telemetry.createCommand(admin, { payload: { message: '   ' } }), ValidationError);
	await assert.rejects(telemetry.createCommand(admin, { type: 'kick', payload: { message: 'x' } }), ValidationError);
	const { ok, id } = await telemetry.createCommand(admin, { type: 'announce', payload: { message: 'Redémarrage dans 10 min', title: 'Info', mode: 'weird', duration: 999999 } }, { authorName: 'Pedro' });
	assert.equal(ok, true);
	assert.ok(calls.audit.some(a => a.action === 'telemetry.announce' && a.details.message === 'Redémarrage dans 10 min'));

	const pulled = await telemetry.ingestBatch({ events: [], logs: [] }, { withCommands: true });
	assert.equal(pulled.commands.length, 1);
	assert.equal(pulled.commands[0].id, id);
	assert.deepEqual(pulled.commands[0].payload, { message: 'Redémarrage dans 10 min', title: 'Info', mode: 'both', type: 'inform', duration: 60000 });
	assert.deepEqual(await telemetry.pullCommands(), [], 'sent once');

	await telemetry.ingestBatch({ acks: [{ id, ok: true, result: 'envoyee a 12 joueur(s)' }] });
	const { commands } = await telemetry.listCommands(viewer);
	assert.equal(commands[0].status, 'done');
	assert.equal(commands[0].result, 'envoyee a 12 joueur(s)');
	assert.equal(commands[0].author, 'Pedro');

	// The older way: GET /v1/commands then POST /v1/commands/:id/ack
	const second = await telemetry.createCommand(admin, { message: 'Second' });
	const [cmd] = await telemetry.pullCommands();
	assert.equal(cmd.id, second.id);
	await telemetry.ackCommand(String(second.id), false, 'ordre inconnu');
	await telemetry.ackCommand('abc', true, 'ignored');
	assert.equal((await telemetry.listCommands(viewer)).commands[0].status, 'failed');
	const staff = await telemetry.staff(viewer, {});
	assert.ok(staff.items.some(i => i.source === 'panel' && i.actor === 'Pedro'));
});

test('purge: logs older than their retention move to compressed archives, other tables are purged', async () => {
	const { db, telemetry } = await setup();
	await telemetry.setConfig(admin, { retention: { server_logs: 7 } });
	await telemetry.ingestBatch({
		logs: [{ ts: ago(8 * 24 * 60), line: 'old' }, { ts: ago(6 * 24 * 60), line: 'recent' }],
		events: [
			{ type: 'event', subtype: 'chat', citizenid: CID, ts: ago(200 * 24 * 60), data: { message: 'very old', license: LICENSE } },
			{ type: 'event', subtype: 'chat', ts: ago(200 * 24 * 60 - 1), data: { message: 'very old too' } },
			{ type: 'event', subtype: 'chat', data: { message: 'new' } },
		],
	});
	await db.raw('INSERT INTO tel_player_snapshots (ts, citizenid, cash) VALUES (now() - interval \'100 days\', $1, 1)', [CID]);
	const removed = await telemetry.purgeTick();
	assert.deepEqual(removed.archived, { events: 2, server_logs: 1 });
	assert.equal(removed.player_snapshots, 1);
	assert.deepEqual((await db.raw('SELECT line FROM tel_server_logs')).rows.map(r => r.line), ['recent']);
	assert.deepEqual((await db.raw('SELECT data->>\'message\' AS m FROM tel_events')).rows.map(r => r.m), ['new']);

	// Still readable from the panel: months, rows (filtered), the month as a file
	const list = await telemetry.archiveList(admin);
	assert.equal(list.totals.rows, 3);
	const month = list.months.find(m => m.source === 'events');
	assert.equal(month.rows, 2);
	assert.equal(month.kinds['event:chat'], 2);
	assert.ok(month.bytes > 0 && month.rawBytes > 0);
	const found = await telemetry.archiveSearch(admin, { source: 'events', month: month.month, q: 'too' });
	assert.deepEqual(found.items.map(r => r.data.message), ['very old too']);
	assert.equal(found.next, null);
	const all = await telemetry.archiveSearch(admin, { source: 'events', month: month.month });
	assert.equal(all.items[0].citizenid, CID);
	assert.ok(!JSON.stringify(all).includes(LICENSE));
	let text = '';
	for await (const chunk of await telemetry.archiveDownload(admin, { source: 'events', month: month.month })) text += chunk;
	assert.equal(text.trim().split('\n').length, 2);
	await assert.rejects(telemetry.archiveList(viewer), ForbiddenError);
	await assert.rejects(telemetry.archiveSearch(admin, { source: 'nope', month: month.month }), ValidationError);

	// Nothing more to move: a second pass archives nothing
	assert.deepEqual((await telemetry.purgeTick()).archived, { events: 0, server_logs: 0 });
});

test('archives: a month bigger than a part is cut in parts, a search goes on with its cursor', async () => {
	const { db, telemetry } = await setup();
	// The 10th of a month two years ago: the 450 rows stay in one month
	const day = new Date();
	day.setUTCFullYear(day.getUTCFullYear() - 2, day.getUTCMonth(), 10);
	const old = day.getTime();
	await db.raw(`INSERT INTO tel_events (ts, type, subtype, data) SELECT to_timestamp($1 / 1000.0) + make_interval(secs => i), 'game_log', 'x', jsonb_build_object('n', i)
		FROM generate_series(1, 450) AS i`, [old]);
	const moved = await telemetry.archives.archiveOld('events', 180, { partRows: 200 });
	assert.deepEqual(moved, { parts: 3, rows: 450 });
	const [month] = (await telemetry.archiveList(admin)).months;
	assert.deepEqual(month.parts.map(p => p.rows), [200, 200, 50]);
	const first = await telemetry.archiveSearch(admin, { source: 'events', month: month.month });
	assert.equal(first.items.length, 200);
	assert.deepEqual(first.next, { part: 2, offset: 0 });
	const second = await telemetry.archiveSearch(admin, { source: 'events', month: month.month, cursor: first.next });
	assert.equal(second.items[0].data.n, 201);
	const filtered = await telemetry.archiveSearch(admin, { source: 'events', month: month.month, q: '"n":449' });
	assert.deepEqual(filtered.items.map(r => r.data.n), [449]);
});

test('alerts: the same alert repeated is one row, said again on Discord at 10 repeats only', async () => {
	const { db, telemetry, calls } = await setup();
	const event = { type: 'anticheat', src: 9, citizenid: OTHER_CID, player_name: 'Marc', data: { reason: 'speedhack' } };
	await telemetry.ingestBatch({ events: Array.from({ length: 12 }, (_, i) => ({ ...event, ts: ago(30 - i) })) });
	const rows = (await db.raw('SELECT count, title FROM tel_alerts')).rows;
	assert.deepEqual(rows.map(r => r.count), [12]);
	assert.deepEqual(calls.logs.map(l => l.message.title), ['Anticheat : Marc — speedhack', 'Anticheat : Marc — speedhack (×10)']);
	// Another reason, or the same one after the window: a new alert
	await telemetry.ingestBatch({ events: [{ ...event, data: { reason: 'godmode' }, ts: ago(5) }] });
	await telemetry.ingestBatch({ events: [{ ...event, ts: Date.now() + 20 * 60_000 }] });
	assert.equal((await db.raw('SELECT COUNT(*)::int AS n FROM tel_alerts')).rows[0].n, 3);
	const view = await telemetry.alerts(admin);
	assert.equal(view.byKind[0].n, 14);
	assert.ok(view.alerts.some(a => a.count === 12 && a.times.length === 12));
});

test('rollup: readings older than a week keep one per series and per hour (perf) or day (table sizes)', async () => {
	const { db, telemetry } = await setup();
	// 1 a.m. (UTC) ten days ago: the readings stay in one day
	const base = Math.floor((Date.now() - 10 * 86_400_000) / 86_400_000) * 86_400_000 + 3600_000;
	// 4 readings an hour for 2 hours, for two threads; and recent readings left alone
	for (const thread of ['svMain', 'svNetwork']) {
		for (let i = 0; i < 8; i++) await db.raw('INSERT INTO tel_perf_metrics (ts, metric, thread, value) VALUES (to_timestamp($1 / 1000.0), \'tick_count\', $2, $3)', [base + i * 15 * 60_000, thread, i]);
	}
	for (let i = 0; i < 4; i++) await db.raw('INSERT INTO tel_perf_metrics (ts, metric, thread, value) VALUES (now() - make_interval(mins => $1), \'tick_count\', \'svMain\', 0)', [i]);
	for (let i = 0; i < 3; i++) await db.raw('INSERT INTO tel_db_table_stats (ts, table_name, rows) VALUES (to_timestamp($1 / 1000.0), \'players\', $2)', [base + i * 3600_000, i]);
	const removed = await telemetry.purgeTick();
	assert.deepEqual(removed.rolled_up, { perf_metrics: 12, db_table_stats: 2 });
	const kept = (await db.raw('SELECT thread, value FROM tel_perf_metrics WHERE ts < now() - interval \'7 days\' ORDER BY thread, ts')).rows;
	// The last of each hour: counters still give their increase
	assert.deepEqual(kept.map(r => `${r.thread}:${r.value}`), ['svMain:3', 'svMain:7', 'svNetwork:3', 'svNetwork:7']);
	assert.equal((await db.raw('SELECT COUNT(*)::int AS n FROM tel_perf_metrics WHERE ts > now() - interval \'1 day\'')).rows[0].n, 4);
	assert.deepEqual((await db.raw('SELECT rows FROM tel_db_table_stats')).rows.map(r => r.rows), [2]);
	// Done up to a week ago: nothing more to do
	assert.deepEqual((await telemetry.purgeTick()).rolled_up, { perf_metrics: 0, db_table_stats: 0 });
});

test('live feed: new lines reach the subscribers, console and chat only with telemetry.logs', async () => {
	const { telemetry } = await setup();
	const full = [];
	const limited = [];
	const stopFull = telemetry.subscribe(admin, p => full.push(p));
	const stopLimited = telemetry.subscribe(viewer, p => limited.push(p));
	// The first tick only sets the cursors
	for (let i = 0; i < 50 && !full.length; i++) await new Promise(resolve => setTimeout(resolve, 20));
	full.length = 0;
	limited.length = 0;
	await telemetry.ingestBatch(realisticBatch());
	full.length = 0;
	limited.length = 0;
	await telemetry.streamTick();
	assert.equal(full.length, 1);
	assert.equal(full[0].logs.length, 3);
	assert.equal(full[0].chat.length, 2);
	assert.equal(full[0].sessions.length, 1);
	assert.equal(full[0].deaths.length, 1);
	assert.equal(full[0].alerts.length, 1);
	assert.ok(!JSON.stringify(full[0]).includes(IP) && !JSON.stringify(full[0]).includes(LICENSE));
	assert.deepEqual(limited[0].logs, []);
	assert.deepEqual(limited[0].chat, []);
	assert.equal(limited[0].sessions.length, 1);
	// Nothing new: empty lists
	await telemetry.streamTick();
	assert.equal(full[1].logs.length, 0);
	stopFull();
	stopLimited();
});

test('live updates: successful ingestion immediately notifies subscribers of affected views', async () => {
	const { telemetry } = await setup();
	const updates = [];
	const stop = telemetry.subscribe(viewer, payload => updates.push(payload));
	try {
		for (let i = 0; i < 50 && !updates.length; i++) await new Promise(resolve => setTimeout(resolve, 20));
		updates.length = 0;

		await telemetry.ingestBatch({ events: [{ type: 'death', citizenid: CID, data: { cause: 'accident' } }] });
		assert.equal(updates.length, 1);
		assert.deepEqual(updates[0].deaths, []);
		assert.ok(updates[0].updates.includes('deathmap'));
		assert.ok(updates[0].updates.includes('timeline'));
		assert.ok(updates[0].updates.includes('ingest'));

		await telemetry.ingestBatch({ events: [], logs: [] });
		assert.equal(updates.length, 1, 'empty batches do not trigger view refreshes');
	}
	finally {
		stop();
	}
});

test('ingest routes answer as bl-panel-api: 401, batch with commands, acks', async () => {
	const { telemetry } = await setup();
	await telemetry.setConfig(admin, { ingestToken: 'route-token-0123456789' });
	const app = Fastify();
	registerTelemetryIngestRoutes(app, { core: { telemetry }, logger: { error: () => undefined } });
	await app.ready();
	try {
		const auth = { authorization: 'Bearer route-token-0123456789', 'content-type': 'application/json' };
		let res = await app.inject({ method: 'POST', url: '/v1/batch', headers: { authorization: 'Bearer nope', 'content-type': 'application/json' }, payload: '{}' });
		assert.equal(res.statusCode, 401);
		assert.deepEqual(res.json(), { error: 'unauthorized' });

		const { id } = await telemetry.createCommand(admin, { message: 'Salut' });
		res = await app.inject({ method: 'POST', url: '/v1/batch?commands=1', headers: auth, payload: JSON.stringify({ events: [{ type: 'event', subtype: 'chat', data: { message: 'yo' } }], logs: [] }) });
		assert.equal(res.statusCode, 200);
		const body = res.json();
		assert.equal(body.ok, true);
		assert.equal(body.events, 1);
		assert.equal(body.commands[0].id, id);

		res = await app.inject({ method: 'POST', url: '/v1/batch', headers: auth, payload: JSON.stringify({ events: [] }) });
		assert.deepEqual(res.json(), { ok: true, events: 0, logs: 0 });
		res = await app.inject({ method: 'POST', url: '/v1/batch', headers: auth, payload: '{broken' });
		assert.equal(res.statusCode, 400);

		const basic = `Basic ${Buffer.from('x:route-token-0123456789').toString('base64')}`;
		res = await app.inject({ method: 'GET', url: '/v1/commands', headers: { authorization: basic } });
		assert.deepEqual(res.json(), { commands: [] });
		res = await app.inject({ method: 'POST', url: `/v1/commands/${id}/ack`, headers: auth, payload: JSON.stringify({ ok: true, result: 'fait' }) });
		assert.deepEqual(res.json(), { ok: true });
		res = await app.inject({ method: 'POST', url: `/v1/commands/${id}/ack`, headers: { authorization: 'Bearer route-token-0123456789' } });
		assert.deepEqual(res.json(), { ok: true }, 'an ack without body is accepted');
		res = await app.inject({ method: 'GET', url: '/v1/commands', headers: { authorization: 'Bearer nope' } });
		assert.equal(res.statusCode, 401);
		assert.equal((await telemetry.listCommands(viewer)).commands[0].status, 'done');
	}
	finally {
		await app.close();
	}
});

test('reception report: what arrived, what bl_telemetry 1.6 documents and never arrived, what could not be stored', async () => {
	const { db, telemetry } = await setup();
	await telemetry.ingestBatch({ events: [
		{ type: 'event', subtype: 'duty', ts: Date.now(), citizenid: 'AAA', data: { job: 'police', on: true } },
		{ type: 'event', subtype: 'made_up', ts: Date.now(), data: {} },
		{ type: 'game_log', subtype: 'store_sales', ts: Date.now(), data: { total: 5 } },
		{ type: 'brand_new_type', ts: Date.now(), data: {} },
		{ type: 'health_snapshot', ts: Date.now(), data: { players: 3 } },
		{ type: 'db_snapshot', data: { name: 'wealth_top', label: 'Fortunes', kind: 'table', columns: ['nom', 'total'], rows: [['A', 1], ['B', 2]] } },
		// The end of a session keeps its family; a purchase keeps where it comes from
		{ type: 'session_start', ts: Date.now() - 60_000, citizenid: 'AAA', data: {} },
		{ type: 'session_end', ts: Date.now(), citizenid: 'AAA', data: { reason: 'Game crashed: GTA5.exe', reason_kind: 'crash' } },
		{ type: 'purchase', ts: Date.now(), citizenid: 'AAA', data: { shop: '24/7', item: 'water', qty: 1, total: 5, source: 'ox_inventory' } },
	] });
	assert.equal((await db.raw('SELECT drop_kind FROM tel_sessions')).rows[0].drop_kind, 'crash');
	assert.equal((await db.raw('SELECT data FROM tel_purchases')).rows[0].data.source, 'ox_inventory');
	await db.raw('INSERT INTO ingest_problems (source, name, error) VALUES (\'mirror\', \'store_orders\', \'clé primaire inconnue\'), (\'batch\', \'INSERT INTO tel_x\', \'boom\')');

	const report = await telemetry.ingestReport(admin);
	const find = (list, key) => list.find(l => l.key === key);
	assert.deepEqual([find(report.subtypes, 'duty').n, find(report.subtypes, 'duty').expected], [1, true]);
	assert.deepEqual([find(report.subtypes, 'money_move').n, find(report.subtypes, 'money_move').last], [0, null], 'documented, never received');
	assert.deepEqual([find(report.subtypes, 'made_up').n, find(report.subtypes, 'made_up').expected], [1, false], 'received though undocumented: kept and shown');
	assert.equal(find(report.gameLogs, 'store_sales').n, 1);
	assert.deepEqual([find(report.types, 'brand_new_type').n, find(report.types, 'event').n, find(report.types, 'game_log').n], [1, 2, 1]);
	assert.equal(find(report.readings, 'health_snapshot').n, 1);
	assert.equal(find(report.readings, 'money_flow').last, null);
	assert.deepEqual([find(report.cards, 'wealth_top').n, find(report.cards, 'biz_levels').last], [2, null]);
	assert.deepEqual([find(report.mirror, 'store_sales').mode, find(report.mirror, 'store_sales').last], [null, null]);
	assert.deepEqual(report.problems.map(p => [p.source, p.name, p.error]).sort(), [['batch', 'INSERT INTO tel_x', 'boom'], ['mirror', 'store_orders', 'clé primaire inconnue']]);
	await assert.rejects(telemetry.ingestReport({ id: '2', can: () => false }), ForbiddenError);
});

test('perf text of FiveM is parsed into tick metrics', () => {
	const metrics = parsePerf('tickTime_count{name="svNetwork"} 50\ntickTime_sum{name="svNetwork"} 0.2\ntickTime_bucket{name="svNetwork",le="0.01"} 45\ntickTime_bucket{name="svNetwork",le="+Inf"} 50\n# comment\n');
	assert.deepEqual(metrics, [
		{ metric: 'tick_count', thread: 'svNetwork', value: 50 },
		{ metric: 'tick_sum_sec', thread: 'svNetwork', value: 0.2 },
	], 'histogram buckets are not kept (never read)');
});

test('last reading per character kept apart; online, peak, heat map and uptime come from the game health readings', async () => {
	const { db, telemetry } = await setup();
	const snapshot = (minutes, bank, job) => ({ type: 'player_snapshot', citizenid: CID, player_name: 'Jean Dupont', src: 5, ts: ago(minutes), data: { job, job_grade: 0, gang: 'none', cash: 0, bank, crypto: 0, online: true } });
	await telemetry.ingestBatch({ events: [snapshot(10, 1000, 'police')] });
	// An older reading arriving late changes nothing
	await telemetry.ingestBatch({ events: [snapshot(30, 9_999_999, 'ambulance')] });
	await telemetry.ingestBatch({ events: [snapshot(5, 2000, 'police')] });
	const latest = (await db.raw('SELECT citizenid, bank, job FROM tel_player_latest')).rows;
	assert.deepEqual(latest.map(r => [r.citizenid, Number(r.bank), r.job]), [[CID, 2000, 'police']]);
	assert.deepEqual((await telemetry.players(admin, {})).players.map(p => [p.citizenid, Number(p.bank)]), [[CID, 2000]]);
	assert.deepEqual((await telemetry.economy(admin, {})).top.map(p => Number(p.total)), [2000]);

	// The panel cannot reach the server's HTTP port (only "down" scrapes), the game sends its readings every minute
	await db.raw('INSERT INTO tel_perf_metrics (ts, metric, value) SELECT now() - make_interval(mins => g), \'server_up\', 0 FROM generate_series(0, 59) g');
	await db.raw('INSERT INTO tel_health (ts, window_s, players, max_players) SELECT now() - make_interval(mins => g), 60, CASE WHEN g = 20 THEN 9 ELSE 3 END, 64 FROM generate_series(0, 59) g');
	const overview = await telemetry.overview(admin, { hours: 24 });
	assert.deepEqual([Number(overview.counts.online), Number(overview.counts.max), Number(overview.counts.up)], [3, 64, 1]);
	assert.ok(overview.online.length > 0, 'players curve from the health readings');
	const insights = await telemetry.insights(admin, { days: 7 });
	assert.equal(Number(insights.peak.n), 9);
	assert.ok(insights.heat.length > 0);
	assert.ok(Number(insights.uptime.day) > 95, JSON.stringify(insights.uptime));
});

test('characters deleted in the game leave the lists and the statistics, their history stays', async () => {
	const { db, telemetry } = await setup();
	const snapshot = (citizenid, name, bank, extra = {}) => ({ type: 'player_snapshot', citizenid, player_name: name, src: 1, ts: ago(5), data: { job: 'police', job_grade: 1, gang: 'ballas', cash: 0, bank, crypto: 0, online: false, ...extra } });
	await telemetry.ingestBatch({ events: [snapshot('AAA11111', 'Alice Vivante', 5000), snapshot('BBB22222', 'Bob Efface', 900_000, { online: true }), snapshot('CCC33333', 'Carl Aterre', 100)] });
	const ids = list => list.players.map(p => p.citizenid);

	// Without the copy of the game's characters nobody can be told deleted: everybody is listed, and it is said
	await db.raw('DROP TABLE IF EXISTS fivem.players');
	const unchecked = await telemetry.players(admin, {});
	assert.equal(unchecked.checked, false);
	assert.deepEqual(ids(unchecked), ['BBB22222', 'AAA11111', 'CCC33333'], 'the richest first');
	assert.equal(unchecked.players[0].deleted, null);

	// An empty copy (first sync not finished) deletes nobody either
	await db.raw('CREATE TABLE fivem.players (citizenid TEXT PRIMARY KEY, metadata TEXT)');
	try {
		assert.equal((await telemetry.players(admin, {})).checked, false);
		// The answer about the copy is remembered for a minute: a new service reads it again.
		// (Opening the test database again empties it, the copy of the game included: the table is put back.)
		const fresh = (await setup()).telemetry;
		await db.raw('CREATE TABLE IF NOT EXISTS fivem.players (citizenid TEXT PRIMARY KEY, metadata TEXT)');
		await db.raw('DELETE FROM fivem.players');
		await db.raw('INSERT INTO fivem.players (citizenid, metadata) VALUES ($1, $2), ($3, $4)', ['AAA11111', '{"isdead":false}', 'CCC33333', '{"isdead":true}']);
		await fresh.ingestBatch({ events: [snapshot('AAA11111', 'Alice Vivante', 5000), snapshot('BBB22222', 'Bob Efface', 900_000, { online: true }), snapshot('CCC33333', 'Carl Aterre', 100)] });

		const active = await fresh.players(admin, {});
		assert.equal(active.checked, true);
		assert.deepEqual(ids(active), ['AAA11111', 'CCC33333'], 'the deleted character is hidden by default');
		assert.deepEqual(active.counts, { total: 3, active: 2, deleted: 1 });
		assert.deepEqual(active.players.map(p => [p.deleted, p.dead]), [[false, false], [false, true]]);

		const deleted = await fresh.players(admin, { state: 'deleted' });
		assert.deepEqual(ids(deleted), ['BBB22222']);
		assert.deepEqual([deleted.players[0].deleted, deleted.players[0].online], [true, false], 'a deleted character is never online');
		assert.deepEqual(ids(await fresh.players(admin, { state: 'all' })), ['BBB22222', 'AAA11111', 'CCC33333']);
		assert.deepEqual(ids(await fresh.players(admin, { state: 'all', q: 'bob' })), ['BBB22222']);

		// Its file still opens, and says so; the fortunes and the jobs no longer count it
		const file = await fresh.player(admin, { cid: 'BBB22222' });
		assert.deepEqual([file.ident.deleted, file.ident.online], [true, false]);
		assert.equal((await fresh.player(admin, { cid: 'CCC33333' })).ident.dead, true);
		assert.deepEqual((await fresh.economy(admin, {})).top.map(p => p.citizenid), ['AAA11111', 'CCC33333']);
		assert.deepEqual((await fresh.insights(admin, { days: 7 })).jobs.map(j => [j.name, j.n]), [['police', 2]]);
	}
	finally {
		await db.raw('DROP TABLE IF EXISTS fivem.players');
	}
});

test('a game log row sent again and again is stored once', async () => {
	const { db, telemetry } = await setup();
	const invoice = { type: 'game_log', subtype: 'sky_phone_billing_invoices', ts: ago(30), data: { id: 'a1b2-uuid', amount: 500 } };
	await telemetry.ingestBatch({ events: [invoice, invoice] });
	await telemetry.ingestBatch({ events: [{ ...invoice, ts: ago(10) }] });
	await telemetry.ingestBatch({ events: [invoice, { ...invoice, data: { id: 'c3d4-uuid', amount: 500 } }] });
	const rows = (await db.raw('SELECT data->>\'id\' AS id FROM tel_events WHERE subtype = \'sky_phone_billing_invoices\' ORDER BY id')).rows;
	assert.deepEqual(rows.map(r => r.id), ['a1b2-uuid', 'c3d4-uuid']);
});

test('the copies of a game log sent in a loop are removed once, the first kept', async () => {
	const { db, telemetry } = await setup();
	const add = (subtype, data, ts = '2026-12-01T10:00:00Z') => db.raw('INSERT INTO tel_events (ts, type, subtype, data) VALUES ($1, \'game_log\', $2, $3)', [ts, subtype, JSON.stringify(data)]);
	// Each copy came with its own date
	for (let i = 0; i < 4; i++) await add('sky_phone_billing_invoices', { id: 'a1b2-uuid', amount: 500 }, `2026-12-01T1${i}:00:00Z`);
	await add('sky_phone_billing_invoices', { id: 'c3d4-uuid', amount: 80 });
	await add('sky_phone_billing_invoices', { id: 'c3d4-uuid', amount: 80 });
	// Other tables are never touched, even identical rows
	await add('job_safe_log', { id: 7 });
	await add('job_safe_log', { id: 7 });
	const first = Number((await db.raw('SELECT MIN(id) AS id FROM tel_events')).rows[0].id);

	assert.equal(await telemetry.dedupeLoopedLogs(), 4);
	const left = (await db.raw('SELECT id, subtype, data->>\'id\' AS ref FROM tel_events ORDER BY id')).rows;
	assert.deepEqual(left.map(r => [r.subtype, r.ref]), [['sky_phone_billing_invoices', 'a1b2-uuid'], ['sky_phone_billing_invoices', 'c3d4-uuid'], ['job_safe_log', '7'], ['job_safe_log', '7']]);
	assert.equal(Number(left[0].id), first, 'the first copy is the one kept');
	// Done once: later rows are left to the ingestion
	await add('sky_phone_billing_invoices', { id: 'a1b2-uuid', amount: 500 });
	assert.equal(await telemetry.dedupeLoopedLogs(), 0);
});
