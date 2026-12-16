import { scrub } from './privacy.js';

// Alert engine, port of raiseAlert / checkAlerts of bl-panel-api/server.js: server down or back, burst of
// console errors, anticheat lines, money jumps. An alert is stored (tel_alerts), then sent as a log of the
// "telemetry" category (instead of the Discord webhook) and as a panel notification.

export const ALERT_KINDS = {
	anticheat: 'Anticheat',
	server_down: 'Serveur injoignable',
	server_up: 'Serveur de nouveau en ligne',
	error_burst: 'Rafale d’erreurs console',
	money_jump: 'Saut d’argent',
};

// The same alert repeated in a short time is one row (first time, last time, count, times of each repeat):
// the text is written once. A group stays open while repeats come within its window, a day at most.
export const GROUP_MAX_MS = 24 * 3600_000;
// Times of the repeats kept in data.times (seconds), the count goes on beyond
export const GROUP_MAX_TIMES = 500;
// A repeated alert is sent again on Discord and to the panel when it reaches these counts only
const MILESTONES = new Set([10, 100, 1000, 10_000]);

const SEVERITY_COLOR = { critical: 'danger', warn: 'warning', info: 'info', ok: 'success' };
const fmtMoney = v => `${new Intl.NumberFormat('fr-FR').format(Math.round(Number(v) || 0))} $`;
const stripColors = s => String(s ?? '').replace(/\^\d/g, '');

export function createAlerts({ q, getConfig, logs, notify, now, logger }) {
	// In memory, as in the original: the process running the ticks (the bot) owns it
	const state = { serverDown: null, lastErrorBurst: 0, lastLogId: null, lastMoneyCheck: null, moneyCooldown: new Map() };

	async function send(kind, severity, title, detail) {
		let sent = [];
		try {
			sent = await logs?.log(null, 'telemetry', {
				title,
				description: (detail || '').slice(0, 2000) || undefined,
				color: SEVERITY_COLOR[severity] ?? 'warning',
				footer: ALERT_KINDS[kind] ?? kind,
			}, kind) ?? [];
		}
		catch (error) {
			logger?.warn?.('Telemetry alert log failed:', error?.message ?? error);
		}
		notify({ type: 'telemetry_alert', permission: 'telemetry.view', title, body: detail ? detail.slice(0, 300) : null, url: '/telemetry/alerts' });
		return sent.length > 0;
	}

	// One more time for the open group `group` (seen in the last `windowMs`): count + n, last time, time of the
	// repeat. Returns { id, count, data } of the group, or null when no group is open (a new alert must be raised).
	async function repeat(group, { windowMs = 10 * 60_000, at = now(), n = 1 } = {}) {
		if (!group) return null;
		const seconds = Math.round(at / 1000);
		const r = await q(`UPDATE tel_alerts SET count = count + $2, last_ts = GREATEST(COALESCE(last_ts, ts), to_timestamp($3)),
				data = jsonb_set(COALESCE(data, '{}'::jsonb), '{times}', CASE WHEN jsonb_array_length(COALESCE(data->'times', '[]'::jsonb)) < $4
					THEN COALESCE(data->'times', '[]'::jsonb) || to_jsonb($3::bigint) ELSE data->'times' END)
			WHERE id = (SELECT id FROM tel_alerts WHERE group_key = $1 AND ts > to_timestamp($3) - make_interval(secs => $5)
				AND COALESCE(last_ts, ts) > to_timestamp($3) - make_interval(secs => $6) ORDER BY id DESC LIMIT 1)
			RETURNING id, kind, severity, title, count, data`, [group, n, seconds, GROUP_MAX_TIMES, GROUP_MAX_MS / 1000, windowMs / 1000]);
		const row = r.rows[0];
		if (!row) return null;
		const count = Number(row.count);
		// Crossing 10, 100, 1000…: said once on Discord and in the panel
		const crossed = [...MILESTONES].find(m => count >= m && count - n < m);
		if (crossed) await send(row.kind, row.severity, `${row.title} (×${count})`, `Répété ${count} fois depuis la première détection.`);
		return { id: Number(row.id), count, data: row.data };
	}

	// opts.group: alerts of the same group within opts.windowMs are counted on one row (see repeat)
	async function raiseAlert(kind, severity, title, detail, citizenid = null, data = {}, { group = null, windowMs, at = now(), n = 1 } = {}) {
		if (group && await repeat(group, { windowMs, at, n })) return null;
		const safeTitle = scrub(String(title)).slice(0, 250);
		const safeDetail = detail ? scrub(String(detail)) : null;
		const seconds = Math.round(at / 1000);
		const r = await q(`INSERT INTO tel_alerts (ts, kind, severity, title, detail, citizenid, data, group_key, count, last_ts)
			VALUES (to_timestamp($8), $1, $2, $3, $4, $5, $6, $7, $9, to_timestamp($8)) RETURNING id`,
		[kind, severity, safeTitle, safeDetail, citizenid, JSON.stringify(scrub({ ...(data ?? {}), ...(group ? { times: [seconds] } : {}) })), group, seconds, n]);
		const id = r.rows[0]?.id;
		if (!id) return null;
		if (await send(kind, severity, safeTitle, safeDetail)) await q('UPDATE tel_alerts SET notified = true WHERE id = $1', [id]);
		return Number(id);
	}

	async function check() {
		const { alerts: cfg } = await getConfig();
		const at = now();

		// 1) Server down / back: two readings in a row to be sure
		const up = await q('SELECT value FROM tel_perf_metrics WHERE metric = \'server_up\' ORDER BY ts DESC LIMIT 2');
		if (up.rows.length === 2) {
			const down = up.rows.every(r => Number(r.value) === 0);
			const back = Number(up.rows[0].value) === 1;
			if (state.serverDown === null) {state.serverDown = down;}
			else if (down && !state.serverDown) {
				state.serverDown = true;
				await raiseAlert('server_down', 'critical', 'Serveur injoignable', 'Le serveur FiveM ne répond plus aux deux derniers relevés.');
			}
			else if (back && state.serverDown) {
				state.serverDown = false;
				await raiseAlert('server_up', 'ok', 'Serveur de nouveau en ligne', 'Le serveur FiveM répond à nouveau.');
			}
		}

		// 2) Burst of console errors (15 min cooldown)
		if (at - state.lastErrorBurst > 15 * 60_000) {
			const e = await q('SELECT COUNT(*)::int AS n, (array_agg(DISTINCT channel))[1:5] AS channels FROM tel_server_logs WHERE level = \'error\' AND ts > now() - interval \'5 minutes\'');
			const n = e.rows[0]?.n || 0;
			if (n >= cfg.errors5min) {
				state.lastErrorBurst = at;
				await raiseAlert('error_burst', 'warn', `${n} erreurs console en 5 minutes`, `Canaux : ${(e.rows[0].channels || []).filter(Boolean).join(', ')}`, null, { n }, { group: 'error_burst', windowMs: 60 * 60_000 });
			}
		}

		// 3) Anticheat: new warn/error lines on the anticheat channel
		const maxId = async () => Number((await q('SELECT COALESCE(MAX(id), 0) AS id FROM tel_server_logs')).rows[0]?.id || 0);
		if (state.lastLogId === null) {
			state.lastLogId = await maxId();
		}
		else {
			const ac = await q('SELECT id, ts, channel, level, line FROM tel_server_logs WHERE id > $1 AND channel ILIKE $2 AND level IN (\'warn\', \'error\') ORDER BY id LIMIT 50',
				[state.lastLogId, `%${cfg.anticheatChannel}%`]);
			state.lastLogId = (await maxId()) || state.lastLogId;
			const lines = ac.rows.map(r => stripColors(r.line).trim());
			// Console detections in a row are counted on one alert: the lines stay in the console logs
			const group = { group: 'anticheat:console', windowMs: 10 * 60_000, n: lines.length };
			if (lines.length === 1) await raiseAlert('anticheat', 'critical', 'Anticheat (console)', lines[0], null, {}, group);
			else if (lines.length > 1) await raiseAlert('anticheat', 'critical', 'Anticheat (console)', lines.slice(0, 8).map(l => `• ${l.slice(0, 200)}`).join('\n'), null, {}, group);
		}

		// 4) Money jump between two snapshots of a player (30 min cooldown per player). Snapshots carry the game's
		// time and arrive up to a few seconds later (batches, retries): 5 minutes of margin, the cooldown dedupes.
		const since = new Date((state.lastMoneyCheck?.getTime() ?? at - 60_000) - 5 * 60_000);
		state.lastMoneyCheck = new Date(at);
		const jumps = await q(`
			WITH s AS (
				SELECT citizenid, name, ts, COALESCE(cash, 0) + COALESCE(bank, 0) AS total,
					lag(COALESCE(cash, 0) + COALESCE(bank, 0)) OVER (PARTITION BY citizenid ORDER BY ts) AS prev
				FROM tel_player_snapshots WHERE ts > $1::timestamptz - interval '2 hours')
			SELECT citizenid, name, ts, prev, total, total - prev AS jump FROM s
			WHERE ts > $1 AND prev IS NOT NULL AND total - prev >= $2 ORDER BY jump DESC LIMIT 20`, [since, cfg.moneyJump]);
		for (const j of jumps.rows) {
			const last = state.moneyCooldown.get(j.citizenid) || 0;
			if (at - last < 30 * 60_000) continue;
			if (state.moneyCooldown.size > 5000) state.moneyCooldown.clear();
			state.moneyCooldown.set(j.citizenid, at);
			await raiseAlert('money_jump', 'warn', `Saut d’argent : ${j.name || j.citizenid} +${fmtMoney(j.jump)}`,
				`${fmtMoney(j.prev)} → ${fmtMoney(j.total)} (citizenid ${j.citizenid})`, j.citizenid, { prev: j.prev, total: j.total, jump: j.jump },
				{ group: `money_jump:${j.citizenid}`, windowMs: 3 * 3600_000 });
		}
	}

	return { raiseAlert, repeat, check, state };
}
