import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withNetwork, ALICE, BOB, MAIN, OTHER, OWNER } from '../helpers.js';
import { ForbiddenError, ValidationError } from '../../src/core/errors.js';
import { normalizePanelConfig } from '../../src/core/roleClaims.js';
import { roleClaimPayload, rolePanelPayload, roleRequestModal } from '../../src/bot/roleClaimsUi.js';

const NEWS = '800000000000000301';
const LEGAL = '800000000000000302';
const ILLEGAL = '800000000000000303';
const ADMIN = '800000000000000304';
const RECRUITER = '800000000000000305';
const CHANNEL = '610000000000000301';
const STAFF = '610000000000000302';
const NEWS_THERE = '800000000000000401';

const role = (id, name, extra = {}) => ({ id, name, color: '#000000', editable: true, dangerous: false, position: 1, ...extra });

async function setup(config = {}) {
	const ctx = await withNetwork();
	const { core, executor, owner } = ctx;
	executor.roles.set(MAIN, [role(NEWS, 'Annonces'), role(LEGAL, 'Légal'), role(ILLEGAL, 'Illégal'), role(ADMIN, 'Admin', { dangerous: true }), role(RECRUITER, 'Recruteur')]);
	executor.channels.set(CHANNEL, { guildId: MAIN, name: 'roles' });
	executor.channels.set(STAFF, { guildId: MAIN, name: 'demandes' });
	executor.memberRoles.set(`${MAIN}:${BOB}`, []);
	executor.memberRoles.set(`${MAIN}:${ALICE}`, [RECRUITER]);
	const panel = await core.roleClaims.save(owner, MAIN, {
		name: 'Rôles', enabled: true, channelId: CHANNEL,
		config: {
			review: { guildId: MAIN, channelId: STAFF }, reviewerRoleIds: [RECRUITER], pingReviewers: true,
			entries: [{ roleId: NEWS, mode: 'free' }, { roleId: LEGAL, mode: 'review', days: 30 }, { roleId: ILLEGAL, mode: 'free' }],
			...config,
		},
	});
	const pick = (roleId, userId = BOB) => ({ panelId: panel.id, guildId: MAIN, userId, roleId });
	const held = (userId = BOB) => executor.memberRoles.get(`${MAIN}:${userId}`);
	return { ...ctx, claims: core.roleClaims, panel, pick, held };
}

test('role claims: a panel is posted, edited in place, moved and taken offline', async () => {
	const { claims, panel, executor, owner } = await setup();
	assert.equal(panel.error, null);
	assert.ok(panel.messageId);
	assert.deepEqual(executor.rolePanels[0].panel.entries.map(e => e.label), ['Annonces', 'Légal', 'Illégal'], 'the role names by default');
	const again = await claims.save(owner, MAIN, { ...panel, name: 'Rôles 2' });
	assert.equal(again.messageId, panel.messageId);
	const moved = await claims.save(owner, MAIN, { ...again, channelId: STAFF });
	assert.notEqual(moved.messageId, panel.messageId);
	assert.deepEqual(executor.deleted.at(-1), [CHANNEL, panel.messageId]);
	const off = await claims.save(owner, MAIN, { ...moved, enabled: false });
	assert.equal(off.messageId, null);
	assert.deepEqual(executor.deleted.at(-1), [STAFF, moved.messageId]);

	executor.failOn.add(CHANNEL);
	const failed = await claims.save(owner, MAIN, { ...off, enabled: true, channelId: CHANNEL });
	assert.match(failed.error, /non posté/, 'saved, with the reason');
});

test('role claims: a dangerous role is never offered, even by the owner', async () => {
	const { claims, owner, panel } = await setup();
	await assert.rejects(claims.save(owner, MAIN, { ...panel, config: { ...panel.config, entries: [{ roleId: ADMIN }] } }), ForbiddenError);
	await assert.rejects(claims.save({ id: ALICE, can: () => false }, MAIN, panel), ForbiddenError);
	assert.throws(() => normalizePanelConfig({ entries: Array.from({ length: 26 }, (_, i) => ({ roleId: String(800000000000001000n + BigInt(i)) })) }), ValidationError);
});

test('role claims: a free role is taken, then given back', async () => {
	const { claims, pick, held } = await setup();
	assert.deepEqual(await claims.prepare(pick(NEWS)), { kind: 'ready' });
	await claims.take(pick(NEWS));
	assert.deepEqual(held(), [NEWS]);
	assert.deepEqual(await claims.prepare(pick(NEWS)), { kind: 'held', removable: true });
	await claims.drop(pick(NEWS));
	assert.deepEqual(held(), []);
	await assert.rejects(claims.take(pick(LEGAL)), /se demande au staff/, 'the review cannot be skipped');
	await assert.rejects(claims.take(pick(RECRUITER)), /plus proposé/);
	await assert.rejects(claims.take({ ...pick(NEWS), guildId: OTHER }), /plus proposé/);
});

test('role claims: a request is reviewed by the chosen roles, once, never by its author', async () => {
	const { claims, pick, held, executor, core } = await setup();
	const step = await claims.prepare(pick(LEGAL));
	assert.equal(step.kind, 'form');
	assert.equal(step.questions.length, 1, 'a question by default');
	await assert.rejects(claims.submit({ ...pick(LEGAL), answers: [''] }), /obligatoires/);
	const claim = await claims.submit({ ...pick(LEGAL), answers: ['Je suis avocat'] });
	assert.equal((await claims.prepare(pick(LEGAL))).kind, 'pending');
	await assert.rejects(claims.submit({ ...pick(LEGAL), answers: ['encore'] }), /déjà une demande/);
	assert.deepEqual(executor.roleClaimMessages[0].options.pingRoleIds, [RECRUITER]);

	const alice = { userId: ALICE, guildId: MAIN, roleIds: [RECRUITER] };
	await assert.rejects(claims.reviewByButton({ userId: BOB, guildId: MAIN, roleIds: [RECRUITER] }, claim.id, true), /ta propre demande/);
	await assert.rejects(claims.reviewByButton({ ...alice, roleIds: [] }, claim.id, true), ForbiddenError);
	await assert.rejects(claims.reviewByButton({ ...alice, guildId: OTHER }, claim.id, true), ForbiddenError, 'the role counts on the server of the requests only');
	const results = await Promise.allSettled([claims.reviewByButton(alice, claim.id, true), claims.reviewByButton(alice, claim.id, false)]);
	assert.equal(results.filter(r => r.status === 'fulfilled').length, 1, 'decided once');
	const [stored] = await claims.claims(await core.ranks.resolve(OWNER), { guildId: MAIN });
	assert.equal(held().includes(LEGAL), stored.status === 'approved');
});

test('role claims: accepted for a limited time, refused with a wait, nothing lost when the member left', async () => {
	const { claims, pick, held, owner, executor, core } = await setup();
	const first = await claims.submit({ ...pick(LEGAL), answers: ['x'] });
	await claims.review(owner, first.id, false, 'Pas encore');
	assert.match(executor.dms.at(-1)[1], /refusée[\s\S]*Pas encore/);
	await assert.rejects(claims.prepare(pick(LEGAL)), /réessayer/);
	await core.db.prepare('UPDATE role_claims SET reviewed_at = 0 WHERE id = ?').run(first.id);

	const second = await claims.submit({ ...pick(LEGAL), answers: ['x'] });
	const addRole = executor.addRole;
	executor.addRole = async () => 'not_member';
	await assert.rejects(claims.review(owner, second.id, true), /pas sur ce serveur/);
	assert.equal((await claims.claims(owner, { status: 'pending' })).length, 1, 'still waiting');
	executor.addRole = addRole;
	await claims.review(owner, second.id, true);
	assert.deepEqual(held(), [LEGAL]);
	assert.equal((await core.moderation.listTempRoles({ userId: BOB })).length, 1);
});

test('role claims: one role at a time, limits and conditions', async () => {
	const { claims, pick, held, executor, owner, panel } = await setup({ maxRoles: 1 });
	await claims.take(pick(NEWS));
	await claims.take(pick(ILLEGAL));
	assert.deepEqual(held(), [ILLEGAL], 'the new one replaces the old one');

	await claims.save(owner, MAIN, { ...panel, config: { ...panel.config, maxRoles: 0, blockedRoleIds: [RECRUITER], entries: [{ roleId: NEWS, requiredRoleIds: [LEGAL] }] } });
	await assert.rejects(claims.take(pick(NEWS)), /Il te faut/);
	await assert.rejects(claims.take(pick(NEWS, ALICE)), /t’empêche/);
	executor.memberRoles.set(`${MAIN}:${BOB}`, [LEGAL]);
	await claims.take(pick(NEWS));
	assert.deepEqual(held(), [LEGAL, NEWS]);
});

test('role claims: copy to another server by role name, removal cancels what waits', async () => {
	const { claims, owner, core, executor, panel, pick } = await setup();
	await core.network.activate?.(owner, OTHER);
	if ((await core.network.find(OTHER)).status !== 'active') await core.db.prepare('UPDATE guilds SET status = \'active\' WHERE id = ?').run(OTHER);
	core.network.invalidate();
	executor.roles.set(OTHER, [role(NEWS_THERE, 'annonces')]);
	const copy = await claims.copy(owner, panel.id, OTHER);
	assert.deepEqual(copy.panel.config.entries.map(e => e.roleId), [NEWS_THERE]);
	assert.deepEqual(copy.missing, ['Légal', 'Illégal']);
	assert.equal(copy.panel.enabled, false);

	const claim = await claims.submit({ ...pick(LEGAL), answers: ['x'] });
	await claims.remove(owner, panel.id);
	const stored = (await claims.claims(owner)).find(c => c.id === claim.id);
	assert.equal(stored.status, 'cancelled');
	assert.equal((await claims.panels(owner, MAIN)).length, 0);
});

test('role claims: messages within the limits of Discord', () => {
	const entries = Array.from({ length: 25 }, (_, i) => ({ roleId: String(800000000000001000n + BigInt(i)), label: 'x'.repeat(80), description: 'd'.repeat(100), emoji: '🎭', mode: i % 2 ? 'review' : 'free' }));
	const panel = { id: 1, ...normalizePanelConfig({ description: 'x'.repeat(2000) }), entries };
	const menu = rolePanelPayload(panel);
	assert.ok(menu.embeds[0].toJSON().description.length <= 4096);
	assert.equal(menu.components[0].toJSON().components[0].options.length, 25);
	assert.equal(rolePanelPayload({ ...panel, display: 'buttons' }).components.length, 5);
	const claim = { id: 1, userId: BOB, roleName: 'x', days: 0, status: 'pending', createdAt: 0, answers: Array.from({ length: 5 }, () => ({ question: 'q', answer: 'a'.repeat(1000) })) };
	assert.equal(roleClaimPayload({ claim, guildName: 'Main' }).components[0].toJSON().components.length, 2);
	assert.equal(roleRequestModal({ panelId: 1, roleId: NEWS, label: 'x'.repeat(80), questions: [{ label: 'q', long: true, required: true }] }).toJSON().title.length, 45);
});
