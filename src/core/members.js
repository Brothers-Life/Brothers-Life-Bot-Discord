import { ForbiddenError, ValidationError } from './errors.js';
import { snowflakeTime } from './memberInsights.js';

const NEW_ACCOUNT_MS = 30 * 86_400_000;
const byName = new Intl.Collator('fr');

// Text compared by the searches: no capitals, no accents, fancy letters (𝓟𝓮𝓭𝓻𝓸) back to plain ones
const searchable = value => String(value ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

// 0: the exact name, 1: a name starting with the text, 2: the text somewhere in a name, 3: no match
function matchScore(member, wanted) {
	if (!wanted) return 3;
	let best = 3;
	for (const value of [member.username, member.globalName, member.nickname]) {
		if (!value) continue;
		const at = searchable(value).indexOf(wanted);
		if (at < 0) continue;
		best = Math.min(best, at > 0 ? 2 : searchable(value).length === wanted.length ? 0 : 1);
	}
	return best;
}

// What the panel gets: the score only served to sort
function withoutScore(entry) {
	const person = { ...entry };
	delete person.score;
	return person;
}

// Looking up and editing members across the network (roles, nickname)
export function createMembers({ db, network, ranks, sanctions, audit, executor }) {
	const linkedRoles = db.prepare('SELECT DISTINCT role_id FROM rank_roles WHERE guild_id = ?');
	const allLinkedRoles = db.prepare('SELECT DISTINCT guild_id, role_id FROM rank_roles');

	const activeGuilds = async () => (await network.list()).filter(g => g.status === 'active' && g.botPresent);
	// [server, members] of each server, from the memory of the bot (this service runs there, see BOT_SERVICES)
	const memberLists = guilds => Promise.all(guilds.map(g => executor.listMembers(g.id).then(list => [g, list]).catch(() => [g, []])));

	async function checkTarget(actor, guildId, userId, permission = 'members.manage') {
		if (!actor.can(permission)) throw new ForbiddenError(`Permission manquante : ${permission}`);
		if (userId === actor.id && !actor.isOwner) throw new ForbiddenError('Tu ne peux pas modifier ton propre profil.');
		if ((await network.find(guildId))?.status !== 'active') throw new ValidationError('Ce serveur ne fait pas partie du réseau.');
		const target = await ranks.resolve(userId);
		if (target.isOwner && !actor.isOwner) throw new ForbiddenError('Le chef du réseau ne peut pas être modifié.');
		if (!actor.isOwner && target.level > 0 && target.level >= actor.level) {
			throw new ForbiddenError('Tu ne peux pas modifier quelqu’un de niveau égal ou supérieur au tien.');
		}
	}

	async function checkRole(actor, guildId, roleId) {
		if (roleId === guildId) throw new ValidationError('Le rôle @everyone ne se donne pas.');
		const role = (await executor.listRoles(guildId)).find(r => r.id === roleId);
		if (!role) throw new ValidationError('Rôle inconnu sur ce serveur.');
		if (!role.editable) throw new ValidationError(`Le rôle ${role.name} est au-dessus du rôle du bot.`);
		if ((await linkedRoles.all(guildId)).some(r => r.role_id === roleId)) {
			throw new ValidationError(`Le rôle ${role.name} est lié à un rang : il se gère par les rangs, pas à la main.`);
		}
		if (role.dangerous && !actor.isOwner) {
			throw new ForbiddenError(`Le rôle ${role.name} donne des permissions de modération ou d’administration : seul le chef du réseau peut le donner.`);
		}
		return role;
	}

	async function changeRole(actor, guildId, userId, roleId, add) {
		await checkTarget(actor, guildId, userId);
		const role = await checkRole(actor, guildId, roleId);
		const reason = `Panel : ${actor.id}`;
		if (add) await executor.addRole(guildId, userId, roleId, reason);
		else await executor.removeRole(guildId, userId, roleId, reason);
		await audit.record({ actorId: actor.id, source: actor.source ?? 'panel', action: add ? 'members.role_add' : 'members.role_remove', guildId, target: userId, details: { role: role.name } });
	}

	return {
		// Shared with the moderation commands (/role, /nick), which have their own permissions
		assertCanEdit: checkTarget,
		assertGivableRole: checkRole,

		// By Discord ID, or by a part of a username / display name / nickname on any network server
		async search(query, limit = 10) {
			const text = String(query ?? '').trim().replace(/^@/, '');
			if (!text) return [];
			if (/^\d{17,20}$/.test(text)) {
				const user = await executor.getUser(text).catch(() => null);
				return user ? [{ ...user, nickname: null, guilds: [] }] : [];
			}
			if (text.length < 2) return [];

			const wanted = searchable(text);
			const found = new Map();
			for (const [guild, list] of await memberLists(await activeGuilds())) {
				for (const m of list) {
					const entry = found.get(m.id) ?? { id: m.id, username: m.username, globalName: m.globalName, nickname: null, avatar: m.avatar, guilds: [], score: 3 };
					entry.nickname ??= m.nickname;
					entry.guilds.push(guild.name);
					entry.score = Math.min(entry.score, matchScore(m, wanted));
					found.set(m.id, entry);
				}
			}
			return [...found.values()]
				.filter(m => m.score < 3)
				.sort((a, b) => a.score - b.score || a.username.localeCompare(b.username) || a.id.localeCompare(b.id))
				.slice(0, limit)
				.map(withoutScore);
		},

		// Everyone on the network, one entry per person, sorted by name; `q` matches anywhere in a name or the ID
		// filter: boosters, voice (in a voice channel now), new (account under 30 days), timedout
		async directory({ q = '', guildId = null, bots = false, filter = null, offset = 0, limit = 50 } = {}) {
			const active = await activeGuilds();
			const lists = await memberLists(active.filter(g => !guildId || g.id === guildId));
			const text = String(q).trim().replace(/^@/, '');
			const wanted = searchable(text);
			const people = new Map();
			for (const [guild, list] of lists) {
				for (const member of list) {
					if (member.bot && !bots) continue;
					const entry = people.get(member.id) ?? { ...member, accountCreatedAt: snowflakeTime(member.id), guilds: [], score: 3 };
					if (text) entry.score = Math.min(entry.score, member.id === text ? 0 : matchScore(member, wanted));
					entry.nickname ??= member.nickname;
					entry.boosting ||= Boolean(member.boosting);
					entry.inVoice ||= Boolean(member.inVoice);
					entry.timedOut ||= Boolean(member.timedOut);
					entry.topRole ??= member.topRole ?? null;
					entry.guilds.push({ id: guild.id, name: guild.name });
					people.set(member.id, entry);
				}
			}
			const nameOf = (m) => (m.nickname || m.globalName || m.username || '').toLowerCase();
			const all = [...people.values()]
				.filter(m => !text || m.score < 3)
				.filter(m => !filter
					|| (filter === 'boosters' && m.boosting)
					|| (filter === 'voice' && m.inVoice)
					|| (filter === 'timedout' && m.timedOut)
					|| (filter === 'new' && Date.now() - (m.accountCreatedAt ?? 0) < NEW_ACCOUNT_MS))
				// Best matches first when searching
				.sort((a, b) => a.score - b.score || byName.compare(nameOf(a), nameOf(b)) || a.id.localeCompare(b.id));
			const items = all.slice(offset, offset + limit).map(withoutScore);
			return { guilds: active.map(g => ({ id: g.id, name: g.name })), items, total: all.length, nextOffset: offset + items.length < all.length ? offset + items.length : null };
		},

		async lookup(userId) {
			const active = await activeGuilds();
			// Everything at once: read server after server, a profile took as long as all of them together
			const [profile, principal, history, banned, roleRows, infos] = await Promise.all([
				executor.getUserProfile?.(userId) ?? null,
				ranks.resolve(userId),
				sanctions.list({ userId, limit: 200 }),
				sanctions.isBanned(userId),
				allLinkedRoles.all(),
				Promise.all(active.map(g => executor.getMemberInfo(g.id, userId).catch(() => null))),
			]);
			const user = profile ?? await executor.getUser(userId);
			const linked = new Set(roleRows.map(r => `${r.guild_id}:${r.role_id}`));
			const guilds = active.map((guild, i) => ({
				id: guild.id,
				name: guild.name,
				isMain: guild.isMain,
				member: infos[i] ? { ...infos[i], roles: infos[i].roles.map(r => ({ ...r, linkedToRank: linked.has(`${guild.id}:${r.id}`) })) } : null,
			}));
			return {
				user,
				ranks: principal.ranks,
				level: Number.isFinite(principal.level) ? principal.level : null,
				isOwner: principal.isOwner,
				guilds,
				sanctions: {
					total: history.length,
					active: history.filter(s => s.active).map(s => ({ id: s.id, type: s.type, expiresAt: s.expiresAt })),
					warns: history.filter(s => s.type === 'warn' && !s.revokedAt).length,
					banned,
				},
			};
		},

		addRole: (actor, guildId, userId, roleId) => changeRole(actor, guildId, userId, roleId, true),
		removeRole: (actor, guildId, userId, roleId) => changeRole(actor, guildId, userId, roleId, false),

		async setNickname(actor, guildId, userId, nickname, permission = 'members.manage') {
			await checkTarget(actor, guildId, userId, permission);
			if (nickname !== null && (typeof nickname !== 'string' || nickname.length > 32)) throw new ValidationError('Le pseudo fait 32 caractères maximum.');
			await executor.setNickname(guildId, userId, nickname || null, `Panel : ${actor.id}`);
			await audit.record({ actorId: actor.id, source: actor.source ?? 'panel', action: 'members.nickname', guildId, target: userId, details: { nickname: nickname || null } });
		},
	};
}
