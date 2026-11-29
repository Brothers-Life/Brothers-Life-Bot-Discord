import { requestContext } from './requestContext.js';

const SOURCES = new Set(['bot', 'panel', 'native', 'system']);

export function createAudit({ db, now = Date.now }) {
	const insert = db.prepare(`
		INSERT INTO audit_log (at, actor_id, source, action, guild_id, target, details, results)
		VALUES (@at, @actorId, @source, @action, @guildId, @target, @details, @results)
	`);
	const listeners = new Set();

	function toEntry(row) {
		return {
			id: row.id,
			at: row.at,
			actorId: row.actor_id,
			source: row.source,
			action: row.action,
			guildId: row.guild_id,
			target: row.target,
			details: row.details ? JSON.parse(row.details) : null,
			results: row.results ? JSON.parse(row.results) : null,
		};
	}

	return {
		// action is "<category>.<verb>", e.g. "ranks.create": the category drives log routing
		async record({ actorId, source, action, guildId = null, target = null, details = null, results = null }) {
			// Automod actions are system actions whose author is "automod"
			if (source === 'automod') source = 'system';
			if (!SOURCES.has(source)) throw new Error(`Unknown audit source: ${source}`);
			// Actions done with an API key keep the "panel" source and name the key
			const apiKey = requestContext.get()?.apiKey;
			if (apiKey && source === 'panel') details = { ...details, 'Clé d’API': apiKey.name };
			const entry = { at: now(), actorId: String(actorId), source, action, guildId, target, details, results };
			const { lastInsertRowid } = await insert.run({
				...entry,
				details: details === null ? null : JSON.stringify(details),
				results: results === null ? null : JSON.stringify(results),
			});
			const saved = { id: Number(lastInsertRowid), ...entry };
			for (const listener of listeners) {
				// A failing listener (e.g. Discord log) must never break the action itself
				try {
					Promise.resolve(listener(saved)).catch(() => undefined);
				}
				catch {
					// Synchronous throw: same thing
				}
			}
			return saved.id;
		},

		// Newest first, paginated with `before` (an id)
		// source: 'bot' | 'panel' | 'native' | 'system'; search: text looked for in the action, its target and its details
		async query({ actorId, action, guildId, from, to, before, source, search, limit = 50 } = {}) {
			const filters = {
				actorId: ['actor_id = @actorId', actorId],
				action: ['(action = @action OR action LIKE @actionPrefix)', action],
				guildId: ['guild_id = @guildId', guildId],
				from: ['at >= @from', from],
				to: ['at <= @to', to],
				before: ['id < @before', before],
				source: ['source = @source', SOURCES.has(source) ? source : null],
				search: ['(action ILIKE @search OR target ILIKE @search OR details ILIKE @search)', String(search ?? '').trim() ? `%${String(search).trim().slice(0, 100).replace(/[\\%_]/g, '\\$&')}%` : null],
			};
			const where = [];
			const params = {};
			for (const [key, [clause, value]] of Object.entries(filters)) {
				if (value === undefined || value === null || value === '') continue;
				where.push(clause);
				params[key] = value;
			}
			if (params.action) params.actionPrefix = `${params.action}.%`;
			params.limit = Math.min(Math.max(Number(limit) || 50, 1), 200);

			const sql = `SELECT * FROM audit_log ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT @limit`;
			return (await db.prepare(sql).all(params)).map(toEntry);
		},

		// Who did how much since `from`, by kind of action: the ranking of the staff actions page
		async summary({ from, actorId } = {}) {
			const since = Number(from) || 0;
			const params = { since, actorId: actorId ? String(actorId) : null };
			const who = actorId ? 'AND actor_id = @actorId' : '';
			const [actors, categories, total] = await Promise.all([
				db.prepare(`SELECT actor_id AS "actorId", COUNT(*) AS n, MAX(at) AS last FROM audit_log WHERE at >= @since ${who} AND actor_id NOT IN ('system', 'automod') GROUP BY actor_id ORDER BY n DESC, actor_id LIMIT 25`).all(params),
				db.prepare(`SELECT split_part(action, '.', 1) AS category, COUNT(*) AS n FROM audit_log WHERE at >= @since ${who} GROUP BY 1 ORDER BY n DESC, 1`).all(params),
				db.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE at >= @since ${who}`).get(params),
			]);
			return { from: since, total: Number(total?.n ?? 0), actors: actors.map(a => ({ actorId: a.actorId, count: Number(a.n), last: Number(a.last) })), categories: categories.map(c => ({ category: c.category, count: Number(c.n) })) };
		},

		onRecord(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
}
