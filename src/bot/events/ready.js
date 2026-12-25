import { Events } from 'discord.js';
import logger from '../../utils/logger.js';
import { cacheGuildInvites } from '../invites.js';
import { syncCommands } from '../syncCommands.js';
import { syncCustomCommands } from '../customCommands.js';

export const name = Events.ClientReady;
export const once = true;

// Unknown Guild, Missing Access
const LEFT_CODES = new Set([10004, 50001]);
// Servers wrongly noted as left by the shard mode (2026-12-25 01:35 UTC), put back once
const REPAIR_KEY = 'network.shardRepair';
const SHARDS_AT = Date.UTC(2026, 11, 25, 1, 35);

// Syncs the servers table with the servers the bot is really in
export async function execute(client) {
	const { network } = client.core;
	logger.info(`Ready! Logged in as ${client.user.tag}`);

	for (const guild of client.guilds.cache.values()) {
		await network.upsertSeen({ id: guild.id, name: guild.name, icon: guild.iconURL({ size: 64 }) });
	}
	for (const guild of await network.list()) {
		if (!guild.botPresent || client.guilds.cache.has(guild.id)) continue;
		// Asked to Discord first: a server missing from this connection (outage, shard) has not been left
		const left = await client.guilds.fetch({ guild: guild.id, force: true }).then(() => false, error => LEFT_CODES.has(error.code));
		if (left) await network.markLeft(guild.id);
		else logger.warn(`Server ${guild.name} missing from the connection, but the bot is still in it.`);
	}
	if (!await client.core.settings.get(REPAIR_KEY)) {
		const restored = await network.restoreLeftSince(SHARDS_AT);
		await client.core.settings.set(REPAIR_KEY, { at: Date.now(), restored });
		if (restored) logger.success(`${restored} server(s) put back in the network.`);
	}

	// Member roles of the main server decide everyone's ranks: keep them all in cache
	const mainId = await network.getMainId();
	if (mainId && client.guilds.cache.has(mainId)) {
		try {
			// Usually loaded while waiting to take over: Discord refuses a second full list within 30 s
			const guild = client.guilds.cache.get(mainId);
			if (guild.members.cache.size < guild.memberCount) await guild.members.fetch();
			logger.info(`Main server members cached (${guild.members.cache.size})`);
		}
		catch (error) {
			logger.warn('Unable to fetch the members of the main server:', error);
		}
	}

	// Invite counters, to know which invite each new member used
	for (const guildId of await network.activeIds()) {
		const guild = client.guilds.cache.get(guildId);
		if (guild) await cacheGuildInvites(guild);
	}

	const pending = (await network.list()).filter(g => g.status === 'pending' && g.botPresent);
	if (!mainId) logger.warn('No main server yet: log in to the panel with OWNER_ID to choose it.');
	if (pending.length) logger.info(`${pending.length} server(s) waiting to be added to the network from the panel.`);

	// People already in voice when the bot starts
	const states = [];
	for (const guildId of await network.activeIds()) {
		const guild = client.guilds.cache.get(guildId);
		for (const state of guild?.voiceStates.cache.values() ?? []) {
			if (state.channelId) states.push({ guildId, userId: state.id, channelId: state.channelId, bot: Boolean(state.member?.user?.bot), afk: state.channelId === guild.afkChannelId });
		}
	}
	await client.core.stats.seedVoice(states);
	await client.core.voiceRooms.cleanup().catch(error => logger.warn('Voice rooms cleanup failed:', error.message));

	const builtinChanged = await syncCommands(client, client.core);
	// On the dev server the bot's own commands and the custom ones share one list: a new built-in list means sending both again
	if (builtinChanged && client.core.config.DEV_GUILD_ID) await client.core.settings.set(`commands.custom.${client.core.config.DEV_GUILD_ID}`, null);
	await syncCustomCommands(client).catch(error => logger.warn('Custom commands sync failed:', error.message));
	// Again after each change in the panel (grouped), and now and then for servers that joined the network
	let customSync = null;
	client.core.customCommands.onChange(() => {
		clearTimeout(customSync);
		customSync = setTimeout(() => syncCustomCommands(client).catch(error => logger.warn('Custom commands sync failed:', error.message)), 2000);
	});
	setInterval(() => syncCustomCommands(client).catch(() => null), 10 * 60_000).unref();
}
