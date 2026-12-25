-- Archives sent to the file host (src/core/telemetry/vault.js): the content leaves the database, the index stays
ALTER TABLE tel_archives ALTER COLUMN data DROP NOT NULL;
ALTER TABLE tel_archives ADD COLUMN IF NOT EXISTS remote_id TEXT;
ALTER TABLE tel_archives ADD COLUMN IF NOT EXISTS remote_url TEXT;
