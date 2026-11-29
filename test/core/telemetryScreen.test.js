import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import WebSocket from 'ws';
import { openTestDb } from '../db.js';
import { createSettings } from '../../src/db/index.js';
import { createPrincipal } from '../../src/core/permissions.js';
import { ForbiddenError, NotFoundError } from '../../src/core/errors.js';
import { createTelemetry } from '../../src/core/telemetry/index.js';
import { createScreenBus } from '../../src/core/telemetry/screenBus.js';
import { registerTelemetryIngestRoutes, registerTelemetryRoutes } from '../../src/web/routes/telemetry.js';

const CID = 'ABC12345';
const staff = { ...createPrincipal({ id: '100000000000000001', permissions: ['panel.access', 'telemetry.view', 'telemetry.screen'] }), source: 'panel' };
const other = { ...createPrincipal({ id: '100000000000000003', permissions: ['panel.access', 'telemetry.view', 'telemetry.screen'] }), source: 'panel' };
const reader = { ...createPrincipal({ id: '100000000000000002', permissions: ['panel.access', 'telemetry.view'] }), source: 'panel' };

const closers = [];
after(async () => {
	for (const close of closers) await close();
});

async function setup() {
	const db = await openTestDb();
	const audit = [];
	const telemetry = createTelemetry({
		db, settings: createSettings(db), logs: { registerCategory: () => undefined, log: async () => [] }, notifications: { registerType: () => undefined, push: async () => undefined },
		audit: { record: async entry => audit.push(entry) }, logger: { warn: () => undefined, error: () => undefined, info: () => undefined }, fetchImpl: async () => new Response(null, { status: 404 }),
	});
	closers.push(() => telemetry.close());
	await db.raw('INSERT INTO tel_player_snapshots (citizenid, name, online) VALUES ($1, $2, true)', [CID, 'Lea Martin']);
	return { db, telemetry, audit };
}

// The order as the game would pick it up
async function pulled(telemetry) {
	return (await telemetry.pullCommands()).find(c => c.type === 'screen');
}

test('screen view: asked by a permitted member, written in the staff actions, one viewing per player', async () => {
	const { db, telemetry, audit } = await setup();
	await assert.rejects(telemetry.screenStart(reader, { cid: CID }), ForbiddenError);
	await assert.rejects(telemetry.screenStart(staff, { cid: 'NOBODY' }), NotFoundError);

	const { id } = await telemetry.screenStart(staff, { cid: CID }, { viewerName: 'pedro' });
	assert.match(id, /^[0-9a-f]{24}$/);
	assert.deepEqual([audit.at(-1).action, audit.at(-1).details.joueur], ['telemetry.screen_view', 'Lea Martin']);
	assert.equal(await pulled(telemetry), undefined, 'nothing is asked to the game before the viewer listens');

	// Only the member who asked may watch it
	await assert.rejects(telemetry.screenAsk(other, id), ForbiddenError);
	await telemetry.screenAsk(staff, id);
	const order = await pulled(telemetry);
	assert.deepEqual([order.payload.session, order.payload.citizenid, order.payload.fps], [id, CID, 30]);
	await assert.rejects(telemetry.screenAsk(staff, id), NotFoundError, 'asked once');

	// The key of the order opens the recording; anything else does not
	const { screen } = telemetry;
	assert.equal(await screen.publisher(id, 'wrong'), null);
	assert.equal(await screen.publisher('0'.repeat(24), order.payload.key), null);
	assert.deepEqual(await screen.publisher(id, order.payload.key), { id });
	const stored = (await db.raw('SELECT key_hash FROM tel_screen_sessions WHERE id = $1', [id])).rows[0].key_hash;
	assert.ok(!stored.includes(order.payload.key), 'the key itself is not stored');
	await assert.rejects(screen.live(id, { mime: 'text/html' }), /Format vidéo refusé/);
	assert.equal(await screen.live(id, { mime: 'video/webm;codecs=vp8', width: 1280, height: 720 }), true);

	// A second member opens the same player: the first viewing ends
	const control = [];
	const stop = await screen.bus.subscribe(`${id}:ctl`, raw => control.push(JSON.parse(raw.toString())));
	const second = await telemetry.screenStart(other, { cid: CID }, { viewerName: 'bob' });
	stop();
	assert.equal(control.at(-1).type, 'end');
	assert.equal(await screen.publisher(id, order.payload.key), null, 'an ended viewing accepts no recording');
	assert.equal(await screen.end(id, 'again'), false);

	// A viewing given up before the game picked its order up: the order is withdrawn
	await telemetry.screenAsk(other, second.id);
	await screen.end(second.id, 'closed');
	assert.equal(await pulled(telemetry), undefined);

	// Viewings show in the follow-up of the staff, with who watched whom
	const view = await telemetry.staff(reader, { days: 1 });
	const seen = view.items.filter(i => i.category === 'écran');
	assert.deepEqual(seen.map(i => [i.actor, i.target]).sort(), [['bob', 'Lea Martin'], ['pedro', 'Lea Martin']]);
	assert.deepEqual((await telemetry.screenHistory(staff)).sessions.length, 2);
});

test('screen view: the bus delivers inside a process, and through Redis when there is one', async () => {
	const local = createScreenBus();
	const got = [];
	const stop = await local.subscribe('a', m => got.push(m.toString()));
	await local.publish('a', 'one');
	await local.publish('b', 'elsewhere');
	stop();
	await local.publish('a', 'late');
	assert.deepEqual(got, ['one']);

	// Two processes sharing a fake Redis: what one publishes, the other receives
	const channels = new Map();
	const client = () => ({
		isReady: true, on: () => undefined, connect: async () => undefined, quit: async () => undefined,
		publish: async (channel, message) => {
			for (const listener of channels.get(channel) ?? []) listener(message);
		},
		subscribe: async (channel, listener) => {
			channels.set(channel, [...channels.get(channel) ?? [], listener]);
		},
		unsubscribe: async channel => void channels.delete(channel),
	});
	const connect = async () => ({ pub: client(), sub: client() });
	const game = createScreenBus({ url: 'redis://x', connect });
	const viewer = createScreenBus({ url: 'redis://x', connect });
	const far = [];
	await viewer.subscribe('s:v', m => far.push(m.length));
	await game.publish('s:v', Buffer.alloc(5000));
	assert.deepEqual(far, [5000]);

	// Redis down: the bus still works inside the process
	const alone = createScreenBus({ url: 'redis://x', connect: async () => { throw new Error('down'); }, logger: { warn: () => undefined } });
	const near = [];
	await alone.subscribe('c', m => near.push(m.toString()));
	await alone.publish('c', 'ok');
	assert.deepEqual(near, ['ok']);
});

test('screen view: the video of the game reaches the viewer through the two websockets, and each end sees the other leave', async () => {
	const { telemetry } = await setup();
	const app = Fastify();
	await app.register(websocket, { options: { maxPayload: 1024 * 1024 } });
	// Stands for the guard of the panel: the member behind the request
	app.decorateRequest('actor', null);
	app.addHook('preHandler', async (request) => {
		request.actor = request.headers['x-who'] === 'reader' ? reader : staff;
	});
	registerTelemetryRoutes(app, { core: { telemetry } });
	registerTelemetryIngestRoutes(app, { core: { telemetry }, logger: { error: () => undefined } });
	const address = await app.listen({ port: 0, host: '127.0.0.1' });
	closers.push(() => app.close());
	const base = address.replace('http', 'ws');
	const opened = socket => new Promise((resolve, reject) => socket.once('open', resolve).once('error', reject));
	const closedWith = socket => new Promise(resolve => socket.once('close', code => resolve(code)));
	const until = async (check) => {
		for (let i = 0; i < 200 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 25));
		assert.ok(check(), 'expected state not reached');
	};

	const { id } = await telemetry.screenStart(staff, { cid: CID });
	const messages = [];
	const chunks = [];
	const watch = new WebSocket(`${base}/api/telemetry/screen/${id}/watch`);
	watch.on('message', (data, isBinary) => (isBinary ? chunks.push(data) : messages.push(JSON.parse(data.toString()))));
	await opened(watch);
	await until(() => messages.some(m => m.type === 'asked'));
	const order = await pulled(telemetry);

	// A recording without the key of this viewing is refused
	const intruder = new WebSocket(`${base}/v1/screen/${id}/publish?key=nope`);
	assert.equal(await closedWith(intruder), 4401);

	const game = new WebSocket(`${base}/v1/screen/${id}/publish?key=${order.payload.key}`);
	await opened(game);
	game.send(JSON.stringify({ mime: 'video/webm;codecs=vp8', width: 1280, height: 720 }));
	await until(() => messages.some(m => m.type === 'live'));
	assert.equal(messages.find(m => m.type === 'live').mime, 'video/webm;codecs=vp8');
	game.send(Buffer.from([1, 2, 3]));
	game.send(Buffer.alloc(200_000, 7));
	await until(() => chunks.length === 2);
	assert.deepEqual([chunks[0].length, chunks[1].length], [3, 200_000], 'in order, whole');

	// The viewer leaves: the game's recording is closed
	const gameClosed = closedWith(game);
	watch.close();
	await gameClosed;
	assert.equal((await telemetry.screen.answer(id)).session, 'ended');

	// The player leaves: the viewer is told why
	const again = await telemetry.screenStart(staff, { cid: CID });
	const told = [];
	const watch2 = new WebSocket(`${base}/api/telemetry/screen/${again.id}/watch`);
	watch2.on('message', (data, isBinary) => !isBinary && told.push(JSON.parse(data.toString())));
	await opened(watch2);
	await until(() => told.some(m => m.type === 'asked'));
	const order2 = await pulled(telemetry);
	const game2 = new WebSocket(`${base}/v1/screen/${again.id}/publish?key=${order2.payload.key}`);
	await opened(game2);
	game2.send(JSON.stringify({ mime: 'video/webm' }));
	await until(() => told.some(m => m.type === 'live'));
	game2.close();
	await until(() => told.some(m => m.type === 'end'));
	assert.match(told.find(m => m.type === 'end').reason, /déconnecté/);
});
