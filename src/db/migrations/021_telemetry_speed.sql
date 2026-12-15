-- The first fill reads every snapshot: the pool's 60 s limit could make this migration fail and the process
-- restart in a loop. Only for this transaction. (No index on the big perf table here: building it needs disk
-- space the database may not have; its purge goes through the (metric, ts) index instead.)
SET LOCAL statement_timeout = 0;

-- Last reading of each character, kept up to date when a player_snapshot arrives: the views read it instead of
-- looking for the newest of millions of snapshots (DISTINCT ON over the whole table, tens of seconds).
CREATE TABLE IF NOT EXISTS tel_player_latest (
	citizenid TEXT PRIMARY KEY,
	ts TIMESTAMPTZ NOT NULL,
	name TEXT,
	job TEXT,
	job_grade INT,
	gang TEXT,
	cash BIGINT,
	bank BIGINT,
	crypto NUMERIC,
	online BOOLEAN DEFAULT false
);
-- Filled by walking the (citizenid, ts DESC) index one character at a time: no sort, so no temporary file on a
-- database disk that may be nearly full (a DISTINCT ON over all the snapshots failed with "No space left")
WITH RECURSIVE c AS (
	(SELECT citizenid FROM tel_player_snapshots ORDER BY citizenid LIMIT 1)
	UNION ALL
	SELECT (SELECT s.citizenid FROM tel_player_snapshots s WHERE s.citizenid > c.citizenid ORDER BY s.citizenid LIMIT 1)
	FROM c WHERE c.citizenid IS NOT NULL
)
INSERT INTO tel_player_latest (citizenid, ts, name, job, job_grade, gang, cash, bank, crypto, online)
	SELECT l.citizenid, l.ts, l.name, l.job, l.job_grade, l.gang, l.cash, l.bank, l.crypto, COALESCE(l.online, false)
	FROM c CROSS JOIN LATERAL (
		SELECT * FROM tel_player_snapshots s WHERE s.citizenid = c.citizenid ORDER BY s.ts DESC LIMIT 1
	) l
	WHERE c.citizenid IS NOT NULL
	ON CONFLICT DO NOTHING;
CREATE INDEX IF NOT EXISTS idx_tel_player_latest_wealth ON tel_player_latest ((COALESCE(cash, 0) + COALESCE(bank, 0)) DESC);

