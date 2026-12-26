import { ButtonStyle, ComponentType, MessageFlags } from 'discord.js';
import { ValidationError } from '../core/errors.js';
import { buildEmbeds, emojiOf } from './messages.js';

// Reads a message of the bot in the shape the panel edits, and builds the edit back without breaking what it holds:
// buttons and menus keep their customId, images sent with the message stay attached to it.

// Shown for an embed without color; left as it is, the embed stays without color
export const NO_COLOR = '#2b2d31';
const STYLES = { [ButtonStyle.Primary]: 'primary', [ButtonStyle.Secondary]: 'secondary', [ButtonStyle.Success]: 'success', [ButtonStyle.Danger]: 'danger' };
const STYLE_IDS = Object.fromEntries(Object.entries(STYLES).map(([id, name]) => [name, Number(id)]));
const ATTACHMENT = /^https:\/\/(?:cdn|media)\.discordapp\.(?:com|net)\/attachments\/\d+\/\d+\/([^/?]+)/;

// The embeds written by the bot, not the previews Discord makes from the links
const ownEmbeds = message => message.embeds.map(e => e.data ?? e).filter(e => !e.type || e.type === 'rich');
const rowsOf = message => message.components.map(row => (typeof row.toJSON === 'function' ? row.toJSON() : row));
const emojiText = e => (!e ? null : e.id ? `<${e.animated ? 'a' : ''}:${e.name}:${e.id}>` : e.name ?? null);
const isV2 = message => Boolean(message.flags?.has?.(MessageFlags.IsComponentsV2));

export function readMessage(message) {
	const buttons = [];
	const menus = [];
	rowsOf(message).forEach((row, r) => (row.components ?? []).forEach((c, i) => {
		const key = `${r}:${i}`;
		if (c.type === ComponentType.Button && c.style === ButtonStyle.Link) {buttons.push({ key, kind: 'link', label: c.label ?? '', emoji: emojiText(c.emoji), url: c.url, style: null });}
		else if (c.type === ComponentType.Button && STYLES[c.style]) {buttons.push({ key, kind: 'action', label: c.label ?? '', emoji: emojiText(c.emoji), url: null, style: STYLES[c.style] });}
		else if (c.type !== ComponentType.Button) {
			menus.push({ key, placeholder: c.placeholder ?? '', options: (c.options ?? []).map(o => ({ value: o.value, label: o.label, description: o.description ?? '', emoji: emojiText(o.emoji) })) });
		}
	}));
	return {
		id: message.id,
		channelId: message.channelId,
		channelName: message.channel?.name ?? null,
		guildId: message.guildId,
		url: message.url,
		createdAt: message.createdTimestamp,
		editedAt: message.editedTimestamp ?? null,
		// Messages made of "components v2" have no text nor embeds to edit
		editable: !isV2(message),
		attachments: [...message.attachments.values()].map(a => ({ name: a.name, url: a.url })),
		payload: {
			content: message.content ?? '',
			embeds: ownEmbeds(message).map((e, source) => ({
				source, enabled: true, title: e.title ?? '', url: e.url ?? null, description: e.description ?? '',
				color: Number.isInteger(e.color) ? `#${e.color.toString(16).padStart(6, '0')}` : NO_COLOR,
				authorName: e.author?.name ?? '', authorIconUrl: e.author?.icon_url ?? null, thumbnailUrl: e.thumbnail?.url ?? null, imageUrl: e.image?.url ?? null,
				footerText: e.footer?.text ?? '', footerIconUrl: e.footer?.icon_url ?? null, timestamp: Boolean(e.timestamp),
				fields: (e.fields ?? []).map(f => ({ name: f.name, value: f.value, inline: Boolean(f.inline) })),
			})),
			buttons,
			menus,
		},
	};
}

// One line of the list
export function summarize(message) {
	const [embed] = ownEmbeds(message);
	const text = [message.content, embed?.title, embed?.author?.name, embed?.description].filter(Boolean).join(' · ').replace(/\s+/g, ' ');
	return {
		id: message.id, channelId: message.channelId, channelName: message.channel?.name ?? null, createdAt: message.createdTimestamp, editedAt: message.editedTimestamp ?? null,
		text: text.slice(0, 300), color: Number.isInteger(embed?.color) ? `#${embed.color.toString(16).padStart(6, '0')}` : null,
		embeds: ownEmbeds(message).length, buttons: rowsOf(message).reduce((n, r) => n + (r.components?.length ?? 0), 0), attachments: message.attachments.size,
	};
}

function setEmoji(component, value) {
	const emoji = emojiOf(value);
	if (!emoji) delete component.emoji;
	// Untouched when it is the same: Discord wants the name of a server emoji too
	else if (emojiText(component.emoji) !== value) component.emoji = typeof emoji === 'string' ? { name: emoji } : emoji;
}

function editComponents(message, payload) {
	const buttons = new Map((payload.buttons ?? []).filter(b => b.key).map(b => [b.key, b]));
	const menus = new Map((payload.menus ?? []).map(m => [m.key, m]));
	const rows = rowsOf(message).map((row, r) => ({
		...row,
		components: (row.components ?? []).map((original, i) => {
			const key = `${r}:${i}`;
			const c = { ...original };
			if (c.type === ComponentType.Button) {
				const wanted = buttons.get(key);
				const link = c.style === ButtonStyle.Link;
				// Only links can be taken away: the other buttons make something of the bot work
				if (!wanted) return link ? null : c;
				if (wanted.label || wanted.emoji) {
					if (wanted.label) c.label = wanted.label;
					else delete c.label;
					setEmoji(c, wanted.emoji);
				}
				if (link) c.url = wanted.url;
				else if (STYLE_IDS[wanted.style]) c.style = STYLE_IDS[wanted.style];
				return c;
			}
			const wanted = menus.get(key);
			if (!wanted) return c;
			if (wanted.placeholder) c.placeholder = wanted.placeholder;
			else delete c.placeholder;
			if (c.options) {
				const options = new Map((wanted.options ?? []).map(o => [o.value, o]));
				c.options = c.options.map((o) => {
					const next = { ...o };
					const w = options.get(o.value);
					if (!w) return next;
					if (w.label) next.label = w.label;
					if (w.description) next.description = w.description;
					else delete next.description;
					setEmoji(next, w.emoji);
					return next;
				});
			}
			return c;
		}).filter(Boolean),
	})).filter(row => row.components.length);

	for (const added of (payload.buttons ?? []).filter(b => !b.key)) {
		const button = { type: ComponentType.Button, style: ButtonStyle.Link, url: added.url };
		if (added.label) button.label = added.label;
		setEmoji(button, added.emoji);
		let row = rows.find(x => x.components.length < 5 && x.components.every(c => c.type === ComponentType.Button));
		if (!row) {
			if (rows.length >= 5) throw new ValidationError('Plus de place pour un bouton : un message a 5 lignes de boutons ou de menus au maximum.');
			row = { type: ComponentType.ActionRow, components: [] };
			rows.push(row);
		}
		row.components.push(button);
	}
	return rows;
}

export function editBody(message, payload) {
	if (isV2(message)) throw new ValidationError('Ce type de message ne peut pas être modifié d’ici.');
	const originals = ownEmbeds(message);
	const urls = new Set(originals.flatMap(e => [e.image?.url, e.thumbnail?.url, e.author?.icon_url, e.footer?.icon_url]).filter(Boolean));
	// An image sent with the message: named by its file, or Discord shows it a second time outside the embed
	const own = url => (url && urls.has(url) && ATTACHMENT.test(url) ? `attachment://${ATTACHMENT.exec(url)[1]}` : url);
	const embeds = payload.embeds.map((e) => {
		const [embed] = buildEmbeds({ embed: { ...e, enabled: true, imageUrl: own(e.imageUrl), thumbnailUrl: own(e.thumbnailUrl), authorIconUrl: own(e.authorIconUrl), footerIconUrl: own(e.footerIconUrl) } });
		const data = embed.toJSON();
		const before = originals[e.source];
		if (before) {
			// The original date, not the date of the edit
			if (e.timestamp && before.timestamp) data.timestamp = before.timestamp;
			if (data.author && before.author?.url) data.author.url = before.author.url;
			if (!Number.isInteger(before.color) && e.color === NO_COLOR) delete data.color;
		}
		return data;
	});
	return {
		content: payload.content || null,
		// Nothing said about embeds when there never was one: the link previews stay
		...(embeds.length || originals.length ? { embeds } : {}),
		components: editComponents(message, payload),
		allowedMentions: { parse: [] },
	};
}
