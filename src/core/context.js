import { createSettings } from '../db/index.js';
import { createAudit } from './audit.js';
import { createCache } from './cache.js';
import { createNetwork } from './network.js';
import { createRankService } from './ranks.js';
import { createLogRouting } from './logRouting.js';
import { createSessions } from './sessions.js';
import { createApiKeys } from './apiKeys.js';
import { createSanctions } from './sanctions.js';
import { createSanctionTemplates } from './sanctionTemplates.js';
import { createMusic } from './music/index.js';
import { createMemberInsights } from './memberInsights.js';
import { createChannelFeatures } from './channelFeatures.js';
import { createVerification } from './verification.js';
import { createEmbedBuilder } from './embedBuilder.js';
import { createAppeals } from './appeals.js';
import { createChannelSchedules } from './channelSchedules.js';
import { createArchives } from './archives.js';
import { createMeetings } from './meetings.js';
import { createFivemData } from './fivemData.js';
import { createFivemMirror } from './fivem/mirror.js';
import { createFivemRoles } from './fivemRoles.js';
import { createGameSanctionsLog } from './fivem/sanctionsLog.js';
import { createTebex } from './tebex.js';
import { createRestrictions } from './restrictions.js';
import { createModeration } from './moderation.js';
import { createEvents } from './events.js';
import { createAutomod } from './automod/index.js';
import { createStaffSync } from './staffSync.js';
import { createMembers } from './members.js';
import { createRoleImport } from './roleImport.js';
import { createAnnouncements } from './announcements.js';
import { createTickets } from './tickets.js';
import { createVariables } from './variables.js';
import { createUploads } from './uploads.js';
import { createFiles } from './files.js';
import { createOnboarding } from './onboarding.js';
import { createAntiraid } from './antiraid.js';
import { createStats } from './stats.js';
import { createVoiceRooms } from './voiceRooms.js';
import { createLiveMessages } from './liveMessages.js';
import { createServerLinks } from './serverLinks.js';
import { renderMosaic } from './serverLinkMosaic.js';
import { createChangelog } from './changelog.js';
import { createPolls } from './polls.js';
import { createGiveaways } from './giveaways.js';
import { createFeedback } from './feedback.js';
import { createRecruitment } from './recruitment.js';
import { createFormChats } from './formChats.js';
import { createTakeovers } from './takeovers.js';
import { createAbsences } from './absences.js';
import { createRoleClaims } from './roleClaims.js';
import { createBotMessages } from './botMessages.js';
import { createLeaderboards } from './leaderboards.js';
import { createCityLife } from './cityLife.js';
import { createQuests } from './quests.js';
import { createRetention } from './retention.js';
import { createStreams } from './streams.js';
import { createFeeds } from './feeds.js';
import { createFivem } from './fivem.js';
import { createFivemEvents } from './fivemEvents.js';
import { createDms } from './dms.js';
import { createTemplates } from './templates/index.js';
import { createCustomCommands } from './customCommands/index.js';
import { createBackups } from './backups.js';
import { createStaffActivity } from './staffActivity.js';
import { createRpEvents } from './rpEvents.js';
import { COMMANDS } from './commandCatalog.js';
import { createPermissionSync } from './permissionSync.js';
import { createAntinuke } from './antinuke.js';
import { createNotifications } from './notifications.js';
import { createTelemetry } from './telemetry/index.js';
import { attachNotificationSources } from './notificationSources.js';
import { createPublicPage } from './publicPage.js';
import { createInvites } from './invites.js';
import { createStorage } from './storage.js';
import { definePermission } from './permissions.js';

definePermission('members.view', { label: 'Rechercher des membres sur le réseau', category: 'Membres' });
definePermission('members.manage', { label: 'Modifier les rôles et pseudos des membres', category: 'Membres' });
import { auditTypes, describeAuditEntry } from './describe.js';

const SELF_LOGGED_ACTIONS = new Set(['tickets.close']);

// Services holding live state of the Discord bot (players, caches, locks, timers): when the API runs in its own
// process, calls to them are carried out by the bot process (see src/api.js). The others work on the database alone.
export const BOT_SERVICES = new Set([
	'music', 'tickets', 'dms', 'templates', 'backups', 'antiraid', 'antinuke', 'automod', 'channelFeatures', 'onboarding',
	'verification', 'customCommands', 'voiceRooms', 'fivem', 'fivemEvents', 'giveaways', 'polls', 'feeds', 'streams', 'tebex',
	'moderation', 'channelSchedules', 'meetings',
	// Searches read the member lists the bot keeps in memory: one call instead of one per server
	'members',
	// One request at a time per member, whether it comes from Discord or the panel
	'roleClaims',
	// One change of a ranking at a time; its message is posted by the bot
	'leaderboards', 'cityLife', 'quests',
]);

// Wires every core service together. `executor` is the only door to Discord:
// the real one lives in src/bot/executor.js, tests use a fake, the API process a remote one.
// `remote(name, local)`, in the API process, gives the stand-in of a service of BOT_SERVICES living in the bot.
export function createCore({ db, config, executor, logger = console, fetchImpl = fetch, remote = null }) {
	const shared = (name, service) => (remote && BOT_SERVICES.has(name) ? remote(name, service) : service);
	const settings = createSettings(db);
	const cache = createCache({ url: config.REDIS_URL, logger });
	const audit = createAudit({ db });
	const network = createNetwork({ db, audit });
	const ranks = createRankService({
		db,
		audit,
		ownerId: config.OWNER_ID,
		getMainGuildId: () => network.getMainId(),
		getMemberRoleIds: (guildId, userId) => executor.getMemberRoleIds(guildId, userId),
	});
	const logs = createLogRouting({ db, executor, network, audit, logger });
	const sessions = createSessions({ db });
	const apiKeys = createApiKeys({ db, audit, ranks });
	logs.registerCategory('api', 'API (clés créées, révoquées)');
	const restrictions = createRestrictions({ db, network, audit, executor, logger });
	const sanctions = createSanctions({ db, audit, network, ranks, executor, restrictions, logger });
	const sanctionTemplates = createSanctionTemplates({ db, audit, restrictions });
	logs.registerCategory('sanctions', 'Sanctions (ban, kick, timeout, warn)');
	const events = createEvents({ db, network, logs, settings });
	const automod = createAutomod({ db, network, sanctions, ranks, audit, executor, logs, logger });
	// Under the test runner the delayed resync keeps its old 5 s: tests count the calls made to Discord
	const staffSync = createStaffSync({ db, network, ranks, audit, executor, settings, logs, logger, delayMs: process.env.NODE_TEST_CONTEXT ? 5000 : 1500 });
	const members = createMembers({ db, network, ranks, sanctions, audit, executor });
	const moderation = createModeration({ db, network, ranks, audit, executor, settings, members, logs, logger });
	const roleClaims = createRoleClaims({ db, network, ranks, audit, executor, members, moderation, logger });
	logs.registerCategory('roleclaims', 'Rôles à réclamer (panneaux, demandes, décisions)');
	const botMessages = createBotMessages({ db, network, audit, executor, logger });
	logs.registerCategory('botmessages', 'Messages du bot modifiés depuis le panel');
	const roleImport = createRoleImport({ db, network, ranks, staffSync, executor, audit });
	const files = createFiles({ db });
	const uploads = createUploads({ files });
	// Template variables shared by every message of the bot; {fivem.*} come from fivemData, created further down
	const variables = createVariables({ executor, logger, fivemVars: discordId => fivemData.discordVars(discordId), fivemEnabled: async () => (await fivemData.settingsView()).enabled });
	const announcements = createAnnouncements({ db, network, audit, executor, logs, uploads, variables, logger });
	// Forms asked as a conversation (tickets, applications): only the process connected to Discord receives the answers
	const formChats = createFormChats({ db, executor, logger });
	const tickets = createTickets({ db, network, ranks, audit, executor, logs, variables, logger, files, fetchImpl, formChats });
	const onboarding = createOnboarding({ db, network, audit, executor, uploads, variables, logger, fetchImpl });
	logs.registerCategory('onboarding', 'Accueil (règlement accepté, boosts, réglages)');
	const antiraid = createAntiraid({ db, network, audit, executor, sanctions, logs, logger });
	const stats = createStats({ db, network, audit, executor, logger });
	const voiceRooms = createVoiceRooms({ db, network, audit, executor, logger });
	const liveMessages = createLiveMessages({ db, network, audit, executor, stats, variables, logger });
	const serverLinks = createServerLinks({ db, network, audit, executor, logs, variables, logger, mosaic: (tiles, options) => renderMosaic(tiles, { ...options, fetchImpl }) });
	// Invitation ranking; notifications are created later in this function
	const invites = createInvites({ db, network, audit, executor, settings, playSeconds: ids => fivemData.playSecondsByDiscord(ids), notify: async n => core.notifications?.push(n), logger });
	logs.registerCategory('referrals', 'Classement des invitations (réglages, concours, gagnants)');
	const changelog = createChangelog({ db, network, audit, executor, logger });
	logs.registerCategory('changelog', 'Changelog publié');
	const polls = createPolls({ db, network, audit, executor, logger });
	logs.registerCategory('polls', 'Sondages (publiés, fermés)');
	const giveaways = createGiveaways({ db, network, ranks, audit, executor, sanctions, stats, moderation, logger });
	logs.registerCategory('giveaways', 'Giveaways (lancés, gagnants, relances, lots réclamés)');
	const feedback = createFeedback({ db, network, ranks, audit, executor, logger });
	logs.registerCategory('feedback', 'Suggestions et bugs (nouveaux, statuts)');
	const recruitment = createRecruitment({ db, network, ranks, audit, executor, sanctions, stats, variables, logger, formChats });
	logs.registerCategory('recruitment', 'Recrutement (candidatures, décisions)');
	const takeovers = createTakeovers({ db, network, audit, executor, settings, logger });
	logs.registerCategory('takeovers', 'Reprises (entreprises, groupes illégaux)');
	const absences = createAbsences({ db, network, ranks, audit, executor, settings, logger });
	const streams = createStreams({ db, network, audit, executor, settings, logs, variables, notify: async n => core.notifications?.push(n), inGame: async ids => core.fivemData?.onlineByDiscord(ids) ?? [], publicUrl: config.WEB_PUBLIC_URL ?? '', fetchImpl, logger });
	const feeds = createFeeds({ db, network, audit, executor, logs, variables, fetchImpl, logger });
	const fivem = createFivem({ db, network, audit, executor, settings, logs, uploads, fetchImpl, logger });
	stats.addVariables(async () => core.fivem.variables());
	const fivemEvents = createFivemEvents({ db, settings, audit, logs, executor, network, variables, fivem, logger });
	const memberInsights = createMemberInsights({ db, stats, events });
	const channelFeatures = createChannelFeatures({ db, network, audit, executor, settings, logger });
	logs.registerCategory('channelfeatures', 'Salons automatiques (mini-jeux, compteur, un mot, message en bas…)');
	const verification = createVerification({ db, network, audit, settings, executor, logs, onboarding, logger });
	const embedBuilder = createEmbedBuilder({ db, network, audit, executor });
	logs.registerCategory('embeds', 'Créateur d’embeds (messages postés, modifiés)');
	const appeals = createAppeals({ db, audit, settings, sanctions, executor, logs, logger });
	const channelSchedules = createChannelSchedules({ db, network, audit, executor, logger });
	logs.registerCategory('schedules', 'Horaires des salons (ouverture, fermeture)');
	const archives = createArchives({ db, network, audit, executor, files });
	logs.registerCategory('archives', 'Archives de salons');
	const meetings = createMeetings({ db, network, ranks, audit, executor, logs, logger });
	// The crossed FiveM stats compare play time with the Discord activity the bot records
	const discordActivity = db.prepare('SELECT user_id, day, SUM(messages) AS messages, SUM(voice_seconds) AS voice_seconds FROM stats_activity WHERE day >= ? GROUP BY user_id, day');
	const fivemMirror = createFivemMirror({ db, logger });
	const fivemData = createFivemData({ db, mirror: fivemMirror, audit, settings, logger, cache, discord: {
		activity: sinceDay => discordActivity.all(sinceDay),
		members: async () => {
			const mainId = await network.getMainId();
			return mainId ? new Set((await executor.listMembers(mainId)).filter(m => !m.bot).map(m => m.id)) : null;
		},
	} });
	const fivemRoles = createFivemRoles({ fivemData, settings, executor, network, audit, logs, logger });
	const leaderboards = createLeaderboards({ db, network, audit, executor, members, mirror: fivemMirror, notify: async n => core.notifications?.push(n), logger });
	logs.registerCategory('leaderboards', 'Classements et concours (réglages, résultats)');
	// The bot reads the servers of the game every minute: the API asks it
	const cityLife = createCityLife({ db, settings, network, audit, executor, members, mirror: fivemMirror, sanctions, absences, fivem, variables, logger });
	logs.registerCategory('citylife', 'Vie de la ville (annonces de monde, messages aux absents)');
	const quests = createQuests({ db, settings, network, audit, executor, members, mirror: fivemMirror, absences, logger });
	logs.registerCategory('quests', 'Quêtes de la semaine (réglages, fin de semaine)');
	const retention = createRetention({ db, network, cache, executor, mirror: fivemMirror, logger });
	const gameSanctions = createGameSanctionsLog({ fivemData, settings, logs, logger });
	// Notifications are created later in this function: looked up when a purchase comes in
	const tebex = createTebex({ db, network, audit, executor, settings, logs, variables, fivemData, notify: n => core.notifications?.push(n).catch(error => logger.warn('Notification failed:', error?.message)), fetchImpl, logger });
	const dms = createDms({ db, audit, executor, settings, logs, uploads, logger });
	const templates = createTemplates({ db, network, audit, executor, events, automod, tickets, logs, settings, logger });
	const rpEvents = createRpEvents({ db, network, audit, executor, uploads, logger });
	logs.registerCategory('rpevents', 'Événements RP');
	const staffActivity = createStaffActivity({ db, network, ranks, audit, executor, settings, logs, fivemData, logger });
	const backups = createBackups({ db, network, audit, executor, settings, templates, logs, logger });
	const customCommands = createCustomCommands({ db, network, ranks, audit, executor, logs, members, moderation, sanctions, reservedNames: COMMANDS.map(c => c.name), variables, logger });
	logs.registerCategory('absences', 'Absences du staff');
	const music = createMusic({ db, network, audit, settings, backend: executor.music, resolver: executor.musicResolver, executor, logger });
	logs.registerCategory('music', 'Musique (lancée, arrêtée, réglages)');
	const permissionSync = createPermissionSync({ db, network, ranks, audit, executor, logs, settings });
	const antinuke = createAntinuke({ db, network, ranks, audit, executor, settings, logs, ownerId: config.OWNER_ID, logger });
	// The quarantine posts its own detailed alert
	SELF_LOGGED_ACTIONS.add('antinuke.quarantine');

	// Panel actions become log types (e.g. "sanctions:ban"), each of which can be routed apart
	for (const [category, types] of Object.entries(auditTypes())) logs.registerTypes(category, types);

	// Every audited action is also posted in the log channel of its category
	audit.onRecord((entry) => {
		// These services post a richer message themselves (e.g. the ticket transcript)
		if (SELF_LOGGED_ACTIONS.has(entry.action)) return;
		const category = entry.action.split('.')[0];
		if (!logs.categories().some(c => c.key === category)) return;
		logs.log(entry.guildId, category, describeAuditEntry(entry), entry.action.split('.')[1] ?? null);
	});

	// Rank links point to roles of the main server: changing it invalidates every cached permission
	network.on('mainChanged', () => ranks.invalidate());

	// A rank change can move staff roles: only what it concerns is redone, a moment later (changes come in bursts).
	// One person's rank: that person. The links of one server: that server. A rank itself, or the main server: everybody.
	const reactToAudit = (entry) => {
		if (entry.action === 'ranks.assign' || entry.action === 'ranks.unassign') staffSync.schedule({ users: [entry.target] });
		else if (entry.action === 'staff_sync.links' && entry.guildId) staffSync.schedule({ guilds: [entry.guildId] });
		else if (entry.action.startsWith('ranks.') || entry.action === 'staff_sync.links' || entry.action === 'network.main') staffSync.schedule({ all: true });
	};
	// A server joining the network gets its staff roles, the network bans, and hands over its own ban list
	const onActivated = (guild) => {
		staffSync.schedule({ guilds: [guild.id] });
		sanctions.syncGuild(guild.id).catch(error => logger.error(`Ban sync failed on ${guild.name}:`, error));
	};
	// In the API process these reactions are left to the bot, which hears of the API's changes (remoteAudit)
	if (!remote) {
		audit.onRecord(reactToAudit);
		network.on('activated', onActivated);
	}

	// An audit entry recorded by the other process (bot or API): cached servers and ranks are refreshed,
	// and the bot reacts as if the change had been made here (staff resync, new server, main server…)
	async function remoteAudit(entry) {
		if (!/^(network|ranks|staff_sync|members)\./.test(entry?.action ?? '')) return;
		network.invalidate();
		ranks.invalidate();
		if (remote) return;
		reactToAudit(entry);
		await network.replay(entry);
	}

	const core = { db, config, executor, cache, files, variables, settings, audit, network, ranks, logs, sessions, apiKeys, sanctions, sanctionTemplates, music, memberInsights, channelFeatures, verification, embedBuilder, appeals, channelSchedules, archives, meetings, fivemMirror, fivemData, fivemRoles, gameSanctions, restrictions, moderation, events, automod, staffSync, members, tickets, permissionSync, roleImport, announcements, uploads, onboarding, antiraid, stats, voiceRooms, liveMessages, changelog, polls, giveaways, feedback, recruitment, formChats, takeovers, absences, streams, fivem, dms, templates, customCommands, backups, staffActivity, rpEvents, antinuke, fivemEvents, feeds, tebex, serverLinks, invites, roleClaims, botMessages, leaderboards, cityLife, quests, retention };
	// FiveM telemetry (bl_telemetry): every process works on the database itself, the API takes the batches
	core.telemetry = createTelemetry({ db, settings, logs, audit, config, logger, fetchImpl, notifications: () => core.notifications, usedPct: () => core.storage.usedPct() });
	for (const name of BOT_SERVICES) core[name] = shared(name, core[name]);
	core.remoteAudit = remoteAudit;

	// Panel notification center: other features call core.notifications.push({ permission, title, body, url, guildId })
	core.notifications = createNotifications({ db });
	core.notifications.registerType('invite_contest', { label: 'Concours d’invitations terminés', permission: 'invites.manage' });
	core.notifications.registerType('leaderboard', { label: 'Classements terminés, lots à remettre', permission: 'leaderboards.manage' });
	core.notifications.registerType('stream_down', { label: 'Plateforme de stream qui ne répond plus', permission: 'notifications.manage' });
	core.notifications.registerType('role_claim', { label: 'Demandes de rôle à traiter', permission: 'roleclaims.review' });
	attachNotificationSources({ notifications: core.notifications, audit, tickets, network, executor, logger });
	// Public page (no login); the maintenance block shows only when a fivemEvents service exists
	core.publicPage = createPublicPage({ settings, audit, network, ranks, executor, fivem: core.fivem, rpEvents, recruitment, logger, maintenance: () => core.fivemEvents?.publicState?.() ?? null });
	logs.registerCategory('publicpage', 'Page publique (réglages)', auditTypes().publicpage);
	// Watch of the database storage (status page): quota, growth, alerts before it is full, compaction
	core.notifications.registerType('storage_alert', { label: 'Base de données presque pleine', permission: 'status.view' });
	core.storage = createStorage({
		db, settings, cache, config, audit, logs, logger, archives: core.telemetry.archives,
		notify: n => core.notifications.push(n).catch(error => logger.warn('Notification failed:', error?.message)),
	});

	// What the services load from the database before working (open tickets, raids in progress…).
	// `worker`: the process running the Discord bot also repairs what a restart cut (announcements being sent…).
	core.init = async ({ worker = false } = {}) => {
		if (!remote) for (const service of [tickets, antiraid, fivemEvents, formChats]) await service.init();
		if (worker) for (const service of [templates, announcements]) await service.recover();
	};
	return core;
}
