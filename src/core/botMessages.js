import { definePermission } from './permissions.js';
import { ForbiddenError, NotFoundError, ValidationError } from './errors.js';
import { normalizePayload } from './announcements.js';

definePermission('botmessages.manage', { label: 'Lire et modifier n’importe quel message envoyé par le bot', category: 'Messages' });

const LINK = /discord(?:app)?\.com\/channels\/(@me|\d{17,20})\/(\d{17,20})\/(\d{17,20})/;
const TOTAL = 6000;
const KEPT_VERSIONS = 10;

export function parseMessageLink(text) {
	const match = LINK.exec(String(text ?? ''));
	if (!match) throw new ValidationError('Lien invalide : sur Discord, clic droit sur le message, puis « Copier le lien du message ».');
	if (match[1] === '@me') throw new ValidationError('Ce lien mène à un message privé : seuls les messages des serveurs se modifient ici.');
	return { guildId: match[1], channelId: match[2], messageId: match[3] };
}

// Parts of the bot that rewrite their own messages: an edit made here lasts until they do it again
const OWNERS = [
	{ sql: 'SELECT 1 FROM built_messages WHERE message_id = @id', label: 'Créateur d’embeds', url: '/embeds' },
	{ sql: 'SELECT 1 FROM ticket_settings WHERE panel_message_id = @id UNION ALL SELECT 1 FROM ticket_panels WHERE message_id = @id', label: 'Tickets', url: '/tickets' },
	{ sql: 'SELECT 1 FROM live_message_targets WHERE discord_id = @id', label: 'Messages dynamiques', url: '/messages' },
	{ sql: 'SELECT 1 FROM feedback_boxes WHERE panel_message_id = @id UNION ALL SELECT 1 FROM feedback_items WHERE message_id = @id', label: 'Suggestions et bugs', url: '/feedback' },
	{ sql: 'SELECT 1 FROM recruit_positions WHERE panel_message_id = @id UNION ALL SELECT 1 FROM recruit_applications WHERE review_message_id = @id', label: 'Recrutement', url: '/recruitment' },
	{ sql: 'SELECT 1 FROM role_panels WHERE message_id = @id UNION ALL SELECT 1 FROM role_claims WHERE review_message_id = @id', label: 'Rôles à réclamer', url: '/role-claims' },
	{ sql: 'SELECT 1 FROM leaderboards WHERE message_id = @id', label: 'Classements', url: '/leaderboards' },
	{ sql: 'SELECT 1 FROM quest_weeks WHERE message_id = @id', label: 'Quêtes de la semaine', url: '/quests' },
	{ sql: 'SELECT 1 FROM fivem_status_messages WHERE message_id = @id', label: 'FiveM · Statut', url: '/fivem' },
	{ sql: 'SELECT 1 FROM meetings WHERE message_id = @id', label: 'Réunions', url: '/meetings' },
	{ sql: 'SELECT 1 FROM absences WHERE review_message_id = @id', label: 'Absences', url: '/absences' },
	{ sql: 'SELECT 1 FROM polls WHERE messages LIKE @like', label: 'Sondages', url: '/polls' },
	{ sql: 'SELECT 1 FROM giveaways WHERE messages LIKE @like', label: 'Giveaways', url: '/giveaways' },
	{ sql: 'SELECT 1 FROM rp_events WHERE messages LIKE @like', label: 'Événements RP', url: '/rp-events' },
	{ sql: 'SELECT 1 FROM changelog_entries WHERE messages LIKE @like', label: 'Changelog', url: '/changelog' },
	{ sql: 'SELECT 1 FROM stream_state WHERE live_messages LIKE @like', label: 'Streams, vidéos et flux', url: '/streams' },
	{ sql: 'SELECT 1 FROM server_link_boards b WHERE to_jsonb(b)::text LIKE @like', label: 'Liens entre serveurs', url: '/server-links' },
	{ sql: 'SELECT 1 FROM channel_features WHERE state LIKE @like', label: 'Salons automatiques', url: '/channel-features' },
	{ sql: 'SELECT 1 FROM onboarding_config WHERE config LIKE @like', label: 'Bienvenue et arrivées', url: '/onboarding' },
	{ sql: 'SELECT 1 FROM settings WHERE key LIKE \'takeover%\' AND value LIKE @like', label: 'Reprises', url: '/takeovers' },
	{ sql: 'SELECT 1 FROM settings WHERE key LIKE \'verification%\' AND value LIKE @like', label: 'Vérification', url: '/verification' },
];

const line = (value, max, label) => {
	const text = String(value ?? '').trim();
	if (text.length > max) throw new ValidationError(`${label} : ${max} caractères maximum.`);
	return text;
};

// { content, embeds: [{ source, …embed }], buttons: [{ key, label, url, emoji, style }], menus: [{ key, placeholder, options }] }
// source: which embed of the message it was (null: a new one) · key: place of an existing button (null: a new link)
export function normalizeEdit(input = {}, { hasFiles = false } = {}) {
	const content = line(input.content, 2000, 'Texte');
	const embeds = (Array.isArray(input.embeds) ? input.embeds : []).slice(0, 10)
		.filter(e => e && (e.title || e.description || e.imageUrl || e.thumbnailUrl || e.authorName || e.footerText || e.fields?.length))
		.map(e => ({ ...normalizePayload({ content: '.', embed: { ...e, enabled: true } }).embed, source: Number.isInteger(e.source) ? e.source : null }));
	const total = embeds.reduce((n, e) => n + [e.title, e.description, e.authorName, e.footerText, ...e.fields.flatMap(f => [f.name, f.value])].join('').length, 0);
	if (total > TOTAL) throw new ValidationError(`Les embeds dépassent ${TOTAL} caractères au total (${total}).`);
	const buttons = (Array.isArray(input.buttons) ? input.buttons : []).slice(0, 25).map((b) => {
		const link = b?.kind === 'link' || !b?.key;
		const out = { key: b?.key ? String(b.key) : null, label: line(b?.label, 80, 'Texte du bouton'), emoji: b?.emoji ? String(b.emoji).slice(0, 64) : null, url: null, style: b?.style ?? null };
		if (!out.label && !out.emoji) throw new ValidationError('Chaque bouton a besoin d’un texte ou d’un émoji.');
		if (link) {
			out.url = String(b?.url ?? '').trim();
			if (!/^(https?|discord):\/\/\S+$/i.test(out.url) || out.url.length > 512) throw new ValidationError(`Lien de bouton invalide : « ${out.url || out.label} ».`);
		}
		return out;
	});
	const menus = (Array.isArray(input.menus) ? input.menus : []).map(m => ({
		key: String(m?.key ?? ''),
		placeholder: line(m?.placeholder, 150, 'Texte du menu'),
		options: (Array.isArray(m?.options) ? m.options : []).map((o) => {
			const label = line(o?.label, 100, 'Choix du menu');
			if (!label) throw new ValidationError('Chaque choix du menu a besoin d’un texte.');
			return { value: String(o?.value ?? ''), label, description: line(o?.description, 100, 'Description d’un choix'), emoji: o?.emoji ? String(o.emoji).slice(0, 64) : null };
		}),
	}));
	if (!content && !embeds.length && !hasFiles) throw new ValidationError('Le message serait vide : garde un texte ou un embed.');
	return { content, embeds, buttons, menus };
}

// Any message the bot sent on a server of the network: found by its link or by looking through the channels, then edited
export function createBotMessages({ db, network, audit, executor, logger = console, now = Date.now }) {
	const q = {
		logChannels: db.prepare('SELECT DISTINCT channel_id FROM log_routes'),
		insert: db.prepare('INSERT INTO bot_message_edits (guild_id, channel_id, message_id, before, edited_by, edited_at) VALUES (?, ?, ?, ?, ?, ?)'),
		versions: db.prepare('SELECT * FROM bot_message_edits WHERE message_id = ? ORDER BY id DESC LIMIT ?'),
		prune: db.prepare('DELETE FROM bot_message_edits WHERE message_id = ? AND id NOT IN (SELECT id FROM bot_message_edits WHERE message_id = ? ORDER BY id DESC LIMIT ?)'),
	};

	function need(actor) {
		if (!actor.can('botmessages.manage')) throw new ForbiddenError('Permission manquante : botmessages.manage');
	}

	async function requireGuild(guildId) {
		if ((await network.find(guildId))?.status !== 'active') throw new ValidationError('Ce serveur ne fait pas partie du réseau.');
	}

	async function ownersOf(messageId) {
		const params = { id: messageId, like: `%${messageId}%` };
		const found = await Promise.all(OWNERS.map(o => db.prepare(o.sql).get(params).catch((error) => {
			logger.warn(`Owner of a message not checked (${o.label}):`, error.message);
			return null;
		})));
		return OWNERS.filter((_, i) => found[i]).map(({ label, url }) => ({ label, url }));
	}

	async function read({ guildId, channelId, messageId }) {
		await requireGuild(guildId);
		const { message, reason } = await executor.getBotMessage(guildId, channelId, messageId);
		if (!message) {
			throw reason === 'not_mine'
				? new ValidationError('Ce message n’a pas été envoyé par le bot : Discord ne laisse modifier que ses propres messages.')
				: new NotFoundError('Message introuvable : il a été supprimé, ou le bot ne voit pas ce salon.');
		}
		return message;
	}

	const service = {
		async get(actor, where) {
			need(actor);
			const message = await read(where);
			const versions = (await q.versions.all(where.messageId, KEPT_VERSIONS)).map(v => ({ id: v.id, editedBy: v.edited_by, editedAt: v.edited_at, payload: JSON.parse(v.before) }));
			return { ...message, owners: await ownersOf(where.messageId), versions };
		},

		find: async (actor, link) => service.get(actor, parseMessageLink(link)),

		// One channel, page after page, or the last messages of every channel of a server (log channels left out)
		async list(actor, { guildId, channelId = null, before = null }) {
			need(actor);
			await requireGuild(guildId);
			const skip = channelId ? [] : (await q.logChannels.all()).map(r => r.channel_id);
			return await executor.listBotMessages(guildId, { channelId, before, skip });
		},

		async edit(actor, where, input) {
			need(actor);
			const current = await read(where);
			if (!current.editable) throw new ValidationError('Ce type de message ne peut pas être modifié d’ici.');
			const payload = normalizeEdit(input, { hasFiles: current.attachments.length > 0 });
			await executor.editBotMessage(where.guildId, where.channelId, where.messageId, payload);
			await q.insert.run(where.guildId, where.channelId, where.messageId, JSON.stringify(current.payload), actor.id, now());
			await q.prune.run(where.messageId, where.messageId, KEPT_VERSIONS);
			await audit.record({
				actorId: actor.id, source: actor.source ?? 'panel', action: 'botmessages.edit', guildId: where.guildId, target: where.messageId,
				details: { salon: `<#${where.channelId}>`, message: `https://discord.com/channels/${where.guildId}/${where.channelId}/${where.messageId}` },
			});
			return await service.get(actor, where);
		},
	};
	return service;
}
