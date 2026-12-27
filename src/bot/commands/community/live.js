import { InteractionContextType, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { AppError } from '../../../core/errors.js';
import { actorOf } from '../../moderation.js';
import { errorContent } from '../../userError.js';

const account = o => o.setName('compte').setDescription('Compte TikTok (par défaut : le tien)').setAutocomplete(true).setMaxLength(100);

// Open to everyone: a member only reaches the TikTok account linked to them in the panel
export const data = new SlashCommandBuilder()
	.setName('live')
	.setDescription('Annoncer ton live TikTok')
	.setContexts(InteractionContextType.Guild)
	.addSubcommand(s => s.setName('debut').setDescription('Je suis en live : le bot l’annonce')
		.addStringOption(o => o.setName('titre').setDescription('Titre du live').setMaxLength(200))
		.addStringOption(account))
	.addSubcommand(s => s.setName('fin').setDescription('Mon live est terminé')
		.addStringOption(account));

export async function autocomplete(interaction) {
	const typed = interaction.options.getFocused().toLowerCase();
	const list = await interaction.client.core.streams.accounts(await actorOf(interaction)).catch(() => []);
	await interaction.respond(list.filter(a => `${a.channel} ${a.name}`.toLowerCase().includes(typed)).slice(0, 25).map(a => ({ name: `${a.live ? '🔴 ' : ''}${a.name} (@${a.channel})`.slice(0, 100), value: a.channel })));
}

export async function execute(interaction) {
	const { streams } = interaction.client.core;
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	try {
		const actor = await actorOf(interaction);
		const channel = interaction.options.getString('compte');
		if (interaction.options.getSubcommand() === 'fin') {
			const done = await streams.endLive(actor, { channel });
			await interaction.editReply(`⚫ Live de **${done.name}** terminé.`);
			return;
		}
		const live = await streams.goLive(actor, { channel, title: interaction.options.getString('titre') ?? '' });
		await interaction.editReply(`🔴 Live de **${live.name}** annoncé. Quand c’est fini : \`/live fin\` (sinon il se ferme tout seul après ${live.hours} h).`);
	}
	catch (error) {
		if (!(error instanceof AppError)) throw error;
		await interaction.editReply(errorContent(error));
	}
}
