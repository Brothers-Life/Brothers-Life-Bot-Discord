-- A rank that has every permission, those of future versions included. Its own list is kept for the day the option goes off.
ALTER TABLE ranks ADD COLUMN IF NOT EXISTS all_permissions BIGINT NOT NULL DEFAULT 0;
-- The rank made for this on the network (asked by its owner)
UPDATE ranks SET all_permissions = 1 WHERE name = 'Full・Access';
