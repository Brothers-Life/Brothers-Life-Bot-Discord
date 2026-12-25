import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBot } from '../../src/bot/client.js';

test('shard variables of the host are ignored: every copy sees every server', () => {
	process.env.SHARDS = '[2]';
	process.env.SHARD_COUNT = '4';
	const { client } = createBot({ standby: true });
	assert.notDeepEqual(client.options.shards, [2]);
	assert.equal(client.options.shardCount, 1);
});
