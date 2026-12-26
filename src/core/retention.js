import { ValidationError } from './errors.js';
import { mirrorQuery } from './fivem/sql.js';
import { dayOf } from './stats.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const TTL = 10 * 60_000;
const DISCORD_ID = /^\d{17,20}$/;
// Still active N days after arriving: gave a sign of life between these days (a single day would miss
// those who only come at the weekend)
const STEPS = [
	{ key: 'd1', days: 1, until: 4 },
	{ key: 'd7', days: 7, until: 14 },
	{ key: 'd30', days: 30, until: 37 },
];
const BUCKETS = [
	{ key: 'hour', label: 'Dans l’heure', max: HOUR },
	{ key: 'day', label: 'Le premier jour', max: DAY },
	{ key: 'three', label: 'Du 2e au 3e jour', max: 3 * DAY },
	{ key: 'week', label: 'Du 4e au 7e jour', max: 7 * DAY },
	{ key: 'month', label: 'Du 8e au 30e jour', max: 30 * DAY },
	{ key: 'later', label: 'Après 30 jours', max: Infinity },
];
const QUIET_DAYS = 10;
export const PERIODS = [30, 90, 180, 365];

const noon = day => Date.parse(`${day}T12:00:00Z`);
const addDays = (day, n) => new Date(noon(day) + n * DAY).toISOString().slice(0, 10);
const mondayOf = (day) => addDays(day, -((new Date(noon(day)).getUTCDay() + 6) % 7));

// arrivals: [{ userId, joinedAt, leftAt }], one per person · activity: userId -> [{ day, spoke, voice, played }]
export function analyzeRetention(arrivals, activity, now) {
	const people = arrivals.map((a) => {
		const first = dayOf(a.joinedAt);
		const days = activity.get(a.userId) ?? [];
		// Between the Nth day after the arrival (0: the day itself) and the day before "until"
		const did = (from, until, what) => days.some(d => d.day >= addDays(first, from) && d.day < addDays(first, until) && (what ? d[what] : d.spoke || d.voice || d.played));
		const steps = Object.fromEntries(STEPS.map(s => [s.key, {
			// Judged once the whole window is over; someone gone before it does not need the wait, but would skew the result
			eligible: dayOf(now) >= addDays(first, s.until),
			active: !(a.leftAt !== null && a.leftAt < a.joinedAt + s.days * DAY) && did(s.days, s.until),
		}]));
		return { ...a, first, did, steps };
	});
	const count = (list, key) => {
		const eligible = list.filter(p => p.steps[key].eligible);
		return { eligible: eligible.length, active: eligible.filter(p => p.steps[key].active).length };
	};

	const left = people.filter(p => p.leftAt !== null);
	const buckets = BUCKETS.map(({ key, label }) => ({ key, label, count: 0 }));
	for (const p of left) buckets[BUCKETS.findIndex(b => p.leftAt - p.joinedAt < b.max)].count++;

	// Share still there after each day, taking into account that recent arrivals have not lived all of them yet
	const survival = [{ day: 0, percent: 100 }];
	for (let day = 1, share = 1; day <= 30; day++) {
		const lived = p => (p.leftAt ?? now) - p.joinedAt;
		const reached = people.filter(p => lived(p) >= (day - 1) * DAY && (p.leftAt !== null && lived(p) < day * DAY || lived(p) >= day * DAY));
		if (!reached.length) break;
		const gone = reached.filter(p => p.leftAt !== null && lived(p) < day * DAY).length;
		share *= 1 - gone / reached.length;
		survival.push({ day, percent: Math.round(share * 1000) / 10 });
	}

	const settled = people.filter(p => dayOf(now) >= addDays(p.first, 7));
	const firsts = [
		{ key: 'spoke', label: 'Ont écrit un message', test: p => p.did(0, 7, 'spoke') },
		{ key: 'voice', label: 'Sont allés en vocal', test: p => p.did(0, 7, 'voice') },
		{ key: 'played', label: 'Ont joué en ville', test: p => p.did(0, 7, 'played') },
		{ key: 'nothing', label: 'N’ont rien fait', test: p => !p.did(0, 7) },
	].map(({ key, label, test }) => ({ key, label, count: settled.filter(test).length, total: settled.length }));

	const judged = people.filter(p => p.steps.d7.eligible);
	const side = list => ({ total: list.length, active: list.filter(p => p.steps.d7.active).length });
	const compare = [['spoke', 'Écrire un message'], ['voice', 'Aller en vocal'], ['played', 'Jouer en ville']].map(([key, label]) => ({
		key, label, yes: side(judged.filter(p => p.did(0, 2, key))), no: side(judged.filter(p => !p.did(0, 2, key))),
	}));

	const weeks = new Map();
	for (const p of people) {
		const start = mondayOf(p.first);
		weeks.set(start, [...(weeks.get(start) ?? []), p]);
	}

	return {
		total: people.length,
		present: people.length - left.length,
		steps: STEPS.map(({ key, days, until }) => {
			const result = count(people, key);
			const oldest = people.reduce((min, p) => (p.first < min ? p.first : min), '9999-12-31');
			return { key, days, ...result, readyAt: result.eligible || !people.length ? null : noon(addDays(oldest, until)) };
		}),
		departures: { total: left.length, buckets },
		survival: people.length ? survival : [],
		firsts,
		compare,
		weeks: [...weeks].sort(([a], [b]) => (a < b ? 1 : -1)).map(([start, list]) => ({
			start, arrivals: list.length, left: list.filter(p => p.leftAt !== null).length, d1: count(list, 'd1'), d7: count(list, 'd7'), d30: count(list, 'd30'),
		})),
		quiet: people.filter(p => p.leftAt === null && now - p.joinedAt < QUIET_DAYS * DAY && now - p.joinedAt > DAY && !p.did(0, QUIET_DAYS + 1))
			.sort((a, b) => b.joinedAt - a.joinedAt).slice(0, 30).map(({ userId, joinedAt }) => ({ userId, joinedAt })),
	};
}

// What becomes of the people who arrive: how many are still active, and when the others leave
export function createRetention({ db, network, cache, executor, mirror, logger = console, now = Date.now }) {
	const game = mirrorQuery(db);

	async function gameDays(userIds, since) {
		const tables = await mirror.tables();
		if (!tables.has('users') || !tables.has('bl_mc_sessions')) return [];
		return game(`
			SELECT DISTINCT u.discord AS "discord", to_char(s.joined_at AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD') AS "day"
			FROM fivem.users u JOIN fivem.bl_mc_sessions s ON s.user_id = u.userid
			WHERE u.discord = ANY(?) AND s.joined_at >= ?
		`, [userIds.map(id => `discord:${id}`), new Date(since)]);
	}

	async function build(guildId, days) {
		const at = now();
		const guildIds = guildId === 'all' ? await network.activeIds() : [guildId];
		const marks = guildIds.map(() => '?').join(', ');
		const first = await db.prepare(`SELECT MIN(joined_at) AS at FROM invite_joins WHERE guild_id IN (${marks})`).get(...guildIds);
		const rows = await db.prepare(`
			SELECT guild_id AS "guildId", user_id AS "userId", joined_at AS "joinedAt", left_at AS "leftAt", rejoin
			FROM invite_joins WHERE bot = 0 AND guild_id IN (${marks}) ORDER BY joined_at, id
		`).all(...guildIds);
		const bots = new Set((await Promise.all(guildIds.map(id => executor.listMembers(id).catch(() => [])))).flat().filter(m => m.bot).map(m => m.id));

		// One arrival per person: the first one. Coming back later counts as still being there
		const people = new Map();
		for (const row of rows) {
			if (bots.has(row.userId) || !DISCORD_ID.test(row.userId)) continue;
			const known = people.get(row.userId);
			if (!known) {
				people.set(row.userId, { userId: row.userId, joinedAt: row.joinedAt, returning: Boolean(row.rejoin), stays: [row] });
				continue;
			}
			known.stays.push(row);
		}
		const arrivals = [...people.values()].filter(p => !p.returning && p.joinedAt >= at - days * DAY).map(({ userId, joinedAt, stays }) => ({
			userId, joinedAt, leftAt: stays.some(s => s.leftAt === null) ? null : Math.max(...stays.map(s => s.leftAt)),
		}));

		const activity = new Map();
		if (arrivals.length) {
			const userIds = arrivals.map(a => a.userId);
			const since = Math.min(...arrivals.map(a => a.joinedAt));
			const days_ = new Map();
			const note = (userId, day, what) => {
				const key = `${userId}|${day}`;
				if (!days_.has(key)) {
					days_.set(key, { day, spoke: false, voice: false, played: false });
					activity.set(userId, [...(activity.get(userId) ?? []), days_.get(key)]);
				}
				Object.assign(days_.get(key), what);
			};
			const wanted = new Set(userIds);
			const said = await db.prepare(`
				SELECT user_id AS "userId", day, SUM(messages) AS messages, SUM(voice_seconds) AS voice
				FROM stats_activity WHERE day >= ? AND guild_id IN (${marks}) GROUP BY user_id, day
			`).all(dayOf(since), ...guildIds);
			for (const r of said) {
				if (wanted.has(r.userId)) note(r.userId, r.day, { ...(r.messages > 0 && { spoke: true }), ...(r.voice >= 60 && { voice: true }) });
			}
			try {
				for (const r of await gameDays(userIds, since)) note(r.discord.slice('discord:'.length), r.day, { played: true });
			}
			catch (error) {
				// Without the game the Discord part is still right, but it must not be kept as a full answer
				logger.warn('Retention, game sessions:', error.message);
				throw new ValidationError('Les données du jeu ne répondent pas : réessaie dans un instant.');
			}
		}
		return { guildId, days, since: first?.at ?? null, ...analyzeRetention(arrivals, activity, at) };
	}

	return {
		async report({ guildId, days = 90 } = {}) {
			const target = guildId ?? await network.getMainId() ?? 'all';
			if (target !== 'all' && (await network.find(target))?.status !== 'active') throw new ValidationError('Ce serveur ne fait pas partie du réseau.');
			const period = PERIODS.includes(Number(days)) ? Number(days) : 90;
			return cache.wrap(`retention:${target}:${period}`, { ttl: TTL, stale: 6 * TTL }, () => build(target, period));
		},
	};
}
