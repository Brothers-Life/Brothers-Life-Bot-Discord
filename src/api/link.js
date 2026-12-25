// API side of the internal link with the bot (split deployment): the bot dials in (src/rpc/socket.js), then the API
// gets a Discord executor and stand-ins for the services living in the bot, live events relayed to the panel,
// and the bot's process controls. While no bot is linked, calls fail with BotUnavailableError (503).
import { EventEmitter } from 'node:events';
import { createPeer, BotUnavailableError } from '../rpc/peer.js';
import { attachInternalLink, remoteObject } from '../rpc/socket.js';

// Subscriptions answered here from the bot's event stream: service -> [method, event]
const SUBSCRIPTIONS = { tickets: ['subscribe', 'tickets'], dms: ['subscribe', 'dms'], music: ['onChange', 'music'], customCommands: ['onChange', null] };
// Pure synchronous helpers of bot services, run on the local copy
const LOCAL_METHODS = { tickets: new Set(['priorities']), fivemEvents: new Set(['types']) };

// The bot hands over to a new one during its updates: calls made in between wait for it this long
const HANDOVER_MS = 10_000;
// Panel changes made meanwhile, told to the new bot when it links
const MAX_WAITING_EVENTS = 200;

export function createApiLink({ config, consoleLog, logger, handoverMs = HANDOVER_MS }) {
	const events = new EventEmitter();
	events.setMaxListeners(0);
	let snapshot = { botUserId: null, status: { ready: false, ping: null, guilds: 0, uptime: null, user: null }, icons: {}, runtime: null, install: null };
	let core = null;
	// { ws, peer } of the linked bot
	let current = null;
	let attached = null;
	let closed = false;
	// When the last bot left (null: none came yet, nothing to wait for)
	let leftAt = null;
	const waitingEvents = [];

	function onEvent({ type, data }) {
		if (type === 'snapshot') snapshot = data;
		else if (type === 'notification') core?.notifications.relay(data);
		else if (type === 'console') consoleLog.ingest(data, 'bot');
		else if (type === 'audit') core?.remoteAudit(data).catch(error => logger.warn('Bot change not applied here:', error?.message));
		events.emit(type, data);
	}

	function accept(ws) {
		// A new bot connection replaces the old one (bot restarted before the old socket timed out)
		if (current) current.ws.terminate();
		const peer = createPeer({ send: text => ws.send(text), onEvent, logger });
		const link = { ws, peer };
		current = link;
		ws.on('message', text => peer.handle(text));
		ws.on('error', error => logger.warn('Internal link error:', error?.message));
		ws.on('close', () => {
			peer.close(new Error('Link closed'));
			if (current !== link) return;
			current = null;
			leftAt = Date.now();
			snapshot = { ...snapshot, status: { ...snapshot.status, ready: false } };
			logger.warn('The bot left the internal link.');
			events.emit('disconnected');
		});
		logger.success('Linked to the bot');
		for (const event of waitingEvents.splice(0)) peer.event(event.type, event.data);
		events.emit('connected');
	}

	const rpc = {
		call(target, method, args = [], service = null) {
			if (current) return current.peer.call(target, method, args, service);
			const left = leftAt === null || closed ? 0 : leftAt + handoverMs - Date.now();
			if (left <= 0) return Promise.reject(new BotUnavailableError());
			return new Promise((resolve, reject) => {
				const done = () => {
					clearTimeout(timer);
					events.off('connected', done);
					events.off('closed', done);
					if (current) current.peer.call(target, method, args, service).then(resolve, reject);
					else reject(new BotUnavailableError());
				};
				const timer = setTimeout(done, left);
				events.on('connected', done);
				events.on('closed', done);
			});
		},
		emit(type, data = null) {
			if (current) current.peer.event(type, data);
			else if (leftAt !== null && Date.now() - leftAt < handoverMs && waitingEvents.length < MAX_WAITING_EVENTS) waitingEvents.push({ type, data });
		},
	};

	// Discord users change rarely: names and avatars kept a few minutes here, so pages listing people do not ask the
	// bot for each of them on every load (unknown users are kept for a shorter time)
	const users = new Map();
	const USER_TTL = 10 * 60_000;
	const MISSING_TTL = 60_000;
	const cachedUser = (id) => {
		const hit = users.get(id);
		return hit && hit.until > Date.now() ? hit : null;
	};
	const remember = (id, user) => {
		if (users.size > 5000) users.clear();
		users.set(id, { user, until: Date.now() + (user ? USER_TTL : MISSING_TTL) });
	};
	async function getUsers(ids) {
		const wanted = [...new Set((ids ?? []).map(String))];
		const missing = wanted.filter(id => !cachedUser(id));
		if (missing.length) {
			const found = await rpc.call('executor', 'getUsers', [missing]);
			for (const id of missing) remember(id, found?.[id] ?? null);
		}
		return Object.fromEntries(wanted.map(id => [id, cachedUser(id)?.user ?? null]));
	}

	// Channel, role and emoji lists of a server are read by many pages (and polled): kept 20 s here. Any other
	// Discord action done through this process (creating a role, a channel…) clears them, so a change shows at once.
	const LIST_TTL = 20_000;
	const lists = new Map();
	const CACHED_LISTS = ['listTextChannels', 'listVoiceChannels', 'listCategoryChannels', 'listRoles', 'listEmojis', 'listStickers', 'getGuildInfo'];
	const cachedLists = Object.fromEntries(CACHED_LISTS.map(method => [method, (...args) => {
		const key = `${method}:${JSON.stringify(args)}`;
		const hit = lists.get(key);
		if (hit && hit.until > Date.now()) return hit.value;
		const value = rpc.call('executor', method, args);
		lists.set(key, { value, until: Date.now() + LIST_TTL });
		value.catch(() => lists.delete(key));
		return value;
	}]));
	const READS = /^(get|list|status|guildIcon|guildIds|botUserId)/;
	const calls = {
		call(target, method, args, service) {
			if (target === 'executor' && !READS.test(method)) lists.clear();
			return rpc.call(target, method, args, service);
		},
	};

	// Discord actions are done by the bot; the few synchronous answers come from its last snapshot
	const executor = remoteObject(calls, 'executor', {
		local: {
			...cachedLists,
			getUsers,
			getUser: async id => (await getUsers([id]))[String(id)] ?? null,
			botUserId: () => snapshot.botUserId,
			status: () => ({ ...snapshot.status, ready: Boolean(current) && snapshot.status.ready }),
			guildIcon: guildId => snapshot.icons[guildId] ?? null,
			guildIds: () => Object.keys(snapshot.icons),
			music: null,
			musicResolver: null,
		},
	});

	// Stand-in of a bot service: every method is carried out by the bot
	function remote(name, local) {
		const subscription = SUBSCRIPTIONS[name];
		return new Proxy(local, {
			get(target, prop) {
				if (typeof prop !== 'string' || prop === 'then') return undefined;
				if (subscription && prop === subscription[0]) {
					return (listener) => {
						if (!subscription[1]) return () => undefined;
						events.on(subscription[1], listener);
						return () => events.off(subscription[1], listener);
					};
				}
				const value = target[prop];
				if (typeof value !== 'function') return value;
				if (LOCAL_METHODS[name]?.has(prop)) return value.bind(target);
				return (...args) => rpc.call('service', prop, args, name);
			},
		});
	}

	// Restart / stop / install of the bot process, asked from the panel
	const botRuntime = {
		info: () => snapshot.runtime,
		installState: () => snapshot.install,
		restart: () => rpc.call('runtime', 'restart'),
		stop: () => rpc.call('runtime', 'stop'),
		install: payload => rpc.call('runtime', 'install', [payload]),
	};

	return {
		events,
		executor,
		remote,
		botRuntime,
		get connected() {
			return Boolean(current);
		},
		attach(attachedCore) {
			core = attachedCore;
			// Changes made from the panel reach the bot (caches, staff resync, new servers…)
			core.audit.onRecord((entry) => {
				try {
					rpc.emit('audit', entry);
				}
				catch (error) {
					logger.warn('Panel change not sent to the bot:', error?.message);
				}
			});
		},
		// Takes the bot's connections on the API's HTTP server (before it listens)
		listen(server) {
			attached = attachInternalLink(server, { token: config.INTERNAL_TOKEN, onConnection: accept, logger });
		},
		close() {
			closed = true;
			current?.ws.terminate();
			current = null;
			events.emit('closed');
			attached?.close();
		},
	};
}
