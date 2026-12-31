import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeExecutor, withNetwork, ALICE, BOB, MAIN } from '../helpers.js';
import { createChannelFeatures } from '../../src/core/channelFeatures.js';
import { GAMES, normalizeGame, parseQuestions, plain, QUESTIONS, WORDS } from '../../src/core/channelGames.js';
import { ValidationError } from '../../src/core/errors.js';

const GAME = '610000000000000201';
const TALK = '610000000000000202';
const CAROL = '300000000000000051';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
// A Wednesday, 13:00 in Paris
const START = Date.parse('2026-12-09T12:00:00Z');
const chief = { id: 'chief', source: 'panel', can: () => true };

// The statements of channelFeatures.js on plain arrays: the rules of the games are checked without a database
function memoryDb() {
	const rows = new Map();
	const scores = new Map();
	const plays = [];
	const take = (p) => {
		const s = scores.get([p.guildId, p.userId, p.day, p.game].join());
		Object.assign(s, { points: s.points - p.points, wins: s.wins - p.wins });
		return true;
	};
	const statements = [
		[/^SELECT \* FROM channel_features ORDER/, () => [...rows.values()]],
		[/^SELECT \* FROM channel_features WHERE guild_id/, guildId => [...rows.values()].filter(r => r.guild_id === guildId)],
		[/^SELECT \* FROM channel_features WHERE channel_id/, (channelId, kind) => [rows.get(channelId + kind)].filter(Boolean)],
		[/^INSERT INTO channel_features/, (p) => {
			const old = rows.get(p.channelId + p.kind);
			rows.set(p.channelId + p.kind, { channel_id: p.channelId, guild_id: p.guildId, kind: p.kind, state: '{}', created_at: p.at, ...old, config: p.config, updated_at: p.at });
			return [];
		}],
		[/^UPDATE channel_features SET state/, (state, channelId, kind) => {
			const row = rows.get(channelId + kind);
			if (row) row.state = state;
			return [];
		}],
		[/^DELETE FROM channel_features/, (channelId, kind) => {
			rows.delete(channelId + kind);
			return [];
		}],
		[/^DELETE FROM channel_game_plays/, () => []],
		[/^WITH gone/, (messageId) => {
			for (const p of plays.splice(0).filter(x => x.messageId !== messageId || !take(x))) plays.push(p);
			return [];
		}],
		[/^WITH play/, ({ messageId, guildId, userId, day, game, points, wins }) => {
			plays.push({ messageId, guildId, userId, day, game, points, wins });
			const key = [guildId, userId, day, game].join();
			const old = scores.get(key) ?? { guildId, userId, day, game, points: 0, wins: 0 };
			scores.set(key, { ...old, points: old.points + points, wins: old.wins + wins });
			return [];
		}],
		[/^SELECT user_id AS "userId", SUM/, (guildId, from) => {
			const out = new Map();
			for (const s of [...scores.values()].filter(x => x.guildId === guildId && x.day >= from)) {
				const old = out.get(s.userId) ?? { userId: s.userId, points: 0, wins: 0 };
				out.set(s.userId, { ...old, points: old.points + s.points, wins: old.wins + s.wins });
			}
			return [...out.values()].filter(s => s.points > 0).sort((a, b) => b.points - a.points || (a.userId < b.userId ? -1 : 1));
		}],
		[/^SELECT DISTINCT day/, (guildId, userId) => [...new Set([...scores.values()].filter(s => s.guildId === guildId && s.userId === userId && s.points > 0).map(s => s.day))].sort().reverse().map(day => ({ day }))],
	];
	return {
		prepare(sql) {
			const found = statements.find(([pattern]) => pattern.test(sql.trim()));
			if (!found) throw new Error('Statement unknown to the test: ' + sql);
			const run = async (...args) => found[1](...args);
			return { all: run, run, get: async (...args) => (await run(...args))[0] };
		},
	};
}

function build({ db, network, audit, executor, settings, actor }) {
	let clock = START;
	const rolls = [];
	const warnings = [];
	for (const [id, name] of [[GAME, 'jeux'], [TALK, 'general']]) executor.channels.set(id, { guildId: MAIN, name, announcement: false });
	const features = createChannelFeatures({
		db, network, audit, executor, settings, logger: { warn: (...args) => warnings.push(args.join(' ')) },
		now: () => clock,
		// The next draws; 0 (the first of the list) when nothing is planned
		random: () => rolls.shift() ?? 0,
	});
	let n = 0;
	const idOf = i => String(700000000000002000n + BigInt(i));
	return {
		features, executor, rolls, warnings,
		advance: (ms) => { clock += ms; },
		set: (kind, config = {}, channelId = GAME) => features.set(actor, { guildId: MAIN, channelId, kind, config }),
		say: (authorId, content, channelId = GAME) => features.onMessage({ guildId: MAIN, channelId, messageId: idOf(++n), authorId, bot: false, self: false, content, attachments: 0, mediaEmbeds: 0, staff: false }),
		// The messages said, counted from the last one (0)
		erase: (back, channelId = GAME) => features.onDelete(channelId, [back].flat().map(i => idOf(n - i))),
		state: async (kind, channelId = GAME) => (await features.list(MAIN)).find(f => f.kind === kind && f.channelId === channelId).state,
		points: async () => Object.fromEntries((await features.scoreboard(MAIN, ALICE)).top.map(r => [r.userId, [r.points, r.wins]])),
		texts: () => executor.messages.map(m => [m.payload.embed.title, m.payload.embed.description].filter(Boolean).join(' ')),
		reactions: () => executor.reactions.map(r => r[2]),
	};
}

const fakeSettings = () => {
	const map = new Map();
	return { get: async key => map.get(key) ?? null, set: async (key, value) => { map.set(key, value); } };
};
const setup = () => build({ settings: fakeSettings(), db: memoryDb(), network: { find: async () => ({ status: 'active' }) }, audit: { record: async () => undefined }, executor: createFakeExecutor(), actor: chief });

async function setupDatabase() {
	const ctx = await withNetwork();
	return { ...build({ db: ctx.db, network: ctx.core.network, audit: ctx.core.audit, executor: ctx.executor, settings: ctx.core.settings, actor: ctx.owner }), db: ctx.db };
}

// Runs once, while the bot posts the message that matches
function during(executor, pattern, action) {
	const send = executor.sendMessage;
	let done = false;
	executor.sendMessage = async function(channelId, data) {
		if (!done && pattern.test(data.payload.embed.description)) {
			done = true;
			await action();
		}
		return send.call(this, channelId, data);
	};
}

test('words and questions: every entry can be played', () => {
	assert.deepEqual(WORDS.filter(w => !/^[a-z]{4,20}$/.test(w)), []);
	assert.equal(new Set(WORDS).size, WORDS.length, 'no word twice');
	const lines = QUESTIONS.split('\n');
	const parsed = parseQuestions(QUESTIONS);
	assert.equal(parsed.length, lines.length);
	assert.equal(new Set(parsed.map(q => q.question)).size, lines.length, 'no question twice');
	assert.ok(parsed.every(q => q.answers.length && q.answers.every(a => plain(a))));
});

test('parseQuestions and settings: bad lines ignored, limits kept', () => {
	assert.deepEqual(parseQuestions('Couleur du ciel ? | bleu ; azur\nsans réponse\n | orphelin\nVide ? | ; \n'), [{ question: 'Couleur du ciel ?', answers: ['bleu', 'azur'] }]);
	assert.deepEqual(parseQuestions(null), []);
	assert.equal(plain('  Le CŒUR !! '), 'le coeur');
	assert.equal(normalizeGame('hangman', { words: 'été, Château\nsable;deux mots', onlyOwn: true }).words, 'chateau\nsable', 'too short or in two words');
	assert.equal(normalizeGame('hangman', { words: 'été', onlyOwn: true }).onlyOwn, false, 'no word left: the bank is used');
	assert.equal(normalizeGame('quiz', { onlyOwn: true, questions: 'rien' }).onlyOwn, false);
	const drop = normalizeGame('drop', { minMinutes: 60, maxMinutes: 10 });
	assert.deepEqual([drop.minMinutes, drop.maxMinutes], [60, 60]);
	assert.equal(normalizeGame('counting', {}), null);
});

test('word chain: last letter, no repeat, one after the other', async () => {
	const t = await setup();
	await t.set('wordchain', { minLength: 3 });
	assert.match(t.texts()[0], /Premier mot : \*\*ambulance\*\*/);
	await t.say(ALICE, 'Enquête');
	assert.deepEqual(t.reactions(), ['✅']);
	await t.say(ALICE, 'essence');
	assert.match(t.executor.temporary.at(-1).content, /quelqu’un d’autre/);
	await t.say(BOB, 'voiture');
	assert.match(t.executor.temporary.at(-1).content, /commence par \*\*E\*\*/);
	await t.say(BOB, 'enquete');
	assert.match(t.executor.temporary.at(-1).content, /déjà été joué/);
	await t.say(BOB, 'et');
	assert.match(t.executor.temporary.at(-1).content, /au moins 3 lettres/);
	await t.say(BOB, 'deux mots');
	assert.equal(t.executor.deleted.length, 5, 'every wrong message is removed');
	await t.say(BOB, 'essence');
	const state = await t.state('wordchain');
	assert.deepEqual([state.last, state.length, state.best], ['essence', 3, 3]);
	assert.equal(state.used, undefined);
	assert.deepEqual(await t.points(), { [ALICE]: [1, 0], [BOB]: [1, 0] });
	// Two words at the same moment: the second no longer follows
	await Promise.all([t.say(ALICE, 'essor'), t.say(CAROL, 'evasion')]);
	const { last, length } = await t.state('wordchain');
	assert.deepEqual([last, length], ['essor', 4]);
	assert.equal((await t.points())[CAROL], undefined);
});

test('word chain: a mistake breaks it when asked, the record stays', async () => {
	const t = await setup();
	await t.set('wordchain', { resetOnFail: true });
	await t.say(ALICE, 'enquete');
	await t.say(ALICE, 'essence');
	assert.equal((await t.state('wordchain')).length, 2, 'playing twice does not break the chain');
	await t.say(BOB, 'voiture');
	assert.match(t.texts().at(-2), /casse la chaîne à \*\*2\*\* mots/);
	assert.match(t.texts().at(-1), /Premier mot/);
	const state = await t.state('wordchain');
	assert.deepEqual([state.length, state.best], [1, 2]);
});

test('mystery number: higher, lower, close, found, next number', async () => {
	const t = await setup();
	t.rolls.push(0.41);
	await t.set('guess', { max: 100, points: 10 });
	await t.say(ALICE, '10');
	await t.say(ALICE, '43');
	await t.say(ALICE, 'pas un nombre');
	assert.deepEqual(t.reactions(), ['⬆️', '⬇️', '🔥']);
	assert.ok(!JSON.stringify(await t.features.list(MAIN)).includes('target'), 'the number stays with the bot');
	await Promise.all([t.say(ALICE, '42'), t.say(BOB, '42')]);
	assert.deepEqual(await t.points(), { [ALICE]: [10, 1] }, 'only one winner');
	assert.match(t.texts().at(-2), /trouve \*\*42\*\* ! Il a fallu 3 essais/);
	assert.match(t.texts().at(-1), /Je pense à un nombre entre \*\*1\*\* et \*\*100\*\*/);
	await t.say(BOB, '1');
	assert.deepEqual((await t.points())[BOB], [10, 1], 'the next number is another one');
});

test('hangman: letters found together, lost after eight mistakes, one winner', async () => {
	const t = await setup();
	await t.set('hangman', { onlyOwn: true, words: 'sable\nvolcan', points: 10 });
	await t.say(ALICE, 'z');
	await t.say(BOB, 'z');
	await t.say(BOB, 'S');
	assert.deepEqual(t.reactions(), ['❌', '♻️', '✅']);
	assert.match(t.texts().at(-1), /S _ _ _ _/);
	assert.ok(t.executor.deleted.length >= 2, 'the previous boards go away');
	await t.say(BOB, 'tarte');
	assert.equal(t.reactions().at(-1), '❌');
	await t.say(BOB, 'bonjour à tous');
	assert.equal(t.reactions().length, 4, 'conversation is left alone');
	assert.ok(!JSON.stringify(await t.state('hangman')).includes('sable'));
	await Promise.all([t.say(ALICE, 'sable'), t.say(BOB, 'sable')]);
	assert.deepEqual(await t.points(), { [ALICE]: [10, 1], [BOB]: [1, 0] });
	assert.match(t.texts().at(-1), /_ _ _ _ _ _/, 'another word');
	for (const letter of 'zxwutsrq') await t.say(CAROL, letter);
	assert.ok(t.texts().some(x => /Perdu.*\*\*volcan\*\*/.test(x)));
	assert.equal((await t.state('hangman')).wrong.length, 0);
	assert.equal((await t.points())[CAROL], undefined);
	assert.deepEqual(t.warnings, []);
});

test('mixed word: the first to find it, a hint then the answer, nothing in a silent channel', async () => {
	const t = await setup();
	// The word, then one draw per letter: the order is turned round
	t.rolls.push(0, 0.5, 0.4, 0.3, 0.2, 0.1);
	await t.set('scramble', { onlyOwn: true, words: 'sable\nvolcan', points: 5 });
	assert.match(t.texts()[0], /\*\*ELBAS\*\*/);
	assert.ok(!JSON.stringify(await t.state('scramble')).includes('sable'));
	await t.say(BOB, 'fable');
	await Promise.all([t.say(BOB, 'Sable !'), t.say(ALICE, 'sable')]);
	assert.deepEqual(await t.points(), { [BOB]: [5, 1] });
	const { length } = t.executor.messages;
	t.advance(30 * MINUTE);
	await t.features.tick();
	assert.equal(t.executor.messages.length, length, 'nobody wrote');
	await t.say(CAROL, 'je cherche');
	await t.features.tick();
	assert.match(t.texts().at(-1), /commence par \*\*VO\*\*/);
	await t.features.tick();
	assert.match(t.texts().at(-2), /c’était \*\*volcan\*\*/);
	assert.match(t.texts().at(-1), /Quel mot se cache/);
});

test('quiz: accents and articles forgiven, next question only when someone wrote', async () => {
	const t = await setup();
	await t.set('quiz', { onlyOwn: true, questions: 'Capitale de la France ? | Paris ; Paname\nCouleur du ciel ? | bleu', points: 10, minutes: 10 });
	assert.ok(!/Paris|Paname/.test(JSON.stringify((await t.state('quiz')))));
	await t.say(ALICE, 'Lyon');
	await Promise.all([t.say(ALICE, 'C’est PARIS !'), t.say(BOB, 'paname')]);
	assert.deepEqual(await t.points(), { [ALICE]: [10, 1] });
	assert.match(t.texts().at(-1), /Couleur du ciel/);
	const { length } = t.executor.messages;
	t.advance(60 * MINUTE);
	await t.features.tick();
	assert.equal(t.executor.messages.length, length, 'nobody wrote: the question stays');
	await t.say(BOB, 'vert');
	await t.features.tick();
	assert.match(t.texts().at(-2), /La réponse était \*\*bleu\*\*/);
	assert.match(t.texts().at(-1), /Capitale/);
});

test('parcel: only after activity, one winner, gone after five minutes', async () => {
	const t = await setup();
	await t.set('drop', { minMinutes: 5, maxMinutes: 5, points: 10 }, TALK);
	assert.equal(t.executor.messages.length, 0);
	t.advance(6 * MINUTE);
	await t.features.tick();
	assert.equal(t.executor.messages.length, 0, 'nobody talks: nothing falls');
	await t.say(ALICE, 'salut', TALK);
	// Luck, then the five letters
	t.rolls.push(0.9, 0, 0, 0, 0, 0);
	await t.features.tick();
	assert.match(t.texts()[0], /\*\*AAAAA\*\* ramasse ce colis \*\*rare\*\*/);
	await t.features.tick();
	assert.equal(t.executor.messages.length, 1, 'one parcel at a time');
	await Promise.all([t.say(BOB, 'aaaaa', TALK), t.say(ALICE, 'AAAAA', TALK)]);
	assert.deepEqual(await t.points(), { [BOB]: [30, 1] });

	t.advance(6 * MINUTE);
	await t.say(ALICE, 'encore', TALK);
	await t.features.tick();
	const parcels = t.executor.messages.length;
	t.advance(5 * MINUTE + 1000);
	await t.say(ALICE, 'AAAAA', TALK);
	assert.deepEqual(await t.points(), { [BOB]: [30, 1] }, 'too late');
	const removed = t.executor.deleted.length;
	await t.features.tick();
	assert.equal(t.executor.deleted.length, removed + 1, 'the parcel is removed');
	assert.equal(t.executor.messages.length, parcels);
});

test('one game per channel, the parcel falls next to any other', async () => {
	const t = await setup();
	await t.set('quiz');
	for (const kind of [...Object.keys(GAMES).filter(k => !['quiz', 'drop'].includes(k)), 'counting', 'oneword', 'mediaonly']) {
		await assert.rejects(t.set(kind), ValidationError, kind);
	}
	await t.set('drop');
	await t.set('quiz', { points: 20 });
	assert.equal(t.texts().length, 1, 'new settings do not ask another question');
});

test('one word each: two words at the same moment are both kept, never two from one person', async () => {
	const t = await setup();
	await t.set('oneword');
	await Promise.all([t.say(ALICE, 'Il'), t.say(BOB, 'était')]);
	assert.deepEqual((await t.state('oneword')).words, ['Il', 'était']);
	await Promise.all([t.say(ALICE, 'une'), t.say(ALICE, 'fois')]);
	assert.deepEqual((await t.state('oneword')).words, ['Il', 'était', 'une']);
});

test('a round won while the minute task runs starts one new round only', async () => {
	const t = await setup();
	await t.set('quiz', { onlyOwn: true, questions: 'Un ? | un\nDeux ? | deux\nTrois ? | trois\nQuatre ? | quatre' });
	during(t.executor, /Bonne réponse/, () => t.features.tick());
	await t.say(ALICE, 'un');
	assert.equal(t.executor.messages.filter(m => m.payload.embed.title === '❓ Quiz').length, 2);
});

test('settings saved in another channel during a win do not bring the old answer back', async () => {
	const t = await setup();
	await t.set('quiz', { onlyOwn: true, questions: 'Un ? | un\nDeux ? | deux' });
	during(t.executor, /Bonne réponse/, () => t.set('counting', {}, TALK));
	await t.say(ALICE, 'un');
	await t.say(BOB, 'un');
	assert.equal((await t.points())[BOB], undefined, 'already answered');
	await t.say(BOB, 'deux');
	assert.deepEqual((await t.points())[BOB], [10, 1], 'the question on screen is the one expected');
});

test('a game that could not write starts once the channel is open to the bot', async () => {
	const t = await setup();
	t.executor.failOn.add(GAME);
	await assert.rejects(t.set('guess'), /n’a pas pu démarrer/);
	t.executor.failOn.delete(GAME);
	await t.set('guess');
	assert.match(t.texts().at(-1) ?? '', /Je pense à un nombre/);
});

async function erased(t) {
	await t.set('counting');
	for (const [who, said] of [[ALICE, '1'], [BOB, '2'], [ALICE, '3'], [BOB, '4']]) await t.say(who, said);
	await t.erase(1);
	assert.equal((await t.state('counting')).count, 4, 'in the middle: the rest stands');
	assert.deepEqual(await t.points(), { [ALICE]: [1, 0], [BOB]: [2, 0] });
	await t.erase(0);
	const state = await t.state('counting');
	assert.deepEqual([state.count, state.best, state.lastUserId], [2, 2, BOB], 'the one deleted before goes too');
	assert.equal(state.trail, undefined);
	assert.match(t.executor.messages.at(-1).payload.content, /Les 2 derniers messages.*nombre est \*\*3\*\*/);
	await t.erase(0);
	assert.deepEqual(await t.points(), { [ALICE]: [1, 0], [BOB]: [1, 0] }, 'taken back once only');
	await t.say(ALICE, '5');
	assert.equal((await t.state('counting')).count, 2, 'answering a message that has just gone breaks nothing');
	await t.say(ALICE, '3');
	assert.equal((await t.state('counting')).count, 3);
	t.advance(MINUTE);
	await t.say(BOB, '9');
	assert.equal((await t.state('counting')).count, 0);
	await t.erase([2, 1, 0]);
	assert.equal((await t.state('counting')).count, 0, 'a broken series does not come back');
	assert.deepEqual(await t.points(), { [ALICE]: [1, 0], [BOB]: [1, 0] });
}

test('deleted messages no longer count', async () => erased(await setup()));

test('database: deleted messages no longer count', async () => {
	const t = await setupDatabase();
	await erased(t);
	t.advance(60 * DAY);
	await t.features.tick();
	assert.deepEqual(await t.db.prepare('SELECT * FROM channel_game_plays').all(), []);
	assert.deepEqual(t.warnings, []);
});

test('deleted messages: word chain, sentence and rounds won', async () => {
	const t = await setup();
	await t.set('wordchain', { resetOnFail: true });
	await t.say(ALICE, 'enquete');
	await t.say(BOB, 'essor');
	await t.erase(0);
	assert.deepEqual([(await t.state('wordchain')).last, (await t.state('wordchain')).length], ['enquete', 2]);
	assert.match(t.executor.messages.at(-1).payload.content, /un mot en \*\*E\*\*/);
	await t.say(BOB, 'essor');
	assert.equal((await t.state('wordchain')).length, 3, 'the word can be played again');

	await t.features.remove(chief, GAME, 'wordchain');
	await t.set('oneword');
	for (const [who, said] of [[ALICE, 'Il'], [BOB, 'vilain'], [CAROL, 'était']]) await t.say(who, said);
	await t.erase(1);
	const story = await t.state('oneword');
	assert.deepEqual([story.words, story.authors, story.lastUserId], [['Il', 'était'], [ALICE, CAROL], CAROL]);

	await t.features.remove(chief, GAME, 'oneword');
	await t.set('quiz', { onlyOwn: true, questions: 'Un ? | un\nDeux ? | deux' });
	const before = (await t.points())[BOB];
	await t.say(BOB, 'un');
	await t.erase(0);
	assert.deepEqual((await t.points())[BOB], before, 'points and win taken back');
});

test('deleted while the bot is still busy with it: nothing is counted', async () => {
	const t = await setup();
	await t.set('counting');
	await Promise.all([t.say(ALICE, '1'), t.erase(0)]);
	await Promise.all([t.say(BOB, '1'), t.erase(0)]);
	assert.equal((await t.state('counting')).count ?? 0, 0);
	assert.deepEqual(await t.points(), {});
});

test('forbidden words: removed, not counted, the series stands', async () => {
	const t = await setup();
	await t.set('counting');
	await t.say(ALICE, '1');
	for (const said of ['2 connard', '2 C0NNARD', '2 p.u.t.e', '2 PUUUUTE', '2 putes', '2 fils  de pute']) {
		const { length } = t.executor.deleted;
		await t.say(BOB, said);
		assert.equal(t.executor.deleted.length, length + 1, said);
		assert.match(t.executor.temporary.at(-1).content, /interdit/, said);
	}
	assert.equal((await t.state('counting')).count, 1);
	await t.say(BOB, '2 députe computer');
	assert.equal((await t.state('counting')).count, 2, 'never inside another word');

	assert.deepEqual(await t.features.setBannedWords(chief, MAIN, { words: 'Pastèque, melon\npasteque;x; ', common: false }), { common: false, words: ['pasteque', 'melon'] });
	await t.say(ALICE, '3 pastèques');
	assert.equal((await t.state('counting')).count, 2);
	await t.say(ALICE, '3 connard');
	assert.equal((await t.state('counting')).count, 3, 'the common list is off');
	await assert.rejects(t.features.setBannedWords({ id: ALICE, can: () => false }, MAIN, { words: '' }), /Permission manquante/);

	const { length } = t.executor.deleted;
	const edit = content => t.features.onEdit({ channelId: GAME, messageId: '1', authorId: ALICE, bot: false, self: false, content });
	await edit('3 ok');
	assert.equal(t.executor.deleted.length, length);
	await edit('3 melon');
	assert.equal(t.executor.deleted.length, length + 1, 'an edit does not get round it');
});

test('forbidden words: the answer asked by the bot is accepted, a conversation is left alone', async () => {
	const t = await setup();
	await t.features.setBannedWords(chief, MAIN, { words: 'sable, paris' });
	await t.set('scramble', { onlyOwn: true, words: 'sable\nvolcan', points: 5 });
	await t.say(ALICE, 'sable');
	assert.deepEqual(await t.points(), { [ALICE]: [5, 1] });
	await t.set('drop', {}, TALK);
	const { length } = t.executor.deleted;
	await t.say(ALICE, 'connard', TALK);
	assert.equal(t.executor.deleted.length, length);
});

async function scoreboard(t) {
	await t.set('counting');
	await t.say(ALICE, '1');
	t.advance(DAY);
	await t.say(BOB, '2');
	await t.say(ALICE, '3');
	t.advance(DAY);
	const board = await t.features.scoreboard(MAIN, ALICE);
	assert.deepEqual([board.streak, board.playedToday], [2, false], 'today not played yet does not break the series');
	assert.deepEqual(board.top.map(r => [r.userId, r.points, r.wins]), [[ALICE, 2, 0], [BOB, 1, 0]]);
	assert.deepEqual([board.week.rank, board.week.points], [1, 2]);
	assert.deepEqual(board.channels, [{ channelId: GAME, label: 'Compteur' }]);
	// The next week: the week is empty, the total stays, the series is over
	t.advance(5 * DAY);
	const later = await t.features.scoreboard(MAIN, ALICE);
	assert.deepEqual([later.week, later.all.points, later.streak, later.top], [null, 2, 0, []]);
	assert.equal((await t.features.scoreboard(MAIN, CAROL)).all, null);
}

test('scoreboard: week, total, days in a row', async () => scoreboard(await setup()));

test('database: scoreboard on the real tables', async () => scoreboard(await setupDatabase()));

test('database: every kind of game is accepted, points add up by day, the state is stored', async () => {
	const t = await setupDatabase();
	for (const kind of Object.keys(GAMES)) {
		await t.set(kind);
		await t.features.remove(chief, GAME, kind);
	}
	t.rolls.push(0.41);
	await t.set('guess', { max: 100, points: 10 });
	await Promise.all([t.say(ALICE, '42'), t.say(BOB, '42')]);
	await t.say(ALICE, '1');
	const rows = await t.db.prepare('SELECT user_id, day, game, points, wins FROM channel_game_scores').all();
	assert.deepEqual(rows, [{ user_id: ALICE, day: '2026-12-09', game: 'guess', points: 20, wins: 2 }]);
	const row = await t.db.prepare('SELECT state FROM channel_features WHERE channel_id = ? AND kind = ?').get(GAME, 'guess');
	assert.equal(JSON.parse(row.state).rounds, 2);
	assert.deepEqual(t.warnings, []);
});
