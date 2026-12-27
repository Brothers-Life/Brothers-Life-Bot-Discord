import { ValidationError } from './errors.js';

// TikLive API (api.tiklive.eu): tells whether a TikTok account is live, with its title, hashtags and viewers. An
// independent service, free up to a daily number of requests given in its answers.
const API = 'https://api.tiklive.eu';
const MESSAGES = {
	invalid_api_key: 'TikLive refuse la clé : vérifie qu’elle est complète et toujours active.',
	daily_quota_exceeded: 'Le nombre de requêtes gratuites de TikLive est atteint pour aujourd’hui.',
	rate_limited: 'TikLive limite les requêtes pour le moment : nouvel essai dans quelques minutes.',
	upstream_unavailable: 'TikTok n’a pas répondu à TikLive : nouvel essai dans quelques minutes.',
	busy_try_again: 'TikLive est surchargé : nouvel essai dans quelques minutes.',
};

const link = v => (typeof v === 'string' && v.startsWith('https://') ? v : '');
const number = v => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);

export function createTikliveClient({ fetchImpl, apiKey }) {
	async function call(path) {
		const response = await fetchImpl(`${API}${path}`, { headers: { 'X-API-Key': apiKey, Accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
		const data = await response.json().catch(() => null);
		if (!response.ok || !data) {
			const error = new ValidationError(MESSAGES[response.status === 401 ? 'invalid_api_key' : data?.error] ?? `TikLive a répondu HTTP ${response.status}.`);
			error.status = response.status;
			error.retryAfter = number(response.headers?.get?.('retry-after'));
			throw error;
		}
		return { data, limit: number(response.headers?.get?.('x-ratelimit-limit')) };
	}
	return {
		async usage() {
			const { data } = await call('/v1/usage');
			return { limit: number(data.requestsLimit) };
		},
		// -> { live: null when offline, limit: requests a day when told }
		async live(username) {
			const { data, limit } = await call(`/v1/live/${encodeURIComponent(username)}`);
			// Also answered for accounts that do exist (seen on 2026-12-27): it only means that TikLive could not read it
			if (data.found === false && data.isLive !== true) {
				const error = new ValidationError('TikLive n’arrive pas à lire ce compte.');
				error.unread = true;
				error.answer = { found: data.found, isLive: data.isLive, keys: Object.keys(data).filter(k => ![null, undefined, ''].includes(data[k])).slice(0, 20) };
				throw error;
			}
			if (typeof data.isLive !== 'boolean') throw new ValidationError('TikLive a donné une réponse inattendue (nouvel essai dans quelques minutes).');
			if (!data.isLive) return { live: null, limit };
			return {
				limit,
				live: {
					// One room per live
					id: `tiklive:${data.roomId || new Date().toISOString().slice(0, 10)}`, title: String(data.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 200),
					tags: (Array.isArray(data.hashtags) ? data.hashtags : []).filter(t => typeof t === 'string').map(t => t.replace(/^#/, '').trim()).filter(Boolean).slice(0, 30),
					game: typeof data.gameTag === 'string' ? data.gameTag.slice(0, 100) : '', viewers: number(data.viewerCount) ?? 0, name: String(data.nickname || username).slice(0, 100),
					thumbnail: link(data.cover), avatar: link(data.avatar), url: `https://www.tiktok.com/@${username}/live`,
				},
			};
		},
	};
}
