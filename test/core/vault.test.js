import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openTestDb } from '../db.js';
import { createVault } from '../../src/core/telemetry/vault.js';
import { createArchives } from '../../src/core/telemetry/archive.js';
import { pressedDays } from '../../src/core/telemetry/index.js';

const HOST = 'https://files.example';

function fakeHost() {
	const files = new Map();
	const host = { files, broken: false };
	host.fetch = async (url, { method = 'GET', body } = {}) => {
		if (method === 'POST') {
			const id = `f${files.size + 1}`;
			const data = Buffer.from(await body.get('file').arrayBuffer());
			files.set(`${HOST}/f/${id}.bin`, host.broken ? data.subarray(0, 40) : data);
			return Response.json({ status: 'ok', data: { id, url: `${HOST}/f/${id}.bin` } });
		}
		return files.has(url) ? new Response(files.get(url)) : new Response('', { status: 404 });
	};
	return host;
}

test('archives sent away: encrypted, out of the database, still readable; kept in the database when the host fails', async () => {
	const db = await openTestDb();
	const raw = (text, values) => db.raw(text, values);
	const host = fakeHost();
	const vault = createVault({ raw, config: { ARCHIVE_BASE_URL: HOST, ARCHIVE_KEY: 'k' }, fetchImpl: host.fetch });
	const archives = createArchives({ raw, transaction: fn => db.transaction(fn), vault, logger: { warn: () => undefined }, sleep: async () => undefined });
	await raw('INSERT INTO tel_events (ts, type, player_name, data) VALUES (now() - interval \'200 days\', \'chat\', \'SecretName\', \'{"text":"hello"}\')');
	assert.equal((await archives.archiveOld('events', 180)).rows, 1);

	host.broken = true;
	assert.equal(await archives.sendAway(), 0);
	assert.equal((await archives.totals()).remoteBytes, 0);
	host.broken = false;
	assert.equal(await archives.sendAway(), 1);
	const totals = await archives.totals();
	assert.ok(totals.remoteBytes > 0 && totals.remoteBytes === totals.bytes);
	const row = (await raw('SELECT id, data, remote_url FROM tel_archives')).rows[0];
	assert.equal(row.data, null);
	assert.ok(!host.files.get(row.remote_url).includes('SecretName'));
	assert.equal((await archives.readPart(row.id)).rows[0].player_name, 'SecretName');
	// The API process has no key for the host: it only reads
	const reader = createArchives({ raw, transaction: fn => db.transaction(fn), vault: createVault({ raw, fetchImpl: host.fetch }) });
	assert.equal((await reader.readPart(row.id)).rows.length, 1);
	host.files.clear();
	await assert.rejects(reader.readPart(row.id), /hébergeur/);
});

test('the fuller the database, the sooner the game events are archived', () => {
	assert.deepEqual([null, 50, 65, 78, 90].map(pct => pressedDays(180, pct)), [180, 180, 90, 60, 30]);
	assert.equal(pressedDays(20, 90), 20);
});
