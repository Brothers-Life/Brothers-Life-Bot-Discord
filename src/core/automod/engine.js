import { bannedMatcher, normalizeBanned } from '../bannedWords.js';
import { detectScam, extractInvites } from './scam.js';

export const ACTIONS = ['delete', 'warn', 'timeout', 'kick', 'ban', 'network_ban'];

export const DEFAULT_CONFIG = {
	enabled: true,
	exemptRoles: [],
	exemptChannels: [],
	spam: { enabled: true, maxMessages: 6, perSeconds: 5, maxDuplicates: 4, duplicateSeconds: 30, maxMentions: 6, action: 'timeout', timeoutMinutes: 10 },
	uploads: { enabled: true, maxPerMessage: 4, maxFiles: 8, perSeconds: 30, action: 'timeout', timeoutMinutes: 10 },
	scam: { enabled: true, action: 'network_ban', customDomains: [], customPatterns: [], blockEveryoneLinks: true },
	// allowNetwork: invites to the servers of the network are always fine
	invites: { enabled: false, action: 'delete', allowNetwork: true, allowedCodes: [] },
	// Forbidden words in every channel: the common insults and the list of the server
	words: { enabled: true, action: 'delete', timeoutMinutes: 10, common: true, list: [] },
	// Mentions of the staff: members holding one of these ranks (ids, as strings), the roles linked to those ranks,
	// and these people. allowReplies: the mention that comes with a reply is not counted.
	pings: { enabled: false, action: 'delete', timeoutMinutes: 10, protectedRanks: [], protectedUsers: [], allowReplies: true },
};

// Merges a partial config over the defaults, keeping only known keys
export function normalizeConfig(input = {}) {
	const out = structuredClone(DEFAULT_CONFIG);
	if (typeof input.enabled === 'boolean') out.enabled = input.enabled;
	for (const key of ['exemptRoles', 'exemptChannels']) {
		if (Array.isArray(input[key])) out[key] = input[key].filter(v => typeof v === 'string').slice(0, 100);
	}
	for (const section of ['spam', 'uploads', 'scam', 'invites', 'words', 'pings']) {
		for (const [key, fallback] of Object.entries(DEFAULT_CONFIG[section])) {
			const value = input[section]?.[key];
			if (value === undefined) continue;
			if (typeof fallback === 'boolean' && typeof value === 'boolean') out[section][key] = value;
			if (typeof fallback === 'number' && Number.isFinite(value)) out[section][key] = Math.max(1, Math.min(Math.round(value), 10_000));
			if (key === 'action' && ACTIONS.includes(value)) out[section][key] = value;
			if (Array.isArray(fallback) && Array.isArray(value)) out[section][key] = value.filter(v => typeof v === 'string' && v.trim()).map(v => v.trim()).slice(0, section === 'words' ? 500 : 200);
		}
	}
	// "https://discord.gg/abc" or "abc": keep the code only
	out.invites.allowedCodes = out.invites.allowedCodes.map(code => code.split('/').filter(Boolean).pop());
	out.pings.protectedRanks = out.pings.protectedRanks.filter(id => /^\d{1,9}$/.test(id));
	out.pings.protectedUsers = out.pings.protectedUsers.filter(id => /^\d{17,20}$/.test(id));
	out.words.list = normalizeBanned({ words: out.words.list }).words;
	out.words.timeoutMinutes = Math.min(out.words.timeoutMinutes, 40_320);
	out.pings.timeoutMinutes = Math.min(out.pings.timeoutMinutes, 40_320);
	out.spam.timeoutMinutes = Math.min(out.spam.timeoutMinutes, 40_320);
	out.uploads.timeoutMinutes = Math.min(out.uploads.timeoutMinutes, 40_320);
	return out;
}

// Keeps a short history per member and decides whether a message breaks a rule.
// Pure logic: no Discord, no database.
export function createAutomodEngine({ now = Date.now, historySeconds = 120 } = {}) {
	const history = new Map();
	let evaluations = 0;
	// The list of a config is prepared once, not for every message
	const matchers = new WeakMap();
	function forbidden(words, content) {
		if (!matchers.has(words)) matchers.set(words, bannedMatcher({ common: words.common, words: words.list }));
		return matchers.get(words)(content);
	}

	// Members who stopped writing would otherwise stay in memory for good
	function sweep() {
		const at = now();
		for (const [key, entries] of history) {
			if (!entries.length || at - entries.at(-1).at >= historySeconds * 1000) history.delete(key);
		}
	}

	function recent(key) {
		if (++evaluations % 1000 === 0) sweep();
		const at = now();
		const entries = (history.get(key) ?? []).filter(e => at - e.at < historySeconds * 1000);
		history.set(key, entries);
		return entries;
	}

	function verdict(section, rule, reason) {
		return { rule, reason, action: section.action, timeoutMinutes: section.timeoutMinutes ?? null };
	}

	return {
		// message: { guildId, userId, content, mentionCount, attachmentCount, hasEveryone }
		// edited messages only go through content rules (no double counting of spam)
		evaluate(config, message, { edited = false } = {}) {
			if (!config.enabled) return null;
			const content = message.content ?? '';

			if (config.scam.enabled) {
				const reason = detectScam(content, { ...config.scam, hasEveryone: message.hasEveryone });
				if (reason) return verdict(config.scam, 'scam', reason);
			}

			if (config.invites.enabled) {
				const allowed = new Set([...config.invites.allowedCodes, ...(message.allowedInvites ?? [])]);
				const codes = extractInvites(content).filter(code => !allowed.has(code));
				if (codes.length) return verdict(config.invites, 'invite', `invitation Discord (${codes[0]})`);
			}

			if (config.words.enabled) {
				const word = forbidden(config.words, content);
				if (word) return verdict(config.words, 'word', `mot interdit (« ${word} »)`);
			}

			// A mention added by editing a message notifies nobody
			if (edited) return null;

			// protectedPing: who of the staff the message mentions (worked out by the service, which knows the ranks)
			if (config.pings.enabled && message.protectedPing) return verdict(config.pings, 'ping', `mention du staff (${message.protectedPing})`);

			const key = `${message.guildId}:${message.userId}`;
			const entries = recent(key);
			const at = now();
			entries.push({ at, content: content.trim().toLowerCase(), files: message.attachmentCount ?? 0 });

			if (config.uploads.enabled) {
				if ((message.attachmentCount ?? 0) > config.uploads.maxPerMessage) {
					return verdict(config.uploads, 'uploads', `${message.attachmentCount} fichiers dans un message (max ${config.uploads.maxPerMessage})`);
				}
				const files = entries.filter(e => at - e.at < config.uploads.perSeconds * 1000).reduce((sum, e) => sum + e.files, 0);
				if (files > config.uploads.maxFiles) {
					return verdict(config.uploads, 'uploads', `${files} fichiers en ${config.uploads.perSeconds} s (max ${config.uploads.maxFiles})`);
				}
			}

			if (config.spam.enabled) {
				if ((message.mentionCount ?? 0) > config.spam.maxMentions) {
					return verdict(config.spam, 'mentions', `${message.mentionCount} mentions dans un message (max ${config.spam.maxMentions})`);
				}
				const burst = entries.filter(e => at - e.at < config.spam.perSeconds * 1000).length;
				if (burst > config.spam.maxMessages) {
					return verdict(config.spam, 'spam', `${burst} messages en ${config.spam.perSeconds} s (max ${config.spam.maxMessages})`);
				}
				const current = entries.at(-1).content;
				if (current) {
					const duplicates = entries.filter(e => e.content === current && at - e.at < config.spam.duplicateSeconds * 1000).length;
					if (duplicates > config.spam.maxDuplicates) {
						return verdict(config.spam, 'duplicates', `${duplicates} messages identiques en ${config.spam.duplicateSeconds} s (max ${config.spam.maxDuplicates})`);
					}
				}
			}
			return null;
		},

		// After a sanction, start from a clean slate for that member
		reset(guildId, userId) {
			history.delete(`${guildId}:${userId}`);
		},
	};
}
