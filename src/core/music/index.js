import { definePermission } from '../permissions.js';
import { isPlatform, parseSearch } from './platforms.js';
import { ForbiddenError, ValidationError } from '../errors.js';
import { allowed, createPlaylists } from './playlists.js';

export { SEARCH_PLATFORMS } from './platforms.js';

definePermission('music.use', { label: 'Piloter la musique depuis le panel (et partout sur Discord, même sans rôle DJ)', category: 'Musique' });
definePermission('music.manage', { label: 'Régler la musique (rôles DJ, limites, départ automatique)', category: 'Musique' });

const SNOWFLAKE = /^\d{17,20}$/;
export const LOOPS = ['off', 'track', 'queue'];
export const FILTERS = {
	bassboost: 'Basses renforcées',
	nightcore: 'Nightcore',
	vaporwave: 'Vaporwave',
	'8d': 'Son 8D',
	karaoke: 'Karaoké (voix atténuée)',
	echo: 'Écho',
	tremolo: 'Trémolo',
	normalize: 'Volume égalisé',
};
export const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
// Everyone in the voice channel may add music and see the queue; the rest needs a DJ role when there are some
const OPEN_ACTIONS = new Set(['play', 'view']);
// Empty voice channel: the bot leaves after about this long (a short grace for someone who reconnects)
const ALONE_MS = 60_000;

export function normalizeMusicConfig(input = {}) {
	const djRoles = {};
	for (const [guildId, ids] of Object.entries(input.djRoles ?? {})) {
		if (!SNOWFLAKE.test(guildId) || !Array.isArray(ids)) continue;
		const clean = [...new Set(ids.filter(id => SNOWFLAKE.test(id)))].slice(0, 20);
		if (clean.length) djRoles[guildId] = clean;
	}
	const clamp = (value, min, max, fallback) => (Number.isFinite(Number(value)) ? Math.min(max, Math.max(min, Math.round(Number(value)))) : fallback);
	return {
		djRoles,
		defaultVolume: clamp(input.defaultVolume, 1, 200, 80),
		maxQueue: clamp(input.maxQueue, 10, 1000, 300),
		maxTrackMinutes: clamp(input.maxTrackMinutes, 0, 24 * 60, 0),
		idleMinutes: clamp(input.idleMinutes, 1, 60, 5),
		announce: input.announce !== false,
		// Where a typed search goes when nothing else is chosen
		searchPlatform: isPlatform(input.searchPlatform) ? input.searchPlatform : 'youtube',
	};
}

// Music: one player per server. The queue and every decision live here; `backend` plays the sound
// (voice connection, ffmpeg) and `resolver` turns links or searches into tracks.
export function createMusic({ db, network, audit, settings, backend, resolver, executor, logger = console, now = Date.now }) {
	const players = new Map();
	// guildId -> player being created (the bot joining the voice channel)
	const joining = new Map();
	// guildId -> last permission check of a control (see controlled)
	const checks = new Map();
	let nextTrackId = 1;
	const listeners = new Set();
	const playlists = createPlaylists({ db, audit, now });

	async function config() {
		return normalizeMusicConfig(await settings.get('music.config', {}));
	}

	// Keys of a Spotify app (client credentials), only used to search Spotify
	async function spotifyKeys() {
		const keys = await settings.get('music.spotify', {});
		return keys.clientId && keys.clientSecret ? { clientId: keys.clientId, clientSecret: keys.clientSecret } : null;
	}

	// Search options handed to the resolver for a platform
	async function searchOptions(platform) {
		if (platform !== 'spotify') return {};
		const spotify = await spotifyKeys();
		if (!spotify) throw new ValidationError('La recherche Spotify n’est pas configurée : ajoute les clés de l’appli Spotify dans les réglages musique du panel.');
		return { spotify };
	}

	function emit(guildId) {
		const snapshot = players.has(guildId) ? view(players.get(guildId)) : { guildId, connected: false };
		for (const listener of listeners) {
			try {
				listener(snapshot);
			}
			catch {
				// a closed panel socket must not stop the music
			}
		}
		const player = players.get(guildId);
		if (player) refreshMessage(player).catch(error => logger.warn('Music message failed:', error.message));
	}

	function playerOf(guildId) {
		const player = players.get(guildId);
		if (!player) throw new ValidationError('Aucune musique en cours sur ce serveur.');
		return player;
	}

	function current(player) {
		return player.queue[player.index] ?? null;
	}

	function rateOf(player) {
		return player.speed * (player.filters.has('nightcore') ? 1.25 : 1) * (player.filters.has('vaporwave') ? 0.8 : 1);
	}

	function position(player) {
		if (!current(player)) return 0;
		return Math.max(0, Math.round(backend.position(player.guildId) ?? 0));
	}

	function view(player) {
		const track = current(player);
		return {
			guildId: player.guildId,
			connected: true,
			channelId: player.channelId,
			textChannelId: player.textChannelId,
			current: track,
			position: position(player),
			paused: player.paused,
			volume: player.volume,
			speed: player.speed,
			rate: rateOf(player),
			loop: player.loop,
			filters: [...player.filters],
			index: player.index,
			queue: player.queue,
			upcoming: player.queue.slice(player.index + 1),
			history: player.queue.slice(0, Math.max(0, player.index)),
			loading: player.loading,
		};
	}

	// keepPlace: edit the message where it is (periodic refresh) instead of bringing it back to the bottom
	async function refreshMessage(player, { keepPlace = false } = {}) {
		if (!(await config()).announce || !player.textChannelId || !executor.upsertMusicMessage) return;
		// Left while the settings were read: its last message is the "ended" one
		if (players.get(player.guildId) !== player) return;
		clearTimeout(player.messageTimer);
		// Bursts of changes (skip, volume...) end up as one edit
		player.messageTimer = setTimeout(async () => {
			try {
				player.messageId = await executor.upsertMusicMessage(player.textChannelId, player.messageId, view(player), { keepPlace });
			}
			catch (error) {
				logger.warn('Music message failed:', error.message);
				// The chat of the voice channel is not usable: the channel where the music was asked for, once
				const fallback = player.fallbackTextChannelId;
				player.fallbackTextChannelId = null;
				player.textChannelId = fallback && fallback !== player.textChannelId ? fallback : null;
				player.messageId = null;
				if (player.textChannelId) refreshMessage(player).catch(e => logger.warn('Music message failed:', e.message));
			}
		}, player.messageId ? 800 : 0);
		player.messageTimer.unref?.();
	}

	// Starts the current track (again) at `seekMs`: used for a new track, a seek, a speed or filter change
	async function start(player, seekMs = 0) {
		// Only the last start counts: a skip then a jump, the slower load of the first must not replace the second
		const run = player.run = (player.run ?? 0) + 1;
		const stale = () => player.run !== run || players.get(player.guildId) !== player;
		const track = current(player);
		if (!track) {
			await backend.stop(player.guildId);
			player.idleSince = now();
			emit(player.guildId);
			return;
		}
		player.loading = true;
		player.idleSince = null;
		try {
			const max = (await config()).maxTrackMinutes;
			const stream = await resolver.stream(track);
			if (stale()) return;
			Object.assign(track, stream.track ?? {});
			if (max && track.durationMs > max * 60_000) throw new ValidationError(`Trop long (plus de ${max} min).`);
			await backend.play(player.guildId, { target: stream.target, live: Boolean(track.live), seekMs, speed: player.speed, filters: [...player.filters], volume: player.volume });
			if (stale()) return;
			player.paused = false;
			// The next Spotify track is looked up on YouTube now, so that it starts without waiting
			const upcoming = player.queue[player.index + 1];
			if (upcoming && upcoming.source === 'spotify' && !upcoming.youtubeUrl) resolver.stream(upcoming).then(s => Object.assign(upcoming, s.track)).catch(() => undefined);
		}
		catch (error) {
			if (stale()) return;
			player.loading = false;
			logger.warn(`Music: « ${track.title} » unplayable:`, error.message);
			track.error = error.message;
			if (tooManyErrors(player)) return stopOnErrors(player);
			return advance(player, { auto: true });
		}
		if (stale()) return;
		player.loading = false;
		emit(player.guildId);
	}

	// A few broken tracks in a row (failing to load or while playing): stop there instead of looping on errors
	function tooManyErrors(player) {
		player.errors = (player.errors ?? 0) + 1;
		return player.errors >= 5;
	}

	// Past the end of the queue: the next request starts at once, and the idle delay runs
	async function stopOnErrors(player) {
		player.errors = 0;
		player.index = player.queue.length;
		await backend.stop(player.guildId);
		player.idleSince = now();
		emit(player.guildId);
	}

	// Next track, according to the loop mode (auto = the previous one ended by itself)
	async function advance(player, { auto = false, by = 1 } = {}) {
		if (auto && player.loop === 'track' && !current(player)?.error) return start(player);
		let next = player.index + by;
		if (next >= player.queue.length) {
			if (player.loop === 'queue' && player.queue.length) next = 0;
			else next = player.queue.length;
		}
		player.index = Math.max(0, next);
		return start(player);
	}

	async function assertCan(ctx, player, action) {
		if (allowed(ctx, 'music.use')) return;
		if (ctx.source === 'panel') throw new ForbiddenError('Permission manquante : music.use');
		if (player?.channelId && ctx.voiceChannelId !== player.channelId) throw new ForbiddenError('Rejoins d’abord le salon vocal du bot.');
		if (OPEN_ACTIONS.has(action)) return;
		const dj = (await config()).djRoles[player?.guildId ?? ctx.guildId] ?? [];
		if (dj.length && !(ctx.roleIds ?? []).some(id => dj.includes(id))) throw new ForbiddenError('Il faut un rôle DJ pour ça.');
	}

	async function checkBefore(ctx, guildId, { channelId = ctx.voiceChannelId, now: playNow = false } = {}) {
		if ((await network.find(guildId))?.status !== 'active') throw new ValidationError('Ce serveur ne fait pas partie du réseau.');
		const player = players.get(guildId);
		await assertCan(ctx, player, playNow ? 'jump' : 'play');
		if (!player && !channelId) throw new ValidationError('Rejoins un salon vocal (ou choisis-en un) pour que le bot vienne.');
	}

	// Adds tracks to the queue (joining the voice channel first if needed). The now-playing message goes
	// into the chat of the voice channel; the channel where the music was asked for is the fallback.
	// The player of this server, joining the voice channel first if the bot is not there yet
	// Two first requests at once share the same join (two joins would leave a player and its processes behind)
	async function ensurePlayer(guildId, channelId, textChannelId) {
		let player = players.get(guildId);
		if (!player) {
			if (!joining.has(guildId)) {
				joining.set(guildId, (async () => {
					const { defaultVolume } = await config();
					await backend.join(guildId, channelId).catch((error) => { throw new ValidationError(error.message); });
					const created = {
						guildId, channelId, textChannelId: channelId, fallbackTextChannelId: textChannelId,
						queue: [], index: 0, loop: 'off', volume: defaultVolume, speed: 1, filters: new Set(), paused: false, messageId: null, idleSince: null, loading: false,
					};
					players.set(guildId, created);
					return created;
				})().finally(() => joining.delete(guildId)));
			}
			player = await joining.get(guildId);
		}
		if (textChannelId && !player.fallbackTextChannelId) player.fallbackTextChannelId = textChannelId;
		return player;
	}

	async function enqueue(ctx, guildId, found, { channelId = ctx.voiceChannelId, textChannelId = ctx.textChannelId ?? null, next = false, now: playNow = false, label = null, playlist = null } = {}) {
		const cfg = await config();
		const player = await ensurePlayer(guildId, channelId, textChannelId);
		const room = cfg.maxQueue - (player.queue.length - player.index);
		if (room <= 0) throw new ValidationError(`La file est pleine (${cfg.maxQueue} titres).`);
		// Fresh queue entries (a track coming from a playlist or the history has no id, error or requester of its own)
		const tracks = found.slice(0, room).map((t) => {
			const copy = { ...t, id: nextTrackId++, requestedBy: ctx.actorId, addedAt: now() };
			delete copy.error;
			delete copy.requester;
			return copy;
		});
		const idle = !current(player);
		const at = idle ? player.queue.length : next || playNow ? player.index + 1 : player.queue.length;
		player.queue.splice(at, 0, ...tracks);
		if (idle || playNow) {
			player.index = at;
			await start(player);
		}
		else {
			emit(guildId);
		}
		await record(ctx, guildId, 'play', { title: label ?? tracks[0].title, count: tracks.length });
		return { tracks, playlist, truncated: found.length > tracks.length, startedNow: idle || playNow, state: view(player) };
	}

	async function record(ctx, guildId, verb, details = {}) {
		await audit.record({ actorId: ctx.actorId, source: ctx.source === 'panel' ? 'panel' : 'bot', action: `music.${verb}`, guildId, details });
	}

	// The player of a server, once the actor is allowed to do `action` on it. The check reads the settings:
	// checks of a server end in the order they were asked (a skip then a jump: the jump is applied last),
	// and a player that left meanwhile is not touched
	async function controlled(ctx, guildId, action) {
		const player = playerOf(guildId);
		const check = (checks.get(guildId) ?? Promise.resolve()).then(() => assertCan(ctx, player, action));
		const tail = check.catch(() => undefined);
		checks.set(guildId, tail);
		tail.then(() => {
			if (checks.get(guildId) === tail) checks.delete(guildId);
		});
		await check;
		if (players.get(guildId) !== player) throw new ValidationError('Aucune musique en cours sur ce serveur.');
		return player;
	}

	const service = {
		config,
		filters: FILTERS,

		async setConfig(actor, input) {
			if (!actor.can('music.manage')) throw new ForbiddenError('Permission manquante : music.manage');
			const cfg = normalizeMusicConfig(input);
			await settings.set('music.config', cfg);
			await audit.record({ actorId: actor.id, source: actor.source ?? 'panel', action: 'music.config' });
			return cfg;
		},

		// The secret never leaves the server: only whether it is set
		async spotify() {
			const keys = await settings.get('music.spotify', {});
			return { clientId: keys.clientId ?? '', hasSecret: Boolean(keys.clientSecret) };
		},

		// Empty secret = keep the saved one; null = remove the keys
		async setSpotify(actor, input) {
			if (!actor.can('music.manage')) throw new ForbiddenError('Permission manquante : music.manage');
			if (input === null) {
				await settings.set('music.spotify', {});
			}
			else {
				const saved = await settings.get('music.spotify', {});
				const clientId = String(input?.clientId ?? '').trim();
				const clientSecret = String(input?.clientSecret ?? '').trim() || saved.clientSecret || '';
				if (!/^[a-f0-9]{32}$/i.test(clientId)) throw new ValidationError('Client ID Spotify invalide (32 caractères hexadécimaux).');
				if (!/^[a-f0-9]{32}$/i.test(clientSecret)) throw new ValidationError('Client Secret Spotify invalide (32 caractères hexadécimaux).');
				await settings.set('music.spotify', { clientId, clientSecret });
			}
			await audit.record({ actorId: actor.id, source: actor.source ?? 'panel', action: 'music.config', details: { spotify: input === null ? 'clés retirées' : 'clés enregistrées' } });
			return service.spotify();
		},

		onChange(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},

		state(guildId) {
			return players.has(guildId) ? view(players.get(guildId)) : { guildId, connected: false };
		},

		list: () => [...players.values()].map(view),

		// Typed search: a prefix ("sc: …") wins over the chosen platform, which wins over the default one
		async search(text, limit = 5, platform = null) {
			const parsed = parseSearch(text, { platform, fallback: (await config()).searchPlatform });
			if (parsed.text.length < 2) throw new ValidationError('Tape au moins 2 caractères.');
			return resolver.search(parsed.text, limit, parsed.platform, await searchOptions(parsed.platform)).catch((error) => { throw new ValidationError(error.message); });
		},

		// ctx: { actorId, source: 'bot'|'panel', guildId, voiceChannelId, textChannelId, roleIds, can }
		async play(ctx, guildId, query, options = {}) {
			const text = String(query ?? '').trim();
			if (!text) throw new ValidationError('Donne un lien ou une recherche.');
			await checkBefore(ctx, guildId, options);
			const parsed = parseSearch(text, { platform: options.platform, fallback: (await config()).searchPlatform });
			const found = await resolver.resolve(parsed.text, parsed.platform, await searchOptions(parsed.platform)).catch((error) => { throw error instanceof ValidationError ? error : new ValidationError(error.message); });
			if (!found.tracks.length) throw new ValidationError('Rien trouvé pour cette recherche.');
			return enqueue(ctx, guildId, found.tracks, { ...options, label: found.playlist?.title, playlist: found.playlist ?? null });
		},

		// The bot comes into the voice channel with an empty queue and posts its player, to search and add from there.
		// Already there: the player message comes back to the bottom of the chat.
		async join(ctx, guildId, { channelId = ctx.voiceChannelId, textChannelId = ctx.textChannelId ?? null } = {}) {
			await checkBefore(ctx, guildId, { channelId });
			const existing = players.get(guildId);
			const player = await ensurePlayer(guildId, channelId, textChannelId);
			if (!existing) {
				// Nothing asked within the idle delay: it leaves like after the end of a queue
				player.idleSince = now();
				await record(ctx, guildId, 'join');
			}
			emit(guildId);
			return { joined: !existing, state: view(player) };
		},

		// A saved playlist, in the queue
		async playPlaylist(ctx, guildId, id, { shuffle = false, ...options } = {}) {
			const list = await playlists.get(id, ctx.actorId, { forPlay: true });
			if (!list.tracks.length) throw new ValidationError('Cette playlist est vide.');
			await checkBefore(ctx, guildId, options);
			const tracks = [...list.tracks];
			if (shuffle) {
				for (let i = tracks.length - 1; i > 0; i--) {
					const j = Math.floor(Math.random() * (i + 1));
					[tracks[i], tracks[j]] = [tracks[j], tracks[i]];
				}
			}
			return enqueue(ctx, guildId, tracks, { ...options, label: list.name, playlist: { title: list.name, source: 'playlist', count: tracks.length } });
		},

		playlists,

		// The whole queue (history included) saved as a playlist
		async saveQueue(ctx, guildId, { name, shared = true, id = null } = {}) {
			const player = playerOf(guildId);
			const tracks = player.queue.filter(t => !t.error);
			if (!tracks.length) throw new ValidationError('La file est vide.');
			return id ? playlists.addTracks(ctx, id, tracks) : playlists.create(ctx, { name, shared, tracks });
		},

		// A link (track, YouTube or Spotify playlist...) added to a saved playlist
		async addToPlaylist(ctx, id, query, { platform = null } = {}) {
			const text = String(query ?? '').trim();
			if (!text) throw new ValidationError('Donne un lien ou une recherche.');
			const parsed = parseSearch(text, { platform, fallback: (await config()).searchPlatform });
			const found = await resolver.resolve(parsed.text, parsed.platform, await searchOptions(parsed.platform)).catch((error) => { throw error instanceof ValidationError ? error : new ValidationError(error.message); });
			if (!found.tracks.length) throw new ValidationError('Rien trouvé.');
			return playlists.addTracks(ctx, id, found.tracks);
		},

		// The track playing now, added to a playlist
		async addCurrentTo(ctx, guildId, id) {
			const track = current(playerOf(guildId));
			if (!track) throw new ValidationError('Rien en cours.');
			return playlists.addTracks(ctx, id, [track]);
		},

		async pause(ctx, guildId, paused) {
			const player = await controlled(ctx, guildId, 'pause');
			const target = paused ?? !player.paused;
			if (target) await backend.pause(guildId);
			else await backend.resume(guildId);
			player.paused = target;
			emit(guildId);
			return view(player);
		},

		async skip(ctx, guildId, count = 1) {
			const player = await controlled(ctx, guildId, 'skip');
			if (!current(player)) throw new ValidationError('Rien à passer.');
			await advance(player, { by: Math.max(1, Math.floor(count)) });
			await record(ctx, guildId, 'skip', { count });
			return view(player);
		},

		async previous(ctx, guildId) {
			const player = await controlled(ctx, guildId, 'previous');
			// Past the first seconds, "previous" restarts the track
			if (current(player) && position(player) > 5000) {
				await start(player, 0);
				return view(player);
			}
			if (player.index === 0) throw new ValidationError('Pas de titre précédent.');
			player.index -= 1;
			await start(player);
			return view(player);
		},

		async jump(ctx, guildId, index) {
			const player = await controlled(ctx, guildId, 'jump');
			if (!Number.isInteger(index) || index < 0 || index >= player.queue.length) throw new ValidationError('Position invalide dans la file.');
			player.index = index;
			await start(player);
			return view(player);
		},

		async seek(ctx, guildId, ms) {
			const player = await controlled(ctx, guildId, 'seek');
			const track = current(player);
			if (!track) throw new ValidationError('Rien en cours.');
			if (track.live) throw new ValidationError('Impossible d’avancer dans un direct.');
			const target = Math.max(0, Math.round(ms));
			if (track.durationMs && target >= track.durationMs) return service.skip(ctx, guildId);
			await start(player, target);
			return view(player);
		},

		async setVolume(ctx, guildId, volume) {
			const player = await controlled(ctx, guildId, 'volume');
			const value = Math.min(200, Math.max(0, Math.round(volume)));
			player.volume = value;
			await backend.setVolume(guildId, value);
			emit(guildId);
			return view(player);
		},

		// Speed and filters restart ffmpeg where the track is
		async setSpeed(ctx, guildId, speed) {
			const player = await controlled(ctx, guildId, 'speed');
			if (!SPEEDS.includes(Number(speed))) throw new ValidationError(`Vitesse possible : ${SPEEDS.join(', ')}.`);
			const at = position(player);
			player.speed = Number(speed);
			if (current(player)) await start(player, at);
			else emit(guildId);
			return view(player);
		},

		async setFilters(ctx, guildId, filters) {
			const player = await controlled(ctx, guildId, 'filters');
			const next = new Set(filters.filter(f => FILTERS[f]));
			if (next.has('nightcore') && next.has('vaporwave')) next.delete(player.filters.has('nightcore') ? 'nightcore' : 'vaporwave');
			const at = position(player);
			player.filters = next;
			if (current(player)) await start(player, at);
			else emit(guildId);
			return view(player);
		},

		async setLoop(ctx, guildId, loop) {
			const player = await controlled(ctx, guildId, 'loop');
			player.loop = LOOPS.includes(loop) ? loop : LOOPS[(LOOPS.indexOf(player.loop) + 1) % LOOPS.length];
			emit(guildId);
			return view(player);
		},

		// Upcoming tracks only: the current one keeps playing
		async shuffle(ctx, guildId) {
			const player = await controlled(ctx, guildId, 'shuffle');
			const upcoming = player.queue.splice(player.index + 1);
			for (let i = upcoming.length - 1; i > 0; i--) {
				const j = Math.floor(Math.random() * (i + 1));
				[upcoming[i], upcoming[j]] = [upcoming[j], upcoming[i]];
			}
			player.queue.push(...upcoming);
			emit(guildId);
			return view(player);
		},

		// Indexes are positions in the whole queue (history included)
		async remove(ctx, guildId, index) {
			const player = await controlled(ctx, guildId, 'remove');
			if (!Number.isInteger(index) || index < 0 || index >= player.queue.length) throw new ValidationError('Position invalide dans la file.');
			const [removed] = player.queue.splice(index, 1);
			if (index < player.index) player.index -= 1;
			else if (index === player.index) await start(player);
			emit(guildId);
			return { removed, state: view(player) };
		},

		async move(ctx, guildId, from, to) {
			const player = await controlled(ctx, guildId, 'move');
			const size = player.queue.length;
			if (![from, to].every(i => Number.isInteger(i) && i >= 0 && i < size)) throw new ValidationError('Position invalide dans la file.');
			const playing = player.queue[player.index];
			const [track] = player.queue.splice(from, 1);
			player.queue.splice(to, 0, track);
			player.index = player.queue.indexOf(playing);
			emit(guildId);
			return view(player);
		},

		// Upcoming tracks removed; the current one goes on
		async clear(ctx, guildId) {
			const player = await controlled(ctx, guildId, 'clear');
			player.queue.splice(player.index + 1);
			emit(guildId);
			return view(player);
		},

		async stop(ctx, guildId) {
			await controlled(ctx, guildId, 'stop');
			await service.leave(guildId);
			await record(ctx, guildId, 'stop');
		},

		// The bot leaves the voice channel (also called when it is moved out or kicked)
		async leave(guildId, { reason = null } = {}) {
			const player = players.get(guildId);
			if (!player) return;
			players.delete(guildId);
			clearTimeout(player.messageTimer);
			await backend.leave(guildId).catch(() => undefined);
			if (player.textChannelId && player.messageId && executor.upsertMusicMessage) {
				await executor.upsertMusicMessage(player.textChannelId, player.messageId, { ...view(player), connected: false, ended: true, reason }).catch(() => undefined);
			}
			emit(guildId);
		},

		// What is playing everywhere, for the bot taking over during an update
		handover() {
			return [...players.values()].map(p => ({
				guildId: p.guildId, channelId: p.channelId, textChannelId: p.textChannelId, fallbackTextChannelId: p.fallbackTextChannelId, messageId: p.messageId,
				queue: p.queue, index: p.index, loop: p.loop, volume: p.volume, speed: p.speed, filters: [...p.filters], paused: p.paused, position: position(p),
			}));
		},

		// Joins again and goes on where the previous bot stopped
		async resume(saved = []) {
			for (const s of saved) nextTrackId = Math.max(nextTrackId, ...s.queue.map(t => t.id + 1));
			await Promise.all(saved.map(async ({ position: at, paused, ...state }) => {
				if (players.has(state.guildId)) return;
				try {
					await backend.join(state.guildId, state.channelId);
					if (players.has(state.guildId)) return;
					const player = { ...state, filters: new Set(state.filters), paused: false, idleSince: null, loading: false };
					players.set(state.guildId, player);
					await start(player, current(player)?.live ? 0 : at);
					if (paused && current(player)) {
						await backend.pause(state.guildId);
						player.paused = true;
						emit(state.guildId);
					}
				}
				catch (error) {
					logger.warn('Music not resumed:', error.message);
				}
			}));
		},

		// The backend reports the end of a track (or an error while playing it)
		async trackEnded(guildId, { error = null } = {}) {
			const player = players.get(guildId);
			// Nothing playing (stopped meanwhile): a late end must not restart a looped queue
			if (!player || !current(player)) return;
			if (error) {
				const track = current(player);
				if (track) track.error = error;
				if (tooManyErrors(player)) return stopOnErrors(player);
			}
			else {
				player.errors = 0;
			}
			await advance(player, { auto: true });
		},

		// The bot was moved to another channel by someone
		moved(guildId, channelId) {
			const player = players.get(guildId);
			if (!player) return;
			if (!channelId) return service.leave(guildId, { reason: 'déconnecté' });
			const followed = player.textChannelId === player.channelId;
			if (followed && player.messageId) {
				executor.upsertMusicMessage?.(player.textChannelId, player.messageId, { ...view(player), connected: false, ended: true, reason: 'déplacé dans un autre salon' }).catch(() => undefined);
			}
			player.channelId = channelId;
			if (followed) {
				player.textChannelId = channelId;
				player.messageId = null;
			}
			emit(guildId);
		},

		// Every 30 s: leaves about a minute after the channel is empty, or after the idle delay with nothing playing.
		// A track playing (or loading) with people listening never makes it leave.
		async tick() {
			const limit = (await config()).idleMinutes * 60_000;
			for (const player of [...players.values()]) {
				// Keeps the progress bar of the now-playing message roughly right
				if (current(player) && !player.paused) refreshMessage(player, { keepPlace: true }).catch(error => logger.warn('Music message failed:', error.message));
				const alone = (await backend.listeners(player.guildId, player.channelId).catch(() => null)) === 0;
				if (alone) player.aloneSince ??= now();
				else player.aloneSince = null;
				if (current(player) || player.loading) player.idleSince = null;
				else player.idleSince ??= now();
				if (player.aloneSince && now() - player.aloneSince >= Math.min(limit, ALONE_MS)) {
					await service.leave(player.guildId, { reason: 'plus personne dans le salon' });
				}
				else if (player.idleSince && now() - player.idleSince >= limit) {
					await service.leave(player.guildId, { reason: 'aucune musique en cours' });
				}
			}
		},
	};
	return service;
}
