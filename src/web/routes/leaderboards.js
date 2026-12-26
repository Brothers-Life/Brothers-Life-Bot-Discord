import { networkTargets, snowflake } from './helpers.js';
import { CYCLES } from '../../core/leaderboards.js';

const idParam = { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } };
const guildParam = { type: 'object', required: ['guildId'], properties: { guildId: snowflake } };
const view = { permission: 'leaderboards.view' };
const manage = { permission: 'leaderboards.manage' };

// Rankings and contests of each server: their settings, live preview, standings and past rounds
export function registerLeaderboardRoutes(app, { core }) {
	const { leaderboards, executor } = core;

	app.get('/api/leaderboards', { config: view }, async (request) => {
		const [guilds, metrics, companies] = await Promise.all([networkTargets(core), leaderboards.catalog(request.actor), leaderboards.companies(request.actor).catch(() => ({ list: [], sectors: [] }))]);
		return {
			guilds: await Promise.all(guilds.map(async g => ({
				...g,
				roles: (await executor.listRoles(g.id)).map(({ id, name, color, position, editable, dangerous }) => ({ id, name, color, position, editable, dangerous })),
			}))),
			metrics,
			companies: companies.list,
			sectors: companies.sectors,
			cycles: CYCLES,
		};
	});
	app.get('/api/leaderboards/:guildId', { config: view, schema: { params: guildParam } }, async request => ({
		boards: await leaderboards.list(request.actor, request.params.guildId),
	}));
	app.put('/api/leaderboards/:guildId', {
		config: manage,
		schema: {
			params: guildParam,
			body: { type: 'object', required: ['name', 'config'], properties: { id: { type: 'integer' }, name: { type: 'string', maxLength: 80 }, enabled: { type: 'boolean' }, channelId: { anyOf: [{ type: 'null' }, snowflake] }, config: { type: 'object' } } },
		},
	}, async request => leaderboards.save(request.actor, request.params.guildId, request.body));
	app.post('/api/leaderboards/:guildId/preview', { config: manage, schema: { params: guildParam, body: { type: 'object' } } }, async request => (
		leaderboards.preview(request.actor, request.params.guildId, request.body)
	));

	app.get('/api/leaderboards/boards/:id/standings', { config: view, schema: { params: idParam } }, async request => leaderboards.standings(request.actor, request.params.id));
	app.post('/api/leaderboards/boards/:id/refresh', { config: manage, schema: { params: idParam } }, async request => leaderboards.refreshNow(request.actor, request.params.id));
	app.post('/api/leaderboards/boards/:id/end', { config: manage, schema: { params: idParam } }, async request => leaderboards.endNow(request.actor, request.params.id));
	app.delete('/api/leaderboards/boards/:id', { config: manage, schema: { params: idParam } }, async (request) => {
		await leaderboards.remove(request.actor, request.params.id);
		return { ok: true };
	});
}
