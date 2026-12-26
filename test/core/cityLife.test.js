import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withNetwork, ALICE, BOB, MAIN, OTHER } from '../helpers.js';
import { createCityLife, DEFAULT_AWAY_TEXT } from '../../src/core/cityLife.js';
import { createFivemMirror } from '../../src/core/fivem/mirror.js';
import { ForbiddenError, ValidationError } from '../../src/core/errors.js';
import { awayPayload } from '../../src/bot/cityLifeUi.js';

const CHANNEL = '610000000000000401';
const TICKETS = '610000000000000402';
const CONSENT = '800000000000000501';
const PING = '800000000000000502';
const ADMIN = '800000000000000503';
const CARL = '100000000000000004';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// Noon in Paris, a few days ago at most: the SQL also compares sessions with the real clock
const NOON = (() => {
	const date = new Date();
	date.setUTCHours(11, 0, 0, 0);
	return date.getTime() - (date.getTime() > Date.now() ? DAY : 0);
})();

const role = (id, name, extra = {}) => ({ id, name, color: '#000000', editable: true, dangerous: false, position: 1, ...extra });

async function seed(mirror, { sessions, bans = [], users }) {
	const tables = {
		users: { pk: ['userid'], cols: [['userid', 'int'], ['license', 'varchar'], ['license2', 'varchar'], ['discord', 'varchar']], rows: users },
		bl_mc_sessions: { pk: ['id'], cols: [['id', 'int'], ['user_id', 'int'], ['joined_at', 'datetime'], ['left_at', 'datetime']], rows: sessions },
		bans: { pk: ['id'], cols: [['id', 'int'], ['license', 'varchar'], ['discord', 'varchar'], ['expire', 'int']], rows: bans },
	};
	const out = await mirror.apply({ tables: Object.entries(tables).map(([name, t]) => {
		const fields = t.cols.map(c => c[0]);
		return {
			name, mode: 'hash', schemaHash: name, from: null,
			schema: { pk: t.pk, columns: t.cols.map(([n, type]) => ({ name: n, type, columnType: type })) },
			fields, rows: t.rows.map(r => fields.map(f => r[f] ?? null)),
		};
	}) });
	for (const [name, result] of Object.entries(out.tables)) assert.ok(result.ok, `${name}: ${JSON.stringify(result)}`);
}

const user = (userid, discordId) => ({ userid, license: `license:${userid}`, license2: null, discord: `discord:${discordId}` });
const session = (id, userId, daysAgo) => ({ id, user_id: userId, joined_at: NOON - daysAgo * DAY - HOUR, left_at: NOON - daysAgo * DAY });

async function setup({ sessions = [session(1, 1, 20)], bans = [], users = [user(1, ALICE)] } = {}) {
	const ctx = await withNetwork();
	const { core, executor, db } = ctx;
	executor.roles.set(MAIN, [role(CONSENT, 'Un petit message'), role(PING, 'Affluence'), role(ADMIN, 'Admin', { dangerous: true })]);
	executor.channels.set(CHANNEL, { guildId: MAIN, name: 'annonces' });
	executor.channels.set(TICKETS, { guildId: MAIN, name: 'tickets' });
	executor.memberRoles.set(`${MAIN}:${ALICE}`, [CONSENT]);
	executor.awayDMs = [];
	const failing = new Set();
	executor.sendAwayDM = async (userId, payload, id) => {
		if (failing.has(userId)) throw new Error('DMs closed');
		executor.awayDMs.push({ userId, payload, id });
	};
	const silent = { info: () => undefined, warn: () => undefined, error: () => undefined };
	const mirror = createFivemMirror({ db, logger: silent });
	await seed(mirror, { sessions, bans, users });
	const game = { fivem: 0, fivemMax: 128 };
	const clock = { at: NOON };
	const banned = new Set();
	const away = new Set();
	const cityLife = createCityLife({
		db, settings: core.settings, network: core.network, audit: core.audit, executor, members: core.members, mirror,
		sanctions: { isBanned: async id => banned.has(id) },
		absences: { activeFor: async id => (away.has(id) ? { id: 1 } : null) },
		fivem: { variables: async () => ({ ...game }) },
		variables: core.variables, logger: silent, now: () => clock.at,
	});
	const config = (patch = {}) => ({
		crowd: { enabled: false, threshold: 50, targets: [{ guildId: MAIN, channelId: CHANNEL, roleId: PING }], ...patch.crowd },
		away: { enabled: false, guildId: MAIN, roleId: CONSENT, days: 14, ticketChannelId: TICKETS, ...patch.away },
	});
	return { ...ctx, cityLife, game, clock, banned, away, failing, config };
}

test('city life: everything is off by default', async () => {
	const { cityLife, owner, game, executor } = await setup();
	const config = await cityLife.view(owner);
	assert.equal(config.crowd.enabled, false);
	assert.equal(config.away.enabled, false);
	assert.equal(config.away.payload.content, DEFAULT_AWAY_TEXT);
	game.fivem = 100;
	assert.deepEqual(await cityLife.tick(), { crowd: false, away: 0 });
	assert.equal(executor.messages.length + executor.awayDMs.length, 0);
});

test('city life: announces at the threshold, then waits to be armed again and for the cooldown', async () => {
	const { cityLife, owner, game, clock, executor, config } = await setup();
	await cityLife.save(owner, config({ crowd: { enabled: true, fromHour: 0, toHour: 24 } }));
	game.fivem = 49;
	await cityLife.tick();
	assert.equal(executor.messages.length, 0);
	game.fivem = 52;
	await Promise.all([cityLife.tick(), cityLife.tick()]);
	assert.equal(executor.messages.length, 1);
	assert.ok(executor.messages[0].payload.content.startsWith(`<@&${PING}> `));
	assert.match(executor.messages[0].payload.content, /\*\*52\*\*/);
	assert.deepEqual(executor.messages[0].mentionRoleIds, [PING]);
	// Above 80 %: not armed again, even after the cooldown
	clock.at += 7 * HOUR;
	game.fivem = 41;
	await cityLife.tick();
	game.fivem = 60;
	await cityLife.tick();
	assert.equal(executor.messages.length, 1);
	game.fivem = 10;
	await cityLife.tick();
	game.fivem = 60;
	await cityLife.tick();
	assert.equal(executor.messages.length, 2);
	assert.equal(executor.deleted.length, 1, 'the previous announcement is removed');
	// Armed again but still in the cooldown
	game.fivem = 10;
	await cityLife.tick();
	game.fivem = 60;
	clock.at += HOUR;
	await cityLife.tick();
	assert.equal(executor.messages.length, 2);
});

test('city life: allowed hours may cross midnight, and no reading does nothing', async () => {
	const { cityLife, owner, game, executor, config } = await setup();
	await cityLife.save(owner, config({ crowd: { enabled: true, fromHour: 20, toHour: 2 } }));
	game.fivem = 60;
	await cityLife.tick();
	assert.equal(executor.messages.length, 0, 'noon is outside 20 h - 2 h');
	await cityLife.save(owner, config({ crowd: { enabled: true, fromHour: 10, toHour: 2 } }));
	game.fivemMax = 0;
	await cityLife.tick();
	assert.equal(executor.messages.length, 0);
	game.fivemMax = 128;
	await cityLife.tick();
	assert.equal(executor.messages.length, 1);
});

test('city life: one message per absence, only to consenting absentees', async () => {
	const { cityLife, owner, clock, executor, config } = await setup({
		users: [user(1, ALICE), user(2, BOB), user(3, CARL)],
		// Alice: 20 days. Bob: no consent role. Carl: played yesterday.
		sessions: [session(1, 1, 20), session(2, 2, 20), session(3, 3, 1)],
	});
	executor.memberRoles.set(`${MAIN}:${BOB}`, []);
	executor.memberRoles.set(`${MAIN}:${CARL}`, [CONSENT]);
	await cityLife.save(owner, config({ away: { enabled: true } }));
	assert.equal((await cityLife.tick()).away, 1);
	assert.deepEqual(executor.awayDMs.map(d => d.userId), [ALICE]);
	assert.ok(executor.awayDMs[0].payload.content.startsWith(`Salut <@${ALICE}>`));
	clock.at += 2 * DAY;
	assert.equal((await cityLife.tick()).away, 0, 'never a reminder');
});

test('city life: banned, declared absent, too old, in game or at night: nothing is sent', async () => {
	const ctx = await setup({ bans: [{ id: 1, license: 'license:1', discord: null, expire: 0 }] });
	await ctx.cityLife.save(ctx.owner, ctx.config({ away: { enabled: true } }));
	assert.equal((await ctx.cityLife.tick()).away, 0, 'banned in game');

	const other = await setup();
	await other.cityLife.save(other.owner, other.config({ away: { enabled: true } }));
	other.banned.add(ALICE);
	assert.equal((await other.cityLife.tick()).away, 0, 'banned on Discord');
	other.banned.clear();
	other.away.add(ALICE);
	assert.equal((await other.cityLife.tick()).away, 0, 'declared absence');
	other.away.clear();
	other.clock.at = NOON + 11 * HOUR;
	assert.equal((await other.cityLife.tick()).away, 0, '23 h in Paris');

	const old = await setup({ sessions: [session(1, 1, 60)] });
	await old.cityLife.save(old.owner, old.config({ away: { enabled: true } }));
	assert.equal((await old.cityLife.tick()).away, 0, 'gone for too long');

	const playing = await setup({ sessions: [session(1, 1, 20), { id: 2, user_id: 1, joined_at: Date.now() - HOUR, left_at: null }] });
	await playing.cityLife.save(playing.owner, playing.config({ away: { enabled: true } }));
	assert.equal((await playing.cityLife.tick()).away, 0, 'in game');
});

test('city life: a refused private message is kept as failed, without retry', async () => {
	const { cityLife, owner, failing, executor, config } = await setup();
	await cityLife.save(owner, config({ away: { enabled: true } }));
	failing.add(ALICE);
	await cityLife.tick();
	failing.clear();
	await cityLife.tick();
	assert.equal(executor.awayDMs.length, 0);
	const overview = await cityLife.overview(owner);
	assert.equal(overview.counts.failed, 1);
	assert.equal(overview.holders, 1);
});

test('city life: answers and stop belong to the receiver; test messages change nothing', async () => {
	const { cityLife, owner, executor, config } = await setup();
	await cityLife.save(owner, config({ away: { enabled: true } }));
	await cityLife.tick();
	const [{ id }] = executor.awayDMs;
	await assert.rejects(cityLife.answer(id, BOB, 'bug'), ForbiddenError);
	await assert.rejects(cityLife.answer(id, ALICE, 'nope'), ValidationError);
	assert.equal((await cityLife.answer(id, ALICE, 'time')).url, null);
	assert.equal((await cityLife.answer(id, ALICE, 'someone')).url, `https://discord.com/channels/${MAIN}/${TICKETS}`);
	assert.equal((await cityLife.overview(owner)).counts.answers.someone, 1);
	await cityLife.stop(0, ALICE);
	await cityLife.answer(0, ALICE, 'bug');
	assert.deepEqual(executor.memberRoles.get(`${MAIN}:${ALICE}`), [CONSENT]);
	await assert.rejects(cityLife.stop(id, BOB), ForbiddenError);
	await cityLife.stop(id, ALICE);
	assert.deepEqual(executor.memberRoles.get(`${MAIN}:${ALICE}`), []);
});

test('city life: permissions, dangerous roles and tests', async () => {
	const { cityLife, owner, executor, config } = await setup();
	const nobody = { id: BOB, can: () => false };
	await assert.rejects(cityLife.overview(nobody), ForbiddenError);
	await assert.rejects(cityLife.save(nobody, config()), ForbiddenError);
	await assert.rejects(cityLife.test(nobody, 'away'), ForbiddenError);
	await assert.rejects(cityLife.save(owner, config({ away: { enabled: true, roleId: ADMIN } })));
	await assert.rejects(cityLife.save(owner, config({ crowd: { enabled: true, targets: [{ guildId: OTHER, channelId: CHANNEL }] } })), ValidationError);
	await cityLife.save(owner, config());
	await cityLife.test(owner, 'crowd');
	assert.equal(executor.messages[0].mentionRoleIds, undefined);
	assert.ok(!executor.messages[0].payload.content.includes('<@&'));
	await cityLife.test(owner, 'away');
	assert.equal(executor.awayDMs[0].userId, owner.id);
	assert.equal(executor.awayDMs[0].id, 0);
});

test('city life: the private message carries its buttons', () => {
	const message = awayPayload({ content: 'Salut', embed: { enabled: false } }, 7);
	const ids = message.components.flatMap(row => row.toJSON().components.map(c => c.custom_id));
	assert.deepEqual(ids, ['cb:a:7:time', 'cb:a:7:bug', 'cb:a:7:bored', 'cb:a:7:someone', 'cb:stop:7']);
});
