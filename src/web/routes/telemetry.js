import { AppError, NotFoundError } from '../../core/errors.js';
import { SCREEN_MAX_SECONDS } from '../../core/telemetry/screen.js';

// FiveM telemetry: views of the panel (/api/telemetry/…) and the ingestion of the bl_telemetry resource (/v1/…).
// Query parameters keep the names of bl-panel-api (h, d, q, cid…) so the pages port as they are.

const hours = { type: 'integer', minimum: 1, maximum: 24 * 90 };
const cid = { type: 'string', minLength: 1, maxLength: 60 };
const query = properties => ({ type: 'object', properties, additionalProperties: false });
const withCid = (properties = {}) => ({ ...query({ cid, ...properties }), required: ['cid'] });

// Plain GET views: path, service method, permission, query schema, how the query maps to the method's parameters
const VIEWS = [
	['overview', 'overview', 'telemetry.view', query({ h: hours }), q => ({ hours: q.h })],
	['players', 'players', 'telemetry.view', query({ q: { type: 'string', maxLength: 60 }, state: { type: 'string', enum: ['active', 'deleted', 'all'] } }), q => ({ q: q.q, state: q.state })],
	['player', 'player', 'telemetry.view', withCid(), q => ({ cid: q.cid })],
	['timeline', 'timeline', 'telemetry.view', withCid({ before: { type: 'string', maxLength: 40 }, limit: { type: 'integer', minimum: 20, maximum: 500 } }), q => ({ cid: q.cid, before: q.before, limit: q.limit })],
	['linked', 'linked', 'telemetry.view', withCid(), q => ({ cid: q.cid })],
	['admin', 'admin', 'telemetry.view', query({}), () => ({})],
	['db', 'db', 'telemetry.view', query({}), () => ({})],
	['deathmap', 'deathmap', 'telemetry.view', query({ h: hours }), q => ({ hours: q.h })],
	['insights', 'insights', 'telemetry.view', query({ d: { type: 'integer', minimum: 1, maximum: 90 } }), q => ({ days: q.d })],
	['search', 'search', 'telemetry.view', { ...query({ q: { type: 'string', minLength: 2, maxLength: 100 }, days: { type: 'integer', minimum: 1, maximum: 90 }, part: { type: 'string', enum: ['players', 'events', 'console'] } }), required: ['q'] }, q => ({ q: q.q, days: q.days, part: q.part })],
	['scripts', 'scripts', 'telemetry.view', query({}), () => ({})],
	['staff', 'staff', 'telemetry.view', query({ days: { type: 'integer', minimum: 1, maximum: 90 }, staff: { type: 'string', maxLength: 120 }, cat: { type: 'string', maxLength: 60 }, q: { type: 'string', maxLength: 80 } }), q => ({ days: q.days, staff: q.staff, cat: q.cat, q: q.q })],
	['perf', 'perf', 'telemetry.view', query({ h: { type: 'integer', minimum: 1, maximum: 24 * 30 } }), q => ({ hours: q.h })],
	['alerts', 'alerts', 'telemetry.view', query({}), () => ({})],
	['economy', 'economy', 'telemetry.economy', query({ h: hours }), q => ({ hours: q.h })],
	['anomalies', 'anomalies', 'telemetry.economy', query({ h: hours, min: { type: 'integer', minimum: 0 } }), q => ({ hours: q.h, min: q.min })],
	['inflation', 'inflation', 'telemetry.economy', query({ d: { type: 'integer', minimum: 7, maximum: 365 } }), q => ({ days: q.d })],
	['trace', 'trace', 'telemetry.economy', withCid({ ts: { type: 'string', maxLength: 40 }, min: { type: 'integer', minimum: 5, maximum: 720 } }), q => ({ cid: q.cid, ts: q.ts, min: q.min })],
	['businesses', 'businesses', 'telemetry.view', query({}), () => ({})],
	['business', 'business', 'telemetry.view', { ...query({ job: { type: 'string', minLength: 1, maxLength: 60 }, days: { type: 'integer', minimum: 1, maximum: 90 } }), required: ['job'] }, q => ({ job: q.job, days: q.days })],
	['gangs', 'gangs', 'telemetry.view', query({}), () => ({})],
	['health', 'serverHealth', 'telemetry.view', query({ h: hours }), q => ({ hours: q.h })],
	['flows', 'flows', 'telemetry.economy', query({ h: hours }), q => ({ hours: q.h })],
	['moves', 'moves', 'telemetry.economy', query({ h: hours, kind: { type: 'string', enum: ['money', 'item'] } }), q => ({ hours: q.h, kind: q.kind })],
	['ingest', 'ingestReport', 'telemetry.view', query({}), () => ({})],
	['logs', 'logs', 'telemetry.logs', query({ q: { type: 'string', maxLength: 100 }, level: { type: 'string', maxLength: 10 } }), q => ({ q: q.q, level: q.level })],
];

const announceBody = {
	type: 'object',
	properties: {
		type: { type: 'string', enum: ['announce'] },
		payload: {
			type: 'object',
			properties: {
				message: { type: 'string', minLength: 1, maxLength: 500 },
				title: { type: 'string', maxLength: 60 },
				mode: { type: 'string', enum: ['chat', 'notify', 'both'] },
				type: { type: 'string', enum: ['inform', 'success', 'warning', 'error'] },
				duration: { type: 'integer', minimum: 3000, maximum: 60000 },
			},
			required: ['message'],
		},
	},
	required: ['payload'],
};

const configBody = {
	type: 'object',
	properties: {
		ingestToken: { anyOf: [{ type: 'null' }, { type: 'string', maxLength: 200 }] },
		fivemBase: { anyOf: [{ type: 'null' }, { type: 'string', maxLength: 300 }] },
		alerts: {
			type: 'object',
			properties: {
				errors5min: { type: 'integer', minimum: 1, maximum: 100000 },
				moneyJump: { type: 'integer', minimum: 1 },
				anticheatChannel: { type: 'string', maxLength: 60 },
			},
			additionalProperties: false,
		},
		retention: { type: 'object', additionalProperties: { type: 'integer', minimum: 1, maximum: 3650 } },
		timezone: { type: 'string', maxLength: 64 },
	},
	additionalProperties: false,
};

const KEEP_ALIVE_MS = 20_000;
// Live screen view: how long the game has to answer, how much video may wait for a slow viewer
const SCREEN_ANSWER_MS = 25_000;
const SCREEN_BACKLOG = 8 * 1024 * 1024;
const SESSION_ID = { type: 'object', properties: { id: { type: 'string', pattern: '^[0-9a-f]{24}$' } }, required: ['id'] };

export function registerTelemetryRoutes(app, { core }) {
	const { telemetry } = core;

	for (const [path, method, permission, schema, params] of VIEWS) {
		app.get(`/api/telemetry/${path}`, { config: { permission }, schema: { querystring: schema } }, async request => telemetry[method](request.actor, params(request.query ?? {})));
	}

	app.get('/api/telemetry/commands', { config: { permission: 'telemetry.view' } }, async request => telemetry.listCommands(request.actor));
	app.post('/api/telemetry/commands', { config: { permission: 'telemetry.announce' }, schema: { body: announceBody } }, async request => (
		telemetry.createCommand(request.actor, request.body, { authorName: request.session?.username ?? null })
	));

	app.get('/api/telemetry/config', { config: { permission: 'telemetry.manage' } }, async request => telemetry.config(request.actor));
	app.put('/api/telemetry/config', { config: { permission: 'telemetry.manage' }, schema: { body: configBody } }, async request => telemetry.setConfig(request.actor, request.body));
	// The new token is shown once: panel only
	app.post('/api/telemetry/config/token', { config: { permission: 'telemetry.manage', apiKey: false } }, async request => telemetry.generateIngestToken(request.actor));

	// Old logs in compressed archives: list of months, rows of a month (by pages), the month as a JSON lines file
	const archiveQuery = {
		type: 'object',
		properties: {
			source: { type: 'string', enum: ['events', 'server_logs'] },
			month: { type: 'string', pattern: '^\\d{4}-\\d{2}$' },
			q: { type: 'string', maxLength: 100 },
			kind: { type: 'string', maxLength: 130 },
			part: { type: 'integer', minimum: 1 },
			offset: { type: 'integer', minimum: 0 },
		},
		required: ['source', 'month'],
		additionalProperties: false,
	};
	app.get('/api/telemetry/archives', { config: { permission: 'telemetry.logs' } }, async request => telemetry.archiveList(request.actor));
	app.get('/api/telemetry/archives/rows', { config: { permission: 'telemetry.logs' }, schema: { querystring: archiveQuery } }, async (request) => {
		const { source, month, q, kind, part, offset } = request.query;
		return telemetry.archiveSearch(request.actor, { source, month, q, kind, cursor: part ? { part, offset: offset ?? 0 } : null });
	});
	app.get('/api/telemetry/archives/download', { config: { permission: 'telemetry.logs' }, schema: { querystring: archiveQuery } }, async (request, reply) => {
		const { source, month } = request.query;
		const stream = await telemetry.archiveDownload(request.actor, { source, month });
		if (!stream) throw new NotFoundError('Aucune archive pour ce mois.');
		return reply
			.header('Content-Type', 'application/x-ndjson; charset=utf-8')
			.header('Content-Disposition', `attachment; filename="telemetrie-${source === 'events' ? 'evenements' : 'console'}-${month}.ndjson"`)
			.send(stream);
	});

	// Live view of a player's game screen: asked here (panel only), then watched on the websocket below
	app.post('/api/telemetry/screen', {
		config: { permission: 'telemetry.screen', apiKey: false },
		schema: { body: { type: 'object', required: ['cid'], properties: { cid }, additionalProperties: false } },
	}, async request => telemetry.screenStart(request.actor, request.body, { viewerName: request.session?.username ?? null }));
	app.get('/api/telemetry/screen', { config: { permission: 'telemetry.screen' } }, async request => telemetry.screenHistory(request.actor));

	// Text messages: { type: 'asked' | 'live' | 'end' | 'error', … }; binary messages: the video, in order
	app.get('/api/telemetry/screen/:id/watch', { websocket: true, config: { permission: 'telemetry.screen' }, schema: { params: SESSION_ID } }, async (socket, request) => {
		const { id } = request.params;
		const { screen } = telemetry;
		const say = message => socket.readyState === 1 && socket.send(JSON.stringify(message));
		let live = false;
		let closed = false;
		const stops = [];
		const timers = [];
		const finish = async (reason, type = 'end') => {
			if (closed) return;
			closed = true;
			for (const timer of timers) clearInterval(timer);
			for (const stop of stops) stop();
			say({ type, reason });
			if (socket.readyState <= 1) socket.close(1000);
			await screen.end(id, reason).catch(() => undefined);
		};
		socket.on('close', () => void finish('La personne qui regardait a fermé la vue.'));
		socket.on('error', () => undefined);
		socket.on('message', () => undefined);
		// Nothing travels while the game is awaited: a proxy would cut a silent connection
		timers.push(setInterval(() => {
			if (socket.readyState === 1) socket.ping();
		}, 10_000));
		try {
			await screen.assertViewer(id, request.actor.id);
			stops.push(await screen.bus.subscribe(`${id}:v`, (chunk) => {
				if (closed || socket.readyState !== 1) return;
				if (socket.bufferedAmount > SCREEN_BACKLOG) return void finish('Ta connexion est trop lente pour suivre la vidéo.', 'error');
				socket.send(chunk, { binary: true });
			}));
			stops.push(await screen.bus.subscribe(`${id}:ctl`, (raw) => {
				let message;
				try {
					message = JSON.parse(raw.toString('utf8'));
				}
				catch {
					return;
				}
				if (message.type === 'live') {
					live = true;
					say(message);
				}
				if (message.type === 'end') void finish(message.reason);
			}));
			if (closed) return;
			await telemetry.screenAsk(request.actor, id);
			say({ type: 'asked' });
		}
		catch (error) {
			return void finish(error instanceof AppError ? error.message : 'Erreur interne.', 'error');
		}
		const asked = Date.now();
		// Until the video arrives: what the game answered to the order (player not connected, resource too old…)
		timers.push(setInterval(async () => {
			if (live || closed) return;
			const answer = await screen.answer(id).catch(() => null);
			if (answer?.status === 'failed') return void finish(`Le jeu a refusé : ${answer.result || 'raison inconnue'}.`, 'error');
			if (Date.now() - asked > SCREEN_ANSWER_MS) {
				void finish(answer?.status === 'pending'
					? 'Le serveur de jeu ne répond pas (éteint, ou ressource bl_telemetry arrêtée).'
					: 'Le jeu du joueur n’a pas envoyé d’image (ressource bl_telemetry trop ancienne, ou jeu figé).', 'error');
			}
		}, 2000));
		timers.push(setInterval(() => void finish('Durée maximale atteinte : relance la vue pour continuer.'), SCREEN_MAX_SECONDS * 1000));
	});

	// Live feed (Server-Sent Events): { status, logs, chat, sessions, deaths, alerts } every 3 s
	app.get('/api/telemetry/stream', { config: { permission: 'telemetry.view' } }, (request, reply) => {
		reply.hijack();
		const res = reply.raw;
		res.writeHead(200, {
			'Content-Type': 'text/event-stream; charset=utf-8',
			'Cache-Control': 'no-cache, no-transform',
			Connection: 'keep-alive',
			'X-Accel-Buffering': 'no',
			'X-Content-Type-Options': 'nosniff',
		});
		res.write('retry: 5000\n: ok\n\n');
		let unsubscribe = () => undefined;
		const ping = setInterval(() => res.write(': ping\n\n'), KEEP_ALIVE_MS);
		const close = () => {
			clearInterval(ping);
			unsubscribe();
		};
		request.raw.on('close', close);
		try {
			unsubscribe = telemetry.subscribe(request.actor, payload => {
				if (!res.writableEnded) res.write(`event: tick\ndata: ${JSON.stringify(payload)}\n\n`);
			});
		}
		catch {
			close();
			res.end();
		}
	});
}

// What bl_telemetry calls (outside /api, so the panel guard does not apply): the ingest token is checked here,
// before the body is even read. Answers exactly as bl-panel-api did.
export function registerTelemetryIngestRoutes(app, { core, logger = console }) {
	const { telemetry } = core;

	app.register(async (scope) => {
		// Batches reach 5 MB; an empty or broken body is not a Fastify error here (bl-panel-api read them as {})
		scope.removeAllContentTypeParsers();
		scope.addContentTypeParser('*', { parseAs: 'string', bodyLimit: 5 * 1024 * 1024 }, (request, body, done) => {
			if (!body) return done(null, {});
			try {
				done(null, JSON.parse(body));
			}
			catch {
				done(null, undefined);
			}
		});

		const authorized = async (request, reply) => {
			if (!await telemetry.checkIngest(request.headers.authorization)) {
				return reply.code(401).header('Cache-Control', 'no-store').send({ error: 'unauthorized' });
			}
		};
		const fail = (reply, error) => {
			logger.error?.('Telemetry ingest failed:', error);
			return reply.code(500).send({ error: 'internal' });
		};

		scope.post('/v1/batch', { onRequest: authorized, bodyLimit: 16 * 1024 * 1024 }, async (request, reply) => {
			if (!request.body || typeof request.body !== 'object' || Array.isArray(request.body)) return reply.code(400).send({ error: 'bad request' });
			try {
				// bl_telemetry 1.3+: results of the announcements in the batch, new announcements in the answer (?commands=1)
				return await telemetry.ingestBatch(request.body, { withCommands: String(request.query?.commands) === '1' });
			}
			catch (error) {
				return fail(reply, error);
			}
		});

		scope.get('/v1/commands', { onRequest: authorized }, async (request, reply) => {
			try {
				return { commands: await telemetry.pullCommands() };
			}
			catch (error) {
				return fail(reply, error);
			}
		});

		// Mirror of the game's database (bl_telemetry server/mirror.lua): where each table is, then the changes
		scope.get('/v1/mirror/state', { onRequest: authorized }, async (request, reply) => {
			try {
				return { tables: await core.fivemMirror.state() };
			}
			catch (error) {
				return fail(reply, error);
			}
		});

		// Pages of 1,000 rows of the widest tables (first pass of the whole history) go beyond 5 MB
		scope.post('/v1/mirror', { onRequest: authorized, bodyLimit: 32 * 1024 * 1024 }, async (request, reply) => {
			if (!request.body || typeof request.body !== 'object' || !Array.isArray(request.body.tables)) return reply.code(400).send({ error: 'bad request' });
			try {
				return await core.fivemMirror.apply(request.body);
			}
			catch (error) {
				return fail(reply, error);
			}
		});

		// Live screen view: the game of the watched player sends its recording here. No ingest token (it never
		// leaves the game server): the key made for this viewing only, given in the order.
		scope.get('/v1/screen/:id/publish', { websocket: true }, async (socket, request) => {
			const { screen } = telemetry;
			const id = String(request.params.id ?? '');
			let closed = false;
			let stop = () => undefined;
			const finish = async (reason) => {
				if (closed) return;
				closed = true;
				stop();
				if (socket.readyState <= 1) socket.close(1000);
				if (reason) await screen.end(id, reason).catch(() => undefined);
			};
			socket.on('close', () => void finish('Le joueur s’est déconnecté ou son jeu a arrêté l’envoi.'));
			socket.on('error', () => undefined);
			// Messages wait until the key is checked
			let ready = null;
			let started = false;
			const handle = async (data, isBinary) => {
				try {
					if (!await ready || closed) return;
					if (!isBinary) {
						started = await screen.live(id, JSON.parse(data.toString('utf8')));
						if (!started) await finish(null);
						return;
					}
					if (started) await screen.bus.publish(`${id}:v`, data);
				}
				catch {
					await finish('Le jeu a envoyé un flux illisible.');
				}
			};
			// One message at a time, in the order received: the first piece of video (the header every other piece
			// needs) comes right behind the announcement and must wait for it, never be dropped or overtaken
			let chain = Promise.resolve();
			socket.on('message', (data, isBinary) => {
				chain = chain.then(() => handle(data, isBinary));
			});
			ready = (async () => {
				const session = await screen.publisher(id, request.query?.key).catch(() => null);
				if (!session) {
					closed = true;
					socket.close(4401, 'unauthorized');
					return false;
				}
				stop = await screen.bus.subscribe(`${id}:ctl`, (raw) => {
					if (raw.toString('utf8').includes('"type":"end"')) void finish(null);
				});
				return true;
			})();
			await ready;
		});

		scope.post('/v1/commands/:id/ack', { onRequest: authorized }, async (request, reply) => {
			if (!/^\d+$/.test(request.params.id)) return reply.code(404).send({ error: 'inconnu' });
			const body = request.body && typeof request.body === 'object' ? request.body : {};
			try {
				await telemetry.ackCommand(request.params.id, body.ok, body.result);
				return { ok: true };
			}
			catch (error) {
				return fail(reply, error);
			}
		});
	});
}
