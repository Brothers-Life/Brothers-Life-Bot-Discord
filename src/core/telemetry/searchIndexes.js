// Indexes of the searches of the panel, built in the background by the bot: a migration would keep the tables locked
// while millions of rows are read. The disk of the database is slow (about 4 ms a page): without them a search in the
// logs reads the whole table and never ends in time.
import pg from 'pg';

// Events left out of the journals (snapshots, and the kinds shown from their own tables)
export const NOISE = '(\'player_snapshot\',\'vehicle_snapshot\',\'economy_snapshot\',\'db_snapshot\',\'death\',\'purchase\',\'session_start\',\'session_end\')';
// The events worth searching. bl_telemetry < 1.7.1 sent the same invoices again and again until 2026-12-15 (4 rows of
// tel_events out of 5): left out up to that day. The queries must carry this very text for PostgreSQL to use the indexes.
export const JOURNAL = `type NOT IN ${NOISE} AND (subtype IS DISTINCT FROM 'sky_phone_billing_invoices' OR ts >= '2026-12-16 00:00:00+00'::timestamptz)`;

// Smallest first
export const SEARCH_INDEXES = [
	{ name: 'idx_tel_psnap_money', on: 'tel_player_snapshots (citizenid, ts) INCLUDE (cash, bank)' },
	{ name: 'idx_tel_veh_plate', on: 'tel_vehicles_owned (citizenid, plate, ts DESC) INCLUDE (model, garage, state)' },
	{ name: 'idx_tel_events_journal', on: `tel_events (citizenid, ts DESC) WHERE ${JOURNAL}` },
	{ name: 'idx_tel_events_text', trigram: true, on: `tel_events USING gin ((data::text) gin_trgm_ops, player_name gin_trgm_ops, citizenid gin_trgm_ops) WHERE ${JOURNAL}` },
	{ name: 'idx_tel_slogs_text', trigram: true, on: 'tel_server_logs USING gin (line gin_trgm_ops)' },
];
// They take room: not built on a database nearly full
const MAX_USED_PCT = 90;
const RETRY_MS = 6 * 3600_000;

export function createSearchIndexes({ options, raw, usedPct = async () => null, logger = console, now = Date.now }) {
	let done = false;
	let retryAt = 0;

	async function state() {
		const { rows } = await raw(`SELECT c.relname AS name, i.indisvalid AS valid,
				EXISTS (SELECT 1 FROM pg_stat_progress_create_index p WHERE p.index_relid = i.indexrelid) AS building
			FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
			WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1)`, [SEARCH_INDEXES.map(x => x.name)]);
		return new Map(rows.map(r => [r.name, r]));
	}

	// Builds what is missing; gives the names of the indexes built. Safe to call again and again.
	async function ensure() {
		if (done || now() < retryAt) return [];
		const known = await state();
		// Still being built for a bot stopped meanwhile
		if ([...known.values()].some(x => x.building)) return [];
		const missing = SEARCH_INDEXES.filter(x => !known.get(x.name)?.valid);
		if (!missing.length) {
			done = true;
			return [];
		}
		const pct = await usedPct().catch(() => null);
		if (pct !== null && pct >= MAX_USED_PCT) {
			logger.warn?.(`Search indexes not built: the database is ${Math.round(pct)} % full.`);
			retryAt = now() + RETRY_MS;
			return [];
		}

		// A connection of its own: CONCURRENTLY refuses transactions, and the pool cuts queries after 60 s
		const { connectionString, host, port, user, password, database } = options;
		const client = new pg.Client({ ...(connectionString ? { connectionString } : { host, port, user, password, database }), application_name: 'brl-search-indexes', connectionTimeoutMillis: 15_000 });
		client.on('error', error => logger.warn?.('Search indexes connection:', error.message));
		const built = [];
		try {
			await client.connect();
			await client.query('SET statement_timeout = 0');
			const trigram = await client.query('CREATE EXTENSION IF NOT EXISTS pg_trgm').then(() => true, (error) => {
				logger.warn?.('Text searches stay slow, pg_trgm refused:', error.message);
				return false;
			});
			for (const index of missing) {
				if (index.trigram && !trigram) continue;
				// Left half built by a stop: useless as it is
				if (known.has(index.name)) await client.query(`DROP INDEX CONCURRENTLY IF EXISTS ${index.name}`);
				const started = now();
				await client.query(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${index.name} ON ${index.on}`);
				built.push(index.name);
				logger.info?.(`Search index ${index.name} built in ${Math.round((now() - started) / 1000)} s.`);
			}
			done = trigram;
			if (!trigram) retryAt = now() + RETRY_MS;
		}
		catch (error) {
			logger.warn?.('Search index not built:', error.message);
			retryAt = now() + RETRY_MS;
		}
		finally {
			await client.end().catch(() => undefined);
		}
		return built;
	}

	return { ensure, state };
}
