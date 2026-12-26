import { definePermission } from './permissions.js';
import { ForbiddenError, NotFoundError, ValidationError } from './errors.js';
import { zonedParts, zonedTime } from './recurrence.js';
import { createLeaderboardMetrics, GAME_RESET, isGameMetric, needsBaseline } from './leaderboardMetrics.js';
import { dayOf } from './stats.js';

definePermission('leaderboards.view', { label: 'Voir les classements et concours', category: 'Classements' });
definePermission('leaderboards.manage', { label: 'Créer et régler les classements, les concours et leurs récompenses', category: 'Classements' });

const TZ = 'Europe/Paris';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const FOREVER = Number.MAX_SAFE_INTEGER;
const SNOWFLAKE = /^\d{17,20}$/;
const COLOR = /^#[0-9a-f]{6}$/i;
const MAX_BOARDS = 25;
// The arrows compare with the places of the morning
const MORNING = 6 * HOUR;
// The last figures of a week or a month reach the bot a few minutes after its end
const SETTLE_MINUTES = 10;
const SYSTEM = Object.freeze({ id: 'leaderboards', source: 'system' });
// Rewards go to anyone: a role with staff permissions or tied to a rank is refused, whoever sets it
const ROLE_CHECK = { id: 'leaderboards', isOwner: false, can: () => true };
export const CYCLES = { day: 'Chaque jour', week: 'Chaque semaine', month: 'Chaque mois', all: 'Depuis toujours', custom: 'Durée au choix', once: 'Concours daté' };
const DAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
// Longest length of a round, by unit
const UNITS = { hours: 720, days: 365, weeks: 52 };

const int = (value, min, max, fallback) => {
	const n = Math.round(Number(value));
	return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const idOf = value => (SNOWFLAKE.test(String(value ?? '')) ? String(value) : null);
const idsOf = value => [...new Set((Array.isArray(value) ? value : []).map(String).filter(id => SNOWFLAKE.test(id)))].slice(0, 25);
const namesOf = value => [...new Set((Array.isArray(value) ? value : []).map(String).filter(name => /^[\w[\]-]{1,60}$/.test(name)))].slice(0, 50);
const text = (value, max) => String(value ?? '').trim().slice(0, max);

export function normalizeBoardConfig(input = {}) {
	const seen = new Set();
	const metrics = (Array.isArray(input.metrics) ? input.metrics : []).filter(m => m?.key && !seen.has(m.key) && seen.add(m.key)).slice(0, 10).map(m => ({
		key: String(m.key).slice(0, 80),
		weight: Number.isFinite(Number(m.weight)) && Number(m.weight) > 0 ? Math.min(Math.round(Number(m.weight) * 1000) / 1000, 100_000) : 1,
	}));
	if (!metrics.length) throw new ValidationError('Choisis au moins une donnée à classer.');
	const cycle = Object.hasOwn(CYCLES, input.cycle) ? input.cycle : 'week';
	const moment = value => (Number(value) > 0 && Number(value) < 8e15 ? Math.round(Number(value)) : null);
	const recurring = cycle !== 'once' && cycle !== 'all';
	// Of a contest, or of the first round of a free length: the next ones follow each other from there
	const startsAt = cycle === 'once' || cycle === 'custom' ? moment(input.startsAt) : null;
	const untilAt = recurring ? moment(input.untilAt) : null;
	if (untilAt && startsAt && untilAt <= startsAt) throw new ValidationError('La date d’arrêt doit être après le début.');
	const clocked = ['day', 'week', 'month'].includes(cycle);
	const unit = Object.hasOwn(UNITS, input.every?.unit) ? input.every.unit : 'days';
	const endsAt = cycle === 'once' ? Math.round(Number(input.endsAt)) : null;
	if (cycle === 'once' && !(endsAt > 0)) throw new ValidationError('Choisis la date de fin du concours.');
	if (cycle === 'once' && startsAt && endsAt <= startsAt) throw new ValidationError('La fin du concours doit être après son début.');
	const winners = int(input.winners, 1, 10, 3);
	return {
		who: ['players', 'gangs', 'jobs'].includes(input.who) ? input.who : 'players',
		metrics, cycle, startsAt, endsAt, winners,
		// When the counters start again (Paris). weekday: 0 = Sunday
		reset: {
			hour: clocked ? int(input.reset?.hour ?? undefined, 0, 23, GAME_RESET.hour) : GAME_RESET.hour,
			minute: clocked ? int(input.reset?.minute ?? undefined, 0, 59, 0) : 0,
			weekday: cycle === 'week' ? int(input.reset?.weekday ?? undefined, 0, 6, GAME_RESET.weekday) : GAME_RESET.weekday,
			monthday: cycle === 'month' ? int(input.reset?.monthday ?? undefined, 1, 28, 1) : 1,
		},
		every: cycle === 'custom' ? { n: int(input.every?.n ?? undefined, 1, UNITS[unit], 3), unit } : { n: 3, unit: 'days' },
		// No new round from this date on
		untilAt,
		// Started again by hand at this moment
		resetAt: cycle === 'once' ? null : moment(input.resetAt),
		// Wait before the results: the game sends its last figures late
		settleMinutes: int(input.settleMinutes ?? undefined, 0, 120, cycle === 'week' || cycle === 'month' ? SETTLE_MINUTES : 0),
		// Discord activity counted on this server only, or on the whole network
		scope: input.scope === 'network' ? 'network' : 'guild',
		// Companies: only some kinds or some of them; both empty = all
		sectors: namesOf(input.sectors),
		companies: namesOf(input.companies),
		description: text(input.description, 1000),
		prize: text(input.prize, 300),
		color: COLOR.test(input.color ?? '') ? input.color : '#ff9628',
		image: input.image !== false,
		topN: int(input.topN, 3, 20, 10),
		minScore: Number(input.minScore) > 0 ? Number(input.minScore) : 0,
		// Only people with a Discord account linked to the game, and still on the server
		membersOnly: input.membersOnly !== false,
		excludedRoleIds: idsOf(input.excludedRoleIds),
		refreshMinutes: int(input.refreshMinutes, 2, 1440, 10),
		announceChannelId: idOf(input.announceChannelId),
		announceResults: input.announceResults !== false,
		pingWinners: input.pingWinners !== false,
		overtake: { enabled: Boolean(input.overtake?.enabled), ping: Boolean(input.overtake?.ping), waitMinutes: int(input.overtake?.waitMinutes ?? undefined, 1, 1440, 20) },
		lastCallHours: int(input.lastCallHours, 0, 168, 0),
		// Role of a place, worn until the next result
		rewards: (Array.isArray(input.rewards) ? input.rewards : []).filter(r => idOf(r?.roleId)).slice(0, 10).map(r => ({ place: int(r.place, 1, 10, 1), roleId: String(r.roleId) })),
		// Role given as soon as a score is reached during the round
		tiers: (Array.isArray(input.tiers) ? input.tiers : []).filter(t => idOf(t?.roleId) && Number(t.score) > 0).slice(0, 10).map(t => ({ score: Number(t.score), roleId: String(t.roleId) })).sort((a, b) => a.score - b.score),
		tiersTemporary: input.tiersTemporary !== false,
	};
}

// "Chaque vendredi à 18 h 30"
export function rhythmLabel({ cycle, reset, every }) {
	const time = `${reset.hour} h${reset.minute ? ` ${String(reset.minute).padStart(2, '0')}` : ''}`;
	if (cycle === 'day') return `Chaque jour à ${time}`;
	if (cycle === 'week') return `Chaque ${DAYS[reset.weekday]} à ${time}`;
	if (cycle === 'month') return `Le ${reset.monthday === 1 ? '1er' : reset.monthday} du mois à ${time}`;
	if (cycle !== 'custom') return CYCLES[cycle];
	const [all, name] = { hours: ['Toutes', 'heures'], days: ['Tous', 'jours'], weeks: ['Toutes', 'semaines'] }[every.unit];
	return `${all} les ${every.n > 1 ? `${every.n} ` : ''}${name}`;
}

// The round a moment belongs to. By default weeks start on Monday, everything at 6 in the morning, like the game.
// period: name of the same period in the game's own statistics
export function roundAt(cycle, now, reset = GAME_RESET) {
	if (cycle === 'all') return { from: 0, to: FOREVER, toDay: '9999-12-31', period: 'all' };
	const clock = reset.hour * 60 + reset.minute;
	const wall = zonedParts(now, TZ);
	const around = (shift) => {
		const p = zonedParts(Date.UTC(wall.year, wall.month - 1, wall.day + shift, 12), 'UTC');
		const start = cycle === 'month'
			? [p.year, p.month - (p.day < reset.monthday ? 1 : 0), reset.monthday]
			: [p.year, p.month, p.day - (cycle === 'week' ? (p.weekday - reset.weekday + 7) % 7 : 0)];
		const end = cycle === 'month' ? [start[0], start[1] + 1, start[2]] : [start[0], start[1], start[2] + (cycle === 'week' ? 7 : 1)];
		return { from: zonedTime(...start, reset.hour, reset.minute, TZ), to: zonedTime(...end, reset.hour, reset.minute, TZ) };
	};
	const today = wall.hour * 60 + wall.minute < clock ? -1 : 0;
	let { from, to } = around(today);
	// Reset during the hour that the time change skips or repeats
	if (now < from) ({ from, to } = around(today - 1));
	else if (now >= to) ({ from, to } = around(today + 1));
	const day = dayOf(from).replaceAll('-', '');
	return { from, to, toDay: dayOf(to - clock * MINUTE - 2 * HOUR), period: cycle === 'month' ? `m${day.slice(0, 6)}` : `w${day}` };
}

// Rounds of a free length, one after the other from the first. Days keep their hour when the time changes
export function customRoundAt({ every, startsAt }, now) {
	if (every.unit === 'hours') {
		const from = startsAt + Math.floor((now - startsAt) / (every.n * HOUR)) * every.n * HOUR;
		return { from, to: from + every.n * HOUR };
	}
	const days = every.n * (every.unit === 'weeks' ? 7 : 1);
	const p = zonedParts(startsAt, TZ);
	const start = k => zonedTime(p.year, p.month, p.day + k * days, p.hour, p.minute, TZ);
	let k = Math.floor((now - startsAt) / (days * DAY));
	while (start(k) > now) k--;
	while (start(k + 1) <= now) k++;
	return { from: start(k), to: start(k + 1) };
}

export function createLeaderboards({ db, network, audit, executor, members, mirror, notify = async () => undefined, logger = console, now = Date.now }) {
	const metrics = createLeaderboardMetrics({ db, mirror, logger });
	const q = {
		all: db.prepare('SELECT * FROM leaderboards ORDER BY id'),
		ofGuild: db.prepare('SELECT * FROM leaderboards WHERE guild_id = ? ORDER BY id'),
		one: db.prepare('SELECT * FROM leaderboards WHERE id = ?'),
		insert: db.prepare('INSERT INTO leaderboards (guild_id, name, enabled, channel_id, config, created_by, created_at, updated_at) VALUES (@guildId, @name, @enabled, @channelId, @config, @by, @at, @at)'),
		update: db.prepare('UPDATE leaderboards SET name = @name, enabled = @enabled, channel_id = @channelId, config = @config, updated_at = @at WHERE id = @id'),
		posted: db.prepare('UPDATE leaderboards SET posted_channel_id = ?, message_id = ?, error = ?, state = ? WHERE id = ?'),
		state: db.prepare('UPDATE leaderboards SET state = ? WHERE id = ?'),
		remove: db.prepare('DELETE FROM leaderboards WHERE id = ?'),
		open: db.prepare('SELECT * FROM leaderboard_rounds WHERE board_id = ? AND status = \'open\''),
		roundsOf: db.prepare('SELECT * FROM leaderboard_rounds WHERE board_id = ? AND status = \'ended\' ORDER BY starts_at DESC, id DESC LIMIT ?'),
		start: db.prepare('INSERT INTO leaderboard_rounds (board_id, guild_id, starts_at, ends_at, baseline) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING'),
		finish: db.prepare('UPDATE leaderboard_rounds SET status = ?, results = ?, ended_at = ? WHERE id = ? AND status = \'open\''),
		rewards: db.prepare('UPDATE leaderboard_rounds SET rewards = ? WHERE id = ?'),
		tiers: db.prepare('UPDATE leaderboard_rounds SET tiers = ? WHERE id = ?'),
		lastCall: db.prepare('UPDATE leaderboard_rounds SET last_call_at = ? WHERE id = ? AND last_call_at IS NULL'),
		ends: db.prepare('UPDATE leaderboard_rounds SET ends_at = ? WHERE id = ? AND status = \'open\''),
	};
	const toBoard = row => row && ({
		id: row.id, guildId: row.guild_id, name: row.name, enabled: Boolean(row.enabled), channelId: row.channel_id, postedChannelId: row.posted_channel_id, messageId: row.message_id,
		config: normalizeBoardConfig(JSON.parse(row.config)), state: JSON.parse(row.state), error: row.error, createdAt: row.created_at, updatedAt: row.updated_at,
	});
	const toRound = row => row && ({
		id: row.id, startsAt: row.starts_at, endsAt: row.ends_at, baseline: JSON.parse(row.baseline), tiers: JSON.parse(row.tiers), rewards: JSON.parse(row.rewards), results: JSON.parse(row.results), lastCallAt: row.last_call_at, endedAt: row.ended_at,
	});

	const need = (actor, permission) => {
		if (!actor.can(permission)) throw new ForbiddenError(`Permission manquante : ${permission}`);
	};
	async function requireGuild(guildId) {
		if ((await network.find(guildId))?.status !== 'active') throw new ValidationError('Ce serveur ne fait pas partie du réseau.');
	}
	async function boardOrThrow(id) {
		const board = toBoard(await q.one.get(id));
		if (!board) throw new NotFoundError('Classement introuvable.');
		return board;
	}
	const record = (actor, action, board, details = {}) => audit.record({ actorId: actor.id, source: actor.source ?? 'panel', action: `leaderboards.${action}`, guildId: board.guildId, target: String(board.id), details: { classement: board.name, ...details } });

	// One change at a time on a board: the task and the panel must not end a round or post a message twice
	const chains = new Map();
	function locked(id, fn) {
		const run = (chains.get(id) ?? Promise.resolve()).catch(() => null).then(fn);
		chains.set(id, run);
		run.catch(() => null).finally(() => {
			if (chains.get(id) === run) chains.delete(id);
		});
		return run;
	}

	async function windowOf(board, round) {
		const { cycle } = board.config;
		const own = { from: round.startsAt, to: round.endsAt ?? FOREVER, toDay: round.endsAt ? dayOf(round.endsAt) : '9999-12-31', period: 'all' };
		if (cycle === 'once' || cycle === 'custom') return own;
		const whole = roundAt(cycle, round.startsAt, board.config.reset);
		// Started again by hand in the middle of its period
		return whole.from === round.startsAt ? whole : { ...own, partial: true };
	}

	// Ranking of a round, people left out removed, ties kept in their previous order
	async function rank(guildId, config, window, baseline, previous = {}, strict = false) {
		const entries = await metrics.compute({ ...config, partial: window.partial }, { ...window, baseline, now: now(), strict, guildId: config.scope === 'network' ? null : guildId });
		let kept = entries.filter(e => e.value >= config.minScore);
		if (config.who === 'players') {
			const here = config.membersOnly ? new Map((await executor.listMembers(guildId)).filter(m => !m.bot).map(m => [m.id, m])) : null;
			const out = config.excludedRoleIds.length ? new Set(Object.keys(await executor.memberRoleSnapshot(guildId, { roleIds: config.excludedRoleIds }) ?? {})) : new Set();
			kept = kept.filter(e => !out.has(e.key) && (!here || here.has(e.key)));
		}
		kept.sort((a, b) => b.value - a.value || (previous[a.key] ?? FOREVER) - (previous[b.key] ?? FOREVER) || (a.key < b.key ? -1 : 1));
		return kept.map((e, i) => ({ ...e, rank: i + 1, userId: config.who === 'players' && SNOWFLAKE.test(e.key) ? e.key : null }));
	}

	// Name and picture shown for the entries: the server's own for its members
	async function dressed(guildId, config, entries) {
		if (config.who !== 'players') return entries.map(e => ({ ...e, avatar: null }));
		const known = new Map((await executor.listMembers(guildId)).map(m => [m.id, m]));
		return entries.map((e) => {
			const m = known.get(e.key);
			return { ...e, name: m?.nickname ?? m?.globalName ?? m?.username ?? e.name ?? 'Joueur', avatar: m?.avatar ?? null };
		});
	}

	async function unitOf(config) {
		const list = await metrics.resolve(config);
		return list.length === 1 && list[0].weight === 1 ? list[0].unit : 'pts';
	}

	async function view(board, round, entries) {
		const { config, state } = board;
		const list = await metrics.resolve(config);
		const champions = toRound((await q.roundsOf.all(board.id, 1))[0])?.results.filter(r => r.rank === 1) ?? [];
		return {
			id: board.id, name: board.name, cycle: config.cycle, who: config.who, color: config.color, image: config.image, description: config.description, prize: config.prize, winners: config.winners,
			unit: await unitOf(config), metrics: list.map(m => ({ label: m.label, weight: m.weight })), startsAt: round.startsAt, endsAt: round.endsAt, updatedAt: now(), total: entries.length, champions,
			entries: (await dressed(board.guildId, config, entries.slice(0, config.topN))).map(({ key, name, avatar, userId, value, rank: place }) => ({
				key, name, avatar, userId, value, rank: place,
				// Places won or lost since this morning (null: was not there)
				move: state.dayRanks ? (state.dayRanks[key] ? state.dayRanks[key] - place : null) : 0,
			})),
			tiers: config.tiers,
		};
	}

	async function say(board, payload, mentionUserIds = []) {
		const channelId = board.config.announceChannelId ?? board.channelId;
		if (!channelId) return;
		await executor.sendMessage(channelId, { payload: { content: payload.content ?? '', embed: { enabled: true, color: board.config.color, title: payload.title, description: payload.description } }, files: [], mentionUserIds })
			.catch(error => logger.warn(`Ranking #${board.id}: message in ${channelId} failed:`, error.message));
	}
	const nameOf = e => (e.userId ? `<@${e.userId}>` : `**${e.name ?? 'Joueur'}**`);
	const fmt = (value, unit) => `${Number(value).toLocaleString('fr-FR', { maximumFractionDigits: 2 })}${unit ? ` ${unit}` : ''}`;

	async function giveRole(board, userId, roleId, reason) {
		await members.assertGivableRole(ROLE_CHECK, board.guildId, roleId);
		return executor.addRole(board.guildId, userId, roleId, reason);
	}
	const takeRole = (board, userId, roleId, reason) => executor.removeRole(board.guildId, userId, roleId, reason).catch(error => logger.warn(`Ranking #${board.id}: role not taken back:`, error.message));

	// keys: "userId:roleId"
	async function takeAll(board, keys, reason) {
		for (const key of keys) {
			const [userId, roleId] = key.split(':');
			await takeRole(board, userId, roleId, reason);
		}
	}
	// A round dropped before its end leaves no role behind
	const dropTiers = (board, round) => (board.config.tiersTemporary ? takeAll(board, round.tiers, `Classement « ${board.name} »`) : null);

	async function giveTiers(board, round, entries, unit) {
		const { tiers } = board.config;
		if (!tiers.length || board.config.who !== 'players') return;
		const done = new Set(round.tiers);
		const reached = [];
		for (const entry of entries.filter(e => e.userId)) {
			for (const tier of tiers.filter(t => entry.value >= t.score)) {
				const key = `${entry.userId}:${tier.roleId}`;
				if (done.has(key)) continue;
				const outcome = await giveRole(board, entry.userId, tier.roleId, `Palier du classement « ${board.name} »`).catch((error) => {
					logger.warn(`Ranking #${board.id}: tier role not given:`, error.message);
					return 'failed';
				});
				if (outcome === 'failed' || outcome === 'not_member') continue;
				done.add(key);
				reached.push(`${nameOf(entry)} atteint **${fmt(tier.score, unit)}** : <@&${tier.roleId}>`);
			}
		}
		if (done.size === round.tiers.length) return;
		await q.tiers.run(JSON.stringify([...done]), round.id);
		await say(board, { title: `🎯 ${board.name} : palier atteint`, description: reached.slice(0, 20).join('\n') });
	}

	// End of a round: podium, roles handed over from the previous winners, roles of the tiers taken back
	async function finish(board, round, actor = SYSTEM) {
		// Right after a restart the member list is not complete: winners would be missing
		if (board.config.who === 'players' && board.config.membersOnly && now() < round.endsAt + HOUR) {
			const [list, info] = await Promise.all([executor.listMembers(board.guildId), executor.getGuildInfo(board.guildId)]);
			if (list.length < info.memberCount * 0.95) throw new ValidationError('La liste des membres se charge encore : réessaie dans une minute.');
		}
		const window = await windowOf(board, round);
		const entries = await rank(board.guildId, board.config, window, round.baseline, board.state.ranks, true);
		const unit = await unitOf(board.config);
		const results = (await dressed(board.guildId, board.config, entries.slice(0, 25))).map(({ key, name, userId, value, rank: place }) => ({ key, name, userId, value, rank: place }));
		const previous = toRound((await q.roundsOf.all(board.id, 1))[0]);
		if (!(await q.finish.run('ended', JSON.stringify(results), now(), round.id)).changes) return;
		const reason = `Classement « ${board.name} »`;
		const winners = results.slice(0, board.config.winners);
		// No other round after this one
		const over = board.config.cycle === 'once' || Boolean(board.config.untilAt && round.endsAt >= board.config.untilAt);
		const wanted = new Set();
		if (board.config.who === 'players') {
			for (const { place, roleId } of board.config.rewards) {
				const winner = results.find(r => r.rank === place);
				if (winner?.userId) wanted.add(`${winner.userId}:${roleId}`);
			}
			// What was really given last time, whatever the settings became since
			await takeAll(board, (previous?.rewards ?? []).filter(key => !wanted.has(key)), reason);
			for (const key of wanted) {
				const [userId, roleId] = key.split(':');
				await giveRole(board, userId, roleId, reason).catch(error => logger.warn(`Ranking #${board.id}: reward not given:`, error.message));
			}
			await q.rewards.run(JSON.stringify([...wanted]), round.id);
			if (board.config.tiersTemporary && !over) await takeAll(board, round.tiers.filter(key => !wanted.has(key)), reason);
		}
		const titles = winners.length ? (await q.roundsOf.all(board.id, 200)).map(toRound).filter(r => r.results[0]?.key === winners[0].key).length : 0;
		if (board.config.announceResults) {
			const medals = ['🥇', '🥈', '🥉'];
			await say(board, {
				content: board.config.pingWinners ? winners.filter(w => w.userId).map(w => `<@${w.userId}>`).join(' ') : '',
				title: `🏆 ${board.name} : résultats`,
				description: [
					winners.length ? winners.map((w, i) => `${medals[i] ?? `**${i + 1}.**`} ${nameOf(w)} · **${fmt(w.value, unit)}**`).join('\n') : 'Personne n’a marqué de point cette fois.',
					winners.length > 1 && results[1] ? `\nÉcart entre le 1er et le 2e : ${fmt(Math.round((results[0].value - results[1].value) * 100) / 100, unit)}.` : '',
					titles > 1 ? `👑 ${titles}e victoire pour ${nameOf(winners[0])}.` : '',
					winners.length && board.config.prize ? `\n🎁 **À gagner :** ${board.config.prize}` : '',
					!over ? '\nLes compteurs repartent de zéro : à toi de jouer.' : '',
				].filter(Boolean).join('\n'),
			}, board.config.pingWinners ? winners.map(w => w.userId).filter(Boolean) : []);
		}
		await record(actor, 'round_end', board, { gagnants: winners.map(w => `${nameOf(w)} (${fmt(w.value, unit)})`).join(', ') || 'aucun' });
		if (winners.length && board.config.prize) {
			await notify({ type: 'leaderboard', permission: 'leaderboards.manage', guildId: board.guildId, url: '/leaderboards', title: `Classement terminé : ${board.name}`, body: `Lot à remettre : ${board.config.prize}.` })
				.catch(error => logger.warn('Ranking notification failed:', error?.message));
		}
		// The new round starts without the ranks of the old one
		board.state = { hash: board.state.hash };
		await q.state.run(JSON.stringify(board.state), board.id);
		// No next round: the message stays on the final ranking
		if (over) await publish(board, round, entries, { force: true });
	}

	// The open round of a board, started when it is time; null when there is nothing to count (contest to come or over)
	async function currentRound(board) {
		const open = toRound(await q.open.get(board.id));
		if (open) return open;
		const { cycle } = board.config;
		const at = now();
		let start;
		let end = null;
		let partial = false;
		if (cycle === 'once') {
			start = board.config.startsAt ?? board.updatedAt;
			end = board.config.endsAt;
			if (at < start || at >= end) return null;
			// Extended after its end: a new round, from now on
			const last = toRound((await q.roundsOf.all(board.id, 1))[0]);
			if (last && last.startsAt >= start) start = at;
		}
		else {
			const { startsAt, untilAt, resetAt, reset } = board.config;
			if (startsAt && at < startsAt) return null;
			const window = cycle === 'custom' ? customRoundAt(board.config, at) : roundAt(cycle, at, reset);
			start = Math.max(window.from, resetAt ?? 0);
			end = cycle === 'all' ? null : window.to;
			partial = start !== window.from;
			if (untilAt && start >= untilAt) return null;
		}
		const baseline = await metrics.baseline({ ...board.config, partial }, start, at, board.config.scope === 'network' ? null : board.guildId);
		await q.start.run(board.id, board.guildId, start, end, JSON.stringify(baseline));
		return toRound(await q.open.get(board.id));
	}

	async function overtaken(board, entries, unit) {
		const [first] = entries;
		const old = board.state.leader;
		if (!first) return;
		if (old && old !== first.key && board.config.overtake.enabled && now() - (board.state.overtakenAt ?? 0) >= board.config.overtake.waitMinutes * MINUTE) {
			const loser = entries.find(e => e.key === old);
			if (loser) {
				const gap = fmt(Math.round((first.value - loser.value) * 100) / 100, unit);
				const [a, b] = await dressed(board.guildId, board.config, [first, loser]);
				await say(board, { content: board.config.overtake.ping && loser.userId ? `<@${loser.userId}>` : '', title: `🔥 ${board.name} : nouveau n° 1`, description: `${nameOf(a)} passe devant ${nameOf(b)} avec **${fmt(first.value, unit)}**, ${gap} de plus. Qui va répondre ?` }, board.config.overtake.ping && loser.userId ? [loser.userId] : []);
				board.state.overtakenAt = now();
			}
		}
		board.state.leader = first.key;
	}

	// Posts or updates the message; the failure is kept on the board and shown on the panel
	async function publish(board, round, entries, { force = false } = {}) {
		const target = board.enabled ? board.channelId : null;
		const { postedChannelId } = board;
		let { messageId } = board;
		let error = null;
		try {
			if (messageId && postedChannelId !== target) {
				await executor.deleteMessage(postedChannelId, messageId).catch(() => null);
				messageId = null;
			}
			if (target) {
				const shown = await view(board, round, entries);
				const hash = JSON.stringify([shown.name, shown.description, shown.prize, shown.color, shown.image, shown.endsAt, shown.tiers, shown.metrics, shown.total, shown.entries.map(e => [e.key, e.name, e.value, e.move])]);
				if (!messageId || force || hash !== board.state.hash) messageId = await executor.upsertLeaderboard(target, messageId, shown);
				board.state.hash = hash;
			}
		}
		catch (cause) {
			logger.warn(`Ranking #${board.id} not posted:`, cause.message);
			error = `Message non posté : vérifie que le bot peut voir le salon, y écrire et y joindre des images (${cause.message}).`;
		}
		board.postedChannelId = target;
		board.messageId = target ? messageId : null;
		await q.posted.run(board.postedChannelId, board.messageId, error, JSON.stringify(board.state), board.id);
	}

	async function refresh(id, { force = false } = {}) {
		let board = await boardOrThrow(id);
		if (!board.enabled) {
			if (board.messageId) await publish(board, null, []);
			// Paused until after its end: nothing to announce or reward when it comes back
			const stale = toRound(await q.open.get(id));
			if (stale?.endsAt && now() >= stale.endsAt && (await q.finish.run('cancelled', '[]', now(), stale.id)).changes) await dropTiers(board, stale);
			return;
		}
		let round = await currentRound(board);
		// Never so long that the next round would be over before it opens
		const settle = round?.endsAt ? Math.min(board.config.settleMinutes * MINUTE, (round.endsAt - round.startsAt) / 2) : 0;
		if (round?.endsAt && now() >= round.endsAt + settle) {
			await finish(board, round);
			board = await boardOrThrow(id);
			round = await currentRound(board);
			force = true;
		}
		// Over, its last figures on their way
		if (!round || (round.endsAt && now() >= round.endsAt)) return;
		if (!force && now() - (board.state.refreshedAt ?? 0) < board.config.refreshMinutes * MINUTE - 5000) return;
		const entries = await rank(board.guildId, board.config, await windowOf(board, round), round.baseline, board.state.ranks);
		const unit = await unitOf(board.config);
		await overtaken(board, entries, unit);
		const today = dayOf(now() - MORNING);
		if (board.state.day !== today) Object.assign(board.state, { day: today, dayRanks: board.state.ranks ?? null });
		board.state.ranks = Object.fromEntries(entries.slice(0, 200).map(e => [e.key, e.rank]));
		board.state.refreshedAt = now();
		await publish(board, round, entries, { force });
		await giveTiers(board, round, entries, unit);
		const { lastCallHours } = board.config;
		if (lastCallHours && round.endsAt && !round.lastCallAt && round.endsAt - now() <= lastCallHours * HOUR && round.endsAt - round.startsAt > lastCallHours * HOUR && (await q.lastCall.run(now(), round.id)).changes) {
			const [first, second] = await dressed(board.guildId, board.config, entries.slice(0, 2));
			await say(board, {
				title: `⏳ ${board.name} : dernière ligne droite`,
				description: [`Fin <t:${Math.round(round.endsAt / 1000)}:R>.`, first ? `${nameOf(first)} est en tête avec **${fmt(first.value, unit)}**${second ? `, ${nameOf(second)} suit à ${fmt(Math.round((first.value - second.value) * 100) / 100, unit)}` : ''}.` : 'La première place est libre.', board.config.prize ? `🎁 ${board.config.prize}` : ''].filter(Boolean).join('\n'),
			});
		}
	}

	async function check(actor, guildId, config, previous = null) {
		const known = new Map((await metrics.catalog()).map(m => [m.key, m]));
		const had = new Set(previous?.metrics.map(m => m.key) ?? []);
		for (const { key } of config.metrics) {
			const metric = known.get(key);
			if (!metric) throw new ValidationError(`Donnée inconnue ou absente du jeu : ${key}.`);
			if (!metric.who.includes(config.who)) throw new ValidationError(`« ${metric.label} » n’existe pas pour ${config.who === 'gangs' ? 'les groupes' : config.who === 'jobs' ? 'les entreprises' : 'les joueurs'}.`);
			// Data of the game made public by a ranking: only by someone who may see it
			if (had.has(key)) continue;
			if (isGameMetric(key)) need(actor, 'fivemdata.view');
			if (metric.money) need(actor, 'fivemdata.economy');
		}
		for (const roleId of [...config.rewards, ...config.tiers].map(r => r.roleId)) await members.assertGivableRole(ROLE_CHECK, guildId, roleId);
		if (config.announceChannelId && !await executor.getTextChannel(guildId, config.announceChannelId)) throw new ValidationError('Le bot ne peut pas écrire dans le salon des annonces.');
	}

	const publicBoard = async (board) => {
		const round = toRound(await q.open.get(board.id));
		return { ...board, state: undefined, rhythm: rhythmLabel(board.config), unit: await unitOf(board.config), round: round && { startsAt: round.startsAt, endsAt: round.endsAt } };
	};

	// What a change of these settings makes wrong: the totals noted at the start no longer match
	const counting = c => JSON.stringify([c.who, c.metrics.map(m => m.key).sort(), c.cycle, c.scope, c.startsAt, c.reset, c.every]);

	const service = {
		async catalog(actor) {
			need(actor, 'leaderboards.view');
			return (await metrics.catalog()).map(({ key, label, unit, group, how, best = false, money = false, who, empty = [] }) => ({ key, label, unit, group, how, best, money, who, empty }));
		},

		async companies(actor) {
			need(actor, 'leaderboards.view');
			return metrics.companies();
		},

		async list(actor, guildId) {
			need(actor, 'leaderboards.view');
			return Promise.all((await q.ofGuild.all(guildId)).map(toBoard).map(publicBoard));
		},

		async save(actor, guildId, input = {}) {
			need(actor, 'leaderboards.manage');
			await requireGuild(guildId);
			const previous = input.id ? await boardOrThrow(input.id) : null;
			if (previous && previous.guildId !== guildId) throw new NotFoundError('Classement introuvable.');
			const config = normalizeBoardConfig(input.config);
			const name = text(input.name, 80);
			if (!name) throw new ValidationError('Donne un nom au classement.');
			const enabled = input.enabled !== false;
			const channelId = idOf(input.channelId);
			if (enabled && !channelId) throw new ValidationError('Choisis le salon du classement.');
			if (channelId && !await executor.getTextChannel(guildId, channelId)) throw new ValidationError('Le bot ne peut pas écrire dans ce salon.');
			if (config.cycle === 'once' && enabled && config.endsAt <= now() && config.endsAt !== previous?.config.endsAt) throw new ValidationError('La fin du concours doit être dans le futur.');
			if (enabled && config.untilAt && config.untilAt <= now() && config.untilAt !== previous?.config.untilAt) throw new ValidationError('La date d’arrêt doit être dans le futur.');
			if (config.cycle === 'custom' && !config.startsAt) config.startsAt = Math.floor(now() / MINUTE) * MINUTE;
			config.resetAt = config.cycle === 'once' ? null : previous?.config.resetAt ?? null;
			await check(actor, guildId, config, previous?.config);
			if (!previous && (await q.ofGuild.all(guildId)).length >= MAX_BOARDS) throw new ValidationError(`${MAX_BOARDS} classements au maximum par serveur.`);
			const row = { name, enabled: enabled ? 1 : 0, channelId, config: JSON.stringify(config), at: now() };
			let id = previous?.id;
			const apply = async () => {
				if (!previous) {
					id = Number((await q.insert.run({ ...row, guildId, by: actor.id })).lastInsertRowid);
				}
				else {
					await q.update.run({ ...row, id });
					const round = toRound(await q.open.get(id));
					if (round && counting(previous.config) !== counting(config)) {
						await dropTiers(previous, round);
						await db.prepare('DELETE FROM leaderboard_rounds WHERE id = ?').run(round.id);
						await q.state.run('{}', id);
					}
					else if (round && config.cycle === 'once') {
						await q.ends.run(config.endsAt, round.id);
					}
				}
				if (previous) await refresh(id, { force: true });
				else await locked(id, () => refresh(id, { force: true }));
			};
			if (previous) await locked(id, apply);
			else await apply();
			const board = await boardOrThrow(id);
			await record(actor, previous ? 'update' : 'create', board, { rythme: rhythmLabel(config) });
			return publicBoard(board);
		},

		async remove(actor, id) {
			need(actor, 'leaderboards.manage');
			await locked(id, async () => {
				const board = await boardOrThrow(id);
				if (board.messageId) await executor.deleteMessage(board.postedChannelId, board.messageId).catch(() => null);
				const open = toRound(await q.open.get(id));
				if (open) await dropTiers(board, open);
				// The role of a place is worn until the next result, and there will be none. The winners of a contest keep theirs
				const [last] = (await q.roundsOf.all(id, 1)).map(toRound);
				if (last && board.config.cycle !== 'once') await takeAll(board, last.rewards, `Classement « ${board.name} » supprimé`);
				await q.remove.run(id);
				await record(actor, 'delete', board);
			});
		},

		async refreshNow(actor, id) {
			need(actor, 'leaderboards.manage');
			await locked(id, () => refresh(id, { force: true }));
			return publicBoard(await boardOrThrow(id));
		},

		// The round ends now: results, rewards, and for the recurring rankings a new one at once, until their usual end
		async endNow(actor, id) {
			need(actor, 'leaderboards.manage');
			await locked(id, async () => {
				const board = await boardOrThrow(id);
				const round = toRound(await q.open.get(id));
				if (!round) throw new ValidationError('Aucune manche en cours.');
				const contest = board.config.cycle === 'once';
				if (!contest && !board.enabled) throw new ValidationError('Remets d’abord le classement en ligne.');
				round.endsAt = now();
				await finish(board, round, actor);
				await q.update.run({ id, name: board.name, enabled: board.enabled ? 1 : 0, channelId: board.channelId, config: JSON.stringify({ ...board.config, ...(contest ? { endsAt: round.endsAt } : { resetAt: round.endsAt }) }), at: now() });
				if (!contest) await refresh(id, { force: true });
			});
			return publicBoard(await boardOrThrow(id));
		},

		// Ranking with settings not saved yet, over the current week (or as it stands for a total)
		async preview(actor, guildId, input) {
			need(actor, 'leaderboards.manage');
			await requireGuild(guildId);
			const config = normalizeBoardConfig({ ...input, endsAt: input?.endsAt || FOREVER });
			await check(actor, guildId, config);
			const chosen = await metrics.resolve(config);
			const readable = cycle => !chosen.some(m => needsBaseline(m, cycle));
			const asked = config.cycle === 'month' || config.cycle === 'all' ? config.cycle : 'week';
			const cycle = [asked, 'week'].find(readable) ?? 'all';
			const entries = await rank(guildId, { ...config, cycle, reset: GAME_RESET }, roundAt(cycle, now()), {});
			return { cycle, unit: await unitOf(config), total: entries.length, entries: await dressed(guildId, config, entries.slice(0, 10)) };
		},

		// Everyone's place now, and the past rounds
		async standings(actor, id) {
			need(actor, 'leaderboards.view');
			const board = await boardOrThrow(id);
			const round = toRound(await q.open.get(id));
			const entries = round ? await rank(board.guildId, board.config, await windowOf(board, round), round.baseline, board.state.ranks) : [];
			const history = (await q.roundsOf.all(id, 20)).map(toRound).map(({ startsAt, endsAt, endedAt, results }) => ({ startsAt, endsAt, endedAt, results: results.slice(0, 10) }));
			return { unit: await unitOf(board.config), total: entries.length, entries: await dressed(board.guildId, board.config, entries.slice(0, 100)), history };
		},

		// For the buttons and /classement: no permission, only the boards online
		async boards(guildId) {
			return (await q.ofGuild.all(guildId)).map(toBoard).filter(b => b.enabled).map(b => ({ id: b.id, name: b.name, who: b.config.who }));
		},

		async top(guildId, id, { page = 0, size = 15 } = {}) {
			const board = await boardOrThrow(id);
			if (board.guildId !== guildId || !board.enabled) throw new NotFoundError('Classement introuvable.');
			const round = toRound(await q.open.get(id));
			const entries = round ? await rank(guildId, board.config, await windowOf(board, round), round.baseline, board.state.ranks) : [];
			const pages = Math.max(1, Math.ceil(entries.length / size));
			const current = Math.min(Math.max(0, page), pages - 1);
			return { id, name: board.name, color: board.config.color, unit: await unitOf(board.config), endsAt: round?.endsAt ?? null, page: current, pages, total: entries.length, entries: await dressed(guildId, board.config, entries.slice(current * size, (current + 1) * size)) };
		},

		// Place of a member: who is just ahead, who is just behind, next tier
		async placeOf(guildId, id, userId) {
			const board = await boardOrThrow(id);
			if (board.guildId !== guildId || !board.enabled) throw new NotFoundError('Classement introuvable.');
			const round = toRound(await q.open.get(id));
			const base = { id, name: board.name, who: board.config.who, unit: await unitOf(board.config), endsAt: round?.endsAt ?? null, prize: board.config.prize };
			if (!round || board.config.who !== 'players') return { ...base, me: null, total: 0 };
			const entries = await rank(guildId, board.config, await windowOf(board, round), round.baseline, board.state.ranks);
			const i = entries.findIndex(e => e.userId === userId);
			const around = await dressed(guildId, board.config, [entries[i - 1], entries[i], entries[i + 1]].map(e => e ?? { key: '' }));
			const wins = (await q.roundsOf.all(id, 200)).map(toRound).filter(r => r.results[0]?.userId === userId).length;
			const labels = new Map((await metrics.resolve(board.config)).map(m => [m.key, m]));
			return {
				...base, total: entries.length, wins,
				last: entries.at(-1)?.value ?? null,
				ahead: i > 0 ? around[0] : null, me: i >= 0 ? around[1] : null, behind: i >= 0 && entries[i + 1] ? around[2] : null,
				parts: i >= 0 && labels.size > 1 ? Object.entries(entries[i].parts).map(([key, value]) => ({ label: labels.get(key)?.label ?? key, unit: labels.get(key)?.unit ?? '', value })) : [],
				nextTier: board.config.tiers.find(t => t.score > (entries[i]?.value ?? 0)) ?? null,
			};
		},

		async tick() {
			for (const { id } of await q.all.all()) {
				await locked(id, () => refresh(id)).catch(error => logger.warn(`Ranking #${id} failed:`, error.message));
			}
		},
	};
	return service;
}
