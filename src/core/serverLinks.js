import { createHash } from 'node:crypto';
import { definePermission } from './permissions.js';
import { ForbiddenError, NotFoundError, ValidationError } from './errors.js';
import { normalizePayload } from './announcements.js';
import { fillPayload } from './onboarding.js';
import { fillVars } from './cards.js';
import { createVariables } from './variables.js';
import { IMAGE_STYLES, MAX_TILES, renderMosaic } from './serverLinkMosaic.js';

definePermission('serverlinks.view', { label: 'Voir les liens entre serveurs', category: 'Réseau' });
definePermission('serverlinks.manage', { label: 'Gérer les liens entre serveurs (invitations, catégories, messages)', category: 'Réseau' });

const SNOWFLAKE = /^\d{17,20}$/;
const INVITE = /^(?:https?:\/\/)?(?:www\.)?(?:discord\.gg|discord(?:app)?\.com\/invite)\/([A-Za-z0-9-]{2,32})\/?$/;
const CODE = /^[A-Za-z0-9-]{2,32}$/;
const COLOR = /^#[0-9a-f]{6}$/i;
const SYNC_LOCK_MS = 60_000;
const INVITE_CHECK_MS = 3600_000;
const MAX_BUTTONS = 25;
const MAX_EMBEDS = 10;
// Discord: 6000 characters for all the embeds of one message, 4096 for one description
const MAX_MESSAGE_TEXT = 5500;
const MAX_DESCRIPTION = 4096;
const IMAGE_URL = /^https:\/\/\S{1,480}$/;
const MAX_MESSAGES = 10;
const MAX_CATEGORIES = 25;
const MAX_TARGETS = 50;
const EMPTY_TEXT = '*Aucun autre serveur pour le moment.*';
const OTHERS = 'Autres serveurs';
const CATEGORY_IMAGES = ['tiles', 'slices', 'rows', 'picture', 'none'];
const SERVER_IMAGES = ['thumbnail', 'banner', 'none'];

export const DEFAULT_LINE = '{emoji} **[{name}]({invite})** — {description}';
export const DEFAULT_CATEGORY_HEADER = '__**{emoji} {category}**__';
export const DEFAULT_BOARD_PAYLOAD = {
	content: '',
	embed: { enabled: true, title: 'Nos autres serveurs', description: 'Retrouve ici tous les Discord du réseau.\n{links}', color: '#ff9628', fields: [] },
};

const hash = value => createHash('sha1').update(JSON.stringify(value)).digest('hex');
const inviteUrl = code => (code ? `https://discord.gg/${code}` : null);
const text = (value, max) => String(value ?? '').trim().slice(0, max);
// Lines of a template without the holes left by an empty variable
// (and without the separator left alone at the end of a line: "**Nom** — " when there is no description)
const tidy = value => value.split('\n').map(l => l.trim().replace(/\s+[—–·|:-]$/, '')).filter(Boolean).join('\n');
// A template filled without the holes of its empty variables ("{emoji} **Nom**" without emoji: "**Nom**")
const fill = (template, vars) => tidy(fillVars(template.replace(/\{([a-z.]+)\}[ \t]*/gi, (match, key) => (vars[key] === '' ? '' : match)), vars));
// The network keeps a small icon (64 px): cards show a sharper one
const logoOf = icon => (icon ? icon.replace(/size=\d+/, 'size=512') : null);

// Code of an invitation typed as a link or as a bare code
export function parseInvite(value) {
	const raw = String(value ?? '').trim();
	return INVITE.exec(raw)?.[1] ?? (CODE.test(raw) ? raw : null);
}

function normalizeBoardConfig(input = {}) {
	const line = String(input.line ?? DEFAULT_LINE).slice(0, 400);
	if (!line.trim()) throw new ValidationError('Le modèle d’une ligne ne peut pas être vide.');
	const scope = input.scope === 'selected' ? 'selected' : 'all';
	const guildIds = scope === 'selected' ? [...new Set((Array.isArray(input.guildIds) ? input.guildIds : []).filter(id => SNOWFLAKE.test(id)))].slice(0, 50) : [];
	if (scope === 'selected' && !guildIds.length) throw new ValidationError('Choisis au moins un serveur à afficher, ou affiche tous les serveurs.');
	const config = {
		payload: normalizePayload(input.payload ?? DEFAULT_BOARD_PAYLOAD),
		// list: every server in the text ({links}); cards: one embed per server, with its logo;
		// categories: one embed per category, with its servers and a mosaic of their logos
		layout: ['list', 'categories'].includes(input.layout) ? input.layout : 'cards',
		// Image of a category embed: drawn from the logos (tiles, slices, rows), the banner of the category (picture) or none
		categoryImage: CATEGORY_IMAGES.includes(input.categoryImage) ? input.categoryImage : input.logos === false ? 'picture' : 'tiles',
		// Image of a server card: its logo as a thumbnail, a drawn banner, or none
		serverImage: SERVER_IMAGES.includes(input.serverImage) ? input.serverImage : 'thumbnail',
		imageColumns: Number.isInteger(input.imageColumns) ? Math.min(6, Math.max(2, input.imageColumns)) : 5,
		imageNames: input.imageNames !== false,
		// Members, voice and boosts on the drawn images (they are then redrawn when the numbers change)
		imageStats: Boolean(input.imageStats),
		line,
		compact: Boolean(input.compact),
		scope,
		guildIds,
		// Empty: every category (and the servers without one)
		categoryIds: [...new Set((Array.isArray(input.categoryIds) ? input.categoryIds : []).map(Number).filter(Number.isInteger))].slice(0, MAX_CATEGORIES),
		groupByCategory: input.groupByCategory !== false,
		categoryHeader: String(input.categoryHeader ?? DEFAULT_CATEGORY_HEADER).slice(0, 200),
		includeSelf: Boolean(input.includeSelf),
		buttons: input.buttons !== false,
		repost: input.repost !== false,
	};
	const e = config.payload.embed;
	const everything = [config.payload.content, e.title, e.description, e.footerText, ...e.fields.flatMap(f => [f.name, f.value])].join('\n');
	if (config.layout === 'list' && !config.buttons && !everything.includes('{links}')) throw new ValidationError('Le message n’affiche aucun lien : ajoute la variable {links} ou active les boutons.');
	return config;
}

// Messages listing the other servers of the network with their invitation, sorted by category, edited in
// place when a server, an invitation, a category or the board changes.
export function createServerLinks({ db, network, audit, executor, logs, logger = console, now = Date.now, variables = createVariables({ executor, logger, now }), mosaic = renderMosaic }) {
	logs?.registerCategory('serverlinks', 'Liens entre serveurs');
	const q = {
		guilds: db.prepare('SELECT * FROM server_link_guilds'),
		guild: db.prepare('SELECT * FROM server_link_guilds WHERE guild_id = ?'),
		upsertGuild: db.prepare(`
			INSERT INTO server_link_guilds (guild_id, listed, label, description, emoji, category_id, invite_mode, invite_channel_id, invite_code, invite_error, invite_checked_at, position, updated_at)
			VALUES (@guildId, @listed, @label, @description, @emoji, @categoryId, @inviteMode, @inviteChannelId, @inviteCode, NULL, @at, @position, @at)
			ON CONFLICT (guild_id) DO UPDATE SET listed = EXCLUDED.listed, label = EXCLUDED.label, description = EXCLUDED.description, emoji = EXCLUDED.emoji,
				category_id = EXCLUDED.category_id, invite_mode = EXCLUDED.invite_mode, invite_channel_id = EXCLUDED.invite_channel_id, invite_code = EXCLUDED.invite_code,
				invite_error = NULL, invite_checked_at = EXCLUDED.invite_checked_at, position = EXCLUDED.position, updated_at = EXCLUDED.updated_at
		`),
		setInvite: db.prepare('UPDATE server_link_guilds SET invite_code = ?, invite_channel_id = ?, invite_error = NULL, invite_checked_at = ? WHERE guild_id = ?'),
		inviteState: db.prepare('UPDATE server_link_guilds SET invite_error = ?, invite_checked_at = ? WHERE guild_id = ?'),
		setPosition: db.prepare('UPDATE server_link_guilds SET position = ? WHERE guild_id = ?'),
		place: db.prepare('UPDATE server_link_guilds SET category_id = ?, position = ? WHERE guild_id = ?'),
		uncategorize: db.prepare('UPDATE server_link_guilds SET category_id = NULL WHERE category_id = ?'),
		categories: db.prepare('SELECT * FROM server_link_categories ORDER BY position, id'),
		category: db.prepare('SELECT * FROM server_link_categories WHERE id = ?'),
		insertCategory: db.prepare('INSERT INTO server_link_categories (name, emoji, color, image_url, position, created_at) VALUES (@name, @emoji, @color, @imageUrl, @position, @at)'),
		updateCategory: db.prepare('UPDATE server_link_categories SET name = @name, emoji = @emoji, color = @color, image_url = @imageUrl WHERE id = @id'),
		categoryPosition: db.prepare('UPDATE server_link_categories SET position = ? WHERE id = ?'),
		removeCategory: db.prepare('DELETE FROM server_link_categories WHERE id = ?'),
		boards: db.prepare('SELECT * FROM server_link_boards ORDER BY id'),
		board: db.prepare('SELECT * FROM server_link_boards WHERE id = ?'),
		insertBoard: db.prepare(`
			INSERT INTO server_link_boards (name, guild_id, channel_id, enabled, config, targets, created_by, created_at, updated_at)
			VALUES (@name, @guildId, @channelId, @enabled, @config, @targets, @by, @at, @at)
		`),
		updateBoard: db.prepare('UPDATE server_link_boards SET name = @name, guild_id = @guildId, channel_id = @channelId, enabled = @enabled, config = @config, updated_at = @at WHERE id = @id'),
		state: db.prepare('UPDATE server_link_boards SET discord_id = @discordId, extra_ids = @extraIds, last_hash = @hash, last_error = @error, synced_at = @syncedAt, targets = @targets WHERE id = @id'),
		removeBoard: db.prepare('DELETE FROM server_link_boards WHERE id = ?'),
		claim: db.prepare('UPDATE server_link_boards SET syncing_at = ? WHERE id = ? AND (syncing_at IS NULL OR syncing_at < ?)'),
		touch: db.prepare('UPDATE server_link_boards SET syncing_at = ? WHERE id = ?'),
		release: db.prepare('UPDATE server_link_boards SET syncing_at = NULL WHERE id = ?'),
	};

	// Where a board is posted and what is there. The first place lives in the columns of the board, the
	// others in `targets`: [{ guildId, channelId, ids, hash, error, syncedAt }]
	const freshState = target => ({ guildId: target.guildId, channelId: target.channelId, ids: [], hash: null, error: null, syncedAt: null });
	function statesOf(row) {
		let others = [];
		try {
			others = JSON.parse(row.targets ?? '[]');
		}
		catch {
			others = [];
		}
		return [
			{
				guildId: row.guild_id,
				channelId: row.channel_id,
				ids: [row.discord_id, ...JSON.parse(row.extra_ids ?? '[]')].filter(Boolean),
				hash: row.last_hash ?? null,
				error: row.last_error ?? null,
				syncedAt: row.synced_at ?? null,
			},
			...(Array.isArray(others) ? others : []).filter(t => SNOWFLAKE.test(t?.guildId ?? '') && SNOWFLAKE.test(t?.channelId ?? '')).map(t => ({
				guildId: t.guildId,
				channelId: t.channelId,
				ids: (Array.isArray(t.ids) ? t.ids : []).filter(Boolean).map(String),
				hash: t.hash ?? null,
				error: t.error ?? null,
				syncedAt: t.syncedAt ?? null,
			})),
		];
	}
	async function saveStates(id, [first, ...others]) {
		await q.state.run({
			id,
			discordId: first.ids[0] ?? null,
			extraIds: JSON.stringify(first.ids.slice(1)),
			hash: first.hash,
			error: first.error,
			syncedAt: first.syncedAt,
			targets: JSON.stringify(others),
		});
	}
	// One sending at a time per board (panel, periodic task, several copies of the API)
	const claim = async id => (await q.claim.run(now(), id, now() - SYNC_LOCK_MS)).changes > 0;
	const BUSY = 'Ce message est en cours d’envoi sur Discord : réessaie dans un instant.';

	function need(actor) {
		if (!actor.can('serverlinks.manage')) throw new ForbiddenError('Permission manquante : serverlinks.manage');
	}

	// Row of a server as stored, with some values replaced
	const guildParams = (server, patch = {}) => ({
		guildId: server.guildId,
		listed: server.listed ? 1 : 0,
		label: server.label,
		description: server.description,
		emoji: server.emoji,
		categoryId: server.categoryId,
		inviteMode: server.inviteMode,
		inviteChannelId: server.inviteChannelId,
		inviteCode: server.inviteCode,
		position: server.position,
		at: now(),
		...patch,
	});

	const activeGuilds = async () => (await network.list()).filter(g => g.status === 'active' && g.botPresent);

	const toCategory = row => ({ id: row.id, name: row.name, emoji: row.emoji, color: row.color, imageUrl: row.image_url ?? null, position: row.position });
	const categories = async () => (await q.categories.all()).map(toCategory);

	function toServer(guild, row, known) {
		return {
			guildId: guild.id,
			name: guild.name,
			icon: guild.icon,
			isMain: guild.isMain,
			listed: row?.listed === 1,
			label: row?.label ?? '',
			description: row?.description ?? '',
			emoji: row?.emoji ?? '',
			// A deleted category leaves its servers without one
			categoryId: row?.category_id && known.has(row.category_id) ? row.category_id : null,
			inviteMode: row?.invite_mode ?? 'auto',
			inviteChannelId: row?.invite_channel_id ?? null,
			inviteCode: row?.invite_code ?? null,
			inviteUrl: inviteUrl(row?.invite_code),
			inviteError: row?.invite_error ?? null,
			position: row?.position ?? 0,
		};
	}

	// Servers of the network in their display order
	async function servers() {
		const rows = new Map((await q.guilds.all()).map(r => [r.guild_id, r]));
		const known = new Set((await categories()).map(c => c.id));
		return (await activeGuilds())
			.map(g => toServer(g, rows.get(g.id), known))
			.sort((a, b) => a.position - b.position || Number(b.isMain) - Number(a.isMain) || a.name.localeCompare(b.name, 'fr'));
	}

	function toBoard(row) {
		const states = statesOf(row);
		const failing = states.find(s => s.error);
		return {
			id: row.id,
			name: row.name,
			// The first place, kept for what only knows one (older API clients)
			guildId: row.guild_id,
			channelId: row.channel_id,
			// Every place the message is posted in, with what happened there
			targets: states.map(s => ({ guildId: s.guildId, channelId: s.channelId, messageIds: s.ids, error: s.error, syncedAt: s.syncedAt })),
			enabled: row.enabled === 1,
			...normalizeBoardConfig(JSON.parse(row.config)),
			messageId: states[0].ids[0] ?? null,
			messageIds: states[0].ids,
			// Posted everywhere it should be
			posted: states.every(s => s.ids.length > 0),
			error: failing?.error ?? null,
			syncedAt: states.reduce((latest, s) => Math.max(latest, s.syncedAt ?? 0), 0) || null,
			createdBy: row.created_by,
			createdAt: row.created_at,
			updatedAt: row.updated_at,
		};
	}

	async function rowOrThrow(id) {
		const row = await q.board.get(id);
		if (!row) throw new NotFoundError('Message introuvable.');
		return row;
	}
	const getOrThrow = async id => toBoard(await rowOrThrow(id));

	// A listed server in automatic mode without invitation gets one (permanent, reused when it already exists)
	async function ensureInvite(server) {
		if (!server.listed || server.inviteMode !== 'auto' || server.inviteCode) return server;
		try {
			const created = await executor.createInvite(server.guildId, server.inviteChannelId);
			await q.setInvite.run(created.code, server.inviteChannelId, now(), server.guildId);
			return { ...server, inviteCode: created.code, inviteUrl: inviteUrl(created.code), inviteError: null };
		}
		catch (error) {
			await q.inviteState.run(error.message ?? String(error), now(), server.guildId);
			logger.warn(`Server links: invitation of ${server.guildId}:`, error.message);
			return { ...server, inviteError: error.message ?? String(error) };
		}
	}

	// What a board shows: the listed servers with a working invitation, without the board's own server by default
	async function entriesFor(config, guildId, list) {
		const out = [];
		for (const server of list) {
			if (!server.listed) continue;
			if (server.guildId === guildId && !config.includeSelf) continue;
			if (config.scope === 'selected' && !config.guildIds.includes(server.guildId)) continue;
			if (config.categoryIds.length && !config.categoryIds.includes(server.categoryId)) continue;
			const ready = await ensureInvite(server);
			if (ready.inviteUrl) out.push(ready);
		}
		return out;
	}

	// Entries sorted by category (in the order of the categories, servers without one last).
	// Without grouping, or when no shown server has a category: one group without title.
	function groupsOf(config, entries, cats) {
		if (!config.groupByCategory || !entries.some(e => e.categoryId)) return [{ category: null, entries }];
		const groups = cats
			.map(category => ({ category, entries: entries.filter(e => e.categoryId === category.id) }))
			.filter(g => g.entries.length);
		const rest = entries.filter(e => !e.categoryId);
		if (rest.length) groups.push({ category: { id: null, name: OTHERS, emoji: '', color: null, imageUrl: null }, entries: rest });
		return groups;
	}

	// The messages of a board: [{ content, embed, cards }]. A message holds 10 embeds at most, so cards
	// continue in the next messages.
	async function render(config, guildId, list, cats) {
		const entries = await entriesFor(config, guildId, list);
		const groups = groupsOf(config, entries, cats);
		const ordered = groups.flatMap(g => g.entries);
		const everything = `${config.line}\n${JSON.stringify(config.payload)}`;
		const counts = new Map();
		const drawn = config.layout === 'categories' ? ['tiles', 'slices', 'rows'].includes(config.categoryImage) : config.layout === 'cards' && config.serverImage === 'banner';
		const drawnStats = drawn && config.imageStats;
		if (everything.includes('{members}') || drawnStats) {
			for (const entry of ordered) counts.set(entry.guildId, await executor.getGuildCounts(entry.guildId).catch(() => null));
		}
		// What the drawn images know of a server (statistics only when shown: they change often)
		const tileOf = (entry) => {
			const count = drawnStats ? counts.get(entry.guildId) : null;
			return {
				name: entry.label || entry.name,
				icon: logoOf(entry.icon),
				description: entry.description,
				...(count ? { members: count.members, voice: count.voice, boosts: count.boosts } : {}),
			};
		};
		const imageOptions = accent => ({ columns: config.imageColumns, names: config.imageNames, stats: config.imageStats, accent });
		const varsOf = (entry, category) => ({
			name: entry.label || entry.name,
			invite: entry.inviteUrl,
			description: entry.description,
			emoji: entry.emoji,
			icon: logoOf(entry.icon) ?? '',
			category: category?.name ?? '',
			members: counts.get(entry.guildId)?.members?.toLocaleString('fr-FR') ?? '',
		});
		const header = category => fill(config.categoryHeader, { category: category.name, emoji: category.emoji });
		const separator = config.compact ? '\n' : '\n\n';
		const blocks = groups.map((group) => {
			const lines = group.entries.map(entry => fill(config.line, varsOf(entry, group.category)));
			return [group.category && config.categoryHeader.trim() ? header(group.category) : null, ...lines].filter(Boolean).join(separator);
		});
		const vars = {
			...(await variables.server(guildId)),
			// With embeds per server or per category, they are the list: {links} only says when there is nothing to show
			links: !ordered.length ? EMPTY_TEXT : config.layout === 'list' ? blocks.join('\n\n') : '',
			count: ordered.length,
		};
		const first = fillPayload(config.payload, vars);
		const buttons = config.buttons
			? ordered.slice(0, MAX_BUTTONS).map(e => ({ label: (e.label || e.name).slice(0, 80), url: e.inviteUrl, emoji: e.emoji || null }))
			: [];
		const messages = [{ ...first, cards: [] }];
		if (config.layout !== 'list') {
			const color = config.payload.embed.color;
			const cards = config.layout === 'categories' ? groups.filter(group => group.entries.length).map((group, index) => {
				const lines = group.entries.map(entry => fill(config.line, varsOf(entry, group.category)));
				const card = {
					enabled: true,
					title: group.category ? [group.category.emoji, group.category.name].filter(Boolean).join(' ').slice(0, 256) : '',
					description: lines.join(separator).slice(0, MAX_DESCRIPTION),
					color: group.category?.color ?? color,
					imageUrl: config.categoryImage === 'picture' ? group.category?.imageUrl ?? null : null,
					fields: [],
				};
				// The logos of the category drawn in one image (rendered only when the message is really sent)
				if (drawn) {
					card.mosaic = { file: `logos-${index}.png`, options: { style: config.categoryImage, ...imageOptions(card.color) }, tiles: group.entries.slice(0, MAX_TILES).map(tileOf) };
					card.imageUrl = `attachment://${card.mosaic.file}`;
				}
				return card;
			}) : groups.flatMap((group) => {
				// The category is the small line above the name (plain text there: no custom emoji)
				const label = group.category ? [/^</.test(group.category.emoji) ? '' : group.category.emoji, group.category.name].filter(Boolean).join(' ') : '';
				return [...group.entries.map((entry) => {
					const v = varsOf(entry, group.category);
					// A drawn banner already carries the name, the description and the statistics
					if (drawn) {
						const file = `server-${entry.guildId}.png`;
						return {
							enabled: true,
							authorName: label,
							title: [v.emoji, v.name].filter(Boolean).join(' ').slice(0, 256),
							url: v.invite,
							imageUrl: `attachment://${file}`,
							color: group.category?.color ?? color,
							fields: [],
							mosaic: { file, options: { style: 'banner', ...imageOptions(group.category?.color ?? color) }, tiles: [tileOf(entry)] },
						};
					}
					return {
						enabled: true,
						authorName: label,
						title: [v.emoji, v.name].filter(Boolean).join(' ').slice(0, 256),
						url: v.invite,
						description: [v.description, v.members && `👥 ${v.members} membres`].filter(Boolean).join('\n') || `[Rejoindre le serveur](${v.invite})`,
						thumbnailUrl: config.serverImage === 'thumbnail' ? v.icon || null : null,
						color: group.category?.color ?? color,
						fields: [],
					};
				})];
			});
			const hasHeader = Boolean(first.content) || buildsEmbed(first.embed);
			if (!hasHeader) messages.pop();
			const size = e => (e?.enabled ? [e.title, e.description, e.footerText, e.authorName].join('').length : 0);
			for (const card of cards) {
				let last = messages.at(-1);
				const used = last ? last.cards.length + (last.embed.enabled && buildsEmbed(last.embed) ? 1 : 0) : MAX_EMBEDS;
				const length = last ? size(last.embed) + last.cards.reduce((sum, c) => sum + size(c), 0) + size(card) : 0;
				if (used >= MAX_EMBEDS || (used > 0 && length > MAX_MESSAGE_TEXT)) {
					if (messages.length >= MAX_MESSAGES) break;
					last = { content: '', embed: { enabled: false, fields: [] }, cards: [] };
					messages.push(last);
				}
				last.cards.push(card);
			}
			if (!messages.length) messages.push({ ...first, cards: [] });
		}
		return { messages, payload: messages[0], buttons, servers: ordered.map(e => e.guildId) };
	}

	function buildsEmbed(e) {
		return Boolean(e?.enabled && (e.title || e.description || e.fields?.length || e.imageUrl || e.authorName));
	}

	// Posts or edits the messages of a board in one of its places; `state` is updated with what happened.
	// Each server sees the others: the message is rendered for the server it is posted in.
	async function syncTarget(board, state, { force, list, cats }) {
		const ids = [];
		const place = { guildId: state.guildId, channelId: state.channelId };
		try {
			if ((await network.find(state.guildId))?.status !== 'active') throw new Error('Ce serveur ne fait plus partie du réseau.');
			const { messages, buttons } = await render(board, state.guildId, list, cats);
			const h = hash({ messages, buttons });
			if (!force && h === state.hash && state.ids.length) return { ...place, ok: true, unchanged: true };
			for (const [index, message] of messages.entries()) {
				// The buttons go under the last message, below every server
				const options = { repost: board.repost, buttons: index === messages.length - 1 ? buttons : [] };
				ids.push(await executor.upsertMessage(state.channelId, state.ids[index] ?? null, await withMosaics(message), options));
			}
			for (const surplus of state.ids.slice(messages.length)) await executor.deleteMessage(state.channelId, surplus).catch(() => null);
			Object.assign(state, { ids, hash: h, error: null, syncedAt: now() });
			return { ...place, ok: true };
		}
		catch (error) {
			const message = error.message ?? String(error);
			// What was already posted is remembered (the next try edits it instead of posting it twice), and
			// no hash is kept: the next round tries again even if nothing changed
			Object.assign(state, { ids: [...ids, ...state.ids.slice(ids.length)], hash: null, error: message, syncedAt: now() });
			logger.warn(`Server links: board #${board.id} in ${state.guildId}:`, message);
			return { ...place, ok: false, error: message };
		}
	}

	// Posts or edits the messages of a board everywhere it goes; only a real change reaches Discord.
	// A place that fails never stops the others.
	async function sync(board, { force = false, list = null, cats = null } = {}) {
		if (!board.enabled) return { id: board.id, ok: true, skipped: true };
		if (!await claim(board.id)) return { id: board.id, ok: true, busy: true };
		try {
			// Read again under the lock: the board given by the caller may be older than the last sending
			const row = await q.board.get(board.id);
			if (!row) return { id: board.id, ok: true, skipped: true };
			const states = statesOf(row);
			const context = { force, list: list ?? await servers(), cats: cats ?? await categories() };
			const targets = [];
			for (const state of states) {
				// Many places with drawn images take time: the lock is renewed, the progress saved as it goes
				await q.touch.run(now(), board.id);
				const result = await syncTarget(board, state, context);
				targets.push(result);
				if (!result.unchanged) await saveStates(board.id, states);
			}
			const failed = targets.filter(t => !t.ok);
			if (!failed.length) return { id: board.id, ok: true, targets, ...(targets.every(t => t.unchanged) ? { unchanged: true } : {}) };
			const nameOf = guildId => context.list.find(s => s.guildId === guildId)?.name ?? guildId;
			const error = states.length === 1 ? failed[0].error : failed.map(t => `${nameOf(t.guildId)} : ${t.error}`).join(' · ').slice(0, 500);
			return { id: board.id, ok: false, error, targets };
		}
		catch (error) {
			logger.warn(`Server links: board #${board.id}:`, error.message);
			return { id: board.id, ok: false, error: error.message ?? String(error) };
		}
		finally {
			await q.release.run(board.id).catch(() => undefined);
		}
	}

	// Draws the mosaics of a message and attaches them; a mosaic that cannot be drawn never blocks the message
	async function withMosaics(message) {
		const files = [];
		const cards = [];
		for (const { mosaic: wanted, ...card } of message.cards) {
			if (wanted) {
				try {
					files.push({ name: wanted.file, buffer: await mosaic(wanted.tiles, wanted.options) });
				}
				catch (error) {
					logger.warn('Server links: mosaic of logos:', error.message);
					card.imageUrl = null;
				}
			}
			cards.push(card);
		}
		return { ...message, cards, files };
	}

	async function syncAll() {
		const list = await servers();
		const cats = await categories();
		const results = [];
		for (const row of await q.boards.all()) results.push(await sync(toBoard(row), { list, cats }));
		return results;
	}

	async function deleteMessages(states) {
		for (const state of states) {
			for (const id of state.ids) await executor.deleteMessage(state.channelId, id).catch(() => null);
		}
	}

	// `targets`: [{ guildId, channelId }], every place the message is posted in (one channel per line);
	// without it, the single `guildId` + `channelId` of the first versions
	async function validateBoard(input) {
		const name = text(input.name, 100);
		if (!name) throw new ValidationError('Le nom fait 1 à 100 caractères.');
		const wanted = Array.isArray(input.targets) && input.targets.length ? input.targets : [{ guildId: input.guildId, channelId: input.channelId }];
		if (wanted.length > MAX_TARGETS) throw new ValidationError(`${MAX_TARGETS} salons au maximum pour un message.`);
		const targets = [];
		for (const target of wanted) {
			if (!SNOWFLAKE.test(target?.guildId ?? '') || !SNOWFLAKE.test(target?.channelId ?? '')) throw new ValidationError('Choisis le serveur et le salon de chaque envoi.');
			if (targets.some(t => t.channelId === target.channelId)) throw new ValidationError('Le même salon est choisi deux fois.');
			const guild = await network.find(target.guildId);
			if (guild?.status !== 'active') throw new ValidationError(`${guild?.name ?? 'Un serveur choisi'} ne fait pas partie du réseau.`);
			targets.push({ guildId: target.guildId, channelId: target.channelId });
		}
		return { name, guildId: targets[0].guildId, channelId: targets[0].channelId, enabled: input.enabled === false ? 0 : 1, config: JSON.stringify(normalizeBoardConfig(input)), targets };
	}

	function validateCategory(input = {}) {
		const name = text(input.name, 60);
		if (!name) throw new ValidationError('Le nom de la catégorie fait 1 à 60 caractères.');
		const color = input.color ? String(input.color).toLowerCase() : null;
		if (color && !COLOR.test(color)) throw new ValidationError('Couleur invalide (attendu : #rrggbb).');
		const imageUrl = text(input.imageUrl, 500) || null;
		if (imageUrl && !IMAGE_URL.test(imageUrl)) throw new ValidationError('Bannière invalide : attendu un lien « https://… » vers une image.');
		return { name, emoji: text(input.emoji, 64), color, imageUrl };
	}

	const record = (actor, action, target, details, guildId = null) => audit.record({ actorId: actor.id, source: actor.source ?? 'panel', action, guildId, target: String(target), details });

	return {
		servers,
		categories,
		boards: async () => (await q.boards.all()).map(toBoard),
		get: getOrThrow,

		// Categories sort the servers in the panel and in the messages (legal businesses, illegal groups...)
		async createCategory(actor, input) {
			need(actor);
			const values = validateCategory(input);
			const existing = await categories();
			if (existing.length >= MAX_CATEGORIES) throw new ValidationError(`${MAX_CATEGORIES} catégories au maximum.`);
			if (existing.some(c => c.name.toLowerCase() === values.name.toLowerCase())) throw new ValidationError('Une catégorie porte déjà ce nom.');
			const id = Number((await q.insertCategory.run({ ...values, position: existing.length, at: now() })).lastInsertRowid);
			await record(actor, 'serverlinks.category', id, { name: values.name });
			return toCategory(await q.category.get(id));
		},

		async updateCategory(actor, id, input) {
			need(actor);
			if (!await q.category.get(id)) throw new NotFoundError('Catégorie introuvable.');
			const values = validateCategory(input);
			if ((await categories()).some(c => c.id !== id && c.name.toLowerCase() === values.name.toLowerCase())) throw new ValidationError('Une catégorie porte déjà ce nom.');
			await q.updateCategory.run({ ...values, id });
			await record(actor, 'serverlinks.category', id, { name: values.name });
			await syncAll();
			return toCategory(await q.category.get(id));
		},

		// Its servers stay listed, without category
		async removeCategory(actor, id) {
			need(actor);
			const row = await q.category.get(id);
			if (!row) throw new NotFoundError('Catégorie introuvable.');
			await db.transaction(async () => {
				await q.uncategorize.run(id);
				await q.removeCategory.run(id);
			})();
			await record(actor, 'serverlinks.category_delete', id, { name: row.name });
			await syncAll();
		},

		async reorderCategories(actor, ids) {
			need(actor);
			const wanted = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter(Number.isInteger))];
			const existing = await categories();
			await db.transaction(async () => {
				for (const category of existing) {
					const index = wanted.indexOf(category.id);
					await q.categoryPosition.run(index === -1 ? wanted.length + category.position : index, category.id);
				}
			})();
			await syncAll();
			return await categories();
		},

		// The whole board of the panel after a drag and drop: order of the categories, and for each one its
		// servers in order. layout: [{ id: categoryId | null, items: [guildId] }]
		async arrange(actor, layout) {
			need(actor);
			const groups = (Array.isArray(layout) ? layout : []).map(g => ({ id: g?.id ?? null, items: (Array.isArray(g?.items) ? g.items : []).filter(id => SNOWFLAKE.test(id)) }));
			const known = new Set((await categories()).map(c => c.id));
			if (groups.some(g => g.id !== null && !known.has(g.id))) throw new ValidationError('Une catégorie vient d’être supprimée : recharge la page.');
			const byId = new Map((await servers()).map(s => [s.guildId, s]));
			await db.transaction(async () => {
				let categoryPosition = 0;
				let position = 0;
				for (const group of groups) {
					if (group.id !== null) await q.categoryPosition.run(categoryPosition++, group.id);
					for (const guildId of group.items) {
						const server = byId.get(guildId);
						if (!server) continue;
						if (await q.guild.get(guildId)) await q.place.run(group.id, position++, guildId);
						else await q.upsertGuild.run(guildParams(server, { categoryId: group.id, position: position++ }));
					}
				}
			})();
			await record(actor, 'serverlinks.reorder', 'layout', { categories: groups.filter(g => g.id !== null).length });
			await syncAll();
			return { servers: await servers(), categories: await categories() };
		},

		// How one server is presented in the boards of the others, and where its invitation comes from
		async saveServer(actor, guildId, input = {}) {
			need(actor);
			const guild = await network.find(guildId);
			if (!guild || guild.status !== 'active' || !guild.botPresent) throw new ValidationError('Ce serveur ne fait pas partie du réseau.');
			const previous = await q.guild.get(guild.id);
			const listed = Boolean(input.listed);
			const categoryId = input.categoryId === null || input.categoryId === undefined ? null : Number(input.categoryId);
			if (categoryId !== null && !await q.category.get(categoryId)) throw new ValidationError('Cette catégorie n’existe plus.');
			const inviteMode = input.inviteMode === 'manual' ? 'manual' : 'auto';
			let inviteChannelId = SNOWFLAKE.test(input.inviteChannelId ?? '') ? input.inviteChannelId : null;
			let inviteCode = null;
			if (inviteMode === 'manual') {
				inviteChannelId = null;
				inviteCode = parseInvite(input.inviteUrl);
				if (!inviteCode) {
					if (listed || String(input.inviteUrl ?? '').trim()) throw new ValidationError('Lien d’invitation invalide : attendu « https://discord.gg/… ».');
				}
				else if (await executor.resolveInvite(inviteCode) !== guild.id) {
					throw new ValidationError('Cette invitation est expirée ou ne mène pas à ce serveur.');
				}
			}
			else if (previous?.invite_mode === 'auto' && previous.invite_code && previous.invite_channel_id === inviteChannelId) {
				inviteCode = previous.invite_code;
			}
			else if (listed) {
				try {
					inviteCode = (await executor.createInvite(guild.id, inviteChannelId)).code;
				}
				catch (error) {
					throw new ValidationError(`Impossible de créer l’invitation : ${error.message}`);
				}
			}
			await q.upsertGuild.run({
				guildId: guild.id,
				listed: listed ? 1 : 0,
				label: text(input.label, 80),
				description: text(input.description, 300),
				emoji: text(input.emoji, 64),
				categoryId,
				inviteMode,
				inviteChannelId,
				inviteCode,
				position: previous?.position ?? 0,
				at: now(),
			});
			await record(actor, 'serverlinks.server', guild.id, { name: guild.name, listed, inviteMode }, guild.id);
			const results = await syncAll();
			return { server: (await servers()).find(s => s.guildId === guild.id), results };
		},

		// New permanent invitation for a server in automatic mode (the old link was leaked, deleted...)
		async renewInvite(actor, guildId) {
			need(actor);
			const server = (await servers()).find(s => s.guildId === String(guildId));
			if (!server) throw new NotFoundError('Serveur introuvable.');
			if (server.inviteMode !== 'auto') throw new ValidationError('Ce serveur utilise un lien saisi à la main.');
			let created;
			try {
				created = await executor.createInvite(server.guildId, server.inviteChannelId, { unique: true });
			}
			catch (error) {
				throw new ValidationError(`Impossible de créer l’invitation : ${error.message}`);
			}
			await q.upsertGuild.run(guildParams(server, { inviteCode: created.code }));
			await record(actor, 'serverlinks.invite', server.guildId, { name: server.name }, server.guildId);
			const results = await syncAll();
			return { server: (await servers()).find(s => s.guildId === server.guildId), results };
		},

		// Display order of the servers in every board (inside their category)
		async reorder(actor, guildIds) {
			need(actor);
			const ids = [...new Set((Array.isArray(guildIds) ? guildIds : []).filter(id => SNOWFLAKE.test(id)))];
			const list = await servers();
			await db.transaction(async () => {
				for (const server of list) {
					const index = ids.indexOf(server.guildId);
					const position = index === -1 ? ids.length : index;
					if (await q.guild.get(server.guildId)) await q.setPosition.run(position, server.guildId);
					else await q.upsertGuild.run(guildParams(server, { position }));
				}
			})();
			await syncAll();
			return await servers();
		},

		async create(actor, input) {
			need(actor);
			const { targets, ...values } = await validateBoard(input);
			const id = Number((await q.insertBoard.run({ ...values, targets: JSON.stringify(targets.slice(1).map(freshState)), by: actor.id, at: now() })).lastInsertRowid);
			await record(actor, 'serverlinks.create', id, { name: values.name, servers: targets.length }, values.guildId);
			const result = await sync(await getOrThrow(id), { force: true });
			return { ...await getOrThrow(id), result };
		},

		async update(actor, id, input) {
			need(actor);
			await rowOrThrow(id);
			const { targets, ...values } = await validateBoard(input);
			// Not while it is being posted: the sending would write back the places it started with
			if (!await claim(id)) throw new ValidationError(BUSY);
			try {
				const before = statesOf(await rowOrThrow(id));
				// A place keeps its messages while its channel stays; the others (removed, moved to another
				// channel, or everything when the board is turned off) are deleted from Discord
				const kept = target => (values.enabled ? before.find(s => s.channelId === target.channelId) : null);
				const next = targets.map(target => ({ ...(kept(target) ?? freshState(target)), guildId: target.guildId }));
				await deleteMessages(before.filter(s => !next.some(n => n.channelId === s.channelId && n.ids === s.ids)));
				await q.updateBoard.run({ ...values, id, at: now() });
				await saveStates(id, next);
			}
			finally {
				await q.release.run(id);
			}
			await record(actor, 'serverlinks.update', id, { name: values.name, servers: targets.length }, values.guildId);
			const result = await sync(await getOrThrow(id));
			return { ...await getOrThrow(id), result };
		},

		async publish(actor, id) {
			need(actor);
			const board = await getOrThrow(id);
			if (!board.enabled) throw new ValidationError('Ce message est désactivé.');
			const result = await sync(board, { force: true });
			await record(actor, 'serverlinks.publish', id, { name: board.name }, board.guildId);
			return { ...await getOrThrow(id), result };
		},

		async remove(actor, id, { deleteMessage = true } = {}) {
			need(actor);
			const board = await getOrThrow(id);
			// A sending in progress would leave messages nobody knows about
			if (!await claim(id)) throw new ValidationError(BUSY);
			if (deleteMessage) await deleteMessages(statesOf(await rowOrThrow(id)));
			await q.removeBoard.run(id);
			await record(actor, 'serverlinks.delete', id, { name: board.name }, board.guildId);
		},

		// One drawn image for the preview of the panel (tiles and options as returned by `preview`)
		async image(actor, tiles, options = {}) {
			need(actor);
			const list = (Array.isArray(tiles) ? tiles : []).slice(0, MAX_TILES).map(tile => ({
				name: text(tile?.name, 100) || '?',
				icon: typeof tile?.icon === 'string' && /^https:\/\/\S{1,400}$/.test(tile.icon) ? tile.icon : null,
				description: text(tile?.description, 300),
				...(Number.isFinite(tile?.members) ? { members: tile.members } : {}),
				...(Number.isFinite(tile?.voice) ? { voice: tile.voice } : {}),
				...(Number.isFinite(tile?.boosts) ? { boosts: tile.boosts } : {}),
			}));
			if (!list.length) throw new ValidationError('Aucun serveur à dessiner.');
			return await mosaic(list, {
				style: IMAGE_STYLES.includes(options.style) ? options.style : 'tiles',
				columns: Number.isInteger(options.columns) ? options.columns : 5,
				names: options.names !== false,
				stats: Boolean(options.stats),
				accent: COLOR.test(options.accent ?? '') ? options.accent : null,
			});
		},

		// What a board (saved or being edited) would post, without sending anything
		async preview(actor, input) {
			need(actor);
			if (!SNOWFLAKE.test(input.guildId)) throw new ValidationError('Choisis le serveur du message.');
			const list = (await servers()).map(s => (s.listed && s.inviteMode === 'auto' && !s.inviteCode ? { ...s, inviteUrl: 'https://discord.gg/…', inviteCode: '…' } : s));
			return await render(normalizeBoardConfig(input), input.guildId, list, await categories());
		},

		// Periodic: dead invitations are replaced (automatic) or flagged (manual), servers that joined or left
		// the network appear or disappear, deleted messages are posted again
		async tick() {
			for (const server of await servers()) {
				if (!server.listed || !server.inviteCode) continue;
				const row = await q.guild.get(server.guildId);
				if (row.invite_checked_at && now() - row.invite_checked_at < INVITE_CHECK_MS) continue;
				const target = await executor.resolveInvite(server.inviteCode).catch(() => undefined);
				if (target === undefined || target === server.guildId) {
					await q.inviteState.run(null, now(), server.guildId);
				}
				else if (server.inviteMode === 'manual') {
					await q.inviteState.run('Cette invitation ne fonctionne plus : saisis un nouveau lien.', now(), server.guildId);
				}
				else {
					await q.setInvite.run(null, server.inviteChannelId, now(), server.guildId);
				}
			}
			return await syncAll();
		},
	};
}
