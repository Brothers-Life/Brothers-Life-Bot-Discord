import { networkTargets, resolveNames, snowflake } from './helpers.js';

const params = { type: 'object', required: ['guildId'], properties: { guildId: snowflake } };
const view = { permission: 'quests.view' };
const manage = { permission: 'quests.manage' };

// Quests of the week: settings, week in progress, series
export function registerQuestRoutes(app, { core }) {
	const { quests, executor } = core;

	async function named(state) {
		const names = await resolveNames(executor, [...(state.week?.finishers ?? []), ...state.streaks].map(p => p.userId));
		const withUser = p => ({ ...p, user: names.get(p.userId) ?? null });
		return { ...state, week: state.week && { ...state.week, finishers: state.week.finishers.map(withUser) }, streaks: state.streaks.map(withUser) };
	}

	app.get('/api/quests', { config: view }, async (request) => {
		const [guilds, metrics] = await Promise.all([networkTargets(core), quests.catalog(request.actor)]);
		return {
			guilds: await Promise.all(guilds.map(async g => ({
				...g,
				roles: (await executor.listRoles(g.id)).map(({ id, name, color, position, editable, dangerous }) => ({ id, name, color, position, editable, dangerous })),
			}))),
			metrics,
		};
	});
	app.get('/api/quests/:guildId', { config: view, schema: { params } }, async request => named(await quests.state(request.actor, request.params.guildId)));
	app.put('/api/quests/:guildId', { config: manage, schema: { params, body: { type: 'object' } } }, async request => named(await quests.save(request.actor, request.params.guildId, request.body)));
	app.post('/api/quests/:guildId/redraw', { config: manage, schema: { params } }, async request => named(await quests.redraw(request.actor, request.params.guildId)));
}
