import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { ForbiddenError, NotFoundError, ValidationError } from '../errors.js';

// Live view of a player's game screen. The panel asks (an order picked up by bl_telemetry within seconds), the
// player's game records its own picture and sends it to the websocket /v1/screen/:id/publish with a key made
// for this viewing only; the API relays it to the viewer. Nothing goes from the player to the viewer directly
// (no address of anyone is exchanged) and no picture is stored.

export const SCREEN_MAX_SECONDS = 600;
// What the game is asked to send: 720p, 30 pictures per second
export const SCREEN_FORMAT = { fps: 30, width: 1280, bitrate: 1_800_000 };
// WebM video, with an Opus sound track or not (the sound is played only when the stream carries one)
const MIME = /^video\/webm(;\s*codecs="?(vp8|vp9|vp09[.\w]*|avc1[.\w]*|h264)(,\s*opus)?"?)?$/i;

const hash = key => createHash('sha256').update(String(key)).digest('hex');
const control = message => Buffer.from(JSON.stringify(message));

export function createScreen({ q, raw, bus }) {
	const one = async (text, values) => (await raw(text, values)).rows[0] ?? null;

	// Ends a viewing once; both ends are told (the game stops recording, the viewer sees why)
	async function end(id, reason) {
		const row = await one('UPDATE tel_screen_sessions SET status = \'ended\', ended_at = now(), reason = $2 WHERE id = $1 AND status <> \'ended\' RETURNING command_id', [String(id), String(reason ?? '').slice(0, 200)]);
		if (!row) return false;
		// An order the game has not picked up yet must not start a recording later
		if (row.command_id) await q('UPDATE tel_commands SET status = \'expired\' WHERE id = $1 AND status = \'pending\'', [row.command_id]);
		await bus.publish(`${id}:ctl`, control({ type: 'end', reason: String(reason ?? '') }));
		return true;
	}

	return {
		bus,
		end,

		// A viewing is prepared; nothing is asked to the game before the viewer listens (`ask`)
		async start({ citizenid, viewerId, viewerName = null }) {
			const cid = String(citizenid ?? '').trim().slice(0, 60);
			if (!cid) throw new ValidationError('Joueur inconnu.');
			const player = await one('SELECT name FROM tel_player_snapshots WHERE citizenid = $1 ORDER BY ts DESC LIMIT 1', [cid]);
			if (!player) throw new NotFoundError('Joueur inconnu.');
			// One viewing per player: a new one takes the place of the previous
			for (const old of (await raw('SELECT id FROM tel_screen_sessions WHERE citizenid = $1 AND status <> \'ended\'', [cid])).rows) {
				await end(old.id, 'Un autre membre du staff a ouvert l’écran de ce joueur.');
			}
			const id = randomBytes(12).toString('hex');
			await raw('INSERT INTO tel_screen_sessions (id, citizenid, player_name, viewer_id, viewer_name) VALUES ($1, $2, $3, $4, $5)',
				[id, cid, player.name ?? null, String(viewerId), viewerName ? String(viewerName).slice(0, 80) : null]);
			return { id, playerName: player.name ?? cid };
		},

		// The viewer listens: the order goes to the game, with the key its recording will show
		async ask(id, viewerId) {
			const key = randomBytes(24).toString('hex');
			const session = await one('UPDATE tel_screen_sessions SET status = \'asked\', key_hash = $3 WHERE id = $1 AND viewer_id = $2 AND status = \'pending\' RETURNING citizenid, viewer_name',
				[String(id), String(viewerId), hash(key)]);
			if (!session) throw new NotFoundError('Cette demande d’écran n’existe plus : relance-la.');
			const payload = { session: String(id), citizenid: session.citizenid, key, seconds: SCREEN_MAX_SECONDS, ...SCREEN_FORMAT };
			const command = await one('INSERT INTO tel_commands (type, payload, author) VALUES (\'screen\', $1, $2) RETURNING id', [JSON.stringify(payload), String(session.viewer_name ?? viewerId).slice(0, 80)]);
			await raw('UPDATE tel_screen_sessions SET command_id = $2 WHERE id = $1', [String(id), command.id]);
		},

		// What the game answered to the order: { status, result } ('failed' + why when the player is not there)
		async answer(id) {
			return await one('SELECT s.status AS session, c.status, c.result FROM tel_screen_sessions s LEFT JOIN tel_commands c ON c.id = s.command_id WHERE s.id = $1', [String(id)]);
		},

		// The game's recording shows its key: the viewing it belongs to, or null
		async publisher(id, key) {
			if (!/^[0-9a-f]{24}$/.test(String(id)) || !key) return null;
			const session = await one('SELECT id, key_hash, status FROM tel_screen_sessions WHERE id = $1', [String(id)]);
			if (!session?.key_hash || !['asked', 'live'].includes(session.status)) return null;
			const given = Buffer.from(hash(key));
			const known = Buffer.from(session.key_hash);
			return given.length === known.length && timingSafeEqual(given, known) ? { id: session.id } : null;
		},

		// First message of the recording: its format, told to the viewer's player
		async live(id, format) {
			const mime = String(format?.mime ?? '');
			if (!MIME.test(mime)) throw new ValidationError('Format vidéo refusé.');
			if (!await one('UPDATE tel_screen_sessions SET status = \'live\', started_at = COALESCE(started_at, now()) WHERE id = $1 AND status IN (\'asked\', \'live\') RETURNING id', [String(id)])) return false;
			await bus.publish(`${id}:ctl`, control({ type: 'live', mime, width: Number(format.width) || null, height: Number(format.height) || null }));
			return true;
		},

		async assertViewer(id, viewerId) {
			const session = await one('SELECT viewer_id, status FROM tel_screen_sessions WHERE id = $1', [String(id)]);
			if (!session || session.status === 'ended') throw new NotFoundError('Cette demande d’écran n’existe plus : relance-la.');
			if (session.viewer_id !== String(viewerId)) throw new ForbiddenError('Cet écran a été demandé par quelqu’un d’autre.');
		},

		// Viewings left open by a process that stopped; old rows
		async purge() {
			await q('UPDATE tel_screen_sessions SET status = \'ended\', ended_at = now(), reason = \'Interrompu.\' WHERE status <> \'ended\' AND ts < now() - make_interval(secs => $1)', [SCREEN_MAX_SECONDS + 120]);
			await q('DELETE FROM tel_screen_sessions WHERE ts < now() - interval \'90 days\'');
		},

		// Who watched whom, newest first
		async history() {
			const r = await q(`SELECT ts, citizenid, player_name, viewer_name AS "viewerName", status, started_at, ended_at, reason
				FROM tel_screen_sessions ORDER BY ts DESC LIMIT 100`);
			return { sessions: r.rows };
		},
	};
}
