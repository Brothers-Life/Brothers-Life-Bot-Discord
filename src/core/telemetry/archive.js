import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { Readable } from 'node:stream';
import { scrub } from './privacy.js';

const brotli = promisify(zlib.brotliCompress);
const unbrotli = promisify(zlib.brotliDecompress);

// Old logs leave their tables for compressed archives (tel_archives): one part = up to PART_ROWS rows of one
// month, one JSON line per row, Brotli. About 15 to 30 times smaller than in the table with its indexes, never
// deleted, read back by the panel (Télémétrie > Archives) part by part.
export const ARCHIVE_SOURCES = {
	events: {
		table: 'tel_events',
		columns: 'id, ts, type, subtype, citizenid, player_name, src, data',
		// What the list of a month counts
		kind: row => (row.subtype ? `${row.type}:${row.subtype}` : row.type),
		text: row => `${row.type} ${row.subtype ?? ''} ${row.citizenid ?? ''} ${row.player_name ?? ''} ${JSON.stringify(row.data ?? {})}`,
	},
	server_logs: {
		table: 'tel_server_logs',
		columns: 'id, ts, channel, level, source, line, labels',
		kind: row => row.channel || '?',
		text: row => `${row.channel ?? ''} ${row.level ?? ''} ${row.source ?? ''} ${row.line ?? ''}`,
	},
};
export const PART_ROWS = 20_000;
// Matching rows returned at once by a search, and how long a search reads parts before handing a cursor back
const PAGE_ROWS = 200;
const SEARCH_MS = 8000;

const compress = text => brotli(Buffer.from(text), {
	params: {
		[zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
		[zlib.constants.BROTLI_PARAM_QUALITY]: 10,
		[zlib.constants.BROTLI_PARAM_LGWIN]: 24,
		[zlib.constants.BROTLI_PARAM_SIZE_HINT]: Buffer.byteLength(text),
	},
});
const monthOf = ts => {
	const d = new Date(ts);
	return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`;
};
const nextMonth = month => {
	const d = new Date(`${month}T00:00:00Z`);
	d.setUTCMonth(d.getUTCMonth() + 1);
	return d;
};
const iso = v => (v instanceof Date ? v.toISOString() : v);

// transaction(fn): db.transaction, the queries of fn run in one transaction
export function createArchives({ raw, transaction, vault = null, logger = console, now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
	// Moves the rows of `source` older than `days` into archives, oldest month first, a part at a time
	// (one transaction each: archived and deleted together, or not at all). Stops after maxMs.
	async function archiveOld(source, days, { maxMs = 3 * 60_000, partRows = PART_ROWS } = {}) {
		const def = ARCHIVE_SOURCES[source];
		// Whole days only: an hourly run would cut a tiny part each time
		const cutoff = new Date(Math.floor((now() - days * 86_400_000) / 86_400_000) * 86_400_000);
		const started = now();
		let parts = 0;
		let rows = 0;
		while (now() - started < maxMs) {
			const first = (await raw(`SELECT ts FROM ${def.table} WHERE ts < $1 ORDER BY ts LIMIT 1`, [cutoff])).rows[0]?.ts;
			if (!first) break;
			const month = monthOf(first);
			const end = new Date(Math.min(nextMonth(month).getTime(), cutoff.getTime()));
			const moved = await archivePart(def, source, month, end, partRows);
			if (!moved) break;
			parts++;
			rows += moved;
			await sleep(250);
		}
		return { parts, rows };
	}

	async function archivePart(def, source, month, end, partRows) {
		const { rows } = await raw(`SELECT ${def.columns} FROM ${def.table} WHERE ts >= $1 AND ts < $2 ORDER BY ts, id LIMIT ${Number(partRows)}`, [`${month}T00:00:00Z`, end]);
		if (!rows.length) return 0;
		const kinds = {};
		const lines = rows.map((row) => {
			const key = def.kind(row);
			kinds[key] = (kinds[key] ?? 0) + 1;
			return JSON.stringify({ ...row, id: Number(row.id), ts: iso(row.ts) });
		});
		const text = `${lines.join('\n')}\n`;
		const data = await compress(text);
		const ids = rows.map(r => Number(r.id));
		await transaction(async () => {
			const part = Number((await raw('SELECT COALESCE(MAX(part), 0) + 1 AS n FROM tel_archives WHERE source = $1 AND month = $2', [source, month])).rows[0].n);
			await raw(`INSERT INTO tel_archives (source, month, part, first_ts, last_ts, rows, raw_bytes, bytes, kinds, data)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
			[source, month, part, rows[0].ts, rows.at(-1).ts, rows.length, Buffer.byteLength(text), data.length, JSON.stringify(kinds), data]);
			await raw(`DELETE FROM ${def.table} WHERE id = ANY($1::bigint[])`, [ids]);
		})();
		return rows.length;
	}

	// Sends the archives still in the database to the file host, oldest first. The content is only taken out of the
	// database once read back from there. Stops at the first failure: the next run tries again.
	async function sendAway({ maxMs = 3 * 60_000 } = {}) {
		if (!vault?.enabled) return 0;
		const started = now();
		let sent = 0;
		while (now() - started < maxMs) {
			const r = (await raw('SELECT id, source, to_char(month, \'YYYY-MM\') AS month, part, data FROM tel_archives WHERE data IS NOT NULL ORDER BY id LIMIT 1')).rows[0];
			if (!r) break;
			try {
				const file = await vault.put(`${r.source}-${r.month}-${r.part}.bin`, `archives/${r.source}/${r.month}`, r.data);
				await raw('UPDATE tel_archives SET data = NULL, remote_id = $2, remote_url = $3 WHERE id = $1', [r.id, file.id, file.url]);
				sent++;
			}
			catch (error) {
				logger.warn('Archive not sent to the file host:', error.message);
				break;
			}
			await sleep(250);
		}
		return sent;
	}

	// Months archived, newest first: { source, month, parts, rows, rawBytes, bytes, first, last, kinds }
	async function list() {
		const { rows } = await raw(`SELECT id, source, to_char(month, 'YYYY-MM') AS month, part, first_ts, last_ts, rows, raw_bytes, bytes, kinds
			FROM tel_archives ORDER BY month DESC, source, part`);
		const months = new Map();
		for (const r of rows) {
			const key = `${r.source}:${r.month}`;
			const m = months.get(key) ?? { source: r.source, month: r.month, parts: [], rows: 0, rawBytes: 0, bytes: 0, first: null, last: null, kinds: {} };
			m.parts.push({ id: Number(r.id), part: r.part, rows: r.rows, first: iso(r.first_ts), last: iso(r.last_ts), bytes: Number(r.bytes) });
			m.rows += r.rows;
			m.rawBytes += Number(r.raw_bytes);
			m.bytes += Number(r.bytes);
			if (!m.first || iso(r.first_ts) < m.first) m.first = iso(r.first_ts);
			if (!m.last || iso(r.last_ts) > m.last) m.last = iso(r.last_ts);
			for (const [k, n] of Object.entries(r.kinds ?? {})) m.kinds[k] = (m.kinds[k] ?? 0) + n;
			months.set(key, m);
		}
		return [...months.values()];
	}

	async function totals() {
		const r = (await raw('SELECT COUNT(*)::int AS parts, COALESCE(SUM(rows), 0) AS rows, COALESCE(SUM(raw_bytes), 0) AS raw, COALESCE(SUM(bytes), 0) AS bytes, COALESCE(SUM(bytes) FILTER (WHERE data IS NULL), 0) AS remote FROM tel_archives')).rows[0];
		return { parts: r.parts, rows: Number(r.rows), rawBytes: Number(r.raw), bytes: Number(r.bytes), remoteBytes: Number(r.remote) };
	}

	async function readPart(id) {
		const r = (await raw('SELECT source, data, remote_url FROM tel_archives WHERE id = $1', [id])).rows[0];
		if (!r) return null;
		const text = (await unbrotli(r.data ?? await vault.get(r.remote_url))).toString('utf8');
		return { source: r.source, rows: text.split('\n').filter(Boolean).map(line => JSON.parse(line)) };
	}

	// Rows of a month matching the filters, read part after part from the cursor { part, offset }:
	// { items, next } where next is the cursor of the following page (null at the end)
	async function search({ source, month, q = '', kind = '', cursor = null } = {}) {
		const def = ARCHIVE_SOURCES[source];
		if (!def) return { items: [], next: null };
		const parts = (await raw('SELECT id, part FROM tel_archives WHERE source = $1 AND to_char(month, \'YYYY-MM\') = $2 ORDER BY part', [source, month])).rows;
		const needle = String(q).trim().toLowerCase();
		const started = now();
		const items = [];
		let index = Math.max(0, parts.findIndex(p => p.part === (cursor?.part ?? parts[0]?.part)));
		let offset = Number(cursor?.offset ?? 0);
		for (; index < parts.length; index++, offset = 0) {
			const { rows } = await readPart(Number(parts[index].id));
			for (let i = offset; i < rows.length; i++) {
				const row = rows[i];
				if (kind && def.kind(row) !== kind) continue;
				if (needle && !def.text(row).toLowerCase().includes(needle)) continue;
				items.push(scrub(row));
				if (items.length >= PAGE_ROWS) {
					const more = i + 1 < rows.length ? { part: parts[index].part, offset: i + 1 } : parts[index + 1] ? { part: parts[index + 1].part, offset: 0 } : null;
					return { items, next: more };
				}
			}
			// A long search hands a cursor back instead of reading the whole month in one request
			if (now() - started > SEARCH_MS && parts[index + 1]) return { items, next: { part: parts[index + 1].part, offset: 0 } };
		}
		return { items, next: null };
	}

	// The whole month as JSON lines, part after part (never the whole month in memory)
	async function download({ source, month }) {
		const parts = (await raw('SELECT id FROM tel_archives WHERE source = $1 AND to_char(month, \'YYYY-MM\') = $2 ORDER BY part', [source, month])).rows;
		if (!parts.length) return null;
		async function* lines() {
			for (const p of parts) {
				const { rows } = await readPart(Number(p.id));
				yield `${rows.map(row => JSON.stringify(scrub(row))).join('\n')}\n`;
			}
		}
		return Readable.from(lines());
	}

	return { archiveOld, sendAway, list, totals, search, download, readPart };
}
