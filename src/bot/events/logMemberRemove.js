import { Events } from 'discord.js';
import { memberLeft } from '../eventLog.js';
import { memberFacts } from '../memberFacts.js';
import logger from '../../utils/logger.js';

export const name = Events.GuildMemberRemove;
export async function execute(member) {
	await memberLeft(member);
	await member.client.core.invites.recordLeave(member.guild.id, member.id).catch(error => logger.warn(`Departure of ${member.id} not recorded:`, error.message));
	await member.client.core.onboarding.memberLeft(member.guild.id, memberFacts(member));
}
