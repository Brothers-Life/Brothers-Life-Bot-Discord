import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withNetwork, ALICE, MAIN, OTHER } from '../helpers.js';
import { ForbiddenError } from '../../src/core/errors.js';
import { createServerLinks, parseInvite } from '../../src/core/serverLinks.js';

const C_MAIN = '610000000000000001';
const C_MAIN_2 = '610000000000000002';
const C_OTHER = '620000000000000001';
const HOUR = 3600_000;

async function setup() {
	let clock = Date.now();
	const ctx = await withNetwork();
	const { core, executor, owner } = ctx;
	await core.network.activate(owner, OTHER);
	const mosaics = [];
	const mosaic = async (tiles) => {
		mosaics.push(tiles);
		if (tiles.some(t => t.name === 'Cassé')) throw new Error('canvas');
		return Buffer.from('png');
	};
	const links = createServerLinks({ db: core.db, network: core.network, audit: core.audit, executor, logs: core.logs, logger: { warn: () => undefined }, now: () => clock, mosaic });
	return { ...ctx, links, mosaics, advance: (ms) => { clock += ms; } };
}

const only = (executor, channelId) => [...(executor.posted.get(channelId)?.values() ?? [])];
const LIST = { content: '', embed: { enabled: true, title: 'Nos serveurs', description: '{links}' } };
const board = (patch = {}) => ({ name: 'Nos serveurs', guildId: MAIN, channelId: C_MAIN, layout: 'list', payload: LIST, ...patch });

test('invite links are read from a URL or a bare code', () => {
	assert.equal(parseInvite('https://discord.gg/brothers'), 'brothers');
	assert.equal(parseInvite('discord.com/invite/Ab-12/'), 'Ab-12');
	assert.equal(parseInvite('  brothers '), 'brothers');
	assert.equal(parseInvite('https://example.com/brothers'), null);
	assert.equal(parseInvite(''), null);
});

test('a board lists the other listed servers, with a button each', async () => {
	const { links, owner, executor } = await setup();
	// Nothing is listed until someone says so: a staff server never leaks by default
	const created = await links.create(owner, board());
	assert.equal(created.result.ok, true);
	assert.match(only(executor, C_MAIN)[0].embed.description, /Aucun autre serveur/);
	assert.deepEqual(only(executor, C_MAIN)[0].buttons, []);
	assert.equal(executor.createdInvites.length, 0);

	const saved = await links.saveServer(owner, OTHER, { listed: true, label: 'Brothers Life Staff', description: 'Le serveur de l’équipe', emoji: '🛡️' });
	assert.equal(saved.server.inviteUrl, 'https://discord.gg/auto1');
	await links.saveServer(owner, MAIN, { listed: true });

	const messages = only(executor, C_MAIN);
	assert.equal(messages.length, 1, 'edited in place');
	assert.equal(messages[0].embed.description, '🛡️ **[Brothers Life Staff](https://discord.gg/auto1)** — Le serveur de l’équipe');
	assert.deepEqual(messages[0].buttons, [{ label: 'Brothers Life Staff', url: 'https://discord.gg/auto1', emoji: '🛡️' }]);

	// Same content: nothing is sent to Discord
	const calls = executor.calls.length;
	await links.tick();
	assert.equal(executor.calls.length, calls);
});

test('own server, chosen servers, line template and server without description', async () => {
	const { links, owner, executor } = await setup();
	await links.saveServer(owner, MAIN, { listed: true });
	await links.saveServer(owner, OTHER, { listed: true });
	executor.guildCounts.set(OTHER, { members: 1500, humans: 1400, bots: 100, voice: 1, boosts: 0 });
	await links.create(owner, board({
		channelId: C_OTHER,
		guildId: OTHER,
		includeSelf: true,
		buttons: false,
		compact: true,
		line: '{emoji} {name} ({members}) : {invite}\n{description}',
		payload: { content: '{count} serveurs :\n{links}', embed: { enabled: false } },
	}));
	const [message] = only(executor, C_OTHER);
	const lines = message.content.split('\n');
	assert.equal(lines[0], '2 serveurs :');
	assert.equal(lines.length, 3, 'no empty line for a missing description');
	assert.ok(lines.some(l => /\(1\s?500\) : https:\/\/discord\.gg\/auto2$/.test(l)));
	assert.deepEqual(message.buttons, [], 'buttons turned off are removed from the message');

	const chosen = await links.create(owner, board({ scope: 'selected', guildIds: [MAIN] }));
	assert.equal(chosen.result.ok, true);
	assert.match(only(executor, C_MAIN)[0].embed.description, /Aucun autre serveur/, 'the board’s own server is hidden unless asked');
	await assert.rejects(links.create(owner, board({ scope: 'selected', guildIds: [] })), /au moins un serveur/);
	await assert.rejects(links.create(owner, board({ buttons: false, payload: { content: 'Rien', embed: { enabled: false } } })), /\{links\}/);
});

test('manual links must lead to the server; permissions', async () => {
	const { core, links, owner, executor } = await setup();
	const alice = await core.ranks.resolve(ALICE);
	await assert.rejects(links.saveServer(alice, OTHER, { listed: true }), ForbiddenError);
	await assert.rejects(links.create(alice, board()), ForbiddenError);

	executor.invites.set('brothers', OTHER);
	executor.invites.set('ailleurs', '999999999999999999');
	await assert.rejects(links.saveServer(owner, OTHER, { listed: true, inviteMode: 'manual', inviteUrl: 'pas un lien !' }), /invalide/);
	await assert.rejects(links.saveServer(owner, OTHER, { listed: true, inviteMode: 'manual', inviteUrl: 'https://discord.gg/ailleurs' }), /ne mène pas/);
	const saved = await links.saveServer(owner, OTHER, { listed: true, inviteMode: 'manual', inviteUrl: 'https://discord.gg/brothers' });
	assert.equal(saved.server.inviteUrl, 'https://discord.gg/brothers');
	assert.equal(executor.createdInvites.length, 0);
	await assert.rejects(links.renewInvite(owner, OTHER), /saisi à la main/);

	executor.inviteFailures.set(MAIN, 'le bot n’a pas la permission');
	await assert.rejects(links.saveServer(owner, MAIN, { listed: true }), /Impossible de créer l’invitation/);
});

test('dead invitations are replaced, servers leaving the network disappear', async () => {
	const { core, links, owner, executor, advance } = await setup();
	await links.saveServer(owner, OTHER, { listed: true });
	await links.create(owner, board());
	assert.match(only(executor, C_MAIN)[0].embed.description, /auto1/);

	// The invitation was deleted on Discord: a new one replaces it at the next hourly check
	executor.invites.delete('auto1');
	advance(10 * 60_000);
	await links.tick();
	assert.match(only(executor, C_MAIN)[0].embed.description, /auto1/, 'checked once an hour');
	advance(HOUR);
	await links.tick();
	assert.match(only(executor, C_MAIN)[0].embed.description, /auto2/);

	const renewed = await links.renewInvite(owner, OTHER);
	assert.equal(renewed.server.inviteCode, 'auto3');
	assert.match(only(executor, C_MAIN)[0].embed.description, /auto3/);

	await core.network.remove(owner, OTHER);
	await links.tick();
	assert.match(only(executor, C_MAIN)[0].embed.description, /Aucun autre serveur/);
	assert.equal(only(executor, C_MAIN).length, 1);
});

test('moving, disabling and deleting a board; failures are kept', async () => {
	const { links, owner, executor } = await setup();
	await links.saveServer(owner, OTHER, { listed: true });
	const created = await links.create(owner, board());
	const firstId = created.messageId;
	assert.ok(firstId);

	const moved = await links.update(owner, created.id, board({ channelId: C_MAIN_2 }));
	assert.deepEqual(executor.deleted.at(-1), [C_MAIN, firstId]);
	assert.equal(only(executor, C_MAIN_2).length, 1);
	assert.notEqual(moved.messageId, null);

	const off = await links.update(owner, created.id, board({ channelId: C_MAIN_2, enabled: false }));
	assert.equal(off.messageId, null);
	assert.deepEqual(executor.deleted.at(-1), [C_MAIN_2, moved.messageId]);
	await assert.rejects(links.publish(owner, created.id), /désactivé/);

	executor.failOn.add(C_MAIN);
	const failing = await links.update(owner, created.id, board({ enabled: true }));
	assert.equal(failing.result.ok, false);
	assert.equal(failing.error, 'Missing Access');
	executor.failOn.delete(C_MAIN);
	const fixed = await links.publish(owner, created.id);
	assert.equal(fixed.error, null);

	await links.remove(owner, created.id);
	assert.deepEqual(executor.deleted.at(-1), [C_MAIN, fixed.messageId]);
	assert.deepEqual(await links.boards(), []);
});

test('display order and preview', async () => {
	const { links, owner, executor } = await setup();
	await links.saveServer(owner, MAIN, { listed: true, label: 'Principal' });
	await links.saveServer(owner, OTHER, { listed: true, label: 'Second' });
	const ordered = await links.reorder(owner, [OTHER, MAIN]);
	assert.deepEqual(ordered.map(s => s.guildId), [OTHER, MAIN]);

	const posted = executor.calls.length;
	const preview = await links.preview(owner, board({ includeSelf: true }));
	assert.deepEqual(preview.buttons.map(b => b.label), ['Second', 'Principal']);
	assert.match(preview.payload.embed.description, /^\*\*\[Second\]/);
	assert.equal(executor.calls.length, posted, 'nothing is sent');
});

test('categories sort the servers, in the list and in the buttons', async () => {
	const { core, links, owner, executor } = await setup();
	await assert.rejects(links.createCategory(await core.ranks.resolve(ALICE), { name: 'x' }), ForbiddenError);
	const illegal = await links.createCategory(owner, { name: 'Illégal', emoji: '🔫', color: '#AA0000' });
	const legal = await links.createCategory(owner, { name: 'Légal' });
	assert.equal(illegal.color, '#aa0000');
	await assert.rejects(links.createCategory(owner, { name: 'légal' }), /déjà ce nom/);
	await assert.rejects(links.createCategory(owner, { name: 'Autre', color: 'rouge' }), /Couleur/);
	await assert.rejects(links.saveServer(owner, MAIN, { listed: true, categoryId: 9999 }), /n’existe plus/);

	await links.saveServer(owner, MAIN, { listed: true, label: 'Mairie', categoryId: legal.id });
	await links.saveServer(owner, OTHER, { listed: true, label: 'Gang', categoryId: illegal.id });
	const created = await links.create(owner, board({ includeSelf: true, compact: true }));
	const read = () => only(executor, C_MAIN)[0];
	assert.equal(read().embed.description, '__**🔫 Illégal**__\n**[Gang](https://discord.gg/auto2)**\n\n__**Légal**__\n**[Mairie](https://discord.gg/auto1)**');
	assert.deepEqual(read().buttons.map(b => b.label), ['Gang', 'Mairie']);

	// Order of the categories, then a board limited to one category
	assert.deepEqual((await links.reorderCategories(owner, [legal.id, illegal.id])).map(c => c.name), ['Légal', 'Illégal']);
	assert.match(read().embed.description, /^__\*\*Légal\*\*__/);
	await links.update(owner, created.id, board({ includeSelf: true, categoryIds: [illegal.id], groupByCategory: false }));
	assert.equal(read().embed.description, '**[Gang](https://discord.gg/auto2)**');

	// A deleted category leaves its servers listed, without title when none has a category
	await links.update(owner, created.id, board({ includeSelf: true, compact: true }));
	await links.removeCategory(owner, illegal.id);
	assert.equal(read().embed.description, '__**Légal**__\n**[Mairie](https://discord.gg/auto1)**\n\n__**Autres serveurs**__\n**[Gang](https://discord.gg/auto2)**');
	await links.removeCategory(owner, legal.id);
	assert.doesNotMatch(read().embed.description, /Autres serveurs|Légal/);
	assert.equal((await links.servers()).every(s => s.categoryId === null), true);
});

test('cards: one embed with the logo per server, continued in more messages', async () => {
	const { core, links, owner, executor } = await setup();
	const gangs = await links.createCategory(owner, { name: 'Gangs', color: '#aa0000' });
	await core.db.prepare('UPDATE guilds SET icon = ? WHERE id = ?').run('https://cdn.discordapp.com/icons/1/a.png?size=64', OTHER);
	await links.saveServer(owner, OTHER, { listed: true, label: 'Gang', description: 'Les rues', categoryId: gangs.id });
	const created = await links.create(owner, board({ layout: 'cards', payload: { content: '', embed: { enabled: true, title: 'Nos serveurs', description: '{count} serveur' } } }));
	const [message] = only(executor, C_MAIN);
	assert.equal(message.embed.description, '1 serveur');
	assert.deepEqual(message.cards.map(c => [c.authorName, c.title]), [['Gangs', 'Gang']]);
	const card = message.cards[0];
	assert.equal(card.url, 'https://discord.gg/auto1');
	assert.equal(card.thumbnailUrl, 'https://cdn.discordapp.com/icons/1/a.png?size=512');
	assert.equal(card.color, '#aa0000');
	assert.equal(card.description, 'Les rues');
	assert.deepEqual(created.messageIds.length, 1);
});

test('the panel board: servers dragged between categories, categories reordered', async () => {
	const { core, links, owner, executor } = await setup();
	const legal = await links.createCategory(owner, { name: 'Légal' });
	const illegal = await links.createCategory(owner, { name: 'Illégal' });
	await links.saveServer(owner, MAIN, { listed: true, label: 'Mairie' });
	await links.create(owner, board({ includeSelf: true, compact: true }));
	await assert.rejects(links.arrange(await core.ranks.resolve(ALICE), []), ForbiddenError);
	await assert.rejects(links.arrange(owner, [{ id: 9999, items: [] }]), /supprimée/);

	// OTHER has no settings yet: it gets its category without becoming listed
	const arranged = await links.arrange(owner, [{ id: illegal.id, items: [OTHER] }, { id: legal.id, items: [MAIN] }, { id: null, items: [] }]);
	assert.deepEqual(arranged.categories.map(c => c.name), ['Illégal', 'Légal']);
	assert.deepEqual(arranged.servers.map(s => [s.guildId, s.categoryId, s.listed]), [[OTHER, illegal.id, false], [MAIN, legal.id, true]]);
	assert.equal(only(executor, C_MAIN)[0].embed.description, '__**Légal**__\n**[Mairie](https://discord.gg/auto1)**');

	// By default a board shows cards (the logos), and the default text keeps no empty list
	const cards = await links.preview(owner, { guildId: MAIN, includeSelf: true });
	assert.deepEqual(cards.messages[0].cards.map(c => [c.authorName, c.title]), [['Légal', 'Mairie']]);
	assert.doesNotMatch(cards.messages[0].embed.description, /\{links\}|discord\.gg/);
});

test('one embed per category: its servers, and their logos drawn in one image', async () => {
	const { core, links, owner, executor, mosaics } = await setup();
	const legal = await links.createCategory(owner, { name: 'Légal', emoji: '🏢', color: '#00aa00', imageUrl: 'https://example.com/legal.png' });
	await assert.rejects(links.createCategory(owner, { name: 'Autre', imageUrl: 'http://example.com/a.png' }), /Bannière/);
	await core.db.prepare('UPDATE guilds SET icon = ? WHERE id = ?').run('https://cdn.discordapp.com/icons/1/a.png?size=64', OTHER);
	await links.saveServer(owner, MAIN, { listed: true, label: 'Mairie', categoryId: legal.id });
	await links.saveServer(owner, OTHER, { listed: true, label: 'Garage', description: 'Réparations', categoryId: legal.id });
	const header = { content: '', embed: { enabled: true, title: 'Nos serveurs', description: '{count} serveurs{links}' } };
	const created = await links.create(owner, board({ layout: 'categories', includeSelf: true, compact: true, payload: header }));
	const read = () => only(executor, C_MAIN)[0];
	assert.equal(read().embed.description, '2 serveurs');
	assert.equal(read().cards.length, 1);
	const [card] = read().cards;
	assert.equal(card.title, '🏢 Légal');
	assert.equal(card.color, '#00aa00');
	assert.equal(card.description, '**[Mairie](https://discord.gg/auto1)**\n**[Garage](https://discord.gg/auto2)** — Réparations');
	assert.equal(card.imageUrl, 'attachment://logos-0.png');
	assert.equal(card.mosaic, undefined, 'only what Discord needs is sent');
	assert.deepEqual(read().files.map(f => f.name), ['logos-0.png']);
	assert.deepEqual(mosaics.at(-1).map(t => t.name), ['Mairie', 'Garage']);
	assert.equal(mosaics.at(-1)[1].icon, 'https://cdn.discordapp.com/icons/1/a.png?size=512');

	// Nothing changed: no new drawing, nothing sent
	const drawn = mosaics.length;
	await links.tick();
	assert.equal(mosaics.length, drawn);

	// Mosaic off: the banner of the category; a mosaic that cannot be drawn never blocks the message
	await links.update(owner, created.id, board({ layout: 'categories', includeSelf: true, logos: false, payload: header }));
	assert.equal(read().cards[0].imageUrl, 'https://example.com/legal.png');
	assert.deepEqual(read().files, []);
	await links.saveServer(owner, OTHER, { listed: true, label: 'Cassé', categoryId: legal.id });
	const broken = await links.update(owner, created.id, board({ layout: 'categories', includeSelf: true, payload: header }));
	assert.equal(broken.result.ok, true);
	assert.equal(read().cards[0].imageUrl, null);
});

test('drawn images: style and statistics of a category, one banner per server', async () => {
	const { core, links, owner, executor, mosaics } = await setup();
	await links.saveServer(owner, OTHER, { listed: true, label: 'Garage', description: 'Réparations' });
	executor.guildCounts.set(OTHER, { members: 96, humans: 90, bots: 6, voice: 2, boosts: 1 });
	const header = { content: '', embed: { enabled: true, title: 'Nos serveurs' } };
	const created = await links.create(owner, board({ layout: 'categories', categoryImage: 'slices', imageColumns: 9, imageStats: true, payload: header }));
	assert.equal(created.imageColumns, 6, 'two to six servers per row');
	assert.deepEqual(mosaics.at(-1).map(t => [t.name, t.description, t.members, t.voice, t.boosts]), [['Garage', 'Réparations', 96, 2, 1]]);

	// The numbers changed: the image is drawn again at the next check; without statistics it would not be
	executor.guildCounts.set(OTHER, { members: 97, humans: 91, bots: 6, voice: 0, boosts: 1 });
	const drawn = mosaics.length;
	await links.tick();
	assert.equal(mosaics.length, drawn + 1);
	assert.equal(mosaics.at(-1)[0].members, 97);

	await links.update(owner, created.id, board({ layout: 'categories', categoryImage: 'none', payload: header }));
	assert.equal(only(executor, C_MAIN)[0].cards[0].imageUrl, null);
	assert.deepEqual(only(executor, C_MAIN)[0].files, []);

	await links.update(owner, created.id, board({ layout: 'cards', serverImage: 'banner', payload: header }));
	const [card] = only(executor, C_MAIN)[0].cards;
	assert.equal(card.title, 'Garage');
	assert.equal(card.url, 'https://discord.gg/auto1');
	assert.equal(card.imageUrl, `attachment://server-${OTHER}.png`);
	assert.equal(card.thumbnailUrl, undefined);
	assert.deepEqual(only(executor, C_MAIN)[0].files.map(f => f.name), [`server-${OTHER}.png`]);
	assert.deepEqual(mosaics.at(-1).map(t => [t.name, t.description, t.members]), [['Garage', 'Réparations', undefined]]);

	// The image of the panel's preview
	await assert.rejects(links.image(await core.ranks.resolve(ALICE), [{ name: 'x' }]), ForbiddenError);
	await assert.rejects(links.image(owner, []), /Aucun serveur/);
	assert.ok(Buffer.isBuffer(await links.image(owner, [{ name: 'Garage', icon: 'http://local/a.png', members: 3 }], { style: 'banner' })));
	assert.deepEqual(mosaics.at(-1), [{ name: 'Garage', icon: null, description: '', members: 3 }]);
});

test('one message posted in several servers: each one sees the others', async () => {
	const { links, owner, executor } = await setup();
	await links.saveServer(owner, MAIN, { listed: true, label: 'Principal' });
	await links.saveServer(owner, OTHER, { listed: true, label: 'Second' });
	const created = await links.create(owner, board({ targets: [{ guildId: MAIN, channelId: C_MAIN }, { guildId: OTHER, channelId: C_OTHER }] }));
	assert.equal(created.result.ok, true);
	assert.equal(created.posted, true);
	assert.deepEqual(created.targets.map(t => [t.guildId, t.channelId, t.messageIds.length]), [[MAIN, C_MAIN, 1], [OTHER, C_OTHER, 1]]);
	assert.match(only(executor, C_MAIN)[0].embed.description, /Second/);
	assert.doesNotMatch(only(executor, C_MAIN)[0].embed.description, /Principal/);
	assert.match(only(executor, C_OTHER)[0].embed.description, /Principal/);
	assert.doesNotMatch(only(executor, C_OTHER)[0].embed.description, /Second/);

	// Nothing changed: nothing is sent, in any server
	const calls = executor.calls.length;
	await links.tick();
	assert.equal(executor.calls.length, calls);

	// A change reaches every place, edited in place
	await links.saveServer(owner, OTHER, { listed: true, label: 'Deuxième' });
	assert.match(only(executor, C_MAIN)[0].embed.description, /Deuxième/);
	assert.equal(only(executor, C_MAIN).length, 1);
	assert.equal(only(executor, C_OTHER).length, 1);

	await assert.rejects(links.create(owner, board({ targets: [{ guildId: MAIN, channelId: C_MAIN }, { guildId: MAIN, channelId: C_MAIN }] })), /deux fois/);
	await assert.rejects(links.create(owner, board({ targets: [{ guildId: MAIN, channelId: C_MAIN }, { guildId: '999999999999999999', channelId: C_OTHER }] })), /réseau/);
});

test('several servers: one failing never stops the others, removed places are cleaned', async () => {
	const { links, owner, executor } = await setup();
	await links.saveServer(owner, MAIN, { listed: true });
	await links.saveServer(owner, OTHER, { listed: true });
	executor.failOn.add(C_MAIN);
	const created = await links.create(owner, board({ targets: [{ guildId: MAIN, channelId: C_MAIN }, { guildId: OTHER, channelId: C_OTHER }] }));
	assert.equal(created.result.ok, false);
	assert.match(created.result.error, /Missing Access/);
	assert.equal(created.posted, false);
	assert.equal(created.targets[0].error, 'Missing Access');
	assert.equal(created.targets[1].error, null);
	assert.equal(only(executor, C_OTHER).length, 1, 'posted in the server that works');

	// The failing place is tried again by the periodic task, the other is left alone
	executor.failOn.delete(C_MAIN);
	const before = executor.calls.length;
	await links.tick();
	assert.deepEqual(executor.calls.slice(before).map(c => c[1]), [C_MAIN]);
	const [fixed] = await links.boards();
	assert.equal(fixed.error, null);
	assert.equal(fixed.posted, true);

	// A place removed from the board: its message is deleted, the kept one is not posted again
	const otherId = fixed.targets[1].messageIds[0];
	const mainId = fixed.targets[0].messageIds[0];
	const single = await links.update(owner, fixed.id, board({ targets: [{ guildId: MAIN, channelId: C_MAIN }] }));
	assert.deepEqual(executor.deleted.at(-1), [C_OTHER, otherId]);
	assert.deepEqual(single.targets.map(t => t.messageIds), [[mainId]]);

	// Added again, then the whole board deleted: every place is cleaned
	const again = await links.update(owner, fixed.id, board({ targets: [{ guildId: MAIN, channelId: C_MAIN }, { guildId: OTHER, channelId: C_OTHER }] }));
	assert.equal(again.posted, true);
	const deleted = executor.deleted.length;
	await links.remove(owner, fixed.id);
	assert.deepEqual(executor.deleted.slice(deleted).map(d => d[0]).sort(), [C_MAIN, C_OTHER].sort());
});
