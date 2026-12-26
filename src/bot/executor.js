import { ActionRowBuilder, ActivityType, AttachmentBuilder, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder, GuildVerificationLevel, OverwriteType, PermissionFlagsBits, PermissionsBitField, RESTJSONErrorCodes } from 'discord.js';
import { noticePayload, panelPayload, ratingPayload, welcomePayload } from './ticketsUi.js';
import { buildEmbeds, emojiOf } from './messages.js';
import { roomPanel } from './voiceUi.js';
import { pollPayload, pollResultsPayload } from './pollsUi.js';
import { giveawayPayload, winnersPayload } from './giveawaysUi.js';
import { boxPanelPayload, feedbackPayload, reviewPayload } from './feedbackUi.js';
import { applicationPayload, interviewNoticePayload, recruitmentPanelPayload } from './recruitmentUi.js';
import { takeoverPanelPayload } from './takeoversUi.js';
import { fivemPayload } from './fivemUi.js';
import { rpEventPayload } from './rpEventsUi.js';
import { absencePayload } from './absencesUi.js';
import { roleClaimPayload, rolePanelPayload } from './roleClaimsUi.js';
import { leaderboardPayload } from './leaderboardsUi.js';
import { awayPayload } from './cityLifeUi.js';
import { questBoardPayload } from './questsUi.js';
import { editBody, readMessage, summarize } from './messageEditor.js';
import { ValidationError } from '../core/errors.js';
import { musicPayload } from './musicUi.js';
import { builtPayload, verificationPanelPayload } from './channelsUi.js';
import { appealPayload } from './appealsUi.js';
import { meetingDMPayload, meetingPayload, summaryPayload } from './meetingsUi.js';

const COLORS = {
	info: 0x5865f2,
	success: 0x57f287,
	warning: 0xfee75c,
	danger: 0xed4245,
	neutral: 0x4f545c,
	brand: 0xff9628,
	purple: 0x9b59b6,
	pink: 0xf47fff,
	teal: 0x1abc9c,
};

// Emoji in front of the title of each log category
const CATEGORY_EMOJI = {
	messages: '💬', members: '👥', voice: '🔊', invites: '✉️', roles: '🎭', member_roles: '🎭', channels: '📁', threads: '🧵', server: '🏠',
	integrations: '🔌', discord_moderation: '🛡️', sanctions: '⚖️', ranks: '🎖️', network: '🌐', panel: '🖥️', system: '⚙️', logs: '📜', tickets: '🎫',
	automod: '🤖', antiraid: '🚨', music: '🎵', fivem: '🎮', fivemdata: '🎮', fivemroles: '🎮', meetings: '📅', absences: '🏖️', recruitment: '📝',
	appeals: '📨', archives: '🗄️', verification: '✅', giveaways: '🎉', polls: '📊', announcements: '📢', onboarding: '👋', staff_sync: '🔁',
	permissions: '🔐', backups: '💾', templates: '🧩', streams: '📺', rp_events: '🎭', staff_activity: '📈', dms: '📩', feedback: '💡',
};

// "#ff9628", 0xff9628 or a named color
function colorOf(color) {
	if (typeof color === 'number') return color;
	if (typeof color === 'string' && /^#?[0-9a-f]{6}$/i.test(color)) return parseInt(color.replace('#', ''), 16);
	return COLORS[color] ?? COLORS.info;
}

const TEXT_TYPES = new Set([ChannelType.GuildText, ChannelType.GuildAnnouncement]);
// Roles carrying these can moderate or administrate: only the owner may hand them out from the panel
const DANGEROUS_PERMISSIONS = [
	PermissionFlagsBits.Administrator,
	PermissionFlagsBits.ManageGuild,
	PermissionFlagsBits.ManageRoles,
	PermissionFlagsBits.ManageChannels,
	PermissionFlagsBits.ManageWebhooks,
	PermissionFlagsBits.BanMembers,
	PermissionFlagsBits.KickMembers,
	PermissionFlagsBits.ModerateMembers,
	PermissionFlagsBits.ManageMessages,
	PermissionFlagsBits.MentionEveryone,
];
// Closed to the members in a suggestion channel, except for the roles carrying one of CHANNEL_STAFF
const CHANNEL_WRITING = ['SendMessages', 'CreatePublicThreads', 'CreatePrivateThreads'];
const CHANNEL_STAFF = [PermissionFlagsBits.ManageMessages, PermissionFlagsBits.ManageChannels];
const LOG_PERMISSIONS = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks];

// A log message ({ title, description, fields, color, author, thumbnail, image, url, footer, category, type }) as an embed
export function toEmbed(message) {
	const embed = new EmbedBuilder().setColor(colorOf(message.color));
	const emoji = message.category ? CATEGORY_EMOJI[message.category] : null;
	const title = message.title && emoji && !/^\p{Extended_Pictographic}/u.test(message.title) ? `${emoji} ${message.title}` : message.title;
	if (title) embed.setTitle(title.slice(0, 256));
	if (message.url && /^https?:\/\//.test(message.url)) embed.setURL(message.url);
	if (message.author?.name) embed.setAuthor({ name: message.author.name.slice(0, 256), iconURL: message.author.iconUrl ?? undefined, url: message.author.url ?? undefined });
	if (message.thumbnail && /^https?:\/\//.test(message.thumbnail)) embed.setThumbnail(message.thumbnail);
	if (message.image && /^https?:\/\//.test(message.image)) embed.setImage(message.image);
	if (message.description) embed.setDescription(message.description.slice(0, 4096));
	if (message.fields?.length) {
		embed.addFields(message.fields.slice(0, 25).map(f => ({
			name: String(f.name).slice(0, 256),
			value: String(f.value || '—').slice(0, 1024),
			inline: Boolean(f.inline),
		})));
	}
	const footer = [message.footer, message.categoryLabel].filter(Boolean).join(' · ');
	if (footer) embed.setFooter({ text: footer.slice(0, 2048) });
	embed.setTimestamp(message.timestamp ? new Date(message.timestamp) : new Date());
	return embed;
}

// [{ name, content }] -> attachments
function toFiles(files = []) {
	return files.map(f => new AttachmentBuilder(Buffer.from(f.content, 'utf8'), { name: f.name }));
}

const TICKET_MEMBER = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks];

function canRead(channel) {
	const me = channel.guild.members.me;
	return Boolean(me && channel.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory]));
}

function canSend(channel) {
	const me = channel.guild.members.me;
	return Boolean(me && channel.permissionsFor(me)?.has(LOG_PERMISSIONS));
}

// Permissions of a personal voice channel from its state
function roomOverwrites(guild, { ownerId, locked, hidden, permitted = [], rejected = [] }) {
	const everyone = { id: guild.id, allow: [], deny: [] };
	if (locked) everyone.deny.push(PermissionFlagsBits.Connect);
	if (hidden) everyone.deny.push(PermissionFlagsBits.ViewChannel);
	const people = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect];
	return [
		everyone,
		{ id: guild.client.user.id, allow: [...people, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.MoveMembers, PermissionFlagsBits.SendMessages] },
		{ id: ownerId, allow: [...people, PermissionFlagsBits.Speak, PermissionFlagsBits.Stream] },
		...permitted.filter(id => id !== ownerId).map(id => ({ id, allow: people })),
		...rejected.filter(id => id !== ownerId).map(id => ({ id, deny: people })),
	];
}

function notInGuild(guildId) {
	const error = new Error(`The bot is not on server ${guildId}`);
	error.code = 'NO_GUILD';
	return error;
}

// The only piece of code that talks to Discord on behalf of src/core
export function createExecutor(client) {
	// Display name and avatar of the author of a suggestion / bug
	async function feedbackAuthor(item) {
		if (!item.authorId) return null;
		const user = await client.users.fetch(item.authorId).catch(() => null);
		return user ? { name: user.globalName ?? user.username, avatar: user.displayAvatarURL({ size: 64 }) } : null;
	}

	// channelId -> webhook used to answer tickets from the panel
	const ticketWebhooks = new Map();
	// A search waits this long for a list still loading (bot just started), then goes on with the members known
	const MEMBER_WAIT_MS = 3000;
	// Discord refuses the same full list twice within 30 s; a cache far below the member count is loaded again after 10 min
	const MEMBER_RETRY_MS = 30_000;
	const MEMBER_RELOAD_MS = 10 * 60_000;

	// A message of a channel (or thread) of this server; null when it is gone or out of reach
	async function botMessageOf(guildId, channelId, messageId) {
		const channel = await client.channels.fetch(channelId).catch(() => null);
		if (channel?.guildId !== guildId || !channel.isTextBased()) return null;
		return channel.messages.fetch({ message: messageId, force: true }).catch(() => null);
	}

	function guildOf(guildId) {
		const guild = client.guilds.cache.get(guildId);
		if (!guild) throw notInGuild(guildId);
		return guild;
	}

	// Servers whose whole member list was loaded: the gateway then keeps it up to date (joins, leaves, role changes)
	const fullMemberLists = new Set();
	const memberLoads = new Map();
	// guildId -> time of the last load, done or failed
	const memberLoadedAt = new Map();
	async function allMembers(guild) {
		const size = guild.members.cache.size;
		const since = Date.now() - (memberLoadedAt.get(guild.id) ?? 0);
		if (fullMemberLists.has(guild.id) && (size >= guild.memberCount * 0.9 || since < MEMBER_RELOAD_MS)) return;
		// Already all there (loaded elsewhere, small server sent whole at connection)
		if (size > 0 && size >= guild.memberCount) return void fullMemberLists.add(guild.id);
		if (!memberLoads.has(guild.id)) {
			if (since < MEMBER_RETRY_MS) return;
			memberLoads.set(guild.id, guild.members.fetch()
				.then(() => fullMemberLists.add(guild.id))
				// Not loaded (timeout on a huge server...): the cache is used as it is, and the load is tried again later
				.catch(() => null)
				.finally(() => {
					memberLoadedAt.set(guild.id, Date.now());
					memberLoads.delete(guild.id);
				}));
		}
		await memberLoads.get(guild.id);
	}

	async function memberOf(guild, userId) {
		try {
			return guild.members.cache.get(userId) ?? await guild.members.fetch(userId);
		}
		catch (error) {
			if (error.code === RESTJSONErrorCodes.UnknownMember || error.code === RESTJSONErrorCodes.UnknownUser) return null;
			throw error;
		}
	}

	return {
		botUserId() {
			return client.user?.id ?? null;
		},

		// --- Moderation (a return value of 'not_member' means "nothing to do there") -------
		async ban(guildId, userId, { reason, deleteMessageSeconds = 0 } = {}) {
			await guildOf(guildId).bans.create(userId, { reason, deleteMessageSeconds });
		},

		async unban(guildId, userId, reason) {
			try {
				await guildOf(guildId).bans.remove(userId, reason);
			}
			catch (error) {
				if (error.code === RESTJSONErrorCodes.UnknownBan) return 'not_member';
				throw error;
			}
		},

		async kick(guildId, userId, reason) {
			const member = await memberOf(guildOf(guildId), userId);
			if (!member) return 'not_member';
			await member.kick(reason);
		},

		async timeout(guildId, userId, ms, reason) {
			const member = await memberOf(guildOf(guildId), userId);
			if (!member) return 'not_member';
			await member.timeout(ms, reason);
		},

		async fetchBans(guildId) {
			const bans = await guildOf(guildId).bans.fetch();
			return [...bans.values()].map(b => ({ userId: b.user.id, username: b.user.username, reason: b.reason }));
		},

		// --- Moderation commands -------------------------------------------------------------
		// Deletes the last `count` matching messages (Discord only bulk-deletes messages under 14 days)
		async purgeMessages(channelId, { count, userId, contains, botsOnly }) {
			const channel = await client.channels.fetch(channelId);
			const limit = Date.now() - 14 * 86_400_000 + 60_000;
			let deleted = 0;
			let before;
			let scanned = 0;
			while (deleted < count && scanned < 2000) {
				const batch = await channel.messages.fetch({ limit: 100, before });
				if (!batch.size) break;
				scanned += batch.size;
				before = batch.last().id;
				const wanted = [...batch.values()]
					.filter(m => m.createdTimestamp > limit && !m.pinned)
					.filter(m => !userId || m.author.id === userId)
					.filter(m => !botsOnly || m.author.bot)
					.filter(m => !contains || m.content.toLowerCase().includes(contains.toLowerCase()))
					.slice(0, count - deleted);
				if (wanted.length) {
					const done = await channel.bulkDelete(wanted.map(m => m.id), true);
					deleted += done.size;
				}
				if (batch.last().createdTimestamp <= limit) break;
			}
			return deleted;
		},

		async setChannelLocked(channelId, locked, reason) {
			const channel = await client.channels.fetch(channelId);
			await channel.permissionOverwrites.edit(channel.guild.id, { SendMessages: locked ? false : null, SendMessagesInThreads: locked ? false : null, AddReactions: locked ? false : null }, { reason });
		},

		// Locks every text channel where @everyone can currently write, returns their ids
		async lockGuild(guildId, reason) {
			const guild = guildOf(guildId);
			const everyone = guild.roles.everyone;
			const locked = [];
			for (const channel of guild.channels.cache.values()) {
				if (!TEXT_TYPES.has(channel.type)) continue;
				const perms = channel.permissionsFor(everyone);
				if (!perms?.has(PermissionFlagsBits.ViewChannel) || !perms.has(PermissionFlagsBits.SendMessages)) continue;
				await channel.permissionOverwrites.edit(everyone, { SendMessages: false, SendMessagesInThreads: false, AddReactions: false }, { reason });
				locked.push(channel.id);
			}
			return locked;
		},

		async unlockChannels(channelIds, reason) {
			for (const id of channelIds) {
				const channel = await client.channels.fetch(id).catch(() => null);
				if (channel) await channel.permissionOverwrites.edit(channel.guild.id, { SendMessages: null, SendMessagesInThreads: null, AddReactions: null }, { reason });
			}
		},

		async setSlowmode(channelId, seconds, reason) {
			const channel = await client.channels.fetch(channelId);
			await channel.setRateLimitPerUser(seconds, reason);
		},

		async voiceDisconnect(guildId, userId, reason) {
			const member = await memberOf(guildOf(guildId), userId);
			if (!member?.voice.channelId) return 'not_in_voice';
			await member.voice.disconnect(reason);
		},

		async voiceMove(guildId, userId, channelId, reason) {
			const member = await memberOf(guildOf(guildId), userId);
			if (!member?.voice.channelId) return 'not_in_voice';
			await member.voice.setChannel(channelId, reason);
		},

		async voiceMute(guildId, userId, muted, reason) {
			const member = await memberOf(guildOf(guildId), userId);
			if (!member?.voice.channelId) return 'not_in_voice';
			await member.voice.setMute(muted, reason);
		},

		// Position of the highest role of a member (null if not a member)
		async getMemberTopRolePosition(guildId, userId) {
			const member = await memberOf(guildOf(guildId), userId);
			return member ? member.roles.highest.position : null;
		},

		// Restriction role: created below the bot's role if missing, denied on every category and unsynced channel
		async ensureRestrictionRole(guildId, { roleId, name, deny, resync = false }) {
			const guild = guildOf(guildId);
			let role = roleId ? guild.roles.cache.get(roleId) : null;
			const created = !role;
			if (!role) {
				role = await guild.roles.create({ name: name.slice(0, 100), permissions: [], mentionable: false, hoist: false, reason: 'Rôle de restriction du réseau' });
				const top = guild.members.me.roles.highest.position;
				await role.setPosition(Math.max(top - 1, 1)).catch(() => null);
			}
			else if (role.name !== name) {
				await role.setName(name.slice(0, 100)).catch(() => null);
			}
			if (created || resync) {
				const overwrite = Object.fromEntries(deny.map(p => [p, false]));
				for (const channel of guild.channels.cache.values()) {
					if (!('permissionOverwrites' in channel)) continue;
					if (channel.type !== ChannelType.GuildCategory && channel.permissionsLocked) continue;
					await channel.permissionOverwrites.create(role, overwrite, { reason: 'Rôle de restriction' }).catch(() => null);
				}
			}
			return role.id;
		},

		async applyRestrictionOverwrites(channelId, entries) {
			const channel = await client.channels.fetch(channelId);
			if (!('permissionOverwrites' in channel)) return;
			if (channel.type !== ChannelType.GuildCategory && channel.permissionsLocked) return;
			for (const { roleId, deny } of entries) {
				if (!channel.guild.roles.cache.has(roleId)) continue;
				await channel.permissionOverwrites.create(roleId, Object.fromEntries(deny.map(p => [p, false])), { reason: 'Rôle de restriction' });
			}
		},

		async deleteMessage(channelId, messageId) {
			const channel = await client.channels.fetch(channelId);
			await channel.messages.delete(messageId);
		},

		// Announcement: text + embed, pings of the target, optional crosspost in announcement channels
		// options: files [{ name, attachment }], gallery (image URLs shown with the main image), attachments, buttons, reactions, pin, thread
		async sendAnnouncement(channelId, payload, target, options = {}) {
			const channel = await client.channels.fetch(channelId);
			const embeds = buildEmbeds(payload);
			// Gallery: embeds sharing the same URL are shown as one block of images
			if (embeds.length && options.gallery?.length) {
				const link = payload.embed.url ?? 'https://discord.com';
				embeds[0].setURL(link);
				for (const src of options.gallery) embeds.push(new EmbedBuilder().setURL(link).setImage(src));
			}
			const ping = { everyone: '@everyone', here: '@here', roles: target.roleIds.map(id => `<@&${id}>`).join(' '), none: '' }[target.ping];
			const content = [ping, payload.content].filter(Boolean).join('\n');
			const buttons = (options.buttons ?? []).map((b) => {
				const button = new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(b.label).setURL(b.url);
				if (emojiOf(b.emoji)) button.setEmoji(emojiOf(b.emoji));
				return button;
			});
			const files = (options.files ?? []).map(f => new AttachmentBuilder(f.attachment, { name: f.name }));
			// Discord hides files used inside the embed (attachment://); the others show under the message
			const message = await channel.send({
				content: content || undefined,
				embeds,
				files,
				components: buttons.length ? [new ActionRowBuilder().addComponents(buttons)] : [],
				allowedMentions: {
					parse: target.ping === 'everyone' || target.ping === 'here' ? ['everyone'] : [],
					roles: target.ping === 'roles' ? target.roleIds : [],
				},
			});
			if (target.publish && channel.type === ChannelType.GuildAnnouncement) await message.crosspost().catch(() => null);
			if (options.pin) await message.pin().catch(() => null);
			for (const r of options.reactions ?? []) await message.react(emojiOf(r)?.id ?? r).catch(() => null);
			if (options.thread?.enabled && [ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) {
				await message.startThread({ name: (options.thread.name || payload.embed?.title || 'Discussion').slice(0, 100) }).catch(() => null);
			}
			return message.id;
		},

		// --- Polls ---------------------------------------------------------------------------
		async upsertPollMessage(channelId, messageId, data, { target } = {}) {
			const channel = await client.channels.fetch(channelId);
			const payload = pollPayload(data, { target });
			if (messageId) {
				const existing = await channel.messages.fetch(messageId).catch(() => null);
				if (existing) {
					await existing.edit({ ...payload, content: existing.content || null });
					return existing.id;
				}
				return messageId;
			}
			const message = await channel.send({ ...payload, content: payload.content || undefined });
			if (data.poll.settings.pin) await message.pin().catch(() => null);
			return message.id;
		},

		async upsertGiveawayMessage(channelId, messageId, data, { target } = {}) {
			const channel = await client.channels.fetch(channelId);
			const payload = giveawayPayload(data, { target });
			if (messageId) {
				const existing = await channel.messages.fetch(messageId).catch(() => null);
				if (existing) await existing.edit({ ...payload, content: existing.content || null });
				return messageId;
			}
			return (await channel.send({ ...payload, content: payload.content || undefined })).id;
		},

		async announceGiveawayWinners(channelId, messageId, data) {
			const channel = await client.channels.fetch(channelId);
			await channel.send({ ...winnersPayload(data), reply: { messageReference: messageId, failIfNotExists: false } });
		},

		// --- Staff meetings --------------------------------------------------------------------
		async upsertMeetingMessage(channelId, messageId, view) {
			const channel = await client.channels.fetch(channelId);
			const payload = meetingPayload(view);
			if (messageId) {
				const existing = await channel.messages.fetch(messageId).catch(() => null);
				if (existing) {
					await existing.edit(payload);
					return messageId;
				}
			}
			return (await channel.send(payload)).id;
		},

		async sendMeetingDM(userId, view, options) {
			const user = await client.users.fetch(userId);
			await user.send({ ...meetingDMPayload(view, options), allowedMentions: { parse: [] } });
		},

		async sendMeetingSummary(channelId, view) {
			const channel = await client.channels.fetch(channelId);
			return (await channel.send(summaryPayload(view))).id;
		},

		// People (not bots) in a voice channel right now
		async voiceMembers(channelId) {
			const channel = await client.channels.fetch(channelId).catch(() => null);
			if (!channel?.isVoiceBased()) return [];
			return [...channel.members.values()].filter(m => !m.user.bot).map(m => m.id);
		},

		// --- Opening hours, archives, appeals ------------------------------------------------
		// closed: @everyone can no longer write (or no longer see the channel with hide); open: back to the category's rules
		async setChannelAccess(channelId, { closed, hide = false }, reason) {
			const channel = await client.channels.fetch(channelId);
			const everyone = channel.guild.roles.everyone;
			const perms = hide
				? { ViewChannel: closed ? false : null }
				: { SendMessages: closed ? false : null, SendMessagesInThreads: closed ? false : null, AddReactions: closed ? false : null, Connect: channel.isVoiceBased() ? (closed ? false : null) : undefined };
			for (const key of Object.keys(perms)) if (perms[key] === undefined) delete perms[key];
			await channel.permissionOverwrites.edit(everyone, perms, { reason });
		},

		// Messages of a channel, oldest first: the last `limit`, or those of a period
		async fetchChannelHistory(channelId, { limit = 1000, from = null, to = null }) {
			const channel = await client.channels.fetch(channelId);
			if (!channel?.isTextBased()) throw new Error('Ce salon n’a pas de messages.');
			const collected = [];
			let before;
			while (collected.length < limit) {
				const batch = await channel.messages.fetch({ limit: 100, before });
				if (!batch.size) break;
				before = batch.last().id;
				const list = [...batch.values()].filter(m => (!to || m.createdTimestamp <= to) && (!from || m.createdTimestamp >= from));
				collected.push(...list);
				if (from && batch.last().createdTimestamp < from) break;
			}
			// Names behind the <@id>, <@&id> and <#id> of the texts, for readable exports
			const mentions = { users: {}, roles: {}, channels: {} };
			const messages = collected.slice(0, limit).reverse().map((m) => {
				for (const u of m.mentions.users.values()) mentions.users[u.id] = m.mentions.members?.get(u.id)?.displayName ?? u.globalName ?? u.username;
				for (const r of m.mentions.roles.values()) mentions.roles[r.id] = { name: r.name, color: r.hexColor !== '#000000' ? r.hexColor : null };
				for (const c of m.mentions.channels.values()) mentions.channels[c.id] = c.name;
				const replied = m.reference?.messageId ? channel.messages.cache.get(m.reference.messageId) : null;
				return {
					id: m.id,
					authorId: m.author.id,
					authorName: m.member?.displayName ?? m.author.globalName ?? m.author.username,
					authorAvatar: m.author.displayAvatarURL({ size: 64 }),
					authorColor: m.member && m.member.displayHexColor !== '#000000' ? m.member.displayHexColor : null,
					bot: m.author.bot,
					content: m.content,
					createdAt: m.createdTimestamp,
					editedAt: m.editedTimestamp,
					replyTo: m.reference?.messageId ? (replied?.member?.displayName ?? replied?.author.username ?? 'un message') : null,
					replyText: replied?.content?.slice(0, 100) ?? null,
					attachments: [...m.attachments.values()].map(a => ({ name: a.name, url: a.url, contentType: a.contentType, size: a.size })),
					embeds: m.embeds.map(e => ({
						title: e.title, description: e.description, color: e.hexColor, url: e.url,
						author: e.author?.name ?? null, authorIcon: e.author?.iconURL ?? null,
						fields: e.fields.map(f => ({ name: f.name, value: f.value, inline: f.inline })),
						image: e.image?.url ?? null, thumbnail: e.thumbnail?.url ?? null,
						footer: e.footer?.text ?? null, timestamp: e.timestamp ? Date.parse(e.timestamp) : null,
					})),
					stickers: [...m.stickers.values()].map(s => ({ id: s.id, name: s.name, format: s.format })),
					reactions: [...m.reactions.cache.values()].map(r => ({ emoji: r.emoji.id ? `<${r.emoji.animated ? 'a' : ''}:${r.emoji.name}:${r.emoji.id}>` : r.emoji.name, count: r.count })),
					components: m.components.flatMap(row => row.components ?? []).filter(c => c.label).map(c => ({ label: c.label, url: c.url ?? null })),
				};
			});
			return { channelName: channel.name, messages, mentions };
		},

		async upsertAppealMessage(channelId, messageId, view, { pingRoleIds = [] } = {}) {
			const channel = await client.channels.fetch(channelId);
			const payload = appealPayload(view);
			if (messageId) {
				const existing = await channel.messages.fetch(messageId).catch(() => null);
				if (existing) {
					await existing.edit(payload);
					return messageId;
				}
			}
			const content = pingRoleIds.length ? pingRoleIds.map(id => `<@&${id}>`).join(' ') : undefined;
			return (await channel.send({ ...payload, content, allowedMentions: { roles: pingRoleIds, users: [] } })).id;
		},

		// --- Automatic channels, verification, embed builder ---------------------------------
		async react(channelId, messageId, emoji) {
			const channel = await client.channels.fetch(channelId);
			await (await channel.messages.fetch(messageId)).react(emoji);
		},

		// Announcement channel: pushed to the servers that follow it
		async crosspost(channelId, messageId) {
			const channel = await client.channels.fetch(channelId);
			const message = await channel.messages.fetch(messageId);
			if (message.crosspostable) await message.crosspost();
		},

		// A short notice, deleted after a few seconds
		async sendTemporary(channelId, content, ms = 6000) {
			const channel = await client.channels.fetch(channelId);
			const message = await channel.send({ content, allowedMentions: { users: [...content.matchAll(/<@(\d+)>/g)].map(m => m[1]) } });
			setTimeout(() => message.delete().catch(() => null), ms).unref?.();
			return message.id;
		},

		async publishVerificationPanel(channelId, messageId, config) {
			const channel = await client.channels.fetch(channelId);
			const payload = verificationPanelPayload(config);
			if (messageId) {
				const existing = await channel.messages.fetch(messageId).catch(() => null);
				if (existing) {
					await existing.edit(payload);
					return messageId;
				}
			}
			return (await channel.send(payload)).id;
		},

		async upsertBuiltMessage(channelId, messageId, payload) {
			const channel = await client.channels.fetch(channelId);
			const data = builtPayload(payload);
			const stickers = payload.stickers ?? [];
			if (messageId) {
				const existing = await channel.messages.fetch(messageId).catch(() => null);
				// Discord cannot change the stickers of a sent message: other stickers mean a new message
				const sameStickers = existing && [...existing.stickers.keys()].sort().join() === [...stickers].sort().join();
				if (existing && sameStickers) {
					await existing.edit(data);
					return messageId;
				}
				if (existing) await existing.delete().catch(() => null);
			}
			return (await channel.send({ ...data, ...(stickers.length ? { stickers } : {}), allowedMentions: { parse: [] } })).id;
		},

		// --- Music -----------------------------------------------------------------------------
		// The now-playing message: edited in place while it is among the last messages, re-sent at the bottom otherwise
		async upsertMusicMessage(channelId, messageId, view, { keepPlace = false } = {}) {
			const channel = await client.channels.fetch(channelId);
			const payload = musicPayload(view);
			if (messageId) {
				const recent = await channel.messages.fetch({ limit: 5 }).catch(() => null);
				const existing = recent?.get(messageId);
				if (existing || view.ended || keepPlace) {
					const target = existing ?? await channel.messages.fetch(messageId).catch(() => null);
					if (target) await target.edit(payload);
					return messageId;
				}
				await channel.messages.delete(messageId).catch(() => null);
			}
			return (await channel.send(payload)).id;
		},

		// --- Absences ------------------------------------------------------------------------
		async upsertAbsenceMessage(channelId, messageId, view, { pingRoleIds = [] } = {}) {
			const channel = await client.channels.fetch(channelId);
			const payload = absencePayload(view);
			if (messageId) {
				const existing = await channel.messages.fetch(messageId).catch(() => null);
				if (existing) {
					await existing.edit(payload);
					return messageId;
				}
			}
			const content = pingRoleIds.length ? pingRoleIds.map(id => `<@&${id}>`).join(' ') : undefined;
			return (await channel.send({ ...payload, content, allowedMentions: { roles: pingRoleIds, users: [] } })).id;
		},

		// --- Roles to claim ------------------------------------------------------------------
		async publishRolePanel(channelId, messageId, panel) {
			const channel = await client.channels.fetch(channelId);
			const payload = rolePanelPayload(panel);
			const existing = messageId ? await channel.messages.fetch(messageId).catch(() => null) : null;
			if (existing) {
				await existing.edit(payload);
				return messageId;
			}
			return (await channel.send(payload)).id;
		},

		async upsertRoleClaimMessage(channelId, messageId, view, { pingRoleIds = [] } = {}) {
			const channel = await client.channels.fetch(channelId);
			const payload = roleClaimPayload(view);
			if (messageId) {
				// Deleted by hand: the decision does not post it again
				const existing = await channel.messages.fetch(messageId).catch(() => null);
				if (existing) await existing.edit(payload);
				return messageId;
			}
			const content = pingRoleIds.length ? pingRoleIds.map(id => `<@&${id}>`).join(' ') : undefined;
			return (await channel.send({ ...payload, content, allowedMentions: { roles: pingRoleIds, users: [] } })).id;
		},

		// --- Messages of the bot, edited from the panel ----------------------------------------
		// { message } or { message: null, reason: 'missing' | 'not_mine' }
		async getBotMessage(guildId, channelId, messageId) {
			const message = await botMessageOf(guildId, channelId, messageId);
			if (!message) return { message: null, reason: 'missing' };
			return message.author.id === client.user.id ? { message: readMessage(message) } : { message: null, reason: 'not_mine' };
		},

		async editBotMessage(guildId, channelId, messageId, payload) {
			const message = await botMessageOf(guildId, channelId, messageId);
			if (message?.author.id !== client.user.id) throw new ValidationError('Message introuvable.');
			const body = editBody(message, payload);
			try {
				await message.edit(body);
			}
			catch (error) {
				throw new ValidationError(`Discord refuse la modification : ${error.message}`);
			}
		},

		// One channel: up to 500 messages read from `before`, `next` to go on. Whole server: the last 100 messages of
		// each channel the bot can read, except `skip`
		async listBotMessages(guildId, { channelId = null, before = null, skip = [] } = {}) {
			const guild = guildOf(guildId);
			const mine = batch => [...batch.values()].filter(m => m.author.id === client.user.id).map(summarize);
			if (channelId) {
				const channel = await client.channels.fetch(channelId).catch(() => null);
				if (channel?.guildId !== guildId || !canRead(channel)) throw new ValidationError('Le bot ne peut pas lire ce salon.');
				const items = [];
				let next = before;
				for (let page = 0; page < 5 && items.length < 50; page++) {
					const batch = await channel.messages.fetch({ limit: 100, before: next ?? undefined, cache: false });
					items.push(...mine(batch));
					next = batch.size === 100 ? batch.last().id : null;
					if (!next) break;
				}
				return { items, next, channels: 1, unread: 0 };
			}
			const ignored = new Set(skip);
			const readable = [...guild.channels.cache.values()].filter(c => c.isTextBased() && !ignored.has(c.id) && canRead(c));
			// Quiet channels are not read at all: no message was ever sent there
			const channels = readable.filter(c => c.lastMessageId).slice(0, 300);
			const items = [];
			let unread = 0;
			const queue = [...channels];
			await Promise.all(Array.from({ length: 6 }, async () => {
				for (let channel = queue.shift(); channel; channel = queue.shift()) {
					try {
						items.push(...mine(await channel.messages.fetch({ limit: 100, cache: false })));
					}
					catch {
						unread++;
					}
				}
			}));
			items.sort((a, b) => b.createdAt - a.createdAt);
			return { items: items.slice(0, 1500), next: null, channels: channels.length, unread };
		},

		// --- Suggestions and bugs ------------------------------------------------------------
		async upsertFeedbackMessage(channelId, messageId, view, { thread = false, pingRoleIds = [] } = {}) {
			const channel = await client.channels.fetch(channelId);
			const payload = feedbackPayload({ ...view, author: await feedbackAuthor(view.item) });
			if (messageId) {
				const existing = await channel.messages.fetch(messageId).catch(() => null);
				if (existing) await existing.edit(payload);
				return { messageId };
			}
			const message = await channel.send({ ...payload, content: pingRoleIds.length ? pingRoleIds.map(id => `<@&${id}>`).join(' ') : undefined, allowedMentions: { roles: pingRoleIds } });
			let threadId = null;
			if (thread && channel.type === ChannelType.GuildText) {
				threadId = (await message.startThread({ name: `#${view.item.number} ${view.item.title}`.slice(0, 100), reason: 'Discussion' }).catch(() => null))?.id ?? null;
			}
			return { messageId: message.id, threadId };
		},

		async sendFeedbackReview(channelId, view) {
			const channel = await client.channels.fetch(channelId);
			return (await channel.send(reviewPayload({ ...view, author: await feedbackAuthor(view.item) }))).id;
		},

		async publishFeedbackPanel(channelId, messageId, box) {
			const channel = await client.channels.fetch(channelId);
			const payload = boxPanelPayload(box);
			if (messageId) {
				const existing = await channel.messages.fetch(messageId).catch(() => null);
				if (existing) {
					await existing.edit(payload);
					return existing.id;
				}
			}
			return (await channel.send(payload)).id;
		},

		// Members write in the threads of the channel only. Returns the permissions it had, for unlockFeedbackChannel
		async lockFeedbackChannel(channelId) {
			const channel = await client.channels.fetch(channelId);
			const { guild } = channel;
			const me = guild.members.me;
			const everyone = guild.roles.everyone.id;
			const changes = [];
			// The bot keeps posting (an administrator ignores the permissions of channels)
			if (!me.permissions.has(PermissionFlagsBits.Administrator)) {
				changes.push({ id: me.id, type: OverwriteType.Member, perms: { ViewChannel: true, SendMessages: true, SendMessagesInThreads: true, CreatePublicThreads: true } });
			}
			// A role allowed here would win over @everyone: only the staff and bot roles keep it
			for (const overwrite of channel.permissionOverwrites.cache.values()) {
				const role = overwrite.type === OverwriteType.Role && overwrite.id !== everyone ? guild.roles.cache.get(overwrite.id) : null;
				if (!role || role.managed || role.permissions.any(CHANNEL_STAFF)) continue;
				const allowed = CHANNEL_WRITING.filter(name => overwrite.allow.has(PermissionFlagsBits[name]));
				if (allowed.length) changes.push({ id: role.id, type: OverwriteType.Role, perms: Object.fromEntries(allowed.map(name => [name, null])) });
			}
			changes.push({ id: everyone, type: OverwriteType.Role, perms: { ...Object.fromEntries(CHANNEL_WRITING.map(name => [name, false])), SendMessagesInThreads: true } });

			const previous = [];
			try {
				for (const { id, type, perms } of changes) {
					const before = channel.permissionOverwrites.cache.get(id);
					const state = name => (before?.allow.has(PermissionFlagsBits[name]) ? true : before?.deny.has(PermissionFlagsBits[name]) ? false : null);
					const old = { id, type, perms: Object.fromEntries(Object.keys(perms).map(name => [name, state(name)])) };
					await channel.permissionOverwrites.edit(id, perms, { type, reason: 'Salon de suggestions : messages dans les fils seulement' });
					previous.push(old);
				}
			}
			catch (error) {
				for (const { id, type, perms } of previous.reverse()) await channel.permissionOverwrites.edit(id, perms, { type }).catch(() => null);
				throw error;
			}
			return previous;
		},

		async unlockFeedbackChannel(channelId, previous) {
			let channel;
			try {
				channel = await client.channels.fetch(channelId);
			}
			catch (error) {
				// Deleted channel: nothing to give back
				if (error.code === RESTJSONErrorCodes.UnknownChannel) return;
				throw error;
			}
			for (const { id, type, perms } of [...previous].reverse()) {
				// Role deleted since
				if (type === OverwriteType.Role && !channel.guild.roles.cache.has(id)) continue;
				await channel.permissionOverwrites.edit(id, perms, { type, reason: 'Salon de suggestions : de nouveau ouvert' });
			}
		},

		// --- Server templates ------------------------------------------------------------------------
		// Structure of a server: roles, channels with their role overwrites, settings
		async snapshotGuild(guildId) {
			const guild = guildOf(guildId);
			await Promise.all([guild.roles.fetch(), guild.channels.fetch()]);
			const types = { [ChannelType.GuildCategory]: 'category', [ChannelType.GuildText]: 'text', [ChannelType.GuildVoice]: 'voice', [ChannelType.GuildAnnouncement]: 'announcement', [ChannelType.GuildForum]: 'forum', [ChannelType.GuildStageVoice]: 'stage' };
			return {
				id: guild.id,
				name: guild.name,
				community: guild.features.includes('COMMUNITY'),
				botRolePosition: guild.members.me?.roles.highest.position ?? 0,
				roles: guild.roles.cache.map(r => ({
					id: r.id, name: r.name, color: r.colors?.primaryColor ?? r.color, hoist: r.hoist, mentionable: r.mentionable,
					permissions: r.permissions.bitfield.toString(), position: r.position, managed: r.managed, everyone: r.id === guild.id,
				})),
				channels: guild.channels.cache.filter(c => types[c.type]).map(c => ({
					id: c.id, type: types[c.type], name: c.name, position: c.rawPosition ?? c.position, parentId: c.parentId ?? null,
					topic: c.topic ?? null, nsfw: Boolean(c.nsfw), rateLimitPerUser: c.rateLimitPerUser ?? 0, bitrate: c.bitrate ?? null,
					userLimit: c.userLimit ?? 0, rtcRegion: c.rtcRegion ?? null, defaultAutoArchiveDuration: c.defaultAutoArchiveDuration ?? null,
					availableTags: (c.availableTags ?? []).map(t => ({ name: t.name, moderated: t.moderated, emoji: t.emoji?.name ? { name: t.emoji.name } : null })),
					overwrites: c.permissionOverwrites.cache.map(o => ({ id: o.id, type: o.type === 0 ? 'role' : 'member', allow: o.allow.bitfield.toString(), deny: o.deny.bitfield.toString() })),
				})),
				settings: {
					verificationLevel: guild.verificationLevel, defaultMessageNotifications: guild.defaultMessageNotifications, explicitContentFilter: guild.explicitContentFilter,
					afkChannelId: guild.afkChannelId, afkTimeout: guild.afkTimeout, systemChannelId: guild.systemChannelId, systemChannelFlags: guild.systemChannelFlags.bitfield,
					rulesChannelId: guild.rulesChannelId, publicUpdatesChannelId: guild.publicUpdatesChannelId, preferredLocale: guild.preferredLocale,
				},
			};
		},

		// Who holds which role (members' own roles, not the bots' managed ones), for the backups
		async snapshotMemberRoles(guildId) {
			const guild = guildOf(guildId);
			await guild.members.fetch();
			return [...guild.members.cache.values()].filter(m => !m.user.bot).map(m => ({
				id: m.id,
				roleIds: [...m.roles.cache.values()].filter(r => r.id !== guild.id && !r.managed).map(r => r.id),
			})).filter(m => m.roleIds.length);
		},

		async createRole(guildId, data) {
			const role = await guildOf(guildId).roles.create({
				name: data.name, colors: { primaryColor: data.color ?? 0 }, hoist: data.hoist, mentionable: data.mentionable,
				permissions: BigInt(data.permissions ?? '0'), reason: data.reason ?? 'Modèle de serveur',
			});
			return role.id;
		},

		async editRole(guildId, roleId, data) {
			const role = await guildOf(guildId).roles.fetch(roleId);
			if (!role) throw new Error('rôle introuvable');
			await role.edit({
				...(data.name !== undefined && roleId !== guildId ? { name: data.name } : {}),
				...(data.color !== undefined ? { colors: { primaryColor: data.color } } : {}),
				...(data.hoist !== undefined ? { hoist: data.hoist } : {}),
				...(data.mentionable !== undefined ? { mentionable: data.mentionable } : {}),
				permissions: BigInt(data.permissions ?? '0'),
				reason: data.reason ?? 'Modèle de serveur',
			});
		},

		async deleteRole(guildId, roleId) {
			await guildOf(guildId).roles.delete(roleId, 'Modèle de serveur (réinitialisation)');
		},

		// Roles from the lowest to the highest, just above @everyone
		async setRolePositions(guildId, roleIds) {
			const guild = guildOf(guildId);
			await guild.roles.setPositions(roleIds.map((role, i) => ({ role, position: i + 1 })));
		},

		// Every role from the lowest to the highest, with its place compared to the bot's highest role
		async listRolePositions(guildId) {
			const guild = client.guilds.cache.get(guildId);
			if (!guild?.members.me) return [];
			const top = guild.members.me.roles.highest.position;
			return [...guild.roles.cache.values()]
				.filter(r => r.id !== guild.id)
				.sort((a, b) => a.position - b.position)
				.map(r => ({ id: r.id, name: r.name, position: r.position, managed: r.managed, belowBot: r.position < top, aboveBot: r.position > top }));
		},

		// What the bot may do with the roles of a server: the permission, and where its own highest role really sits.
		// rawPosition is the number Discord stores (several roles can share one); the "position" of listRolePositions
		// is the rank in the sorted list. Discord refuses any move to a number that is not below the bot's own.
		async botRoleInfo(guildId) {
			const guild = client.guilds.cache.get(guildId);
			const me = guild?.members.me;
			if (!me) return null;
			return { manageRoles: me.permissions.has(PermissionFlagsBits.ManageRoles), rawPosition: me.roles.highest.rawPosition };
		},

		// [{ role, position }]
		async moveRoles(guildId, positions) {
			await guildOf(guildId).roles.setPositions(positions);
		},

		async createChannel(guildId, data) {
			const guild = guildOf(guildId);
			const channel = await guild.channels.create(templateChannelOptions(guild, data));
			return channel.id;
		},

		async editChannel(guildId, channelId, data) {
			const guild = guildOf(guildId);
			const channel = await guild.channels.fetch(channelId);
			if (!channel) throw new Error('salon introuvable');
			const options = templateChannelOptions(guild, data);
			delete options.type;
			await channel.edit({ ...options, lockPermissions: false });
		},

		// Log packs: a private category (hidden from @everyone, read-only for the staff roles) and its channels,
		// reused when they already exist (same names)
		async createLogChannels(guildId, { categoryName, channels, staffRoleIds = [] }) {
			const guild = guildOf(guildId);
			const me = guild.members.me;
			const overwrites = [
				{ id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
				{ id: me.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.ReadMessageHistory] },
				...staffRoleIds.filter(id => guild.roles.cache.has(id)).map(id => ({ id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory], deny: [PermissionFlagsBits.SendMessages] })),
			];
			const reason = 'Pack de logs';
			let createdCount = 0;
			let category = guild.channels.cache.find(c => c.type === ChannelType.GuildCategory && c.name.toLowerCase() === categoryName.toLowerCase());
			if (!category) {
				category = await guild.channels.create({ name: categoryName, type: ChannelType.GuildCategory, permissionOverwrites: overwrites, reason });
				createdCount++;
			}
			const out = {};
			for (const name of channels) {
				let channel = guild.channels.cache.find(c => c.type === ChannelType.GuildText && c.parentId === category.id && c.name === name);
				if (!channel) {
					channel = await guild.channels.create({ name, type: ChannelType.GuildText, parent: category.id, permissionOverwrites: overwrites, reason });
					createdCount++;
				}
				out[name] = channel.id;
			}
			return { categoryId: category.id, channels: out, createdCount };
		},

		async removeTemplateChannel(guildId, channelId) {
			const channel = await guildOf(guildId).channels.fetch(channelId).catch(() => null);
			if (channel) await channel.delete('Modèle de serveur (réinitialisation)');
		},

		async editGuildSettings(guildId, s) {
			await guildOf(guildId).edit({ ...s, reason: 'Modèle de serveur' });
		},

		// --- Private messages ----------------------------------------------------------------------
		// Throws an error with code DMS_CLOSED when the person does not accept private messages
		async sendDirect(userId, { content, files = [] }) {
			const user = await client.users.fetch(userId);
			try {
				const message = await user.send({ content: content || undefined, files: files.map(f => new AttachmentBuilder(f.attachment, { name: f.name })), allowedMentions: { parse: [] } });
				return message.id;
			}
			catch (error) {
				if (error.code === RESTJSONErrorCodes.CannotSendMessagesToThisUser) throw Object.assign(new Error('DMs closed'), { code: 'DMS_CLOSED' });
				throw error;
			}
		},

		// --- RP events --------------------------------------------------------------------------------
		// Event message edited in place; created with the target's ping (and the uploaded image) the first time
		async upsertEventMessage(channelId, messageId, event, { target, files = [] } = {}) {
			const channel = await client.channels.fetch(channelId);
			const payload = rpEventPayload(event);
			if (messageId) {
				const existing = await channel.messages.fetch(messageId).catch(() => null);
				if (existing) {
					await existing.edit(payload);
					return existing.id;
				}
			}
			const ping = { everyone: '@everyone', here: '@here', roles: (target?.roleIds ?? []).map(id => `<@&${id}>`).join(' '), none: '' }[target?.ping ?? 'none'];
			const message = await channel.send({
				...payload, content: ping || undefined, files: files.map(f => new AttachmentBuilder(f.attachment, { name: f.name })),
				allowedMentions: { parse: target?.ping === 'everyone' || target?.ping === 'here' ? ['everyone'] : [], roles: target?.ping === 'roles' ? target.roleIds : [] },
			});
			return message.id;
		},

		// --- FiveM ---------------------------------------------------------------------------------
		// Status message edited in place (sent again if it was deleted); returns its id
		async upsertFivemMessage(channelId, messageId, data) {
			const channel = await client.channels.fetch(channelId);
			// attachments: [] drops the previous picture, files brings the new one
			const payload = { ...fivemPayload({ ...data, guild: { icon: channel.guild?.iconURL() ?? null } }), attachments: [] };
			if (messageId) {
				const existing = await channel.messages.fetch(messageId).catch(() => null);
				if (existing) {
					await existing.edit(payload);
					return existing.id;
				}
			}
			return (await channel.send(payload)).id;
		},

		// Custom status under the bot's name; null clears it
		async setBotStatus(text) {
			client.user.setPresence({ activities: text ? [{ name: 'Statut', type: ActivityType.Custom, state: text.slice(0, 128) }] : [], status: 'online' });
		},

		// --- Recruitment -----------------------------------------------------------------------
		async publishRecruitmentPanel(channelId, messageId, positions) {
			const channel = await client.channels.fetch(channelId);
			const payload = recruitmentPanelPayload(positions);
			if (messageId) {
				const existing = await channel.messages.fetch(messageId).catch(() => null);
				if (existing) {
					await existing.edit(payload);
					return existing.id;
				}
			}
			return (await channel.send(payload)).id;
		},

		async publishTakeoverPanel(channelId, messageId, view) {
			const channel = await client.channels.fetch(channelId);
			const payload = takeoverPanelPayload({ ...view, guild: { name: channel.guild.name, icon: channel.guild.iconURL() } });
			if (messageId) {
				const existing = await channel.messages.fetch(messageId).catch(() => null);
				if (existing) {
					await existing.edit(payload);
					return existing.id;
				}
			}
			return (await channel.send(payload)).id;
		},

		async upsertApplicationMessage(channelId, messageId, view, { thread = false, pingRoleIds = [] } = {}) {
			const channel = await client.channels.fetch(channelId);
			const payload = applicationPayload(view);
			if (messageId) {
				const existing = await channel.messages.fetch(messageId).catch(() => null);
				if (existing) await existing.edit(payload);
				return { messageId };
			}
			const message = await channel.send({ ...payload, content: pingRoleIds.map(id => `<@&${id}>`).join(' ') || undefined, allowedMentions: { roles: pingRoleIds } });
			const threadId = thread && channel.type === ChannelType.GuildText
				? (await message.startThread({ name: `Candidature de ${view.application.userName ?? view.application.userId}`.slice(0, 100) }).catch(() => null))?.id ?? null
				: null;
			return { messageId: message.id, threadId };
		},

		// Private channel between the candidate and the recruiters
		async createInterviewChannel(guildId, { name, parentId, candidateId, staffRoleIds, welcome = null }) {
			const guild = guildOf(guildId);
			const parent = parentId ? guild.channels.cache.get(parentId) : null;
			const people = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles];
			const channel = await guild.channels.create({
				name: name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 90),
				type: ChannelType.GuildText,
				parent: parent?.type === ChannelType.GuildCategory ? parent.id : null,
				permissionOverwrites: [
					{ id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
					{ id: client.user.id, allow: [...people, PermissionFlagsBits.ManageChannels] },
					{ id: candidateId, allow: people },
					...staffRoleIds.filter(id => guild.roles.cache.has(id)).map(id => ({ id, allow: people })),
				],
				reason: 'Recrutement',
			});
			await channel.send({ content: welcome ?? `<@${candidateId}> bienvenue dans ton entretien : l’équipe de recrutement va te parler ici.`, allowedMentions: { users: [candidateId] } });
			return channel.id;
		},

		async sendInterviewNotice(channelId, data) {
			const channel = await client.channels.fetch(channelId);
			await channel.send(interviewNoticePayload(data));
		},

		async lockThread(threadId) {
			const thread = await client.channels.fetch(threadId).catch(() => null);
			if (thread?.isThread()) await thread.edit({ locked: true, archived: true });
		},

		async sendPollResults(channelId, messageId, data) {
			const channel = await client.channels.fetch(channelId);
			await channel.send({ ...pollResultsPayload(data), reply: { messageReference: messageId, failIfNotExists: false } });
		},

		// Edits the message if it still exists, otherwise posts it again (repost) — returns its id
		// buttons: link buttons [{ label, url, emoji }] under the message (5 per row, 25 at most)
		async upsertMessage(channelId, messageId, payload, { repost = true, buttons = null } = {}) {
			const channel = await client.channels.fetch(channelId);
			// payload.cards: more embeds after the main one (one per server in the links between servers)
			const embeds = [...buildEmbeds(payload), ...(payload.cards ?? []).flatMap(card => buildEmbeds({ embed: card }))].slice(0, 10);
			const body = { content: payload.content || null, embeds, allowedMentions: { parse: [] } };
			// payload.files: images used by the embeds (attachment://name); on an edit they replace the old ones
			if (payload.files) {
				body.files = payload.files.map(f => new AttachmentBuilder(Buffer.from(f.buffer), { name: f.name }));
				body.attachments = [];
			}
			if (buttons) {
				const built = buttons.slice(0, 25).map((b) => {
					const button = new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(b.label).setURL(b.url);
					if (emojiOf(b.emoji)) button.setEmoji(emojiOf(b.emoji));
					return button;
				});
				body.components = [];
				for (let i = 0; i < built.length; i += 5) body.components.push(new ActionRowBuilder().addComponents(built.slice(i, i + 5)));
			}
			if (messageId) {
				const existing = await channel.messages.fetch(messageId).catch(() => null);
				if (existing) {
					await existing.edit(body);
					return existing.id;
				}
				if (!repost) throw new Error('Le message a été supprimé de Discord.');
			}
			return (await channel.send({ ...body, content: payload.content || undefined })).id;
		},

		// Message edited in the panel ({ content, embed }), with files (image cards) and allowed user pings
		async sendMessage(channelId, { payload, files = [], mentionUserIds = [], mentionRoleIds = [], replyTo = null }) {
			const channel = await client.channels.fetch(channelId);
			const message = await channel.send({
				content: payload.content || undefined,
				embeds: buildEmbeds(payload),
				files: files.map(f => new AttachmentBuilder(f.buffer, { name: f.name })),
				allowedMentions: { users: mentionUserIds, roles: mentionRoleIds },
				...(replyTo ? { reply: { messageReference: replyTo, failIfNotExists: false } } : {}),
			});
			return message.id;
		},

		// Raid mode: pauses invites and/or sets the highest verification level; returns what to restore
		async setRaidLocks(guildId, { disableInvites, raiseVerification }) {
			const guild = guildOf(guildId);
			const previous = { verificationLevel: guild.verificationLevel, invitesDisabled: guild.features.includes('INVITES_DISABLED') };
			if (raiseVerification && guild.verificationLevel !== GuildVerificationLevel.VeryHigh) {
				await guild.setVerificationLevel(GuildVerificationLevel.VeryHigh, 'Anti-raid');
			}
			if (disableInvites && !previous.invitesDisabled) await guild.disableInvites(true);
			return previous;
		},

		async restoreRaidLocks(guildId, previous) {
			const guild = guildOf(guildId);
			if (guild.verificationLevel !== previous.verificationLevel) await guild.setVerificationLevel(previous.verificationLevel, 'Fin du raid');
			if (!previous.invitesDisabled && guild.features.includes('INVITES_DISABLED')) await guild.disableInvites(false);
		},

		async sendDMPayload(userId, payload) {
			const user = await client.users.fetch(userId);
			await user.send({ content: payload.content || undefined, embeds: buildEmbeds(payload), allowedMentions: { parse: [] } });
		},

		// Message to someone away from the game, with its answer buttons (id: row of away_messages, 0 for a test)
		async sendAwayDM(userId, payload, id) {
			const user = await client.users.fetch(userId);
			await user.send(awayPayload(payload, id));
		},

		// Ranking: edited in place, posted again when it was deleted; returns its id
		async upsertQuestBoard(channelId, messageId, view, { pingRoleId = null } = {}) {
			const channel = await client.channels.fetch(channelId);
			const body = questBoardPayload(view);
			if (messageId) {
				const existing = await channel.messages.fetch(messageId).catch((error) => {
					// Any other failure is not a deleted message: posting again would double it
					if (error.code === RESTJSONErrorCodes.UnknownMessage) return null;
					throw error;
				});
				if (existing) return (await existing.edit(body)).id;
			}
			return (await channel.send({ ...body, ...(pingRoleId && { content: `<@&${pingRoleId}>`, allowedMentions: { roles: [pingRoleId] } }) })).id;
		},

		async upsertLeaderboard(channelId, messageId, view) {
			const channel = await client.channels.fetch(channelId);
			const body = await leaderboardPayload(view);
			if (messageId) {
				const existing = await channel.messages.fetch(messageId).catch((error) => {
					// Any other failure is not a deleted message: posting again would double it
					if (error.code === RESTJSONErrorCodes.UnknownMessage) return null;
					throw error;
				});
				if (existing) return (await existing.edit(body)).id;
			}
			return (await channel.send(body)).id;
		},

		async getGuildInfo(guildId) {
			const guild = guildOf(guildId);
			return {
				id: guild.id,
				name: guild.name,
				iconUrl: guild.iconURL({ extension: 'png', size: 256 }),
				memberCount: guild.memberCount,
				boosts: guild.premiumSubscriptionCount ?? 0,
				tier: guild.premiumTier,
			};
		},

		// Live numbers of a server for the counter channels (bots and humans from the member cache)
		async getGuildCounts(guildId) {
			const guild = guildOf(guildId);
			const bots = guild.members.cache.filter(m => m.user.bot).size;
			const voice = guild.voiceStates.cache.filter(s => s.channelId && !s.member?.user?.bot).size;
			return { members: guild.memberCount, humans: Math.max(guild.memberCount - bots, 0), bots, voice, boosts: guild.premiumSubscriptionCount ?? 0 };
		},

		// Voice channel nobody can join, only there to show a number in its name
		async createCounterChannel(guildId, { name, categoryId }) {
			const guild = guildOf(guildId);
			const parent = categoryId ? guild.channels.cache.get(categoryId) : null;
			const channel = await guild.channels.create({
				name: name.slice(0, 100),
				type: ChannelType.GuildVoice,
				parent: parent?.type === ChannelType.GuildCategory ? parent.id : null,
				position: 0,
				permissionOverwrites: [
					{ id: guild.id, allow: [PermissionFlagsBits.ViewChannel], deny: [PermissionFlagsBits.Connect] },
					{ id: client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.ManageChannels] },
				],
				reason: 'Salon compteur',
			});
			return channel.id;
		},

		async renameChannel(channelId, name) {
			const channel = await client.channels.fetch(channelId);
			if (channel.name !== name) await channel.setName(name.slice(0, 100));
		},

		async listVoiceChannels(guildId) {
			const guild = client.guilds.cache.get(guildId);
			if (!guild) return [];
			return [...guild.channels.cache.values()]
				.filter(c => c.type === ChannelType.GuildVoice || c.type === ChannelType.GuildStageVoice)
				.sort((a, b) => a.rawPosition - b.rawPosition)
				.map(c => ({ id: c.id, name: c.name, parent: c.parent?.name ?? null, members: c.members.filter(m => !m.user.bot).size }));
		},

		// --- Personal voice channels ---------------------------------------------------------
		async createHubChannel(guildId, { name, categoryId }) {
			const guild = guildOf(guildId);
			const parent = categoryId ? guild.channels.cache.get(categoryId) : null;
			const channel = await guild.channels.create({ name, type: ChannelType.GuildVoice, parent: parent?.type === ChannelType.GuildCategory ? parent.id : null, reason: 'Salon « créer un vocal »' });
			return channel.id;
		},

		async parentOf(channelId) {
			const channel = await client.channels.fetch(channelId).catch(() => null);
			return channel?.parentId ?? null;
		},

		async createVoiceRoom(guildId, { parentId, ownerId, name, userLimit, bitrate, region, ...state }) {
			const guild = guildOf(guildId);
			const channel = await guild.channels.create({
				name: name.slice(0, 100),
				type: ChannelType.GuildVoice,
				parent: parentId && guild.channels.cache.get(parentId)?.type === ChannelType.GuildCategory ? parentId : null,
				userLimit,
				bitrate: bitrate ? Math.min(bitrate * 1000, guild.maximumBitrate) : undefined,
				rtcRegion: region ?? null,
				permissionOverwrites: roomOverwrites(guild, { ownerId, ...state }),
				reason: 'Vocal personnel',
			});
			return channel.id;
		},

		async applyVoiceRoom(channelId, { ownerId, name, userLimit, bitrate, region, ...state }) {
			const channel = await client.channels.fetch(channelId);
			const edit = {
				userLimit,
				rtcRegion: region ?? null,
				permissionOverwrites: roomOverwrites(channel.guild, { ownerId, ...state }),
			};
			if (name && name !== channel.name) edit.name = name.slice(0, 100);
			if (bitrate) edit.bitrate = Math.min(bitrate * 1000, channel.guild.maximumBitrate);
			await channel.edit(edit);
		},

		// Humans in a voice channel (null if the channel no longer exists)
		async voiceChannelMembers(channelId) {
			const channel = await client.channels.fetch(channelId).catch(() => null);
			if (!channel) return null;
			return [...channel.members.values()].filter(m => !m.user.bot).map(m => m.id);
		},

		async sendRoomPanel(channelId, data) {
			const channel = await client.channels.fetch(channelId);
			await channel.send(roomPanel(channelId, data));
		},

		// Rules message with its "I accept" button (updated in place if it still exists)
		async publishRules(channelId, messageId, { payload, button }) {
			const channel = await client.channels.fetch(channelId);
			const components = [];
			if (button) {
				const accept = new ButtonBuilder().setCustomId('rules:accept').setLabel(button.label).setStyle({ primary: ButtonStyle.Primary, secondary: ButtonStyle.Secondary, success: ButtonStyle.Success, danger: ButtonStyle.Danger }[button.style]);
				const emoji = emojiOf(button.emoji);
				if (emoji) accept.setEmoji(emoji);
				components.push(new ActionRowBuilder().addComponents(accept));
			}
			const message = { content: payload.content || undefined, embeds: buildEmbeds(payload), components, allowedMentions: { parse: [] } };
			if (messageId) {
				const existing = await channel.messages.fetch(messageId).catch(() => null);
				if (existing) {
					await existing.edit({ ...message, content: payload.content || null });
					return existing.id;
				}
			}
			return (await channel.send(message)).id;
		},

		// Permanent invitation to a server, in the given channel or the first one where the bot may create one.
		// Without `unique`, Discord gives back the bot's existing permanent invitation of that channel.
		async createInvite(guildId, channelId = null, { unique = false } = {}) {
			const guild = await client.guilds.fetch(guildId);
			const me = guild.members.me ?? await guild.members.fetchMe();
			const usable = c => Boolean(c) && [ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(c.type) && c.permissionsFor(me)?.has(PermissionFlagsBits.CreateInstantInvite);
			let channel = channelId ? await guild.channels.fetch(channelId).catch(() => null) : null;
			if (channelId && !usable(channel)) throw new Error('le bot n’a pas la permission « Créer une invitation » dans ce salon.');
			if (!channel) {
				const all = [...(await guild.channels.fetch()).values()].filter(Boolean).sort((a, b) => a.rawPosition - b.rawPosition);
				channel = [guild.rulesChannel, guild.systemChannel, ...all].find(usable);
			}
			if (!channel) throw new Error('le bot n’a la permission « Créer une invitation » dans aucun salon de ce serveur.');
			const invite = await channel.createInvite({ maxAge: 0, maxUses: 0, unique, reason: 'Liens entre serveurs du réseau' });
			return { code: invite.code, channelId: channel.id };
		},

		// Server an invite leads to (null if invalid or expired)
		async resolveInvite(code) {
			const invite = await client.fetchInvite(code).catch(() => null);
			return invite?.guild?.id ?? null;
		},

		async sendDM(userId, content, files) {
			const user = await client.users.fetch(userId);
			await user.send({ content, files: toFiles(files), allowedMentions: { parse: [] } });
		},

		// The DM of a sanction, with its "Faire appel" button (customId appeal:open:<sanctionId>)
		async sendSanctionDM(userId, content, sanctionId) {
			const user = await client.users.fetch(userId);
			await user.send({
				content,
				components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`appeal:open:${sanctionId}`).setLabel('Faire appel').setEmoji('⚖️').setStyle(ButtonStyle.Primary))],
				allowedMentions: { parse: [] },
			});
		},

		// --- Role permissions (names of PermissionFlagsBits) --------------------------------
		async getRolePermissions(guildId, roleId) {
			const role = guildOf(guildId).roles.cache.get(roleId);
			if (!role) return null;
			return { name: role.name, permissions: role.permissions.toArray(), editable: role.editable };
		},

		async setRolePermissions(guildId, roleId, names, reason) {
			const role = guildOf(guildId).roles.cache.get(roleId);
			if (!role) throw new Error('Rôle introuvable');
			const flags = names.filter(name => name in PermissionFlagsBits).map(name => PermissionFlagsBits[name]);
			await role.setPermissions(flags, reason);
		},

		// --- Tickets -----------------------------------------------------------------------
		async listCategoryChannels(guildId) {
			const guild = client.guilds.cache.get(guildId);
			if (!guild) return [];
			return [...guild.channels.cache.values()]
				.filter(c => c.type === ChannelType.GuildCategory)
				.sort((a, b) => a.rawPosition - b.rawPosition)
				.map(c => ({ id: c.id, name: c.name }));
		},

		// panel: { id, payload, style, placeholder, categories }
		async publishTicketPanel(channelId, messageId, panel) {
			const channel = await client.channels.fetch(channelId);
			const payload = panelPayload(panel);
			if (messageId) {
				const existing = await channel.messages.fetch(messageId).catch(() => null);
				if (existing) {
					await existing.edit(payload);
					return existing.id;
				}
			}
			return (await channel.send(payload)).id;
		},

		async createTicketChannel({ guildId, parentId, name, openerId, staffRoleIds }) {
			const guild = guildOf(guildId);
			const parent = parentId ? guild.channels.cache.get(parentId) : null;
			const channel = await guild.channels.create({
				name: name.slice(0, 100),
				type: ChannelType.GuildText,
				parent: parent?.type === ChannelType.GuildCategory ? parent.id : null,
				permissionOverwrites: [
					{ id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
					{ id: openerId, allow: TICKET_MEMBER },
					{ id: client.user.id, allow: [...TICKET_MEMBER, PermissionFlagsBits.ManageChannels] },
					...staffRoleIds.filter(id => guild.roles.cache.has(id)).map(id => ({ id, allow: TICKET_MEMBER })),
				],
				reason: 'Ouverture d’un ticket',
			});
			return channel.id;
		},

		async sendTicketWelcome(channelId, data) {
			const channel = await client.channels.fetch(channelId);
			await channel.send(welcomePayload(data));
		},

		async updateTicketChannel(channelId, { name, parentId }) {
			const channel = await client.channels.fetch(channelId).catch(() => null);
			if (!channel) return;
			const parent = parentId ? channel.guild.channels.cache.get(parentId) : null;
			const edit = {};
			if (name && name !== channel.name) edit.name = name.slice(0, 100);
			if (parent?.type === ChannelType.GuildCategory && channel.parentId !== parent.id) {
				edit.parent = parent.id;
				// Keep the ticket's own permissions, not the ones of the new category
				edit.lockPermissions = false;
			}
			if (Object.keys(edit).length) await channel.edit(edit);
		},

		// Claimed with "only the claimer writes": staff roles read only, the claimer writes
		async setTicketWriters(channelId, { claimerId, previousClaimerId, staffRoleIds }) {
			const channel = await client.channels.fetch(channelId);
			for (const roleId of staffRoleIds) {
				if (channel.guild.roles.cache.has(roleId)) await channel.permissionOverwrites.edit(roleId, { ViewChannel: true, SendMessages: false });
			}
			if (previousClaimerId && previousClaimerId !== claimerId) await channel.permissionOverwrites.delete(previousClaimerId).catch(() => null);
			await channel.permissionOverwrites.edit(claimerId, Object.fromEntries(TICKET_MEMBER.map(flag => [new PermissionsBitField(flag).toArray()[0], true])));
		},

		// Answer written in the panel: a webhook of the channel shows the panel user's name and avatar
		async sendTicketReply(channelId, { content, username, avatarUrl }) {
			const channel = await client.channels.fetch(channelId);
			let webhook = ticketWebhooks.get(channelId);
			if (!webhook) {
				const existing = await channel.fetchWebhooks().catch(() => null);
				webhook = existing?.find(w => w.owner?.id === client.user.id && w.name === 'Panel tickets')
					?? await channel.createWebhook({ name: 'Panel tickets', reason: 'Réponses aux tickets depuis le panel' });
				ticketWebhooks.set(channelId, webhook);
			}
			// Discord refuses webhook names containing "discord" or "clyde"
			const name = username.replace(/discord|clyde/gi, '').trim().slice(0, 80) || 'Staff';
			const message = await webhook.send({ content, username: name, avatarURL: avatarUrl ?? undefined, allowedMentions: { parse: ['users'] } });
			return message.id;
		},

		async removeChannelMember(channelId, userId) {
			const channel = await client.channels.fetch(channelId);
			await channel.permissionOverwrites.delete(userId);
		},

		async sendTicketNotice(channelId, data) {
			const channel = await client.channels.fetch(channelId);
			await channel.send(noticePayload(data));
		},

		async sendTicketRating(userId, ticket) {
			const user = await client.users.fetch(userId);
			await user.send(ratingPayload(ticket));
		},

		async addChannelMember(channelId, userId) {
			const channel = await client.channels.fetch(channelId);
			await channel.permissionOverwrites.edit(userId, Object.fromEntries(TICKET_MEMBER.map(flag => [new PermissionsBitField(flag).toArray()[0], true])));
		},

		// Whole conversation, oldest first (up to 2000 messages)
		async fetchTranscript(channelId) {
			const channel = await client.channels.fetch(channelId);
			const messages = [];
			let before;
			while (messages.length < 2000) {
				const batch = await channel.messages.fetch({ limit: 100, before });
				if (!batch.size) break;
				messages.push(...batch.values());
				before = batch.last().id;
			}
			return messages.reverse().map((m) => {
				const time = new Date(m.createdTimestamp).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
				const files = m.attachments.map(a => a.url);
				const embeds = m.embeds.map(e => [e.title, e.description].filter(Boolean).join(' — ')).filter(Boolean);
				return `[${time}] ${m.author.username}: ${[m.content, ...embeds.map(e => `[embed] ${e}`), ...files].filter(Boolean).join(' ')}`;
			}).join('\n');
		},

		// Already gone: nothing to do. Anything else (missing permission, no access) is thrown to the caller.
		async deleteChannel(channelId, reason) {
			const channel = await client.channels.fetch(channelId).catch((error) => {
				if (error.code === RESTJSONErrorCodes.UnknownChannel) return null;
				throw error;
			});
			if (channel) await channel.delete(reason);
		},

		async sendLog(channelId, message) {
			const channel = await client.channels.fetch(channelId);
			if (!channel?.isTextBased()) {
				const error = new Error('Not a text channel');
				error.code = RESTJSONErrorCodes.UnknownChannel;
				throw error;
			}
			// The person behind the log as the embed author (avatar), when only their ID is known
			let full = message;
			if (!message.author && /^\d{17,20}$/.test(String(message.authorId ?? ''))) {
				const user = await client.users.fetch(message.authorId).catch(() => null);
				if (user) full = { ...message, author: { name: `${user.globalName ?? user.username} (@${user.username})`, iconUrl: user.displayAvatarURL({ size: 128 }) } };
			}
			if (!message.thumbnail && /^\d{17,20}$/.test(String(message.thumbnailUserId ?? ''))) {
				const user = await client.users.fetch(message.thumbnailUserId).catch(() => null);
				if (user) full = { ...full, thumbnail: user.displayAvatarURL({ size: 256 }) };
			}
			await channel.send({ embeds: [toEmbed(full)], files: toFiles(message.files), allowedMentions: { parse: [] } });
		},

		async getTextChannel(guildId, channelId) {
			const channel = client.guilds.cache.get(guildId)?.channels.cache.get(channelId);
			if (!channel || !TEXT_TYPES.has(channel.type) || !canSend(channel)) return null;
			return { id: channel.id, name: channel.name };
		},

		async listTextChannels(guildId) {
			const guild = client.guilds.cache.get(guildId);
			if (!guild) return [];
			return [...guild.channels.cache.values()]
				.filter(c => TEXT_TYPES.has(c.type))
				.sort((a, b) => (a.parent?.rawPosition ?? -1) - (b.parent?.rawPosition ?? -1) || a.rawPosition - b.rawPosition)
				.map(c => ({ id: c.id, name: c.name, parent: c.parent?.name ?? null, canSend: canSend(c), announcement: c.type === ChannelType.GuildAnnouncement }));
		},

		// Stickers of a server (format: 1 png, 2 apng, 3 lottie, 4 gif), for the embed builder
		async listStickers(guildId) {
			const guild = client.guilds.cache.get(guildId);
			if (!guild) return [];
			const stickers = guild.stickers.cache.size ? guild.stickers.cache : await guild.stickers.fetch().catch(() => guild.stickers.cache);
			return [...stickers.values()]
				.filter(s => s.available !== false)
				.sort((a, b) => a.name.localeCompare(b.name))
				.map(s => ({ id: s.id, name: s.name, format: s.format, description: s.description ?? '' }));
		},

		// Custom emojis of a server, for the panel emoji picker
		async listEmojis(guildId) {
			const guild = client.guilds.cache.get(guildId);
			if (!guild) return [];
			return [...guild.emojis.cache.values()]
				.filter(e => e.available !== false && e.name)
				.sort((a, b) => a.name.localeCompare(b.name))
				.map(e => ({ id: e.id, name: e.name, animated: Boolean(e.animated) }));
		},

		async listRoles(guildId) {
			const guild = client.guilds.cache.get(guildId);
			if (!guild) return [];
			return [...guild.roles.cache.values()]
				.filter(r => r.id !== guild.id && !r.managed)
				.sort((a, b) => b.position - a.position)
				.map(r => ({
					id: r.id,
					name: r.name,
					color: r.hexColor,
					position: r.position,
					hoist: r.hoist,
					mentionable: r.mentionable,
					// The bot can only give roles below its own highest role
					editable: r.editable,
					dangerous: r.permissions.any(DANGEROUS_PERMISSIONS),
					permissions: r.permissions.bitfield.toString(),
				}));
		},

		// Every member of a server (fetched once from Discord, then kept up to date by the gateway events)
		async listMembers(guildId) {
			const guild = client.guilds.cache.get(guildId);
			if (!guild) return [];
			let timer;
			await Promise.race([allMembers(guild), new Promise((resolve) => { timer = setTimeout(resolve, MEMBER_WAIT_MS); })]);
			clearTimeout(timer);
			return [...guild.members.cache.values()].map(m => ({
				id: m.id,
				username: m.user.username,
				globalName: m.user.globalName,
				nickname: m.nickname,
				avatar: m.displayAvatarURL({ size: 64 }),
				bot: m.user.bot,
				joinedAt: m.joinedTimestamp,
				boosting: Boolean(m.premiumSinceTimestamp),
				inVoice: Boolean(m.voice?.channelId),
				timedOut: Boolean(m.communicationDisabledUntilTimestamp && m.communicationDisabledUntilTimestamp > Date.now()),
				topRole: m.roles.highest && m.roles.highest.id !== guild.id ? { name: m.roles.highest.name, color: m.roles.highest.hexColor !== '#000000' ? m.roles.highest.hexColor : null } : null,
			}));
		},

		// Loads the member lists ahead, one server after the other, so that the first search of the panel does not wait
		async loadMembers(guildIds) {
			for (const id of guildIds) {
				const guild = client.guilds.cache.get(id);
				if (guild) await allMembers(guild);
			}
		},

		async getMemberInfo(guildId, userId) {
			// The whole list is known: someone missing from it is not on the server (no request to Discord)
			if (fullMemberLists.has(guildId) && client.guilds.cache.has(guildId) && !client.guilds.cache.get(guildId).members.cache.has(userId)) return null;
			const member = await memberOf(guildOf(guildId), userId);
			if (!member) return null;
			return {
				nickname: member.nickname,
				joinedAt: member.joinedTimestamp,
				timeoutUntil: member.communicationDisabledUntilTimestamp ?? null,
				boostingSince: member.premiumSinceTimestamp ?? null,
				serverAvatar: member.avatar ? member.displayAvatarURL({ size: 128 }) : null,
				pending: Boolean(member.pending),
				color: member.displayHexColor !== '#000000' ? member.displayHexColor : null,
				voice: member.voice?.channelId ? {
					channelId: member.voice.channelId,
					channelName: member.voice.channel?.name ?? null,
					muted: Boolean(member.voice.mute),
					deafened: Boolean(member.voice.deaf),
					streaming: Boolean(member.voice.streaming),
					camera: Boolean(member.voice.selfVideo),
				} : null,
				roles: [...member.roles.cache.values()]
					.filter(r => r.id !== guildId)
					.sort((a, b) => b.position - a.position)
					.map(r => ({ id: r.id, name: r.name, color: r.hexColor, editable: r.editable && !r.managed })),
			};
		},

		async addRole(guildId, userId, roleId, reason) {
			const member = await memberOf(guildOf(guildId), userId);
			if (!member) return 'not_member';
			await member.roles.add(roleId, reason);
		},

		async removeRole(guildId, userId, roleId, reason) {
			const member = await memberOf(guildOf(guildId), userId);
			if (!member) return 'not_member';
			await member.roles.remove(roleId, reason);
		},

		async setNickname(guildId, userId, nickname, reason) {
			const member = await memberOf(guildOf(guildId), userId);
			if (!member) return 'not_member';
			await member.setNickname(nickname, reason);
		},

		// null when the user is not a member of that server
		// Roles of the members holding one of `roleIds` or listed in `userIds`: { userId: [roleId] }, from the full
		// member list (people who are not on the server are simply absent)
		async memberRoleSnapshot(guildId, { roleIds = [], userIds = [] } = {}) {
			const guild = client.guilds.cache.get(guildId);
			if (!guild) return {};
			await allMembers(guild);
			const wanted = new Set(roleIds);
			const users = new Set(userIds);
			const out = {};
			for (const member of guild.members.cache.values()) {
				if (users.has(member.id) || member.roles.cache.some(r => wanted.has(r.id))) out[member.id] = [...member.roles.cache.keys()];
			}
			return out;
		},

		async getMemberRoleIds(guildId, userId) {
			const guild = client.guilds.cache.get(guildId);
			if (!guild) return null;
			// The whole member list is known: someone missing from it is not on the server (no request to Discord)
			if (fullMemberLists.has(guildId) && !guild.members.cache.has(userId)) return null;
			try {
				const member = guild.members.cache.get(userId) ?? await guild.members.fetch(userId);
				return [...member.roles.cache.keys()];
			}
			catch (error) {
				if (error.code === RESTJSONErrorCodes.UnknownMember || error.code === RESTJSONErrorCodes.UnknownUser) return null;
				throw error;
			}
		},

		// Members of a server holding at least one of these roles (from the member cache)
		async listMembersWithAnyRole(guildId, roleIds) {
			const guild = client.guilds.cache.get(guildId);
			if (!guild || !roleIds.length) return [];
			const wanted = new Set(roleIds);
			return [...guild.members.cache.values()]
				.filter(m => m.roles.cache.some(r => wanted.has(r.id)))
				.map(m => ({
					id: m.id,
					username: m.user.username,
					globalName: m.user.globalName,
					avatar: m.displayAvatarURL({ size: 64 }),
					roleIds: [...m.roles.cache.keys()].filter(id => wanted.has(id)),
				}));
		},

		async getUser(userId) {
			try {
				const user = await client.users.fetch(userId);
				return { id: user.id, username: user.username, globalName: user.globalName, avatar: user.displayAvatarURL({ size: 64 }) };
			}
			catch {
				return null;
			}
		},

		// Several users in one call (the API resolves names in one round trip): id -> user or null
		async getUsers(userIds) {
			const unique = [...new Set((userIds ?? []).map(String))].slice(0, 500);
			const users = await Promise.all(unique.map(id => this.getUser(id)));
			return Object.fromEntries(unique.map((id, i) => [id, users[i]]));
		},

		// Full profile (banner and accent color need a forced fetch)
		async getUserProfile(userId) {
			try {
				const user = await client.users.fetch(userId, { force: true });
				return {
					id: user.id, username: user.username, globalName: user.globalName, bot: user.bot,
					avatar: user.displayAvatarURL({ size: 256 }), banner: user.bannerURL({ size: 1024 }) ?? null, accentColor: user.hexAccentColor ?? null,
				};
			}
			catch {
				return null;
			}
		},

		guildIds() {
			return [...client.guilds.cache.keys()];
		},

		guildIcon(guildId) {
			return client.guilds.cache.get(guildId)?.iconURL({ size: 64 }) ?? null;
		},

		status() {
			return {
				ready: client.isReady(),
				ping: client.ws.ping,
				guilds: client.guilds.cache.size,
				uptime: client.uptime,
				user: client.user ? { id: client.user.id, username: client.user.username, avatar: client.user.displayAvatarURL({ size: 64 }) } : null,
				music: this.musicTools?.() ?? null,
			};
		},
	};
}

// Channel options from a template (types: category, text, voice, announcement, forum, stage)
function templateChannelOptions(guild, data) {
	const types = { category: ChannelType.GuildCategory, text: ChannelType.GuildText, voice: ChannelType.GuildVoice, announcement: ChannelType.GuildAnnouncement, forum: ChannelType.GuildForum, stage: ChannelType.GuildStageVoice };
	const voice = data.type === 'voice' || data.type === 'stage';
	const text = data.type === 'text' || data.type === 'announcement' || data.type === 'forum';
	return {
		name: data.name,
		type: types[data.type],
		parent: data.type === 'category' ? null : data.parentId ?? null,
		permissionOverwrites: data.overwrites.map(o => ({ id: o.id, type: 0, allow: BigInt(o.allow), deny: BigInt(o.deny) })),
		...(text ? { topic: data.topic ?? undefined, nsfw: data.nsfw, rateLimitPerUser: data.rateLimitPerUser || undefined } : {}),
		...(voice ? { bitrate: data.bitrate ? Math.min(data.bitrate, guild.maximumBitrate ?? 96_000) : undefined, userLimit: data.userLimit || undefined, rtcRegion: data.rtcRegion ?? undefined } : {}),
		...(data.type === 'forum' ? { availableTags: data.availableTags.slice(0, 20).map(t => ({ name: t.name, moderated: t.moderated, emoji: t.emoji })) } : {}),
		...(data.defaultAutoArchiveDuration && text ? { defaultAutoArchiveDuration: data.defaultAutoArchiveDuration } : {}),
		reason: 'Modèle de serveur',
	};
}
