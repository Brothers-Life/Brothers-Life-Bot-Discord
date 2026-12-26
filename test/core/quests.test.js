import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withNetwork, ALICE, BOB, MAIN } from '../helpers.js';
import { createQuests, drawQuests, normalizeQuestConfig } from '../../src/core/quests.js';
import { createFivemMirror } from '../../src/core/fivem/mirror.js';
import { ForbiddenError, ValidationError } from '../../src/core/errors.js';
import { questBoardPayload, questProgressPayload } from '../../src/bot/questsUi.js';

const CHANNEL = '610000000000000501';
const SECOND = '610000000000000502';
const WEEKLY = '800000000000000601';
const FIRE = '800000000000000602';
const ADMIN = '800000000000000603';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
// Monday, 10:00 in Paris: the week started at 6:00
const START = Date.parse('2026-12-07T09:00:00Z');
const day = at => new Date(at).toISOString().slice(0, 10);
const POOL = [{ key: 'discord.messages', target: 10 }, { key: 'discord.voice', target: 1 }];

async function setup() {
	const ctx = await withNetwork();
	const { core, executor, db, owner } = ctx;
	const clock = { at: START };
	executor.channels.set(CHANNEL, { guildId: MAIN, name: 'quetes' });
	executor.channels.set(SECOND, { guildId: MAIN, name: 'autre' });
	executor.guildMembers.set(MAIN, [{ id: ALICE, username: 'alice' }, { id: BOB, username: 'bob' }]);
	executor.guildInfo.set(MAIN, { id: MAIN, name: 'Main', iconUrl: null, memberCount: 2, boosts: 0, tier: 0 });
	executor.roles.set(MAIN, [
		{ id: WEEKLY, name: 'Assidu', editable: true, dangerous: false }, { id: FIRE, name: 'En feu', editable: true, dangerous: false }, { id: ADMIN, name: 'Admin', editable: true, dangerous: true },
	]);
	const away = new Set();
	const quests = createQuests({
		db, settings: core.settings, network: core.network, audit: core.audit, executor, members: core.members,
		mirror: createFivemMirror({ db, logger: { warn: () => undefined } }), absences: { activeFor: async id => (away.has(id) ? { id: 1 } : null) },
		logger: { warn: () => undefined }, now: () => clock.at, random: () => 0.5,
	});
	const add = db.prepare('INSERT INTO stats_activity (guild_id, day, user_id, channel_id, messages, voice_seconds) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (guild_id, day, user_id, channel_id) DO UPDATE SET messages = stats_activity.messages + EXCLUDED.messages, voice_seconds = stats_activity.voice_seconds + EXCLUDED.voice_seconds');
	const active = (userId, messages, hours = 0) => add.run(MAIN, day(clock.at), userId, '1', messages, hours * 3600);
	const config = (patch = {}) => ({ enabled: true, channelId: CHANNEL, count: 2, pool: POOL, weeklyRoleId: WEEKLY, streakRewards: [{ weeks: 2, roleId: FIRE }], ...patch });
	const rolesOf = userId => executor.memberRoles.get(`${MAIN}:${userId}`) ?? [];
	return { ...ctx, quests, clock, away, active, config, rolesOf, owner };
}

test('quests: off by default, nothing is counted or sent', async () => {
	const { quests, owner, executor } = await setup();
	const state = await quests.state(owner, MAIN);
	assert.deepEqual([state.config.enabled, state.week], [false, null]);
	await quests.tick();
	assert.equal(executor.questMessages.length, 0);
	await assert.rejects(quests.progressOf(MAIN, ALICE), ValidationError);
});

test('quests: finished once, rewarded, and what was done stays done', async () => {
	const { quests, owner, executor, active, config, rolesOf, clock } = await setup();
	const state = await quests.save(owner, MAIN, config({ pingRoleId: FIRE }));
	assert.equal(state.week.quests.length, 2);
	assert.equal(executor.questMessages[0].pingRoleId, FIRE);
	await active(ALICE, 12);
	clock.at += 5 * 60_000;
	await quests.tick();
	let mine = await quests.progressOf(MAIN, ALICE);
	assert.deepEqual([mine.completed, mine.quests.filter(x => x.done).length, mine.streak], [false, 1, 0]);
	await active(ALICE, 0, 2);
	clock.at += 5 * 60_000;
	await Promise.all([quests.tick(), quests.tick()]);
	mine = await quests.progressOf(MAIN, ALICE);
	assert.deepEqual([mine.completed, mine.streak, mine.next?.weeks], [true, 1, 2]);
	assert.deepEqual(rolesOf(ALICE), [WEEKLY]);
	assert.deepEqual(rolesOf(BOB), []);
	const after = await quests.state(owner, MAIN);
	assert.deepEqual(after.week.finishers.map(f => [f.userId, f.streak]), [[ALICE, 1]]);
	assert.equal(after.streaks[0].total, 1);
	const board = executor.questMessages.at(-1);
	assert.deepEqual([board.view.finished, board.pingRoleId], [1, null]);
	const sent = executor.questMessages.length;
	clock.at += 5 * 60_000;
	await quests.tick();
	assert.equal(executor.questMessages.length, sent, 'nothing new: the message is left alone');
});

test('quests: the series grows, breaks, survives a declared absence, and the role goes back', async () => {
	const { quests, owner, active, config, rolesOf, clock, away, executor } = await setup();
	await quests.save(owner, MAIN, config());
	const finish = async (...ids) => {
		for (const id of ids) await active(id, 20, 2);
		clock.at += 5 * 60_000;
		await quests.tick();
	};
	const next = async (n) => {
		clock.at = START + n * WEEK;
		await quests.tick();
	};
	await finish(ALICE, BOB);
	await next(1);
	assert.equal(executor.deleted.length, 1, 'the message of the week before is removed');
	assert.equal((await quests.progressOf(MAIN, ALICE)).streak, 1, 'still alive during the next week');
	await finish(ALICE);
	assert.deepEqual(rolesOf(ALICE).filter(r => r === FIRE), [FIRE]);
	away.add(ALICE);
	await next(2);
	assert.deepEqual(rolesOf(BOB), [], 'week missed: the role of the week goes back');
	assert.equal((await quests.progressOf(MAIN, BOB)).streak, 0);
	// Alice, absent for the whole third week
	await next(3);
	assert.equal((await quests.progressOf(MAIN, ALICE)).streak, 2);
	await finish(ALICE, BOB);
	const { streaks, history } = await quests.state(owner, MAIN);
	assert.deepEqual(streaks.map(s => [s.userId, s.streak, s.best]), [[ALICE, 3, 3], [BOB, 1, 1]]);
	assert.deepEqual(history.map(h => h.finished), [0, 1, 2]);
});

test('quests: the last minutes of a week count before the next one starts', async () => {
	const { quests, owner, config, clock, db } = await setup();
	await quests.save(owner, MAIN, config());
	clock.at = START - 4 * HOUR + WEEK + 60_000;
	await quests.tick();
	assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM quest_weeks').get()).n, 1, 'late figures are waited for');
	await assert.rejects(quests.progressOf(MAIN, ALICE), /vient de finir/);
	await db.prepare('INSERT INTO stats_activity (guild_id, day, user_id, channel_id, messages, voice_seconds) VALUES (?, ?, ?, ?, ?, ?)').run(MAIN, day(START + 6 * DAY), ALICE, '1', 50, 7200);
	clock.at += 11 * 60_000;
	await quests.tick();
	const { history, week } = await quests.state(owner, MAIN);
	assert.equal(history[0].finished, 1);
	assert.ok(week.startsAt > START);
});

test('quests: a reward refused by Discord is tried again', async () => {
	const { quests, owner, executor, active, config, rolesOf, clock } = await setup();
	await quests.save(owner, MAIN, config());
	const { addRole } = executor;
	executor.addRole = async () => { throw new Error('Missing Permissions'); };
	await active(ALICE, 20, 2);
	clock.at += 5 * 60_000;
	await quests.tick();
	assert.deepEqual(rolesOf(ALICE), []);
	executor.addRole = addRole;
	await quests.tick();
	await quests.tick();
	assert.deepEqual(rolesOf(ALICE), [WEEKLY]);
});

test('quests: other quests for the week keep those who finished', async () => {
	const { quests, owner, active, config, clock } = await setup();
	await quests.save(owner, MAIN, config({ count: 1, pool: [...POOL, { key: 'discord.days', target: 5 }] }));
	const [first] = (await quests.state(owner, MAIN)).week.quests;
	await active(ALICE, 20, 2);
	clock.at += 5 * 60_000;
	await quests.tick();
	const { week } = await quests.redraw(owner, MAIN);
	assert.notEqual(week.quests[0].key, first.key);
	assert.ok(week.finishers.length >= 1);
});

test('quests: the message follows its channel, an error is shown then forgotten', async () => {
	const { quests, owner, executor, config } = await setup();
	executor.failOn.add(CHANNEL);
	assert.match((await quests.save(owner, MAIN, config())).week.error, /pas le droit d’écrire/);
	executor.failOn.delete(CHANNEL);
	await quests.tick();
	assert.equal((await quests.state(owner, MAIN)).week.error, null);
	await quests.save(owner, MAIN, config({ channelId: SECOND }));
	assert.deepEqual([executor.deleted.length, executor.questMessages.at(-1).channelId, executor.questMessages.at(-1).messageId], [1, SECOND, null]);
	await quests.save(owner, MAIN, config({ enabled: false }));
	assert.equal(executor.deleted.length, 2);
});

test('quests: permissions, dangerous roles and impossible quests', async () => {
	const { quests, owner, config } = await setup();
	const nobody = { id: BOB, can: () => false };
	await assert.rejects(quests.state(nobody, MAIN), ForbiddenError);
	await assert.rejects(quests.save(nobody, MAIN, config()), ForbiddenError);
	await assert.rejects(quests.redraw(nobody, MAIN), ForbiddenError);
	await assert.rejects(quests.save(owner, MAIN, config({ weeklyRoleId: ADMIN })));
	await assert.rejects(quests.save(owner, MAIN, config({ channelId: null })), ValidationError);
	await assert.rejects(quests.save(owner, MAIN, config({ pool: [{ key: 'nope', target: 1 }], count: 1 })), ValidationError);
	// No mini-game channel: a quest nobody could finish
	await assert.rejects(quests.save(owner, MAIN, config({ pool: [{ key: 'discord.gamewins', target: 1 }], count: 1 })), /mini-jeux/);
	assert.equal((await quests.state(owner, MAIN)).config.enabled, false, 'a refused setting is not kept');
});

test('quests: the draw changes from one week to the next and mixes the game and Discord', () => {
	const pool = ['game.playtime', 'game.days', 'discord.voice', 'discord.messages', 'discord.days', 'game.duty'].map(key => ({ key, target: 1 }));
	for (let i = 0; i < 50; i++) {
		const first = drawQuests(pool, 3).map(p => p.key);
		assert.equal(new Set(first).size, 3);
		assert.ok(first.some(k => k.startsWith('game.')) && first.some(k => k.startsWith('discord.')));
	}
	assert.equal(drawQuests(pool.slice(0, 2), 3).length, 2);
	assert.equal(drawQuests(pool.slice(0, 2), 1, ['game.playtime'])[0].key, 'game.days');
});

test('quests: settings are cleaned, messages are readable', () => {
	const config = normalizeQuestConfig({ pool: [{ key: 'a', target: -1 }, { key: 'b', target: 2 }, { key: 'b', target: 3 }], count: 99, streakRewards: [{ weeks: 4, roleId: FIRE }, { weeks: 4, roleId: WEEKLY }] });
	assert.deepEqual([config.pool.length, config.count, config.streakRewards.length], [1, 5, 1]);
	assert.ok(normalizeQuestConfig().pool.length >= 5);
	const board = questBoardPayload({ color: '#ff9628', endsAt: START, quests: [{ text: 'Jouer 3 h en ville', done: 2 }], finished: 1, latest: [{ userId: ALICE, streak: 1 }], streaks: [{ userId: ALICE, streak: 3 }], weeklyRoleId: WEEKLY, streakRewards: [] });
	assert.match(board.embeds[0].toJSON().description, /fait par 2 membres/);
	assert.equal(board.components[0].toJSON().components[0].custom_id, 'qt:me');
	const mine = questProgressPayload({ color: '#ff9628', endsAt: START, completed: false, linked: false, streak: 0, best: 0, next: null, quests: [{ text: 'Jouer 3 h', target: 3, value: 1.5, done: false }] });
	assert.match(mine.embeds[0].toJSON().description, /1,5 \/ 3/);
	assert.match(mine.embeds[0].toJSON().description, /Aucun compte du jeu/);
});
