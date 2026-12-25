import crypto from 'node:crypto';
import { AppError } from '../errors.js';

// Archives kept on the Brothers Life file host (manager.brotherslife.fr) instead of the database.
// Its files are readable by anyone holding their address: everything is encrypted before leaving (AES-256-GCM,
// key in the settings of this database), so a leaked address gives nothing about the players.
const KEY = 'telemetry.archiveKey';
// Starts every file: the host looks at the content to tell the type, random bytes could pass for a sound
const MAGIC = Buffer.from('BRLARCH1');
const TIMEOUT_MS = 60_000;

export function seal(data, key) {
	const iv = crypto.randomBytes(12);
	const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
	const body = Buffer.concat([cipher.update(data), cipher.final()]);
	return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body]);
}

export function unseal(file, key) {
	const start = MAGIC.length;
	if (file.length < start + 28 || !file.subarray(0, start).equals(MAGIC)) throw new Error('not an archive');
	const decipher = crypto.createDecipheriv('aes-256-gcm', key, file.subarray(start, start + 12));
	decipher.setAuthTag(file.subarray(start + 12, start + 28));
	return Buffer.concat([decipher.update(file.subarray(start + 28)), decipher.final()]);
}

export function createVault({ raw, config = {}, fetchImpl = fetch }) {
	const base = config.ARCHIVE_BASE_URL || '';
	const apiKey = config.ARCHIVE_KEY || '';
	let secret = null;

	async function encryptionKey() {
		if (secret) return secret;
		// Created once, whichever process comes first
		await raw('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING', [KEY, JSON.stringify(crypto.randomBytes(32).toString('base64'))]);
		secret = Buffer.from(JSON.parse((await raw('SELECT value FROM settings WHERE key = $1', [KEY])).rows[0].value), 'base64');
		return secret;
	}

	async function get(url) {
		let res;
		try {
			res = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			return unseal(Buffer.from(await res.arrayBuffer()), await encryptionKey());
		}
		catch (error) {
			throw new AppError('ARCHIVE_UNAVAILABLE', `Cette archive est chez l’hébergeur de fichiers et n’a pas pu être lue (${error.message}). Réessaie plus tard.`, 502);
		}
	}

	// Sends a file, reads it back and only then tells it is safe: { id, url }
	async function put(name, folder, data) {
		const form = new FormData();
		form.append('file', new Blob([seal(data, await encryptionKey())], { type: 'application/octet-stream' }), name);
		const res = await fetchImpl(`${base}/api/v1/files?folder=${encodeURIComponent(folder)}`, {
			method: 'POST', headers: { Authorization: `Bearer ${apiKey}` }, body: form, signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		const answer = await res.json().catch(() => null);
		if (!res.ok || !answer?.data?.id || !answer.data.url) throw new Error(`file host: ${answer?.message ?? `HTTP ${res.status}`}`);
		const { id, url } = answer.data;
		if (new URL(url).origin !== new URL(base).origin) throw new Error('file host: address on another host');
		if (!(await get(url)).equals(data)) throw new Error('file host: the file read back is different');
		return { id, url };
	}

	return { enabled: Boolean(base && apiKey), put, get };
}
