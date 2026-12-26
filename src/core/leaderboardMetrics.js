import { mirrorQuery, seconds, sessionEnd } from './fivem/sql.js';
import { normalizeInviteConfig, rankInviters } from './invites.js';
import { dayOf } from './stats.js';

// What a ranking can count. how:
//   window  events with their time: any period can be read exactly
//   days    counted by calendar day: a period that does not start at midnight needs the total at its start
//   period  counted by the game itself, by week, month and since always (bl_lb_values)
//   state   a total or a level at this moment: only its change over a period makes sense
// best: the highest value counts, not the sum · money: shows what players own
const NATIVE = [
	{ key: 'discord.messages', label: 'Messages envoyés', unit: 'messages', group: 'Discord', how: 'days' },
	{ key: 'discord.voice', label: 'Temps en vocal', unit: 'h', group: 'Discord', how: 'days', digits: 1 },
	{ key: 'discord.days', label: 'Jours actifs sur Discord', unit: 'jours', group: 'Discord', how: 'window' },
	{ key: 'discord.invites', label: 'Membres invités et restés', unit: 'invités', group: 'Discord', how: 'window' },
	{ key: 'discord.games', label: 'Points des mini-jeux (compteur, quiz, pendu…)', unit: 'points', group: 'Discord', how: 'days' },
	{ key: 'discord.gamewins', label: 'Mini-jeux gagnés', unit: 'victoires', group: 'Discord', how: 'days' },
	{ key: 'game.playtime', label: 'Temps de jeu', unit: 'h', group: 'Jeu', how: 'window', digits: 1, table: 'bl_mc_sessions' },
	{ key: 'game.days', label: 'Jours joués', unit: 'jours', group: 'Jeu', how: 'window', table: 'bl_mc_sessions' },
	{ key: 'game.deaths', label: 'Morts en ville', unit: 'morts', group: 'Jeu', how: 'window', table: 'users' },
	{ key: 'game.duty', label: 'Temps de service', unit: 'h', group: 'Jeu', how: 'state', digits: 1, table: 'job_duty_time' },
	{ key: 'game.vehicles', label: 'Véhicules possédés', unit: 'véhicules', group: 'Jeu', how: 'state', table: 'player_vehicles' },
	{ key: 'game.distance', label: 'Kilomètres parcourus en véhicule', unit: 'km', group: 'Jeu', how: 'state', table: 'player_vehicles' },
	{ key: 'game.wealth', label: 'Fortune (liquide et banque)', unit: '$', group: 'Jeu', how: 'state', money: true, table: 'users' },
	{ key: 'game.chess', label: 'Classement Elo aux échecs', unit: 'Elo', group: 'Mini-jeux du téléphone', how: 'state', best: true, table: 'bl_phone_chess_players' },
];
const FAMILIES = {
	chasse: 'Chasse', divers: 'Jeu', gunfight: 'Gunfight', illegal: 'Illégal', metiers: 'Métiers', peche: 'Pêche', recolte: 'Récolte', services: 'Services publics',
};
const WHO = { players: 'player', gangs: 'gang', jobs: 'job' };
const HOUR = 3600;
const DISCORD_ID = /^\d{17,20}$/;
const at = param => `to_timestamp(${param}::double precision / 1000)`;
const GAME = /^(?:game\.|score:|stat:)/;
export const isGameMetric = key => GAME.test(key);

// Does this metric need the totals noted when the round started?
export function needsBaseline(metric, cycle) {
	if (cycle === 'all') return false;
	if (metric.how === 'state') return true;
	return (cycle === 'day' || cycle === 'once') && (metric.how === 'period' || metric.how === 'days');
}

export function createLeaderboardMetrics({ db, mirror, logger = console }) {
	const query = mirrorQuery(db);
	const has = async name => (await mirror.tables()).has(name);

	async function catalog() {
		const tables = await mirror.tables();
		const list = NATIVE.filter(m => !m.table || tables.has(m.table)).map(m => ({ ...m, who: ['players'] }));
		if (tables.has('bl_phone_game_scores')) {
			for (const { game } of await query('SELECT DISTINCT game FROM fivem.bl_phone_game_scores ORDER BY game')) {
				list.push({ key: `score:${game}`, label: `Record à « ${game} »`, unit: 'points', group: 'Mini-jeux du téléphone', how: 'window', best: true, who: ['players'] });
			}
		}
		if (tables.has('bl_lb_stats') && tables.has('bl_lb_values')) {
			// What the game hides from its own rankings stays hidden here
			// "formula" ones are computed in the game and never stored
			const stats = (await query('SELECT * FROM fivem.bl_lb_stats ORDER BY label')).filter(s => (s.visibility ?? 'visible') === 'visible' && s.calc !== 'formula');
			for (const s of stats) {
				list.push({
					key: `stat:${s.k}`, label: s.label, unit: s.unit ?? '', group: FAMILIES[s.family] ?? s.family ?? 'Jeu', how: 'period', best: s.calc === 'max', digits: s.calc === 'time' ? 1 : 0,
					who: ['players', ...(Number(s.for_gang) ? ['gangs'] : []), ...(Number(s.for_job) ? ['jobs'] : [])],
				});
			}
		}
		return list;
	}

	// Accounts of the game: which Discord member each one is, and whose character is whose.
	// Someone without a linked Discord account keeps a key of its own ("u12").
	async function people() {
		if (!(await has('users'))) return { byUser: new Map(), byCharacter: new Map(), names: new Map(), accounts: new Map() };
		const [users, characters] = await Promise.all([
			query('SELECT userid, username, discord FROM fivem.users'),
			await has('players') ? query('SELECT "userId", citizenid FROM fivem.players') : [],
		]);
		const byUser = new Map();
		const names = new Map();
		for (const u of users) {
			const discordId = String(u.discord ?? '').replace(/^discord:/, '');
			const key = DISCORD_ID.test(discordId) ? discordId : `u${u.userid}`;
			byUser.set(Number(u.userid), key);
			names.set(key, u.username);
		}
		// Totals noted before someone linked their Discord account are under their game account
		const accounts = new Map();
		for (const [userId, key] of byUser) accounts.set(key, [...(accounts.get(key) ?? []), `u${userId}`]);
		return { byUser, names, accounts, byCharacter: new Map(characters.map(c => [c.citizenid, byUser.get(Number(c.userId))])) };
	}

	// Rows { id, value } -> Map(key -> value), several characters of one person put together
	function gather(rows, keyOf, best) {
		const out = new Map();
		for (const row of rows) {
			const key = keyOf(row.id);
			const value = Number(row.value ?? 0);
			if (!key || !Number.isFinite(value)) continue;
			out.set(key, out.has(key) ? (best ? Math.max(out.get(key), value) : out.get(key) + value) : value);
		}
		return out;
	}

	// window: { from, to, fromDay, toDay, period } · guildId: null for the whole network
	async function read(metric, who, window, { guildId, crowd }) {
		const { key } = metric;
		const same = id => id;
		const byUser = id => crowd.byUser.get(Number(id));
		const byCharacter = id => crowd.byCharacter.get(id);
		const bounds = [window.from, window.to];
		if (key.startsWith('stat:')) {
			const rows = await query('SELECT owner_id AS id, value FROM fivem.bl_lb_values WHERE stat = ? AND owner_type = ? AND period = ?', [key.slice(5), WHO[who], window.period]);
			return gather(rows, who === 'players' ? byCharacter : same, metric.best);
		}
		if (key.startsWith('score:')) {
			return gather(await query(`SELECT player AS id, MAX(score) AS value FROM fivem.bl_phone_game_scores WHERE game = ? AND created_at >= ${at('?')} AND created_at < ${at('?')} GROUP BY player`, [key.slice(6), ...bounds]), byCharacter, true);
		}
		const place = guildId ? ' AND guild_id = ?' : '';
		const placeParams = guildId ? [guildId] : [];
		switch (key) {
		case 'discord.messages':
			return gather(await db.prepare(`SELECT user_id AS id, SUM(messages) AS value FROM stats_activity WHERE day >= ? AND day <= ?${place} GROUP BY user_id`).all(window.fromDay, window.toDay, ...placeParams), same);
		case 'discord.voice':
			return gather(await db.prepare(`SELECT user_id AS id, SUM(voice_seconds) / 3600.0 AS value FROM stats_activity WHERE day >= ? AND day <= ?${place} GROUP BY user_id`).all(window.fromDay, window.toDay, ...placeParams), same);
		case 'discord.days':
			return gather(await db.prepare(`SELECT user_id AS id, COUNT(DISTINCT day) AS value FROM stats_activity WHERE day >= ? AND day <= ? AND (messages > 0 OR voice_seconds >= 300)${place} GROUP BY user_id`).all(window.fromDay, window.toDay, ...placeParams), same);
		case 'discord.games':
		case 'discord.gamewins':
			return gather(await db.prepare(`SELECT user_id AS id, SUM(${key === 'discord.games' ? 'points' : 'wins'}) AS value FROM channel_game_scores WHERE day >= ? AND day <= ?${place} GROUP BY user_id`).all(window.fromDay, window.toDay, ...placeParams), same);
		case 'discord.invites': {
			const joins = await db.prepare(`SELECT user_id AS "userId", inviter_id AS "inviterId", bot, rejoin, joined_at AS "joinedAt", left_at AS "leftAt" FROM invite_joins WHERE joined_at >= ? AND joined_at < ?${place} ORDER BY joined_at, id`).all(...bounds, ...placeParams);
			const clean = joins.map(j => ({ ...j, bot: Boolean(j.bot), rejoin: Boolean(j.rejoin), leftAt: j.leftAt ?? null }));
			return new Map(rankInviters(clean, normalizeInviteConfig({}).rules, Math.min(window.to, window.now)).map(e => [e.userId, e.count]));
		}
		case 'game.playtime': {
			const end = `LEAST(${sessionEnd('s')}, ${at('?')})`;
			const start = `GREATEST(s.joined_at, ${at('?')})`;
			return gather(await query(`SELECT s.user_id AS id, SUM(GREATEST(0, ${seconds(start, end)})) / ${HOUR}.0 AS value FROM fivem.bl_mc_sessions s
				WHERE s.joined_at < ${at('?')} AND (s.left_at IS NULL OR s.left_at > ${at('?')}) GROUP BY s.user_id`, [window.to, window.from, window.to, window.from]), byUser);
		}
		case 'game.days':
			return gather(await query(`SELECT user_id AS id, COUNT(DISTINCT (joined_at AT TIME ZONE 'Europe/Paris')::date) AS value FROM fivem.bl_mc_sessions WHERE joined_at >= ${at('?')} AND joined_at < ${at('?')} GROUP BY user_id`, bounds), byUser);
		case 'game.deaths':
			return gather(await query(`SELECT citizenid AS id, COUNT(*) AS value FROM tel_deaths WHERE ts >= ${at('?')} AND ts < ${at('?')} GROUP BY citizenid`, bounds), byCharacter);
		case 'game.duty':
			return gather(await query(`SELECT citizenid AS id, SUM(seconds) / ${HOUR}.0 AS value FROM fivem.job_duty_time GROUP BY citizenid`), byCharacter);
		case 'game.vehicles':
			return gather(await query('SELECT citizenid AS id, COUNT(*) AS value FROM fivem.player_vehicles WHERE citizenid IS NOT NULL GROUP BY citizenid'), byCharacter);
		case 'game.distance':
			return gather(await query('SELECT citizenid AS id, SUM(drivingdistance) / 1000.0 AS value FROM fivem.player_vehicles WHERE citizenid IS NOT NULL GROUP BY citizenid'), byCharacter);
		case 'game.wealth':
			return gather(await query('SELECT citizenid AS id, COALESCE(cash, 0) + COALESCE(bank, 0) AS value FROM tel_player_latest'), byCharacter);
		case 'game.chess':
			return gather(await query('SELECT citizenid AS id, pvp_elo AS value FROM fivem.bl_phone_chess_players WHERE pvp_games > 0'), byCharacter, true);
		default:
			return new Map();
		}
	}

	async function groupNames() {
		if (!(await has('management_groups'))) return new Map();
		return new Map((await query('SELECT name, label FROM fivem.management_groups').catch(() => [])).map(g => [g.name, g.label || g.name]));
	}

	const service = {
		catalog,

		// Totals at this moment of what cannot be read over a period afterwards
		async baseline(config, startsAt, now, guildId) {
			const metrics = (await service.resolve(config)).filter(m => needsBaseline(m, config.cycle));
			const crowd = metrics.length ? await people() : null;
			const out = {};
			for (const metric of metrics) {
				const window = { from: startsAt, to: now, now, fromDay: dayOf(startsAt), toDay: dayOf(now), period: 'all' };
				out[metric.key] = Object.fromEntries(await read(metric, config.who, window, { guildId, crowd }));
			}
			return out;
		},

		// The metrics of a config with their weight; those that no longer exist are left out
		async resolve(config) {
			const known = new Map((await catalog()).map(m => [m.key, m]));
			return config.metrics.filter(m => known.has(m.key)).map(m => ({ ...known.get(m.key), weight: m.weight }));
		},

		// [{ key, name, value, parts: { metric: value } }], the best first. value: the points (one metric alone: its own unit)
		async compute(config, { from, to, toDay, period, baseline = {}, now, guildId, strict = false }) {
			const metrics = await service.resolve(config);
			const crowd = await people();
			const labels = config.who === 'players' ? null : await groupNames();
			const entries = new Map();
			for (const metric of metrics) {
				const based = needsBaseline(metric, config.cycle);
				const window = { from, to: Math.min(to, now), now, fromDay: from ? dayOf(from) : '0000-00-00', toDay: based ? dayOf(Math.min(to, now)) : toDay, period: based ? 'all' : period };
				let values;
				try {
					values = await read(metric, config.who, window, { guildId, crowd });
				}
				catch (error) {
					// The final count must be complete: better a minute late than wrong
					if (strict) throw error;
					// A table of the game that changed: the rest of the ranking stays up
					logger.warn(`Ranking metric ${metric.key}:`, error.message);
					continue;
				}
				// Nothing noted at the start (table not there yet): the whole total would count as a gain
				if (based && !baseline[metric.key]) continue;
				const startOf = (key) => {
					const noted = [key, ...(crowd.accounts.get(key) ?? [])].map(k => baseline[metric.key][k]).filter(v => v !== undefined);
					if (!noted.length) return undefined;
					return metric.best ? Math.max(...noted) : noted.reduce((a, b) => a + b, 0);
				};
				for (const [key, current] of values) {
					let value = current;
					// A record counts whole once beaten; a total counts for what was added
					if (based) {
						const start = startOf(key);
						if (metric.best && metric.how === 'period') value = current > (start ?? 0) ? current : 0;
						else value = current - (start ?? (metric.best ? current : 0));
					}
					if (!(value > 0)) continue;
					const digits = metric.digits ?? 0;
					value = Math.round(value * 10 ** digits) / 10 ** digits;
					if (!value) continue;
					const entry = entries.get(key) ?? { key, name: labels ? labels.get(key) ?? key : crowd.names.get(key) ?? null, value: 0, parts: {} };
					entry.parts[metric.key] = value;
					entry.value = Math.round((entry.value + value * metric.weight) * 100) / 100;
					entries.set(key, entry);
				}
			}
			return [...entries.values()].filter(e => e.value > 0).sort((a, b) => b.value - a.value || (a.key < b.key ? -1 : 1));
		},
	};
	return service;
}
