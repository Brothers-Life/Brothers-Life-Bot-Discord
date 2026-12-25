// One active bot at a time. During an update two bot processes run together: both are connected to Discord, only the
// one holding this PostgreSQL lock acts. The lock belongs to a database session: a process that dies loses it at once
// and the one waiting takes over.
import crypto from 'node:crypto';
import pg from 'pg';

const LOCK = 'brl_bot_leader';
const HANDOVER_KEY = 'bot.handover';
// What the previous bot left is only worth something right after it stopped
const HANDOVER_MAX_AGE_S = 60;
const RETRY_MS = 1000;
// How often a waiting bot asks for the lock. Asked again and again rather than waited for in one query
// (pg_advisory_lock): a query lasting hours keeps VACUUM from cleaning any table and blocks CREATE INDEX CONCURRENTLY.
const POLL_MS = 250;
// A cut network leaves this side believing it still holds the lock: asked regularly, shorter than PostgreSQL's own delay
const HEARTBEAT_MS = 8000;

export function createLeader({ options, logger = console, onLost = () => undefined, lock = LOCK }) {
	const name = `brl-leader:${crypto.randomUUID()}`;
	let client = null;
	let held = false;
	let closed = false;
	const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

	async function connect() {
		const { connectionString, host, port, user, password, database } = options;
		const next = new pg.Client({ ...(connectionString ? { connectionString } : { host, port, user, password, database }), application_name: name, keepAlive: true, keepAliveInitialDelayMillis: 10_000, connectionTimeoutMillis: 15_000 });
		next.on('error', error => logger.warn('Leader connection:', error.message));
		await next.connect();
		// A dead machine is noticed by PostgreSQL in about 25 s instead of two hours
		await next.query('SET statement_timeout = 0; SET lock_timeout = 0; SET idle_session_timeout = 0; SET tcp_keepalives_idle = 10; SET tcp_keepalives_interval = 5; SET tcp_keepalives_count = 3; SET client_connection_check_interval = 1000');
		return next;
	}

	const tryLock = async c => (await c.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok', [lock])).rows[0].ok;

	function keep(c) {
		client = c;
		held = true;
		const beat = setInterval(() => {
			const late = setTimeout(() => c.connection.stream.destroy(), HEARTBEAT_MS);
			c.query('SELECT 1').catch(() => undefined).finally(() => clearTimeout(late));
		}, HEARTBEAT_MS * 2);
		beat.unref();
		c.once('end', () => {
			clearInterval(beat);
			if (client !== c || closed || !held) return;
			held = false;
			recover().catch(error => logger.error('Leader lock:', error));
		});
	}

	// The session was cut (database restarted, network): take the lock back, unless another bot has it by now
	async function recover() {
		logger.warn('Leader lock lost with its database connection, taking it back…');
		while (!closed) {
			let c = null;
			try {
				c = await connect();
				// Our own cut session may still hold it on the server
				await c.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1 AND pid <> pg_backend_pid()', [name]);
				await pause(200);
				// A session of a bot that gave up may hold it for a second: only a lasting refusal means another bot
				let ok = await tryLock(c);
				for (let i = 0; i < 6 && !ok; i++) {
					await pause(500);
					ok = await tryLock(c);
				}
				if (ok) {
					if (closed) return void await c.end();
					keep(c);
					logger.info('Leader lock taken back.');
					return;
				}
				await c.end();
				logger.warn('Another bot took over: this one stops.');
				onLost();
				return;
			}
			catch (error) {
				await c?.end().catch(() => undefined);
				logger.warn('Leader lock not taken back yet:', error.message);
				await pause(RETRY_MS);
			}
		}
	}

	return {
		get held() {
			return held;
		},
		// Resolves once this process is the active one: { waited } tells whether another bot was active.
		// { waited: false, closed: true } when closed meanwhile.
		async acquire() {
			let waited = false;
			while (!closed) {
				let c = null;
				try {
					c = await connect();
					if (closed) {
						await c.end();
						break;
					}
					client = c;
					if (!await tryLock(c)) {
						if (!waited) logger.info('Another bot is active: ready to take over.');
						waited = true;
						for (let ok = false; !ok && !closed;) {
							await pause(POLL_MS);
							ok = await tryLock(c);
						}
					}
					if (closed) break;
					keep(c);
					return { waited, closed: false };
				}
				catch (error) {
					await c?.end().catch(() => undefined);
					if (closed) break;
					logger.warn('Leader lock:', error.message);
					await pause(RETRY_MS);
				}
			}
			return { waited, closed: true };
		},
		// Gives the lock to the bot waiting for it
		async release() {
			closed = true;
			held = false;
			const c = client;
			client = null;
			// A session that does not answer any more is not waited for
			await Promise.race([c?.end().catch(() => undefined), pause(1000)]);
		},
	};
}

// State left by the stopping bot for the next one (events already handled, music playing). Ages are measured
// with the clock of the database: the two bots may be on different machines.
export async function saveHandover(db, data) {
	await db.raw(`INSERT INTO settings (key, value) VALUES ($1, jsonb_build_object('at', extract(epoch FROM clock_timestamp()), 'data', $2::jsonb)::text)
		ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [HANDOVER_KEY, JSON.stringify(data)]);
}

export async function takeHandover(db) {
	const row = (await db.raw('DELETE FROM settings WHERE key = $1 RETURNING value, extract(epoch FROM clock_timestamp()) - (value::jsonb->>\'at\')::numeric AS age', [HANDOVER_KEY])).rows[0];
	return row && Number(row.age) < HANDOVER_MAX_AGE_S ? JSON.parse(row.value).data : null;
}
