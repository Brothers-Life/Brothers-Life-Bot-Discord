import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sizeText } from '../../src/web/routes/status.js';

test('status: sizes written for people, in French units', () => {
	assert.equal(sizeText(512), '512 o');
	assert.equal(sizeText(1536), '1,5 Ko');
	assert.equal(sizeText(250 * 1024 * 1024), '250 Mo');
	assert.equal(sizeText(4.7 * 1024 ** 3), '4,7 Go');
	assert.equal(sizeText(null), '0 o');
});
