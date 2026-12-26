import crypto from 'node:crypto';
import { listPermissions } from '../../core/permissions.js';
import { NotFoundError, ForbiddenError } from '../../core/errors.js';
import { MIRROR } from '../../core/logRouting.js';
import { auditTitle, auditTypes } from '../../core/describe.js';
import { listStaff } from '../../core/staffActivity.js';
import { fetchUsers } from './helpers.js';

const SNOWFLAKE = { type: 'string', pattern: '^\\d{17,20}$' };
const idParam = { type: 'object', properties: { id: SNOWFLAKE }, required: ['id'] };
const confirmBody = { type: 'object', properties: { confirm: { type: 'boolean' } } };

// Administrator: the bot moderates, logs, manages staff roles, tickets and role permissions on every server
export const BOT_PERMISSIONS = '8';

// Routes of the socle: identity, overview, network, ranks, panel members, log routing, audit, sessions
export function registerPanelRoutes(app, { core, runtime }) {
	const { network, ranks, logs, audit, sessions, executor } = core;

	// Audit entries only store IDs: add the Discord name of each author for display
	async function withActorNames(entries) {
		const ids = [...new Set(entries.map(e => e.actorId).filter(id => /^\d{17,20}$/.test(id)))];
		const users = await fetchUsers(executor, ids);
		const guilds = new Map((await network.list()).map(g => [g.id, g.name]));
		return entries.map(e => ({ ...e, title: auditTitle(e.action), guildName: e.guildId ? guilds.get(e.guildId) ?? null : null, actorName: users.get(e.actorId)?.globalName ?? users.get(e.actorId)?.username ?? null }));
	}

	// --- Identity & overview ---------------------------------------------------------------
	app.get('/api/me', { config: { permission: null } }, async (request) => {
		const { actor, session } = request;
		const user = session ? { username: session.username, avatar: session.avatar } : await executor.getUser(actor.id).catch(() => null);
		return {
			user: { id: actor.id, username: user?.username ?? user?.globalName ?? null, avatar: user?.avatar ?? null },
			isOwner: actor.isOwner,
			level: Number.isFinite(actor.level) ? actor.level : null,
			permissions: actor.permissions,
			ranks: actor.ranks,
			sessionExpiresAt: session?.expiresAt ?? null,
			apiKey: actor.apiKey ?? null,
		};
	});

	// Shared template variables, for the « Variables » button of the message editors
	app.get('/api/variables', {
		config: { permission: null },
		schema: { querystring: { type: 'object', properties: { scope: { type: 'string', enum: ['member', 'server'] } } } },
	}, async request => ({ groups: await core.variables.catalog(request.query.scope ?? 'member', request.actor) }));

	// Custom emojis of the network servers, for the emoji picker
	app.get('/api/emojis', { config: { permission: null } }, async () => ({
		guilds: await Promise.all((await network.list()).filter(g => g.status === 'active' && g.botPresent).map(async g => ({
			id: g.id, name: g.name, icon: g.icon ?? null, isMain: g.isMain,
			emojis: await executor.listEmojis(g.id).catch(() => []),
			stickers: await executor.listStickers(g.id).catch(() => []),
		}))),
	}));

	app.get('/api/overview', { config: { permission: null } }, async (request) => {
		const guilds = await network.list();
		return {
			bot: executor.status(),
			app: runtime.info(),
			network: {
				main: await network.getMain(),
				active: guilds.filter(g => g.status === 'active').length,
				pending: guilds.filter(g => g.status === 'pending' && g.botPresent).length,
				removed: guilds.filter(g => g.status === 'removed').length,
			},
			ranks: await ranks.count(),
			recent: request.actor.can('audit.view') ? await withActorNames(await audit.query({ limit: 8 })) : null,
		};
	});

	// --- Network -----------------------------------------------------------------------------
	// Every page with a server picker (tickets, suggestions, stats...) reads this list: open to any panel user,
	// the dates of the network history stay behind network.view
	app.get('/api/network', { config: { permission: null } }, async (request) => {
		const full = request.actor.can('network.view');
		return (await network.list()).map((g) => {
			const guild = { ...g, icon: executor.guildIcon(g.id) ?? g.icon };
			if (full) return guild;
			const { id, name, icon, status, isMain, botPresent } = guild;
			return { id, name, icon, status, isMain, botPresent };
		});
	});

	// Invite link with exactly the permissions the bot needs (moderation, logs, staff roles, tickets)
	app.get('/api/network/invite', { config: { permission: 'network.manage' } }, async () => {
		const url = new URL('https://discord.com/oauth2/authorize');
		url.search = new URLSearchParams({
			client_id: core.config.APP_ID,
			permissions: BOT_PERMISSIONS,
			integration_type: '0',
			scope: 'bot applications.commands',
		}).toString();
		return { url: url.toString(), configured: Boolean(core.config.APP_ID) };
	});

	app.post('/api/network/:id/activate', { config: { permission: 'network.manage' }, schema: { params: idParam } }, async (request) => {
		return await network.activate(request.actor, request.params.id);
	});

	app.post('/api/network/:id/remove', { config: { permission: 'network.manage', confirm: true }, schema: { params: idParam, body: confirmBody } }, async (request) => {
		return await network.remove(request.actor, request.params.id);
	});

	app.post('/api/network/:id/main', { config: { permission: 'network.manage', confirm: true }, schema: { params: idParam, body: confirmBody } }, async (request) => {
		return await network.setMain(request.actor, request.params.id);
	});

	app.get('/api/network/:id/channels', { config: { permission: 'logs.manage' }, schema: { params: idParam } }, async (request) => {
		if (!await network.find(request.params.id)) throw new NotFoundError('Serveur introuvable.');
		return executor.listTextChannels(request.params.id);
	});

	// --- Ranks -------------------------------------------------------------------------------
	const rankBody = {
		type: 'object',
		properties: {
			name: { type: 'string', minLength: 1, maxLength: 50 },
			level: { type: 'integer', minimum: 0, maximum: 100 },
			color: { type: ['string', 'null'] },
			permissions: { type: 'array', items: { type: 'string' }, maxItems: 200 },
			inherit: { type: 'boolean' },
			syncRoles: { type: 'boolean' },
			freeOrder: { type: 'boolean' },
			allPermissions: { type: 'boolean' },
		},
		additionalProperties: false,
	};
	const rankIdParam = { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] };

	app.get('/api/ranks', { config: { permission: 'ranks.view' } }, async () => {
		const mainId = await network.getMainId();
		return {
			ranks: await ranks.list(),
			permissions: listPermissions(),
			mainGuildId: mainId,
			roles: mainId ? await executor.listRoles(mainId) : [],
		};
	});

	app.post('/api/ranks', { config: { permission: 'ranks.manage' }, schema: { body: { ...rankBody, required: ['name', 'level'] } } }, async (request, reply) => {
		reply.code(201);
		return await ranks.create(request.actor, request.body);
	});

	app.patch('/api/ranks/:id', { config: { permission: 'ranks.manage' }, schema: { params: rankIdParam, body: rankBody } }, async (request) => {
		return await ranks.update(request.actor, request.params.id, request.body);
	});

	app.post('/api/ranks/:id/duplicate', {
		config: { permission: 'ranks.manage' },
		schema: { params: rankIdParam, body: { type: 'object', properties: { name: { type: 'string', maxLength: 50 }, level: { type: 'integer', minimum: 0, maximum: 100 } } } },
	}, async (request, reply) => {
		reply.code(201);
		return await ranks.duplicate(request.actor, request.params.id, request.body ?? {});
	});

	// The rank's role copied (created if needed) and linked on every other server
	app.post('/api/ranks/:id/copy-role', { config: { permission: 'ranks.manage' }, schema: { params: rankIdParam } }, async (request) => {
		const result = await core.staffSync.copyRoleToNetwork(request.actor, request.params.id);
		core.staffSync.syncAll().catch(() => null);
		return result;
	});

	app.delete('/api/ranks/:id', { config: { permission: 'ranks.manage', confirm: true }, schema: { params: rankIdParam } }, async (request) => {
		await ranks.remove(request.actor, request.params.id);
		return { ok: true };
	});

	app.put('/api/ranks/:id/roles', {
		config: { permission: 'ranks.manage' },
		schema: { params: rankIdParam, body: { type: 'object', properties: { roleIds: { type: 'array', items: SNOWFLAKE, maxItems: 50 } }, required: ['roleIds'] } },
	}, async (request) => {
		return await ranks.setRoleLinks(request.actor, request.params.id, request.body.roleIds);
	});

	// --- Panel members: who has which rank, and how ------------------------------------------
	app.get('/api/members', { config: { permission: 'ranks.view' } }, async () => await listStaff({ ranks, network, executor }));

	const memberParams = { type: 'object', properties: { userId: SNOWFLAKE, rankId: { type: 'integer' } }, required: ['userId'] };

	app.post('/api/members/:userId/ranks', {
		config: { permission: 'members.assign' },
		schema: { params: memberParams, body: { type: 'object', properties: { rankId: { type: 'integer' } }, required: ['rankId'] } },
	}, async (request) => {
		await ranks.assignDirect(request.actor, request.params.userId, request.body.rankId);
		return { ok: true };
	});

	app.delete('/api/members/:userId/ranks/:rankId', { config: { permission: 'members.assign' }, schema: { params: memberParams } }, async (request) => {
		await ranks.unassignDirect(request.actor, request.params.userId, request.params.rankId);
		return { ok: true };
	});

	app.get('/api/users/:id', { config: { permission: 'ranks.view' }, schema: { params: idParam } }, async (request) => {
		const user = await executor.getUser(request.params.id);
		if (!user) throw new NotFoundError('Utilisateur Discord inconnu.');
		return user;
	});

	// --- Log routing -------------------------------------------------------------------------
	app.get('/api/logs', { config: { permission: 'logs.manage' } }, async () => {
		const guilds = (await network.list()).filter(g => g.botPresent && g.status !== 'removed');
		return {
			categories: logs.categories(),
			packs: logs.packs(),
			mainGuildId: await network.getMainId(),
			guilds: await Promise.all(guilds.map(async g => ({ id: g.id, name: g.name, isMain: g.isMain, status: g.status, routes: await logs.routes(g.id) }))),
			mirror: await logs.routes(MIRROR),
		};
	});

	app.put('/api/logs/:guildId/:category', {
		config: { permission: 'logs.manage' },
		schema: {
			params: { type: 'object', properties: { guildId: { type: 'string', pattern: '^(\\d{17,20}|\\*)$' }, category: { type: 'string', maxLength: 80 } }, required: ['guildId', 'category'] },
			// channelId "0" turns one type ("category:type") off
			body: { type: 'object', properties: { channelId: { anyOf: [{ type: 'null' }, SNOWFLAKE, { type: 'string', const: '0' }] }, enabled: { type: 'boolean' } }, required: ['channelId'] },
		},
	}, async (request) => {
		const { guildId, category } = request.params;
		return await logs.setRoute(request.actor, guildId, category, request.body.channelId, request.body.enabled ?? true);
	});

	// Ready-made layout: private "Logs" category and its channels, readable by the ranks that see logs
	app.post('/api/logs/:guildId/pack', {
		config: { permission: 'logs.manage' },
		schema: {
			params: { type: 'object', properties: { guildId: SNOWFLAKE }, required: ['guildId'] },
			body: { type: 'object', required: ['pack'], properties: { pack: { type: 'string', maxLength: 30 }, categoryName: { type: 'string', maxLength: 100 } } },
		},
	}, async (request) => {
		const { guildId } = request.params;
		const readers = new Set((await ranks.list()).filter(r => ['logs.manage', 'events.view', 'audit.view'].some(p => r.effectivePermissions.includes(p))).map(r => r.id));
		const staffRoleIds = [...new Set([...await core.staffSync.linksOf(guildId)].filter(([rankId]) => readers.has(rankId)).flatMap(([, roleIds]) => roleIds))];
		return await logs.applyPack(request.actor, guildId, request.body.pack, { categoryName: request.body.categoryName, staffRoleIds });
	});

	app.post('/api/logs/:guildId/all', {
		config: { permission: 'logs.manage' },
		schema: {
			params: { type: 'object', properties: { guildId: { type: 'string', pattern: '^(\\d{17,20}|\\*)$' } }, required: ['guildId'] },
			body: { type: 'object', required: ['channelId'], properties: { channelId: SNOWFLAKE } },
		},
	}, async (request) => await logs.routeAll(request.actor, request.params.guildId, request.body.channelId));

	// --- Audit -------------------------------------------------------------------------------
	app.get('/api/audit', {
		config: { permission: 'audit.view' },
		schema: {
			querystring: {
				type: 'object',
				properties: {
					actorId: { type: 'string' }, action: { type: 'string' }, guildId: { type: 'string' },
					from: { type: 'integer' }, to: { type: 'integer' }, before: { type: 'integer' }, limit: { type: 'integer', minimum: 1, maximum: 200 },
					source: { type: 'string', enum: ['bot', 'panel', 'native', 'system'] }, search: { type: 'string', maxLength: 100 },
				},
			},
		},
	}, async (request) => {
		return withActorNames(await audit.query(request.query));
	});

	// Every kind of action that exists (for the filter) and who did how much over a period
	app.get('/api/audit/summary', {
		config: { permission: 'audit.view' },
		schema: { querystring: { type: 'object', properties: { actorId: { type: 'string' }, days: { type: 'integer', minimum: 1, maximum: 365 } } } },
	}, async (request) => {
		const days = request.query.days ?? 7;
		const summary = await audit.summary({ from: Date.now() - days * 86_400_000, actorId: request.query.actorId });
		const users = await fetchUsers(executor, summary.actors.map(a => a.actorId).filter(id => /^\d{17,20}$/.test(id)));
		const labels = new Map(logs.categories().map(c => [c.key, c.label.replace(/\s*\(.*\)$/, '')]));
		const known = Object.keys(auditTypes()).sort();
		return {
			days, total: summary.total,
			actors: summary.actors.map(a => ({ ...a, name: users.get(a.actorId)?.globalName ?? users.get(a.actorId)?.username ?? null })),
			categories: summary.categories.map(c => ({ ...c, label: labels.get(c.category) ?? c.category })),
			all: known.map(key => ({ key, label: labels.get(key) ?? key })),
		};
	});

	// --- Sessions ----------------------------------------------------------------------------
	app.get('/api/sessions', { config: { permission: null, apiKey: false }, schema: { querystring: { type: 'object', properties: { all: { type: 'boolean' } } } } }, async (request) => {
		const all = request.query.all && request.actor.can('sessions.manage');
		return (await sessions.list(all ? undefined : request.actor.id)).map(s => ({ ...s, id: undefined, key: sessionKey(s.id), current: s.id === request.session.id }));
	});

	app.delete('/api/sessions/:key', { config: { permission: null, apiKey: false } }, async (request) => {
		const target = (await sessions.list()).find(s => sessionKey(s.id) === request.params.key);
		if (!target) throw new NotFoundError('Session introuvable.');
		if (target.discordId !== request.actor.id) {
			if (!request.actor.can('sessions.manage')) throw new ForbiddenError('Permission manquante : sessions.manage');
			const owner = await ranks.resolve(target.discordId);
			if (!request.actor.isOwner && owner.level >= request.actor.level) throw new ForbiddenError('Tu ne peux pas révoquer les sessions de quelqu’un de niveau égal ou supérieur au tien.');
		}
		await sessions.revoke(target.id);
		await audit.record({ actorId: request.actor.id, source: 'panel', action: 'panel.session_revoked', target: target.discordId, details: { username: target.username } });
		return { ok: true };
	});

}

// Session ids are secrets: the API only exposes a derived key
function sessionKey(id) {
	return crypto.createHash('sha256').update(id).digest('base64url').slice(0, 16);
}
