import { createPrincipal, isKnownPermission, listPermissions, SYSTEM } from './permissions.js';
import { ForbiddenError, NotFoundError, ValidationError, ConflictError } from './errors.js';

const CACHE_TTL_MS = 60_000;
// Read each time: a rank with "every permission" also gets the ones added by an update
const everything = () => listPermissions().map(p => p.key).sort();

// Ranks bundle permissions. A user gets ranks through Discord roles on the main server
// (rank_roles) or directly from the panel (user_ranks). OWNER_ID bypasses everything.
export function createRankService({ db, audit, ownerId, getMainGuildId, getMemberRoleIds, now = Date.now }) {
	const cache = new Map();

	const q = {
		all: db.prepare('SELECT * FROM ranks ORDER BY level DESC, name'),
		count: db.prepare('SELECT COUNT(*) AS n FROM ranks'),
		get: db.prepare('SELECT * FROM ranks WHERE id = ?'),
		allPerms: db.prepare('SELECT rank_id, permission FROM rank_permissions ORDER BY permission'),
		allRoles: db.prepare('SELECT rank_id, guild_id, role_id FROM rank_roles'),
		perms: db.prepare('SELECT permission FROM rank_permissions WHERE rank_id = ? ORDER BY permission'),
		roles: db.prepare('SELECT guild_id, role_id FROM rank_roles WHERE rank_id = ?'),
		insert: db.prepare('INSERT INTO ranks (name, level, color, inherit, sync_roles, free_order, all_permissions, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
		update: db.prepare('UPDATE ranks SET name = ?, level = ?, color = ?, inherit = ?, sync_roles = ?, free_order = ?, all_permissions = ?, updated_at = ? WHERE id = ?'),
		lower: db.prepare('SELECT id, name, all_permissions FROM ranks WHERE level < ? ORDER BY level DESC'),
		delete: db.prepare('DELETE FROM ranks WHERE id = ?'),
		clearPerms: db.prepare('DELETE FROM rank_permissions WHERE rank_id = ?'),
		addPerm: db.prepare('INSERT INTO rank_permissions (rank_id, permission) VALUES (?, ?)'),
		clearRoles: db.prepare('DELETE FROM rank_roles WHERE rank_id = ? AND guild_id = ?'),
		addRole: db.prepare('INSERT INTO rank_roles (rank_id, guild_id, role_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING'),
		byName: db.prepare('SELECT id FROM ranks WHERE lower(name) = lower(?) AND id != ?'),
		directOf: db.prepare('SELECT rank_id FROM user_ranks WHERE discord_id = ?'),
		direct: db.prepare('SELECT discord_id, rank_id, added_by, added_at FROM user_ranks ORDER BY added_at'),
		assign: db.prepare('INSERT INTO user_ranks (discord_id, rank_id, added_by, added_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING'),
		unassign: db.prepare('DELETE FROM user_ranks WHERE discord_id = ? AND rank_id = ?'),
	};

	const storedOf = async id => (await q.perms.all(id)).map(r => r.permission);
	const ownOf = async row => (row.all_permissions ? everything() : storedOf(row.id));

	// Permissions a rank gets from the ranks below it (when it inherits): [{ permission, from }]
	async function inheritedOf(row, own) {
		if (!row.inherit) return [];
		const seen = new Set(own);
		const out = [];
		for (const lower of await q.lower.all(row.level)) {
			for (const permission of await ownOf(lower)) {
				if (seen.has(permission)) continue;
				seen.add(permission);
				out.push({ permission, from: lower.name });
			}
		}
		return out;
	}

	async function hydrate(row) {
		const own = await ownOf(row);
		const inherited = await inheritedOf(row, own);
		return {
			id: row.id,
			name: row.name,
			level: row.level,
			color: row.color,
			inherit: Boolean(row.inherit),
			syncRoles: Boolean(row.sync_roles),
			freeOrder: Boolean(row.free_order),
			allPermissions: Boolean(row.all_permissions),
			permissions: own,
			inherited,
			effectivePermissions: [...own, ...inherited.map(i => i.permission)],
			roles: (await q.roles.all(row.id)).map(r => ({ guildId: r.guild_id, roleId: r.role_id })),
			createdAt: row.created_at,
			updatedAt: row.updated_at,
		};
	}

	// Every rank with its permissions and roles in three queries, whatever the number of ranks. One at a time:
	// callers asking together share the same read. (Loading the ranks one by one took about ten queries per rank;
	// a page listing 37 servers asked for the list 37 times at once and used up every database connection.)
	let loading = null;
	function loadAll() {
		loading ??= (async () => {
			const [rows, perms, roles] = await Promise.all([q.all.all(), q.allPerms.all(), q.allRoles.all()]);
			const permsOf = new Map();
			for (const { rank_id: id, permission } of perms) permsOf.set(id, [...(permsOf.get(id) ?? []), permission]);
			for (const row of rows) if (row.all_permissions) permsOf.set(row.id, everything());
			const rolesOf = new Map();
			for (const r of roles) rolesOf.set(r.rank_id, [...(rolesOf.get(r.rank_id) ?? []), { guildId: r.guild_id, roleId: r.role_id }]);
			// rows are sorted from the highest level down: the ranks below one are the ones after it with a lower level
			return rows.map((row) => {
				const own = permsOf.get(row.id) ?? [];
				const inherited = [];
				if (row.inherit) {
					const seen = new Set(own);
					for (const lower of rows) {
						if (lower.level >= row.level) continue;
						for (const permission of permsOf.get(lower.id) ?? []) {
							if (seen.has(permission)) continue;
							seen.add(permission);
							inherited.push({ permission, from: lower.name });
						}
					}
				}
				return {
					id: row.id,
					name: row.name,
					level: row.level,
					color: row.color,
					inherit: Boolean(row.inherit),
					syncRoles: Boolean(row.sync_roles),
					freeOrder: Boolean(row.free_order),
					allPermissions: Boolean(row.all_permissions),
					permissions: own,
					inherited,
					effectivePermissions: [...own, ...inherited.map(i => i.permission)],
					roles: rolesOf.get(row.id) ?? [],
					createdAt: row.created_at,
					updatedAt: row.updated_at,
				};
			});
		})().finally(() => {
			loading = null;
		});
		return loading;
	}
	// Each caller gets its own copies: the shared read is never changed by one of them
	const copyOf = rank => ({ ...rank, permissions: [...rank.permissions], inherited: rank.inherited.map(i => ({ ...i })), effectivePermissions: [...rank.effectivePermissions], roles: rank.roles.map(r => ({ ...r })) });

	async function getOrThrow(id) {
		const row = await q.get.get(id);
		if (!row) throw new NotFoundError('Rang introuvable.');
		return hydrate(row);
	}

	function validate({ name, level, color, permissions }) {
		if (name !== undefined && (typeof name !== 'string' || !name.trim() || name.length > 50)) {
			throw new ValidationError('Le nom du rang doit faire 1 à 50 caractères.');
		}
		if (level !== undefined && (!Number.isInteger(level) || level < 0 || level > 100)) {
			throw new ValidationError('Le niveau doit être un entier entre 0 et 100.');
		}
		if (color !== undefined && color !== null && !/^#[0-9a-f]{6}$/i.test(color)) {
			throw new ValidationError('La couleur doit ressembler à #5865f2.');
		}
		if (permissions !== undefined) {
			if (!Array.isArray(permissions)) throw new ValidationError('permissions doit être une liste.');
			const unknown = permissions.filter(p => !isKnownPermission(p));
			if (unknown.length) throw new ValidationError(`Permissions inconnues : ${unknown.join(', ')}`);
		}
	}

	// --- Anti-escalation rules -------------------------------------------------------------
	function requirePermission(actor, permission) {
		if (!actor.can(permission)) throw new ForbiddenError(`Permission manquante : ${permission}`);
	}

	function requireBelow(actor, level) {
		if (!actor.isOwner && level >= actor.level) {
			throw new ForbiddenError(`Tu ne peux gérer que des rangs de niveau inférieur au tien (${actor.level}).`);
		}
	}

	function requireHeld(actor, permissions) {
		const missing = permissions.filter(p => !actor.can(p));
		if (missing.length) throw new ForbiddenError(`Tu ne peux pas donner des permissions que tu n’as pas : ${missing.join(', ')}`);
	}

	async function assertUniqueName(name, id = -1) {
		if (await q.byName.get(name.trim(), id)) throw new ConflictError(`Un rang nommé « ${name.trim()} » existe déjà.`);
	}

	function record(actor, action, target, details) {
		return audit?.record({ actorId: actor.id, source: actor.source ?? 'panel', action, target: String(target), details });
	}

	function invalidate(userId) {
		if (userId) cache.delete(userId);
		else cache.clear();
	}

	async function computeRanks(userId) {
		const rankIds = new Set((await q.directOf.all(userId)).map(r => r.rank_id));

		const mainGuildId = await getMainGuildId();
		if (mainGuildId) {
			const roleIds = await getMemberRoleIds(mainGuildId, userId);
			if (roleIds?.length) {
				const placeholders = roleIds.map(() => '?').join(',');
				const rows = await db.prepare(`SELECT DISTINCT rank_id FROM rank_roles WHERE guild_id = ? AND role_id IN (${placeholders})`)
					.all(mainGuildId, ...roleIds);
				for (const row of rows) rankIds.add(row.rank_id);
			}
		}

		if (!rankIds.size) return [];
		return (await loadAll()).filter(rank => rankIds.has(rank.id)).map(copyOf);
	}

	const service = {
		system: SYSTEM,

		// Number of ranks, without loading each one with its permissions and roles
		async count() {
			return (await q.count.get()).n;
		},

		async list() {
			return (await loadAll()).map(copyOf);
		},

		get: getOrThrow,

		async resolve(userId) {
			userId = String(userId);
			if (userId === ownerId) return createPrincipal({ id: userId, isOwner: true });

			const cached = cache.get(userId);
			if (cached && now() - cached.at < CACHE_TTL_MS) return cached.principal;

			const userRanks = await computeRanks(userId);
			const principal = createPrincipal({
				id: userId,
				level: Math.max(0, ...userRanks.map(r => r.level)),
				permissions: userRanks.flatMap(r => r.effectivePermissions),
				ranks: userRanks.map(({ id, name, level, color }) => ({ id, name, level, color })),
			});
			cache.set(userId, { at: now(), principal });
			return principal;
		},

		// A permission ticked on one of the ranks of this person. Being the owner, "every permission" or what comes
		// from the ranks below does not count (to be ignored by the automod must be a choice)
		async hasTicked(userId, permission) {
			for (const rank of await computeRanks(String(userId))) {
				if (!rank.allPermissions && (await storedOf(rank.id)).includes(permission)) return true;
			}
			return false;
		},

		invalidate,

		async create(actor, { name, level, color = null, permissions = [], inherit = false, syncRoles = true, freeOrder = false, allPermissions = false }) {
			requirePermission(actor, 'ranks.manage');
			validate({ name, level, color, permissions });
			requireBelow(actor, level);
			requireHeld(actor, allPermissions ? everything() : permissions);
			await assertUniqueName(name);
			// What it would inherit must also be something the actor could give
			if (inherit) requireHeld(actor, (await inheritedOf({ inherit: 1, level }, permissions)).map(i => i.permission));

			const id = await db.transaction(async () => {
				const at = now();
				const { lastInsertRowid } = await q.insert.run(name.trim(), level, color, inherit ? 1 : 0, syncRoles ? 1 : 0, freeOrder ? 1 : 0, allPermissions ? 1 : 0, at, at);
				for (const permission of new Set(permissions)) await q.addPerm.run(lastInsertRowid, permission);
				return Number(lastInsertRowid);
			})();

			const rank = await getOrThrow(id);
			await record(actor, 'ranks.create', id, { name: rank.name, level, ...(allPermissions ? { allPermissions } : { permissions: rank.permissions }) });
			return rank;
		},

		async update(actor, id, patch) {
			requirePermission(actor, 'ranks.manage');
			const rank = await getOrThrow(id);
			validate(patch);
			requireBelow(actor, rank.level);
			if (patch.level !== undefined) requireBelow(actor, patch.level);
			if (patch.name !== undefined) await assertUniqueName(patch.name, id);

			const allPermissions = patch.allPermissions !== undefined ? Boolean(patch.allPermissions) : rank.allPermissions;
			// Option going off without a new list: back to the list it had before
			const next = new Set(allPermissions ? everything() : patch.permissions ?? await storedOf(id));
			const added = [...next].filter(p => !rank.permissions.includes(p));
			const removed = rank.permissions.filter(p => !next.has(p));
			requireHeld(actor, [...added, ...removed]);
			// "Every permission" is a promise for the future ones too: only someone who has them all makes it
			if (allPermissions && !rank.allPermissions) requireHeld(actor, everything());
			const inherit = patch.inherit !== undefined ? Boolean(patch.inherit) : rank.inherit;
			const syncRoles = patch.syncRoles !== undefined ? Boolean(patch.syncRoles) : rank.syncRoles;
			// Roles of this rank placed by hand on each server: the sync never moves them
			const freeOrder = patch.freeOrder !== undefined ? Boolean(patch.freeOrder) : rank.freeOrder;
			if (inherit && (!rank.inherit || patch.level !== undefined)) {
				requireHeld(actor, (await inheritedOf({ inherit: 1, level: patch.level ?? rank.level }, [...next])).map(i => i.permission));
			}

			await db.transaction(async () => {
				await q.update.run(
					patch.name?.trim() ?? rank.name,
					patch.level ?? rank.level,
					patch.color !== undefined ? patch.color : rank.color,
					inherit ? 1 : 0,
					syncRoles ? 1 : 0,
					freeOrder ? 1 : 0,
					allPermissions ? 1 : 0,
					now(),
					id,
				);
				// The list shown with the option on is only what it gives: the one kept underneath stays
				if (patch.permissions !== undefined && !allPermissions) {
					await q.clearPerms.run(id);
					for (const permission of new Set(patch.permissions)) await q.addPerm.run(id, permission);
				}
			})();
			invalidate();

			const updated = await getOrThrow(id);
			await record(actor, 'ranks.update', id, {
				name: updated.name,
				...(patch.name !== undefined && patch.name !== rank.name ? { renamedFrom: rank.name } : {}),
				...(patch.level !== undefined && patch.level !== rank.level ? { level: [rank.level, patch.level] } : {}),
				...(added.length ? { added } : {}),
				...(removed.length ? { removed } : {}),
				...(inherit !== rank.inherit ? { inherit } : {}),
				...(syncRoles !== rank.syncRoles ? { syncRoles } : {}),
				...(freeOrder !== rank.freeOrder ? { freeOrder } : {}),
				...(allPermissions !== rank.allPermissions ? { allPermissions } : {}),
			});
			return updated;
		},

		// Same permissions and options under a new name (no Discord role linked)
		async duplicate(actor, id, { name, level } = {}) {
			const rank = await getOrThrow(id);
			let copyName = String(name ?? '').trim() || `${rank.name} (copie)`;
			for (let i = 2; !name && await q.byName.get(copyName, -1); i++) copyName = `${rank.name} (copie ${i})`;
			return service.create(actor, { name: copyName.slice(0, 50), level: level ?? Math.max(0, rank.level - 1), color: rank.color, permissions: rank.allPermissions ? rank.permissions.filter(p => p !== 'automod.bypass') : rank.permissions, inherit: rank.inherit, syncRoles: rank.syncRoles, freeOrder: rank.freeOrder, allPermissions: rank.allPermissions });
		},

		async remove(actor, id) {
			requirePermission(actor, 'ranks.manage');
			const rank = await getOrThrow(id);
			requireBelow(actor, rank.level);
			await q.delete.run(id);
			invalidate();
			await record(actor, 'ranks.delete', id, { name: rank.name });
		},

		// Replaces the Discord roles (of the main server) that grant this rank
		async setRoleLinks(actor, id, roleIds) {
			requirePermission(actor, 'ranks.manage');
			const rank = await getOrThrow(id);
			requireBelow(actor, rank.level);
			// Linking a role hands the rank (and its permissions) to whoever holds that role
			requireHeld(actor, rank.effectivePermissions);
			const mainGuildId = await getMainGuildId();
			if (!mainGuildId) throw new ValidationError('Choisis d’abord le serveur principal.');
			if (!Array.isArray(roleIds) || roleIds.some(r => typeof r !== 'string' || !r)) {
				throw new ValidationError('roleIds doit être une liste d’ID de rôles.');
			}
			// @everyone has the server's id: linking it would give the rank to every member
			if (roleIds.includes(mainGuildId)) throw new ValidationError('Le rôle @everyone ne peut pas donner de rang.');

			await db.transaction(async () => {
				await q.clearRoles.run(id, mainGuildId);
				for (const roleId of new Set(roleIds)) await q.addRole.run(id, mainGuildId, roleId);
			})();
			invalidate();
			await record(actor, 'ranks.roles', id, { name: rank.name, roles: [...new Set(roleIds)] });
			return getOrThrow(id);
		},

		async listDirectAssignments() {
			return (await q.direct.all()).map(r => ({ discordId: r.discord_id, rankId: r.rank_id, addedBy: r.added_by, addedAt: r.added_at }));
		},

		async assignDirect(actor, userId, rankId) {
			return changeDirect(actor, userId, rankId, true);
		},

		async unassignDirect(actor, userId, rankId) {
			return changeDirect(actor, userId, rankId, false);
		},
	};

	async function changeDirect(actor, userId, rankId, assign) {
		userId = String(userId);
		requirePermission(actor, 'members.assign');
		if (!/^\d{17,20}$/.test(userId)) throw new ValidationError('ID Discord invalide.');
		if (userId === actor.id && !actor.isOwner) throw new ForbiddenError('Tu ne peux pas modifier tes propres rangs.');
		if (userId === ownerId) throw new ForbiddenError('Le chef du réseau a déjà toutes les permissions.');
		const rank = await getOrThrow(rankId);
		requireBelow(actor, rank.level);
		if (assign) requireHeld(actor, rank.effectivePermissions);

		if (!actor.isOwner) {
			// Resolve without cache: the target's level must be strictly below ours
			invalidate(userId);
			const target = await service.resolve(userId);
			if (target.level >= actor.level) throw new ForbiddenError('Tu ne peux pas modifier les rangs de quelqu’un de niveau égal ou supérieur au tien.');
		}

		if (assign) await q.assign.run(userId, rankId, actor.id, now());
		else await q.unassign.run(userId, rankId);
		invalidate(userId);
		await record(actor, assign ? 'ranks.assign' : 'ranks.unassign', userId, { rank: rank.name, rankId });
	}

	return service;
}
