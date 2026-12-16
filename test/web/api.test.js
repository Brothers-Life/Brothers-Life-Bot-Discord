import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withNetwork, OWNER, ALICE, BOB, MAIN, OTHER } from '../helpers.js';
import { createWebServer } from '../../src/web/server.js';

const noop = () => undefined;
const silent = { info: noop, warn: noop, error: noop };

// Fake Discord OAuth: the code is the Discord user id
function fakeDiscord() {
	return async (url, options = {}) => {
		const u = String(url);
		if (u.endsWith('/oauth2/token')) {
			const code = new URLSearchParams(options.body).get('code');
			if (code === 'bad') return new Response('{}', { status: 400 });
			return Response.json({ access_token: `token-${code}` });
		}
		if (u.endsWith('/users/@me')) {
			const id = options.headers.Authorization.replace('Bearer token-', '');
			return Response.json({ id, username: `user${id.slice(-2)}`, global_name: null, avatar: null });
		}
		throw new Error(`unexpected fetch ${u}`);
	};
}

async function setup() {
	const ctx = await withNetwork();
	const runtimeCalls = [];
	const runtime = {
		info: () => ({ version: 'v1.0.0', supervised: false }),
		installState: () => null,
		restart: () => runtimeCalls.push('restart'),
		stop: () => runtimeCalls.push('stop'),
		install: (p) => runtimeCalls.push(['install', p]),
	};
	const consoleLog = { lines: () => [], subscribe: () => noop };
	const versions = { describe: async () => ({ releases: [] }), current: () => ({ version: 'v1.0.0' }), ignore: noop, prepareInstall: async () => ({}) };
	const config = { ...ctx.core.config, APP_ID: '111111111111111111', CLIENT_SECRET: 'secret', WEB_PUBLIC_URL: 'http://localhost:3000' };
	ctx.core.config.APP_ID = config.APP_ID;
	const web = await createWebServer({ config, core: ctx.core, runtime, consoleLog, versions, logger: silent, fetchImpl: fakeDiscord(), staticDir: '/nonexistent', tls: null });
	return { ...ctx, app: web.app, runtimeCalls };
}

function cookiesOf(res) {
	return Object.fromEntries(res.cookies.map(c => [c.name, c.value]));
}

async function login(app, userId) {
	const start = await app.inject({ method: 'GET', url: '/api/auth/login' });
	assert.equal(start.statusCode, 302);
	const state = new URL(start.headers.location).searchParams.get('state');
	const res = await app.inject({
		method: 'GET',
		url: `/api/auth/callback?code=${userId}&state=${state}`,
		cookies: { oauth_state: cookiesOf(start).oauth_state },
	});
	return res;
}

async function sessionFor(app, userId) {
	const res = await login(app, userId);
	assert.equal(res.headers.location, '/', `login of ${userId} should succeed`);
	return { sid: cookiesOf(res).sid };
}

function api(app, cookies) {
	return (method, url, body) => app.inject({
		method,
		url,
		cookies,
		headers: method === 'GET' ? {} : { 'x-requested-with': 'panel' },
		...(body === undefined ? {} : { payload: body }),
	});
}

test('the owner can log in and read /api/me', async () => {
	const { app } = await setup();
	const call = api(app, await sessionFor(app, OWNER));
	const res = await call('GET', '/api/me');
	assert.equal(res.statusCode, 200);
	const me = res.json();
	assert.equal(me.user.id, OWNER);
	assert.equal(me.isOwner, true);
	assert.ok(me.permissions.includes('versions.install'));
});

test('login is refused without panel.access and audited', async () => {
	const { app, core } = await setup();
	const res = await login(app, ALICE);
	assert.equal(res.headers.location, '/login?error=denied');
	assert.equal(cookiesOf(res).sid, undefined);
	assert.equal((await core.audit.query({ action: 'panel.login_denied' })).length, 1);
});

test('login fails on a wrong state', async () => {
	const { app } = await setup();
	const res = await app.inject({ method: 'GET', url: `/api/auth/callback?code=${OWNER}&state=forged`, cookies: { oauth_state: 'other' } });
	assert.equal(res.headers.location, '/login?error=state');
});

test('the session cookie is HttpOnly and SameSite=Strict', async () => {
	const { app } = await setup();
	const res = await login(app, OWNER);
	const sid = res.cookies.find(c => c.name === 'sid');
	assert.equal(sid.httpOnly, true);
	assert.equal(sid.sameSite, 'Strict');
});

test('401 without session, JSON 404 on unknown API routes', async () => {
	const { app } = await setup();
	const res = await app.inject({ method: 'GET', url: '/api/me' });
	assert.equal(res.statusCode, 401);
	assert.equal(res.json().error.code, 'UNAUTHENTICATED');
	const cookies = await sessionFor(app, OWNER);
	assert.equal((await api(app, cookies)('GET', '/api/nope')).json().error.code, 'NOT_FOUND');
});

test('permissions are enforced per route', async () => {
	const { app, core, owner } = await setup();
	const viewer = await core.ranks.create(owner, { name: 'Viewer', level: 10, permissions: ['panel.access', 'network.view'] });
	await core.ranks.assignDirect(owner, ALICE, viewer.id);
	const call = api(app, await sessionFor(app, ALICE));

	assert.equal((await call('GET', '/api/network')).statusCode, 200);
	const denied = await call('GET', '/api/ranks');
	assert.equal(denied.statusCode, 403);
	assert.equal(denied.json().error.code, 'FORBIDDEN');
	assert.equal((await call('POST', `/api/network/${OTHER}/activate`)).statusCode, 403);
});

test('losing panel.access locks out an open session immediately', async () => {
	const { app, core, owner } = await setup();
	const viewer = await core.ranks.create(owner, { name: 'Viewer', level: 10, permissions: ['panel.access'] });
	await core.ranks.assignDirect(owner, ALICE, viewer.id);
	const call = api(app, await sessionFor(app, ALICE));
	assert.equal((await call('GET', '/api/me')).statusCode, 200);

	await core.ranks.update(owner, viewer.id, { permissions: [] });
	assert.equal((await call('GET', '/api/me')).statusCode, 403);
});

test('mutations need the X-Requested-With header', async () => {
	const { app } = await setup();
	const cookies = await sessionFor(app, OWNER);
	const res = await app.inject({ method: 'POST', url: `/api/network/${OTHER}/activate`, cookies });
	assert.equal(res.statusCode, 403);
	assert.equal(res.json().error.code, 'CSRF');
});

test('sensitive actions need confirm: true', async () => {
	const { app, core } = await setup();
	const call = api(app, await sessionFor(app, OWNER));
	const res = await call('POST', `/api/network/${OTHER}/main`, {});
	assert.equal(res.statusCode, 400);
	assert.equal(res.json().error.code, 'CONFIRMATION_REQUIRED');
	assert.equal((await call('POST', `/api/network/${OTHER}/main`, { confirm: true })).statusCode, 200);
	assert.equal(await core.network.getMainId(), OTHER);
});

test('rank CRUD and anti-escalation through the API', async () => {
	const { app, core, owner } = await setup();
	const admin = await core.ranks.create(owner, { name: 'Admin', level: 50, permissions: ['panel.access', 'ranks.view', 'ranks.manage', 'members.assign'] });
	await core.ranks.assignDirect(owner, ALICE, admin.id);
	const call = api(app, await sessionFor(app, ALICE));

	const created = await call('POST', '/api/ranks', { name: 'Modo', level: 20, permissions: ['panel.access'] });
	assert.equal(created.statusCode, 201);
	const escalate = await call('POST', '/api/ranks', { name: 'Evil', level: 20, permissions: ['versions.install'] });
	assert.equal(escalate.statusCode, 403);
	const self = await call('POST', `/api/members/${ALICE}/ranks`, { rankId: created.json().id });
	assert.equal(self.statusCode, 403);
	const other = await call('POST', `/api/members/${BOB}/ranks`, { rankId: created.json().id });
	assert.equal(other.statusCode, 200);

	const members = (await call('GET', '/api/members')).json();
	assert.deepEqual(members.map(m => m.id).sort(), [ALICE, BOB].sort());
});

test('log routes through the API', async () => {
	const { app, executor } = await setup();
	executor.channels.set('123456789012345678', { guildId: MAIN, name: 'logs' });
	const call = api(app, await sessionFor(app, OWNER));
	const res = await call('PUT', `/api/logs/${MAIN}/ranks`, { channelId: '123456789012345678' });
	assert.equal(res.statusCode, 200, res.body);
	const logs = (await call('GET', '/api/logs')).json();
	assert.deepEqual(logs.guilds.find(g => g.id === MAIN).routes, [{ category: 'ranks', channelId: '123456789012345678', enabled: true }]);
});

test('sessions: list own, revoke, never expose raw ids', async () => {
	const { app } = await setup();
	const cookies = await sessionFor(app, OWNER);
	const call = api(app, cookies);
	await sessionFor(app, OWNER);
	const list = (await call('GET', '/api/sessions')).json();
	assert.equal(list.length, 2);
	assert.ok(list.every(s => s.id === undefined && s.key));
	const other = list.find(s => !s.current);
	assert.equal((await call('DELETE', `/api/sessions/${other.key}`)).statusCode, 200);
	assert.equal((await call('GET', '/api/sessions')).json().length, 1);
});

test('restart goes through the runtime and is audited', async () => {
	const { app, core, runtimeCalls } = await setup();
	const call = api(app, await sessionFor(app, OWNER));
	assert.equal((await call('POST', '/api/system/restart', { confirm: true })).statusCode, 200);
	await new Promise(r => setTimeout(r, 400));
	assert.deepEqual(runtimeCalls, ['restart']);
	assert.equal((await core.audit.query({ action: 'system.restart' })).length, 1);
});

test('logout revokes the session', async () => {
	const { app } = await setup();
	const cookies = await sessionFor(app, OWNER);
	const res = await app.inject({ method: 'POST', url: '/api/auth/logout', cookies, headers: { 'x-requested-with': 'panel' } });
	assert.equal(res.statusCode, 200);
	assert.equal((await api(app, cookies)('GET', '/api/me')).statusCode, 401);
});

test('security headers are set', async () => {
	const { app } = await setup();
	const res = await app.inject({ method: 'GET', url: '/api/me' });
	assert.equal(res.headers['x-frame-options'], 'DENY');
	assert.match(res.headers['content-security-policy'], /frame-ancestors 'none'/);
});

test('sanctions through the API: create with a duration, list, revoke', async () => {
	const { app, core, executor } = await setup();
	const call = api(app, await sessionFor(app, OWNER));
	const created = await call('POST', '/api/sanctions', { type: 'ban', userId: '300000000000000001', reason: 'Raid', duration: '7j' });
	assert.equal(created.statusCode, 201, created.body);
	const ban = created.json();
	assert.ok(ban.expiresAt - ban.createdAt >= 7 * 86_400_000 - 1000);
	assert.equal(executor.calls.filter(c => c[0] === 'ban').length, 1);

	const bad = await call('POST', '/api/sanctions', { type: 'ban', userId: '300000000000000001', duration: 'demain' });
	assert.equal(bad.statusCode, 400);

	const list = (await call('GET', '/api/sanctions?active=true')).json();
	assert.equal(list.length, 1);
	assert.equal(list[0].moderator.name.startsWith('user-'), true);

	assert.equal((await call('POST', `/api/sanctions/${ban.id}/revoke`, {})).statusCode, 400, 'needs confirmation');
	assert.equal((await call('POST', `/api/sanctions/${ban.id}/revoke`, { confirm: true, reason: 'Appel' })).statusCode, 200);
	assert.equal(await core.sanctions.isBanned('300000000000000001'), false);
});

test('sanction permissions are checked per type through the API', async () => {
	const { app, core, owner } = await setup();
	const modo = await core.ranks.create(owner, { name: 'Modo', level: 10, permissions: ['panel.access', 'sanctions.warn'] });
	await core.ranks.assignDirect(owner, ALICE, modo.id);
	const call = api(app, await sessionFor(app, ALICE));
	assert.equal((await call('POST', '/api/sanctions', { type: 'ban', userId: '300000000000000001' })).statusCode, 403);
	assert.equal((await call('POST', '/api/sanctions', { type: 'warn', userId: '300000000000000001', reason: 'x' })).statusCode, 201);
	assert.equal((await call('GET', '/api/sanctions')).statusCode, 403, 'listing needs sanctions.view');
});

test('the panel is served on "/" and on client routes; missing assets are 404', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const staticDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brl-panel-'));
	fs.writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><title>panel</title>');
	fs.mkdirSync(path.join(staticDir, 'assets'));
	fs.writeFileSync(path.join(staticDir, 'assets', 'app.js'), 'console.log(1)');

	const ctx = await withNetwork();
	const web = await createWebServer({
		config: ctx.core.config, core: ctx.core, runtime: { info: () => ({}), installState: () => null },
		consoleLog: { lines: () => [], subscribe: () => noop }, versions: {}, logger: silent, staticDir, tls: null,
	});
	for (const url of ['/', '/login', '/network', '/sanctions?user=1']) {
		const res = await web.app.inject({ method: 'GET', url });
		assert.equal(res.statusCode, 200, url);
		assert.match(res.body, /<title>panel<\/title>/, url);
	}
	assert.equal((await web.app.inject({ method: 'GET', url: '/assets/app.js' })).body, 'console.log(1)');
	assert.equal((await web.app.inject({ method: 'GET', url: '/assets/missing.js' })).statusCode, 404);
});

test('invite link carries the application id, the bot permissions and both scopes', async () => {
	const { app } = await setup();
	const res = await api(app, await sessionFor(app, OWNER))('GET', '/api/network/invite');
	const url = new URL(res.json().url);
	assert.equal(url.searchParams.get('client_id'), '111111111111111111');
	assert.equal(url.searchParams.get('permissions'), '8');
	assert.equal(url.searchParams.get('scope'), 'bot applications.commands');
});

test('announcements through the API: create, send with confirmation', async () => {
	const { app, core, executor } = await setup();
	await core.network.activate(await core.ranks.resolve(OWNER), OTHER);
	executor.channels.set('610000000000000001', { guildId: MAIN, name: 'annonces' });
	const call = api(app, await sessionFor(app, OWNER));
	const created = await call('POST', '/api/announcements', {
		name: 'Test', payload: { content: 'Salut', embed: { title: 'Titre' } },
		targets: [{ guildId: MAIN, channelId: '610000000000000001', ping: 'none' }],
	});
	assert.equal(created.statusCode, 201, created.body);
	const id = created.json().id;
	assert.equal((await call('POST', `/api/announcements/${id}/send`, {})).statusCode, 400, 'needs confirmation');
	const sent = await call('POST', `/api/announcements/${id}/send`, { confirm: true });
	assert.equal(sent.json().status, 'sent');
	const targets = (await call('GET', '/api/announcements/targets')).json();
	assert.ok(targets.some(t => t.id === MAIN && t.channels.length));
});

test('uploads: images only, served back to the panel; card preview is a PNG', async () => {
	const { app, core, owner } = await setup();
	const viewer = await core.ranks.create(owner, { name: 'Lecteur', level: 5, permissions: ['panel.access'] });
	await core.ranks.assignDirect(owner, BOB, viewer.id);
	const call = api(app, await sessionFor(app, OWNER));
	const svg = await call('POST', '/api/uploads', { data: Buffer.from('<svg/>').toString('base64') });
	assert.equal(svg.statusCode, 400);
	const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
	const saved = await call('POST', '/api/uploads', { data: `data:image/png;base64,${png.toString('base64')}` });
	assert.equal(saved.statusCode, 201);
	const { id } = saved.json();
	const back = await call('GET', `/api/uploads/${id}`);
	assert.equal(back.headers['content-type'], 'image/png');
	assert.equal((await call('GET', '/api/uploads/..%2Fbot.db')).statusCode, 400);

	const preview = await call('POST', `/api/onboarding/${MAIN}/card/preview`, { design: { width: 300, height: 120, background: { type: 'image', image: `upload:${id}` }, layers: [] } });
	assert.equal(preview.statusCode, 200);
	assert.equal(preview.headers['content-type'], 'image/png');

	const bob = api(app, await sessionFor(app, BOB));
	assert.equal((await bob('POST', '/api/uploads', { data: png.toString('base64') })).statusCode, 403);
});

test('stats: overview for the network, CSV export with a French header', async () => {
	const { app, core } = await setup();
	await core.stats.message(MAIN, '610000000000000001', ALICE, false);
	const call = api(app, await sessionFor(app, OWNER));
	const overview = await call('GET', '/api/stats/overview?guildId=all&days=7');
	assert.equal(overview.statusCode, 200);
	assert.equal(overview.json().totals.messages, 1);
	const csv = await call('GET', `/api/stats/export?kind=members&guildId=${MAIN}&days=7`);
	assert.match(csv.headers['content-type'], /text\/csv/);
	assert.match(csv.body, /^\uFEFFMembre;ID;Messages/);
	assert.equal((await call('GET', '/api/stats/overview?guildId=123')).statusCode, 400);
});

test('/api/emojis lists the custom emojis of the active servers', async () => {
	const { app, core } = await setup();
	core.executor.emojis.set(MAIN, [{ id: '123456789012345678', name: 'brl', animated: false }]);
	const res = await api(app, await sessionFor(app, OWNER))('GET', '/api/emojis');
	assert.equal(res.statusCode, 200);
	const main = res.json().guilds.find(g => g.id === MAIN);
	assert.deepEqual(main.emojis, [{ id: '123456789012345678', name: 'brl', animated: false }]);
});

test('/api/variables gives the shared variables of the message editors', async () => {
	const { app } = await setup();
	const call = api(app, await sessionFor(app, OWNER));
	const member = (await call('GET', '/api/variables?scope=member')).json().groups;
	assert.ok(member.some(g => g.items.some(v => v.key === 'member.roles')));
	const server = (await call('GET', '/api/variables?scope=server')).json().groups;
	assert.ok(!server.some(g => g.items.some(v => v.key === 'user')));
});

test('the HTML transcript of a closed ticket opens from the panel, without scripts', async () => {
	const { app, core, owner } = await setup();
	const category = await core.tickets.saveCategory(owner, MAIN, { name: 'Support' });
	const ticket = await core.tickets.open({ guildId: MAIN, userId: BOB, userName: 'bob', categoryId: category.id });
	const call = api(app, await sessionFor(app, OWNER));
	assert.equal((await call('GET', `/api/tickets/${ticket.id}/transcript`)).statusCode, 404);
	await core.tickets.close(OWNER, ticket.id);
	assert.equal((await call('GET', `/api/tickets/${ticket.id}`)).json().htmlTranscript, true);
	const res = await call('GET', `/api/tickets/${ticket.id}/transcript`);
	assert.equal(res.statusCode, 200);
	assert.match(res.headers['content-type'], /text\/html/);
	assert.doesNotMatch(res.headers['content-security-policy'], /script-src[^;]*unsafe-inline/);
	assert.match(res.body, /Ticket #0001/);
});

test('the panel files are sent precompressed and cached for good, API answers compressed', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const zlib = await import('node:zlib');
	const staticDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brl-panel-'));
	fs.writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><title>panel</title>');
	fs.mkdirSync(path.join(staticDir, 'assets'));
	const js = `console.log(${JSON.stringify('x'.repeat(4000))})`;
	fs.writeFileSync(path.join(staticDir, 'assets', 'app.js'), js);
	fs.writeFileSync(path.join(staticDir, 'assets', 'app.js.br'), zlib.brotliCompressSync(js));

	const ctx = await withNetwork();
	const web = await createWebServer({
		config: ctx.core.config, core: ctx.core, runtime: { info: () => ({}), installState: () => null },
		consoleLog: { lines: () => [], subscribe: () => noop }, versions: {}, logger: silent, staticDir, tls: null,
	});
	const asset = await web.app.inject({ method: 'GET', url: '/assets/app.js', headers: { 'accept-encoding': 'br, gzip' } });
	assert.equal(asset.headers['content-encoding'], 'br');
	assert.match(asset.headers['cache-control'], /immutable/);
	assert.equal(zlib.brotliDecompressSync(asset.rawPayload).toString(), js);
	const page = await web.app.inject({ method: 'GET', url: '/network' });
	assert.equal(page.headers['cache-control'], 'no-cache');

	const { app } = await setup();
	const cookies = await sessionFor(app, OWNER);
	const plain = await app.inject({ method: 'GET', url: '/api/permissions', cookies });
	const zipped = await app.inject({ method: 'GET', url: '/api/permissions', cookies, headers: { 'accept-encoding': 'gzip' } });
	assert.equal(zipped.statusCode, 200);
	assert.ok(plain.rawPayload.length > 1024, 'a big enough answer to be compressed');
	assert.equal(zipped.headers['content-encoding'], 'gzip');
	assert.deepEqual(JSON.parse(zlib.gunzipSync(zipped.rawPayload).toString()), plain.json());
});

test('status page: one card per service, a failing check is a card, not an error', async () => {
	const { app, core } = await setup();
	const call = api(app, await sessionFor(app, OWNER));
	const res = await call('GET', '/api/status');
	assert.equal(res.statusCode, 200);
	const body = res.json();
	const state = key => body.services.find(s => s.key === key).state;
	assert.deepEqual(body.services.map(s => s.key), ['api', 'bot', 'database', 'storage', 'cache', 'telemetry', 'mirror', 'tebex', 'media', 'game', 'bridge', 'music', 'streams', 'tasks']);
	// Nothing followed, received or scheduled in a test: these are "off" too, never a failure
	assert.deepEqual(['game', 'bridge', 'streams'].map(state), ['off', 'off', 'off']);
	assert.ok(['ok', 'off'].includes(state('music')) && ['ok', 'off', 'warn'].includes(state('tasks')));
	assert.deepEqual([state('api'), state('database')], ['ok', 'ok']);
	// No quota known: the size is shown, nothing to warn about
	assert.equal(state('storage'), 'ok');
	assert.match(body.services.find(s => s.key === 'storage').detail, /quota non indiqué/);
	// Nothing configured or received yet: "off", which is not a failure
	assert.deepEqual([state('cache'), state('telemetry'), state('mirror'), state('tebex'), state('media')], ['off', 'off', 'off', 'off', 'off']);
	assert.ok(body.services.every(s => s.label && s.detail && s.metrics));

	// The game sent a reading a moment ago, Tebex refused the key
	await core.db.raw('INSERT INTO tel_health (ts, players, max_players, data) VALUES (now(), 12, 64, $1)', [JSON.stringify({ server_uptime_s: 600 })]);
	await core.settings.set('tebex.secret', 'x'.repeat(40));
	await core.settings.set('tebex.state', { lastPollAt: Date.now(), lastError: 'Clé secrète refusée par Tebex.' });
	const after = (await call('GET', '/api/status')).json();
	const card = key => after.services.find(s => s.key === key);
	assert.deepEqual([card('telemetry').state, card('telemetry').metrics.players, card('telemetry').metrics.serverUptime], ['ok', 12, 600]);
	assert.deepEqual([card('tebex').state, card('tebex').detail], ['down', 'Clé secrète refusée par Tebex.']);
	assert.equal(after.state, 'down');
	assert.equal(JSON.stringify(after).includes('x'.repeat(40)), false, 'the key never leaves');
});
