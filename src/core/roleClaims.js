import { definePermission } from './permissions.js';
import { ForbiddenError, NotFoundError, ValidationError } from './errors.js';

definePermission('roleclaims.view', { label: 'Voir les rôles à réclamer et les demandes', category: 'Rôles à réclamer' });
definePermission('roleclaims.manage', { label: 'Créer et régler les panneaux de rôles à réclamer', category: 'Rôles à réclamer' });
definePermission('roleclaims.review', { label: 'Accepter ou refuser les demandes de rôle', category: 'Rôles à réclamer' });

const SNOWFLAKE = /^\d{17,20}$/;
const DAY_MS = 86_400_000;
const HOUR_MS = 3600_000;
// A Discord menu holds 25 options, a message 25 buttons
const MAX_ENTRIES = 25;
const MAX_PANELS = 25;
// Roles handed out here are never given with the rights of who set the panel up: a dangerous role, or one linked to
// a rank, is refused for everybody (even the network owner), when saving and again when giving
const ROLE_CHECK = { id: 'roleclaims', isOwner: false, can: () => true };

const text = (value, max) => String(value ?? '').trim().slice(0, max);
const ids = (list, max = 20) => [...new Set((Array.isArray(list) ? list : []).map(String).filter(id => SNOWFLAKE.test(id)))].slice(0, max);
const int = (value, min, max, fallback) => (Number.isFinite(Number(value)) && value !== null && value !== '' ? Math.min(max, Math.max(min, Math.round(Number(value)))) : fallback);
const snowflakeOrNull = value => (SNOWFLAKE.test(String(value ?? '')) ? String(value) : null);

function normalizeEntry(input = {}) {
	const mode = input.mode === 'review' ? 'review' : 'free';
	const questions = (Array.isArray(input.questions) ? input.questions : [])
		.map(q => ({ label: text(q?.label, 45), long: Boolean(q?.long), required: q?.required !== false }))
		.filter(q => q.label)
		.slice(0, 5);
	return {
		roleId: String(input.roleId ?? ''),
		label: text(input.label, 80),
		description: text(input.description, 100),
		emoji: text(input.emoji, 64) || null,
		mode,
		// May the member give the role back alone
		removable: input.removable === undefined ? mode === 'free' : Boolean(input.removable),
		// 0: for good
		days: int(input.days, 0, 365, 0),
		requiredRoleIds: ids(input.requiredRoleIds),
		questions: mode === 'review' && !questions.length ? [{ label: 'Pourquoi demandes-tu ce rôle ?', long: true, required: true }] : questions,
	};
}

export function normalizePanelConfig(input = {}) {
	const review = snowflakeOrNull(input.review?.guildId) && snowflakeOrNull(input.review?.channelId)
		? { guildId: String(input.review.guildId), channelId: String(input.review.channelId) } : null;
	const seen = new Set();
	const entries = (Array.isArray(input.entries) ? input.entries : []).map(normalizeEntry)
		.filter(e => SNOWFLAKE.test(e.roleId) && !seen.has(e.roleId) && seen.add(e.roleId));
	if (entries.length > MAX_ENTRIES) throw new ValidationError(`${MAX_ENTRIES} rôles maximum par panneau : crée un deuxième panneau.`);
	return {
		title: text(input.title, 256) || 'Choisis tes rôles',
		description: text(input.description, 2000),
		color: /^#[0-9a-f]{6}$/i.test(input.color ?? '') ? input.color : '#ff9628',
		imageUrl: /^https:\/\/\S+$/.test(input.imageUrl ?? '') ? input.imageUrl : null,
		display: input.display === 'buttons' ? 'buttons' : 'menu',
		listRoles: input.listRoles !== false,
		// 0: no limit, 1: a new role replaces the previous one
		maxRoles: int(input.maxRoles, 0, MAX_ENTRIES, 0),
		minMemberDays: int(input.minMemberDays, 0, 365, 0),
		// Wait after a refusal before asking for the same role again
		cooldownHours: int(input.cooldownHours, 0, 24 * 30, 24),
		blockedRoleIds: ids(input.blockedRoleIds),
		review,
		// Roles of the server where the requests are posted
		reviewerRoleIds: review ? ids(input.reviewerRoleIds) : [],
		pingReviewers: Boolean(input.pingReviewers),
		entries,
	};
}

// Roles members claim from a message on Discord: given at once, or after the staff accepted the request
export function createRoleClaims({ db, network, ranks, audit, executor, members, moderation, logger = console, now = Date.now }) {
	const q = {
		panel: db.prepare('SELECT * FROM role_panels WHERE id = ?'),
		panels: db.prepare('SELECT * FROM role_panels WHERE guild_id = ? ORDER BY id'),
		count: db.prepare('SELECT COUNT(*) AS n FROM role_panels WHERE guild_id = ?'),
		insertPanel: db.prepare(`
			INSERT INTO role_panels (guild_id, name, enabled, channel_id, config, created_by, created_at, updated_at)
			VALUES (@guildId, @name, @enabled, @channelId, @config, @by, @at, @at)
		`),
		updatePanel: db.prepare('UPDATE role_panels SET name = @name, enabled = @enabled, channel_id = @channelId, config = @config, updated_at = @at WHERE id = @id'),
		posted: db.prepare('UPDATE role_panels SET posted_channel_id = ?, message_id = ?, error = ? WHERE id = ?'),
		deletePanel: db.prepare('DELETE FROM role_panels WHERE id = ?'),
		claim: db.prepare('SELECT * FROM role_claims WHERE id = ?'),
		pendingFor: db.prepare('SELECT * FROM role_claims WHERE guild_id = ? AND user_id = ? AND role_id = ? AND status = \'pending\''),
		lastRefusal: db.prepare('SELECT * FROM role_claims WHERE guild_id = ? AND user_id = ? AND role_id = ? AND status = \'rejected\' ORDER BY reviewed_at DESC, id DESC LIMIT 1'),
		pendingOfPanel: db.prepare('SELECT * FROM role_claims WHERE panel_id = ? AND status = \'pending\' ORDER BY id'),
		pendingCounts: db.prepare('SELECT guild_id, COUNT(*) AS n FROM role_claims WHERE status = \'pending\' GROUP BY guild_id'),
		insertClaim: db.prepare(`
			INSERT INTO role_claims (panel_id, guild_id, user_id, role_id, role_name, days, answers, created_at)
			VALUES (@panelId, @guildId, @userId, @roleId, @roleName, @days, @answers, @at)
			ON CONFLICT DO NOTHING
		`),
		// Only while still pending: two reviewers clicking at once decide only once
		decide: db.prepare('UPDATE role_claims SET status = ?, reviewed_by = ?, reviewed_at = ?, reason = ? WHERE id = ? AND status = \'pending\''),
		reopen: db.prepare('UPDATE role_claims SET status = \'pending\', reviewed_by = NULL, reviewed_at = NULL, reason = NULL WHERE id = ?'),
		cancel: db.prepare('UPDATE role_claims SET status = \'cancelled\', reviewed_at = ?, reason = ? WHERE id = ? AND status = \'pending\''),
		reviewMessage: db.prepare('UPDATE role_claims SET review_channel_id = ?, review_message_id = ? WHERE id = ?'),
	};

	const toPanel = row => row && ({
		id: row.id, guildId: row.guild_id, name: row.name, enabled: Boolean(row.enabled), channelId: row.channel_id, postedChannelId: row.posted_channel_id,
		messageId: row.message_id, error: row.error, createdAt: row.created_at, updatedAt: row.updated_at, config: normalizePanelConfig(JSON.parse(row.config)),
	});
	const toClaim = row => row && ({
		id: row.id, panelId: row.panel_id, guildId: row.guild_id, userId: row.user_id, roleId: row.role_id, roleName: row.role_name, days: row.days,
		answers: JSON.parse(row.answers), status: row.status, reason: row.reason, reviewedBy: row.reviewed_by, reviewedAt: row.reviewed_at,
		reviewChannelId: row.review_channel_id, reviewMessageId: row.review_message_id, createdAt: row.created_at,
	});

	// One action at a time per member and server: a double click must not go past the limit of roles
	const busy = new Set();
	async function exclusive(guildId, userId, fn) {
		const key = `${guildId}:${userId}`;
		if (busy.has(key)) throw new ValidationError('Ta demande précédente est encore en cours : attends une seconde.');
		busy.add(key);
		try {
			return await fn();
		}
		finally {
			busy.delete(key);
		}
	}

	function need(actor, permission) {
		if (!actor.can(permission)) throw new ForbiddenError(`Permission manquante : ${permission}`);
	}

	async function requireGuild(guildId) {
		const guild = await network.find(guildId);
		if (guild?.status !== 'active') throw new ValidationError('Ce serveur ne fait pas partie du réseau.');
		return guild;
	}

	async function panelOrThrow(id) {
		const panel = toPanel(await q.panel.get(id));
		if (!panel) throw new NotFoundError('Panneau de rôles introuvable.');
		return panel;
	}

	async function claimOrThrow(id) {
		const claim = toClaim(await q.claim.get(id));
		if (!claim) throw new NotFoundError('Demande de rôle introuvable.');
		return claim;
	}

	const record = (actor, action, guildId, target, details = {}) => audit.record({ actorId: actor.id, source: actor.source ?? 'panel', action: `roleclaims.${action}`, guildId, target, details });

	// The name shown for each role: the one written in the panel, else the role's own
	async function named(panel) {
		const roles = new Map((await executor.listRoles(panel.guildId)).map(r => [r.id, r.name]));
		return panel.config.entries.filter(e => roles.has(e.roleId)).map(e => ({ ...e, label: e.label || roles.get(e.roleId) }));
	}

	// Brings the message on Discord in line with the panel: posted, edited, moved to another channel or removed.
	// A failure is kept on the panel (shown there), the settings stay saved.
	async function sync(id, { repost = false } = {}) {
		const panel = await panelOrThrow(id);
		const target = panel.enabled ? panel.channelId : null;
		let { postedChannelId, messageId } = panel;
		let error = null;
		try {
			if (messageId && (repost || postedChannelId !== target)) {
				await executor.deleteMessage(postedChannelId, messageId).catch(() => null);
				postedChannelId = null;
				messageId = null;
			}
			if (target) {
				const entries = await named(panel);
				if (!entries.length) throw new ValidationError('Aucun rôle de ce panneau n’existe encore sur le serveur.');
				messageId = await executor.publishRolePanel(target, messageId, { id: panel.id, ...panel.config, entries });
				postedChannelId = target;
			}
		}
		catch (cause) {
			logger.warn(`Role panel #${id} not posted:`, cause.message);
			error = cause instanceof ValidationError ? cause.message : `Message non posté : vérifie que le bot peut voir le salon, y écrire et y mettre des liens (${cause.message}).`;
		}
		await q.posted.run(postedChannelId, messageId, error, id);
		return await panelOrThrow(id);
	}

	// The request in the staff channel: posted once, then kept up to date (decision, buttons removed)
	async function syncReview(claim, config = null) {
		const channelId = claim.reviewChannelId ?? (claim.status === 'pending' ? config?.review?.channelId : null);
		if (!channelId) return;
		try {
			const pingRoleIds = !claim.reviewMessageId && config?.pingReviewers ? config.reviewerRoleIds : [];
			const guildName = (await network.find(claim.guildId))?.name ?? null;
			const messageId = await executor.upsertRoleClaimMessage(channelId, claim.reviewMessageId, { claim, guildName }, { pingRoleIds });
			if (messageId !== claim.reviewMessageId) await q.reviewMessage.run(channelId, messageId, claim.id);
		}
		catch (error) {
			logger.warn(`Role claim #${claim.id} review message failed:`, error.message);
		}
	}

	async function open(panelId, guildId, roleId) {
		const panel = toPanel(await q.panel.get(panelId));
		const entry = panel?.config.entries.find(e => e.roleId === roleId);
		if (!panel?.enabled || panel.guildId !== guildId || !entry) throw new ValidationError('Ce rôle n’est plus proposé ici.');
		return { panel, entry };
	}

	const rolesOf = async (guildId, userId) => {
		const held = await executor.getMemberRoleIds(guildId, userId);
		if (!held) throw new ValidationError('Tu n’es pas sur ce serveur.');
		return held;
	};

	// Throws, in plain words, when the member may not have this role
	async function assertEligible({ panel, entry }, userId, held) {
		const { config } = panel;
		if (config.blockedRoleIds.some(id => held.includes(id))) throw new ForbiddenError('Un de tes rôles t’empêche d’utiliser ce panneau.');
		if (entry.requiredRoleIds.length && !entry.requiredRoleIds.some(id => held.includes(id))) {
			throw new ForbiddenError(`Il te faut un de ces rôles : ${entry.requiredRoleIds.map(id => `<@&${id}>`).join(', ')}.`);
		}
		if (config.minMemberDays) {
			const joinedAt = (await executor.getMemberInfo(panel.guildId, userId))?.joinedAt;
			const from = joinedAt ? joinedAt + config.minMemberDays * DAY_MS : 0;
			if (from > now()) throw new ForbiddenError(`Il faut être sur le serveur depuis ${config.minMemberDays} jour${config.minMemberDays > 1 ? 's' : ''} : reviens <t:${Math.ceil(from / 1000)}:R>.`);
		}
		const others = config.entries.filter(e => e.roleId !== entry.roleId && held.includes(e.roleId));
		if (config.maxRoles > 1 && others.length >= config.maxRoles) throw new ValidationError(`Tu as déjà ${others.length} rôles de ce panneau, c’est le maximum : retires-en un d’abord.`);
		// A single role: the new one replaces the other, unless that one may not be given back
		const stuck = config.maxRoles === 1 && others.find(e => !e.removable);
		if (stuck) throw new ValidationError(`Tu as déjà <@&${stuck.roleId}>, un seul rôle de ce panneau est possible. Demande au staff de le retirer.`);
		if (entry.mode === 'review' && config.cooldownHours) {
			const refused = await q.lastRefusal.get(panel.guildId, userId, entry.roleId);
			const until = refused ? refused.reviewed_at + config.cooldownHours * HOUR_MS : 0;
			if (until > now()) throw new ValidationError(`Ta dernière demande a été refusée : tu pourras réessayer <t:${Math.ceil(until / 1000)}:R>.`);
		}
	}

	// Gives the role with the rights of the bot. `by`: who is behind it in the logs
	async function grant({ guildId, userId, roleId, days, panel, by, source, reason }) {
		const actor = { id: by, source, isOwner: true, level: Number.MAX_SAFE_INTEGER, can: () => true };
		await members.assertGivableRole(ROLE_CHECK, guildId, roleId);
		await moderation.giveRole(actor, { guildId, userId, roleId, durationMs: days ? days * DAY_MS : null, reason });
		if (panel?.config.maxRoles !== 1) return;
		const held = await executor.getMemberRoleIds(guildId, userId) ?? [];
		for (const other of panel.config.entries) {
			if (other.roleId === roleId || !held.includes(other.roleId)) continue;
			await moderation.takeRole(actor, { guildId, userId, roleId: other.roleId, reason: 'Remplacé par un autre rôle du panneau' })
				.catch(error => logger.warn(`Role ${other.roleId} not replaced:`, error.message));
		}
	}

	async function decide(actorId, source, claim, approved, reason) {
		const why = text(reason, 500) || null;
		if (!(await q.decide.run(approved ? 'approved' : 'rejected', actorId, now(), why, claim.id)).changes) throw new ValidationError('Cette demande a déjà été traitée.');
		if (approved) {
			try {
				await grant({ ...claim, panel: claim.panelId ? toPanel(await q.panel.get(claim.panelId)) : null, by: actorId, source, reason: `Demande de rôle #${claim.id}` });
			}
			catch (error) {
				// Nothing was given: the request waits again
				await q.reopen.run(claim.id);
				throw error;
			}
		}
		const updated = await claimOrThrow(claim.id);
		await syncReview(updated);
		const server = (await network.find(claim.guildId))?.name ?? 'le serveur';
		await executor.sendDM(claim.userId, approved
			? `Ta demande est acceptée : tu as le rôle **${claim.roleName}** sur **${server}**${claim.days ? ` pour ${claim.days} jour${claim.days > 1 ? 's' : ''}` : ''}.`
			: `Ta demande du rôle **${claim.roleName}** sur **${server}** est refusée.${why ? `\nRaison : ${why}` : ''}`).catch(() => null);
		await audit.record({ actorId, source, action: approved ? 'roleclaims.approve' : 'roleclaims.reject', guildId: claim.guildId, target: claim.userId, details: { member: `<@${claim.userId}>`, role: claim.roleName, reason: why } });
		return updated;
	}

	async function closeClaim(claim, reason) {
		if (!(await q.cancel.run(now(), reason, claim.id)).changes) return false;
		await syncReview(await claimOrThrow(claim.id));
		return true;
	}

	const service = {
		// --- Panels ------------------------------------------------------------------------------
		async panels(actor, guildId) {
			need(actor, 'roleclaims.view');
			return (await q.panels.all(guildId)).map(toPanel);
		},

		async save(actor, guildId, input) {
			need(actor, 'roleclaims.manage');
			await requireGuild(guildId);
			const before = input.id ? await panelOrThrow(input.id) : null;
			if (before && before.guildId !== guildId) throw new ValidationError('Ce panneau appartient à un autre serveur.');
			const name = text(input.name, 60);
			if (!name) throw new ValidationError('Donne un nom au panneau.');
			const config = normalizePanelConfig(input.config);
			const channelId = snowflakeOrNull(input.channelId);
			const enabled = Boolean(input.enabled);
			if (enabled && !channelId) throw new ValidationError('Choisis le salon où poster le panneau.');
			if (enabled && !config.entries.length) throw new ValidationError('Ajoute au moins un rôle au panneau.');
			if (channelId && !await executor.getTextChannel(guildId, channelId)) throw new ValidationError('Le salon du panneau n’existe plus sur ce serveur.');
			if (config.review) {
				await requireGuild(config.review.guildId);
				if (!await executor.getTextChannel(config.review.guildId, config.review.channelId)) throw new ValidationError('Le salon des demandes n’existe plus.');
			}
			for (const entry of config.entries) await members.assertGivableRole(ROLE_CHECK, guildId, entry.roleId);

			const row = { name, enabled: enabled ? 1 : 0, channelId, config: JSON.stringify(config), at: now() };
			let id = before?.id;
			if (before) {
				await q.updatePanel.run({ ...row, id });
			}
			else {
				if ((await q.count.get(guildId)).n >= MAX_PANELS) throw new ValidationError(`${MAX_PANELS} panneaux maximum par serveur.`);
				id = Number((await q.insertPanel.run({ ...row, guildId, by: actor.id })).lastInsertRowid);
			}
			await record(actor, before ? 'panel_update' : 'panel_create', guildId, String(id), { panneau: name, roles: config.entries.length, 'en ligne': enabled ? 'oui' : 'non' });
			return await sync(id);
		},

		// Posts the message again at the bottom of its channel
		async repost(actor, id) {
			need(actor, 'roleclaims.manage');
			const panel = await panelOrThrow(id);
			if (!panel.enabled) throw new ValidationError('Mets d’abord le panneau en ligne.');
			return await sync(id, { repost: true });
		},

		// The same panel on another server: roles found by name there, offline until its channel is chosen
		async copy(actor, id, guildId) {
			need(actor, 'roleclaims.manage');
			const panel = await panelOrThrow(id);
			await requireGuild(guildId);
			if (guildId === panel.guildId) throw new ValidationError('Choisis un autre serveur.');
			if ((await q.count.get(guildId)).n >= MAX_PANELS) throw new ValidationError(`${MAX_PANELS} panneaux maximum par serveur.`);
			const names = new Map((await executor.listRoles(panel.guildId)).map(r => [r.id, r.name]));
			const there = new Map();
			for (const role of await executor.listRoles(guildId)) if (!there.has(role.name.toLowerCase())) there.set(role.name.toLowerCase(), role.id);
			const match = roleId => there.get(names.get(roleId)?.toLowerCase()) ?? null;
			const missing = [];
			const entries = [];
			for (const entry of panel.config.entries) {
				const roleId = match(entry.roleId);
				const required = entry.requiredRoleIds.map(match);
				const givable = roleId && await members.assertGivableRole(ROLE_CHECK, guildId, roleId).then(() => true, () => false);
				// A condition that cannot be carried over would open the role to everybody: the role is left out
				if (!givable || required.includes(null)) missing.push(names.get(entry.roleId) ?? entry.label ?? entry.roleId);
				else entries.push({ ...entry, roleId, requiredRoleIds: required });
			}
			const blocked = panel.config.blockedRoleIds.map(match);
			for (const [i, roleId] of blocked.entries()) if (!roleId) missing.push(`${names.get(panel.config.blockedRoleIds[i]) ?? 'rôle supprimé'} (rôle bloqué)`);
			const config = normalizePanelConfig({ ...panel.config, entries, blockedRoleIds: blocked.filter(Boolean) });
			const newId = Number((await q.insertPanel.run({ guildId, name: panel.name, enabled: 0, channelId: null, config: JSON.stringify(config), by: actor.id, at: now() })).lastInsertRowid);
			await record(actor, 'panel_create', guildId, String(newId), { panneau: panel.name, 'copié depuis': (await network.find(panel.guildId))?.name ?? panel.guildId, roles: entries.length });
			return { panel: await panelOrThrow(newId), missing };
		},

		async remove(actor, id) {
			need(actor, 'roleclaims.manage');
			const panel = await panelOrThrow(id);
			for (const row of await q.pendingOfPanel.all(id)) await closeClaim(toClaim(row), 'Panneau supprimé');
			if (panel.messageId) await executor.deleteMessage(panel.postedChannelId, panel.messageId).catch(() => null);
			await q.deletePanel.run(id);
			await record(actor, 'panel_delete', panel.guildId, String(id), { panneau: panel.name });
		},

		// --- Members, from the message -----------------------------------------------------------
		// What a click on a role leads to: held (maybe removable), pending, form (questions) or ready (given at once)
		async prepare({ panelId, guildId, userId, roleId }) {
			const found = await open(panelId, guildId, roleId);
			const { panel, entry } = found;
			const held = await rolesOf(guildId, userId);
			if (held.includes(roleId)) return { kind: 'held', removable: entry.removable };
			const pending = await q.pendingFor.get(guildId, userId, roleId);
			if (pending) return { kind: 'pending', claimId: pending.id };
			await assertEligible(found, userId, held);
			if (entry.mode === 'free') return { kind: 'ready' };
			const [shown] = (await named(panel)).filter(e => e.roleId === roleId);
			if (!shown) throw new ValidationError('Ce rôle n’existe plus.');
			return { kind: 'form', label: shown.label, questions: entry.questions };
		},

		async take({ panelId, guildId, userId, roleId }) {
			return exclusive(guildId, userId, async () => {
				const found = await open(panelId, guildId, roleId);
				if (found.entry.mode !== 'free') throw new ValidationError('Ce rôle se demande au staff : refais ton choix dans le panneau.');
				await assertEligible(found, userId, await rolesOf(guildId, userId));
				await grant({ guildId, userId, roleId, days: found.entry.days, panel: found.panel, by: userId, source: 'bot', reason: `Panneau « ${found.panel.name} »` });
				return { days: found.entry.days };
			});
		},

		async drop({ panelId, guildId, userId, roleId }) {
			return exclusive(guildId, userId, async () => {
				const { panel, entry } = await open(panelId, guildId, roleId);
				if (!entry.removable) throw new ForbiddenError('Ce rôle ne se retire pas ici : demande au staff.');
				await members.assertGivableRole(ROLE_CHECK, guildId, roleId);
				await moderation.takeRole({ id: userId, source: 'bot', isOwner: true, level: Number.MAX_SAFE_INTEGER, can: () => true }, { guildId, userId, roleId, reason: `Panneau « ${panel.name} »` });
			});
		},

		// answers: the texts, in the order of the questions
		async submit({ panelId, guildId, userId, roleId, answers = [] }) {
			return exclusive(guildId, userId, async () => {
				const found = await open(panelId, guildId, roleId);
				const { panel, entry } = found;
				if (entry.mode !== 'review') throw new ValidationError('Ce rôle se prend maintenant directement : refais ton choix dans le panneau.');
				const held = await rolesOf(guildId, userId);
				if (held.includes(roleId)) throw new ValidationError('Tu as déjà ce rôle.');
				await assertEligible(found, userId, held);
				const given = entry.questions.map((question, i) => ({ question: question.label, answer: text(answers[i], 1000), required: question.required }));
				if (given.some(a => a.required && !a.answer)) throw new ValidationError('Réponds à toutes les questions obligatoires.');
				const role = await members.assertGivableRole(ROLE_CHECK, guildId, roleId);
				const { changes, lastInsertRowid } = await q.insertClaim.run({
					panelId: panel.id, guildId, userId, roleId, roleName: role.name, days: entry.days, at: now(),
					answers: JSON.stringify(given.filter(a => a.answer).map(({ question, answer }) => ({ question, answer }))),
				});
				if (!changes) throw new ValidationError('Tu as déjà une demande en attente pour ce rôle.');
				const claim = await claimOrThrow(Number(lastInsertRowid));
				await syncReview(claim, panel.config);
				await audit.record({ actorId: userId, source: 'bot', action: 'roleclaims.request', guildId, target: userId, details: { member: `<@${userId}>`, role: role.name } });
				return await claimOrThrow(claim.id);
			});
		},

		async cancel(userId, id) {
			const claim = await claimOrThrow(id);
			if (claim.userId !== userId) throw new ForbiddenError('Tu ne peux annuler que tes propres demandes.');
			if (!await closeClaim(claim, 'Annulée par le membre')) throw new ValidationError('Cette demande a déjà été traitée.');
			await audit.record({ actorId: userId, source: 'bot', action: 'roleclaims.cancel', guildId: claim.guildId, target: userId, details: { member: `<@${userId}>`, role: claim.roleName } });
		},

		// --- Staff -------------------------------------------------------------------------------
		async claims(actor, { guildId = null, status = null, limit = 200 } = {}) {
			need(actor, 'roleclaims.view');
			const where = [guildId && 'guild_id = @guildId', status && 'status = @status'].filter(Boolean);
			return (await db.prepare(`SELECT * FROM role_claims ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, id DESC LIMIT @limit`)
				.all({ guildId, status, limit: Number(limit) })).map(toClaim);
		},

		// guildId -> number of requests waiting
		async pendingCounts() {
			return Object.fromEntries((await q.pendingCounts.all()).map(r => [r.guild_id, r.n]));
		},

		async review(actor, id, approved, reason = '') {
			need(actor, 'roleclaims.review');
			const claim = await claimOrThrow(id);
			if (claim.userId === actor.id && !actor.isOwner) throw new ForbiddenError('Tu ne peux pas décider de ta propre demande.');
			return await decide(actor.id, actor.source ?? 'panel', claim, approved, reason);
		},

		// Checks of the Accepter / Refuser buttons, also run before opening the refusal modal
		async assertCanReviewByButton({ userId, guildId, roleIds }, id) {
			const claim = await claimOrThrow(id);
			const config = claim.panelId ? toPanel(await q.panel.get(claim.panelId))?.config : null;
			const principal = await ranks.resolve(userId);
			const byRole = config?.review?.guildId === guildId && config.reviewerRoleIds.some(roleId => roleIds.includes(roleId));
			if (!byRole && !principal.can('roleclaims.review')) throw new ForbiddenError('Seuls les rôles chargés des demandes peuvent décider.');
			if (claim.userId === userId && !principal.isOwner) throw new ForbiddenError('Tu ne peux pas décider de ta propre demande.');
			if (claim.status !== 'pending') throw new ValidationError('Cette demande a déjà été traitée.');
			return claim;
		},

		async reviewByButton(reviewer, id, approved, reason = '') {
			const claim = await service.assertCanReviewByButton(reviewer, id);
			return await decide(reviewer.userId, 'bot', claim, approved, reason);
		},
	};
	return service;
}
