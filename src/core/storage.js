import { definePermission } from './permissions.js';
import { ConflictError, ForbiddenError, ValidationError } from './errors.js';

// Watch of the database storage (the disk filled up on 2026-12-16 and the panel went down): size against the
// quota of the host, growth and day it would be full, what takes the room, Redis memory. Alerts the staff
// (panel notification + "system" log) before it is full, and can compact a table to give its free room back.

definePermission('status.manage', { label: 'Régler la surveillance du stockage et compacter la base', category: 'Système' });

export const STORAGE_KEY = 'storage.config';
export const COMPACTION_KEY = 'storage.compaction';
const ALERT_KEY = 'storage.alert';
export const STORAGE_DEFAULTS = { quotaMb: null, warnPct: 80, dangerPct: 90 };
const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;
// Growth measured over this time (hourly samples)
const TREND_MS = 7 * DAY_MS;
// Full in less than this: warned even below the thresholds
const SOON_DAYS = 14;
const KEEP_SAMPLES_DAYS = 400;
// A compaction older than this is considered dead with its process
const COMPACTION_STALE_MS = 3 * HOUR_MS;
const NAME = /^[a-z_][a-z0-9_]{0,62}$/;
// Night compaction (Paris time): tables holding at least this much free room, and this share of their size,
// are compacted by themselves, one a night, each at most once a week
const AUTO_KEY = 'storage.autoCompact';
export const AUTO_COMPACT = { hours: [3, 4, 5], minBytes: 200 * 1048576, share: 0.3, everyMs: 7 * DAY_MS };
const parisHour = at => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', hour: 'numeric', hourCycle: 'h23' }).format(at));

// Bytes per day by least squares over [{ t, bytes }], or null with too few points (6 h at least)
export function growthPerDay(samples) {
	if (samples.length < 2) return null;
	const span = samples.at(-1).t - samples[0].t;
	if (span < 6 * HOUR_MS) return null;
	const n = samples.length;
	const mt = samples.reduce((s, p) => s + p.t, 0) / n;
	const mb = samples.reduce((s, p) => s + p.bytes, 0) / n;
	let num = 0;
	let den = 0;
	for (const p of samples) {
		num += (p.t - mt) * (p.bytes - mb);
		den += (p.t - mt) ** 2;
	}
	return den ? (num / den) * DAY_MS : null;
}

// ok / warn / danger from the share used and the days left
export function storageLevel({ pct, daysLeft }, { warnPct, dangerPct }) {
	if (pct !== null && pct >= dangerPct) return 'danger';
	if ((pct !== null && pct >= warnPct) || (daysLeft !== null && daysLeft < SOON_DAYS)) return 'warn';
	return 'ok';
}

export function createStorage({ db, settings, cache, config = {}, audit, logs, notify = () => null, archives = null, logger = console, now = Date.now, autoCompact = AUTO_COMPACT }) {
	const raw = (text, values) => db.raw(text, values);

	async function getConfig() {
		const stored = await settings.get(STORAGE_KEY, {});
		const envQuota = Number(config.DATABASE_QUOTA_MB) || null;
		return { ...STORAGE_DEFAULTS, quotaMb: envQuota, ...stored };
	}

	async function sample() {
		const last = (await raw('SELECT ts FROM storage_samples ORDER BY ts DESC LIMIT 1')).rows[0]?.ts;
		if (last && now() - new Date(last).getTime() < HOUR_MS - 5 * 60_000) return false;
		await raw('INSERT INTO storage_samples (ts, db_bytes) VALUES (to_timestamp($1 / 1000.0), pg_database_size(current_database())) ON CONFLICT DO NOTHING', [now()]);
		await raw('DELETE FROM storage_samples WHERE ts < now() - make_interval(days => $1)', [KEEP_SAMPLES_DAYS]);
		return true;
	}

	// Tables of the bot (and of the game copy), biggest first, with an estimate of the free room inside them:
	// what is left once the rows (counted by ANALYZE, average width) are taken off. Only a compaction gives it back.
	async function tables(limit = 12) {
		// The widths are read for the biggest tables only (after the LIMIT)
		const { rows } = await raw(`SELECT t.*, (SELECT SUM(s.avg_width) FROM pg_stats s WHERE s.schemaname = t.schema AND s.tablename = t.name) AS width
			FROM (SELECT n.nspname AS schema, c.relname AS name, pg_total_relation_size(c.oid) AS total, pg_relation_size(c.oid) AS heap, GREATEST(c.reltuples, 0) AS rows
				FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
				WHERE c.relkind = 'r' AND n.nspname IN ('public', 'fivem') ORDER BY pg_total_relation_size(c.oid) DESC LIMIT $1) t
			ORDER BY t.total DESC`, [limit]);
		return rows.map((r) => {
			const heap = Number(r.heap);
			const width = r.width === null ? null : Number(r.width);
			// 24 bytes of row header + 4 of line pointer, about 10 % of alignment and page room
			const live = width === null ? null : Number(r.rows) * (width + 28) * 1.1;
			const free = live === null ? null : Math.max(0, Math.round(heap - live));
			// Room taken by a rewrite: the copy of what is still alive, indexes included, and as much of journal (WAL)
			const need = Math.ceil(Number(r.total) * (free === null || !heap ? 1 : 1 - free / heap) * 2);
			return { schema: r.schema, name: r.name, bytes: Number(r.total), rows: Math.round(Number(r.rows)), free, need };
		});
	}

	// Share of the quota holding data: the free room inside the tables is used again before the disk grows
	async function usedPct() {
		const { quotaMb } = await getConfig();
		if (!quotaMb) return null;
		const size = Number((await raw('SELECT pg_database_size(current_database()) AS bytes')).rows[0].bytes);
		const free = (await tables(30)).reduce((sum, t) => sum + (t.free ?? 0), 0);
		return ((size - free) / (quotaMb * 1048576)) * 100;
	}

	async function report() {
		const cfg = await getConfig();
		const [size, samples, list, compaction, redis, archived] = await Promise.all([
			raw('SELECT pg_database_size(current_database()) AS bytes').then(r => Number(r.rows[0].bytes)),
			raw('SELECT ts, db_bytes FROM storage_samples WHERE ts > now() - interval \'30 days\' ORDER BY ts').then(r => r.rows.map(s => ({ t: new Date(s.ts).getTime(), bytes: Number(s.db_bytes) }))),
			tables(),
			compactionState(),
			cache?.memory?.().catch(() => null) ?? null,
			archives?.totals?.().catch(() => null) ?? null,
		]);
		const quota = cfg.quotaMb ? cfg.quotaMb * 1024 * 1024 : null;
		const pct = quota ? Math.round((size / quota) * 1000) / 10 : null;
		const recent = samples.filter(s => s.t > now() - TREND_MS);
		const growth = growthPerDay([...recent, { t: now(), bytes: size }]);
		const daysLeft = quota && growth && growth > 0 ? Math.max(0, (quota - size) / growth) : null;
		const level = storageLevel({ pct, daysLeft }, cfg);
		// One point a day for the chart (the biggest of the day)
		const daily = new Map();
		for (const s of samples) {
			const day = Math.floor(s.t / DAY_MS) * DAY_MS;
			daily.set(day, Math.max(daily.get(day) ?? 0, s.bytes));
		}
		return {
			at: now(), config: cfg, bytes: size, quota, pct, level, growthPerDay: growth, daysLeft,
			fullAt: daysLeft !== null ? now() + daysLeft * DAY_MS : null,
			history: [...daily].map(([t, bytes]) => ({ t, bytes })),
			tables: list, compaction, redis, archives: archived,
		};
	}

	// Every 10 minutes (bot): a sample an hour, and an alert when the level goes up (again every day at danger)
	async function tick() {
		await sample();
		await autoCompactTick().catch(error => logger.warn?.('Night compaction failed:', error?.message));
		const r = await report();
		const last = await settings.get(ALERT_KEY, { level: 'ok', at: 0 });
		const rank = { ok: 0, warn: 1, danger: 2 };
		const worse = rank[r.level] > rank[last.level];
		const remind = r.level === 'danger' && now() - (last.at ?? 0) > DAY_MS;
		if (r.level !== last.level || remind) await settings.set(ALERT_KEY, { level: r.level, at: worse || remind ? now() : last.at });
		if (!worse && !remind) return r.level;
		const used = r.pct !== null ? `${r.pct} % du quota` : 'quota inconnu';
		const left = r.daysLeft !== null ? `, plein dans ${Math.max(0, Math.round(r.daysLeft))} jour(s) au rythme actuel` : '';
		const title = r.level === 'danger' ? 'Base de données presque pleine' : 'Base de données à surveiller';
		const body = `${used}${left}. Plus grosses tables : ${r.tables.slice(0, 3).map(t => t.name).join(', ')}.`;
		notify({ type: 'storage_alert', permission: 'status.view', title, body, url: '/status' });
		await logs?.log(null, 'system', { title, description: body, color: r.level === 'danger' ? 'danger' : 'warning' })?.catch?.(error => logger.warn?.('Storage alert log failed:', error?.message));
		return r.level;
	}

	async function setConfig(actor, input = {}) {
		if (!actor?.can?.('status.manage')) throw new ForbiddenError('Permission manquante : status.manage');
		const next = { ...(await settings.get(STORAGE_KEY, {})) };
		if ('quotaMb' in input) {
			const v = input.quotaMb === null || input.quotaMb === '' ? null : Number(input.quotaMb);
			if (v !== null && (!Number.isInteger(v) || v < 100 || v > 10_000_000)) throw new ValidationError('Le quota se donne en Mo, entre 100 et 10 000 000.');
			next.quotaMb = v;
		}
		for (const key of ['warnPct', 'dangerPct']) {
			if (!(key in input)) continue;
			const v = Number(input[key]);
			if (!Number.isInteger(v) || v < 10 || v > 99) throw new ValidationError('Les seuils d’alerte vont de 10 à 99 %.');
			next[key] = v;
		}
		const merged = { ...STORAGE_DEFAULTS, ...next };
		if (merged.warnPct >= merged.dangerPct) throw new ValidationError('Le seuil « à surveiller » doit être plus bas que le seuil « danger ».');
		await settings.set(STORAGE_KEY, next);
		await audit?.record({ actorId: actor.id, source: actor.source ?? 'panel', action: 'system.storage_config', details: next });
		return getConfig();
	}

	async function compactionState() {
		const state = await settings.get(COMPACTION_KEY, null);
		if (state?.state === 'running' && now() - state.startedAt > COMPACTION_STALE_MS) return { ...state, state: 'failed', error: 'interrompue (redémarrage)' };
		return state;
	}

	// The index the table is rewritten in the order of: the date if there is one, else the primary key
	async function orderIndex(table) {
		const { rows } = await raw(`SELECT i.relname AS name, x.indisprimary AS "primary",
				(SELECT a.attname FROM pg_attribute a WHERE a.attrelid = x.indrelid AND a.attnum = x.indkey[0]) AS first
			FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_am am ON am.oid = i.relam
			WHERE x.indrelid = $1::regclass AND x.indisvalid AND am.amname = 'btree' AND x.indpred IS NULL AND x.indexprs IS NULL
			ORDER BY (SELECT a.attname FROM pg_attribute a WHERE a.attrelid = x.indrelid AND a.attnum = x.indkey[0]) = 'ts' DESC, x.indnatts, x.indisprimary DESC`, [`public.${table}`]);
		return rows[0]?.name ?? null;
	}

	// Rewrites a table to give its free room back to the disk (CLUSTER: the rows in date order, indexes rebuilt).
	// Needs room for a copy of the live rows and its journal while it runs, and blocks its writes meanwhile (minutes for the biggest).
	// Started in the background; its progress is in compactionState().
	async function compact(actor, table) {
		if (!actor?.can?.('status.manage')) throw new ForbiddenError('Permission manquante : status.manage');
		const { state } = await startCompaction(table, actor.id);
		await audit?.record({ actorId: actor.id, source: actor.source ?? 'panel', action: 'system.storage_compact', details: { table, before: state.before } });
		return state;
	}

	// Checks, claims and starts the rewrite: { state, done } (done settles when the rewrite is over)
	async function startCompaction(table, by) {
		if (!NAME.test(String(table))) throw new ValidationError('Table inconnue.');
		const info = (await raw(`SELECT pg_total_relation_size(c.oid) AS bytes FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
			WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = $1`, [table])).rows[0];
		if (!info) throw new ValidationError('Table inconnue.');
		const before = Number(info.bytes);
		const cfg = await getConfig();
		if (!cfg.quotaMb) throw new ValidationError('Indique d’abord le quota de la base : sans lui, impossible de savoir s’il reste la place de recopier la table.');
		const size = Number((await raw('SELECT pg_database_size(current_database()) AS bytes')).rows[0].bytes);
		const free = cfg.quotaMb * 1024 * 1024 - size;
		const need = (await tables(30)).find(t => t.schema === 'public' && t.name === table)?.need ?? before * 2;
		if (free < need) throw new ValidationError(`Pas assez de place pour recopier cette table (il faut environ ${Math.ceil(need / 1048576)} Mo libres).`);
		const index = await orderIndex(table);
		if (!index) throw new ValidationError('Cette table n’a pas d’index pour être recopiée.');
		// Claimed in the database: one compaction at a time whatever the process
		const started = now();
		const state = { state: 'running', table, before, startedAt: started, by };
		const claimed = await raw(`INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
			WHERE settings.value::jsonb->>'state' IS DISTINCT FROM 'running' OR (settings.value::jsonb->>'startedAt')::bigint < $3 RETURNING key`,
		[COMPACTION_KEY, JSON.stringify(state), started - COMPACTION_STALE_MS]);
		if (!claimed.rows.length) throw new ConflictError('Une compaction est déjà en cours.');
		const done = db.transaction(async () => {
			await raw('SET LOCAL statement_timeout = 0');
			// Never queue behind a long read while holding everyone else back
			await raw('SET LOCAL lock_timeout = \'15s\'');
			await raw(`CLUSTER public."${table}" USING "${index}"`);
		})().then(async () => {
			const after = Number((await raw('SELECT pg_total_relation_size($1::regclass) AS bytes', [`public.${table}`])).rows[0].bytes);
			await settings.set(COMPACTION_KEY, { ...state, state: 'done', after, endedAt: now() });
			return after;
		}, async (error) => {
			logger.warn?.(`Compaction of ${table} failed:`, error?.message);
			const message = /lock timeout/i.test(error?.message ?? '') ? 'la table était occupée, réessaie plus tard' : String(error?.message ?? error).slice(0, 200);
			await settings.set(COMPACTION_KEY, { ...state, state: 'failed', error: message, endedAt: now() }).catch(() => null);
			return null;
		});
		return { state, done };
	}

	// At night, the table with the most free room gives it back by itself (one a night, once a week each).
	// Returns { table, done } when one was started, else null.
	async function autoCompactTick() {
		if (!autoCompact || !autoCompact.hours.includes(parisHour(now()))) return null;
		const cfg = await getConfig();
		if (!cfg.quotaMb || (await compactionState())?.state === 'running') return null;
		const last = await settings.get(AUTO_KEY, {});
		if (Object.values(last).some(at => now() - at < 12 * HOUR_MS)) return null;
		const size = Number((await raw('SELECT pg_database_size(current_database()) AS bytes')).rows[0].bytes);
		const room = cfg.quotaMb * 1048576 - size;
		const candidate = (await tables(30))
			.filter(t => t.schema === 'public' && t.free !== null && t.free >= autoCompact.minBytes && t.free >= t.bytes * autoCompact.share)
			.filter(t => now() - (last[t.name] ?? 0) >= autoCompact.everyMs && room >= t.need)
			.sort((a, b) => b.free - a.free)[0];
		if (!candidate) return null;
		await settings.set(AUTO_KEY, { ...last, [candidate.name]: now() });
		const { done } = await startCompaction(candidate.name, 'auto');
		done.then(async (after) => {
			if (after === null) return;
			const saved = Math.max(0, candidate.bytes - after);
			await logs?.log(null, 'system', { title: 'Table de la base compactée', description: `${candidate.name} : ${Math.round(candidate.bytes / 1048576)} Mo → ${Math.round(after / 1048576)} Mo, ${Math.round(saved / 1048576)} Mo rendus au disque (compaction de nuit).`, color: 'success' });
		}).catch(error => logger.warn?.('Compaction log failed:', error?.message));
		return { table: candidate.name, done };
	}

	return { getConfig, setConfig, sample, usedPct, report, tick, compact, autoCompactTick, compactionState, tables };
}
