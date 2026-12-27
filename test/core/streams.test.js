import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { withNetwork, MAIN } from '../helpers.js';
import { createStreams } from '../../src/core/streams.js';

const CHANNEL = '610000000000000001';
const STREAMER = '300000000000000009';
const LIVE_ROLE = '800000000000000055';
const UC = 'UCabcdefghijklmnopqrstuv';

function json(data, status = 200) {
	return { ok: status < 400, status, json: async () => data, text: async () => JSON.stringify(data) };
}
function text(body, status = 200) {
	return { ok: status < 400, status, text: async () => body, json: async () => JSON.parse(body) };
}

function feed(videos) {
	return `<feed><author><name>Chaîne BRL</name></author>${videos.map(v => `<entry><yt:videoId>${v.id}</yt:videoId><title>${v.title}</title>
		<link rel="alternate" href="https://www.youtube.com/${v.short ? 'shorts/' : 'watch?v='}${v.id}"/><published>${new Date(v.at).toISOString()}</published>
		<media:thumbnail url="https://i.ytimg.com/vi/${v.id}/hq.jpg"/>${v.description ? `<media:group><media:description>${v.description}</media:description></media:group>` : ''}</entry>`).join('')}</feed>`;
}

// Fake Euler Stream account: { key, alerts, targets, calls }
function euler(world, url, { method = 'GET', headers, body }) {
	const e = world.euler;
	if (headers['x-api-key'] !== e.key) return json({ message: 'bad key' }, 401);
	const path = new URL(url).pathname;
	e.calls.push(`${method} ${path}`);
	if (path === '/accounts/me') return json({ code: 200, account: { id: 7, webhook_secret: 'whsec', max_alerts: 5 } });
	if (path.endsWith('/alerts/list')) return json({ alerts: e.alerts, hasMore: false });
	if (path.endsWith('/alerts/create')) {
		if (e.alerts.length >= 5) return json({ message: 'limit' }, 400);
		const alert = { id: 100 + e.calls.length, alert_creator_username: JSON.parse(body).unique_id };
		e.alerts.push(alert);
		return json({ alert });
	}
	if (path.endsWith('/delete')) {
		e.alerts = e.alerts.filter(a => a.id !== Number(path.split('/')[4]));
		return json({});
	}
	if (path.endsWith('/targets/list')) return json({ targets: [] });
	if (path.endsWith('/targets/create')) return json({ target: { id: 9, url: JSON.parse(body).url } });
	if (path.endsWith('/test')) return json({ code: 200 });
	return json({}, 404);
}

// Fake TikLive API: { key, live: { account: answer }, status, calls }
function tikliveApi(world, url, { headers }) {
	const t = world.tiklive;
	if (headers['X-API-Key'] !== t.key) return json({ error: 'invalid_api_key' }, 401);
	const path = new URL(url).pathname;
	if (path === '/v1/usage') return json({ requestsToday: 0, requestsLimit: 3000 });
	t.calls.push(path);
	if (t.status) return json({ error: t.error }, t.status);
	const username = path.split('/').at(-1);
	return json({ username, found: true, isLive: false, title: null, viewerCount: null, hashtags: [], ...t.live[username] });
}
const signed = body => createHmac('sha256', 'whsec').update(body).digest('hex');

async function setup() {
	let clock = Date.UTC(2026, 9, 1, 18, 0);
	const world = { twitch: [], videos: [], clips: [], tiktok: null, tokenCalls: 0, tiktokCalls: 0, told: [], clipCalls: [], userCalls: 0, vods: [] };
	const fetchImpl = async (url, options = {}) => {
		if (url.startsWith('https://api.eulerstream.com/')) return euler(world, url, options);
		if (url.startsWith('https://api.tiklive.eu/')) return tikliveApi(world, url, options);
		if (url.startsWith('https://id.twitch.tv/')) {
			world.tokenCalls++;
			return json({ access_token: 'tok', expires_in: 3600 });
		}
		if (url.startsWith('https://api.twitch.tv/helix/streams')) return json({ data: world.twitch });
		if (url.startsWith('https://api.twitch.tv/helix/users')) {
			world.userCalls++;
			return json({ data: [{ id: '777', login: 'brl_tv', profile_image_url: 'https://avatar/brl.png' }] });
		}
		if (url.startsWith('https://api.twitch.tv/helix/videos')) return json({ data: world.vods });
		if (url.startsWith('https://api.twitch.tv/helix/clips')) {
			world.clipCalls.push(url);
			return world.clipsDown ? json({}, 503) : json({ data: world.clips });
		}
		if (url.startsWith('https://www.youtube.com/feeds/')) return text(feed(world.videos));
		if (url.startsWith('https://www.tiktok.com/api-live/user/room/')) {
			world.tiktokCalls++;
			return world.tiktokDown ? json({}, 403) : json(world.tiktok);
		}
		if (url.includes('/live')) return text('<html>offline</html>');
		return json({}, 404);
	};
	const ctx = await withNetwork();
	const { core, executor } = ctx;
	executor.channels.set(CHANNEL, { guildId: MAIN, name: 'streams' });
	executor.memberRoles.set(`${MAIN}:${STREAMER}`, []);
	const streams = createStreams({ db: core.db, network: core.network, audit: core.audit, executor, settings: core.settings, logs: core.logs, fetchImpl, logger: { warn: () => undefined }, now: () => clock, notify: async n => world.told.push(n), inGame: async (ids) => {
		if (world.gameDown) throw new Error('down');
		return ids.filter(id => (world.inGame ?? []).includes(id));
	}, publicUrl: 'https://panel.test' });
	return { ...ctx, streams, world, advance: (ms) => { clock += ms; } };
}

const target = { guildId: MAIN, channelId: CHANNEL, ping: 'none' };
const twitchStream = (id, extra = {}) => ({ id, user_id: '777', game_id: '32982', user_login: 'brl_tv', user_name: 'BRL_TV', title: 'Soirée RP', game_name: 'GTA V', viewer_count: 120, started_at: '2026-10-01T17:55:00Z', thumbnail_url: 'https://thumb/{width}x{height}.jpg', ...extra });

test('twitch: missing keys reported; a live is announced once, peak kept, message edited and live role removed at the end', async () => {
	const { streams, owner, executor, world, advance } = await setup();
	const sub = await streams.save(owner, { platform: 'twitch', channel: 'https://twitch.tv/BRL_TV', targets: [target], config: { liveRole: { userId: STREAMER, roleByGuild: { [MAIN]: LIVE_ROLE } } } });
	assert.equal(sub.channel, 'brl_tv');
	await streams.tick();
	assert.match((await streams.get(sub.id)).state.error, /manquants/);

	const creds = await streams.setCredentials(owner, { twitch: { clientId: 'abc', clientSecret: 'secret' } });
	assert.deepEqual(creds.twitch, { clientId: 'abc', hasSecret: true });
	await streams.setCredentials(owner, { twitch: { clientId: 'abc', clientSecret: '' } });
	assert.equal((await streams.credentials()).twitch.hasSecret, true, 'an empty secret keeps the saved one');

	world.twitch = [twitchStream('s1')];
	await streams.tick();
	const sent = executor.announcements.at(-1);
	assert.match(sent.payload.content, /BRL_TV\*\* est en live/);
	assert.equal(sent.payload.embed.title, 'Soirée RP');
	assert.equal(sent.payload.embed.url, 'https://twitch.tv/brl_tv');
	assert.equal(sent.payload.embed.authorName, 'BRL_TV');
	assert.equal(sent.payload.embed.authorIconUrl, 'https://avatar/brl.png');
	assert.equal(sent.payload.embed.thumbnailUrl, 'https://static-cdn.jtvnw.net/ttv-boxart/32982-285x380.jpg');
	assert.deepEqual(sent.payload.embed.fields.map(f => f.value), ['GTA V', '120', `<t:${Date.UTC(2026, 9, 1, 17, 55) / 1000}:R>`]);
	assert.deepEqual(sent.options.buttons, [{ label: 'Regarder le live', url: 'https://twitch.tv/brl_tv', emoji: '🔴' }]);
	assert.ok(executor.memberRoles.get(`${MAIN}:${STREAMER}`).includes(LIVE_ROLE));

	world.twitch = [twitchStream('s1', { viewer_count: 300 })];
	advance(60_000);
	await streams.tick();
	assert.equal(executor.announcements.length, 1, 'same live: no second message');
	assert.equal((await streams.get(sub.id)).state.peakViewers, 300);
	assert.equal(world.tokenCalls, 1, 'token reused');

	world.twitch = [];
	advance(2 * 3_600_000);
	await streams.tick();
	const edited = [...executor.posted.get(CHANNEL).values()].at(-1);
	assert.match(edited.content, /BRL_TV\*\* a terminé son live/);
	assert.deepEqual(edited.embed.fields.slice(0, 3).map(f => f.value), ['2 h 06', '300 spectateurs', 'GTA V']);
	assert.equal(edited.embed.thumbnailUrl, 'https://avatar/brl.png');
	assert.equal(edited.embed.imageUrl, null);
	assert.deepEqual(edited.buttons, [{ label: 'Voir la chaîne', url: 'https://twitch.tv/brl_tv', emoji: '📺' }]);
	assert.ok(!executor.memberRoles.get(`${MAIN}:${STREAMER}`).includes(LIVE_ROLE));
	assert.deepEqual((await streams.history()).map(h => h.kind), ['end', 'live']);

	world.twitch = [twitchStream('s1')];
	await streams.tick();
	assert.equal(executor.announcements.length, 1, 'the same live coming back is not announced again');
});

test('live message: kept up to date every 5 minutes with its ping, replay linked at the end, options to turn both off', async () => {
	const { streams, owner, executor, world, advance } = await setup();
	await streams.setCredentials(owner, { twitch: { clientId: 'abc', clientSecret: 'secret' } });
	const pinged = { guildId: MAIN, channelId: CHANNEL, ping: 'roles', roleIds: [LIVE_ROLE] };
	const sub = await streams.save(owner, { platform: 'twitch', channel: 'brl_tv', targets: [pinged] });
	assert.equal(sub.config.watchButton, true);
	assert.equal(sub.config.refresh, true);
	world.twitch = [twitchStream('s1')];
	await streams.tick();
	const posted = () => [...(executor.posted.get(CHANNEL)?.values() ?? [])];

	advance(4 * 60_000);
	world.twitch = [twitchStream('s1', { viewer_count: 250, title: 'Braquage en cours', game_name: 'Just Chatting' })];
	await streams.tick();
	assert.equal(posted().length, 0, 'not before 5 minutes');
	advance(60_000);
	await streams.tick();
	const fresh = posted().at(-1);
	assert.equal(fresh.embed.title, 'Braquage en cours');
	assert.deepEqual(fresh.embed.fields.slice(0, 2).map(f => f.value), ['Just Chatting', '250']);
	assert.equal(fresh.content.split('\n')[0], `<@&${LIVE_ROLE}>`, 'the mention stays in the edited message');
	assert.equal(fresh.buttons[0].label, 'Regarder le live');
	assert.equal(executor.announcements.length, 1);
	advance(60_000);
	await streams.tick();
	assert.equal(posted().length, 1, 'one edit per 5 minutes');

	world.vods = [{ stream_id: 'other', url: 'https://www.twitch.tv/videos/1' }, { stream_id: 's1', url: 'https://www.twitch.tv/videos/2' }];
	world.twitch = [];
	advance(60_000);
	await streams.tick();
	const ended = posted().at(-1);
	assert.equal(ended.embed.url, 'https://www.twitch.tv/videos/2');
	assert.equal(ended.buttons[0].label, 'Revoir le live');
	assert.ok(ended.embed.fields.some(f => f.value === 'Just Chatting'));

	// Both options off: no button, the message is left alone while the live runs
	await streams.save(owner, { id: sub.id, config: { watchButton: false, refresh: false } });
	world.twitch = [twitchStream('s2')];
	advance(60_000);
	await streams.tick();
	assert.deepEqual(executor.announcements.at(-1).options.buttons, []);
	const before = posted().length;
	advance(10 * 60_000);
	await streams.tick();
	assert.equal(posted().length, before);
});

test('messages: what a platform does not give is dropped, the old default messages follow the new ones, edited ones are kept', async () => {
	const { core, streams, owner, executor } = await setup();
	const sub = await streams.save(owner, { platform: 'kick', channel: 'brl', targets: [target] });
	await streams.test(owner, sub.id);
	const sent = executor.announcements.at(-1).payload.embed;
	assert.equal(sent.authorName, 'brl');
	assert.equal(sent.authorIconUrl, null, 'no picture without the Kick keys');
	assert.equal(sent.thumbnailUrl, null);
	assert.equal(sent.footerText, 'Kick');

	const old = { content: '🔴 **{streamer}** est en live !', embed: { title: '{title}', url: '{url}', description: '🎮 {game}\n👀 {viewers} spectateurs', imageUrl: '{thumbnail}', color: '#53fc18', timestamp: true } };
	const custom = { content: 'Mon message', embed: { title: '{title}' } };
	await core.db.prepare('UPDATE stream_subscriptions SET payloads = ? WHERE id = ?').run(JSON.stringify({ live: old, video: custom, clip: custom }), sub.id);
	const loaded = await streams.get(sub.id);
	assert.equal(loaded.payloads.live.embed.authorIconUrl, '{avatar}');
	assert.equal(loaded.payloads.live.embed.description, '');
	assert.equal(loaded.payloads.video.content, 'Mon message');

	// The Twitch clip message names who made the clip
	await streams.setCredentials(owner, { twitch: { clientId: 'abc', clientSecret: 'secret' } });
	const tw = await streams.save(owner, { platform: 'twitch', channel: 'brl_tv', targets: [target], config: { shorts: true } });
	assert.deepEqual(tw.payloads.clip.embed.fields.map(f => f.value), ['{clip.auteur}']);
	await streams.test(owner, tw.id, 'clip');
	assert.deepEqual(executor.announcements.at(-1).payload.embed.fields.map(f => f.value), ['Un membre']);
});

test('title filters: required and excluded words', async () => {
	const { streams, owner, executor, world } = await setup();
	await streams.setCredentials(owner, { twitch: { clientId: 'abc', clientSecret: 'secret' } });
	await streams.save(owner, { platform: 'twitch', channel: 'brl_tv', targets: [target], config: { requireWords: ['RP'], excludeWords: ['rediffusion'] } });
	world.twitch = [twitchStream('s1', { title: 'Rediffusion RP' })];
	await streams.tick();
	assert.equal(executor.announcements.length, 0);
	world.twitch = [twitchStream('s2', { title: 'Nouvelle saison RP' })];
	await streams.tick();
	assert.equal(executor.announcements.length, 1);
});

test('youtube: first look only remembers, then new videos announced, Shorts only when asked, checked every 5 minutes', async () => {
	const { streams, owner, executor, world, advance } = await setup();
	const t0 = Date.UTC(2026, 9, 1, 12, 0);
	world.videos = [{ id: 'old00000001', title: 'Ancienne', at: t0 }];
	const sub = await streams.save(owner, { platform: 'youtube', channel: UC, displayName: 'BRL', targets: [target], config: { lives: false } });
	await streams.tick();
	assert.equal(executor.announcements.length, 0);

	world.videos = [{ id: 'short000001', title: 'Un short', at: t0 + 2000, short: true }, { id: 'new00000001', title: 'Épisode 2', at: t0 + 1000 }, ...world.videos];
	await streams.tick();
	assert.equal(executor.announcements.length, 0, 'not checked again before 5 minutes');
	advance(5 * 60_000);
	await streams.tick();
	assert.equal(executor.announcements.length, 1, 'the Short is skipped');
	assert.equal(executor.announcements[0].payload.embed.title, 'Épisode 2');
	assert.equal(executor.announcements[0].payload.embed.imageUrl, 'https://i.ytimg.com/vi/new00000001/hq.jpg');
	assert.equal((await streams.get(sub.id)).state.lastVideoId, 'short000001');
});

test('test message and permissions', async () => {
	const { streams, owner, executor } = await setup();
	const sub = await streams.save(owner, { platform: 'kick', channel: 'brl', targets: [target] });
	assert.deepEqual(await streams.test(owner, sub.id), { sent: 1, total: 1 });
	assert.match(executor.announcements.at(-1).payload.embed.title, /test/);
	// A test pings nobody and is not crossposted
	assert.equal(executor.announcements.at(-1).target.ping, 'none');
	assert.deepEqual(executor.announcements.at(-1).target.roleIds, []);
	assert.equal(executor.announcements.at(-1).target.publish, false);
	const nobody = { id: '1', can: () => false };
	await assert.rejects(streams.save(nobody, { platform: 'kick', channel: 'x2', targets: [target] }), /notifications.manage/);
	await streams.remove(owner, sub.id);
	assert.equal((await streams.list()).length, 0);
});

const tiktokRoom = (status, extra = {}) => ({
	statusCode: 0, message: '',
	data: {
		user: { uniqueId: 'brl.officiel', nickname: 'Brothers Life', avatarLarger: 'https://avatar.tiktokcdn/brl.webp', roomId: status === 2 ? '7704837379474852622' : '', status },
		liveRoom: { title: 'Course de la bêta', status, startTime: 1793922307, coverUrl: 'https://cover.tiktokcdn/x.webp', liveRoomStats: { userCount: 37 }, ...extra },
	},
});

test('tiktok: profile link accepted, live announced once (no key), account asked once, unknown account reported', async () => {
	const { streams, owner, executor, world, advance } = await setup();
	const sub = await streams.save(owner, { platform: 'tiktok', channel: 'https://www.tiktok.com/@BRL.Officiel?lang=fr', targets: [target] });
	assert.equal(sub.channel, 'brl.officiel');
	assert.deepEqual(sub.payloads.live.embed.fields.map(f => f.value), ['{viewers}', '{started}'], 'TikTok gives no game');
	await assert.rejects(streams.save(owner, { platform: 'tiktok', channel: 'pas valide !', targets: [target] }), /TikTok invalide/);
	// The same account followed a second time (other message): one call per check
	await streams.save(owner, { platform: 'tiktok', channel: '@brl.officiel', targets: [target], config: { lives: true } });

	world.tiktok = tiktokRoom(4);
	await streams.tick();
	assert.equal(executor.announcements.length, 0);
	assert.equal((await streams.get(sub.id)).state.error, null);
	assert.equal(world.tiktokCalls, 1);

	world.tiktok = tiktokRoom(2);
	advance(60_000);
	await streams.tick();
	assert.equal(executor.announcements.length, 2, 'one message per subscription');
	const sent = executor.announcements[0];
	assert.match(sent.payload.content, /Brothers Life\*\* est en live/);
	assert.equal(sent.payload.embed.title, 'Course de la bêta');
	assert.equal(sent.payload.embed.url, 'https://www.tiktok.com/@brl.officiel/live');
	assert.equal(sent.payload.embed.fields[0].value, '37');
	assert.equal(sent.payload.embed.authorIconUrl, 'https://avatar.tiktokcdn/brl.webp');

	advance(60_000);
	await streams.tick();
	assert.equal(executor.announcements.length, 2, 'same live: no second message');
	assert.equal((await streams.get(sub.id)).state.live, true);

	world.tiktok = tiktokRoom(4);
	advance(60_000);
	await streams.tick();
	assert.equal((await streams.get(sub.id)).state.live, false);

	world.tiktok = { data: null, message: 'user_not_found', statusCode: 19881007 };
	advance(60_000);
	await streams.tick();
	assert.match((await streams.get(sub.id)).state.error, /introuvable/);
});

test('hashtags: a live is announced only with the tag (title or Twitch tags), a YouTube video when its description has it', async () => {
	const { streams, owner, executor, world, advance } = await setup();
	const tt = await streams.save(owner, { platform: 'tiktok', channel: 'brl.officiel', targets: [target], config: { requireWords: ['#BrothersLife'] } });
	assert.deepEqual(tt.config.requireWords, ['#brotherslife']);
	world.tiktok = tiktokRoom(2, { title: 'Course #BrothersLifeRP' });
	await streams.tick();
	assert.equal(executor.announcements.length, 0, 'another tag');
	await streams.remove(owner, tt.id);

	await streams.save(owner, { platform: 'tiktok', channel: 'brl.officiel', targets: [target], config: { requireWords: ['#BrothersLife'] } });
	world.tiktok = tiktokRoom(2, { title: 'Course de la bêta #brotherslife' });
	advance(60_000);
	await streams.tick();
	assert.equal(executor.announcements.length, 1);

	await streams.setCredentials(owner, { twitch: { clientId: 'abc', clientSecret: 'secret' } });
	await streams.save(owner, { platform: 'twitch', channel: 'brl_tv', targets: [target], config: { requireWords: ['#brl'] } });
	world.twitch = [twitchStream('t1', { title: 'Soirée RP', tags: ['BRL', 'Français'] })];
	advance(60_000);
	await streams.tick();
	assert.equal(executor.announcements.length, 2, 'tag of the Twitch live');

	const yt = await streams.save(owner, { platform: 'youtube', channel: UC, displayName: 'BRL', targets: [target], config: { lives: false, requireWords: ['#brl'] } });
	world.videos = [{ id: 'old00000001', title: 'Ancienne', at: Date.UTC(2026, 8, 1) }];
	await streams.tick();
	world.videos = [
		{ id: 'tag00000001', title: 'Course folle', description: 'Sur le serveur #BRL', at: Date.UTC(2026, 9, 1, 18, 30) },
		{ id: 'tag00000002', title: 'Autre vidéo', description: 'sans tag', at: Date.UTC(2026, 9, 1, 18, 20) },
		...world.videos,
	];
	advance(10 * 60_000);
	await streams.tick();
	assert.equal(executor.announcements.length, 3);
	assert.equal(executor.announcements.at(-1).payload.embed.title, 'Course folle');
	assert.equal((await streams.get(yt.id)).state.lastVideoId, 'tag00000001');
});

const CLIPS_CHANNEL = '610000000000000002';
const VIDEOS_CHANNEL = '610000000000000003';
const twitchClip = (id, at, extra = {}) => ({ id, url: `https://clips.twitch.tv/${id}`, broadcaster_name: 'BRL_TV', creator_name: 'Spectateur', title: `Clip ${id}`, view_count: 3, created_at: new Date(at).toISOString(), thumbnail_url: 'https://clips/x.jpg', ...extra });

test('routes: lives, videos and Shorts each go to their channels with their message, the old setup keeps working', async () => {
	const { core, streams, owner, executor, world, advance } = await setup();
	executor.channels.set(CLIPS_CHANNEL, { guildId: MAIN, name: 'clips' });
	executor.channels.set(VIDEOS_CHANNEL, { guildId: MAIN, name: 'videos' });

	const sub = await streams.save(owner, {
		platform: 'youtube', channel: UC, displayName: 'BRL', targets: [target],
		config: { shorts: true, videoTargets: [{ guildId: MAIN, channelId: VIDEOS_CHANNEL, ping: 'none' }], clipTargets: [{ guildId: MAIN, channelId: CLIPS_CHANNEL, ping: 'none' }] },
		payloads: { clip: { content: 'Short de {streamer}', embed: { title: '{title}' } } },
	});
	world.videos = [{ id: 'old00000001', title: 'Ancienne', at: Date.UTC(2026, 8, 1) }];
	await streams.tick();
	world.videos = [
		{ id: 'sho00000001', title: 'Un short', short: true, at: Date.UTC(2026, 9, 1, 18, 2) },
		{ id: 'vid00000001', title: 'Une vidéo', at: Date.UTC(2026, 9, 1, 18, 1) },
		...world.videos,
	];
	advance(10 * 60_000);
	await streams.tick();
	const [video, short] = executor.announcements;
	assert.equal(video.channelId, VIDEOS_CHANNEL);
	assert.match(video.payload.content, /Nouvelle vidéo/);
	assert.equal(short.channelId, CLIPS_CHANNEL);
	assert.equal(short.payload.content, 'Short de Chaîne BRL');
	assert.deepEqual((await streams.history()).map(h => h.kind).sort(), ['short', 'video']);

	// Test of one kind: its channels, its message
	assert.deepEqual(await streams.test(owner, sub.id, 'clip'), { sent: 1, total: 1 });
	assert.equal(executor.announcements.at(-1).channelId, CLIPS_CHANNEL);
	await assert.rejects(streams.test(owner, sub.id, 'autre'), /type/);

	// Saved before the split: no routes, no clip message. Videos and Shorts keep the lives' channels and the video message
	const old = await streams.save(owner, { platform: 'youtube', channel: UC, displayName: 'Ancienne', targets: [target], config: { shorts: true }, payloads: { video: { content: 'Message perso', embed: {} } } });
	const payloads = (await streams.get(old.id)).payloads;
	await core.db.prepare('UPDATE stream_subscriptions SET payloads = ? WHERE id = ?').run(JSON.stringify({ live: payloads.live, video: payloads.video }), old.id);
	const loaded = await streams.get(old.id);
	assert.equal(loaded.config.clipTargets, null);
	assert.equal(loaded.payloads.clip.content, 'Message perso');
	assert.deepEqual(await streams.test(owner, old.id, 'clip'), { sent: 1, total: 1 });
	assert.equal(executor.announcements.at(-1).channelId, CHANNEL);
});

test('routes: every announced kind needs a channel, a kind may go alone, unused routes are dropped', async () => {
	const { streams, owner } = await setup();
	const clipRoute = [{ guildId: MAIN, channelId: CLIPS_CHANNEL, ping: 'none' }];
	await assert.rejects(streams.save(owner, { platform: 'twitch', channel: 'brl_tv', targets: [] }), /au moins un salon/);
	await assert.rejects(streams.save(owner, { platform: 'twitch', channel: 'brl_tv', targets: [], config: { clipTargets: clipRoute, shorts: true } }), /les lives/);
	await assert.rejects(streams.save(owner, { platform: 'twitch', channel: 'brl_tv', targets: [target], config: { clipTargets: [], shorts: true } }), /les clips/);
	const alone = await streams.save(owner, { platform: 'twitch', channel: 'brl_tv', targets: [], config: { lives: false, shorts: true, clipTargets: clipRoute } });
	assert.equal(alone.config.clipTargets[0].channelId, CLIPS_CHANNEL);
	const kick = await streams.save(owner, { platform: 'kick', channel: 'brl', targets: [target], config: { clipTargets: clipRoute } });
	assert.equal(kick.config.clipTargets, null);
	const nobody = { id: '1', can: (p) => p === 'notifications.manage' };
	await assert.rejects(streams.save(nobody, { platform: 'twitch', channel: 'other', targets: [target], config: { clipTargets: [{ ...clipRoute[0], ping: 'everyone' }] } }), /everyone/);
});

test('twitch clips: first look remembers, then each clip announced once, late ones included, 3 per check, every 5 minutes', async () => {
	const { streams, owner, executor, world, advance } = await setup();
	executor.channels.set(CLIPS_CHANNEL, { guildId: MAIN, name: 'clips' });
	await streams.setCredentials(owner, { twitch: { clientId: 'abc', clientSecret: 'secret' } });
	const start = Date.UTC(2026, 9, 1, 18, 0);
	const sub = await streams.save(owner, { platform: 'twitch', channel: 'brl_tv', targets: [target], config: { lives: false, shorts: true, clipTargets: [{ guildId: MAIN, channelId: CLIPS_CHANNEL, ping: 'none' }], excludeWords: ['#test'] } });
	assert.match(sub.payloads.clip.content, /Nouveau clip/);

	world.clips = [twitchClip('old', start - 60_000)];
	await streams.tick();
	assert.equal(executor.announcements.length, 0, 'clips older than the first look');

	// Twitch sorts by views: the date decides
	world.clips = [twitchClip('old', start - 60_000), twitchClip('b', start + 120_000, { view_count: 50 }), twitchClip('a', start + 60_000)];
	advance(60_000);
	await streams.tick();
	assert.equal(world.clipCalls.length, 1, 'not asked again before 5 minutes');
	advance(4 * 60_000);
	await streams.tick();
	assert.match(world.clipCalls.at(-1), /broadcaster_id=777/);
	assert.deepEqual(executor.announcements.map(a => a.payload.embed.title), ['Clip a', 'Clip b']);
	const sent = executor.announcements[0];
	assert.equal(sent.channelId, CLIPS_CHANNEL);
	assert.equal(sent.payload.embed.url, 'https://clips.twitch.tv/a');
	assert.equal(world.userCalls, 1);

	// Same clips again, plus one that showed up late with an older date, plus a filtered one
	world.clips.push(twitchClip('late', start + 90_000), twitchClip('tagged', start + 100_000, { title: 'Essai #test' }));
	advance(5 * 60_000);
	await streams.tick();
	assert.deepEqual(executor.announcements.map(a => a.payload.embed.title), ['Clip a', 'Clip b', 'Clip late']);
	assert.equal(world.userCalls, 1, 'broadcaster id kept');

	// A burst: 3 per check, the rest at the next one
	const later = start + 11 * 60_000;
	world.clips = [1, 2, 3, 4].map(n => twitchClip(`n${n}`, later + n * 1000));
	advance(5 * 60_000);
	await streams.tick();
	assert.equal(executor.announcements.length, 6);
	advance(5 * 60_000);
	await streams.tick();
	assert.equal(executor.announcements.length, 7);
	assert.equal(executor.announcements.at(-1).payload.embed.title, 'Clip n4');
	assert.ok((await streams.history()).some(h => h.kind === 'short' && h.url === 'https://clips.twitch.tv/n4'));
});

test('twitch clips: off by default, and an API error stays on the channel without blocking', async () => {
	const { streams, owner, world, advance, executor } = await setup();
	await streams.setCredentials(owner, { twitch: { clientId: 'abc', clientSecret: 'secret' } });
	const sub = await streams.save(owner, { platform: 'twitch', channel: 'brl_tv', targets: [target] });
	await streams.tick();
	assert.equal(world.clipCalls.length, 0);
	assert.equal(world.userCalls, 0);

	await streams.save(owner, { id: sub.id, config: { shorts: true } });
	world.clipsDown = true;
	advance(60_000);
	await streams.tick();
	assert.equal(world.clipCalls.length, 1);
	assert.match((await streams.get(sub.id)).state.error, /503/);

	// The channel is checked again 5 minutes later, its live still followed in between
	world.clipsDown = false;
	world.twitch = [twitchStream('s1')];
	advance(60_000);
	await streams.tick();
	assert.equal(world.clipCalls.length, 1);
	assert.equal(executor.announcements.length, 1);
	advance(4 * 60_000);
	await streams.tick();
	assert.equal(world.clipCalls.length, 2);
	assert.equal((await streams.get(sub.id)).state.error, null);
});

const person = (id, permissions = []) => ({ id, source: 'bot', can: p => permissions.includes(p) });

test('tiktok refused: checks get rarer, the staff is told once, a new answer resets it', async () => {
	const { streams, owner, world, advance } = await setup();
	const sub = await streams.save(owner, { platform: 'tiktok', channel: 'brl.officiel', targets: [target] });
	world.tiktokDown = true;
	for (let i = 0; i < 60; i++) {
		await streams.tick();
		advance(60_000);
	}
	assert.ok(world.tiktokCalls <= 7, `${world.tiktokCalls} calls in an hour`);
	assert.match((await streams.get(sub.id)).state.error, /\/live/);
	assert.equal(world.told.length, 1);
	assert.equal(world.told[0].type, 'stream_down');
	world.tiktokDown = false;
	world.tiktok = tiktokRoom(4);
	advance(6 * 3_600_000);
	await streams.tick();
	assert.equal((await streams.get(sub.id)).state.error, null);
	assert.deepEqual(await streamsDown(streams, world), []);
});

async function streamsDown(streams, world) {
	world.told.length = 0;
	await streams.tick();
	return world.told;
}

test('phone relay: a TikTok notification announces the live once, other texts do nothing and are not kept', async () => {
	const { streams, owner, executor, world, advance } = await setup();
	world.tiktokDown = true;
	const sub = await streams.save(owner, { platform: 'tiktok', channel: 'brl.officiel', targets: [target], config: { signalName: 'Brothers Life 🔥', manualHours: 2 } });
	await streams.save(owner, { platform: 'tiktok', channel: 'filtre', targets: [target], config: { requireWords: ['#brotherslife'] } });
	const phone = person('300000000000000077', ['notifications.signal']);
	await assert.rejects(streams.signal(person('300000000000000078'), 'x'), /notifications.signal/);

	assert.equal((await streams.signal(phone, 'brl.officiel t’a envoyé un message')).result, 'other');
	assert.equal((await streams.signals())[0].text, null, 'a private message is never kept');
	assert.equal((await streams.signal(phone, 'inconnu est en LIVE')).result, 'unknown');
	assert.equal((await streams.signal(phone, 'pasbrl.officiel est en LIVE')).result, 'unknown', 'whole names only');
	assert.equal((await streams.signal(phone, 'filtre est en LIVE : autre jeu')).result, 'filtered');
	assert.equal(executor.announcements.length, 0);

	// Two phones at once: one message
	const both = await Promise.all([1, 2].map(() => streams.signal(phone, 'TikTok\nBROTHERS LIFE 🔥 est en LIVE : Course avec @filtre')));
	assert.deepEqual(both.map(r => r.result).sort(), ['already', 'announced']);
	assert.equal(executor.announcements.length, 1);
	const { payload } = executor.announcements[0];
	assert.equal(payload.embed.title, 'Course avec @filtre');
	assert.equal(payload.embed.url, 'https://www.tiktok.com/@brl.officiel/live');
	assert.equal(payload.embed.fields.length, 1, 'no viewers field: TikTok does not say');

	advance(60 * 60_000);
	await streams.tick();
	assert.equal((await streams.get(sub.id)).state.live, true, 'a check does not close it');
	advance(61 * 60_000);
	await streams.tick();
	assert.equal((await streams.get(sub.id)).state.live, false, 'closed on its own after the chosen time');
	assert.equal((await streams.signal(phone, 'filtre est en direct : ville #BrothersLife')).result, 'announced');
});

test('/live: a streamer announces their own account only, then ends it', async () => {
	const { streams, owner, executor } = await setup();
	await streams.save(owner, { platform: 'tiktok', channel: 'brl.officiel', displayName: 'BRL', targets: [target], config: { requireWords: ['#brotherslife'], liveRole: { userId: STREAMER, roleByGuild: { [MAIN]: LIVE_ROLE } } } });
	await streams.save(owner, { platform: 'tiktok', channel: 'autre', targets: [target] });
	const streamer = person(STREAMER);
	await assert.rejects(streams.goLive(person('300000000000000078')), /relié/);
	await assert.rejects(streams.goLive(streamer, { channel: 'autre' }), /pas à toi/);
	assert.deepEqual((await streams.accounts(streamer)).map(a => a.channel), ['brl.officiel']);

	assert.equal((await streams.goLive(streamer, { title: 'Soirée RP' })).name, 'BRL');
	assert.equal(executor.announcements.at(-1).payload.embed.title, 'Soirée RP');
	assert.ok(executor.memberRoles.get(`${MAIN}:${STREAMER}`).includes(LIVE_ROLE));
	await assert.rejects(streams.goLive(streamer), /déjà annoncé/);
	await streams.endLive(streamer);
	assert.ok(!executor.memberRoles.get(`${MAIN}:${STREAMER}`).includes(LIVE_ROLE));
	await assert.rejects(streams.endLive(streamer), /Aucun live/);
	await assert.rejects(streams.goLive(streamer), /10 minutes/);
	await assert.rejects(streams.goLive(owner), /Précise le compte/);
	await streams.goLive(owner, { channel: '@autre' });
	assert.equal(executor.announcements.length, 2);
});

test('euler: one alert per account, a signed webhook announces, the end closes, the bot only removes its own alerts', async () => {
	const { streams, owner, executor, world, advance } = await setup();
	world.euler = { key: 'good', alerts: [{ id: 1, alert_creator_username: 'someone_else' }], calls: [] };
	world.tiktokDown = true;
	const brl = await streams.save(owner, { platform: 'tiktok', channel: 'brl.officiel', targets: [target] });
	await streams.save(owner, { platform: 'tiktok', channel: 'filtre', targets: [target], config: { requireWords: ['#brotherslife'] } });
	await assert.rejects(streams.setCredentials(owner, { eulerKey: 'bad' }), /refuse la clé/);
	assert.equal((await streams.euler()).hasKey, false);
	const saved = await streams.setCredentials(owner, { eulerKey: 'good' });
	assert.deepEqual(saved.euler, { hasKey: true });
	assert.doesNotMatch(JSON.stringify([saved, await streams.euler()]), /good|whsec/);
	await streams.tick();
	const state = await streams.euler();
	assert.deepEqual(state.accounts.map(a => a.active), [true, true]);
	assert.equal(state.max, 5);
	assert.equal(world.tiktokCalls, 0, 'TikTok itself is not asked any more');
	assert.equal((await streams.get(brl.id)).state.error, null);

	const send = (channel, body) => streams.eulerHook(channel, JSON.stringify(body), signed(JSON.stringify(body)));
	const hook = (channel, room = {}, label = 'online') => send(channel, {
		metadata: {}, newState: label === 'online' ? 1 : 2, newStateLabel: label, previousState: 0, previousStateLabel: 'unknown',
		data: { unique_id: channel, room_info: room, user: { unique_id: channel, nickname: 'Brothers' } },
	});
	assert.equal(await streams.eulerHook('brl.officiel', '{}', 'a'.repeat(64)), false, 'bad signature');
	await streams.testEuler(owner, 'brl.officiel');
	assert.equal(await hook('brl.officiel'), true);
	assert.equal((await streams.signals())[0].result, 'test');
	// An alert just made sends the current state; a second test talks about the account Euler uses as an example
	await hook('brl.officiel', {}, 'offline');
	assert.equal((await streams.signals())[0].result, 'offline');
	await send('brl.officiel', { newState: 1, newStateLabel: 'online', data: { unique_id: 'an_example' } });
	assert.equal((await streams.signals())[0].result, 'test');
	for (const body of [{}, { newStateLabel: 'unknown' }, { data: { room_info: { title: 'Live' } } }]) {
		await send('brl.officiel', body);
		assert.equal((await streams.signals())[0].result, 'other');
	}
	assert.equal(executor.announcements.length, 0, 'only a clear "online" is announced');

	await hook('brl.officiel', { title: 'Soirée RP', user_count: 12, cover: { url_list: ['https://img/x.jpg'] } });
	await hook('brl.officiel', { title: 'Soirée RP' });
	assert.equal(executor.announcements.length, 1);
	const { embed } = executor.announcements[0].payload;
	assert.equal(embed.title, 'Soirée RP');
	assert.equal(embed.imageUrl, 'https://img/x.jpg');
	assert.equal(embed.fields[0].value, '12');

	await hook('filtre');
	assert.equal((await streams.signals())[0].result, 'untitled');
	await hook('filtre', { title: 'autre' });
	assert.equal((await streams.signals())[0].result, 'filtered');
	await hook('filtre', { title: 'Ville #BrothersLife' });
	assert.equal(executor.announcements.length, 2);

	// Euler's date of last live moves at the end
	advance(5 * 3_600_000);
	await streams.tick();
	assert.equal((await streams.get(brl.id)).state.live, true, 'no early close');
	world.euler.alerts.find(a => a.alert_creator_username === 'brl.officiel').alert_creator_last_live_at = new Date(Date.UTC(2026, 9, 1, 22, 50)).toISOString();
	advance(6 * 60_000);
	await streams.tick();
	assert.equal((await streams.get(brl.id)).state.live, false);
	await hook('filtre', {}, 'offline');
	assert.equal((await streams.signals())[0].result, 'ended');
	assert.equal((await streams.list()).some(s => s.state.live), false);

	await streams.remove(owner, brl.id);
	await streams.tick();
	assert.deepEqual(world.euler.alerts.map(a => a.alert_creator_username), ['someone_else', 'filtre']);
	await streams.setCredentials(owner, { eulerKey: null });
	assert.deepEqual(world.euler.alerts.map(a => a.alert_creator_username), ['someone_else']);
});

test('euler: without a title, a live under a word filter is announced once its streamer is in game', async () => {
	const { streams, owner, executor, world, advance } = await setup();
	world.euler = { key: 'good', alerts: [], calls: [] };
	const config = { requireWords: ['#brotherslife'] };
	const sub = await streams.save(owner, { platform: 'tiktok', channel: 'streameur', targets: [target], config });
	await streams.setCredentials(owner, { eulerKey: 'good' });
	const hook = (label) => {
		const body = JSON.stringify({ newStateLabel: label, data: { unique_id: 'streameur', user: { nickname: 'Le Streameur' } } });
		return streams.eulerHook('streameur', body, signed(body));
	};
	const last = async () => (await streams.signals())[0].result;
	await hook('online');
	assert.equal(await last(), 'untitled', 'nobody to look for in game');
	assert.equal((await streams.euler()).accounts[0].needsMember, true);
	await streams.save(owner, { id: sub.id, config: { ...config, liveRole: { userId: STREAMER, roleByGuild: {} } } });
	assert.equal((await streams.euler()).accounts[0].needsMember, false);

	// Live about something else: never in game, nothing is sent, and the end forgets it
	await hook('online');
	assert.equal(await last(), 'waiting');
	await streams.tick();
	await hook('offline');
	world.inGame = [STREAMER];
	await streams.tick();
	assert.equal(executor.announcements.length, 0);

	// Joins the server after the start of the live; an unreadable game base only delays it
	world.inGame = [];
	await hook('online');
	world.gameDown = true;
	await streams.tick();
	assert.equal(executor.announcements.length, 0);
	world.gameDown = false;
	world.inGame = [STREAMER];
	await streams.tick();
	await streams.tick();
	assert.equal(executor.announcements.length, 1);
	assert.match(executor.announcements[0].payload.content, /Le Streameur/);
	assert.equal(await last(), 'announced');
	// Leaving the game does not close it, the end of the live does
	world.inGame = [];
	await streams.tick();
	assert.equal((await streams.get(sub.id)).state.live, true);
	await hook('offline');
	assert.equal((await streams.get(sub.id)).state.live, false);

	// Already in game when the live starts
	advance(3_600_000);
	world.inGame = [STREAMER];
	await hook('online');
	assert.equal(executor.announcements.length, 2);
	await hook('offline');

	// A wait whose end was missed does not last for ever
	advance(3_600_000);
	world.inGame = [];
	await hook('online');
	advance(13 * 3_600_000);
	world.inGame = [STREAMER];
	await streams.tick();
	assert.equal(executor.announcements.length, 2);
});

test('tiklive: title and hashtags filter the lives, the message follows and closes, requests stay under the daily limit', async () => {
	const { streams, owner, executor, world, advance } = await setup();
	world.tiklive = { key: 'good', live: {}, calls: [] };
	const config = { requireWords: ['#brotherslife'], liveRole: { userId: STREAMER, roleByGuild: {} } };
	const sub = await streams.save(owner, { platform: 'tiktok', channel: 'streameur', targets: [target], config });
	const other = await streams.save(owner, { platform: 'tiktok', channel: 'autre', targets: [target], config });
	await assert.rejects(streams.setCredentials(owner, { tikliveKey: 'bad' }), /refuse la clé/);
	assert.equal((await streams.tiklive()).hasKey, false);
	assert.doesNotMatch(JSON.stringify([await streams.setCredentials(owner, { tikliveKey: 'good' }), await streams.tiklive()]), /good/);
	const state = await streams.tiklive();
	assert.equal(state.limit, 3000);
	// 2 accounts, 2400 of the 3000 requests
	assert.equal(state.every, 72_000);
	await streams.tick();
	await streams.tick();
	assert.equal(world.tiklive.calls.length, 2, 'each account waits for its turn');
	assert.equal(world.tiktokCalls, 0);

	const live = { isLive: true, roomId: '1', nickname: 'Le Streameur', title: 'Soirée RP', hashtags: ['#BrothersLife'], viewerCount: 12, cover: 'https://img/x.jpg', avatar: 'https://img/a.jpg' };
	world.tiklive.live = { streameur: live, autre: { ...live, roomId: '2', title: 'Un autre jeu', hashtags: [] } };
	const next = async () => {
		advance(80_000);
		await streams.tick();
	};
	await next();
	assert.equal(executor.announcements.length, 1, 'the other live has not the word');
	const { embed } = executor.announcements[0].payload;
	assert.equal(embed.title, 'Soirée RP');
	assert.equal(embed.imageUrl, 'https://img/x.jpg');
	await next();
	assert.equal(executor.announcements.length, 1);
	assert.equal((await streams.tiklive()).accounts.find(a => a.channel === 'streameur').live, true);

	// "found: false" is also answered for real accounts: told for this account only, and not the end of its live
	world.tiklive.live.streameur = { found: false };
	await next();
	const unread = await streams.tiklive();
	assert.equal(unread.error, null);
	assert.match(unread.accounts.find(a => a.channel === 'streameur').error, /pas à lire/);
	assert.equal(unread.accounts.find(a => a.channel === 'autre').error, null);
	assert.equal((await streams.get(sub.id)).state.live, true);
	world.tiklive.live = { streameur: live, autre: { ...live, roomId: '2', title: 'Un autre jeu', hashtags: [] } };

	// An answer that fails is not the end of the live
	Object.assign(world.tiklive, { status: 502, error: 'upstream_unavailable' });
	await next();
	assert.equal((await streams.get(sub.id)).state.live, true);
	assert.match((await streams.get(sub.id)).state.error, /pas répondu/);
	// No request left: the service is left alone until the time it gave
	Object.assign(world.tiklive, { status: 429, error: 'daily_quota_exceeded' });
	await next();
	const { length } = world.tiklive.calls;
	await next();
	assert.equal(world.tiklive.calls.length, length);
	assert.match((await streams.tiklive()).error, /gratuites/);
	world.tiklive.status = null;
	world.tiklive.live = {};
	advance(700_000);
	await streams.tick();
	assert.equal((await streams.get(sub.id)).state.live, false);
	assert.equal((await streams.get(other.id)).state.live, false);
	assert.equal((await streams.get(sub.id)).state.error, null);
});

test('tiklive: a live without a title waits for the game, one told by hand is followed to its real end', async () => {
	const { streams, owner, executor, world, advance } = await setup();
	world.tiklive = { key: 'good', live: { streameur: { isLive: true, roomId: '1' } }, calls: [] };
	const sub = await streams.save(owner, { platform: 'tiktok', channel: 'streameur', targets: [target], config: { requireWords: ['#brotherslife'], liveRole: { userId: STREAMER, roleByGuild: {} } } });
	await streams.setCredentials(owner, { tikliveKey: 'good' });
	const next = async (ms = 80_000) => {
		advance(ms);
		await streams.tick();
	};
	await next();
	assert.equal(executor.announcements.length, 0);
	world.inGame = [STREAMER];
	await next();
	assert.equal(executor.announcements.length, 1);
	world.tiklive.live = {};
	await next();
	assert.equal((await streams.get(sub.id)).state.live, false);

	// /live typed just before the live starts: not closed at once, then taken over
	advance(3_600_000);
	await streams.goLive(owner, { channel: 'streameur', title: 'Ce soir' });
	assert.equal(executor.announcements.length, 2);
	await next();
	assert.equal((await streams.get(sub.id)).state.live, true);
	world.tiklive.live = { streameur: { isLive: true, roomId: '2', title: 'Ce soir' } };
	await next();
	assert.equal((await streams.get(sub.id)).state.data.manual, undefined);
	await next(5 * 3_600_000);
	assert.equal((await streams.get(sub.id)).state.live, true, 'no longer closed after a few hours');
	assert.equal(executor.announcements.length, 2, 'announced once');
	world.tiklive.live = {};
	await next();
	assert.equal((await streams.get(sub.id)).state.live, false);

	// Euler Stream keeps quiet while TikLive answers
	world.euler = { key: 'good', alerts: [], calls: [] };
	await streams.setCredentials(owner, { eulerKey: 'good' });
	const body = JSON.stringify({ newStateLabel: 'online', data: { unique_id: 'streameur' } });
	assert.equal(await streams.eulerHook('streameur', body, signed(body)), true);
	assert.equal((await streams.signals())[0].result, 'covered');
	assert.equal(executor.announcements.length, 2);
});
