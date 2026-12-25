import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withNetwork, ALICE, BOB, MAIN } from '../helpers.js';
import { ForbiddenError } from '../../src/core/errors.js';
import { createFeedback } from '../../src/core/feedback.js';

const MEMBER = '300000000000000001';
const C_PUBLIC = '610000000000000001';
const C_STAFF = '610000000000000002';
const C_REVIEW = '610000000000000003';

async function setup() {
	let clock = Date.now();
	const ctx = await withNetwork();
	const { core, executor, owner } = ctx;
	const feedback = createFeedback({ db: core.db, network: core.network, ranks: core.ranks, audit: core.audit, executor, logger: { warn: () => undefined }, now: () => clock, panelDelayMs: 20 });
	const modo = await core.ranks.create(owner, { name: 'Modo', level: 20, permissions: ['feedback.manage', 'feedback.staff'] });
	await core.ranks.assignDirect(owner, ALICE, modo.id);
	const submit = async (box, userId, values, options) => {
		const { step } = await feedback.startSubmit(box.id, userId, MAIN, options);
		const result = await feedback.submitStep(box.id, userId, step, values);
		return await feedback.create({ boxId: box.id, guildId: MAIN, userId, userName: 'lea', answers: result.answers, anonymous: result.anonymous });
	};
	return { ...ctx, feedback, submit, advance: (ms) => { clock += ms; } };
}

test('suggestion: form, publication with a thread, votes, status with reason, DM, thread locked', async () => {
	const { feedback, submit, owner, executor } = await setup();
	const box = await feedback.createBox(owner, MAIN, { preset: 'suggestions', config: { channelId: C_PUBLIC, cooldownMinutes: 10 } });
	const item = await submit(box, MEMBER, { title: 'Un casino en ville', details: 'Avec des jeux de cartes' });
	assert.equal(item.number, 1);
	assert.equal(item.title, 'Un casino en ville');
	assert.equal(item.threadId, '770000000000000001');
	await assert.rejects(feedback.startSubmit(box.id, MEMBER, MAIN), /Attends encore/);

	await feedback.vote(item.id, ALICE, 1);
	await feedback.vote(item.id, BOB, 1);
	const { item: voted } = await feedback.vote(item.id, '300000000000000009', -1);
	assert.deepEqual([voted.up, voted.down], [2, 1]);
	assert.equal((await feedback.vote(item.id, BOB, 1)).removed, true, 'the same vote twice removes it');
	await assert.rejects(feedback.vote(item.id, MEMBER, 1), /ta propre proposition/);

	await assert.rejects(feedback.setStatus(MEMBER, item.id, 'accepted'), ForbiddenError);
	const accepted = await feedback.setStatus(ALICE, item.id, 'accepted', { reason: 'Prévu pour la v2' });
	assert.equal(accepted.statusReason, 'Prévu pour la v2');
	assert.match(executor.dms.at(-1)[1], /sur \*\*Main\*\*[\s\S]*Acceptée[\s\S]*Prévu pour la v2/);
	assert.deepEqual(executor.lockedThreads, ['770000000000000001']);
	await assert.rejects(feedback.vote(item.id, ALICE, 1), /close/);
});

test('review before publication, anonymous posts', async () => {
	const { feedback, submit, owner, executor } = await setup();
	const box = await feedback.createBox(owner, MAIN, { preset: 'suggestions', config: { channelId: C_PUBLIC, reviewChannelId: C_REVIEW, anonymousAllowed: true, cooldownMinutes: 0 } });
	const item = await submit(box, MEMBER, { title: 'Idée' }, { anonymous: true });
	assert.equal(item.approved, false);
	assert.equal(item.anonymous, true);
	assert.equal(executor.reviews.length, 1);
	const published = await feedback.review(ALICE, item.id, true);
	assert.equal(published.channelId, C_PUBLIC);
	assert.deepEqual(executor.dms.at(-1)[0], MEMBER);
	assert.match(executor.dms.at(-1)[1], /« Idée »[\s\S]*sur \*\*Main\*\* a été validée/);
	const other = await submit(box, BOB, { title: 'Mauvaise idée' });
	assert.equal(await feedback.review(ALICE, other.id, false), null);
	assert.match(executor.dms.at(-1)[1], /sur \*\*Main\*\* n’a pas été retenue/);
	assert.equal((await feedback.list(owner, { boxId: box.id })).length, 1);
});

test('staff bugs: reserved to the staff, urgency ping, assignment, reminder after the delay', async () => {
	const { feedback, submit, owner, executor, advance } = await setup();
	const box = await feedback.createBox(owner, MAIN, {
		preset: 'staff',
		config: { channelId: C_STAFF, urgencies: [{ key: 'critical', label: 'Critique', color: '#e5484d', slaMinutes: 30, pingRoleIds: ['800000000000000099'] }, { key: 'low', label: 'Basse', slaMinutes: 0 }] },
	});
	await assert.rejects(feedback.startSubmit(box.id, MEMBER, MAIN), ForbiddenError);
	const bug = await submit(box, ALICE, { title: 'Le bot ne répond plus', details: 'Depuis 10 h', urgency: ['critical'] });
	assert.equal(bug.urgency, 'critical');
	assert.deepEqual(executor.feedbackMessages.at(-1).pingRoleIds, ['800000000000000099']);
	await assert.rejects(async () => feedback.list({ can: () => false }, { boxId: box.id }), ForbiddenError);

	advance(31 * 60_000);
	await feedback.tick();
	assert.match(executor.messages.at(-1).payload.content, /Critique.*toujours sans personne/);
	await feedback.tick();
	assert.equal(executor.messages.length, 1, 'only one reminder');

	const assigned = await feedback.assign(ALICE, bug.id);
	assert.equal(assigned.assigneeId, ALICE);
	assert.equal(assigned.status, 'assigned');
});

test('who did what: publisher, status changes with their author, voters for the handlers only', async () => {
	const { feedback, submit, owner, core } = await setup();
	const box = await feedback.createBox(owner, MAIN, { preset: 'suggestions', config: { channelId: C_PUBLIC, reviewChannelId: C_REVIEW, cooldownMinutes: 0 } });
	const item = await submit(box, MEMBER, { title: 'Idée' });
	const published = await feedback.review(ALICE, item.id, true);
	assert.equal(published.approvedBy, ALICE);
	assert.ok(published.approvedAt);
	await feedback.vote(item.id, BOB, 1);
	await feedback.setStatus(ALICE, item.id, 'accepted', { reason: 'Oui' });

	const details = await feedback.details(owner, item.id);
	assert.deepEqual(details.history.map(h => [h.key, h.by]), [[box.config.statuses[0].key, MEMBER], ['accepted', ALICE]]);
	assert.equal(details.history[1].status.key, 'accepted');
	assert.equal(details.history[1].reason, 'Oui');
	assert.deepEqual(details.voters.map(v => [v.userId, v.value]), [[BOB, 1]]);

	const viewer = await core.ranks.create(owner, { name: 'Lecteur', level: 5, permissions: ['feedback.view'] });
	await core.ranks.assignDirect(owner, BOB, viewer.id);
	const bob = await core.ranks.resolve(BOB);
	assert.equal((await feedback.details(bob, item.id)).voters, null, 'voters hidden without feedback.manage');
});

test('box type: /proposer lists suggestion boxes, /bug the bug ones (staff box for the staff only); old boxes guessed from their name', async () => {
	const { feedback, owner, core } = await setup();
	const ideas = await feedback.createBox(owner, MAIN, { preset: 'suggestions' });
	const bugs = await feedback.createBox(owner, MAIN, { preset: 'bugs' });
	const staff = await feedback.createBox(owner, MAIN, { preset: 'staff' });
	assert.deepEqual([ideas.config.type, bugs.config.type, staff.config.type], ['suggestion', 'bug', 'bug']);
	assert.deepEqual((await feedback.boxesFor(MAIN, 'suggestion', MEMBER)).map(b => b.id), [ideas.id]);
	assert.deepEqual((await feedback.boxesFor(MAIN, 'bug', MEMBER)).map(b => b.id), [bugs.id], 'the staff box is hidden from members');
	assert.deepEqual((await feedback.boxesFor(MAIN, 'bug', ALICE)).map(b => b.id), [bugs.id, staff.id]);

	// A box saved before the type existed
	const legacy = { ...ideas.config };
	delete legacy.type;
	await core.db.prepare('UPDATE feedback_boxes SET name = ?, config = ? WHERE id = ?').run('Reports de bugs RP', JSON.stringify(legacy), ideas.id);
	assert.equal((await feedback.getBox(ideas.id)).config.type, 'bug');
	// The type can be changed, never for the staff box
	assert.equal((await feedback.updateBox(owner, bugs.id, { config: { ...bugs.config, type: 'suggestion' } })).config.type, 'suggestion');
	assert.equal((await feedback.updateBox(owner, staff.id, { config: { ...staff.config, type: 'suggestion' } })).config.type, 'bug');
});

test('panel kept at the bottom: posted again once after a burst of messages, the old one removed', async () => {
	const { feedback, owner, executor } = await setup();
	const wait = () => new Promise(resolve => { setTimeout(resolve, 200); });
	let box = await feedback.createBox(owner, MAIN, { preset: 'suggestions', config: { channelId: C_PUBLIC } });
	box = await feedback.updateBox(owner, box.id, { config: box.config, panelChannelId: C_PUBLIC });
	const first = (await feedback.publishPanel(owner, box.id)).panelMessageId;

	await feedback.onMessage({ channelId: C_PUBLIC });
	await feedback.onMessage({ channelId: C_PUBLIC });
	await feedback.onMessage({ channelId: C_STAFF });
	await wait();
	const moved = (await feedback.getBox(box.id)).panelMessageId;
	assert.notEqual(moved, first);
	assert.deepEqual(executor.feedbackPanels, [C_PUBLIC, C_PUBLIC], 'published, then moved once');
	assert.deepEqual(executor.deleted.at(-1), [C_PUBLIC, first]);

	await feedback.updateBox(owner, box.id, { config: { ...box.config, panelAtBottom: false }, panelChannelId: C_PUBLIC });
	await feedback.onMessage({ channelId: C_PUBLIC });
	await wait();
	assert.equal((await feedback.getBox(box.id)).panelMessageId, moved);
});

test('publication channel: locked once, given back when no box wants it, refusal shown and tried again on save', async () => {
	const { feedback, owner, executor } = await setup();
	const ideas = await feedback.createBox(owner, MAIN, { preset: 'suggestions', config: { channelId: C_PUBLIC } });
	const bugs = await feedback.createBox(owner, MAIN, { preset: 'bugs', config: { channelId: C_PUBLIC } });
	const staff = await feedback.createBox(owner, MAIN, { preset: 'staff', config: { channelId: C_STAFF } });
	assert.deepEqual([ideas.config.lockChannel, bugs.config.lockChannel, staff.config.lockChannel], [true, true, false]);
	await feedback.tick();
	await feedback.tick();
	assert.deepEqual(executor.feedbackLocks, [[C_PUBLIC, true]]);

	await feedback.deleteBox(owner, bugs.id);
	await feedback.tick();
	assert.equal(executor.feedbackLocks.length, 1, 'the other box still wants it');
	await feedback.updateBox(owner, ideas.id, { config: { ...ideas.config, lockChannel: false } });
	await feedback.tick();
	assert.deepEqual(executor.feedbackLocks.at(-1), [C_PUBLIC, false, [{ id: 'everyone', type: 0, perms: { SendMessages: null } }]]);

	executor.failOn.add(C_PUBLIC);
	await feedback.updateBox(owner, ideas.id, { config: ideas.config });
	await feedback.tick();
	assert.deepEqual(await feedback.lockErrors(), { [C_PUBLIC]: 'Missing Permissions' });
	executor.failOn.delete(C_PUBLIC);
	await feedback.tick();
	assert.equal(executor.feedbackLocks.length, 2, 'not tried again every minute');
	await feedback.updateBox(owner, ideas.id, { config: ideas.config });
	await feedback.tick();
	assert.deepEqual(await feedback.lockErrors(), {});
	assert.deepEqual(executor.feedbackLocks.at(-1), [C_PUBLIC, true]);
});
