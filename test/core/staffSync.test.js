import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withNetwork, ALICE, BOB, MAIN, OTHER } from '../helpers.js';
import { ForbiddenError, ValidationError } from '../../src/core/errors.js';
import { roleArrangement } from '../../src/core/staffSync.js';

const MODO_MAIN = '800000000000000001';
const MODO_OTHER = '810000000000000001';
const HELPER_OTHER = '810000000000000002';

async function setup() {
	const ctx = await withNetwork();
	await ctx.core.settings.set('staffSync.orderRoles', true);
	const { core, owner, executor } = ctx;
	await core.network.activate(owner, OTHER);
	executor.roles.set(OTHER, [
		{ id: MODO_OTHER, name: 'Modo', editable: true },
		{ id: HELPER_OTHER, name: 'Helper', editable: true },
		{ id: '810000000000000009', name: 'Admin', editable: false },
	]);
	const modo = await core.ranks.create(owner, { name: 'Modo', level: 40, permissions: [] });
	await core.ranks.setRoleLinks(owner, modo.id, [MODO_MAIN]);
	await core.staffSync.setLinks(owner, modo.id, OTHER, [MODO_OTHER]);
	executor.calls.length = 0;
	return { ...ctx, modo };
}

test('a rank holder gets the linked role on the other servers, and loses it with the rank', async () => {
	const { core, executor } = await setup();
	executor.memberRoles.set(`${MAIN}:${ALICE}`, [MODO_MAIN]);
	executor.memberRoles.set(`${OTHER}:${ALICE}`, []);

	await core.staffSync.syncUser(ALICE);
	assert.deepEqual(executor.memberRoles.get(`${OTHER}:${ALICE}`), [MODO_OTHER]);

	executor.memberRoles.set(`${MAIN}:${ALICE}`, []);
	core.ranks.invalidate(ALICE);
	await core.staffSync.syncUser(ALICE);
	assert.deepEqual(executor.memberRoles.get(`${OTHER}:${ALICE}`), []);
	assert.equal((await core.audit.query({ action: 'staff_sync.member' })).length, 2);
});

test('roles not linked to a rank are never touched', async () => {
	const { core, executor } = await setup();
	executor.memberRoles.set(`${OTHER}:${BOB}`, ['820000000000000000', HELPER_OTHER]);
	await core.staffSync.syncMember(OTHER, BOB);
	assert.deepEqual(executor.memberRoles.get(`${OTHER}:${BOB}`), ['820000000000000000', HELPER_OTHER]);
	assert.equal(executor.calls.length, 0);
});

test('direct ranks count too; non-members are skipped', async () => {
	const { core, executor, owner, modo } = await setup();
	await core.ranks.assignDirect(owner, BOB, modo.id);
	executor.memberRoles.set(`${OTHER}:${BOB}`, []);
	await core.staffSync.syncUser(BOB);
	assert.deepEqual(executor.memberRoles.get(`${OTHER}:${BOB}`), [MODO_OTHER]);
	assert.equal(await core.staffSync.syncMember(OTHER, '399999999999999999'), null);
});

test('syncAll finds rank holders and stale role holders', async () => {
	const { core, executor } = await setup();
	executor.memberRoles.set(`${MAIN}:${ALICE}`, [MODO_MAIN]);
	executor.memberRoles.set(`${OTHER}:${ALICE}`, []);
	executor.memberRoles.set(`${OTHER}:${BOB}`, [MODO_OTHER]);
	const { changed } = await core.staffSync.syncAll();
	assert.equal(changed, 2);
	assert.deepEqual(executor.memberRoles.get(`${OTHER}:${ALICE}`), [MODO_OTHER]);
	assert.deepEqual(executor.memberRoles.get(`${OTHER}:${BOB}`), []);
});

test('links: roles above the bot, @everyone and unknown roles are refused', async () => {
	const { core, owner, modo } = await setup();
	await assert.rejects(core.staffSync.setLinks(owner, modo.id, OTHER, ['810000000000000009']), /au-dessus/);
	await assert.rejects(core.staffSync.setLinks(owner, modo.id, OTHER, [OTHER]), ValidationError);
	await assert.rejects(core.staffSync.setLinks(owner, modo.id, OTHER, ['899999999999999999']), ValidationError);
});

test('links need ranks.manage and a rank below your level', async () => {
	const { core, owner, modo } = await setup();
	const admin = await core.ranks.create(owner, { name: 'Admin', level: 40, permissions: ['ranks.manage'] });
	await core.ranks.assignDirect(owner, ALICE, admin.id);
	const alice = await core.ranks.resolve(ALICE);
	await assert.rejects(core.staffSync.setLinks(alice, modo.id, OTHER, [HELPER_OTHER]), ForbiddenError);
	const bob = await core.ranks.resolve(BOB);
	await assert.rejects(core.staffSync.setLinks(bob, modo.id, OTHER, [HELPER_OTHER]), ForbiddenError);
});

test('members: lookup across the network', async () => {
	const { core, executor } = await setup();
	executor.memberRoles.set(`${MAIN}:${ALICE}`, [MODO_MAIN]);
	executor.memberRoles.set(`${OTHER}:${ALICE}`, [MODO_OTHER]);
	const profile = await core.members.lookup(ALICE);
	assert.deepEqual(profile.ranks.map(r => r.name), ['Modo']);
	assert.equal(profile.guilds.length, 2);
	assert.equal(profile.guilds.find(g => g.id === OTHER).member.roles[0].linkedToRank, true);
	assert.equal(profile.sanctions.banned, false);
});

test('members: role changes are guarded', async () => {
	const { core, owner, executor } = await setup();
	executor.roles.set(OTHER, [
		{ id: MODO_OTHER, name: 'Modo', editable: true },
		{ id: HELPER_OTHER, name: 'Helper', editable: true },
		{ id: '810000000000000007', name: 'Admin', editable: true, dangerous: true },
	]);
	executor.memberRoles.set(`${OTHER}:${BOB}`, []);
	const manager = await core.ranks.create(owner, { name: 'Gérant', level: 50, permissions: ['members.manage'] });
	await core.ranks.assignDirect(owner, ALICE, manager.id);
	const alice = await core.ranks.resolve(ALICE);

	await core.members.addRole(alice, OTHER, BOB, HELPER_OTHER);
	assert.deepEqual(executor.memberRoles.get(`${OTHER}:${BOB}`), [HELPER_OTHER]);
	await assert.rejects(core.members.addRole(alice, OTHER, BOB, MODO_OTHER), /lié à un rang/);
	await assert.rejects(core.members.addRole(alice, OTHER, BOB, '810000000000000007'), ForbiddenError);
	await assert.rejects(core.members.addRole(alice, OTHER, ALICE, HELPER_OTHER), ForbiddenError);
	await core.members.addRole(owner, OTHER, BOB, '810000000000000007');
	await core.members.setNickname(alice, OTHER, BOB, 'Bobby');
	assert.equal((await core.audit.query({ action: 'members' })).length, 3);
});

test('only the owner can link a dangerous role to a rank', async () => {
	const { core, owner, modo, executor } = await setup();
	executor.roles.set(OTHER, [{ id: '810000000000000007', name: 'Admin', editable: true, dangerous: true }]);
	const manager = await core.ranks.create(owner, { name: 'Gérant', level: 80, permissions: ['ranks.manage'] });
	await core.ranks.assignDirect(owner, ALICE, manager.id);
	const alice = await core.ranks.resolve(ALICE);
	await assert.rejects(core.staffSync.setLinks(alice, modo.id, OTHER, ['810000000000000007']), ForbiddenError);
	await core.staffSync.setLinks(owner, modo.id, OTHER, ['810000000000000007']);
});

test('members: search by name across the network, exact names first, or by ID', async () => {
	const { core, executor } = await setup();
	executor.guildMembers.set(MAIN, [
		{ id: '300000000000000001', username: 'pedro_fan' },
		{ id: '300000000000000002', username: 'pedro', globalName: 'Pedro' },
	]);
	executor.guildMembers.set(OTHER, [
		{ id: '300000000000000002', username: 'pedro', nickname: 'Chef' },
		{ id: '300000000000000003', username: 'max' },
	]);
	const found = await core.members.search('Pedro');
	assert.deepEqual(found.map(m => m.id), ['300000000000000002', '300000000000000001']);
	assert.deepEqual(found[0].guilds, ['Main', 'Other']);
	assert.deepEqual((await core.members.search('@max')).map(m => m.id), ['300000000000000003']);
	assert.equal((await core.members.search('p')).length, 0, 'at least 2 characters');
	assert.equal((await core.members.search(ALICE))[0].id, ALICE, 'an ID still works');
	assert.deepEqual((await core.members.search('hef')).map(m => m.id), ['300000000000000002'], 'anywhere in a nickname');
	executor.guildMembers.set(OTHER, [{ id: '300000000000000004', username: 'x4', nickname: 'Hélène 𝓟𝓮𝓽𝓲𝓽' }]);
	assert.deepEqual((await core.members.search('helene petit')).map(m => m.id), ['300000000000000004'], 'accents and fancy letters');
});

test('members: the whole network by default, one entry per person, sorted and paginated; bots hidden', async () => {
	const { core, executor } = await setup();
	executor.guildMembers.set(MAIN, [
		{ id: '300000000000000001', username: 'zoe' },
		{ id: '300000000000000002', username: 'pedro', globalName: 'Pedro' },
		{ id: '300000000000000009', username: 'robot', bot: true },
	]);
	executor.guildMembers.set(OTHER, [
		{ id: '300000000000000002', username: 'pedro', nickname: 'Chef' },
		{ id: '300000000000000003', username: 'max' },
	]);
	const first = await core.members.directory({ limit: 2 });
	assert.deepEqual([first.total, first.nextOffset], [3, 2]);
	assert.deepEqual(first.items.map(m => m.id), ['300000000000000002', '300000000000000003'], 'Chef, max, then zoe');
	assert.deepEqual(first.items[0].guilds.map(g => g.name), ['Main', 'Other']);
	const second = await core.members.directory({ offset: 2, limit: 2 });
	assert.deepEqual([second.items.map(m => m.id), second.nextOffset], [['300000000000000001'], null]);
	assert.deepEqual((await core.members.directory({ q: 'edr' })).items.map(m => m.id), ['300000000000000002'], 'anywhere in the name');
	assert.equal((await core.members.directory({ guildId: OTHER })).total, 2);
	assert.equal((await core.members.directory({ bots: true })).total, 4);
});

test('same name: a staff role held on the main server is given on every server that has a role of that name', async () => {
	const ctx = await withNetwork();
	await ctx.core.settings.set('staffSync.orderRoles', true);
	const { core, owner, executor } = ctx;
	await core.network.activate(owner, OTHER);
	const FONDA_MAIN = '800000000000000005';
	const FONDA_OTHER = '810000000000000005';
	executor.roles.set(MAIN, [{ id: FONDA_MAIN, name: 'Fondateur', editable: true }]);
	executor.roles.set(OTHER, [{ id: FONDA_OTHER, name: 'fondateur', editable: true }, { id: '810000000000000006', name: 'Membre', editable: true }]);
	const fonda = await core.ranks.create(owner, { name: 'Fonda', level: 90, permissions: [] });
	await core.ranks.setRoleLinks(owner, fonda.id, [FONDA_MAIN]);
	executor.memberRoles.set(`${MAIN}:${ALICE}`, [FONDA_MAIN]);
	executor.memberRoles.set(`${OTHER}:${ALICE}`, []);
	executor.memberRoles.set(`${OTHER}:${BOB}`, [FONDA_OTHER, '810000000000000006']);

	// No link set on the other server: the name is enough
	const { changed } = await core.staffSync.syncAll();
	assert.equal(changed, 2);
	assert.deepEqual(executor.memberRoles.get(`${OTHER}:${ALICE}`), [FONDA_OTHER]);
	assert.deepEqual(executor.memberRoles.get(`${OTHER}:${BOB}`), ['810000000000000006']);

	// The chief of the network too, when they hold the role on the main server
	executor.memberRoles.set(`${MAIN}:${owner.id}`, [FONDA_MAIN]);
	executor.memberRoles.set(`${OTHER}:${owner.id}`, []);
	await core.staffSync.syncUser(owner.id);
	assert.deepEqual(executor.memberRoles.get(`${OTHER}:${owner.id}`), [FONDA_OTHER]);

	const overview = await core.staffSync.overview();
	assert.deepEqual(overview.find(g => g.id === OTHER).mirrored[fonda.id], [FONDA_OTHER]);
});

test('same name: never a role above the bot, nor one with admin rights when the main role has none, nor a rank without sync', async () => {
	const ctx = await withNetwork();
	await ctx.core.settings.set('staffSync.orderRoles', true);
	const { core, owner, executor } = ctx;
	await core.network.activate(owner, OTHER);
	executor.roles.set(MAIN, [{ id: '800000000000000005', name: 'Modo', editable: true }, { id: '800000000000000007', name: 'Helper', editable: true }, { id: '800000000000000008', name: 'Event', editable: true }]);
	executor.roles.set(OTHER, [
		{ id: '810000000000000005', name: 'Modo', editable: true, dangerous: true },
		{ id: '810000000000000007', name: 'Helper', editable: false },
		{ id: '810000000000000008', name: 'Event', editable: true },
	]);
	const modo = await core.ranks.create(owner, { name: 'Modo', level: 40, permissions: [] });
	await core.ranks.setRoleLinks(owner, modo.id, ['800000000000000005', '800000000000000007']);
	const event = await core.ranks.create(owner, { name: 'Event', level: 10, permissions: [], syncRoles: false });
	await core.ranks.setRoleLinks(owner, event.id, ['800000000000000008']);
	executor.memberRoles.set(`${MAIN}:${ALICE}`, ['800000000000000005', '800000000000000007', '800000000000000008']);
	executor.memberRoles.set(`${OTHER}:${ALICE}`, []);
	await core.staffSync.syncUser(ALICE);
	assert.deepEqual(executor.memberRoles.get(`${OTHER}:${ALICE}`), []);
});

test('a sync of the whole network reads each server once, without fetching members one by one', async () => {
	const { core, executor } = await setup();
	executor.memberRoles.set(`${MAIN}:${ALICE}`, [MODO_MAIN]);
	executor.memberRoles.set(`${OTHER}:${ALICE}`, [MODO_OTHER]);
	// BOB holds the rank on the main server but is not on the other one
	executor.memberRoles.set(`${MAIN}:${BOB}`, [MODO_MAIN]);
	const snapshots = [];
	const snapshot = executor.memberRoleSnapshot.bind(executor);
	executor.memberRoleSnapshot = async (guildId, options) => {
		snapshots.push(guildId);
		return await snapshot(guildId, options);
	};
	executor.roleReads.length = 0;

	const { changed } = await core.staffSync.syncAll();
	assert.equal(changed, 0, 'already in sync');
	assert.deepEqual(snapshots, [MAIN, OTHER]);
	assert.deepEqual(executor.roleReads.filter(([guildId]) => guildId === OTHER), [], 'nobody is looked up one by one on a server');
	assert.deepEqual(executor.calls.filter(([kind]) => kind === 'addRole' || kind === 'removeRole'), []);
});

test('only what a change concerns is redone', async () => {
	const { core, executor, owner, modo } = await setup();
	// What the setup itself asked for (new rank, new links) is done first
	await core.staffSync.flush();
	executor.memberRoles.set(`${MAIN}:${ALICE}`, [MODO_MAIN]);
	executor.memberRoles.set(`${OTHER}:${ALICE}`, []);
	executor.memberRoles.set(`${OTHER}:${BOB}`, []);
	const reads = [];
	const snapshot = executor.memberRoleSnapshot.bind(executor);
	executor.memberRoleSnapshot = async (guildId, options) => {
		reads.push(guildId);
		return await snapshot(guildId, options);
	};

	// A rank given to one person: that person, no server read as a whole
	await core.ranks.assignDirect(owner, BOB, modo.id);
	await core.staffSync.flush();
	assert.deepEqual(executor.memberRoles.get(`${OTHER}:${BOB}`), [MODO_OTHER]);
	assert.deepEqual(executor.memberRoles.get(`${OTHER}:${ALICE}`), [], 'the others wait for their own change');
	assert.deepEqual(reads, []);

	// The links of one server: that server
	await core.staffSync.setLinks(owner, modo.id, OTHER, [MODO_OTHER]);
	await core.staffSync.flush();
	assert.deepEqual(executor.memberRoles.get(`${OTHER}:${ALICE}`), [MODO_OTHER]);
	assert.ok(reads.includes(OTHER));

	// Nothing waiting: nothing done
	reads.length = 0;
	await core.staffSync.flush();
	assert.deepEqual(reads, []);
});

test('role events: a moved role only checks the order, a renamed one redoes its server', async () => {
	const { core, executor } = await setup();
	await core.staffSync.flush();
	executor.memberRoles.set(`${MAIN}:${ALICE}`, [MODO_MAIN]);
	executor.memberRoles.set(`${OTHER}:${ALICE}`, []);
	const reads = [];
	const snapshot = executor.memberRoleSnapshot.bind(executor);
	executor.memberRoleSnapshot = async (guildId, options) => {
		reads.push(guildId);
		return await snapshot(guildId, options);
	};

	// A role moved by hand on a satellite: only the order of that server is checked, members are left alone
	await core.staffSync.roleChanged(OTHER, { moved: true });
	await core.staffSync.flush();
	assert.deepEqual(reads, []);
	assert.deepEqual(executor.memberRoles.get(`${OTHER}:${ALICE}`), []);

	await core.staffSync.roleChanged(OTHER, { renamed: true });
	await core.staffSync.flush();
	assert.deepEqual(executor.memberRoles.get(`${OTHER}:${ALICE}`), [MODO_OTHER]);

	// A server outside the network is ignored
	reads.length = 0;
	await core.staffSync.roleChanged('399999999999999999', { renamed: true });
	await core.staffSync.flush();
	assert.deepEqual(reads, []);
});

test('the list of ranks, read in one go, says the same as each rank read alone', async () => {
	const { core, owner, modo } = await setup();
	const helper = await core.ranks.create(owner, { name: 'Helper', level: 10, permissions: ['panel.access'] });
	await core.ranks.create(owner, { name: 'Admin', level: 80, permissions: ['ranks.view'], inherit: true });
	await core.ranks.setRoleLinks(owner, helper.id, ['800000000000000009']);

	const list = await core.ranks.list();
	assert.deepEqual(list.map(r => r.name), ['Admin', 'Modo', 'Helper'], 'from the highest level down');
	const sorted = rank => ({ ...rank, roles: [...rank.roles].sort((a, b) => a.roleId.localeCompare(b.roleId)) });
	for (const rank of list) assert.deepEqual(sorted(rank), sorted(await core.ranks.get(rank.id)));
	assert.deepEqual(list[0].inherited, [{ permission: 'panel.access', from: 'Helper' }]);
	assert.deepEqual(list.find(r => r.id === modo.id).roles.map(r => r.roleId).sort(), [MODO_MAIN, MODO_OTHER]);

	// Asked many times at once (a page listing every server): one read is shared, and nobody can spoil it for the others
	const many = await Promise.all(Array.from({ length: 40 }, () => core.ranks.list()));
	many[0][0].permissions.push('changed.by.a.caller');
	assert.deepEqual(many[1], list);
	assert.deepEqual(await core.ranks.list(), list);
});

test('role order: the reason of a refusal is told before asking Discord', async () => {
	const { core, executor } = await setup();
	await core.staffSync.flush();
	const moves = [];
	executor.listRolePositions = async () => [{ id: MODO_OTHER, name: 'Modo', position: 1, belowBot: true }, { id: HELPER_OTHER, name: 'Helper', position: 2, belowBot: true }];
	executor.moveRoles = async guildId => void moves.push(guildId);

	executor.botRoleInfo = async () => ({ manageRoles: false, rawPosition: 30 });
	assert.match((await core.staffSync.syncAll()).order[0].error, /Gérer les rôles/);
	// Enough permission, but Discord stores the bot's role at number 2: no room under it for two ordered roles
	executor.botRoleInfo = async () => ({ manageRoles: true, rawPosition: 2 });
	assert.match((await core.staffSync.syncAll()).order[0].error, /trop bas pour Discord \(numéro 2/);
	assert.deepEqual(moves, [], 'Discord is not asked for what it would refuse');

	executor.botRoleInfo = async () => ({ manageRoles: true, rawPosition: 3 });
	const { order } = await core.staffSync.syncAll();
	assert.deepEqual([order[0].moved, order[0].error], [true, undefined]);
	assert.deepEqual(moves, [OTHER]);
});

test('a server where the role order is refused is left alone by the automatic syncs for a while', async () => {
	const { core, executor } = await setup();
	const moves = [];
	executor.listRolePositions = async () => [{ id: MODO_OTHER, name: 'Modo', position: 1, belowBot: true }, { id: HELPER_OTHER, name: 'Helper', position: 2, belowBot: true }];
	executor.moveRoles = async (guildId) => {
		moves.push(guildId);
		throw new Error('Missing Permissions');
	};
	await core.staffSync.flush();
	moves.length = 0;

	// From the panel the answer is always asked again, so the person sees the error
	assert.equal((await core.staffSync.syncAll()).order[0].error, 'Missing Permissions');
	assert.equal((await core.staffSync.syncAll()).order[0].error, 'Missing Permissions');
	assert.equal(moves.length, 2);

	// On their own, the syncs do not insist
	core.staffSync.schedule({ all: true });
	await core.staffSync.flush();
	core.staffSync.schedule({ guilds: [OTHER] });
	await core.staffSync.flush();
	assert.equal(moves.length, 2);
});

test('role order: the roles of a rank placed by hand stay where they are, the others are ordered around them', async () => {
	// From the lowest to the highest; network roles "a" above "b"
	const all = ['own', 'a', 'free', 'own2', 'b'].map((id, i) => ({ id, position: i + 1, belowBot: true }));
	assert.deepEqual(roleArrangement(all, ['a', 'b', 'free']).map(p => p.role), ['own', 'own2', 'free', 'b', 'a']);
	assert.deepEqual(roleArrangement(all, ['a', 'b'], ['free']), [{ role: 'own', position: 1 }, { role: 'own2', position: 2 }, { role: 'b', position: 4 }, { role: 'a', position: 5 }]);
	assert.deepEqual(roleArrangement(all.filter(r => r.id !== 'own2' && r.id !== 'a'), ['b'], ['free']), [], 'nothing to move around a free role');

	const { core, executor, owner } = await setup();
	const OWN = '810000000000000005';
	const helper = await core.ranks.create(owner, { name: 'Helper', level: 10, permissions: [], freeOrder: true });
	assert.equal(helper.freeOrder, true);
	await core.ranks.setRoleLinks(owner, helper.id, ['800000000000000009']);
	await core.staffSync.setLinks(owner, helper.id, OTHER, [HELPER_OTHER]);
	// Highest first: the free role on top, a role of the server above the network role
	executor.roles.set(OTHER, [{ id: HELPER_OTHER, name: 'Helper', editable: true }, { id: OWN, name: 'Membre', editable: true }, { id: MODO_OTHER, name: 'Modo', editable: true }]);
	executor.roleMoves.length = 0;
	await core.staffSync.syncAll();
	assert.deepEqual(executor.roles.get(OTHER).map(r => r.id), [HELPER_OTHER, MODO_OTHER, OWN]);
	assert.ok(executor.roleMoves.every(m => m.positions.every(p => p.role !== HELPER_OTHER)), 'the free role is never moved');

	// Placed elsewhere by hand: left there
	executor.roles.set(OTHER, [{ id: MODO_OTHER, name: 'Modo', editable: true }, { id: OWN, name: 'Membre', editable: true }, { id: HELPER_OTHER, name: 'Helper', editable: true }]);
	executor.roleMoves.length = 0;
	await core.staffSync.syncAll();
	assert.deepEqual(executor.roleMoves, []);

	// Back to an ordered rank: it joins the network roles on top
	assert.equal((await core.ranks.update(owner, helper.id, { freeOrder: false })).freeOrder, false);
	await core.staffSync.syncAll();
	assert.equal(executor.roles.get(OTHER).at(-1).id, OWN);
});
