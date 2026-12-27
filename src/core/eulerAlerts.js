import { createHmac, timingSafeEqual } from 'node:crypto';
import { ValidationError } from './errors.js';

// Euler Stream (eulerstream.com): tells when a TikTok account goes live through a signed webhook. Its free plan has
// 5 alerts and 1500 calls a day. Only the API key is needed: the account id and the webhook secret come with it.
const API = 'https://api.eulerstream.com';
const MESSAGES = {
	401: 'Euler Stream refuse la clé : vérifie qu’elle est complète et toujours active.',
	403: 'Euler Stream refuse la clé : vérifie qu’elle est complète et toujours active.',
	429: 'Euler Stream limite les requêtes pour le moment : nouvel essai dans quelques minutes.',
};

export function createEulerClient({ fetchImpl, apiKey }) {
	async function call(method, path, body) {
		const response = await fetchImpl(`${API}${path}`, {
			method, headers: { 'x-api-key': apiKey, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
			...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15_000),
		});
		const data = await response.json().catch(() => null);
		if (!response.ok) {
			const error = new ValidationError(MESSAGES[response.status] ?? `Euler Stream a répondu HTTP ${response.status}${data?.message ? ` : ${String(data.message).slice(0, 150)}` : ''}.`);
			error.status = response.status;
			throw error;
		}
		return data ?? {};
	}
	const need = (value) => {
		if (!value) throw new ValidationError('Euler Stream a donné une réponse inattendue (nouvel essai dans quelques minutes).');
		return value;
	};
	return {
		account: async () => need((await call('GET', '/accounts/me')).account),
		async alerts(accountId) {
			const all = [];
			for (let page = 0; page < 20; page++) {
				const data = await call('GET', `/accounts/${accountId}/alerts/list?page=${page}`);
				all.push(...(data.alerts ?? []));
				if (!data.hasMore) break;
			}
			return all;
		},
		createAlert: async (accountId, username) => need((await call('PUT', `/accounts/${accountId}/alerts/create`, { unique_id: username })).alert),
		deleteAlert: (accountId, alertId) => call('DELETE', `/accounts/${accountId}/alerts/${alertId}/delete`),
		targets: async (accountId, alertId) => (await call('GET', `/accounts/${accountId}/alerts/${alertId}/targets/list`)).targets ?? [],
		createTarget: async (accountId, alertId, url) => need((await call('PUT', `/accounts/${accountId}/alerts/${alertId}/targets/create`, { url })).target),
		test: (accountId, alertId, targetId) => call('POST', `/accounts/${accountId}/alerts/${alertId}/targets/${targetId}/test`),
	};
}

// HMAC SHA-256 of the exact body, in hexadecimal
export function validSignature(secret, body, signature) {
	if (!secret || !/^[0-9a-f]{64}$/i.test(String(signature ?? ''))) return false;
	return timingSafeEqual(createHmac('sha256', secret).update(body).digest(), Buffer.from(signature, 'hex'));
}

// First value, nearest to the top, of one of these keys that passes the check
function find(root, keys, accept) {
	let level = [root];
	for (let depth = 0; depth < 7 && level.length; depth++) {
		const next = [];
		for (const node of level) {
			if (!node || typeof node !== 'object') continue;
			if (!Array.isArray(node)) for (const key of keys) if (accept(node[key])) return node[key];
			next.push(...Object.values(node).filter(v => v && typeof v === 'object').slice(0, 200));
		}
		level = next.slice(0, 2000);
	}
	return null;
}

// What a webhook says of the account. Seen for real: { newState: 1, newStateLabel: 'online', previousState…, data: {
// unique_id, room_info, user } }. An alert just made sends the current state too, "offline" included: only a clear
// "online" is a live. The title is deprecated at Euler and may be missing. Its test talks about another account
export function readWebhook(body) {
	let data;
	try {
		data = JSON.parse(body);
	}
	catch {
		data = null;
	}
	const text = v => typeof v === 'string' && Boolean(v.trim());
	const state = String(data?.newStateLabel ?? { 1: 'online', 2: 'offline' }[data?.newState] ?? '').trim().toLowerCase();
	const link = v => typeof v === 'string' && v.startsWith('https://');
	const cover = find(data, ['cover', 'room_cover'], v => v && typeof v === 'object');
	return {
		online: state === 'online',
		ended: state === 'offline',
		account: text(data?.data?.unique_id) ? data.data.unique_id.trim().toLowerCase() : null,
		title: String(find(data, ['title'], text) ?? '').replace(/\s+/g, ' ').trim().slice(0, 200),
		viewers: find(data, ['user_count', 'viewer_count', 'current_viewers'], v => Number.isFinite(v) && v >= 0),
		name: find(data, ['nickname', 'alert_creator_nickname'], text),
		thumbnail: find(data, ['cover_url', 'coverUrl'], link) ?? find(cover, ['url'], link) ?? [cover?.url_list].flat().find(link) ?? '',
	};
}
