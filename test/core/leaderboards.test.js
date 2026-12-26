import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withNetwork, ALICE, BOB, MAIN } from '../helpers.js';
import { createFivemMirror } from '../../src/core/fivem/mirror.js';
import { needsBaseline } from '../../src/core/leaderboardMetrics.js';
import { customRoundAt, createLeaderboards, normalizeBoardConfig, roundAt, rhythmLabel } from '../../src/core/leaderboards.js';
import { ForbiddenError, ValidationError } from '../../src/core/errors.js';

const CAROL = '300000000000000051';
const STRANGER = '300000000000000052';
const CHANNEL = '610000000000000301';
const GOLD = '800000000000000301';
const REGULAR = '800000000000000302';
const STAFF = '800000000000000303';
const ADMIN = '800000000000000304';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// Monday, 10:00 in Paris: the week started at 6:00
const START = Date.parse('2026-12-07T09:00:00Z');
const GAME_WEEK = Date.parse('2026-12-06T23:00:00Z') / 1000;
const MESSAGES = [{ key: 'discord.messages' }];

// Tables of the game as the resource sends them: [name, type] per column, rows in that order
const GAME = {
	users: { pk: ['userid'], cols: [['userid', 'int'], ['username', 'varchar'], ['discord', 'varchar']], rows: [[1, 'alice-fivem', 'discord:' + ALICE], [2, 'bob-fivem', 'discord:' + BOB], [3, 'nolink', null]] },
	players: { pk: ['citizenid'], cols: [['citizenid', 'varchar'], ['userId', 'int']], rows: [['AAA', 1], ['AAB', 1], ['BBB', 2], ['CCC', 3]] },
	management_groups: { pk: ['name'], cols: [['name', 'varchar'], ['type', 'varchar'], ['label', 'varchar']], rows: [['ballas', 'gang', 'Ballas']] },
	bl_lb_stats: { pk: ['k'], cols: [['k', 'varchar'], ['label', 'varchar'], ['unit', 'varchar'], ['calc', 'varchar'], ['family', 'varchar'], ['for_job', 'tinyint'], ['for_gang', 'tinyint'], ['visibility', 'varchar']], rows: [
		['fish', 'Poissons pêchés', 'poissons', 'sum', 'peche', 0, 1, 'visible'],
		['cheat', 'Suspects', '', 'sum', 'divers', 1, 1, 'staff'],
		['farm', 'Récolte vendue', '$', 'sum', 'recolte', 0, 0, 'visible'],
		['repairs', 'Réparations', 'réparations', 'sum', 'metiers', 1, 0, 'visible'],
	] },
	bl_lb_values: { pk: ['stat', 'owner_type', 'owner_id', 'period'], cols: [['stat', 'varchar'], ['owner_type', 'varchar'], ['owner_id', 'varchar'], ['period', 'varchar'], ['value', 'double']], rows: [
		['fish', 'player', 'AAA', 'w20261207', 10], ['fish', 'player', 'AAB', 'w20261207', 5], ['fish', 'player', 'BBB', 'w20261207', 12], ['fish', 'player', 'CCC', 'w20261207', 99],
		['fish', 'player', 'AAA', 'w20261130', 777],
		['fish', 'player', 'AAA', 'all', 1000], ['fish', 'player', 'BBB', 'all', 20], ['fish', 'player', 'CCC', 'all', 500],
		['fish', 'gang', 'ballas', 'w20261207', 40], ['fish', 'gang', 'vagos', 'w20261207', 30],
		['farm', 'job', 'bakery', 'w20261207', 500], ['farm', 'job', 'garage', 'w20261207', 900],
	] },
	// Weeks of the game: Monday at midnight in Paris, in seconds
	job_week_duty: { pk: ['job_name', 'week_start', 'citizenid'], cols: [['job_name', 'varchar'], ['week_start', 'bigint'], ['citizenid', 'varchar'], ['seconds', 'int']], rows: [
		['garage', GAME_WEEK, 'AAA', 7200], ['garage', GAME_WEEK, 'BBB', 5400], ['bakery', GAME_WEEK, 'CCC', 3600], ['unemployed', GAME_WEEK, 'CCC', 99999],
		['bakery', GAME_WEEK - 7 * 86400, 'CCC', 36000],
	] },
	job_action_history: { pk: ['id'], cols: [['id', 'int'], ['job_name', 'varchar'], ['amount', 'bigint'], ['created_at', 'timestamp']], rows: [
		[1, 'garage', 100, START - HOUR], [2, 'bakery', 40, START - HOUR], [3, 'bakery', 40, START - HOUR], [4, 'bakery', -500, START - HOUR], [5, 'bakery', 999, START - 5 * DAY],
	] },
	player_vehicles: { pk: ['id'], cols: [['id', 'int'], ['citizenid', 'varchar'], ['drivingdistance', 'int']], rows: [[1, 'AAA', 5000]] },
};

async function setup({ wrap = db => db } = {}) {
	const ctx = await withNetwork();
	const { core, executor, db, owner } = ctx;
	let clock = START;
	executor.channels.set(CHANNEL, { guildId: MAIN, name: 'classement' });
	executor.guildMembers.set(MAIN, [{ id: ALICE, username: 'alice' }, { id: BOB, username: 'bob', nickname: 'Bobby' }, { id: CAROL, username: 'carol' }]);
	executor.guildInfo.set(MAIN, { id: MAIN, name: 'Main', iconUrl: null, memberCount: 3, boosts: 0, tier: 0 });
	executor.roles.set(MAIN, [
		{ id: GOLD, name: 'Champion', editable: true, dangerous: false }, { id: REGULAR, name: 'Bavard', editable: true, dangerous: false },
		{ id: STAFF, name: 'Staff', editable: true, dangerous: false }, { id: ADMIN, name: 'Admin', editable: true, dangerous: true },
	]);
	const mirror = createFivemMirror({ db, logger: { warn: () => undefined } });
	const notified = [];
	const boards = createLeaderboards({
		db: wrap(db), network: core.network, audit: core.audit, executor, members: core.members, mirror,
		notify: async n => notified.push(n), logger: { warn: () => undefined }, now: () => clock,
	});
	const addActivity = db.prepare('INSERT INTO stats_activity (guild_id, day, user_id, channel_id, messages, voice_seconds) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (guild_id, day, user_id, channel_id) DO UPDATE SET messages = stats_activity.messages + EXCLUDED.messages, voice_seconds = stats_activity.voice_seconds + EXCLUDED.voice_seconds');
	const roundsOf = db.prepare('SELECT id, starts_at, ends_at, status FROM leaderboard_rounds WHERE board_id = ? ORDER BY id');
	const seed = async (changes = {}, names = Object.keys(GAME)) => {
		const out = await mirror.apply({ tables: names.map((name) => {
			const { pk, cols, rows } = GAME[name];
			return { name, mode: 'hash', schemaHash: name, from: null, schema: { pk, columns: cols.map(([n, type]) => ({ name: n, type, columnType: type })) }, fields: cols.map(c => c[0]), rows: changes[name] ?? rows };
		}) });
		for (const [name, result] of Object.entries(out.tables)) assert.ok(result.ok, name + ': ' + JSON.stringify(result));
	};
	return {
		...ctx, boards, notified, seed, at: () => clock,
		goTo: (iso) => { clock = Date.parse(iso); },
		advance: (ms) => { clock += ms; },
		wrote: (userId, messages, day = '2026-12-07', voice = 0) => addActivity.run(MAIN, day, userId, '610000000000000999', messages, voice),
		create: (config = {}, extra = {}) => boards.save(owner, MAIN, { name: 'Bavards', channelId: CHANNEL, config: { metrics: MESSAGES, ...config }, ...extra }),
		shown: () => executor.leaderboardMessages.at(-1).view.entries.map(e => [e.userId ?? e.key, e.value]),
		moves: () => executor.leaderboardMessages.at(-1).view.entries.map(e => [e.userId, e.rank, e.move]),
		said: pattern => executor.messages.filter(m => pattern.test(m.payload.embed.title)),
		roleCalls: () => executor.calls.filter(c => c[0] === 'addRole' || c[0] === 'removeRole').map(([name, , userId, roleId]) => [name, userId, roleId]),
		rounds: id => roundsOf.all(id),
	};
}

const at = iso => Date.parse(iso);

test('roundAt: days, weeks and months start at 6 in the morning in Paris', () => {
	assert.deepEqual(roundAt('day', START), { from: at('2026-12-07T05:00:00Z'), to: at('2026-12-08T05:00:00Z'), toDay: '2026-12-07', period: 'w20261207' });
	assert.equal(roundAt('day', at('2026-12-07T04:59:00Z')).from, at('2026-12-06T05:00:00Z'));
	assert.equal(roundAt('week', at('2026-12-07T04:59:00Z')).period, 'w20261130');
	assert.deepEqual(roundAt('week', at('2026-12-07T05:00:00Z')), { from: at('2026-12-07T05:00:00Z'), to: at('2026-12-14T05:00:00Z'), toDay: '2026-12-13', period: 'w20261207' });
	assert.equal(roundAt('week', at('2026-12-13T22:00:00Z')).period, 'w20261207', 'Sunday evening is still this week');
	assert.deepEqual(roundAt('month', at('2027-01-01T04:59:00Z')), { from: at('2026-12-01T05:00:00Z'), to: at('2027-01-01T05:00:00Z'), toDay: '2026-12-31', period: 'm202612' });
	assert.equal(roundAt('month', at('2027-01-01T05:00:00Z')).period, 'm202701');
	assert.equal(roundAt('all', START).period, 'all');
});

test('roundAt: the weeks and months of the time change', () => {
	const autumn = roundAt('week', at('2026-10-21T12:00:00Z'));
	assert.deepEqual([autumn.from, autumn.to, autumn.toDay], [at('2026-10-19T04:00:00Z'), at('2026-10-26T05:00:00Z'), '2026-10-25']);
	const spring = roundAt('week', at('2027-03-24T12:00:00Z'));
	assert.deepEqual([spring.from, spring.to, spring.toDay], [at('2027-03-22T05:00:00Z'), at('2027-03-29T04:00:00Z'), '2027-03-28']);
	const month = roundAt('month', at('2027-03-10T12:00:00Z'));
	assert.deepEqual([month.from, month.to], [at('2027-03-01T05:00:00Z'), at('2027-04-01T04:00:00Z')]);
});

test('roundAt: a moment is always inside its round, the mornings of the time change included', () => {
	for (const cycle of ['day', 'week', 'month']) {
		for (const day of ['2026-10-24T12:00:00Z', '2027-03-27T12:00:00Z']) {
			for (let t = at(day); t < at(day) + 2 * DAY; t += 10 * MINUTE) {
				const { from, to } = roundAt(cycle, t);
				assert.ok(from <= t && t < to, cycle + ' ' + new Date(t).toISOString());
			}
		}
	}
});

test('roundAt: other hours and days', () => {
	const reset = { hour: 18, minute: 30, weekday: 5, monthday: 15 };
	assert.deepEqual(roundAt('week', START, reset), { from: at('2026-12-04T17:30:00Z'), to: at('2026-12-11T17:30:00Z'), toDay: '2026-12-10', period: 'w20261204' });
	assert.equal(roundAt('day', at('2026-12-07T17:29:00Z'), reset).from, at('2026-12-06T17:30:00Z'));
	assert.equal(roundAt('day', at('2026-12-07T17:30:00Z'), reset).from, at('2026-12-07T17:30:00Z'));
	const month = roundAt('month', at('2027-01-15T17:00:00Z'), reset);
	assert.deepEqual([month.from, month.to], [at('2026-12-15T17:30:00Z'), at('2027-01-15T17:30:00Z')]);
	assert.equal(roundAt('week', START, { ...reset, hour: 0, minute: 0, weekday: 1 }).toDay, '2026-12-13', 'midnight: the last whole day is Sunday');
	// Resets inside the hour skipped in March and repeated in October
	for (const [day, hour] of [['2026-10-24T12:00:00Z', 2], ['2027-03-27T12:00:00Z', 2], ['2027-03-27T12:00:00Z', 0]]) {
		for (let x = at(day); x < at(day) + 2 * DAY; x += 10 * MINUTE) {
			const { from, to } = roundAt('day', x, { hour, minute: 30, weekday: 1, monthday: 1 });
			assert.ok(from <= x && x < to, new Date(x).toISOString());
		}
	}
});

test('customRoundAt: free lengths, the hour kept when the time changes', () => {
	const hours = customRoundAt({ every: { n: 12, unit: 'hours' }, startsAt: START }, START + 30 * HOUR);
	assert.deepEqual([hours.from, hours.to], [START + 24 * HOUR, START + 36 * HOUR]);
	const days = customRoundAt({ every: { n: 3, unit: 'days' }, startsAt: at('2026-10-23T16:00:00Z') }, at('2026-10-27T12:00:00Z'));
	assert.deepEqual([days.from, days.to], [at('2026-10-26T17:00:00Z'), at('2026-10-29T17:00:00Z')], '18:00 in Paris before and after');
	assert.equal(rhythmLabel(normalizeBoardConfig({ metrics: MESSAGES, cycle: 'custom', every: { n: 12, unit: 'hours' } })), 'Toutes les 12 heures');
	assert.equal(rhythmLabel(normalizeBoardConfig({ metrics: MESSAGES, reset: { weekday: 5, hour: 18, minute: 5 } })), 'Chaque vendredi à 18 h 05');
});

test('free length: rounds follow each other, wait before the results, stop at the date chosen', async () => {
	const t = await setup();
	const { id, rhythm } = await t.create({ cycle: 'custom', every: { n: 12, unit: 'hours' }, settleMinutes: 5, untilAt: START + 20 * HOUR });
	assert.equal(rhythm, 'Toutes les 12 heures');
	await t.wrote(ALICE, 4);
	t.advance(12 * HOUR + 4 * MINUTE);
	await t.boards.tick();
	assert.equal(t.said(/résultats/).length, 0);
	t.advance(MINUTE);
	await t.boards.tick();
	assert.match(t.said(/résultats/)[0].payload.embed.description, /repartent de zéro/);
	assert.deepEqual(t.shown(), []);
	await t.wrote(BOB, 3);
	t.goTo(new Date(START + 24 * HOUR + 5 * MINUTE).toISOString());
	await t.boards.tick();
	await t.boards.tick();
	const [, last, ...more] = t.said(/résultats/);
	assert.equal(more.length, 0);
	assert.doesNotMatch(last.payload.embed.description, /repartent de zéro/);
	assert.deepEqual((await t.rounds(id)).map(r => [r.starts_at, r.status]), [[START, 'ended'], [START + 12 * HOUR, 'ended']]);
	assert.deepEqual(t.shown(), [[BOB, 3]], 'the message stays on the last ranking');
	await assert.rejects(t.create({ untilAt: START }), /dans le futur/);
});

test('week of another day: the statistics of the game count from the launch', async () => {
	const t = await setup();
	await t.seed();
	const { round } = await t.create({ metrics: [{ key: 'stat:fish' }], reset: { weekday: 5, hour: 18 } });
	assert.equal(round.endsAt, at('2026-12-11T17:00:00Z'));
	assert.deepEqual(t.shown(), []);
	await t.seed({ bl_lb_values: [['fish', 'player', 'AAA', 'all', 1007]] }, ['bl_lb_values']);
	t.advance(10 * MINUTE);
	await t.boards.tick();
	assert.deepEqual(t.shown(), [[ALICE, 7]]);
});

test('needsBaseline: only what cannot be read over the period', () => {
	const expected = { window: [], weeks: ['day', 'month', 'once'], days: ['day', 'once'], period: ['day', 'once'], state: ['day', 'week', 'month', 'once'] };
	for (const [how, cycles] of Object.entries(expected)) {
		assert.deepEqual(['day', 'week', 'month', 'all', 'once'].filter(cycle => needsBaseline({ how }, cycle)), cycles, how);
	}
});

test('settings: safe values, what is missing is refused', () => {
	const config = normalizeBoardConfig({ metrics: [...MESSAGES, ...MESSAGES, { key: 'discord.voice', weight: -2 }], topN: 500, winners: 0, cycle: 'toString', color: 'red', rewards: [{ place: 99, roleId: GOLD }, { place: 1, roleId: 'x' }], tiers: [{ score: 50, roleId: GOLD }, { score: 5, roleId: REGULAR }, { score: 0, roleId: GOLD }] });
	assert.deepEqual(config.metrics, [{ key: 'discord.messages', weight: 1 }, { key: 'discord.voice', weight: 1 }]);
	assert.deepEqual([config.topN, config.winners, config.cycle, config.color], [20, 1, 'week', '#ff9628']);
	assert.deepEqual(config.rewards, [{ place: 10, roleId: GOLD }]);
	assert.deepEqual(config.tiers.map(x => x.score), [5, 50]);
	assert.throws(() => normalizeBoardConfig({}), ValidationError);
	assert.throws(() => normalizeBoardConfig({ metrics: MESSAGES, cycle: 'once' }), /date de fin/);
	assert.throws(() => normalizeBoardConfig({ metrics: MESSAGES, cycle: 'once', startsAt: 20, endsAt: 10 }), /après son début/);
});

test('ranking of messages: posted once, edited only when something changed, places won and lost', async () => {
	const t = await setup();
	await t.wrote(ALICE, 10);
	await t.wrote(BOB, 5);
	await t.wrote(STRANGER, 99);
	const board = await t.create();
	const messages = t.executor.leaderboardMessages;
	assert.equal(messages.length, 1);
	assert.deepEqual(t.shown(), [[ALICE, 10], [BOB, 5]], 'someone who left the server is not shown');
	assert.deepEqual(t.moves(), [[ALICE, 1, 0], [BOB, 2, 0]]);
	assert.equal(messages[0].view.entries[1].name, 'Bobby');
	assert.equal(messages[0].view.unit, 'messages');
	assert.equal(board.round.endsAt, at('2026-12-14T05:00:00Z'));

	t.advance(10 * MINUTE);
	await t.boards.tick();
	assert.equal(messages.length, 1, 'nothing changed');
	await t.wrote(BOB, 10);
	t.advance(MINUTE);
	await t.boards.tick();
	assert.equal(messages.length, 1, 'not before the next update');
	t.advance(9 * MINUTE);
	await t.boards.tick();
	assert.equal(messages.length, 2);
	assert.equal(messages[1].messageId, board.messageId, 'edited in place');
	assert.deepEqual(t.shown(), [[BOB, 15], [ALICE, 10]]);

	// The next morning, the arrows compare with the places of the day before
	t.goTo('2026-12-08T09:00:00Z');
	await t.wrote(ALICE, 20, '2026-12-08');
	await t.wrote(CAROL, 1, '2026-12-08');
	await t.boards.tick();
	assert.deepEqual(t.moves(), [[ALICE, 1, 1], [BOB, 2, -1], [CAROL, 3, null]]);
});

test('end of the week: results after ten minutes, role handed over, next round opened', async () => {
	const t = await setup();
	await t.wrote(ALICE, 10);
	await t.wrote(BOB, 5);
	const { id } = await t.create({ winners: 1, prize: 'Une voiture', rewards: [{ place: 1, roleId: GOLD }] });
	t.goTo('2026-12-14T05:05:00Z');
	await t.boards.tick();
	assert.equal(t.said(/résultats/).length, 0, 'the last figures are on their way');
	t.goTo('2026-12-14T05:11:00Z');
	await t.boards.tick();
	await t.boards.tick();
	const [result, ...more] = t.said(/résultats/);
	assert.equal(more.length, 0);
	assert.equal(result.payload.content, '<@' + ALICE + '>');
	assert.deepEqual(result.mentionUserIds, [ALICE]);
	assert.match(result.payload.embed.description, /Écart|🥇/);
	assert.match(result.payload.embed.description, /Une voiture/);
	assert.deepEqual(t.roleCalls(), [['addRole', ALICE, GOLD]]);
	assert.equal(t.notified.length, 1);
	assert.deepEqual((await t.rounds(id)).map(r => [r.starts_at, r.status]), [[at('2026-12-07T05:00:00Z'), 'ended'], [at('2026-12-14T05:00:00Z'), 'open']]);
	assert.deepEqual(t.shown(), [], 'the counters start again');
	assert.equal(t.executor.leaderboardMessages.at(-1).view.champions[0].userId, ALICE);

	await t.wrote(BOB, 7, '2026-12-15');
	t.goTo('2026-12-21T05:11:00Z');
	await t.boards.tick();
	assert.deepEqual(t.roleCalls().slice(1), [['removeRole', ALICE, GOLD], ['addRole', BOB, GOLD]]);
	const { history } = await t.boards.standings(t.owner, id);
	assert.deepEqual(history.map(h => h.results.map(r => [r.userId, r.value])), [[[BOB, 7]], [[ALICE, 10], [BOB, 5]]]);
	assert.equal((await t.boards.placeOf(MAIN, id, BOB)).wins, 1);
});

test('dated contest: only what is gained during it counts, then it is over', async () => {
	const t = await setup();
	await t.wrote(ALICE, 100);
	const { id } = await t.create({ cycle: 'once', endsAt: START + 2 * DAY });
	assert.deepEqual(t.shown(), []);
	await t.wrote(BOB, 3);
	await t.wrote(ALICE, 2);
	t.advance(10 * MINUTE);
	await t.boards.tick();
	assert.deepEqual(t.shown(), [[BOB, 3], [ALICE, 2]]);
	t.goTo('2026-12-09T09:00:30Z');
	await t.boards.tick();
	assert.match(t.said(/résultats/)[0].payload.embed.description, new RegExp('🥇 <@' + BOB + '>'));
	t.advance(DAY);
	await t.boards.tick();
	assert.equal(t.said(/résultats/).length, 1);
	assert.deepEqual((await t.rounds(id)).map(r => r.status), ['ended']);
});

test('contest to come: nothing before its start', async () => {
	const t = await setup();
	const { id } = await t.create({ cycle: 'once', startsAt: START + HOUR, endsAt: START + DAY });
	assert.equal(t.executor.leaderboardMessages.length, 0);
	t.advance(HOUR);
	await t.boards.tick();
	assert.equal(t.executor.leaderboardMessages.length, 1);
	assert.equal((await t.rounds(id))[0].starts_at, START + HOUR);
	await assert.rejects(t.create({ cycle: 'once', endsAt: START }), /dans le futur/);
});

test('statistics of the game: characters of one person added up, gangs by name, hidden ones refused', async () => {
	const t = await setup();
	await t.seed();
	const metrics = [{ key: 'stat:fish' }];
	await t.create({ metrics });
	assert.deepEqual(t.shown(), [[ALICE, 15], [BOB, 12]], 'week of the game, only linked members');
	await t.create({ metrics, membersOnly: false });
	const [first] = t.executor.leaderboardMessages.at(-1).view.entries;
	assert.deepEqual([first.userId, first.name, first.value], [null, 'nolink', 99]);
	await t.create({ metrics, who: 'gangs' });
	assert.deepEqual(t.executor.leaderboardMessages.at(-1).view.entries.map(e => [e.name, e.value]), [['Ballas', 40], ['vagos', 30]]);
	await assert.rejects(t.create({ metrics, who: 'jobs' }), /n’existe pas pour les entreprises/);
	await assert.rejects(t.create({ metrics: [{ key: 'stat:cheat' }] }), /inconnue/);
	const catalog = await t.boards.catalog(t.owner);
	assert.deepEqual(catalog.find(m => m.key === 'stat:fish').who, ['players', 'gangs']);
	assert.equal(catalog.some(m => m.key === 'game.playtime'), false, 'its table is not mirrored');
});

test('companies: hours on duty, sales and harvest, only the kinds chosen', async () => {
	const t = await setup();
	await t.seed();
	const company = t.db.prepare('INSERT INTO tel_business_latest (job, ts, label, type) VALUES (?, now(), ?, ?)');
	await company.run('bakery', 'Boulangerie', 'farm');
	await company.run('garage', 'Hayes', 'mechanic');
	await company.run('unemployed', 'Civilian', null);
	const ranked = async (key, config = {}) => {
		await t.create({ who: 'jobs', metrics: [{ key }], ...config });
		return t.executor.leaderboardMessages.at(-1).view.entries.map(e => [e.name, e.value]);
	};
	assert.deepEqual(await ranked('company.duty'), [['Hayes', 3.5], ['Boulangerie', 1]], 'this week only, everyone of the team, the unemployed left out');
	assert.deepEqual(await ranked('company.duty', { cycle: 'all' }), [['Boulangerie', 11], ['Hayes', 3.5]]);
	assert.deepEqual(await ranked('company.sales'), [['Boulangerie', 2], ['Hayes', 1]]);
	assert.deepEqual(await ranked('company.cash'), [['Hayes', 100], ['Boulangerie', 80]]);
	assert.deepEqual(await ranked('stat:farm'), [['Hayes', 900], ['Boulangerie', 500]]);
	assert.deepEqual(await ranked('stat:farm', { sectors: ['farm'] }), [['Boulangerie', 500]]);
	assert.deepEqual(await ranked('stat:farm', { companies: ['garage'] }), [['Hayes', 900]]);
	assert.deepEqual(await ranked('stat:farm', { sectors: ['farm'], companies: ['garage'] }), [['Hayes', 900], ['Boulangerie', 500]]);
	await assert.rejects(ranked('company.duty', { who: 'players' }), /n’existe pas pour les joueurs/);

	const { list, sectors } = await t.boards.companies(t.owner);
	assert.deepEqual(list.map(c => [c.key, c.sector]), [['bakery', 'farm'], ['garage', 'mechanic']]);
	assert.deepEqual(sectors.map(s => s.key), ['farm', 'mechanic']);
	const catalog = await t.boards.catalog(t.owner);
	assert.deepEqual(catalog.find(m => m.key === 'stat:farm').who, ['players', 'jobs'], 'counted for companies even if the game does not say so');
	assert.deepEqual(catalog.find(m => m.key === 'stat:repairs').empty, ['players', 'jobs']);
});

test('companies: a dated contest and a month only count the hours done since their start', async () => {
	const t = await setup();
	await t.seed();
	await t.create({ who: 'jobs', metrics: [{ key: 'company.duty' }], cycle: 'once', endsAt: START + DAY });
	assert.deepEqual(t.shown(), []);
	await t.seed({ job_week_duty: [['garage', GAME_WEEK, 'AAA', 10800]] }, ['job_week_duty']);
	t.advance(10 * MINUTE);
	await t.boards.tick();
	assert.deepEqual(t.shown(), [['garage', 1]]);
	const { cycle, entries } = await t.boards.preview(t.owner, MAIN, { who: 'jobs', metrics: [{ key: 'company.duty' }], cycle: 'month' });
	assert.equal(cycle, 'week', 'the closest period that can be read at once');
	assert.equal(entries[0].value, 4.5);
});

test('contest on a total of the game: the start is deducted, also from someone who links Discord meanwhile', async () => {
	const t = await setup();
	await t.seed();
	await t.create({ metrics: [{ key: 'stat:fish' }], cycle: 'once', endsAt: START + DAY });
	assert.deepEqual(t.shown(), []);
	await t.seed({ bl_lb_values: [['fish', 'player', 'AAA', 'all', 1007], ['fish', 'player', 'BBB', 'all', 29]] }, ['bl_lb_values']);
	t.advance(10 * MINUTE);
	await t.boards.tick();
	assert.deepEqual(t.shown(), [[BOB, 9], [ALICE, 7]]);
	await t.seed({ users: [[3, 'nolink', 'discord:' + CAROL]] }, ['users']);
	t.advance(10 * MINUTE);
	await t.boards.tick();
	assert.deepEqual(t.shown(), [[BOB, 9], [ALICE, 7]], 'CAROL gained nothing during the contest');
});

test('who is ranked: excluded roles, minimum score, members only', async () => {
	const t = await setup();
	await t.wrote(ALICE, 10);
	await t.wrote(BOB, 5);
	await t.wrote(CAROL, 50);
	await t.wrote(STRANGER, 30);
	t.executor.memberRoles.set(MAIN + ':' + CAROL, [STAFF]);
	await t.create({ excludedRoleIds: [STAFF], minScore: 6 });
	assert.deepEqual(t.shown(), [[ALICE, 10]]);
	await t.create({ excludedRoleIds: [STAFF], minScore: 6, membersOnly: false });
	assert.deepEqual(t.shown(), [[STRANGER, 30], [ALICE, 10]]);
});

test('several figures: weighted score, the detail of a member and who is around', async () => {
	const t = await setup();
	await t.wrote(ALICE, 10);
	await t.wrote(BOB, 3, '2026-12-07', 7200);
	await t.wrote(CAROL, 1);
	const { id, unit } = await t.create({ metrics: [{ key: 'discord.messages' }, { key: 'discord.voice', weight: 10 }], tiers: [{ score: 15, roleId: REGULAR }] });
	assert.equal(unit, 'pts');
	assert.deepEqual(t.shown(), [[BOB, 23], [ALICE, 10], [CAROL, 1]]);
	const place = await t.boards.placeOf(MAIN, id, ALICE);
	assert.deepEqual([place.me.rank, place.ahead.userId, place.behind.userId, place.total, place.nextTier.score], [2, BOB, CAROL, 3, 15]);
	const parts = (await t.boards.placeOf(MAIN, id, BOB)).parts.map(p => [p.unit, p.value]);
	assert.deepEqual(parts, [['messages', 3], ['h', 2]]);
	assert.equal((await t.boards.placeOf(MAIN, id, STRANGER)).me, null);
	const page = await t.boards.top(MAIN, id, { page: 9, size: 2 });
	assert.deepEqual([page.page, page.pages, page.entries.map(e => e.userId)], [1, 2, [CAROL]]);
});

test('new number one: announced, not more than every twenty minutes', async () => {
	const t = await setup();
	await t.wrote(ALICE, 10);
	await t.create({ overtake: { enabled: true, ping: true } });
	const step = async (userId, messages) => {
		await t.wrote(userId, messages);
		t.advance(10 * MINUTE);
		await t.boards.tick();
		return t.said(/nouveau n° 1/).length;
	};
	assert.equal(await step(BOB, 20), 1);
	const [message] = t.said(/nouveau n° 1/);
	assert.deepEqual([message.payload.content, message.mentionUserIds], ['<@' + ALICE + '>', [ALICE]]);
	assert.match(message.payload.embed.description, /\*\*20 messages\*\*, 10 messages de plus/);
	assert.equal(await step(ALICE, 20), 1, 'too soon after the last one');
	assert.equal(await step(BOB, 20), 2);
	assert.equal(await step(BOB, 20), 2, 'same leader');
});

test('tiers: role given once, taken back at the end of the round', async () => {
	const t = await setup();
	await t.wrote(ALICE, 12);
	await t.wrote(BOB, 5);
	await t.create({ tiers: [{ score: 10, roleId: REGULAR }] });
	assert.deepEqual(t.roleCalls(), [['addRole', ALICE, REGULAR]]);
	await t.wrote(ALICE, 12);
	t.advance(10 * MINUTE);
	await t.boards.tick();
	assert.equal(t.roleCalls().length, 1);
	assert.equal(t.said(/palier atteint/).length, 1);
	t.goTo('2026-12-14T05:11:00Z');
	await t.boards.tick();
	assert.deepEqual(t.roleCalls().slice(1), [['removeRole', ALICE, REGULAR]]);
});

test('permissions: the data of the game and the money need their own', async () => {
	const t = await setup();
	await t.seed();
	const actor = (...list) => ({ id: ALICE, isOwner: false, can: p => list.includes(p) });
	const save = (who, key, extra = {}) => t.boards.save(who, MAIN, { name: 'Test', channelId: CHANNEL, config: { metrics: [{ key }], ...extra } });
	await assert.rejects(save(actor('leaderboards.view'), 'discord.messages'), ForbiddenError);
	await assert.rejects(t.boards.list(actor(), MAIN), ForbiddenError);
	await save(actor('leaderboards.manage'), 'discord.messages');
	await assert.rejects(save(actor('leaderboards.manage'), 'game.vehicles'), /fivemdata\.view/);
	await assert.rejects(save(actor('leaderboards.manage'), 'stat:fish'), /fivemdata\.view/);
	await assert.rejects(save(actor('leaderboards.manage', 'fivemdata.view'), 'game.wealth'), /fivemdata\.economy/);
	await assert.rejects(t.boards.preview(actor('leaderboards.manage'), MAIN, { metrics: [{ key: 'game.wealth' }] }), ForbiddenError);
	await save(actor('leaderboards.manage', 'fivemdata.view', 'fivemdata.economy'), 'game.wealth');
	await assert.rejects(save(t.owner, 'discord.messages', { rewards: [{ place: 1, roleId: ADMIN }] }), ForbiddenError, 'staff role refused, whoever asks');
});

test('message that cannot be posted: said on the board, tried again later', async () => {
	const t = await setup();
	t.executor.failOn.add(CHANNEL);
	const board = await t.create();
	assert.match(board.error, /non posté/);
	assert.equal(board.messageId, null);
	t.executor.failOn.delete(CHANNEL);
	t.advance(10 * MINUTE);
	await t.boards.tick();
	const [after] = await t.boards.list(t.owner, MAIN);
	assert.equal(after.error, null);
	assert.ok(after.messageId);
});

test('endNow: a contest stops at once, a recurring ranking starts again', async () => {
	const t = await setup();
	const { id } = await t.create({ cycle: 'once', endsAt: START + 5 * DAY });
	await t.wrote(BOB, 3);
	t.advance(HOUR);
	const ended = await t.boards.endNow(t.owner, id);
	assert.ok(!ended.round);
	assert.equal(ended.config.endsAt, t.at());
	assert.equal(t.said(/résultats/).length, 1);
	t.advance(HOUR);
	await t.boards.tick();
	assert.equal((await t.rounds(id)).length, 1);
	await assert.rejects(t.boards.endNow(t.owner, id), /Aucune manche/);
	const weekly = await t.create();
	await t.wrote(ALICE, 30);
	t.advance(MINUTE);
	const again = await t.boards.endNow(t.owner, weekly.id);
	assert.equal(t.said(/résultats/).length, 2, 'the results of the week, announced early');
	assert.equal(again.round.endsAt, at('2026-12-14T05:00:00Z'), 'the new round ends as usual');
	assert.deepEqual(t.shown(), [], 'what was done before the reset no longer counts');
	await t.wrote(BOB, 2);
	t.advance(10 * MINUTE);
	await t.boards.tick();
	assert.deepEqual(t.shown(), [[BOB, 2]]);
	await t.create({}, { id: weekly.id, name: 'Autre nom' });
	assert.deepEqual(t.shown(), [[BOB, 2]], 'saving the settings keeps the reset');
	t.goTo('2026-12-14T05:11:00Z');
	await t.boards.tick();
	assert.equal((await t.boards.list(t.owner, MAIN)).find(b => b.id === weekly.id).round.startsAt, at('2026-12-14T05:00:00Z'));
});

test('settings: a change of what is counted starts the round again, the rest does not', async () => {
	const t = await setup();
	const contest = { cycle: 'once', endsAt: START + DAY };
	const board = await t.create(contest);
	await t.wrote(ALICE, 4);
	const [first] = await t.rounds(board.id);
	t.advance(MINUTE);
	await t.create({ ...contest, endsAt: START + 2 * DAY }, { id: board.id, name: 'Autre nom' });
	assert.deepEqual((await t.rounds(board.id)).map(r => [r.id, r.ends_at]), [[first.id, START + 2 * DAY]]);
	assert.deepEqual(t.shown(), [[ALICE, 4]]);
	await t.create({ ...contest, metrics: [{ key: 'discord.messages' }, { key: 'discord.voice' }] }, { id: board.id });
	const [again, ...others] = await t.rounds(board.id);
	assert.equal(others.length, 0);
	assert.notEqual(again.id, first.id);
	assert.deepEqual(t.shown(), [], 'counted again from now');
});

test('paused, then deleted: the message goes away', async () => {
	const t = await setup();
	const { id, messageId } = await t.create();
	const paused = await t.create({}, { id, enabled: false });
	assert.equal(paused.messageId, null);
	assert.deepEqual(t.executor.deleted.at(-1), [CHANNEL, messageId]);
	assert.deepEqual(await t.boards.boards(MAIN), []);
	await t.boards.remove(t.owner, id);
	await assert.rejects(t.boards.standings(t.owner, id), /introuvable/);
});

test('figures that cannot be read at the end: the round waits, nobody loses a role', async () => {
	let broken = false;
	const wrap = db => ({
		prepare(sql) {
			const statement = db.prepare(sql);
			if (!sql.includes('FROM stats_activity')) return statement;
			return { ...statement, all: async (...args) => {
				if (broken) throw new Error('statement timeout');
				return statement.all(...args);
			} };
		},
		raw: (...args) => db.raw(...args),
	});
	const t = await setup({ wrap });
	await t.wrote(ALICE, 10);
	const { id } = await t.create();
	broken = true;
	t.goTo('2026-12-14T05:11:00Z');
	await t.boards.tick();
	assert.deepEqual((await t.rounds(id)).map(r => r.status), ['open']);
	assert.equal(t.said(/résultats/).length, 0);
	broken = false;
	t.advance(MINUTE);
	await t.boards.tick();
	assert.match(t.said(/résultats/)[0].payload.embed.description, new RegExp(ALICE));
});

test('rhythm changed on the way: a new round starts at once', async () => {
	const t = await setup();
	const { id } = await t.create({ cycle: 'day' });
	t.goTo('2026-12-09T09:00:00Z');
	await t.boards.tick();
	await t.wrote(ALICE, 4, '2026-12-09');
	// The first daily round started on Monday at 6:00, like the week
	const board = await t.create({ cycle: 'week' }, { id });
	assert.equal(board.round?.startsAt, at('2026-12-07T05:00:00Z'));
	assert.deepEqual(t.shown(), [[ALICE, 4]]);
});

test('contest prolonged after its end: it opens again', async () => {
	const t = await setup();
	const { id } = await t.create({ cycle: 'once', startsAt: START, endsAt: START + HOUR });
	t.advance(HOUR + MINUTE);
	await t.boards.tick();
	assert.equal(t.said(/résultats/).length, 1);
	const board = await t.create({ cycle: 'once', startsAt: START, endsAt: START + DAY }, { id });
	assert.equal(board.round?.endsAt, START + DAY);
});

test('the minute task while a ranking is created: one message only', async () => {
	const t = await setup();
	const upsert = t.executor.upsertLeaderboard;
	let ticked = null;
	t.executor.upsertLeaderboard = async function(...args) {
		if (!ticked) {
			ticked = t.boards.tick();
			await new Promise((resolve) => { setTimeout(resolve, 200); });
		}
		return upsert.apply(this, args);
	};
	await t.create();
	await ticked;
	assert.equal(t.executor.leaderboardMessages.filter(m => !m.messageId).length, 1);
});
