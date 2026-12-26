import { networkTargets, resolveNames } from './helpers.js';

// "Vie de la ville": announcement when the town is busy, private message to those who stopped playing
export function registerCityLifeRoutes(app, { core }) {
	const { cityLife, executor } = core;

	app.get('/api/city-life', { config: { permission: 'citylife.view' } }, async (request) => {
		const [overview, targets] = await Promise.all([cityLife.overview(request.actor), networkTargets(core)]);
		const [names, guilds] = await Promise.all([
			resolveNames(executor, overview.messages.map(m => m.userId)),
			Promise.all(targets.map(async g => ({
				...g,
				roles: (await executor.listRoles(g.id)).map(({ id, name, color, position, editable, dangerous }) => ({ id, name, color, position, editable, dangerous })),
			}))),
		]);
		return { ...overview, messages: overview.messages.map(m => ({ ...m, user: names.get(m.userId) ?? null })), guilds };
	});
	app.put('/api/city-life', { config: { permission: 'citylife.manage' }, schema: { body: { type: 'object' } } }, async request => cityLife.save(request.actor, request.body));
	app.post('/api/city-life/test', {
		config: { permission: 'citylife.manage' },
		schema: { body: { type: 'object', required: ['kind'], properties: { kind: { type: 'string', enum: ['crowd', 'away'] } } } },
	}, async request => cityLife.test(request.actor, request.body.kind));
}
