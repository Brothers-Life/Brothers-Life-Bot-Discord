import { resolveNames, snowflake } from './helpers.js';

const guildParam = { type: 'object', required: ['guildId'], properties: { guildId: snowflake } };
const idParam = { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } };
const kind = { type: 'string', enum: ['all', 'month', 'contest'] };
const contestBody = {
	type: 'object',
	required: ['name', 'prize', 'endsAt'],
	properties: {
		name: { type: 'string', maxLength: 80 },
		prize: { type: 'string', maxLength: 200 },
		startsAt: { anyOf: [{ type: 'null' }, { type: 'integer' }] },
		endsAt: { type: 'integer' },
		winnersCount: { type: 'integer', minimum: 1, maximum: 10 },
		channelId: { anyOf: [{ type: 'null' }, snowflake] },
	},
};

// Invitation ranking: settings, rankings, contests
export function registerInviteRoutes(app, { core }) {
	const { invites, network, executor } = core;
	const activeGuilds = async () => (await network.list()).filter(g => g.status === 'active' && g.botPresent);

	app.get('/api/invites', { config: { permission: 'invites.view' } }, async () => ({
		guilds: await Promise.all((await activeGuilds()).map(async g => ({
			id: g.id,
			name: g.name,
			icon: g.icon ?? null,
			enabled: (await invites.config(g.id)).enabled,
			channels: await executor.listTextChannels(g.id),
			roles: (await executor.listRoles(g.id)).filter(r => r.id !== g.id).map(({ id, name, color }) => ({ id, name, color })),
		}))),
	}));

	app.get('/api/invites/:guildId', { config: { permission: 'invites.view' }, schema: { params: guildParam } }, async (request) => {
		const { guildId } = request.params;
		const boards = { all: await invites.board(guildId, 'all'), month: await invites.board(guildId, 'month'), contest: await invites.board(guildId, 'contest') };
		for (const board of Object.values(boards)) if (board) board.entries = board.entries.slice(0, 100);
		const contests = await invites.contests(guildId);
		const names = await resolveNames(executor, [
			...Object.values(boards).flatMap(b => b?.entries.map(e => e.userId) ?? []),
			...contests.flatMap(c => [c.createdBy, ...c.results.map(r => r.userId)]),
		]);
		const named = entry => ({ ...entry, user: names.get(entry.userId) ?? null });
		return {
			config: await invites.config(guildId),
			boards: Object.fromEntries(Object.entries(boards).map(([key, b]) => [key, b && { ...b, entries: b.entries.map(named) }])),
			contests: contests.map(c => ({ ...c, results: c.results.map(named), author: c.createdBy ? names.get(c.createdBy) ?? null : null })),
		};
	});

	app.put('/api/invites/:guildId/config', { config: { permission: 'invites.manage' }, schema: { params: guildParam, body: { type: 'object' } } }, async (request) => ({
		config: await invites.saveConfig(request.actor, request.params.guildId, request.body),
	}));

	app.post('/api/invites/:guildId/reset', { config: { permission: 'invites.manage' }, schema: { params: guildParam } }, async (request) => {
		await invites.reset(request.actor, request.params.guildId);
		return { ok: true };
	});

	// Everyone an inviter brought, with why each arrival counts or not
	app.get('/api/invites/:guildId/inviters/:userId', {
		config: { permission: 'invites.view' },
		schema: { params: { type: 'object', required: ['guildId', 'userId'], properties: { guildId: snowflake, userId: snowflake } }, querystring: { type: 'object', properties: { kind } } },
	}, async (request) => {
		const list = await invites.invitees(request.params.guildId, request.params.userId, request.query.kind ?? 'all');
		const names = await resolveNames(executor, list.map(j => j.userId));
		return { invitees: list.map(j => ({ ...j, user: names.get(j.userId) ?? null })) };
	});

	app.post('/api/invites/:guildId/contests', { config: { permission: 'invites.manage' }, schema: { params: guildParam, body: contestBody } }, async (request) => ({
		contest: await invites.createContest(request.actor, request.params.guildId, request.body),
	}));
	app.put('/api/invites/contests/:id', { config: { permission: 'invites.manage' }, schema: { params: idParam, body: contestBody } }, async (request) => ({
		contest: await invites.updateContest(request.actor, request.params.id, request.body),
	}));
	app.post('/api/invites/contests/:id/end', { config: { permission: 'invites.manage' }, schema: { params: idParam } }, async (request) => ({
		contest: await invites.endContest(request.actor, request.params.id),
	}));
	app.post('/api/invites/contests/:id/cancel', { config: { permission: 'invites.manage' }, schema: { params: idParam } }, async (request) => {
		await invites.cancelContest(request.actor, request.params.id);
		return { ok: true };
	});
}
