import { networkTargets, resolveNames, snowflake } from './helpers.js';

const idParam = { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } };
const guildParam = { type: 'object', required: ['guildId'], properties: { guildId: snowflake } };

// Roles members claim on Discord: panels of each server, requests to decide on. Messages of the bot to edit.
export function registerRoleClaimRoutes(app, { core }) {
	const { roleClaims, botMessages, executor } = core;

	app.get('/api/role-claims', { config: { permission: 'roleclaims.view' } }, async () => {
		const [guilds, pending] = await Promise.all([networkTargets(core), roleClaims.pendingCounts()]);
		return {
			guilds: await Promise.all(guilds.map(async g => ({
				...g,
				pending: pending[g.id] ?? 0,
				roles: (await executor.listRoles(g.id)).map(({ id, name, color, position, editable, dangerous }) => ({ id, name, color, position, editable, dangerous })),
			}))),
		};
	});
	app.get('/api/role-claims/requests', {
		config: { permission: 'roleclaims.view' },
		schema: { querystring: { type: 'object', properties: { guildId: snowflake, status: { type: 'string', enum: ['pending', 'approved', 'rejected', 'cancelled'] } } } },
	}, async (request) => {
		const claims = await roleClaims.claims(request.actor, request.query);
		const names = await resolveNames(executor, claims.flatMap(c => [c.userId, c.reviewedBy].filter(Boolean)));
		return { claims: claims.map(c => ({ ...c, user: names.get(c.userId) ?? null, reviewer: c.reviewedBy ? names.get(c.reviewedBy) ?? null : null })) };
	});
	app.post('/api/role-claims/requests/:id/review', {
		config: { permission: 'roleclaims.review' },
		schema: { params: idParam, body: { type: 'object', required: ['approved'], properties: { approved: { type: 'boolean' }, reason: { type: 'string', maxLength: 500 } } } },
	}, async request => roleClaims.review(request.actor, request.params.id, request.body.approved, request.body.reason ?? ''));

	app.get('/api/role-claims/:guildId/panels', { config: { permission: 'roleclaims.view' }, schema: { params: guildParam } }, async request => ({
		panels: await roleClaims.panels(request.actor, request.params.guildId),
	}));
	app.put('/api/role-claims/:guildId/panels', { config: { permission: 'roleclaims.manage' }, schema: { params: guildParam, body: { type: 'object' } } }, async request => (
		roleClaims.save(request.actor, request.params.guildId, request.body)
	));
	app.post('/api/role-claims/panels/:id/repost', { config: { permission: 'roleclaims.manage' }, schema: { params: idParam } }, async request => roleClaims.repost(request.actor, request.params.id));
	app.post('/api/role-claims/panels/:id/copy', {
		config: { permission: 'roleclaims.manage' },
		schema: { params: idParam, body: { type: 'object', required: ['guildId'], properties: { guildId: snowflake } } },
	}, async request => roleClaims.copy(request.actor, request.params.id, request.body.guildId));
	app.delete('/api/role-claims/panels/:id', { config: { permission: 'roleclaims.manage' }, schema: { params: idParam } }, async (request) => {
		await roleClaims.remove(request.actor, request.params.id);
		return { ok: true };
	});

	// --- Messages of the bot -------------------------------------------------------------------
	const messageParams = { type: 'object', required: ['guildId', 'channelId', 'messageId'], properties: { guildId: snowflake, channelId: snowflake, messageId: snowflake } };
	const manage = { permission: 'botmessages.manage' };
	const named = async (message) => {
		const names = await resolveNames(executor, message.versions.map(v => v.editedBy));
		return { ...message, versions: message.versions.map(v => ({ ...v, author: names.get(v.editedBy) ?? null })) };
	};
	app.get('/api/bot-messages/servers', { config: manage }, async () => ({ guilds: (await networkTargets(core)).map(({ id, name, channels }) => ({ id, name, channels })) }));
	app.get('/api/bot-messages/find', {
		config: manage,
		schema: { querystring: { type: 'object', required: ['link'], properties: { link: { type: 'string', maxLength: 300 } } } },
	}, async request => named(await botMessages.find(request.actor, request.query.link)));
	app.get('/api/bot-messages', {
		config: manage,
		schema: { querystring: { type: 'object', required: ['guildId'], properties: { guildId: snowflake, channelId: snowflake, before: snowflake } } },
	}, async request => botMessages.list(request.actor, request.query));
	app.get('/api/bot-messages/:guildId/:channelId/:messageId', { config: manage, schema: { params: messageParams } }, async request => named(await botMessages.get(request.actor, request.params)));
	app.put('/api/bot-messages/:guildId/:channelId/:messageId', { config: manage, schema: { params: messageParams, body: { type: 'object' } } }, async request => (
		named(await botMessages.edit(request.actor, request.params, request.body))
	));
}
