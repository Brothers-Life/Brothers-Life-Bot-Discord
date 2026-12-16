// Readings older than a week thinned out: one reading per series and per period is enough for the charts of
// several weeks. The kept one is the last of the period, so counters (ticks, seconds spent) still give their
// increase between two readings. Progress is kept in the settings: a restart goes on from there.
const DAY_MS = 86_400_000;
export const ROLLUP_KEY = 'telemetry.rollup';
export const ROLLUPS = {
	// Server readings every 15 s: one per hour (about 240 times fewer rows)
	perf_metrics: { table: 'tel_perf_metrics', keepDays: 7, period: 'hour', series: 'metric, thread, le', byMetric: true },
	// Sizes of the game tables, once an hour: one per day
	db_table_stats: { table: 'tel_db_table_stats', keepDays: 7, period: 'day', series: 'table_name' },
};

export function createRollups({ raw, settings, now = Date.now, metrics = [], sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
	async function oldest(def) {
		if (!def.byMetric) return (await raw(`SELECT ts FROM ${def.table} ORDER BY ts LIMIT 1`)).rows[0]?.ts ?? null;
		// The perf rows are indexed by (metric, ts) only: the oldest of each metric
		let min = null;
		for (const metric of metrics) {
			const ts = (await raw(`SELECT ts FROM ${def.table} WHERE metric = $1 ORDER BY ts LIMIT 1`, [metric])).rows[0]?.ts;
			if (ts && (!min || new Date(ts) < new Date(min))) min = ts;
		}
		return min;
	}

	// Thins `name` day after day up to keepDays ago; stops after maxMs. Returns the rows removed.
	async function rollup(name, { maxMs = 2 * 60_000 } = {}) {
		const def = ROLLUPS[name];
		const state = await settings.get(ROLLUP_KEY, {});
		const until = Math.floor((now() - def.keepDays * DAY_MS) / DAY_MS) * DAY_MS;
		let from = Number(state[name] ?? 0);
		if (!from) {
			const first = await oldest(def);
			if (!first) return 0;
			from = Math.floor(new Date(first).getTime() / DAY_MS) * DAY_MS;
		}
		const started = now();
		let removed = 0;
		while (from < until && now() - started < maxMs) {
			const to = from + DAY_MS;
			const passes = def.byMetric ? metrics.map(m => [' AND metric = $3', [m]]) : [['', []]];
			for (const [filter, extra] of passes) {
				const r = await raw(`DELETE FROM ${def.table} WHERE ctid IN (SELECT ctid FROM (
					SELECT ctid, row_number() OVER (PARTITION BY ${def.series}, date_trunc('${def.period}', ts) ORDER BY ts DESC) AS rn
					FROM ${def.table} WHERE ts >= $1 AND ts < $2${filter}) x WHERE rn > 1)`, [new Date(from), new Date(to), ...extra]);
				removed += r.rowCount || 0;
			}
			from = to;
			await settings.set(ROLLUP_KEY, { ...(await settings.get(ROLLUP_KEY, {})), [name]: from });
			await sleep(100);
		}
		return removed;
	}

	return { rollup };
}
