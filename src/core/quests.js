import { definePermission } from './permissions.js';
import { ForbiddenError, ValidationError } from './errors.js';
import { createLeaderboardMetrics, isGameMetric } from './leaderboardMetrics.js';
import { roundAt } from './leaderboards.js';
import { mirrorQuery } from './fivem/sql.js';
import { GAMES } from './channelGames.js';

definePermission('quests.view', { label: 'Voir les quêtes de la semaine', category: 'Quêtes' });
definePermission('quests.manage', { label: 'Régler les quêtes de la semaine et leurs récompenses', category: 'Quêtes' });

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// The last figures of a week reach the bot a few minutes after its end
const SETTLE_MS = 10 * MINUTE;
// A final count that keeps failing does not hold the next week for ever
const STRICT_MS = 2 * HOUR;
const FRESH_MS = MINUTE;
const SNOWFLAKE = /^\d{17,20}$/;
const COLOR = /^#[0-9a-f]{6}$/i;
const SYSTEM = Object.freeze({ id: 'quests', source: 'system' });
// Rewards go to anyone: a role with staff permissions or tied to a rank is refused, whoever sets it
const ROLE_CHECK = { id: 'quests', isOwner: false, can: () => true };

// Sentence shown to the members, {n} = the target, and a target within reach of a normal player
const PHRASES = {
	'discord.messages': ['Écrire {n} messages', 30],
	'discord.voice': ['Passer {n} h en vocal', 1],
	'discord.days': ['Venir {n} jours différents sur Discord', 4],
	'discord.invites': ['Inviter {n} personne(s) qui restent', 1],
	'discord.games': ['Gagner {n} points aux mini-jeux', 10],
	'discord.gamewins': ['Gagner {n} mini-jeu(x)', 1],
	'game.playtime': ['Jouer {n} h en ville', 3],
	'game.days': ['Venir en ville {n} jours différents', 3],
	'game.duty': ['Faire {n} h de service', 2],
	'game.distance': ['Rouler {n} km', 50],
	'game.vehicles': ['Acheter {n} véhicule(s)', 1],
	'game.deaths': null,
	'game.wealth': null,
	'game.chess': null,
};
const DEFAULT_POOL = ['game.playtime', 'discord.voice', 'discord.gamewins', 'game.days', 'discord.messages', 'discord.days', 'discord.games'];

const number = n => Number(n).toLocaleString('fr-FR', { maximumFractionDigits: 1 });
const int = (value, min, max, fallback) => (Number.isFinite(Number(value)) && value !== null && value !== '' ? Math.min(max, Math.max(min, Math.round(Number(value)))) : fallback);
const idOf = value => (SNOWFLAKE.test(String(value ?? '')) ? String(value) : null);

export function normalizeQuestConfig(input = {}) {
	const seen = new Set();
	const pool = (Array.isArray(input.pool) ? input.pool : DEFAULT_POOL.map(key => ({ key, target: PHRASES[key][1] })))
		.map(p => ({ key: String(p?.key ?? '').slice(0, 80), target: Math.min(1e9, Math.round(Number(p?.target) * 10) / 10), label: String(p?.label ?? '').trim().slice(0, 100) }))
		.filter(p => p.key && p.target > 0 && !seen.has(p.key) && seen.add(p.key)).slice(0, 20);
	const weeks = new Set();
	return {
		enabled: Boolean(input.enabled),
		channelId: idOf(input.channelId),
		pingRoleId: idOf(input.pingRoleId),
		count: int(input.count, 1, 5, 3),
		scope: input.scope === 'network' ? 'network' : 'guild',
		color: COLOR.test(input.color ?? '') ? input.color : '#ff9628',
		pool,
		weeklyRoleId: idOf(input.weeklyRoleId),
		streakRewards: (Array.isArray(input.streakRewards) ? input.streakRewards : [])
			.filter(r => idOf(r?.roleId) && Number(r.weeks) >= 1).map(r => ({ weeks: int(r.weeks, 1, 104, 4), roleId: String(r.roleId) }))
			.sort((a, b) => a.weeks - b.weeks).filter(r => !weeks.has(r.weeks) && weeks.add(r.weeks)).slice(0, 10),
		excuseAbsences: input.excuseAbsences !== false,
	};
}

// Quests of a week: not those of the week before when there is a choice, and both the game and Discord when possible
export function drawQuests(pool, count, previous = [], random = Math.random) {
	const old = new Set(previous);
	const left = pool.map(item => ({ item, order: random() + (old.has(item.key) ? 1 : 0) })).sort((a, b) => a.order - b.order).map(x => x.item);
	const picked = left.splice(0, 1);
	while (picked.length < count && left.length) {
		const mixed = new Set(picked.map(p => isGameMetric(p.key))).size > 1;
		const other = mixed ? -1 : left.findIndex(p => isGameMetric(p.key) !== isGameMetric(picked[0].key));
		picked.push(...left.splice(Math.max(0, other), 1));
	}
	return picked;
}

export function createQuests({ db, settings, network, audit, executor, members, mirror, absences, logger = console, now = Date.now, random = Math.random }) {
	const metrics = createLeaderboardMetrics({ db, mirror, logger });
	const game = mirrorQuery(db);
	const q = {
		open: db.prepare('SELECT * FROM quest_weeks WHERE guild_id = ? AND status = \'open\' ORDER BY starts_at LIMIT 1'),
		before: db.prepare('SELECT * FROM quest_weeks WHERE guild_id = ? AND starts_at < ? ORDER BY starts_at DESC LIMIT 1'),
		closed: db.prepare('SELECT * FROM quest_weeks WHERE guild_id = ? AND status = \'closed\' ORDER BY starts_at DESC LIMIT 12'),
		start: db.prepare('INSERT INTO quest_weeks (guild_id, starts_at, ends_at, quests, baseline) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING'),
		close: db.prepare('UPDATE quest_weeks SET status = \'closed\' WHERE id = ?'),
		redraw: db.prepare('UPDATE quest_weeks SET quests = ?, baseline = ? WHERE id = ?'),
		posted: db.prepare('UPDATE quest_weeks SET channel_id = ?, message_id = ?, message_hash = ?, error = ? WHERE id = ?'),
		participants: db.prepare('UPDATE quest_weeks SET participants = ? WHERE id = ?'),
		progress: db.prepare('SELECT user_id AS "userId", done, completed_at AS "completedAt", streak, rewarded FROM quest_progress WHERE week_id = ? ORDER BY completed_at, user_id'),
		finished: db.prepare('SELECT COUNT(*) AS n FROM quest_progress WHERE week_id = ? AND completed_at IS NOT NULL'),
		saveProgress: db.prepare(`
			INSERT INTO quest_progress (week_id, user_id, done, completed_at, streak) VALUES (@weekId, @userId, @done, @completedAt, @streak)
			ON CONFLICT (week_id, user_id) DO UPDATE SET done = EXCLUDED.done, completed_at = EXCLUDED.completed_at, streak = EXCLUDED.streak
		`),
		rewarded: db.prepare('UPDATE quest_progress SET rewarded = 1 WHERE week_id = ? AND user_id = ?'),
		dropUnfinished: db.prepare('DELETE FROM quest_progress WHERE week_id = ? AND completed_at IS NULL'),
		member: db.prepare('SELECT * FROM quest_members WHERE guild_id = ? AND user_id = ?'),
		saveMember: db.prepare(`
			INSERT INTO quest_members (guild_id, user_id, streak, best, total, last_week) VALUES (@guildId, @userId, @streak, @streak, 1, @week)
			ON CONFLICT (guild_id, user_id) DO UPDATE SET streak = EXCLUDED.streak, best = GREATEST(quest_members.best, EXCLUDED.streak), total = quest_members.total + 1, last_week = EXCLUDED.last_week
		`),
		excuse: db.prepare('UPDATE quest_members SET last_week = ? WHERE guild_id = ? AND user_id = ?'),
		running: db.prepare('SELECT user_id AS "userId", streak, best, total FROM quest_members WHERE guild_id = ? AND last_week >= ? ORDER BY streak DESC, total DESC, user_id LIMIT ?'),
		waiting: db.prepare('SELECT user_id AS "userId" FROM quest_members WHERE guild_id = ? AND last_week = ?'),
		role: db.prepare('UPDATE quest_members SET role_id = ? WHERE guild_id = ? AND user_id = ?'),
		wearing: db.prepare('SELECT user_id AS "userId", role_id AS "roleId" FROM quest_members WHERE guild_id = ? AND role_id IS NOT NULL AND (last_week IS NULL OR last_week < ?)'),
	};
	const toWeek = row => row && ({
		id: row.id, startsAt: row.starts_at, endsAt: row.ends_at, quests: JSON.parse(row.quests), baseline: JSON.parse(row.baseline), participants: row.participants,
		channelId: row.channel_id, messageId: row.message_id, hash: row.message_hash, error: row.error,
	});
	const need = (actor, permission) => {
		if (!actor.can(permission)) throw new ForbiddenError(`Permission manquante : ${permission}`);
	};
	const configOf = async guildId => normalizeQuestConfig(await settings.get(`quests.config:${guildId}`, {}));
	const place = (guildId, config) => (config.scope === 'network' ? null : guildId);
	const counting = quests => ({ who: 'players', cycle: 'week', metrics: quests.map(({ key }) => ({ key, weight: 1 })) });

	// One change at a time on a server: the task, the panel and the members must not start or finish a week twice
	const chains = new Map();
	function locked(guildId, fn) {
		const job = (chains.get(guildId) ?? Promise.resolve()).catch(() => null).then(fn);
		chains.set(guildId, job);
		job.catch(() => null).finally(() => {
			if (chains.get(guildId) === job) chains.delete(guildId);
		});
		return job;
	}

	// guildId -> { weekId, at, values: Map(userId -> { metric: value }) } of the last count
	const counts = new Map();

	// Metrics a quest can use, with their sentence
	async function catalog() {
		return (await metrics.catalog()).filter(m => m.who.includes('players') && !m.money && !(m.best && m.how === 'state') && PHRASES[m.key] !== null).map((m) => {
			const [phrase, suggested] = PHRASES[m.key] ?? [m.key.startsWith('score:') ? `Faire {n} points, ${m.label.replace(/^Record/, 'record')}` : `${m.label} : {n}${m.unit ? ` ${m.unit}` : ''}`, 10];
			return { key: m.key, label: m.label, unit: m.unit, group: m.group, phrase, suggested };
		});
	}

	// A quest nobody can finish is never drawn: mini-games need a channel, game figures need their table
	async function possible(guildId, config) {
		const known = new Map((await catalog()).map(m => [m.key, m]));
		const kinds = (await db.prepare(`SELECT DISTINCT kind FROM channel_features${config.scope === 'network' ? '' : ' WHERE guild_id = ?'}`).all(...(config.scope === 'network' ? [] : [guildId]))).map(r => r.kind);
		const wins = kinds.some(k => GAMES[k]);
		return config.pool.filter(p => known.has(p.key)
			&& (p.key !== 'discord.gamewins' || wins)
			&& (p.key !== 'discord.games' || wins || kinds.includes('counting') || kinds.includes('oneword')),
		).map(p => ({ key: p.key, target: p.target, text: p.label || known.get(p.key).phrase.replace('{n}', number(p.target)).replace(/\((\w)\)/g, p.target >= 2 ? '$1' : '') }));
	}

	async function draw(guildId, config, previous) {
		const pool = await possible(guildId, config);
		if (!pool.length) throw new ValidationError('Aucune quête possible : ajoute des quêtes, ou crée un salon de mini-jeux.');
		const quests = drawQuests(pool, config.count, previous, random);
		return { quests, baseline: await metrics.baseline(counting(quests), now(), now(), place(guildId, config)) };
	}

	async function openWeek(guildId, config) {
		const { from, to } = roundAt('week', now());
		const previous = toWeek(await q.before.get(guildId, from));
		const { quests, baseline } = await draw(guildId, config, previous?.quests.map(x => x.key));
		await q.start.run(guildId, from, to, JSON.stringify(quests), JSON.stringify(baseline));
		const week = toWeek(await q.open.get(guildId));
		if (week && previous?.messageId) await executor.deleteMessage(previous.channelId, previous.messageId).catch(() => null);
		return week;
	}

	async function reward(guildId, config, week, person) {
		const roles = [...new Set([config.weeklyRoleId, ...config.streakRewards.filter(r => r.weeks <= person.streak).map(r => r.roleId)].filter(Boolean))];
		for (const roleId of roles) {
			await members.assertGivableRole(ROLE_CHECK, guildId, roleId);
			if (await executor.addRole(guildId, person.userId, roleId, 'Quêtes de la semaine terminées') === 'not_member') throw new Error('not on the server');
		}
		const worn = (await q.member.get(guildId, person.userId))?.role_id ?? null;
		if (worn && worn !== config.weeklyRoleId && !roles.includes(worn)) await executor.removeRole(guildId, person.userId, worn, 'Rôle des quêtes changé').catch(() => null);
		if (worn !== config.weeklyRoleId) await q.role.run(config.weeklyRoleId, guildId, person.userId);
		await q.rewarded.run(week.id, person.userId);
	}

	// Counts everybody, notes the quests finished and gives the rewards
	async function scan(guildId, config, week, strict = false) {
		const window = roundAt('week', week.startsAt);
		const [entries, list] = await Promise.all([
			metrics.compute(counting(week.quests), { ...window, baseline: week.baseline, now: now(), strict, guildId: place(guildId, config) }),
			executor.listMembers(guildId),
		]);
		if (strict) {
			const info = await executor.getGuildInfo(guildId);
			// Members not all known yet (bot just started): someone missing would lose their series
			if (list.length < (info?.memberCount ?? 0) * 0.95) throw new Error('member list not complete yet');
		}
		const here = new Set(list.filter(m => !m.bot).map(m => m.id));
		const values = new Map(entries.filter(e => here.has(e.key)).map(e => [e.key, e.parts]));
		counts.set(guildId, { weekId: week.id, at: now(), values });

		const known = new Map((await q.progress.all(week.id)).map(p => [p.userId, { ...p, done: JSON.parse(p.done) }]));
		const previous = await q.before.get(guildId, week.startsAt);
		for (const [userId, parts] of values) {
			const current = known.get(userId);
			if (current?.completedAt) continue;
			const done = week.quests.filter(x => current?.done.includes(x.key) || (parts[x.key] ?? 0) >= x.target).map(x => x.key);
			if (done.length === (current?.done.length ?? 0)) continue;
			const completed = done.length === week.quests.length;
			await db.transaction(async () => {
				let streak = null;
				if (completed) {
					const member = await q.member.get(guildId, userId);
					streak = previous && member?.last_week === previous.starts_at ? member.streak + 1 : 1;
					await q.saveMember.run({ guildId, userId, streak, week: week.startsAt });
				}
				await q.saveProgress.run({ weekId: week.id, userId, done: JSON.stringify(done), completedAt: completed ? Math.min(now(), week.endsAt) : null, streak });
			})();
		}
		await q.participants.run(values.size, week.id);
		for (const person of await q.progress.all(week.id)) {
			if (!person.completedAt || person.rewarded || !here.has(person.userId)) continue;
			await reward(guildId, config, week, person).catch(error => logger.warn(`Quests: reward of ${person.userId} on ${guildId} not given:`, error.message));
		}
	}

	async function closeWeek(guildId, config, week) {
		await scan(guildId, config, week, now() < week.endsAt + STRICT_MS);
		const previous = await q.before.get(guildId, week.startsAt);
		if (previous && config.excuseAbsences) {
			for (const { userId } of await q.waiting.all(guildId, previous.starts_at)) {
				if (await absences.activeFor(userId)) await q.excuse.run(week.startsAt, guildId, userId);
			}
		}
		for (const { userId, roleId } of await q.wearing.all(guildId, week.startsAt)) {
			try {
				await executor.removeRole(guildId, userId, roleId, 'Quêtes de la semaine non terminées');
				await q.role.run(null, guildId, userId);
			}
			catch (error) {
				logger.warn(`Quests: role of ${userId} on ${guildId} not taken back:`, error.message);
			}
		}
		await q.close.run(week.id);
		const { n } = await q.finished.get(week.id);
		await audit.record({ actorId: SYSTEM.id, source: SYSTEM.source, action: 'quests.week_end', guildId, target: String(week.id), details: { quêtes: week.quests.map(x => x.text).join(', '), participants: week.participants, terminées: n } });
	}

	// Members whose series is still alive: finished this week, or the one before
	async function streaksOf(guildId, week, limit) {
		const previous = week && await q.before.get(guildId, week.startsAt);
		return q.running.all(guildId, previous?.starts_at ?? week?.startsAt ?? 0, limit);
	}

	async function publish(guildId, config, week) {
		if (!config.channelId) return;
		const progress = (await q.progress.all(week.id)).map(p => ({ ...p, done: JSON.parse(p.done) }));
		const finishers = progress.filter(p => p.completedAt);
		const view = {
			color: config.color, startsAt: week.startsAt, endsAt: week.endsAt, participants: week.participants,
			quests: week.quests.map(x => ({ text: x.text, done: progress.filter(p => p.done.includes(x.key)).length })),
			finished: finishers.length, latest: finishers.slice(-10).reverse().map(({ userId, streak }) => ({ userId, streak })),
			streaks: (await streaksOf(guildId, week, 5)).filter(s => s.streak > 1).map(({ userId, streak }) => ({ userId, streak })),
			weeklyRoleId: config.weeklyRoleId, streakRewards: config.streakRewards,
		};
		const moved = week.messageId && week.channelId !== config.channelId;
		const hash = JSON.stringify(view);
		if (!moved && week.messageId && week.hash === hash && !week.error) return;
		if (moved) await executor.deleteMessage(week.channelId, week.messageId).catch(() => null);
		const messageId = moved ? null : week.messageId;
		try {
			// The role is only called when the week is announced, not for a message posted again
			const id = await executor.upsertQuestBoard(config.channelId, messageId, view, { pingRoleId: week.messageId ? null : config.pingRoleId });
			await q.posted.run(config.channelId, id, hash, null, week.id);
		}
		catch (error) {
			await q.posted.run(messageId ? week.channelId : config.channelId, messageId, null, /Missing (Access|Permissions)/.test(error.message) ? 'Le bot n’a pas le droit d’écrire dans ce salon.' : `Message non envoyé : ${error.message}`.slice(0, 300), week.id);
			logger.warn(`Quests: message on ${guildId} failed:`, error.message);
		}
	}

	async function run(guildId, config) {
		let week = toWeek(await q.open.get(guildId));
		if (week && now() >= week.endsAt) {
			if (now() < week.endsAt + SETTLE_MS) return;
			await closeWeek(guildId, config, week);
			week = null;
		}
		week ??= await openWeek(guildId, config);
		if (!week) return;
		await scan(guildId, config, week);
		await publish(guildId, config, toWeek(await q.open.get(guildId)));
	}

	async function requireGuild(guildId) {
		if ((await network.find(guildId))?.status !== 'active') throw new ValidationError('Ce serveur ne fait pas partie du réseau.');
	}

	const service = {
		async catalog(actor) {
			need(actor, 'quests.view');
			return (await catalog()).filter(m => !isGameMetric(m.key) || actor.can('fivemdata.view') || PHRASES[m.key]);
		},

		async state(actor, guildId) {
			need(actor, 'quests.view');
			await requireGuild(guildId);
			const config = await configOf(guildId);
			const week = config.enabled ? toWeek(await q.open.get(guildId)) : null;
			const progress = week ? (await q.progress.all(week.id)).map(p => ({ ...p, done: JSON.parse(p.done) })) : [];
			return {
				config,
				week: week && {
					startsAt: week.startsAt, endsAt: week.endsAt, participants: week.participants, error: week.error,
					messageUrl: week.messageId ? `https://discord.com/channels/${guildId}/${week.channelId}/${week.messageId}` : null,
					quests: week.quests.map(x => ({ key: x.key, target: x.target, text: x.text, done: progress.filter(p => p.done.includes(x.key)).length })),
					finishers: progress.filter(p => p.completedAt).map(({ userId, completedAt, streak }) => ({ userId, completedAt, streak })),
				},
				streaks: week ? await streaksOf(guildId, week, 20) : [],
				history: await Promise.all((await q.closed.all(guildId)).map(toWeek).map(async w => ({ startsAt: w.startsAt, texts: w.quests.map(x => x.text), finished: (await q.finished.get(w.id)).n }))),
			};
		},

		async save(actor, guildId, input) {
			need(actor, 'quests.manage');
			await requireGuild(guildId);
			const config = normalizeQuestConfig(input);
			const previous = await configOf(guildId);
			const known = new Set((await catalog()).map(m => m.key));
			const kept = new Set(previous.pool.map(p => p.key));
			for (const { key } of config.pool.filter(p => !kept.has(p.key))) {
				if (!known.has(key)) throw new ValidationError('Une des données choisies n’existe pas.');
				// Play time and days are told to everybody; the rest of the game's figures are not
				if (isGameMetric(key) && !PHRASES[key]) need(actor, 'fivemdata.view');
			}
			if (config.enabled && config.pool.length < config.count) throw new ValidationError(`Mets au moins ${config.count} quête${config.count > 1 ? 's' : ''} dans la liste.`);
			if (config.enabled && !config.channelId) throw new ValidationError('Choisis le salon des quêtes.');
			if (config.channelId && !await executor.getTextChannel(guildId, config.channelId)) throw new ValidationError('Le bot ne peut pas écrire dans ce salon.');
			if (config.pingRoleId === guildId) throw new ValidationError('@everyone ne peut pas être mentionné.');
			for (const roleId of [config.weeklyRoleId, ...config.streakRewards.map(r => r.roleId)].filter(Boolean)) await members.assertGivableRole(ROLE_CHECK, guildId, roleId);
			await locked(guildId, async () => {
				if (config.enabled) {
					// Tried before saving: quests that cannot be drawn are refused with their reason
					if (!(await possible(guildId, config)).length) await draw(guildId, config);
					await settings.set(`quests.config:${guildId}`, config);
					await run(guildId, config);
					return;
				}
				await settings.set(`quests.config:${guildId}`, config);
				const week = toWeek(await q.open.get(guildId));
				if (!week?.messageId) return;
				await executor.deleteMessage(week.channelId, week.messageId).catch(() => null);
				await q.posted.run(null, null, null, null, week.id);
			});
			await audit.record({ actorId: actor.id, source: actor.source ?? 'panel', action: 'quests.config', guildId, target: null, details: { état: config.enabled ? 'activées' : 'arrêtées', quêtes: config.count, liste: config.pool.length } });
			return service.state(actor, guildId);
		},

		// Other quests for the week in progress; those who already finished keep their week
		async redraw(actor, guildId) {
			need(actor, 'quests.manage');
			await requireGuild(guildId);
			const config = await configOf(guildId);
			await locked(guildId, async () => {
				const week = config.enabled ? toWeek(await q.open.get(guildId)) : null;
				if (!week || now() >= week.endsAt) throw new ValidationError('Aucune semaine de quêtes n’est en cours.');
				const { quests, baseline } = await draw(guildId, config, week.quests.map(x => x.key));
				await db.transaction(async () => {
					await q.redraw.run(JSON.stringify(quests), JSON.stringify(baseline), week.id);
					await q.dropUnfinished.run(week.id);
				})();
				await run(guildId, config);
			});
			await audit.record({ actorId: actor.id, source: actor.source ?? 'panel', action: 'quests.redraw', guildId, target: null });
			return service.state(actor, guildId);
		},

		// What a member sees with /quetes or the button of the message
		async progressOf(guildId, userId) {
			const config = await configOf(guildId);
			const open = async () => (config.enabled ? toWeek(await q.open.get(guildId)) : null);
			let week = await open();
			if (!week) throw new ValidationError('pas de quêtes en ce moment sur ce serveur.');
			if (now() >= week.endsAt) throw new ValidationError('la semaine vient de finir, les nouvelles quêtes arrivent dans quelques minutes.');
			const fresh = () => counts.get(guildId)?.weekId === week.id && now() - counts.get(guildId).at < FRESH_MS;
			if (!fresh()) {
				await locked(guildId, async () => {
					week = await open() ?? week;
					if (!fresh()) await scan(guildId, config, week);
				});
			}
			const values = counts.get(guildId)?.values.get(userId) ?? {};
			const row = (await q.progress.all(week.id)).find(p => p.userId === userId);
			const done = row ? JSON.parse(row.done) : [];
			const member = await q.member.get(guildId, userId);
			const previous = await q.before.get(guildId, week.startsAt);
			const streak = member && member.last_week >= (previous?.starts_at ?? week.startsAt) ? member.streak : 0;
			const linked = !week.quests.some(x => isGameMetric(x.key)) || !(await mirror.tables()).has('users')
				|| (await game('SELECT 1 AS x FROM fivem.users WHERE discord = ? LIMIT 1', [`discord:${userId}`])).length > 0;
			return {
				color: config.color, endsAt: week.endsAt, completed: Boolean(row?.completedAt), linked, streak, best: member?.best ?? 0,
				quests: week.quests.map(x => ({ text: x.text, target: x.target, value: Math.min(values[x.key] ?? 0, x.target), done: Boolean(row?.completedAt) || done.includes(x.key) })),
				next: config.streakRewards.find(r => r.weeks > streak) ?? null,
			};
		},

		async tick() {
			for (const guildId of await network.activeIds()) {
				const config = await configOf(guildId);
				if (!config.enabled) continue;
				await locked(guildId, () => run(guildId, config)).catch(error => logger.warn(`Quests on ${guildId}:`, error.message));
			}
		},
	};
	return service;
}
