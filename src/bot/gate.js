// Discord events go through here. Standby (another bot is active): kept a short while, nothing is done. Active: handled.
// Closed: dropped, the next bot has them. Both bots receive every event: the one stopping leaves the keys of those it
// handled, so that the next one handles the others, once each.
import crypto from 'node:crypto';

const BUFFER_MS = 10_000;
const SEEN_MS = 30_000;
const BY_ID = new Set(['MESSAGE_CREATE', 'INTERACTION_CREATE']);

export function packetKey({ t, d }) {
	if (BY_ID.has(t) && d?.id) return `${t}:${d.id}`;
	return `${t}:${crypto.createHash('sha1').update(JSON.stringify(d ?? null)).digest('base64')}`;
}

export function createGate({ logger = console, now = Date.now, active = true } = {}) {
	let state = active ? 'active' : 'standby';
	const track = !active;
	let buffer = [];
	// key -> when it was handled
	const seen = new Map();
	const running = new Set();
	let key = null;

	function start(name, execute, args) {
		const work = (async () => {
			try {
				await execute(...args);
			}
			catch (error) {
				logger.error(`Error in event ${name}:`, error);
			}
		})();
		running.add(work);
		work.finally(() => running.delete(work));
		return work;
	}

	function trim(list, ms) {
		const limit = now() - ms;
		let i = 0;
		while (i < list.length && list[i].at < limit) i++;
		return i ? list.slice(i) : list;
	}

	return {
		get state() {
			return state;
		},
		// The packet discord.js is about to turn into events (they come out synchronously after it)
		packet(next) {
			// Now, not when an event comes out: discord.js changes the packet meanwhile (a message ends up inside itself)
			key = track ? packetKey(next) : null;
		},
		run(name, execute, args) {
			if (state === 'closed') return undefined;
			if (state === 'standby') {
				buffer.push({ at: now(), key, name, execute, args });
				if (buffer[0].at < now() - 2 * BUFFER_MS) buffer = trim(buffer, BUFFER_MS);
				return undefined;
			}
			if (key) {
				seen.delete(key);
				seen.set(key, now());
				for (const [k, at] of seen) {
					if (at >= now() - SEEN_MS) break;
					seen.delete(k);
				}
			}
			return start(name, execute, args);
		},
		// handled: keys left by the previous bot; null when it left nothing (crash, first start): what it did is
		// unknown, so the events waiting are dropped rather than handled twice
		open(handled = null) {
			if (state !== 'standby') return 0;
			state = 'active';
			const done = new Set(handled ?? []);
			const todo = handled ? trim(buffer, BUFFER_MS).filter(e => e.key && !done.has(e.key)) : [];
			buffer = [];
			for (const e of todo) {
				seen.set(e.key, now());
				start(e.name, e.execute, e.args);
			}
			return todo.length;
		},
		// Stops taking events; returns the keys of the recent ones
		close() {
			state = 'closed';
			buffer = [];
			return [...seen].filter(([, at]) => at >= now() - SEEN_MS).map(([k]) => k);
		},
		// Lets the events being handled finish
		async settle(ms) {
			let timer;
			await Promise.race([Promise.allSettled([...running]), new Promise((resolve) => { timer = setTimeout(resolve, ms); })]);
			clearTimeout(timer);
		},
	};
}
