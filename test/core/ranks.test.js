import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openTestDb } from '../db.js';
import { createAudit } from '../../src/core/audit.js';
import { createRankService } from '../../src/core/ranks.js';
import { ForbiddenError, ValidationError } from '../../src/core/errors.js';
import { definePermission, listPermissions } from '../../src/core/permissions.js';

const OWNER = '100000000000000001';
const ALICE = '100000000000000002';
const BOB = '100000000000000003';
const CAROL = '100000000000000004';
const MAIN = '900000000000000001';

let db, audit, ranks, memberRoles;

beforeEach(async () => {
	db = await openTestDb();
	audit = createAudit({ db });
	memberRoles = new Map();
	ranks = createRankService({
		db,
		audit,
		ownerId: OWNER,
		getMainGuildId: () => MAIN,
		getMemberRoleIds: async (guildId, userId) => (guildId === MAIN ? memberRoles.get(userId) ?? null : null),
	});
});

async function owner() {
	return await ranks.resolve(OWNER);
}

test('the owner has every permission, even unknown ones', async () => {
	const principal = await owner();
	assert.equal(principal.isOwner, true);
	assert.ok(principal.can('versions.install'));
	assert.ok(principal.can('something.from_the_future'));
});

test('a user without rank has no permission', async () => {
	const principal = await ranks.resolve(ALICE);
	assert.equal(principal.can('panel.access'), false);
	assert.deepEqual(principal.permissions, []);
	assert.equal(principal.level, 0);
});

test('permissions are the union of role ranks and direct ranks', async () => {
	const modo = await ranks.create(await owner(), { name: 'Modo', level: 20, permissions: ['panel.access', 'audit.view'] });
	const logs = await ranks.create(await owner(), { name: 'Logs', level: 10, permissions: ['logs.manage'] });
	await ranks.setRoleLinks(await owner(), modo.id, ['role-modo']);
	memberRoles.set(ALICE, ['role-modo', 'other-role']);
	await ranks.assignDirect(await owner(), ALICE, logs.id);

	const principal = await ranks.resolve(ALICE);
	assert.deepEqual(principal.permissions, ['audit.view', 'logs.manage', 'panel.access']);
	assert.equal(principal.level, 20);
	assert.deepEqual(principal.ranks.map(r => r.name).sort(), ['Logs', 'Modo']);
});

test('role ranks only count on the main server', async () => {
	const modo = await ranks.create(await owner(), { name: 'Modo', level: 20, permissions: ['panel.access'] });
	await ranks.setRoleLinks(await owner(), modo.id, ['role-modo']);
	// Not a member of the main server
	const principal = await ranks.resolve(BOB);
	assert.equal(principal.can('panel.access'), false);
});

test('cache is invalidated when roles change', async () => {
	const modo = await ranks.create(await owner(), { name: 'Modo', level: 20, permissions: ['panel.access'] });
	await ranks.setRoleLinks(await owner(), modo.id, ['role-modo']);
	memberRoles.set(ALICE, ['role-modo']);
	assert.ok((await ranks.resolve(ALICE)).can('panel.access'));

	memberRoles.set(ALICE, []);
	assert.ok((await ranks.resolve(ALICE)).can('panel.access'), 'still cached');
	ranks.invalidate(ALICE);
	assert.equal((await ranks.resolve(ALICE)).can('panel.access'), false);
});

test('rejects unknown permissions and invalid levels', async () => {
	await assert.rejects(async () => ranks.create(ranks.system, { name: 'X', level: 10, permissions: ['nope.nope'] }), ValidationError);
	await assert.rejects(async () => ranks.create(ranks.system, { name: 'X', level: 101, permissions: [] }), ValidationError);
	await assert.rejects(async () => ranks.create(ranks.system, { name: '', level: 1, permissions: [] }), ValidationError);
});

async function setupAdmin() {
	// Alice: Admin (level 50) with ranks.manage + members.assign + panel.access
	const admin = await ranks.create(await owner(), {
		name: 'Admin', level: 50, permissions: ['panel.access', 'ranks.manage', 'members.assign', 'audit.view'],
	});
	await ranks.assignDirect(await owner(), ALICE, admin.id);
	return { admin, alice: await ranks.resolve(ALICE) };
}

test('cannot grant a permission you do not have', async () => {
	const { alice } = await setupAdmin();
	await assert.rejects(async () => ranks.create(alice, { name: 'Sneaky', level: 10, permissions: ['versions.install'] }), ForbiddenError);
	const ok = await ranks.create(alice, { name: 'Helper', level: 10, permissions: ['audit.view'] });
	await assert.rejects(async () => ranks.update(alice, ok.id, { permissions: ['audit.view', 'console.control'] }), ForbiddenError);
});

test('cannot touch a rank of equal or higher level', async () => {
	const { admin, alice } = await setupAdmin();
	const boss = await ranks.create(await owner(), { name: 'Boss', level: 80, permissions: [] });
	await assert.rejects(async () => ranks.update(alice, boss.id, { name: 'Pwned' }), ForbiddenError);
	await assert.rejects(async () => ranks.remove(alice, boss.id), ForbiddenError);
	await assert.rejects(async () => ranks.update(alice, admin.id, { name: 'Same level' }), ForbiddenError);
	await assert.rejects(async () => ranks.create(alice, { name: 'Equal', level: 50, permissions: [] }), ForbiddenError);
	const low = await ranks.create(alice, { name: 'Low', level: 10, permissions: [] });
	await assert.rejects(async () => ranks.update(alice, low.id, { level: 60 }), ForbiddenError);
});

test('cannot change your own ranks', async () => {
	const { alice } = await setupAdmin();
	const low = await ranks.create(alice, { name: 'Low', level: 10, permissions: [] });
	await assert.rejects(ranks.assignDirect(alice, ALICE, low.id), ForbiddenError);
});

test('cannot change ranks of someone at or above your level', async () => {
	const { alice } = await setupAdmin();
	const low = await ranks.create(alice, { name: 'Low', level: 10, permissions: [] });
	const peer = await ranks.create(await owner(), { name: 'Peer', level: 50, permissions: [] });
	await ranks.assignDirect(await owner(), CAROL, peer.id);
	await assert.rejects(ranks.assignDirect(alice, CAROL, low.id), ForbiddenError);
	await ranks.assignDirect(alice, BOB, low.id);
	assert.deepEqual((await ranks.resolve(BOB)).ranks.map(r => r.name), ['Low']);
	await ranks.unassignDirect(alice, BOB, low.id);
	assert.deepEqual((await ranks.resolve(BOB)).ranks, []);
});

test('needs the matching permission', async () => {
	const helper = await ranks.create(await owner(), { name: 'Helper', level: 30, permissions: ['panel.access'] });
	await ranks.assignDirect(await owner(), BOB, helper.id);
	const bob = await ranks.resolve(BOB);
	await assert.rejects(async () => ranks.create(bob, { name: 'X', level: 1, permissions: [] }), ForbiddenError);
	await assert.rejects(ranks.assignDirect(bob, CAROL, helper.id), ForbiddenError);
});

test('changes are audited', async () => {
	const rank = await ranks.create(await owner(), { name: 'Modo', level: 20, permissions: ['panel.access'] });
	await ranks.update(await owner(), rank.id, { name: 'Modérateur' });
	await ranks.remove(await owner(), rank.id);
	const actions = (await audit.query()).map(e => e.action);
	assert.deepEqual(actions, ['ranks.delete', 'ranks.update', 'ranks.create']);
});

test('lists panel members with the origin of their ranks', async () => {
	const modo = await ranks.create(await owner(), { name: 'Modo', level: 20, permissions: ['panel.access'] });
	await ranks.assignDirect(await owner(), ALICE, modo.id);
	const members = await ranks.listDirectAssignments();
	assert.deepEqual(members.map(m => [m.discordId, m.rankId]), [[ALICE, modo.id]]);
});

test('@everyone cannot grant a rank', async () => {
	const rank = await ranks.create(await owner(), { name: 'Modo', level: 20, permissions: ['panel.access'] });
	await assert.rejects(async () => ranks.setRoleLinks(ranks.system, rank.id, [MAIN]), ValidationError);
});

test('linking or assigning a rank cannot hand out permissions you do not hold', async () => {
	const { alice } = await setupAdmin();
	const powerful = await ranks.create(await owner(), { name: 'Technique', level: 10, permissions: ['versions.install'] });
	await assert.rejects(async () => ranks.setRoleLinks(alice, powerful.id, ['role-membre']), ForbiddenError);
	await assert.rejects(ranks.assignDirect(alice, BOB, powerful.id), ForbiddenError);
	const harmless = await ranks.create(alice, { name: 'Helper', level: 10, permissions: ['audit.view'] });
	await ranks.setRoleLinks(alice, harmless.id, ['role-helper']);
	await ranks.assignDirect(alice, BOB, harmless.id);
});

test('a rank with every permission also gets those of an update', async () => {
	const full = await ranks.create(await owner(), { name: 'Full', level: 60, permissions: ['panel.access'], allPermissions: true });
	const above = await ranks.create(await owner(), { name: 'Chef', level: 70, inherit: true });
	await ranks.assignDirect(await owner(), ALICE, full.id);
	await ranks.assignDirect(await owner(), BOB, above.id);
	assert.ok(listPermissions().every(p => full.permissions.includes(p.key)));
	definePermission('future.feature', { label: 'Une nouveauté', category: 'Test' });
	ranks.invalidate();
	assert.ok((await ranks.resolve(ALICE)).can('future.feature'));
	assert.ok((await ranks.resolve(BOB)).can('future.feature'), 'inherited by the rank above');
	assert.ok((await ranks.list()).find(r => r.id === full.id).permissions.includes('future.feature'));

	// Renaming changes nothing else; the option going off brings back the list kept underneath
	await ranks.update(await owner(), full.id, { name: 'Full Access' });
	assert.ok((await ranks.get(full.id)).allPermissions);
	const off = await ranks.update(await owner(), full.id, { allPermissions: false });
	assert.deepEqual([off.allPermissions, off.permissions], [false, ['panel.access']]);
	assert.equal((await ranks.resolve(ALICE)).can('future.feature'), false);
});

test('only someone with every permission gives them all', async () => {
	const manager = await ranks.create(await owner(), { name: 'Manager', level: 50, permissions: ['panel.access', 'ranks.manage'] });
	await ranks.assignDirect(await owner(), ALICE, manager.id);
	const alice = await ranks.resolve(ALICE);
	await assert.rejects(ranks.create(alice, { name: 'Triche', level: 10, allPermissions: true }), ForbiddenError);
	const low = await ranks.create(alice, { name: 'Petit', level: 10, permissions: ['panel.access'] });
	await assert.rejects(ranks.update(alice, low.id, { allPermissions: true }), ForbiddenError);
	const full = await ranks.create(await owner(), { name: 'Full', level: 20, allPermissions: true });
	await assert.rejects(ranks.update(alice, full.id, { allPermissions: false }), ForbiddenError);
	await assert.rejects(ranks.assignDirect(alice, BOB, full.id), ForbiddenError);
});
