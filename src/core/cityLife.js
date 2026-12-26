import { definePermission } from './permissions.js';
import { ForbiddenError, ValidationError } from './errors.js';
import { normalizePayload } from './announcements.js';
import { fillPayload } from './onboarding.js';
import { zonedParts } from './recurrence.js';
import { mirrorQuery, onlineSession } from './fivem/sql.js';

definePermission('citylife.view', { label: 'Voir la vie de la ville (annonce d’affluence, messages aux absents)', category: 'Vie de la ville' });
definePermission('citylife.manage', { label: 'Régler l’annonce d’affluence et les messages aux absents', category: 'Vie de la ville' });

const CONFIG_KEY = 'citylife.config';
const STATE_KEY = 'citylife.state';
const SNOWFLAKE = /^\d{17,20}$/;
const TZ = 'Europe/Paris';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MAX_TARGETS = 25;
// Messages to absentees: a few at a time, during the day only
const PER_TICK = 5;
const AWAY_FROM = 11;
const AWAY_TO = 21;
// Absences older than days + this are left alone: switching the option on must not write to long gone people
const WINDOW_DAYS = 30;
const SYSTEM = Object.freeze({ id: 'citylife', source: 'system' });
// The consent role is taken by members themselves: a role with staff permissions or tied to a rank is refused
const ROLE_CHECK = { id: 'citylife', isOwner: false, can: () => true };

export const ANSWERS = Object.freeze({
	time: 'Pas le temps',
	bug: 'Un bug',
	bored: 'Je m’ennuyais',
	someone: 'Un souci avec quelqu’un',
});

const REPLIES = {
	time: 'Merci, c’est noté. La ville sera là quand tu auras le temps.',
	bug: 'Merci, c’est noté : ça nous aide à corriger ce qui ne va pas.',
	bored: 'Merci pour ta franchise, ça nous aide à améliorer la ville.',
	someone: 'Merci de nous le dire. Ouvre un ticket : le staff t’écoute en privé.',
};

export const DEFAULT_CROWD_TEXT = 'Il y a du monde en ville : **{players}** joueurs connectés. Viens les rejoindre ! F8 dans FiveM, puis `connect cfx.re/join/gaab48q`';
export const DEFAULT_AWAY_TEXT = 'Salut {user}, ça fait un moment qu’on ne t’a pas vu en ville.\n\nUn souci en jeu, ou juste pas le temps ? Tu peux me le dire avec les boutons, ça nous aide à améliorer la ville.\n\nSi l’envie revient : F8 dans FiveM, puis `connect cfx.re/join/gaab48q`';

const int = (value, min, max, fallback) => (Number.isFinite(Number(value)) && value !== null && value !== '' ? Math.min(max, Math.max(min, Math.round(Number(value)))) : fallback);
const idOf = value => (SNOWFLAKE.test(String(value ?? '')) ? String(value) : null);

// An empty or broken message only matters when the feature is on
function message(input, fallback, enabled) {
	const byDefault = { content: fallback, embed: { enabled: false } };
	try {
		return normalizePayload(input ?? byDefault);
	}
	catch (error) {
		if (enabled) throw error;
		return normalizePayload(byDefault);
	}
}

export function normalizeCityLife(input = {}) {
	const crowd = input.crowd ?? {};
	const away = input.away ?? {};
	const seen = new Set();
	const targets = (Array.isArray(crowd.targets) ? crowd.targets : [])
		.map(t => ({ guildId: idOf(t?.guildId), channelId: idOf(t?.channelId), roleId: idOf(t?.roleId) }))
		.filter(t => t.guildId && t.channelId && !seen.has(t.channelId) && seen.add(t.channelId))
		.slice(0, MAX_TARGETS);
	return {
		crowd: {
			enabled: Boolean(crowd.enabled),
			threshold: int(crowd.threshold, 1, 2048, 50),
			targets,
			payload: message(crowd.payload, DEFAULT_CROWD_TEXT, Boolean(crowd.enabled)),
			cooldownHours: int(crowd.cooldownHours, 0, 168, 6),
			// Paris time; the range may cross midnight
			fromHour: int(crowd.fromHour, 0, 23, 16),
			toHour: int(crowd.toHour, 0, 24, 24),
		},
		away: {
			enabled: Boolean(away.enabled),
			guildId: idOf(away.guildId),
			roleId: idOf(away.roleId),
			days: int(away.days, 3, 90, 14),
			payload: message(away.payload, DEFAULT_AWAY_TEXT, Boolean(away.enabled)),
			ticketChannelId: idOf(away.ticketChannelId),
		},
	};
}

const parisHour = at => zonedParts(at, TZ).hour;
const inHours = (hour, from, to) => (from === to ? true : from < to ? hour >= from && hour < to : hour >= from || hour < to);

// "Vie de la ville": an announcement when the town is busy, and one private message to those who stopped playing
// (only members who took the consent role). Everything is off by default.
export function createCityLife({ db, settings, network, audit, executor, members, mirror, sanctions, absences, fivem, variables, logger = console, now = Date.now }) {
	const q = {
		insert: db.prepare(`
			INSERT INTO away_messages (user_id, guild_id, last_seen_at, sent_at, status)
			VALUES (?, ?, ?, ?, 'sent')
			ON CONFLICT DO NOTHING
		`),
		failed: db.prepare('UPDATE away_messages SET status = \'failed\' WHERE id = ?'),
		// Written since their last session: this absence is already handled
		since: db.prepare('SELECT 1 AS x FROM away_messages WHERE user_id = ? AND sent_at > ? LIMIT 1'),
		one: db.prepare('SELECT * FROM away_messages WHERE id = ?'),
		answer: db.prepare('UPDATE away_messages SET answer = ?, answered_at = COALESCE(answered_at, ?) WHERE id = ?'),
		recent: db.prepare('SELECT * FROM away_messages ORDER BY sent_at DESC, id DESC LIMIT 50'),
		counts: db.prepare('SELECT status, answer, COUNT(*) AS n FROM away_messages WHERE sent_at >= ? GROUP BY status, answer'),
	};
	const game = mirrorQuery(db);
	const busy = { crowd: false, away: false };

	function need(actor, permission) {
		if (!actor.can(permission)) throw new ForbiddenError(`Permission manquante : ${permission}`);
	}

	const config = async () => normalizeCityLife(await settings.get(CONFIG_KEY, {}));
	const state = async () => ({ armed: true, lastAt: null, messages: {}, ...await settings.get(STATE_KEY, {}) });

	// { players, max }, max 0 when the game gave no reading
	async function reading() {
		const vars = await fivem.variables();
		return { players: Number(vars?.fivem) || 0, max: Number(vars?.fivemMax) || 0 };
	}

	async function requireChannel(guildId, channelId, label) {
		const guild = await network.find(guildId);
		if (guild?.status !== 'active') throw new ValidationError(`${label} : ce serveur ne fait pas partie du réseau.`);
		if (!await executor.getTextChannel(guildId, channelId)) throw new ValidationError(`${label} : ce salon n’existe plus.`);
	}

	// --- Announcement -------------------------------------------------------------------------
	async function crowdPayload(crowd, guildId, counts, roleId) {
		const vars = { ...await variables.server(guildId), players: counts.players, max: counts.max };
		const payload = fillPayload(crowd.payload, vars);
		if (roleId) payload.content = `<@&${roleId}> ${payload.content}`.trim().slice(0, 2000);
		return payload;
	}

	async function crowdTick() {
		const { crowd } = await config();
		if (!crowd.enabled || !crowd.targets.length) return false;
		const counts = await reading();
		if (!counts.max) return false;
		const current = await state();
		// Ready again only once the town really emptied, not when the count goes back and forth
		if (counts.players < crowd.threshold * 0.8) {
			if (!current.armed) await settings.set(STATE_KEY, { ...current, armed: true });
			return false;
		}
		const at = now();
		if (counts.players < crowd.threshold || !current.armed) return false;
		if (current.lastAt && at - current.lastAt < crowd.cooldownHours * HOUR) return false;
		if (!inHours(parisHour(at), crowd.fromHour, crowd.toHour)) return false;

		// Written before sending: a restart or a second tick does not announce twice
		const next = { ...current, armed: false, lastAt: at, messages: { ...current.messages } };
		await settings.set(STATE_KEY, next);
		let sent = 0;
		for (const target of crowd.targets) {
			try {
				const payload = await crowdPayload(crowd, target.guildId, counts, target.roleId);
				const messageId = await executor.sendMessage(target.channelId, { payload, mentionRoleIds: target.roleId ? [target.roleId] : [] });
				const previous = next.messages[target.channelId];
				next.messages[target.channelId] = messageId;
				await settings.set(STATE_KEY, next);
				if (previous) await executor.deleteMessage(target.channelId, previous).catch(() => null);
				sent++;
			}
			catch (error) {
				logger.warn(`Crowd announcement not sent in ${target.channelId}:`, error.message);
			}
		}
		if (sent) {
			await audit.record({ actorId: SYSTEM.id, source: SYSTEM.source, action: 'citylife.announce', guildId: crowd.targets[0].guildId, target: null, details: { joueurs: counts.players, salons: sent } });
		}
		return sent > 0;
	}

	// --- Absentees ----------------------------------------------------------------------------
	async function holders(away) {
		if (!away.guildId || !away.roleId) return [];
		const snapshot = await executor.memberRoleSnapshot(away.guildId, { roleIds: [away.roleId] });
		return Object.keys(snapshot).filter(id => snapshot[id].includes(away.roleId));
	}

	// Members whose last game session ended within the window, and who are not in game
	async function absentees(away, userIds, tables) {
		const at = now();
		const rows = await game(`
			SELECT u.discord AS "discord",
				array_remove(array_agg(u.license) || array_agg(u.license2), NULL) AS "licenses",
				MAX(COALESCE(s.left_at, s.joined_at)) AS "lastSeen"
			FROM fivem.users u LEFT JOIN fivem.bl_mc_sessions s ON s.user_id = u.userid
			WHERE u.discord = ANY(?)
			GROUP BY u.discord
			HAVING MAX(COALESCE(s.left_at, s.joined_at)) < ? AND MAX(COALESCE(s.left_at, s.joined_at)) > ?
				AND COALESCE(bool_or(${onlineSession('s')}), false) = false
			ORDER BY "lastSeen" DESC, u.discord
		`, [userIds.map(id => `discord:${id}`), new Date(at - away.days * DAY), new Date(at - (away.days + WINDOW_DAYS) * DAY)]);
		return rows.map(r => ({ userId: r.discord.slice('discord:'.length), discord: r.discord, licenses: r.licenses, lastSeenAt: new Date(r.lastSeen).getTime(), tables }));
	}

	async function excluded({ userId, discord, licenses, tables }) {
		if (await sanctions.isBanned(userId)) return true;
		if (await absences.activeFor(userId)) return true;
		if (!tables.has('bans')) return false;
		const bans = await game(
			'SELECT 1 AS x FROM fivem.bans WHERE (license = ANY(?) OR discord = ?) AND (expire IS NULL OR expire = 0 OR expire > ?) LIMIT 1',
			[licenses, discord, Math.floor(now() / 1000)],
		);
		return bans.length > 0;
	}

	async function awayMessage(away, userId) {
		const vars = await variables.member(away.guildId, userId);
		return fillPayload(away.payload, vars);
	}

	async function awayTick() {
		const { away } = await config();
		if (!away.enabled || !away.guildId || !away.roleId) return 0;
		const hour = parisHour(now());
		if (hour < AWAY_FROM || hour >= AWAY_TO) return 0;
		const tables = await mirror.tables();
		if (!tables.has('users') || !tables.has('bl_mc_sessions')) return 0;
		const userIds = await holders(away);
		if (!userIds.length) return 0;
		let done = 0;
		for (const person of await absentees(away, userIds, tables)) {
			if (done >= PER_TICK) break;
			const { userId, lastSeenAt } = person;
			if (await q.since.get(userId, lastSeenAt) || await excluded(person)) continue;
			// The row first: whatever happens next, this absence gets no second message
			const { changes, lastInsertRowid } = await q.insert.run(userId, away.guildId, lastSeenAt, now());
			if (!changes) continue;
			done++;
			const id = Number(lastInsertRowid);
			try {
				await executor.sendAwayDM(userId, await awayMessage(away, userId), id);
			}
			catch (error) {
				await q.failed.run(id);
				logger.warn(`Away message to ${userId} not sent:`, error.message);
				continue;
			}
			await audit.record({ actorId: SYSTEM.id, source: SYSTEM.source, action: 'citylife.away', guildId: away.guildId, target: userId, details: { member: `<@${userId}>` } });
		}
		return done;
	}

	// One run of each at a time; a failure of one does not stop the other
	async function once(key, fn) {
		if (busy[key]) return null;
		busy[key] = true;
		try {
			return await fn();
		}
		catch (error) {
			logger.warn(`City life (${key}) failed:`, error.message);
			return null;
		}
		finally {
			busy[key] = false;
		}
	}

	// The message a button belongs to, only for the person who received it
	async function received(id, userId) {
		const row = await q.one.get(Number(id));
		if (!row || row.user_id !== String(userId)) throw new ForbiddenError('Ce message ne t’est pas destiné.');
		return row;
	}

	return {
		async view(actor) {
			need(actor, 'citylife.view');
			return await config();
		},

		async save(actor, input) {
			need(actor, 'citylife.manage');
			const next = normalizeCityLife(input);
			const { crowd, away } = next;
			if (crowd.enabled && !crowd.targets.length) throw new ValidationError('Annonce : choisis au moins un salon.');
			if (crowd.enabled) {
				for (const target of crowd.targets) {
					await requireChannel(target.guildId, target.channelId, 'Annonce');
					// The role of a server's own id is @everyone: never
					if (target.roleId === target.guildId) throw new ValidationError('Annonce : @everyone ne peut pas être mentionné.');
				}
			}
			if (away.enabled && !(away.guildId && away.roleId)) throw new ValidationError('Absents : choisis le serveur et le rôle d’accord.');
			if (away.guildId && away.roleId) await members.assertGivableRole(ROLE_CHECK, away.guildId, away.roleId);
			if (away.guildId && away.ticketChannelId) await requireChannel(away.guildId, away.ticketChannelId, 'Salon des tickets');
			await settings.set(CONFIG_KEY, next);
			await audit.record({
				actorId: actor.id, source: actor.source ?? 'panel', action: 'citylife.config', guildId: away.guildId, target: null,
				details: { annonce: crowd.enabled ? `à partir de ${crowd.threshold} joueurs` : 'arrêtée', absents: away.enabled ? `après ${away.days} jours` : 'arrêtés' },
			});
			return next;
		},

		// id 0: a test message, nothing is written
		async answer(id, userId, key) {
			if (!Object.hasOwn(ANSWERS, key)) throw new ValidationError('Réponse inconnue.');
			const { away } = await config();
			let guildId = away.guildId;
			if (Number(id)) {
				const row = await received(id, userId);
				guildId = row.guild_id;
				await q.answer.run(key, now(), row.id);
			}
			const url = key === 'someone' && away.ticketChannelId && guildId === away.guildId ? `https://discord.com/channels/${guildId}/${away.ticketChannelId}` : null;
			return { text: REPLIES[key], url };
		},

		async stop(id, userId) {
			if (!Number(id)) return { text: 'C’est un essai : rien n’est changé. Pour un vrai message, ce bouton retire le rôle d’accord.' };
			const row = await received(id, userId);
			const { away } = await config();
			if (away.roleId && away.guildId === row.guild_id) {
				const held = await executor.getMemberRoleIds(row.guild_id, String(userId));
				if (held?.includes(away.roleId)) await executor.removeRole(row.guild_id, String(userId), away.roleId, 'Ne veut plus recevoir de message');
			}
			return { text: 'C’est noté : tu ne recevras plus ce message. Tu peux reprendre le rôle sur le serveur si tu changes d’avis.' };
		},

		// Sends the saved message: the announcement without any mention, the private message to the actor only
		async test(actor, kind) {
			need(actor, 'citylife.manage');
			const { crowd, away } = await config();
			let guildId;
			if (kind === 'crowd') {
				const [target] = crowd.targets;
				if (!target) throw new ValidationError('Choisis un salon et enregistre avant d’essayer.');
				guildId = target.guildId;
				await requireChannel(guildId, target.channelId, 'Annonce');
				await executor.sendMessage(target.channelId, { payload: await crowdPayload(crowd, guildId, await reading(), null) });
			}
			else if (kind === 'away') {
				guildId = away.guildId ?? await network.getMainId();
				try {
					await executor.sendAwayDM(actor.id, await awayMessage({ ...away, guildId }, actor.id), 0);
				}
				catch (error) {
					logger.warn('Away test not sent:', error.message);
					throw new ValidationError('Message non envoyé : ouvre tes messages privés sur ce serveur et réessaie.');
				}
			}
			else {
				throw new ValidationError('Essai inconnu.');
			}
			await audit.record({ actorId: actor.id, source: actor.source ?? 'panel', action: 'citylife.test', guildId, target: actor.id, details: { essai: kind === 'crowd' ? 'annonce d’affluence' : 'message aux absents' } });
			return { ok: true };
		},

		async overview(actor) {
			need(actor, 'citylife.view');
			const current = await config();
			const counts = { sent: 0, failed: 0, answered: 0, answers: Object.fromEntries(Object.keys(ANSWERS).map(k => [k, 0])) };
			for (const row of await q.counts.all(now() - 90 * DAY)) {
				counts[row.status] += row.n;
				if (row.answer && Object.hasOwn(ANSWERS, row.answer)) {
					counts.answered += row.n;
					counts.answers[row.answer] += row.n;
				}
			}
			const messages = (await q.recent.all()).map(r => ({
				id: r.id, userId: r.user_id, guildId: r.guild_id, lastSeenAt: r.last_seen_at, sentAt: r.sent_at, status: r.status, answer: r.answer, answeredAt: r.answered_at,
			}));
			const [live, held] = await Promise.all([
				reading().catch(() => ({ players: 0, max: 0 })),
				current.away.guildId && current.away.roleId ? holders(current.away).then(list => list.length).catch(() => null) : null,
			]);
			return { config: current, players: live, holders: held, lastAnnouncedAt: (await state()).lastAt, counts, messages, answers: ANSWERS };
		},

		// only: 'crowd' or 'away' (the search of the absentees reads every session: less often); both by default
		async tick(only = null) {
			const crowd = only === 'away' ? null : await once('crowd', crowdTick);
			const away = only === 'crowd' ? null : await once('away', awayTick);
			return { crowd: Boolean(crowd), away: away ?? 0 };
		},
	};
}
