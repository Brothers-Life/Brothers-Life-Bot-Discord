// Carries the video of a live screen view from the process the game is connected to, to the process the viewer
// is connected to. One process: a plain list of listeners. Several copies of the API (webgune runs two): Redis
// publish/subscribe when REDIS_URL is set. Messages are Buffers; nothing is kept.

const PREFIX = 'brl:screen:';

async function redisPair(url) {
	const { createClient } = await import('redis');
	const options = { url, socket: { connectTimeout: 5000, reconnectStrategy: retries => Math.min(retries * 500, 5000) } };
	return { pub: createClient(options), sub: createClient(options) };
}

export function createScreenBus({ url = '', logger = console, connect = redisPair } = {}) {
	const listeners = new Map();
	let redis = null;
	let connecting = null;

	const deliver = (channel, message) => {
		for (const listener of listeners.get(channel) ?? []) {
			try {
				listener(message);
			}
			catch (error) {
				logger.warn?.('Screen view listener failed:', error.message);
			}
		}
	};

	// null when there is no Redis or it cannot be reached: the bus then works inside this process only
	async function shared() {
		if (!url) return null;
		if (redis) return redis.pub.isReady && redis.sub.isReady ? redis : null;
		connecting ??= (async () => {
			try {
				const pair = await connect(url);
				for (const client of [pair.pub, pair.sub]) client.on('error', () => undefined);
				await Promise.all([pair.pub.connect(), pair.sub.connect()]);
				redis = pair;
			}
			catch (error) {
				logger.warn?.('Screen view: Redis unreachable, the video only reaches viewers of this process:', error.message);
				connecting = null;
			}
			return redis;
		})();
		return await connecting;
	}

	return {
		async publish(channel, message) {
			const buffer = Buffer.isBuffer(message) ? message : Buffer.from(message);
			const link = await shared();
			if (!link) return deliver(channel, buffer);
			await link.pub.publish(PREFIX + channel, buffer).catch(() => deliver(channel, buffer));
		},

		// Resolves once messages will be received; returns the function that stops listening
		async subscribe(channel, listener) {
			const first = !listeners.has(channel);
			if (first) listeners.set(channel, new Set());
			listeners.get(channel).add(listener);
			const link = await shared();
			if (link && first) await link.sub.subscribe(PREFIX + channel, message => deliver(channel, message), true).catch(() => undefined);
			return () => {
				const set = listeners.get(channel);
				if (!set?.delete(listener) || set.size) return;
				listeners.delete(channel);
				if (redis) redis.sub.unsubscribe(PREFIX + channel).catch(() => undefined);
			};
		},

		async close() {
			if (!redis) return;
			await Promise.all([redis.pub.quit(), redis.sub.quit()]).catch(() => undefined);
			redis = null;
		},
	};
}
