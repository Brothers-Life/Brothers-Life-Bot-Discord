-- A rank whose Discord roles are placed by hand: the staff sync still gives and removes them,
-- but never moves them in the list of roles of a server.
ALTER TABLE ranks ADD COLUMN IF NOT EXISTS free_order BIGINT NOT NULL DEFAULT 0;
