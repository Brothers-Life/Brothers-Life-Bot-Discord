import { streamDefaults } from '../../core/streams.js';

const idParam = { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] };
const body = {
	type: 'object',
	properties: {
		platform: { type: 'string', enum: ['twitch', 'youtube', 'kick', 'tiktok'] },
		channel: { type: 'string', maxLength: 200 },
		displayName: { type: 'string', maxLength: 100 },
		targets: { type: 'array', maxItems: 50 },
		payloads: { type: 'object' },
		config: { type: 'object' },
		enabled: { type: 'boolean' },
	},
};

// Stream and video notifications
export function registerStreamRoutes(app, { core }) {
	const { streams, network, executor, config } = core;

	app.get('/api/streams', { config: { permission: 'notifications.view' } }, async () => {
		const guilds = (await network.list()).filter(g => g.status === 'active' && g.botPresent);
		return {
			subscriptions: await streams.list(),
			history: await streams.history(100),
			credentials: await streams.credentials(),
			// Last notifications sent by the phone relay, and the address it writes to
			signals: await streams.signals(),
			euler: await streams.euler(),
			tiklive: await streams.tiklive(),
			signalUrl: `${config.WEB_PUBLIC_URL ?? ''}/api/streams/signal`,
			// Default messages per platform (new channel, « message par défaut » of the editor)
			defaults: streamDefaults(),
			// Where to post and whom to ping, as for announcements
			guilds: await Promise.all(guilds.map(async g => ({
				id: g.id, name: g.name, isMain: g.isMain,
				channels: await executor.listTextChannels(g.id),
				roles: (await executor.listRoles(g.id)).map(({ id, name, color }) => ({ id, name, color })),
			}))),
		};
	});
	app.post('/api/streams', { config: { permission: 'notifications.manage' }, schema: { body: { ...body, required: ['platform', 'channel'] } } }, async (request, reply) => {
		reply.code(201);
		return streams.save(request.actor, request.body);
	});
	app.put('/api/streams/:id', { config: { permission: 'notifications.manage' }, schema: { params: idParam, body } }, async (request) => {
		return streams.save(request.actor, { ...request.body, id: request.params.id });
	});
	app.delete('/api/streams/:id', { config: { permission: 'notifications.manage', confirm: true }, schema: { params: idParam } }, async (request) => {
		await streams.remove(request.actor, request.params.id);
		return { ok: true };
	});
	app.post('/api/streams/:id/test', {
		config: { permission: 'notifications.manage' },
		schema: { params: idParam, querystring: { type: 'object', properties: { kind: { type: 'string', enum: ['live', 'video', 'clip'] } } } },
	}, async (request) => streams.test(request.actor, request.params.id, request.query.kind));
	// Phone relay: the text of a TikTok notification as it is, in plain text (nothing to escape on the phone)
	app.post('/api/streams/signal', { config: { permission: 'notifications.signal' }, bodyLimit: 8192, schema: { body: { type: 'string', maxLength: 4000 } } }, async request => streams.signal(request.actor, request.body));
	app.post('/api/streams/euler/test', { config: { permission: 'notifications.manage' }, schema: { body: { type: 'object', required: ['channel'], properties: { channel: { type: 'string', maxLength: 100 } } } } }, async request => streams.testEuler(request.actor, request.body.channel));
	const account = { type: 'object', required: ['channel'], properties: { channel: { type: 'string', maxLength: 100 }, title: { type: 'string', maxLength: 200 } } };
	app.post('/api/streams/live', { config: { permission: 'notifications.manage' }, schema: { body: account } }, async request => streams.goLive(request.actor, request.body));
	app.delete('/api/streams/live', { config: { permission: 'notifications.manage' }, schema: { body: account } }, async request => streams.endLive(request.actor, request.body));
	app.put('/api/streams/credentials', {
		config: { permission: 'notifications.manage' },
		schema: { body: { type: 'object', properties: { twitch: { type: ['object', 'null'] }, kick: { type: ['object', 'null'] }, youtubeApiKey: { type: ['string', 'null'], maxLength: 200 }, eulerKey: { type: ['string', 'null'], maxLength: 300 }, tikliveKey: { type: ['string', 'null'], maxLength: 300 } } } },
	}, async (request) => streams.setCredentials(request.actor, request.body));
}

// Webhook of Euler Stream (a TikTok account goes live), outside /api: its signature covers the exact body, kept as text
export function registerStreamHookRoutes(app, { core }) {
	app.register(async (scope) => {
		scope.removeAllContentTypeParsers();
		scope.addContentTypeParser('*', { parseAs: 'string', bodyLimit: 1024 * 1024 }, (request, raw, done) => done(null, raw));
		scope.post('/v1/streams/euler/:channel', {
			config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
			schema: { params: { type: 'object', properties: { channel: { type: 'string', pattern: '^[a-z0-9_.]{2,24}$' } } } },
			onRequest: async (request, reply) => {
				if (!/^[0-9a-f]{64}$/i.test(request.headers['x-webhook-signature'] ?? '')) return reply.code(401).send({ error: 'unauthorized' });
			},
		}, async (request, reply) => {
			const known = await core.streams.eulerHook(request.params.channel, typeof request.body === 'string' ? request.body : '', request.headers['x-webhook-signature']);
			return known ? { ok: true } : reply.code(401).send({ error: 'unauthorized' });
		});
	});
}
