import { Events } from 'discord.js';
import { memberJoined } from '../eventLog.js';
import { memberFacts } from '../memberFacts.js';
import logger from '../../utils/logger.js';

export const name = Events.GuildMemberAdd;
// The used invite can only be found once (the counters are refreshed): the log and the welcome share it
export async function execute(member) {
	const { antiraid, onboarding, invites } = member.client.core;
	const facts = memberFacts(member);
	const invite = await memberJoined(member);
	await invites.recordJoin({ guildId: member.guild.id, userId: member.id, code: invite?.code ?? null, inviterId: invite?.inviterId ?? null, bot: facts.bot, vanity: Boolean(invite?.vanity) })
		.catch(error => logger.warn(`Invitation of ${member.id} not recorded:`, error.message));
	// A raid or a too recent account may remove the member: no welcome then
	const { blocked } = await antiraid.handleJoin(member.guild.id, facts);
	if (!blocked) await onboarding.memberJoined(member.guild.id, facts, { inviterId: invite?.inviterId ?? null });
}
