-- Nobody is ignored by the automod unless it is ticked again on a rank (asked by the owner of the network)
DELETE FROM rank_permissions WHERE permission = 'automod.bypass';
