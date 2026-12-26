import { MessageFlags } from 'discord.js';
import { heldPayload, pendingPayload, roleRefusalModal, roleRequestModal } from '../roleClaimsUi.js';

// customId: rr:pick:<panelId> (menu) · rr:get|drop:<panelId>:<roleId> · rr:form:<panelId>:<roleId> (modal)
//           rr:cancel:<claimId> · rr:ok|no:<claimId> (staff) · rr:noform:<claimId> (modal of the refusal)
// Errors go up to interactionCreate.js, which tells the member
export const prefix = 'rr';

const Ephemeral = MessageFlags.Ephemeral;

async function choose(interaction, panelId, roleId) {
	const { roleClaims } = interaction.client.core;
	const target = { panelId, guildId: interaction.guildId, userId: interaction.user.id, roleId };
	const step = await roleClaims.prepare(target);
	if (step.kind === 'form') return interaction.showModal(roleRequestModal({ panelId, roleId, ...step }));
	if (step.kind === 'held') return interaction.reply({ ...heldPayload({ panelId, roleId, removable: step.removable }), flags: Ephemeral });
	if (step.kind === 'pending') return interaction.reply({ ...pendingPayload(step.claimId), flags: Ephemeral });
	await interaction.deferReply({ flags: Ephemeral });
	const { days } = await roleClaims.take(target);
	return interaction.editReply({ content: `C’est fait : tu as le rôle <@&${roleId}>${days ? ` pour ${days} jour${days > 1 ? 's' : ''}` : ''}.`, allowedMentions: { parse: [] } });
}

export async function execute(interaction) {
	const [, action, rawId, roleId] = interaction.customId.split(':');
	const id = Number(rawId);
	const { roleClaims } = interaction.client.core;
	const reviewer = () => ({
		userId: interaction.user.id,
		guildId: interaction.guildId,
		roleIds: interaction.member?.roles?.cache ? [...interaction.member.roles.cache.keys()] : interaction.member?.roles ?? [],
	});

	switch (action) {
	case 'pick':
		try {
			return await choose(interaction, id, interaction.values[0]);
		}
		finally {
			// The menu keeps the choice selected, and picking the same role again would then do nothing: it is reset
			interaction.message.edit({ components: interaction.message.components }).catch(() => null);
		}
	case 'get':
		return choose(interaction, id, roleId);
	case 'drop':
		await interaction.deferUpdate();
		await roleClaims.drop({ panelId: id, guildId: interaction.guildId, userId: interaction.user.id, roleId });
		return interaction.editReply({ content: 'Rôle retiré.', components: [] });
	case 'cancel':
		await interaction.deferUpdate();
		await roleClaims.cancel(interaction.user.id, id);
		return interaction.editReply({ content: 'Demande annulée.', components: [] });
	case 'form': {
		await interaction.deferReply({ flags: Ephemeral });
		const answers = Array.from({ length: 5 }, (_, i) => (interaction.fields.fields.has(`q${i}`) ? interaction.fields.getTextInputValue(`q${i}`) : ''));
		await roleClaims.submit({ panelId: id, guildId: interaction.guildId, userId: interaction.user.id, roleId, answers });
		return interaction.editReply('Demande envoyée : le staff te répondra en message privé.');
	}
	case 'no':
		// The modal opens only for those allowed to decide
		await roleClaims.assertCanReviewByButton(reviewer(), id);
		return interaction.showModal(roleRefusalModal(id));
	case 'ok':
	case 'noform': {
		await interaction.deferReply({ flags: Ephemeral });
		const reason = action === 'noform' ? interaction.fields.getTextInputValue('reason') ?? '' : '';
		const claim = await roleClaims.reviewByButton(reviewer(), id, action === 'ok', reason);
		return interaction.editReply(claim.status === 'approved' ? 'Demande acceptée, le rôle est donné.' : 'Demande refusée, la personne est prévenue.');
	}
	}
}
