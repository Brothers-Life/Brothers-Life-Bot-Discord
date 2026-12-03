import { definePermission } from './permissions.js';
import { ForbiddenError, NotFoundError, ValidationError } from './errors.js';
import { zonedParts, zonedTime } from './recurrence.js';

definePermission('invites.view', { label: 'Voir le classement des invitations', category: 'Invitations' });
definePermission('invites.manage', { label: 'Régler le classement des invitations et lancer des concours', category: 'Invitations' });

const SNOWFLAKE = /^\d{17,20}$/;
const TZ = 'Europe/Paris';
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const FOREVER = Number.MAX_SAFE_INTEGER;
const DISCORD_EPOCH = 1420070400000;
const SYSTEM = Object.freeze({ id: 'invites', source: 'system' });
const MEDALS = ['🥇', '🥈', '🥉'];

// Why an arrival does not count (shown to the inviter and to the staff)
export const INVITE_REASONS = Object.freeze({
	unknown: 'inviteur inconnu',
	self: 'c’est son propre lien',
	bot: 'c’est un bot',
	rejoin: 'ancien membre revenu',
	young: 'compte Discord trop récent',
	left: 'a quitté le serveur',
	short: 'parti trop vite',
	pending: 'pas encore là depuis assez longtemps',
});

// The creation date of a Discord account is written in its ID
export const accountCreatedAt = id => Number(BigInt(id) >> 22n) + DISCORD_EPOCH;

const int = (value, min, max, fallback) => {
	const n = Math.round(Number(value));
	return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const channelOf = value => (SNOWFLAKE.test(String(value ?? '')) ? String(value) : null);

export function normalizeInviteConfig(input = {}) {
	const rules = input?.rules ?? {};
	const monthly = input?.monthly ?? {};
	return {
		enabled: input?.enabled === true,
		// Where the personal links lead (null: the bot finds a channel)
		channelId: channelOf(input?.channelId),
		announceChannelId: channelOf(input?.announceChannelId),
		rules: {
			mustStay: rules.mustStay !== false,
			minAccountAgeDays: int(rules.minAccountAgeDays, 0, 365, 7),
			minStayHours: int(rules.minStayHours, 0, 720, 0),
			ignoreRejoins: rules.ignoreRejoins !== false,
			ignoreBots: rules.ignoreBots !== false,
			// An invited member who also played on the FiveM server for that long is worth two points
			playBonus: { enabled: rules.playBonus?.enabled === true, minutes: int(rules.playBonus?.minutes, 1, 6000, 60) },
		},
		// Members holding one of these roles are left out of the ranking (staff…)
		excludedRoleIds: [...new Set((Array.isArray(input?.excludedRoleIds) ? input.excludedRoleIds : []).filter(id => SNOWFLAKE.test(id)))].slice(0, 25),
		monthly: {
			announce: monthly.announce === true,
			winners: int(monthly.winners, 1, 10, 1),
			prize: String(monthly.prize ?? '').trim().slice(0, 200),
		},
	};
}

// null when the arrival counts for its inviter at the moment `at`, else a key of INVITE_REASONS
export function judgeJoin(join, rules, at) {
	if (!join.inviterId) return 'unknown';
	if (join.inviterId === join.userId) return 'self';
	if (rules.ignoreBots && join.bot) return 'bot';
	if (rules.ignoreRejoins && join.rejoin) return 'rejoin';
	if (rules.minAccountAgeDays && join.joinedAt - accountCreatedAt(join.userId) < rules.minAccountAgeDays * DAY) return 'young';
	const left = join.leftAt !== null && join.leftAt <= at;
	if (rules.mustStay && left) return 'left';
	if (rules.minStayHours && (left ? join.leftAt : at) - join.joinedAt < rules.minStayHours * HOUR) return left ? 'short' : 'pending';
	return null;
}

// Ranking of the inviters: one point per different member invited, two when that member is in `doubled`
// (played enough on the FiveM server). Ties: the first to reach the score wins.
export function rankInviters(joins, rules, at, excluded = new Set(), doubled = new Set()) {
	const byInviter = new Map();
	for (const join of joins) {
		if (!join.inviterId || excluded.has(join.inviterId)) continue;
		if (!byInviter.has(join.inviterId)) byInviter.set(join.inviterId, { valid: new Map(), pending: new Set(), rejected: new Set() });
		const entry = byInviter.get(join.inviterId);
		const reason = judgeJoin(join, rules, at);
		if (!reason) entry.valid.set(join.userId, join.joinedAt);
		else if (reason === 'pending') entry.pending.add(join.userId);
		else entry.rejected.add(join.userId);
	}
	const entries = [...byInviter].map(([userId, e]) => {
		const pending = [...e.pending].filter(id => !e.valid.has(id));
		return {
			userId,
			count: e.valid.size + [...e.valid.keys()].filter(id => doubled.has(id)).length,
			people: e.valid.size,
			doubled: [...e.valid.keys()].filter(id => doubled.has(id)).length,
			pending: pending.length,
			rejected: [...e.rejected].filter(id => !e.valid.has(id) && !e.pending.has(id)).length,
			lastAt: Math.max(0, ...e.valid.values()),
		};
	});
	entries.sort((a, b) => b.count - a.count || a.lastAt - b.lastAt || (a.userId < b.userId ? -1 : 1));
	return entries.map((e, i) => ({ ...e, rank: e.count ? i + 1 : null }));
}

function monthBounds(year, month) {
	const from = zonedTime(year, month, 1, 0, 0, TZ);
	const to = month === 12 ? zonedTime(year + 1, 1, 1, 0, 0, TZ) : zonedTime(year, month + 1, 1, 0, 0, TZ);
	const label = new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric', timeZone: TZ }).format(new Date(from + 12 * HOUR));
	return { from, to, key: `${year}-${String(month).padStart(2, '0')}`, label };
}
export function monthWindow(at) {
	const p = zonedParts(at, TZ);
	return monthBounds(p.year, p.month);
}

const plural = n => `**${n}** point${n > 1 ? 's' : ''}`;
const podium = winners => winners.map((w, i) => `${MEDALS[i] ?? `**${i + 1}.**`} <@${w.userId}> : ${plural(w.count)}`).join('\n');

// Invitation ranking of a server: who invited whom (personal links included), rules deciding which arrivals
// count, three rankings (since the last reset, this month, the running contest) and their winners.
// `playSeconds(discordIds)`: seconds played on the FiveM server by each of these Discord accounts ({ id: seconds })
export function createInvites({ db, network, audit, executor, settings, playSeconds = async () => ({}), notify = async () => undefined, logger = console, now = Date.now }) {
	const JOIN = 'id, user_id AS "userId", inviter_id AS "inviterId", code, bot, rejoin, joined_at AS "joinedAt", left_at AS "leftAt"';
	const q = {
		link: db.prepare('SELECT * FROM invite_links WHERE guild_id = ? AND user_id = ?'),
		linkOwner: db.prepare('SELECT user_id AS "userId" FROM invite_links WHERE guild_id = ? AND code = ?'),
		insertLink: db.prepare('INSERT INTO invite_links (guild_id, user_id, code, channel_id, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (guild_id, user_id) DO NOTHING'),
		replaceLink: db.prepare('UPDATE invite_links SET code = ?, channel_id = ?, created_at = ? WHERE id = ?'),
		seen: db.prepare('SELECT id FROM invite_joins WHERE guild_id = ? AND user_id = ? LIMIT 1'),
		leftBefore: db.prepare('SELECT id FROM events WHERE type = \'member_leave\' AND guild_id = ? AND user_id = ? LIMIT 1'),
		insertJoin: db.prepare('INSERT INTO invite_joins (guild_id, user_id, inviter_id, code, bot, rejoin, joined_at) VALUES (?, ?, ?, ?, ?, ?, ?)'),
		leave: db.prepare('UPDATE invite_joins SET left_at = ? WHERE guild_id = ? AND user_id = ? AND left_at IS NULL'),
		window: db.prepare(`SELECT ${JOIN} FROM invite_joins WHERE guild_id = ? AND joined_at >= ? AND joined_at < ? ORDER BY joined_at, id`),
		present: db.prepare('SELECT DISTINCT user_id AS "userId" FROM invite_joins WHERE guild_id = ? AND left_at IS NULL'),
		contest: db.prepare('SELECT * FROM invite_contests WHERE id = ?'),
		openContest: db.prepare('SELECT * FROM invite_contests WHERE guild_id = ? AND kind = \'contest\' AND status = \'open\''),
		contests: db.prepare('SELECT * FROM invite_contests WHERE guild_id = ? ORDER BY created_at DESC, id DESC LIMIT 30'),
		due: db.prepare('SELECT * FROM invite_contests WHERE kind = \'contest\' AND status = \'open\' AND ends_at <= ? ORDER BY id'),
		starting: db.prepare('SELECT * FROM invite_contests WHERE kind = \'contest\' AND status = \'open\' AND announced_at IS NULL AND starts_at <= ? ORDER BY id'),
		insertContest: db.prepare(`
			INSERT INTO invite_contests (guild_id, kind, name, prize, starts_at, ends_at, winners_count, channel_id, created_by, created_at)
			VALUES (@guildId, 'contest', @name, @prize, @startsAt, @endsAt, @winnersCount, @channelId, @createdBy, @at)
		`),
		updateContest: db.prepare(`
			UPDATE invite_contests SET name = @name, prize = @prize, starts_at = @startsAt, ends_at = @endsAt, winners_count = @winnersCount, channel_id = @channelId
			WHERE id = @id AND status = 'open'
		`),
		// Conditional: two ends at the same time (panel and task) announce the winners once
		end: db.prepare('UPDATE invite_contests SET status = \'ended\', results = ?, ended_at = ?, ends_at = LEAST(ends_at, ?) WHERE id = ? AND status = \'open\''),
		cancel: db.prepare('UPDATE invite_contests SET status = \'cancelled\', ended_at = ? WHERE id = ? AND status = \'open\''),
		started: db.prepare('UPDATE invite_contests SET announced_at = ? WHERE id = ? AND announced_at IS NULL'),
		insertMonth: db.prepare(`
			INSERT INTO invite_contests (guild_id, kind, name, prize, starts_at, ends_at, winners_count, channel_id, status, results, created_at, ended_at)
			VALUES (@guildId, 'month', @name, @prize, @from, @to, @winners, @channelId, 'ended', @results, @at, @at)
			ON CONFLICT DO NOTHING
		`),
	};

	const toJoin = row => ({ ...row, bot: Boolean(row.bot), rejoin: Boolean(row.rejoin), leftAt: row.leftAt ?? null });
	const toContest = row => row && ({
		id: row.id, guildId: row.guild_id, kind: row.kind, name: row.name, prize: row.prize, startsAt: row.starts_at, endsAt: row.ends_at,
		winnersCount: row.winners_count, channelId: row.channel_id, results: JSON.parse(row.results), createdBy: row.created_by, createdAt: row.created_at, endedAt: row.ended_at,
		// scheduled → running → ended | cancelled
		state: row.status !== 'open' ? row.status : now() < row.starts_at ? 'scheduled' : 'running',
	});

	const need = (actor) => {
		if (!actor.can('invites.manage')) throw new ForbiddenError('Permission manquante : invites.manage');
	};
	async function needGuild(guildId) {
		if ((await network.find(guildId))?.status !== 'active') throw new ValidationError('Ce serveur ne fait pas partie du réseau.');
	}
	const configOf = async guildId => normalizeInviteConfig(await settings.get(`invites.config:${guildId}`, {}));
	const stateOf = async guildId => ({ resetAt: 0, month: null, reconciledAt: 0, ...await settings.get(`invites.state:${guildId}`, {}) });
	const saveState = async (guildId, patch) => settings.set(`invites.state:${guildId}`, { ...await stateOf(guildId), ...patch });

	async function excludedOf(guildId, cfg) {
		if (!cfg.excludedRoleIds.length) return new Set();
		const holders = await executor.memberRoleSnapshot(guildId, { roleIds: cfg.excludedRoleIds }).catch(() => ({}));
		return new Set(Object.keys(holders ?? {}));
	}

	// Period of a ranking: `at` is the moment the rules are judged at (the end, once a period is over)
	async function windowOf(guildId, kind) {
		if (kind === 'month') {
			const month = monthWindow(now());
			return { from: month.from, to: month.to, at: now(), label: month.label };
		}
		if (kind === 'contest') {
			const contest = toContest(await q.openContest.get(guildId));
			return contest && { from: contest.startsAt, to: contest.endsAt, at: Math.min(now(), contest.endsAt), contest };
		}
		return { from: (await stateOf(guildId)).resetAt, to: FOREVER, at: now() };
	}

	// Invited members who played long enough on the FiveM server (empty when the bonus is off or the game data is missing)
	async function doubledOf(joins, cfg) {
		const bonus = cfg.rules.playBonus;
		const ids = [...new Set(joins.filter(j => j.inviterId).map(j => j.userId))];
		if (!bonus.enabled || !ids.length) return new Set();
		const played = await playSeconds(ids).catch((error) => {
			logger.warn('Invitation ranking: play time unavailable:', error.message);
			return {};
		});
		return new Set(ids.filter(id => Number(played?.[id] ?? 0) >= bonus.minutes * 60));
	}

	async function compute(guildId, { from, to, at }, cfg) {
		const joins = (await q.window.all(guildId, from, to)).map(toJoin);
		return rankInviters(joins, cfg.rules, at, await excludedOf(guildId, cfg), await doubledOf(joins, cfg));
	}

	async function getContest(id) {
		const contest = toContest(await q.contest.get(id));
		if (!contest || contest.kind !== 'contest') throw new NotFoundError('Concours introuvable.');
		return contest;
	}

	async function normalizeContest(guildId, input, previous = null) {
		const name = String(input?.name ?? '').trim().slice(0, 80);
		if (!name) throw new ValidationError('Donne un nom au concours.');
		const prize = String(input?.prize ?? '').trim().slice(0, 200);
		if (!prize) throw new ValidationError('Indique le lot à gagner.');
		const startsAt = Number.isFinite(Number(input?.startsAt)) && Number(input.startsAt) > 0 ? Math.round(Number(input.startsAt)) : previous?.startsAt ?? now();
		const endsAt = Math.round(Number(input?.endsAt));
		if (!Number.isFinite(endsAt) || endsAt <= startsAt) throw new ValidationError('La fin du concours doit être après son début.');
		if (endsAt <= now()) throw new ValidationError('La fin du concours doit être dans le futur.');
		const channelId = channelOf(input?.channelId);
		if (channelId && !await executor.getTextChannel(guildId, channelId)) throw new ValidationError('Le salon d’annonce n’est pas sur ce serveur.');
		return { name, prize, startsAt, endsAt, winnersCount: int(input?.winnersCount, 1, 10, 1), channelId };
	}

	async function post(channelId, { title, description, mentions = [] }) {
		if (!channelId) return false;
		try {
			await executor.sendMessage(channelId, {
				payload: { content: mentions.map(id => `<@${id}>`).join(' '), embed: { enabled: true, title, description, color: '#ff9628' } },
				files: [],
				mentionUserIds: mentions,
			});
			return true;
		}
		catch (error) {
			logger.warn(`Invitation ranking: message in ${channelId} failed:`, error.message);
			return false;
		}
	}

	const resultText = (winners, prize) => [
		winners.length ? podium(winners) : 'Personne n’a invité de membre qui compte cette fois-ci.',
		prize && winners.length ? `\n🎁 **Lot :** ${prize}\nLe staff contacte ${winners.length > 1 ? 'les gagnants' : 'le gagnant'} pour la remise.` : '',
	].filter(Boolean).join('\n');

	async function announceStart(contest) {
		// Claimed first: the panel and the task never announce the same start twice
		if (!(await q.started.run(now(), contest.id)).changes) return;
		const cfg = await configOf(contest.guildId);
		const end = Math.round(contest.endsAt / 1000);
		await post(contest.channelId ?? cfg.announceChannelId, {
			title: `🏆 Concours d’invitations : ${contest.name}`,
			description: [
				`Invite un maximum de membres avant le <t:${end}:f> (<t:${end}:R>).`,
				`🎁 **À gagner :** ${contest.prize}`,
				contest.winnersCount > 1 ? `👥 ${contest.winnersCount} gagnants` : '',
				'\nCrée ton lien perso avec `/invitation creer`, suis le classement avec `/invitation top`.',
			].filter(Boolean).join('\n'),
		});
	}

	async function finish(contest, actor = SYSTEM) {
		const at = Math.min(now(), contest.endsAt);
		const cfg = await configOf(contest.guildId);
		const entries = (await compute(contest.guildId, { from: contest.startsAt, to: at + 1, at }, cfg)).filter(e => e.count > 0);
		const results = entries.slice(0, 10).map(({ userId, count }) => ({ userId, count }));
		if (!(await q.end.run(JSON.stringify(results), now(), at, contest.id)).changes) throw new ValidationError('Ce concours est déjà terminé.');
		const winners = results.slice(0, contest.winnersCount);
		await post(contest.channelId ?? cfg.announceChannelId, {
			title: `🏆 Concours « ${contest.name} » terminé`,
			description: resultText(winners, contest.prize),
			mentions: winners.map(w => w.userId),
		});
		await audit.record({ actorId: actor.id, source: actor.source ?? 'panel', action: 'referrals.contest_end', guildId: contest.guildId, target: String(contest.id), details: { concours: contest.name, lot: contest.prize, gagnants: winners.length ? winners.map(w => `<@${w.userId}> (${w.count})`).join(', ') : 'aucun' } });
		await notify({
			type: 'invite_contest', permission: 'invites.manage', guildId: contest.guildId, url: '/invites',
			title: `Concours d’invitations terminé : ${contest.name}`,
			body: winners.length ? `${winners.length} gagnant${winners.length > 1 ? 's' : ''} : lot à remettre (${contest.prize}).` : 'Aucun gagnant.',
		}).catch(error => logger.warn('Invitation contest notification failed:', error?.message));
		return toContest(await q.contest.get(contest.id));
	}

	// The 1st of the month: the winners of the month that just ended
	async function closeMonth(guildId, cfg, key) {
		const [year, month] = key.split('-').map(Number);
		if (!year || !month) return;
		const bounds = monthBounds(year, month);
		const entries = (await compute(guildId, { from: bounds.from, to: bounds.to, at: bounds.to }, cfg)).filter(e => e.count > 0);
		const results = entries.slice(0, 10).map(({ userId, count }) => ({ userId, count }));
		const name = `Classement de ${bounds.label}`;
		const inserted = await q.insertMonth.run({ guildId, name, prize: cfg.monthly.prize, from: bounds.from, to: bounds.to, winners: cfg.monthly.winners, channelId: cfg.announceChannelId, results: JSON.stringify(results), at: now() });
		if (!inserted.changes) return;
		const winners = results.slice(0, cfg.monthly.winners);
		await post(cfg.announceChannelId, { title: `🏆 Invitations : ${name.toLowerCase()}`, description: resultText(winners, cfg.monthly.prize), mentions: winners.map(w => w.userId) });
		await audit.record({ actorId: SYSTEM.id, source: 'system', action: 'referrals.month', guildId, details: { mois: bounds.label, gagnants: winners.length ? winners.map(w => `<@${w.userId}> (${w.count})`).join(', ') : 'aucun' } });
		if (winners.length) {
			await notify({ type: 'invite_contest', permission: 'invites.manage', guildId, url: '/invites', title: `Invitations : gagnant${winners.length > 1 ? 's' : ''} de ${bounds.label}`, body: cfg.monthly.prize ? `Lot à remettre : ${cfg.monthly.prize}.` : null })
				.catch(error => logger.warn('Invitation month notification failed:', error?.message));
		}
	}

	// Departures missed while the bot was offline. Skipped unless the whole member list is known:
	// a partial list would wrongly mark everybody else as gone.
	async function reconcile(guildId) {
		const members = await executor.listMembers(guildId);
		const info = await executor.getGuildInfo(guildId);
		if (!members.length || !info?.memberCount || members.length < info.memberCount * 0.95) return;
		const here = new Set(members.map(m => m.id));
		for (const { userId } of await q.present.all(guildId)) {
			if (!here.has(userId)) await q.leave.run(now(), guildId, userId);
		}
	}

	const service = {
		config: configOf,

		async saveConfig(actor, guildId, input) {
			need(actor);
			await needGuild(guildId);
			const cfg = normalizeInviteConfig(input);
			for (const channelId of [cfg.channelId, cfg.announceChannelId]) {
				if (channelId && !await executor.getTextChannel(guildId, channelId)) throw new ValidationError('Un des salons choisis n’est pas sur ce serveur.');
			}
			const previous = await configOf(guildId);
			await settings.set(`invites.config:${guildId}`, cfg);
			// Turned on: the month already running is not announced as if it had been played
			if (cfg.enabled && !previous.enabled) await saveState(guildId, { month: monthWindow(now()).key });
			await audit.record({ actorId: actor.id, source: actor.source ?? 'panel', action: 'referrals.config', guildId, details: { classement: cfg.enabled ? 'activé' : 'désactivé' } });
			return cfg;
		},

		// The ranking "since always" starts again from now; arrivals are kept (month and contest unchanged)
		async reset(actor, guildId) {
			need(actor);
			await needGuild(guildId);
			await saveState(guildId, { resetAt: now() });
			await audit.record({ actorId: actor.id, source: actor.source ?? 'panel', action: 'referrals.reset', guildId, details: {} });
		},

		// Personal permanent link of a member (the same one is given back as long as Discord still knows it)
		async createLink(guildId, userId) {
			const cfg = await configOf(guildId);
			if (!cfg.enabled) throw new ValidationError('Le classement des invitations n’est pas activé sur ce serveur.');
			const existing = await q.link.get(guildId, userId);
			if (existing && await executor.resolveInvite(existing.code) === guildId) return { code: existing.code, url: `https://discord.gg/${existing.code}`, created: false };
			let invite;
			try {
				invite = await executor.createInvite(guildId, cfg.channelId, { unique: true });
			}
			catch (error) {
				throw new ValidationError(`Le bot n’a pas pu créer ton invitation : ${error.message}.`);
			}
			if (existing) await q.replaceLink.run(invite.code, invite.channelId ?? null, now(), existing.id);
			else await q.insertLink.run(guildId, userId, invite.code, invite.channelId ?? null, now());
			// Two requests at once: the link kept in the table is the one given
			const link = await q.link.get(guildId, userId);
			return { code: link.code, url: `https://discord.gg/${link.code}`, created: true };
		},

		// Member a personal link was made for (null: not a personal link)
		async ownerOf(guildId, code) {
			return (await q.linkOwner.get(guildId, code))?.userId ?? null;
		},

		// Called for every arrival, ranking on or off (turning it on later starts with the history)
		async recordJoin({ guildId, userId, code = null, inviterId = null, bot = false, vanity = false }) {
			const owner = code && !vanity ? await q.linkOwner.get(guildId, code) : null;
			const rejoin = Boolean(await q.seen.get(guildId, userId)) || Boolean(await q.leftBefore.get(guildId, userId));
			// A departure the bot missed
			await q.leave.run(now(), guildId, userId);
			await q.insertJoin.run(guildId, userId, owner?.userId ?? inviterId ?? null, code, bot ? 1 : 0, rejoin ? 1 : 0, now());
		},

		async recordLeave(guildId, userId) {
			await q.leave.run(now(), guildId, userId);
		},

		// kind: 'all' (since the last reset), 'month', 'contest' (null when no contest is open)
		async board(guildId, kind = 'all') {
			const window = await windowOf(guildId, kind);
			if (!window) return null;
			const entries = await compute(guildId, window, await configOf(guildId));
			return { kind, from: window.from, to: window.to === FOREVER ? null : window.to, label: window.label ?? null, contest: window.contest ?? null, entries };
		},

		// What a member sees with /invitation moi
		async member(guildId, userId) {
			const link = await q.link.get(guildId, userId);
			const boards = {};
			for (const kind of ['all', 'month', 'contest']) {
				const board = await service.board(guildId, kind);
				boards[kind] = board && { ...(board.entries.find(e => e.userId === userId) ?? { userId, count: 0, people: 0, doubled: 0, pending: 0, rejected: 0, rank: null }), contest: board.contest, label: board.label };
			}
			return { link: link ? { code: link.code, url: `https://discord.gg/${link.code}` } : null, boards };
		},

		// Everyone an inviter brought in a ranking, with why each one counts or not (newest first)
		async invitees(guildId, inviterId, kind = 'all') {
			const window = await windowOf(guildId, kind);
			if (!window) return [];
			const cfg = await configOf(guildId);
			const mine = (await q.window.all(guildId, window.from, window.to)).map(toJoin).filter(j => j.inviterId === inviterId);
			const doubled = await doubledOf(mine, cfg);
			return mine
				.reverse()
				.slice(0, 200)
				.map((j) => {
					const reason = judgeJoin(j, cfg.rules, window.at);
					return { userId: j.userId, code: j.code, joinedAt: j.joinedAt, leftAt: j.leftAt, counts: !reason, doubled: !reason && doubled.has(j.userId), reason, reasonLabel: reason ? INVITE_REASONS[reason] : null };
				});
		},

		async contests(guildId) {
			return (await q.contests.all(guildId)).map(toContest);
		},

		async createContest(actor, guildId, input) {
			need(actor);
			await needGuild(guildId);
			const data = await normalizeContest(guildId, input);
			let id;
			try {
				id = Number((await q.insertContest.run({ ...data, guildId, createdBy: actor.id, at: now() })).lastInsertRowid);
			}
			catch (error) {
				if (error.code === '23505') throw new ValidationError('Un concours est déjà en cours ou prévu sur ce serveur : termine-le ou annule-le d’abord.');
				throw error;
			}
			await audit.record({ actorId: actor.id, source: actor.source ?? 'panel', action: 'referrals.contest_create', guildId, target: String(id), details: { concours: data.name, lot: data.prize, fin: `<t:${Math.round(data.endsAt / 1000)}:f>` } });
			const contest = await getContest(id);
			if (contest.state === 'running') await announceStart(contest);
			return contest;
		},

		async updateContest(actor, id, input) {
			need(actor);
			const previous = await getContest(id);
			const data = await normalizeContest(previous.guildId, input, previous);
			if (!(await q.updateContest.run({ ...data, id })).changes) throw new ValidationError('Ce concours est terminé : il ne peut plus être modifié.');
			await audit.record({ actorId: actor.id, source: actor.source ?? 'panel', action: 'referrals.contest_update', guildId: previous.guildId, target: String(id), details: { concours: data.name, lot: data.prize, fin: `<t:${Math.round(data.endsAt / 1000)}:f>` } });
			return getContest(id);
		},

		// Ended now by the staff: winners announced as at the planned end
		async endContest(actor, id) {
			need(actor);
			const contest = await getContest(id);
			if (contest.state === 'scheduled') throw new ValidationError('Ce concours n’a pas commencé : annule-le plutôt.');
			return finish(contest, actor);
		},

		async cancelContest(actor, id) {
			need(actor);
			const contest = await getContest(id);
			if (!(await q.cancel.run(now(), id)).changes) throw new ValidationError('Ce concours est déjà terminé.');
			await audit.record({ actorId: actor.id, source: actor.source ?? 'panel', action: 'referrals.contest_cancel', guildId: contest.guildId, target: String(id), details: { concours: contest.name } });
		},

		// Every minute: contests starting or ending, month that changed, departures missed (once an hour)
		async tick() {
			for (const row of await q.starting.all(now())) {
				await announceStart(toContest(row)).catch(error => logger.warn(`Invitation contest ${row.id} start failed:`, error.message));
			}
			for (const row of await q.due.all(now())) {
				await finish(toContest(row)).catch(error => logger.warn(`Invitation contest ${row.id} end failed:`, error.message));
			}
			const current = monthWindow(now()).key;
			for (const guild of (await network.list()).filter(g => g.status === 'active')) {
				try {
					const cfg = await configOf(guild.id);
					const state = await stateOf(guild.id);
					if (state.month !== current) {
						if (state.month && cfg.enabled && cfg.monthly.announce) await closeMonth(guild.id, cfg, state.month);
						await saveState(guild.id, { month: current });
					}
					if (cfg.enabled && now() - state.reconciledAt >= HOUR) {
						await saveState(guild.id, { reconciledAt: now() });
						await reconcile(guild.id);
					}
				}
				catch (error) {
					logger.warn(`Invitation ranking on ${guild.id} failed:`, error.message);
				}
			}
		},
	};
	return service;
}
