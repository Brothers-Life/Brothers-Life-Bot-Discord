import { definePermission } from './permissions.js';
import { ForbiddenError, NotFoundError, ValidationError } from './errors.js';
import { normalizePayload, normalizeTargets } from './announcements.js';
import { fillPayload } from './onboarding.js';
import { filterWords, passesWords } from './wordFilter.js';
import { createEulerClient, readWebhook, validSignature } from './eulerAlerts.js';
import { createTikliveClient } from './tiklive.js';
import { createTokenCache, kickAvatar, kickLive, tiktokLive, tiktokVideos, twitchClips, twitchLive, twitchUsers, twitchVod, youtubeAvatar, youtubeChannelId, youtubeLive, youtubeVideos } from './streamProviders.js';

definePermission('notifications.view', { label: 'Voir les notifications de streams et vidéos', category: 'Communauté' });
definePermission('notifications.manage', { label: 'Gérer les notifications de streams et vidéos (et les clés des plateformes)', category: 'Communauté' });
definePermission('notifications.signal', { label: 'Annoncer un live TikTok (relais par téléphone, /live)', category: 'Communauté' });

const SNOWFLAKE = /^\d{17,20}$/;
const YOUTUBE_EVERY = 5 * 60_000;
const CLIPS_EVERY = 5 * 60_000;
// A clip can reach the Twitch API after a newer one: the recent ones are read again, the history tells which are done
const CLIP_WINDOW = 30 * 60_000;
const PER_CHECK = 3;
// The message of a running live is edited with its fresh numbers and picture
const REFRESH_EVERY = 5 * 60_000;
const AVATAR_TTL = 6 * 3_600_000;
const ENDED_COLOR = '#4f545c';
// TikTok refuses: checks get rarer, up to this wait
const RETRY_MAX = 6 * 3_600_000;
// A platform that keeps failing this long is told to the staff, once
const DOWN_AFTER = 30 * 60_000;
// A phone can show the notification of the same live again; a member cannot ping twice in a row
const SIGNAL_REPEAT = 30 * 60_000;
const MANUAL_REPEAT = 10 * 60_000;
const SIGNALS_KEPT = 10;
const SIGNALS_KEY = 'streams.signals';
const DOWN_KEY = 'streams.down';
// Euler Stream: alerts made by the bot, { alerts: { account: { id, targetId, lastLiveAt } }, max, error, syncedAt }
const EULER_KEY = 'streams.euler';
const EULER_SAMPLE_KEY = 'streams.eulerSample';
const EULER_EVERY = 5 * 60_000;
const EULER_TEST = 60_000;
// Euler tells the end by itself: this only closes a live whose end was missed
const EULER_HOURS = 24;
// A streamer live but not on the game server yet: announced if they join within this time
const WAIT_FOR_GAME = 12 * 3_600_000;
// TikLive API: { limit: requests a day, error, checkedAt }. A fifth of the day's requests is kept aside
const TIKLIVE_KEY = 'streams.tiklive';
const TIKLIVE_LIMIT = 2500;
const TIKLIVE_SHARE = 0.8;
const DAY = 86_400_000;
// /live typed a little before the live really starts
const MANUAL_GRACE = 10 * 60_000;
const COLORS = { twitch: '#9146ff', youtube: '#ff0000', kick: '#53fc18', tiktok: '#ff0050' };
export const PLATFORMS = { twitch: 'Twitch', youtube: 'YouTube', kick: 'Kick', tiktok: 'TikTok' };
// What each platform can announce. `clip` = Twitch clips and YouTube Shorts
export const STREAM_KINDS = { twitch: ['live', 'clip'], youtube: ['live', 'video', 'clip'], kick: ['live'], tiktok: ['live'] };
const KIND_LABELS = { live: 'les lives', video: 'les vidéos', clip: 'les clips' };
const KIND_ENABLED = { live: 'lives', video: 'videos', clip: 'shorts' };
// Stored in stream_history, whose CHECK has one kind for short formats
const HISTORY_KINDS = { clip: 'short' };

// Page of a followed channel
export function channelUrl(platform, channel) {
	if (platform === 'youtube') return `https://www.youtube.com/channel/${channel}`;
	if (platform === 'tiktok') return `https://www.tiktok.com/@${channel}/live`;
	return `https://${platform === 'twitch' ? 'twitch.tv' : 'kick.com'}/${channel}`;
}

export function defaultPayloads(platform) {
	const color = COLORS[platform];
	const base = { authorName: '{streamer}', authorIconUrl: '{avatar}', title: '{title}', url: '{url}', imageUrl: '{thumbnail}', footerText: '{platform}', color, timestamp: true };
	// Twitch and Kick give the game (and its cover); YouTube does not always give the viewers
	const game = platform === 'twitch' || platform === 'kick';
	return {
		live: {
			content: '🔴 **{streamer}** est en live sur {platform} !',
			embed: {
				...base, thumbnailUrl: game ? '{game.image}' : '{avatar}',
				fields: [
					...(game ? [{ name: '🎮 Jeu', value: '{game}', inline: true }] : []),
					...(platform === 'youtube' ? [] : [{ name: '👀 Spectateurs', value: '{viewers}', inline: true }]),
					{ name: '🕒 Début', value: '{started}', inline: true },
				],
			},
		},
		video: { content: '📺 Nouvelle vidéo de **{streamer}** !', embed: { ...base } },
		clip: {
			content: `🎬 Nouveau ${platform === 'youtube' ? 'Short' : 'clip'} de **{streamer}** !`,
			embed: { ...base, fields: platform === 'twitch' ? [{ name: '✂️ Clippé par', value: '{clip.auteur}', inline: true }] : [] },
		},
	};
}

// Every platform's default messages, as the panel edits them
export function streamDefaults() {
	return Object.fromEntries(Object.keys(PLATFORMS).map(platform => [platform, Object.fromEntries(Object.entries(defaultPayloads(platform)).map(([kind, p]) => [kind, normalizePayload(p)]))]));
}

// Default messages before the v2.1 look: a subscription still on them gets the new ones
function legacyPayloads(platform) {
	const color = COLORS[platform];
	return {
		live: { content: '🔴 **{streamer}** est en live !', embed: { title: '{title}', url: '{url}', description: platform === 'tiktok' ? '👀 {viewers} spectateurs' : '🎮 {game}\n👀 {viewers} spectateurs', imageUrl: '{thumbnail}', color, timestamp: true } },
		video: { content: '📺 Nouvelle vidéo de **{streamer}** !', embed: { title: '{title}', url: '{url}', imageUrl: '{thumbnail}', color, timestamp: true } },
		clip: { content: `🎬 Nouveau ${platform === 'youtube' ? 'Short' : 'clip'} de **{streamer}** !`, embed: { title: '{title}', url: '{url}', imageUrl: '{thumbnail}', color, timestamp: true } },
	};
}

// Channels of a kind: videos and clips use the lives' channels unless they have their own
function targetsOf(s, kind) {
	return (kind !== 'live' && s.config[`${kind}Targets`]) || s.targets;
}

// Subscriptions saved before clips had a message: Shorts used the video message
function withClipPayload(platform, payloads) {
	return { ...payloads, clip: payloads.clip ?? (platform === 'youtube' ? payloads.video : normalizePayload(defaultPayloads(platform).clip)) };
}

// Messages never changed in the panel follow the current defaults
function upgradePayloads(platform, payloads) {
	const same = (a, b) => JSON.stringify(normalizePayload(a)) === JSON.stringify(normalizePayload(b));
	const old = legacyPayloads(platform);
	const fresh = defaultPayloads(platform);
	const out = {};
	for (const [kind, payload] of Object.entries(payloads)) {
		let legacy = false;
		try {
			legacy = same(payload, old[kind]) || (kind === 'clip' && platform === 'youtube' && same(payload, old.video));
		}
		catch {
			legacy = false;
		}
		out[kind] = legacy ? normalizePayload(fresh[kind]) : payload;
	}
	return out;
}

const HTTPS = /^https:\/\/\S+$/;
const IMAGE_KEYS = ['authorIconUrl', 'thumbnailUrl', 'imageUrl', 'footerIconUrl'];

// A filled message Discord accepts: a link or picture the platform did not give is dropped, so is an empty field
function cleanFilled(payload) {
	const e = { ...payload.embed };
	for (const key of ['url', ...IMAGE_KEYS]) if (!e[key] || (!HTTPS.test(e[key]) && !e[key].startsWith('attachment://'))) e[key] = null;
	e.fields = (e.fields ?? []).filter(f => f.name.trim() && f.value.trim());
	return { ...payload, embed: e };
}

function pingText(target) {
	return { everyone: '@everyone', here: '@here', roles: (target.roleIds ?? []).map(id => `<@&${id}>`).join(' ') }[target.ping] ?? '';
}

function watchButton(platform, kind, url) {
	if (!HTTPS.test(url ?? '')) return [];
	const label = { live: 'Regarder le live', video: 'Voir la vidéo', clip: platform === 'youtube' ? 'Voir le Short' : 'Voir le clip' }[kind];
	return [{ label, url, emoji: { live: '🔴', video: '▶️', clip: '🎬' }[kind] }];
}

const plain = text => String(text ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const oneLine = (text, max) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// Where a name stands in the text as a whole word, -1 when it is not there
function wordAt(text, name) {
	const word = plain(name).trim();
	if (word.length < 3) return -1;
	return text.search(new RegExp(`(?<![\\p{L}\\p{N}_])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'u'));
}

// "x est en LIVE : le titre" -> le titre
function signalTitle(text) {
	return oneLine(/(?<![\p{L}\p{N}_])(?:live|direct)(?![\p{L}\p{N}_])[^:]{0,20}:\s*(.+)$/iu.exec(text)?.[1], 200);
}

export function normalizeStreamConfig(input = {}) {
	const role = input.liveRole ?? {};
	const roles = {};
	for (const [guildId, roleId] of Object.entries(role.roleByGuild ?? {})) if (SNOWFLAKE.test(guildId) && SNOWFLAKE.test(roleId)) roles[guildId] = roleId;
	return {
		lives: input.lives !== false,
		videos: input.videos !== false,
		shorts: Boolean(input.shorts),
		requireWords: filterWords(input.requireWords),
		excludeWords: filterWords(input.excludeWords),
		endAction: ['edit', 'delete', 'none'].includes(input.endAction) ? input.endAction : 'edit',
		// Link button under the message, and the live's message kept up to date while it runs
		watchButton: input.watchButton !== false,
		refresh: input.refresh !== false,
		// TikTok: name shown by the phone notification when it is not the @account, hours before a live told by hand is closed
		signalName: oneLine(input.signalName, 100),
		// Live told without its title while words are required: announced or not
		untitled: Boolean(input.untitled),
		manualHours: Math.min(12, Math.max(1, Math.round(Number(input.manualHours)) || 4)),
		liveRole: { userId: SNOWFLAKE.test(role.userId ?? '') ? role.userId : null, roleByGuild: roles },
		// null = same channels as the lives
		videoTargets: Array.isArray(input.videoTargets) ? normalizeTargets(input.videoTargets.slice(0, 50)) : null,
		clipTargets: Array.isArray(input.clipTargets) ? normalizeTargets(input.clipTargets.slice(0, 50)) : null,
	};
}

// Text checked by the word filters: the title, the live's tags (Twitch) as #tags, the video's description (YouTube,
// where hashtags usually are)
function filterText(item) {
	return [item.title, ...(item.tags ?? []).map(t => `#${t}`), item.description].filter(Boolean).join('\n');
}

function durationText(ms) {
	const minutes = Math.max(1, Math.round(ms / 60_000));
	const h = Math.floor(minutes / 60);
	return h ? `${h} h ${String(minutes % 60).padStart(2, '0')}` : `${minutes} min`;
}

export function createStreams({ db, network, audit, executor, settings, logs, variables = null, notify: tell = null, inGame = async () => [], publicUrl = '', fetchImpl = fetch, logger = console, now = Date.now }) {
	logs.registerCategory('stream', 'Notifications de streams et vidéos');
	const token = createTokenCache({ fetchImpl, now });
	const twitchAccounts = new Map();
	// `${platform}:${channel}` -> { url, at }
	const avatars = new Map();
	// TikTok account -> { failures, at: next check }
	const tiktokRetry = new Map();
	// Subscriptions whose live is being announced by hand: a double click or two phones give one message
	const starting = new Set();
	// Euler account of the current key (its webhook secret stays in memory), and accounts being tested
	let eulerAccount = null;
	let eulerSyncAt = 0;
	let eulerSyncing = null;
	const eulerTests = new Map();
	// TikTok account -> { next: next check, freshUntil: its last answer can be trusted, error }
	const tiklive = new Map();

	const q = {
		all: db.prepare('SELECT * FROM stream_subscriptions ORDER BY platform, lower(display_name), id'),
		get: db.prepare('SELECT * FROM stream_subscriptions WHERE id = ?'),
		insert: db.prepare(`
			INSERT INTO stream_subscriptions (platform, channel, display_name, targets, payloads, config, enabled, created_by, created_at, updated_at)
			VALUES (@platform, @channel, @displayName, @targets, @payloads, @config, @enabled, @by, @at, @at)
		`),
		update: db.prepare('UPDATE stream_subscriptions SET channel = @channel, display_name = @displayName, targets = @targets, payloads = @payloads, config = @config, enabled = @enabled, updated_at = @at WHERE id = @id'),
		delete: db.prepare('DELETE FROM stream_subscriptions WHERE id = ?'),
		state: db.prepare('SELECT * FROM stream_state WHERE subscription_id = ?'),
		ensureState: db.prepare('INSERT INTO stream_state (subscription_id) VALUES (?) ON CONFLICT DO NOTHING'),
		history: db.prepare('INSERT INTO stream_history (subscription_id, kind, title, url, channels, at) VALUES (?, ?, ?, ?, ?, ?)'),
		announced: db.prepare('SELECT url FROM stream_history WHERE subscription_id = ? AND at >= ?'),
		recent: db.prepare(`
			SELECT h.*, s.display_name, s.platform FROM stream_history h JOIN stream_subscriptions s ON s.id = h.subscription_id
			ORDER BY h.at DESC, h.id DESC LIMIT ?
		`),
	};

	async function setState(id, patch) {
		await q.ensureState.run(id);
		const keys = Object.keys(patch);
		await db.prepare(`UPDATE stream_state SET ${keys.map(k => `${k} = @${k}`).join(', ')} WHERE subscription_id = @id`).run({ ...patch, id });
	}

	function toState(row) {
		if (!row) return { live: false, liveId: null, title: null, game: null, peakViewers: 0, startedAt: null, messages: [], roleHolders: [], data: {}, lastVideoId: null, lastVideoAt: null, checkedAt: null, error: null };
		return {
			data: JSON.parse(row.live_data ?? '{}'),
			live: row.live_started_at !== null, liveId: row.live_id, title: row.live_title, game: row.live_game, peakViewers: row.peak_viewers, startedAt: row.live_started_at,
			messages: JSON.parse(row.live_messages), roleHolders: JSON.parse(row.role_holders), lastVideoId: row.last_video_id, lastVideoAt: row.last_video_at,
			checkedAt: Math.max(row.checked_at ?? 0, row.videos_checked_at ?? 0) || null, error: row.error,
		};
	}

	async function toSubscription(row) {
		if (!row) return null;
		return {
			id: row.id, platform: row.platform, channel: row.channel, displayName: row.display_name, targets: JSON.parse(row.targets),
			payloads: upgradePayloads(row.platform, withClipPayload(row.platform, JSON.parse(row.payloads))), config: normalizeStreamConfig(JSON.parse(row.config)), enabled: Boolean(row.enabled),
			createdBy: row.created_by, createdAt: row.created_at, state: toState(await q.state.get(row.id)),
		};
	}

	async function getOrThrow(id) {
		const s = await toSubscription(await q.get.get(id));
		if (!s) throw new NotFoundError('Abonnement introuvable.');
		return s;
	}

	function requireManage(actor) {
		if (!actor.can('notifications.manage')) throw new ForbiddenError('Permission manquante : notifications.manage');
	}

	async function credentials() {
		return settings.get('streams.credentials', {});
	}

	async function record(actor, action, s, details = {}) {
		await audit.record({ actorId: actor.id, source: actor.source ?? 'panel', action, target: String(s.id), details: { channel: `${PLATFORMS[s.platform]} · ${s.displayName}`, ...details } });
	}

	const system = { id: 'system', source: 'system' };

	// Picture of the channel's account ('' when the platform does not give it), kept a few hours
	async function avatarOf(s, data) {
		if (data.avatar) return data.avatar;
		const key = `${s.platform}:${s.channel}`;
		const cached = avatars.get(key);
		if (cached && now() - cached.at < AVATAR_TTL) return cached.url;
		let found = '';
		try {
			const c = await credentials();
			if (s.platform === 'twitch' && c.twitch?.clientId && c.twitch?.clientSecret) found = (await twitchUsers({ fetchImpl, token, users: twitchAccounts, ...c.twitch }, [s.channel])).get(s.channel)?.avatar ?? '';
			if (s.platform === 'kick' && data.userId && c.kick?.clientId && c.kick?.clientSecret) found = await kickAvatar({ fetchImpl, token, ...c.kick }, data.userId);
			if (s.platform === 'tiktok') found = (await tiktokVideos({ fetchImpl }, s.channel)).avatar;
			if (s.platform === 'youtube') found = await youtubeAvatar({ fetchImpl }, s.channel);
		}
		catch (error) {
			logger.warn(`Stream avatar of #${s.id} not found:`, error.message);
		}
		// A miss is asked again next time
		if (found) avatars.set(key, { url: found, at: now() });
		return found;
	}

	function ownVars(s, data) {
		const name = data.name || s.displayName;
		const page = channelUrl(s.platform, s.channel);
		const avatar = data.avatar ?? '';
		return {
			streamer: name, title: data.title, game: data.game || '—', url: data.url, thumbnail: data.thumbnail ?? '', viewers: data.viewers ?? 0,
			avatar, platform: PLATFORMS[s.platform], channel: page, started: `<t:${Math.floor((data.startedAt ?? data.publishedAt ?? now()) / 1000)}:R>`,
			// No cover for the game: the channel's picture takes its place
			'game.image': data.gameImage || avatar,
			// French names shared with the feed messages
			'chaine.nom': name, 'chaine.avatar': avatar, 'chaine.lien': page, 'video.titre': data.title, 'video.lien': data.url, 'video.image': data.thumbnail ?? '', 'clip.auteur': data.creator ?? '',
		};
	}

	// Message of one kind for one channel, with the common server variables ({server}, {date}…) of its server
	async function render(s, kind, data, target, servers) {
		let vars = ownVars(s, data);
		if (variables) {
			if (!servers.has(target.guildId)) servers.set(target.guildId, await variables.server(target.guildId).catch(() => ({})));
			vars = { ...servers.get(target.guildId), ...vars };
		}
		return cleanFilled(fillPayload(s.payloads[kind], vars));
	}

	function buttonsOf(s, kind, data) {
		return s.config.watchButton ? watchButton(s.platform, kind, data.url) : [];
	}

	// Message of a live, a video or a clip, sent to the channels of that kind
	// `logAs`: kind written in the history (`test` for a test)
	async function notify(s, kind, input, logAs = HISTORY_KINDS[kind] ?? kind) {
		const data = { ...input, avatar: await avatarOf(s, input) };
		const servers = new Map();
		const messages = [];
		for (const target of targetsOf(s, kind)) {
			try {
				const payload = await render(s, kind, data, target, servers);
				// A test pings nobody and is not crossposted
				const sendTo = logAs === 'test' ? { ...target, ping: 'none', roleIds: [], publish: false } : target;
				messages.push({ channelId: target.channelId, messageId: await executor.sendAnnouncement(target.channelId, payload, sendTo, { buttons: buttonsOf(s, kind, data) }) });
			}
			catch (error) {
				logger.warn(`Stream notification #${s.id} not sent to ${target.channelId}:`, error.message);
			}
		}
		await q.history.run(s.id, logAs, data.title ?? null, data.url ?? null, messages.length, now());
		return { messages, data };
	}

	// Running live: its message gets the current title, game, viewers and picture (nobody is pinged by an edit)
	async function refreshLive(s, live) {
		const data = { ...live, startedAt: s.state.startedAt ?? live.startedAt };
		data.avatar = s.state.data.avatar || await avatarOf(s, live);
		const servers = new Map();
		for (const m of s.state.messages) {
			const target = s.targets.find(t => t.channelId === m.channelId);
			if (!target) continue;
			const payload = await render(s, 'live', data, target, servers);
			const content = [pingText(target), payload.content].filter(Boolean).join('\n');
			await executor.upsertMessage(m.channelId, m.messageId, { ...payload, content }, { repost: false, buttons: buttonsOf(s, 'live', data) }).catch(() => null);
		}
	}

	async function liveStarted(s, live) {
		let messages = [];
		let avatar = '';
		const shown = s.config.lives && (live.manual || live.trusted || passesWords(s.config, filterText(live)));
		if (shown) {
			let data;
			({ messages, data } = await notify(s, 'live', live));
			avatar = data.avatar;
			if (live.manual && !messages.length) throw new ValidationError('Le message n’a pu partir dans aucun salon : vérifie les droits du bot.');
			await record(live.by ?? system, 'stream.live', s, { title: live.title, url: live.url });
		}
		const holders = [];
		if (shown && s.config.liveRole.userId) {
			for (const [guildId, roleId] of Object.entries(s.config.liveRole.roleByGuild)) {
				if ((await network.find(guildId))?.status !== 'active') continue;
				await executor.addRole(guildId, s.config.liveRole.userId, roleId, `En live sur ${PLATFORMS[s.platform]}`).then(() => holders.push({ guildId, roleId })).catch(() => null);
			}
		}
		await setState(s.id, {
			live_id: live.id, live_started_at: live.startedAt ?? now(), live_title: live.title, live_game: live.game, peak_viewers: live.viewers || 0,
			live_messages: JSON.stringify(messages), role_holders: JSON.stringify(holders),
			live_data: JSON.stringify({ name: live.name || null, url: live.url || null, avatar: avatar || null, userId: live.userId ?? null, refreshedAt: now(), ...(live.manual ? { manual: true, until: now() + (live.hours ?? s.config.manualHours) * 3_600_000 } : {}) }),
		});
	}

	// What the live's message becomes at its end: how long it lasted, its peak, a link to the replay or the channel
	// `guessed`: closed on its own after a while, the real end is unknown
	async function endedMessage(s, guessed) {
		const st = s.state;
		const name = (st.data.name || s.displayName).slice(0, 200);
		let replay = null;
		if (s.platform === 'twitch' && st.data.userId) {
			const c = await credentials();
			if (c.twitch?.clientId && c.twitch?.clientSecret) replay = await twitchVod({ fetchImpl, token, ...c.twitch }, st.data.userId, st.liveId).catch(() => null);
		}
		const link = replay ?? (HTTPS.test(st.data.url ?? '') ? st.data.url : channelUrl(s.platform, s.channel));
		const avatar = HTTPS.test(st.data.avatar ?? '') ? st.data.avatar : null;
		const end = now();
		const seconds = ms => Math.floor(ms / 1000);
		const payload = {
			content: `⚫ **${name}** a terminé son live.`,
			embed: {
				enabled: true, authorName: name, authorIconUrl: avatar, title: (st.title || s.displayName).slice(0, 256), url: link, description: '',
				fields: guessed ? [{ name: '🕒 Début', value: `<t:${seconds(st.startedAt)}:t>`, inline: true }] : [
					{ name: '⏱️ Durée', value: durationText(end - st.startedAt), inline: true },
					...(st.peakViewers ? [{ name: '👀 Pic', value: `${st.peakViewers} spectateur${st.peakViewers > 1 ? 's' : ''}`, inline: true }] : []),
					...(st.game ? [{ name: '🎮 Jeu', value: st.game.slice(0, 1024), inline: true }] : []),
					{ name: '🕒 Horaires', value: `<t:${seconds(st.startedAt)}:t> → <t:${seconds(end)}:t>`, inline: true },
				],
				thumbnailUrl: avatar, imageUrl: null, color: ENDED_COLOR, footerText: `${PLATFORMS[s.platform]} · Live terminé`, timestamp: true,
			},
		};
		const buttons = s.config.watchButton ? [{ label: replay ? 'Revoir le live' : 'Voir la chaîne', url: link, emoji: replay ? '⏪' : '📺' }] : [];
		return { payload, buttons };
	}

	async function liveEnded(s, { guessed = false } = {}) {
		const st = s.state;
		const ended = s.config.endAction === 'edit' && st.messages.length ? await endedMessage(s, guessed) : null;
		for (const m of st.messages) {
			if (ended) await executor.upsertMessage(m.channelId, m.messageId, ended.payload, { repost: false, buttons: ended.buttons }).catch(() => null);
			if (s.config.endAction === 'delete') await executor.deleteMessage(m.channelId, m.messageId).catch(() => null);
		}
		for (const h of st.roleHolders) await executor.removeRole(h.guildId, s.config.liveRole.userId, h.roleId, 'Fin du live').catch(() => null);
		if (st.messages.length) await q.history.run(s.id, 'end', st.title, null, st.messages.length, now());
		// The live id is kept: the same live coming back (a short cut) is not announced twice
		await setState(s.id, { live_started_at: null, live_messages: '[]', role_holders: '[]', live_data: '{}' });
	}

	async function handleLive(s, live) {
		if (live && live.id !== s.state.liveId) {
			if (s.state.live) await liveEnded(s);
			await liveStarted(s, live);
		}
		else if (live) {
			// Same live: keep the peak, or it came back after a short cut (not announced again)
			if (!s.state.live) {
				await setState(s.id, { live_started_at: live.startedAt ?? now() });
				return;
			}
			const patch = { peak_viewers: Math.max(s.state.peakViewers, live.viewers ?? 0), live_title: live.title, live_game: live.game || s.state.game };
			if (s.config.refresh && s.state.messages.length && now() - (s.state.data.refreshedAt ?? 0) >= REFRESH_EVERY) {
				await refreshLive(s, live);
				patch.live_data = JSON.stringify({ ...s.state.data, refreshedAt: now() });
			}
			await setState(s.id, patch);
		}
		else if (s.state.live) {
			await liveEnded(s);
		}
	}

	async function handleVideos(s, videos) {
		const newest = videos[0];
		if (!newest) return;
		// First look at the channel: only remember where it stands
		if (s.state.lastVideoAt === null) {
			await setState(s.id, { last_video_id: newest.id, last_video_at: newest.publishedAt });
			return;
		}
		const fresh = videos.filter(v => v.publishedAt > s.state.lastVideoAt && v.id !== s.state.lastVideoId).reverse().slice(-3);
		for (const v of fresh) {
			if (v.short ? !s.config.shorts : !s.config.videos) continue;
			if (!passesWords(s.config, filterText(v))) continue;
			await notify(s, v.short ? 'clip' : 'video', v);
			await record(system, 'stream.video', s, { title: v.title, url: v.url });
		}
		if (newest.publishedAt >= s.state.lastVideoAt) await setState(s.id, { last_video_id: newest.id, last_video_at: newest.publishedAt });
	}

	async function handleClips(s, clips) {
		// First look at the channel: only clips made from now on. This date never moves: a clip can show up late
		if (s.state.lastVideoAt === null) {
			await setState(s.id, { last_video_at: now() });
			return;
		}
		const recent = clips.filter(c => c.publishedAt > s.state.lastVideoAt && passesWords(s.config, filterText(c)));
		if (!recent.length) return;
		const done = new Set((await q.announced.all(s.id, now() - CLIP_WINDOW)).map(h => h.url));
		// Oldest first: what goes over the limit is taken by the next check
		for (const c of recent.filter(x => !done.has(x.url)).reverse().slice(0, PER_CHECK)) {
			await notify(s, 'clip', c);
			await record(system, 'stream.clip', s, { title: c.title, url: c.url });
		}
	}

	// A live told by a phone or a person: same message as a detected one, closed by hand or after a while
	async function startManual(id, { title, by, ...extra }) {
		if (starting.has(id)) return false;
		starting.add(id);
		try {
			const s = await getOrThrow(id);
			if (s.state.live) return false;
			await liveStarted(s, { id: `signal:${now()}`, title: title || `En live sur ${PLATFORMS[s.platform]}`, game: '', viewers: '', url: channelUrl(s.platform, s.channel), startedAt: now(), ...extra, manual: true, by });
			return true;
		}
		finally {
			starting.delete(id);
		}
	}

	const manualStart = s => Number(/^signal:(\d+)$/.exec(s.state.liveId ?? '')?.[1] ?? 0);

	async function tiktokSubscriptions() {
		return (await Promise.all((await q.all.all()).map(toSubscription))).filter(s => s.platform === 'tiktok' && s.enabled && s.config.lives);
	}

	const isInGame = async s => (await inGame([s.config.liveRole.userId]).catch((error) => {
		logger.warn('In game check failed:', error.message);
		return [];
	})).includes(s.config.liveRole.userId);

	// Live without a known title while words are required: being on the game server tells that it is about it.
	// Not there yet: looked at again every minute, until the live ends
	async function announceWaiting(subs) {
		for (const s of subs) {
			const { waiting } = s.state.data;
			if (!waiting || s.state.live) continue;
			if (now() - waiting.at > WAIT_FOR_GAME || !s.config.lives || !s.config.liveRole.userId) {
				await setState(s.id, { live_data: '{}' });
				continue;
			}
			if (!(await isInGame(s))) continue;
			try {
				if (await startManual(s.id, { title: '', by: system, name: waiting.name, viewers: '', thumbnail: waiting.thumbnail, hours: EULER_HOURS })) await remember({ result: 'announced', channel: s.channel });
			}
			catch (error) {
				logger.warn('Waiting live not announced:', error.message);
			}
		}
	}

	const tikliveState = async () => ({ limit: null, error: null, checkedAt: null, ...await settings.get(TIKLIVE_KEY, {}) });
	const tikliveEvery = (limit, accounts) => Math.max(60_000, Math.ceil(DAY * accounts / ((limit ?? TIKLIVE_LIMIT) * TIKLIVE_SHARE)));
	const tikliveKnows = channel => (tiklive.get(channel)?.freshUntil ?? 0) > now();

	// Asks TikLive for the accounts whose turn has come -> { account: live or null }
	async function askTiklive(apiKey, channels) {
		const answers = new Map();
		const state = await tikliveState();
		const every = tikliveEvery(state.limit, channels.length);
		const due = channels.filter(channel => now() >= (tiklive.get(channel)?.next ?? 0) - 5000);
		if (!due.length) return answers;
		const client = createTikliveClient({ fetchImpl, apiKey });
		let failed = null;
		const accounts = Object.fromEntries(Object.entries(state.accounts ?? {}).filter(([channel]) => channels.includes(channel)));
		for (const channel of due) {
			try {
				const { live, limit } = await client.live(channel);
				if (limit) state.limit = limit;
				answers.set(channel, live);
				accounts[channel] = { error: null, at: now() };
				tiklive.set(channel, { next: now() + every, freshUntil: now() + 3 * every, error: null });
			}
			catch (error) {
				if (!error.unread) failed = error.message;
				if (accounts[channel]?.error !== error.message) logger.warn(`TikLive, @${channel}: ${error.message}`, error.answer ? JSON.stringify(error.answer) : '');
				accounts[channel] = { error: error.message, at: now(), answer: error.answer ?? null };
				tiklive.set(channel, { next: now() + every, freshUntil: tiklive.get(channel)?.freshUntil ?? 0, error: error.message });
				if (![401, 429].includes(error.status)) continue;
				// The key itself is refused or has no request left: the same for every account
				const next = now() + Math.min(DAY, Math.max(every, error.status === 429 ? (error.retryAfter ?? 600) * 1000 : 600_000));
				for (const c of channels) tiklive.set(c, { next, freshUntil: tiklive.get(c)?.freshUntil ?? 0, error: error.message });
				break;
			}
		}
		await settings.set(TIKLIVE_KEY, { limit: state.limit, error: failed, checkedAt: now(), accounts });
		return answers;
	}

	async function followTiklive(id, live) {
		// Read again: a webhook or /live may have changed it during the calls
		const s = await getOrThrow(id);
		if (starting.has(id)) return;
		if (s.state.live && s.state.data.manual) {
			// Announced by hand or by Euler: followed like any other live from now on
			if (live) await setState(id, { live_id: live.id, live_data: JSON.stringify({ ...s.state.data, manual: undefined, until: undefined, seenAt: undefined }) });
			else if (now() - s.state.startedAt > MANUAL_GRACE) await liveEnded(s);
			return;
		}
		if (!live && !s.state.live && s.state.data.waiting) await setState(id, { live_data: '{}' });
		// Nothing to look for the required words in: being on the game server tells that the live is about it
		const mute = live && !s.state.live && !live.title && !live.tags.length && s.config.requireWords.length > 0;
		const trusted = mute && (s.config.untitled || Boolean(s.config.liveRole.userId && await isInGame(s)));
		if (mute && !trusted) return;
		await handleLive(s, live && { ...live, trusted, startedAt: s.state.live ? s.state.startedAt : now() });
	}

	const canSignal = actor => actor.can('notifications.manage') || actor.can('notifications.signal');

	// TikTok accounts this person can announce: all of them for the staff, their own for a streamer
	async function announceable(actor) {
		const all = await tiktokSubscriptions();
		return canSignal(actor) ? all : all.filter(s => s.config.liveRole.userId === actor.id);
	}

	// The account meant by /live: the one given, else the person's own, else the only one there is.
	// The same account followed twice (other channels) goes together
	function pickAccount(actor, list, channel) {
		const wanted = channel ? String(channel).trim().replace(/^@/, '').toLowerCase() : null;
		const own = list.filter(s => s.config.liveRole.userId === actor.id);
		const pool = wanted ? list.filter(s => s.channel === wanted) : own.length ? own : list;
		const channels = new Set(pool.map(s => s.channel));
		if (channels.size > 1) throw new ValidationError(`Précise le compte : ${[...channels].slice(0, 10).map(c => `@${c}`).join(', ')}.`);
		return pool;
	}

	async function readSignal(actor, text) {
		const flat = plain(text);
		if (wordAt(flat, 'live') < 0 && wordAt(flat, 'direct') < 0) return { result: 'other' };
		// The streamer comes first in the sentence; the title can name somebody else
		const found = (await tiktokSubscriptions())
			.map(s => ({ s, at: Math.min(...[s.channel, s.displayName, s.config.signalName].map(n => wordAt(flat, n)).filter(i => i >= 0)) }))
			.filter(x => Number.isFinite(x.at)).sort((a, b) => a.at - b.at);
		if (!found.length) return { result: 'unknown' };
		const { channel } = found[0].s;
		const title = signalTitle(text);
		let result = null;
		let failure = null;
		for (const { s } of found.filter(x => x.s.channel === channel)) {
			if (s.state.live || now() - manualStart(s) < SIGNAL_REPEAT) {result ??= 'already';}
			else if (!passesWords(s.config, text)) {result ??= 'filtered';}
			else {
				try {
					if (await startManual(s.id, { title, by: actor })) result = 'announced';
					else result ??= 'already';
				}
				catch (error) {
					if (!(error instanceof ValidationError)) throw error;
					failure = error;
				}
			}
		}
		if (failure && result !== 'announced') return { result: 'failed', channel };
		return { result, channel };
	}

	const eulerState = async () => ({ alerts: {}, max: null, error: null, syncedAt: null, ...await settings.get(EULER_KEY, {}) });
	const hookUrl = channel => `${publicUrl}/v1/streams/euler/${encodeURIComponent(channel)}`;

	async function eulerClient() {
		const apiKey = (await credentials()).eulerKey;
		if (!apiKey) return null;
		const client = createEulerClient({ fetchImpl, apiKey });
		if (eulerAccount?.apiKey !== apiKey) eulerAccount = { apiKey, ...await client.account() };
		return { client, account: eulerAccount };
	}

	// One alert per followed TikTok account, pointing at this panel. Alerts the bot did not make are left alone.
	// The date of the last live moves again when a live ends: that closes its message
	async function syncEuler() {
		const saved = await eulerState();
		const wanted = [...new Set((await tiktokSubscriptions()).map(s => s.channel))];
		const alerts = {};
		let max = saved.max;
		let error = null;
		try {
			const euler = await eulerClient();
			if (!euler) return;
			const { client, account } = euler;
			max = account.max_alerts ?? null;
			const existing = new Map((await client.alerts(account.id)).map(a => [String(a.alert_creator_username).toLowerCase(), a]));
			for (const [channel, known] of Object.entries(saved.alerts)) {
				const alert = existing.get(channel);
				if (wanted.includes(channel) || !known.own || alert?.id !== known.id) continue;
				await client.deleteAlert(account.id, known.id);
				existing.delete(channel);
			}
			for (const channel of wanted) {
				try {
					let alert = existing.get(channel);
					let known = saved.alerts[channel];
					if (!alert) {
						alert = await client.createAlert(account.id, channel);
						known = { own: true };
					}
					let targetId = known?.id === alert.id && known.url === hookUrl(channel) ? known.targetId : null;
					targetId ??= (await client.targets(account.id, alert.id)).find(t => t.url === hookUrl(channel))?.id ?? (await client.createTarget(account.id, alert.id, hookUrl(channel))).id;
					alerts[channel] = { id: alert.id, targetId, url: hookUrl(channel), own: Boolean(known?.own), lastLiveAt: Date.parse(alert.alert_creator_last_live_at) || null };
				}
				catch (failure) {
					if (saved.alerts[channel] && existing.has(channel)) alerts[channel] = saved.alerts[channel];
					error = `@${channel} : ${failure.message}`;
					if (failure.status === 429) throw failure;
				}
			}
		}
		catch (failure) {
			logger.warn('Euler Stream check failed:', failure.message);
			if ([401, 403].includes(failure.status)) eulerAccount = null;
			error = failure.message;
			for (const channel of wanted) if (!alerts[channel] && saved.alerts[channel]) alerts[channel] = saved.alerts[channel];
		}
		await settings.set(EULER_KEY, { alerts, max, error, syncedAt: now() });
		for (const s of await tiktokSubscriptions()) {
			if (s.state.live && s.state.data.manual && (alerts[s.channel]?.lastLiveAt ?? 0) > Math.max(s.state.startedAt, s.state.data.seenAt ?? 0) + 5 * 60_000) await liveEnded(s);
		}
	}

	// Key removed: Euler must not keep calling. Best effort, the key may already be dead
	async function dropAlerts(apiKey) {
		try {
			const client = createEulerClient({ fetchImpl, apiKey });
			const { id } = await client.account();
			for (const alert of Object.values((await eulerState()).alerts)) if (alert.own) await client.deleteAlert(id, alert.id).catch(() => null);
		}
		catch (error) {
			logger.warn('Euler Stream alerts not removed:', error.message);
		}
	}

	// One at a time
	async function eulerSync({ force = false } = {}) {
		if (!force && now() < eulerSyncAt) {
			await eulerSyncing;
			return;
		}
		while (eulerSyncing) await eulerSyncing;
		eulerSyncAt = now() + EULER_EVERY;
		eulerSyncing = syncEuler().finally(() => {
			eulerSyncing = null;
		});
		await eulerSyncing;
	}

	async function remember(entry) {
		const list = await settings.get(SIGNALS_KEY, []);
		await settings.set(SIGNALS_KEY, [{ at: now(), text: null, channel: null, ...entry }, ...list].slice(0, SIGNALS_KEPT));
	}

	// A platform nobody can read any more was silent for days: the staff is told once per outage
	async function watchPlatforms(outcome) {
		const saved = await settings.get(DOWN_KEY, {});
		const next = { ...saved };
		for (const [platform, r] of outcome) {
			if (r.ok) delete next[platform];
			else if (!next[platform]) next[platform] = { since: now(), told: false };
		}
		for (const [platform, d] of Object.entries(next)) {
			if (d.told || now() - d.since < DOWN_AFTER) continue;
			next[platform] = { ...d, told: true };
			await tell?.({ type: 'stream_down', title: `${PLATFORMS[platform]} ne répond plus au bot`, body: `Les annonces automatiques sont à l’arrêt. ${outcome.get(platform)?.error ?? ''}`.trim(), url: '/streams' });
		}
		if (JSON.stringify(next) !== JSON.stringify(saved)) await settings.set(DOWN_KEY, next);
	}

	async function validate(actor, input, current) {
		const platform = current?.platform ?? input.platform;
		if (!PLATFORMS[platform]) throw new ValidationError('Plateforme inconnue.');
		let channel = String(input.channel ?? current?.channel ?? '').trim().replace(/^https?:\/\/(www\.|m\.)?(twitch\.tv|kick\.com|tiktok\.com)\//i, '').replace(/[/?#].*$/, '').replace(/^@/, '').toLowerCase();
		if (platform === 'twitch' && !/^[a-z0-9_]{3,25}$/.test(channel)) throw new ValidationError('Nom de chaîne Twitch invalide.');
		if (platform === 'kick' && !/^[a-z0-9_-]{2,25}$/.test(channel)) throw new ValidationError('Nom de chaîne Kick invalide.');
		if (platform === 'tiktok' && !/^[a-z0-9_.]{2,24}$/.test(channel)) throw new ValidationError('Nom de compte TikTok invalide (le @nom du profil).');
		if (platform === 'youtube') channel = await youtubeChannelId({ fetchImpl }, input.channel ?? current.channel).catch((error) => { throw new ValidationError(error.message); });
		const targets = normalizeTargets(input.targets ?? current?.targets ?? []);
		const config = normalizeStreamConfig(input.config ?? current?.config ?? {});
		for (const kind of ['video', 'clip']) if (!STREAM_KINDS[platform].includes(kind)) config[`${kind}Targets`] = null;
		const all = [...targets, ...(config.videoTargets ?? []), ...(config.clipTargets ?? [])];
		if (!all.length) throw new ValidationError('Choisis au moins un salon.');
		for (const kind of STREAM_KINDS[platform]) {
			if (config[KIND_ENABLED[kind]] && !targetsOf({ targets, config }, kind).length) throw new ValidationError(`Choisis au moins un salon pour ${KIND_LABELS[kind]}.`);
		}
		for (const t of all) {
			if ((await network.find(t.guildId))?.status !== 'active') throw new ValidationError('Un des serveurs choisis ne fait pas partie du réseau.');
			if ((t.ping === 'everyone' || t.ping === 'here') && !actor.can('announcements.everyone')) throw new ForbiddenError('Permission manquante pour mentionner @everyone ou @here.');
		}
		const defaults = defaultPayloads(platform);
		const payloads = {
			live: normalizePayload(input.payloads?.live ?? current?.payloads.live ?? defaults.live),
			video: normalizePayload(input.payloads?.video ?? current?.payloads.video ?? defaults.video),
			clip: normalizePayload(input.payloads?.clip ?? current?.payloads.clip ?? defaults.clip),
		};
		const displayName = String(input.displayName ?? current?.displayName ?? '').trim().slice(0, 100) || channel;
		return { platform, channel, displayName, targets, payloads, config, enabled: input.enabled ?? current?.enabled ?? true };
	}

	return {
		list: async () => Promise.all((await q.all.all()).map(toSubscription)),
		get: getOrThrow,
		history: async (limit = 100) => (await q.recent.all(limit)).map(h => ({ id: h.id, subscriptionId: h.subscription_id, displayName: h.display_name, platform: h.platform, kind: h.kind, title: h.title, url: h.url, channels: h.channels, at: h.at })),

		async save(actor, input) {
			requireManage(actor);
			const current = input.id ? await getOrThrow(input.id) : null;
			const c = await validate(actor, input, current);
			const row = { ...c, targets: JSON.stringify(c.targets), payloads: JSON.stringify(c.payloads), config: JSON.stringify(c.config), enabled: c.enabled ? 1 : 0, at: now() };
			let id = current?.id;
			if (current) await q.update.run({ ...row, id });
			else id = Number((await q.insert.run({ ...row, by: actor.id })).lastInsertRowid);
			const s = await getOrThrow(id);
			await record(actor, current ? 'stream.update' : 'stream.create', s);
			// Its alert is made or removed at the next check
			if (s.platform === 'tiktok') eulerSyncAt = 0;
			return s;
		},

		async remove(actor, id) {
			requireManage(actor);
			const s = await getOrThrow(id);
			if (s.state.live) await liveEnded(s).catch(() => null);
			await q.delete.run(id);
			if (s.platform === 'tiktok') eulerSyncAt = 0;
			await record(actor, 'stream.delete', s);
		},

		// Sample message of one kind in that kind's channels
		async test(actor, id, kind = 'live') {
			requireManage(actor);
			const s = await getOrThrow(id);
			if (!STREAM_KINDS[s.platform].includes(kind)) throw new ValidationError('Ce type de message n’existe pas pour cette plateforme.');
			const { messages } = await notify(s, kind, {
				name: s.displayName, title: `${{ live: 'Live', video: 'Vidéo', clip: 'Clip' }[kind]} de test · ceci est un exemple`, game: 'Grand Theft Auto V', viewers: 42, creator: 'Un membre', startedAt: now(),
				url: channelUrl(s.platform, s.channel),
				thumbnail: 'https://static-cdn.jtvnw.net/ttv-static/404_preview-1280x720.jpg',
			}, 'test');
			await record(actor, 'stream.test', s, { channels: messages.length });
			return { sent: messages.length, total: targetsOf(s, kind).length };
		},

		// Text of a notification of the TikTok app, sent by a phone. What was read is kept for the panel, except a
		// text that has nothing to do with a live (it could be a private message)
		async signal(actor, input) {
			if (!canSignal(actor)) throw new ForbiddenError('Permission manquante : notifications.signal');
			const text = oneLine(input, 500);
			if (!text) throw new ValidationError('Le texte de la notification est vide.');
			const read = await readSignal(actor, text);
			await remember({ text: read.result === 'other' ? null : text.slice(0, 200), result: read.result, channel: read.channel ?? null });
			return read;
		},
		signals: async () => settings.get(SIGNALS_KEY, []),

		// Webhook of Euler Stream, true once its signature is checked
		async eulerHook(channel, body, signature) {
			const euler = await eulerClient().catch(() => null);
			if (!euler || !validSignature(euler.account.webhook_secret, body, signature)) return false;
			const live = readWebhook(body);
			await settings.set(EULER_SAMPLE_KEY, { at: now(), channel, body: body.slice(0, 6000) });
			const followed = (await tiktokSubscriptions()).filter(s => s.channel === channel);
			let result = followed.length ? null : 'unknown';
			if ((live.account && live.account !== channel) || now() < (eulerTests.get(channel) ?? 0)) {
				eulerTests.delete(channel);
				result = 'test';
			}
			// TikLive follows this account, and knows the title
			else if (tikliveKnows(channel)) {result ??= 'covered';}
			else if (live.ended) {
				const open = followed.filter(s => s.state.live);
				for (const s of open) await liveEnded(s);
				for (const s of followed) if (!s.state.live && s.state.data.waiting) await setState(s.id, { live_data: '{}' });
				result ??= open.length ? 'ended' : 'offline';
			}
			else if (!live.online) {result ??= 'other';}
			else {
				for (const s of followed) {
					let step = 'announced';
					if (s.state.live || now() - manualStart(s) < SIGNAL_REPEAT) {
						step = 'already';
						// Announced by hand before Euler saw it: its date of last live is this start, not an end
						if (s.state.live) await setState(s.id, { live_data: JSON.stringify({ ...s.state.data, seenAt: now() }) });
					}
					else if (!live.title && s.config.requireWords.length) {
						if (!s.config.untitled && !s.config.liveRole.userId) {step = 'untitled';}
						else if (!s.config.untitled && !(await isInGame(s))) {
							step = 'waiting';
							await setState(s.id, { live_data: JSON.stringify({ waiting: { at: now(), name: live.name, thumbnail: live.thumbnail } }) });
						}
					}
					else if (!passesWords(s.config, live.title)) {step = 'filtered';}
					if (step === 'announced') {
						try {
							const started = await startManual(s.id, { title: live.title, by: system, name: live.name, viewers: live.viewers ?? '', thumbnail: live.thumbnail, hours: EULER_HOURS });
							if (!started) step = 'already';
						}
						catch (error) {
							if (!(error instanceof ValidationError)) throw error;
							step = 'failed';
						}
					}
					if (!result || step === 'announced') result = step;
				}
			}
			await remember({ text: live.title || null, result, channel });
			return true;
		},

		async euler() {
			const [state, c, subs] = [await eulerState(), await credentials(), await tiktokSubscriptions()];
			return {
				hasKey: Boolean(c.eulerKey), max: state.max, error: state.error, syncedAt: state.syncedAt,
				accounts: [...new Set(subs.map(s => s.channel))].map(channel => ({ channel, active: Boolean(c.eulerKey && state.alerts[channel]), lastLiveAt: state.alerts[channel]?.lastLiveAt ?? null,
					// Words are required but the title is rarely given: without the member, nothing tells that the live is about the server
					needsMember: subs.some(s => s.channel === channel && s.config.requireWords.length && !s.config.untitled && !s.config.liveRole.userId) })),
			};
		},

		async tiklive() {
			const [state, c, subs, { alerts }] = [await tikliveState(), await credentials(), await tiktokSubscriptions(), await eulerState()];
			const channels = [...new Set(subs.map(s => s.channel))];
			return { hasKey: Boolean(c.tikliveKey), ...state, every: tikliveEvery(state.limit, channels.length), accounts: channels.map(channel => ({ channel, live: subs.some(s => s.channel === channel && s.state.live), error: state.accounts?.[channel]?.error ?? null, euler: Boolean(c.eulerKey && alerts[channel]) })) };
		},

		// Asks Euler to send a test: it must come back to the panel within a few seconds
		async testEuler(actor, channel) {
			requireManage(actor);
			const alert = (await eulerState()).alerts[channel];
			const euler = await eulerClient();
			if (!euler || !alert) throw new ValidationError('Aucune alerte n’est en place pour ce compte.');
			eulerTests.set(channel, now() + EULER_TEST);
			await euler.client.test(euler.account.id, alert.id, alert.targetId);
			return { ok: true };
		},

		accounts: async actor => [...new Map((await announceable(actor)).map(s => [s.channel, { channel: s.channel, name: s.displayName, live: s.state.live }])).values()],

		async goLive(actor, { channel = null, title = '' } = {}) {
			const list = pickAccount(actor, await announceable(actor), channel);
			if (!list.length) throw new ValidationError(channel ? 'Ce compte TikTok n’est pas suivi, ou il n’est pas à toi.' : 'Aucun compte TikTok n’est relié à ton Discord : demande au staff de l’ajouter dans la page Streams du panel.');
			if (list.every(s => s.state.live)) throw new ValidationError('Ce live est déjà annoncé.');
			if (!canSignal(actor) && list.some(s => now() - manualStart(s) < MANUAL_REPEAT)) throw new ValidationError('Ton dernier live a été annoncé il y a moins de 10 minutes. Réessaie un peu plus tard.');
			let announced = 0;
			for (const s of list) if (await startManual(s.id, { title: oneLine(title, 200), by: actor })) announced++;
			if (!announced) throw new ValidationError('Ce live est déjà annoncé.');
			return { channel: list[0].channel, name: list[0].displayName, hours: list[0].config.manualHours };
		},

		async endLive(actor, { channel = null } = {}) {
			const list = pickAccount(actor, (await announceable(actor)).filter(s => s.state.live && s.state.data.manual), channel);
			if (!list.length) throw new ValidationError('Aucun live annoncé à terminer.');
			for (const s of list) {
				await liveEnded(s);
				await record(actor, 'stream.end', s, { title: s.state.title });
			}
			return { channel: list[0].channel, name: list[0].displayName };
		},

		// Keys are never sent back: only whether they are set
		async credentials() {
			const c = await credentials();
			return {
				twitch: { clientId: c.twitch?.clientId ?? '', hasSecret: Boolean(c.twitch?.clientSecret) },
				kick: { clientId: c.kick?.clientId ?? '', hasSecret: Boolean(c.kick?.clientSecret) },
				youtube: { hasApiKey: Boolean(c.youtubeApiKey) },
				euler: { hasKey: Boolean(c.eulerKey) },
				tiklive: { hasKey: Boolean(c.tikliveKey) },
			};
		},

		// Empty secret = keep the saved one; null = remove it
		async setCredentials(actor, input = {}) {
			requireManage(actor);
			const c = await credentials();
			const pair = (key) => {
				const next = input[key];
				if (next === undefined) return c[key];
				if (next === null) return undefined;
				const clientId = String(next.clientId ?? '').trim().slice(0, 100);
				const secret = next.clientSecret === null ? undefined : String(next.clientSecret ?? '').trim() || c[key]?.clientSecret;
				return clientId ? { clientId, clientSecret: secret?.slice(0, 200) } : undefined;
			};
			const youtubeApiKey = input.youtubeApiKey === undefined ? c.youtubeApiKey : input.youtubeApiKey === null ? undefined : String(input.youtubeApiKey).trim().slice(0, 200) || c.youtubeApiKey;
			let { eulerKey } = c;
			if (input.eulerKey === null) {eulerKey = undefined;}
			else if (String(input.eulerKey ?? '').trim()) {
				eulerKey = String(input.eulerKey).trim().slice(0, 300);
				// A wrong key is told now, not in five minutes
				await createEulerClient({ fetchImpl, apiKey: eulerKey }).account();
			}
			let { tikliveKey } = c;
			let tikliveLimit = null;
			if (input.tikliveKey === null) {tikliveKey = undefined;}
			else if (String(input.tikliveKey ?? '').trim()) {
				tikliveKey = String(input.tikliveKey).trim().slice(0, 300);
				({ limit: tikliveLimit } = await createTikliveClient({ fetchImpl, apiKey: tikliveKey }).usage());
			}
			await settings.set('streams.credentials', { twitch: pair('twitch'), kick: pair('kick'), youtubeApiKey, eulerKey, tikliveKey });
			if (tikliveKey !== c.tikliveKey) {
				// Every account is asked at the next check
				tiklive.clear();
				await settings.set(TIKLIVE_KEY, tikliveKey ? { limit: tikliveLimit } : {});
			}
			if (eulerKey !== c.eulerKey) {
				if (eulerKey) {
					// Several calls: the panel shows the alerts as they come
					eulerSync({ force: true }).catch(error => logger.warn('Euler Stream sync failed:', error.message));
				}
				else {
					await dropAlerts(c.eulerKey);
					eulerAccount = null;
					await settings.set(EULER_KEY, {});
				}
			}
			await audit.record({ actorId: actor.id, source: 'panel', action: 'stream.credentials', target: 'streams', details: {} });
			return this.credentials();
		},

		// Every minute: Twitch and Kick in batches, TikTok account by account; YouTube and Twitch clips every 5 minutes per channel
		async tick() {
			const every = await Promise.all((await q.all.all()).map(toSubscription));
			for (const s of every) if (s.state.live && s.state.data.manual && now() >= s.state.data.until) await liveEnded(s, { guessed: true });
			// Nobody tells any more how this one goes (key removed, service down)
			for (const s of every) if (s.platform === 'tiktok' && s.state.live && !s.state.data.manual && now() - s.state.startedAt > DAY && !tikliveKnows(s.channel)) await liveEnded(s, { guessed: true });
			const subs = every.filter(s => s.enabled);
			// Platforms asked during this check -> { ok: at least one answer, error }
			const outcome = new Map();
			const saw = (platform, error = null) => outcome.set(platform, { ok: !error || Boolean(outcome.get(platform)?.ok), error });
			const c = await credentials();
			for (const [platform, check, pair] of [['twitch', twitchLive, c.twitch], ['kick', kickLive, c.kick]]) {
				const list = subs.filter(s => s.platform === platform);
				if (!list.length) continue;
				if (!pair?.clientId || !pair?.clientSecret) {
					for (const s of list) await setState(s.id, { error: `Identifiants ${PLATFORMS[platform]} manquants.` });
					continue;
				}
				try {
					const live = await check({ fetchImpl, token, ...pair }, [...new Set(list.map(s => s.channel))]);
					saw(platform);
					for (const s of list) {
						await handleLive(s, live.get(s.channel) ?? null);
						await setState(s.id, { checked_at: now(), error: null });
					}
				}
				catch (error) {
					logger.warn(`${platform} check failed:`, error.message);
					saw(platform, error.message);
					for (const s of list) await setState(s.id, { checked_at: now(), error: error.message });
				}
			}
			if (c.twitch?.clientId && c.twitch?.clientSecret) {
				const clips = new Map();
				for (const s of subs.filter(x => x.platform === 'twitch' && x.config.shorts)) {
					const row = await q.state.get(s.id);
					if (row?.videos_checked_at && now() - row.videos_checked_at < CLIPS_EVERY) continue;
					try {
						if (!clips.has(s.channel)) clips.set(s.channel, await twitchClips({ fetchImpl, token, users: twitchAccounts, ...c.twitch }, s.channel, now() - CLIP_WINDOW));
						await handleClips(s, clips.get(s.channel));
						await setState(s.id, { videos_checked_at: now() });
					}
					catch (error) {
						logger.warn('twitch clips check failed:', error.message);
						await setState(s.id, { videos_checked_at: now(), error: error.message });
					}
				}
			}
			let euler = null;
			if (c.eulerKey && subs.some(s => s.platform === 'tiktok')) {
				await eulerSync().catch(error => logger.warn('Euler Stream sync failed:', error.message));
				euler = await eulerState();
				saw('tiktok', Object.keys(euler.alerts).length && !euler.error ? null : euler.error ?? 'Aucune alerte en place.');
			}
			const tiktokSubs = subs.filter(s => s.platform === 'tiktok' && s.config.lives);
			const answers = c.tikliveKey && tiktokSubs.length ? await askTiklive(c.tikliveKey, [...new Set(tiktokSubs.map(s => s.channel))]) : new Map();
			if (answers.size) saw('tiktok');
			await announceWaiting(tiktokSubs.filter(s => !answers.has(s.channel)));
			// The same account followed twice (other channels, other messages) is asked once
			const tiktok = new Map();
			for (const s of subs.filter(x => x.platform === 'tiktok')) {
				if (c.tikliveKey && s.config.lives) {
					const failure = tiklive.get(s.channel)?.error ?? null;
					if (answers.has(s.channel)) {
						const error = await followTiklive(s.id, answers.get(s.channel)).then(() => null, e => e.message);
						await setState(s.id, { checked_at: now(), error });
						continue;
					}
					if (!failure) continue;
					// Euler Stream, when it is there, takes over
					if (!euler?.alerts[s.channel]) {
						saw('tiktok', failure);
						await setState(s.id, { checked_at: now(), error: failure });
						continue;
					}
				}
				// Told by hand: TikTok is not asked, the live would be closed or announced a second time
				if (s.state.live && s.state.data.manual) continue;
				// Euler Stream will tell
				if (euler?.alerts[s.channel]) {
					await setState(s.id, { checked_at: now(), error: null });
					continue;
				}
				if (!tiktok.has(s.channel)) {
					const retry = tiktokRetry.get(s.channel);
					if (retry && now() < retry.at) continue;
					try {
						tiktok.set(s.channel, { live: await tiktokLive({ fetchImpl }, s.channel) });
						tiktokRetry.delete(s.channel);
						saw('tiktok');
					}
					catch (error) {
						const failures = (retry?.failures ?? 0) + 1;
						tiktokRetry.set(s.channel, { failures, at: now() + Math.min(RETRY_MAX, 60_000 * 2 ** (failures - 1)) });
						tiktok.set(s.channel, { error: error.message });
						saw('tiktok', error.message);
					}
				}
				const { live, error } = tiktok.get(s.channel);
				try {
					if (!error && !starting.has(s.id)) await handleLive(s, live);
					await setState(s.id, { checked_at: now(), error: error ?? null });
				}
				catch (failure) {
					await setState(s.id, { checked_at: now(), error: failure.message });
				}
			}
			await watchPlatforms(outcome).catch(error => logger.warn('Stream outage watch failed:', error.message));
			for (const s of subs.filter(x => x.platform === 'youtube')) {
				const row = await q.state.get(s.id);
				if (row?.videos_checked_at && now() - row.videos_checked_at < YOUTUBE_EVERY) continue;
				try {
					if (s.config.videos || s.config.shorts) await handleVideos(s, await youtubeVideos({ fetchImpl }, s.channel));
					if (s.config.lives) await handleLive(await getOrThrow(s.id), await youtubeLive({ fetchImpl, apiKey: c.youtubeApiKey }, s.channel));
					await setState(s.id, { videos_checked_at: now(), error: null });
				}
				catch (error) {
					await setState(s.id, { videos_checked_at: now(), error: error.message });
				}
			}
		},
	};
}
