-- Big tables (tens of millions of perf rows): the pool's 60 s limit would make this migration fail and the
-- process restart in a loop. Only for this transaction.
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
INSERT INTO tel_player_latest (citizenid, ts, name, job, job_grade, gang, cash, bank, crypto, online)
	SELECT DISTINCT ON (citizenid) citizenid, ts, name, job, job_grade, gang, cash, bank, crypto, COALESCE(online, false)
	FROM tel_player_snapshots ORDER BY citizenid, ts DESC
	ON CONFLICT DO NOTHING;
CREATE INDEX IF NOT EXISTS idx_tel_player_latest_wealth ON tel_player_latest ((COALESCE(cash, 0) + COALESCE(bank, 0)) DESC);

-- The purge deletes by date alone: without this index it read the whole table and hit the statement timeout
CREATE INDEX IF NOT EXISTS idx_tel_perf_metrics_ts ON tel_perf_metrics (ts);
