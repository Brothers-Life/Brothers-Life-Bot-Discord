import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withNetwork, ALICE, BOB, MAIN } from '../helpers.js';
import { ForbiddenError, ValidationError } from '../../src/core/errors.js';
import { createInvites, judgeJoin, normalizeInviteConfig, rankInviters } from '../../src/core/invites.js';

const CHANNEL = '610000000000000001';
const BOT = '500000000000000001';
const U1 = '300000000000000001';
const U2 = '300000000000000002';
const U3 = '300000000000000003';
const U4 = '300000000000000004';
const DAY = 86_400_000;
const START = Date.UTC(2026, 10, 15, 12);
// A Discord account created at that moment
const accountFrom = at => String(BigInt(at - 1420070400000) << 22n);

async function setup(config = {}) {
	let clock = START;
	const played = {};
	const ctx = await withNetwork();
	const { core, executor, owner } = ctx;
	executor.channels.set(CHANNEL, { guildId: MAIN, name: 'annonces' });
	const notified = [];
	const invites = createInvites({
		db: core.db, network: core.network, audit: core.audit, executor, settings: core.settings, logger: { warn: () => undefined },
		playSeconds: async ids => Object.fromEntries(ids.filter(id => played[id]).map(id => [id, played[id]])),
		notify: async n => notified.push(n),
		now: () => clock,
	});
	await invites.saveConfig(owner, MAIN, { enabled: true, announceChannelId: CHANNEL, ...config });
	const join = (userId, inviterId, extra = {}) => invites.recordJoin({ guildId: MAIN, userId, inviterId, code: 'abc', ...extra });
	const scores = async (kind = 'all') => Object.fromEntries((await invites.board(MAIN, kind)).entries.map(e => [e.userId, e.count]));
	return { ...ctx, invites, join, scores, played, notified, advance: (ms) => { clock += ms; }, at: () => clock };
}

test('règles : chaque raison de refus', () => {
	const rules = normalizeInviteConfig({ rules: { minStayHours: 2 } }).rules;
	const base = { userId: U1, inviterId: ALICE, bot: false, rejoin: false, joinedAt: START, leftAt: null };
	const at = START + DAY;
	assert.equal(judgeJoin(base, rules, at), null);
	assert.equal(judgeJoin({ ...base, inviterId: null }, rules, at), 'unknown');
	assert.equal(judgeJoin({ ...base, inviterId: U1 }, rules, at), 'self');
	assert.equal(judgeJoin({ ...base, bot: true }, rules, at), 'bot');
	assert.equal(judgeJoin({ ...base, rejoin: true }, rules, at), 'rejoin');
	assert.equal(judgeJoin({ ...base, userId: accountFrom(START - DAY) }, rules, at), 'young');
	assert.equal(judgeJoin({ ...base, leftAt: START + 1000 }, rules, at), 'left');
	assert.equal(judgeJoin(base, rules, START + 3600_000), 'pending');
	assert.equal(judgeJoin({ ...base, leftAt: START + 1000 }, { ...rules, mustStay: false }, at), 'short');
	// A departure after the end of a period does not change its result
	assert.equal(judgeJoin({ ...base, leftAt: at + 1000 }, rules, at), null);
});

test('classement : un point par invité différent, égalité au premier arrivé au score, exclus retirés', () => {
	const rules = normalizeInviteConfig({}).rules;
	const j = (userId, inviterId, joinedAt) => ({ userId, inviterId, bot: false, rejoin: false, joinedAt, leftAt: null });
	const entries = rankInviters([j(U1, ALICE, START + 10), j(U1, ALICE, START + 20), j(U2, BOB, START + 5), j(U3, null, START + 1), j(U4, BOT, START + 2)], rules, START + 1000, new Set([BOT]), new Set([U2]));
	assert.deepEqual(entries.map(e => [e.userId, e.count, e.rank]), [[BOB, 2, 1], [ALICE, 1, 2]]);
	assert.equal(entries[0].doubled, 1);
});

test('lien perso : refusé si désactivé, le même lien est redonné, l’arrivée va au propriétaire du lien', async () => {
	const { invites, owner, scores } = await setup();
	const first = await invites.createLink(MAIN, ALICE);
	assert.equal(first.created, true);
	assert.match(first.url, /^https:\/\/discord\.gg\//);
	assert.equal((await invites.createLink(MAIN, ALICE)).code, first.code);
	assert.equal(await invites.ownerOf(MAIN, first.code), ALICE);

	// Discord names the bot as the inviter of a link it created
	await invites.recordJoin({ guildId: MAIN, userId: U1, code: first.code, inviterId: BOT });
	assert.deepEqual(await scores(), { [ALICE]: 1 });

	await invites.saveConfig(owner, MAIN, { enabled: false });
	await assert.rejects(invites.createLink(MAIN, BOB), ValidationError);
});

test('départ, retour, compte récent et auto-invitation ne comptent pas', async () => {
	const { invites, join, scores, advance, at } = await setup();
	await join(U1, ALICE);
	await join(U2, ALICE);
	await join(accountFrom(at() - DAY), ALICE);
	await join(ALICE, ALICE);
	assert.equal((await scores())[ALICE], 2);

	advance(1000);
	await invites.recordLeave(MAIN, U2);
	assert.equal((await scores())[ALICE], 1);
	// Coming back with another link gives nobody a point
	await join(U2, BOB);
	assert.deepEqual(await scores(), { [ALICE]: 1, [BOB]: 0 });

	const list = await invites.invitees(MAIN, ALICE);
	assert.deepEqual(list.map(j => j.reason).sort(), ['left', 'self', 'young', null].sort());
	const me = await invites.member(MAIN, ALICE);
	assert.equal(me.boards.all.count, 1);
	assert.equal(me.boards.all.rank, 1);
	assert.equal(me.boards.contest, null);
});

test('règles réglables : les départs comptent si la règle est coupée, les rôles exclus sortent du classement', async () => {
	const { invites, owner, executor, join, scores } = await setup({ rules: { mustStay: false } });
	await join(U1, ALICE);
	await invites.recordLeave(MAIN, U1);
	assert.deepEqual(await scores(), { [ALICE]: 1 });

	executor.memberRoles.set(`${MAIN}:${ALICE}`, ['800000000000000001']);
	await invites.saveConfig(owner, MAIN, { enabled: true, rules: { mustStay: false }, excludedRoleIds: ['800000000000000001'] });
	assert.deepEqual(await scores(), {});
});

test('bonus de jeu : un invité qui a assez joué sur le serveur vaut deux points', async () => {
	const { join, scores, played, invites } = await setup({ rules: { playBonus: { enabled: true, minutes: 30 } } });
	await join(U1, ALICE);
	await join(U2, ALICE);
	await join(U3, BOB);
	played[U1] = 30 * 60;
	played[U3] = 29 * 60;
	assert.deepEqual(await scores(), { [ALICE]: 3, [BOB]: 1 });
	const list = await invites.invitees(MAIN, ALICE);
	assert.deepEqual(list.map(j => [j.userId, j.doubled]).sort(), [[U1, true], [U2, false]]);
});

test('remise à zéro : le classement permanent repart, le mois garde ses points', async () => {
	const { invites, owner, join, scores, advance } = await setup();
	await join(U1, ALICE);
	advance(1000);
	await invites.reset(owner, MAIN);
	advance(1000);
	await join(U2, BOB);
	assert.deepEqual(await scores('all'), { [BOB]: 1 });
	assert.deepEqual(await scores('month'), { [ALICE]: 1, [BOB]: 1 });
});

test('concours : seules ses arrivées comptent, gagnants annoncés une fois à la fin', async () => {
	const { invites, owner, executor, join, scores, advance, at, notified } = await setup();
	await join(U1, ALICE);
	advance(1000);
	const contest = await invites.createContest(owner, MAIN, { name: 'Noël', prize: 'Un véhicule', endsAt: at() + 7 * DAY, winnersCount: 1 });
	assert.equal(contest.state, 'running');
	// The start is announced in the channel of the settings
	assert.equal(executor.messages.length, 1);
	await assert.rejects(invites.createContest(owner, MAIN, { name: 'Autre', prize: 'Rien', endsAt: at() + DAY }), ValidationError);

	advance(1000);
	await join(U2, BOB);
	await join(U3, BOB);
	await join(U4, ALICE);
	assert.deepEqual(await scores('contest'), { [BOB]: 2, [ALICE]: 1 });

	advance(8 * DAY);
	await invites.tick();
	await invites.tick();
	const [ended] = await invites.contests(MAIN);
	assert.equal(ended.state, 'ended');
	assert.deepEqual(ended.results, [{ userId: BOB, count: 2 }, { userId: ALICE, count: 1 }]);
	const announce = executor.messages.at(-1);
	assert.equal(executor.messages.length, 2);
	assert.equal(announce.channelId, CHANNEL);
	assert.deepEqual(announce.mentionUserIds, [BOB]);
	assert.match(announce.payload.embed.description, /Un véhicule/);
	assert.equal(notified.length, 1);
	assert.equal(await invites.board(MAIN, 'contest'), null);
});

test('concours : fin anticipée, annulation, droits', async () => {
	const { invites, owner, core, executor, join, at } = await setup();
	const outsider = await core.ranks.resolve(BOB);
	await assert.rejects(invites.createContest(outsider, MAIN, { name: 'X', prize: 'Y', endsAt: at() + DAY }), ForbiddenError);
	await assert.rejects(invites.createContest(owner, MAIN, { name: 'X', prize: 'Y', endsAt: at() - 1 }), ValidationError);

	const planned = await invites.createContest(owner, MAIN, { name: 'Plus tard', prize: 'Lot', startsAt: at() + DAY, endsAt: at() + 2 * DAY });
	assert.equal(planned.state, 'scheduled');
	assert.equal(executor.messages.length, 0);
	await assert.rejects(invites.endContest(owner, planned.id), ValidationError);
	await invites.cancelContest(owner, planned.id);

	const contest = await invites.createContest(owner, MAIN, { name: 'Maintenant', prize: 'Lot', endsAt: at() + DAY });
	await join(U1, ALICE);
	const ended = await invites.endContest(owner, contest.id);
	assert.deepEqual(ended.results, [{ userId: ALICE, count: 1 }]);
	await assert.rejects(invites.endContest(owner, contest.id), ValidationError);
});

test('mois : les gagnants du mois écoulé sont annoncés le 1er, une seule fois', async () => {
	const { invites, executor, join, advance } = await setup({ monthly: { announce: true, winners: 1, prize: 'Un rôle VIP' } });
	await join(U1, ALICE);
	await invites.tick();
	assert.equal(executor.messages.length, 0);

	advance(20 * DAY);
	// Arrivals of the new month are not in the result of the previous one
	await join(U2, BOB);
	await join(U3, BOB);
	await invites.tick();
	await invites.tick();
	assert.equal(executor.messages.length, 1);
	assert.deepEqual(executor.messages[0].mentionUserIds, [ALICE]);
	const [month] = await invites.contests(MAIN);
	assert.equal(month.kind, 'month');
	assert.deepEqual(month.results, [{ userId: ALICE, count: 1 }]);
});

test('départs manqués : rattrapés seulement quand la liste des membres est complète', async () => {
	const { invites, executor, join, scores, advance } = await setup();
	await join(U1, ALICE);
	await join(U2, ALICE);
	executor.guildMembers.set(MAIN, [{ id: U1, username: 'u1' }]);
	// The fake server says 100 members: the list of one is partial, nobody is marked as gone
	advance(2 * 3600_000);
	await invites.tick();
	assert.equal((await scores())[ALICE], 2);

	executor.guildInfo.set(MAIN, { id: MAIN, name: 'Main', memberCount: 1 });
	advance(2 * 3600_000);
	await invites.tick();
	assert.equal((await scores())[ALICE], 1);
});
