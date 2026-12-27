import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import fastifyCompress from '@fastify/compress';
import zlib from 'node:zlib';
import { getTlsOptions, ensureSelfSigned } from './tls.js';
import { SECURITY_HEADERS } from './headers.js';
import { errorHandler, sendError } from './errors.js';
import { registerGuard, isApiRoute } from './guard.js';
import { registerAuthRoutes } from './auth.js';
import { registerPanelRoutes } from './routes/panel.js';
import { registerSystemRoutes } from './routes/system.js';
import { registerStatusRoutes } from './routes/status.js';
import { registerSanctionRoutes } from './routes/sanctions.js';
import { registerEventRoutes } from './routes/events.js';
import { registerAutomodRoutes } from './routes/automod.js';
import { registerMemberRoutes } from './routes/members.js';
import { registerTicketRoutes } from './routes/tickets.js';
import { registerPermissionRoutes } from './routes/permissions.js';
import { registerAnnouncementRoutes } from './routes/announcements.js';
import { registerOnboardingRoutes } from './routes/onboarding.js';
import { registerAntiraidRoutes } from './routes/antiraid.js';
import { registerAntinukeRoutes } from './routes/antinuke.js';
import { registerStatsRoutes } from './routes/stats.js';
import { registerVoiceRoutes } from './routes/voice.js';
import { registerMessageRoutes } from './routes/messages.js';
import { registerServerLinkRoutes } from './routes/serverLinks.js';
import { registerInviteRoutes } from './routes/invites.js';
import { registerRoleClaimRoutes } from './routes/roleClaims.js';
import { registerLeaderboardRoutes } from './routes/leaderboards.js';
import { registerCityLifeRoutes } from './routes/cityLife.js';
import { registerQuestRoutes } from './routes/quests.js';
import { registerRetentionRoutes } from './routes/retention.js';
import { registerPollRoutes } from './routes/polls.js';
import { registerGiveawayRoutes } from './routes/giveaways.js';
import { registerFeedbackRoutes } from './routes/feedback.js';
import { registerStaffRoutes } from './routes/staff.js';
import { registerTakeoverRoutes } from './routes/takeovers.js';
import { registerStreamHookRoutes, registerStreamRoutes } from './routes/streams.js';
import { registerFeedRoutes } from './routes/feeds.js';
import { registerFivemRoutes } from './routes/fivem.js';
import { registerFivemEventRoutes } from './routes/fivemEvents.js';
import { registerDmRoutes } from './routes/dms.js';
import { registerTemplateRoutes } from './routes/templates.js';
import { registerCustomCommandRoutes } from './routes/customCommands.js';
import { registerBackupRoutes } from './routes/backups.js';
import { registerStaffActivityRoutes } from './routes/staffActivity.js';
import { registerRpEventRoutes } from './routes/rpEvents.js';
import { registerMusicRoutes, registerPlaylistRoutes } from './routes/music.js';
import { registerChannelRoutes } from './routes/channels.js';
import { registerModerationToolRoutes } from './routes/moderationTools.js';
import { registerMeetingRoutes } from './routes/meetings.js';
import { registerFivemDataRoutes } from './routes/fivemData.js';
import { registerMediaRoutes } from './routes/media.js';
import { registerTebexRoutes } from './routes/tebex.js';
import { registerApiRoutes } from './routes/api.js';
import { registerPublicPageRoutes } from './routes/publicPage.js';
import { registerNotificationRoutes } from './routes/notifications.js';
import { registerTelemetryRoutes, registerTelemetryIngestRoutes } from './routes/telemetry.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_STATIC_DIR = path.resolve(__dirname, '..', '..', 'web', 'dist');


// TRUST_PROXY: "true", a hop count, or addresses/ranges separated by commas
export function trustProxyOf(value) {
	if (!value || value === 'false') return false;
	if (value === 'true') return true;
	if (/^\d+$/.test(value)) return Number(value);
	return value.split(',').map(v => v.trim()).filter(Boolean);
}

export async function createWebServer({ config, core, runtime, consoleLog, versions, logger, fetchImpl = fetch, staticDir = DEFAULT_STATIC_DIR, tls, onRoutes }) {
	const https = tls === undefined ? await getTlsOptions(config, logger) : tls;
	const app = Fastify({
		https: https ?? undefined,
		logger: false,
		// Behind the front (split deployment) or another reverse proxy: the client address comes from X-Forwarded-For
		trustProxy: trustProxyOf(config.TRUST_PROXY),
		bodyLimit: 256 * 1024,
	});

	app.setErrorHandler(errorHandler(logger));
	app.addHook('onSend', async (request, reply) => {
		reply.headers(SECURITY_HEADERS);
		if (isApiRoute(request)) {
			reply.header('Cache-Control', 'no-store');
			// HTML documents of the API (ticket transcripts, channel archives) hold text written by members:
			// sandboxed (opaque origin) so that nothing in them could ever act with the panel session
			if (String(reply.getHeader('content-type') ?? '').startsWith('text/html')) {
				reply.header('Content-Security-Policy', `${SECURITY_HEADERS['Content-Security-Policy']}; sandbox allow-popups allow-popups-to-escape-sandbox`);
			}
		}
	});

	await app.register(cookie);
	await app.register(rateLimit, { global: false });
	// 1 MB: the pieces of video of a live screen view (/v1/screen/:id/publish); the other sockets only receive pings
	await app.register(websocket, { options: { maxPayload: 1024 * 1024 } });
	// API answers compressed (fast brotli level: they are made per request); the panel's built files are compressed
	// once at build time (preCompressed below)
	await app.register(fastifyCompress, {
		global: true,
		threshold: 1024,
		encodings: ['br', 'gzip'],
		brotliOptions: { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } },
		zlibOptions: { level: 6 },
	});
	const routes = registerGuard(app, core);

	registerAuthRoutes(app, { config, core, fetchImpl });
	registerPanelRoutes(app, { core, runtime });
	registerSystemRoutes(app, { core, runtime, consoleLog, versions });
	registerStatusRoutes(app, { core, runtime, fetchImpl, logger });
	registerSanctionRoutes(app, { core });
	registerEventRoutes(app, { core });
	registerAutomodRoutes(app, { core });
	registerMemberRoutes(app, { core });
	registerTicketRoutes(app, { core });
	registerPermissionRoutes(app, { core });
	registerAnnouncementRoutes(app, { core });
	registerOnboardingRoutes(app, { core });
	registerAntiraidRoutes(app, { core });
	registerAntinukeRoutes(app, { core });
	registerStatsRoutes(app, { core });
	registerVoiceRoutes(app, { core });
	registerMessageRoutes(app, { core });
	registerServerLinkRoutes(app, { core });
	registerInviteRoutes(app, { core });
	registerRoleClaimRoutes(app, { core });
	registerLeaderboardRoutes(app, { core });
	registerCityLifeRoutes(app, { core });
	registerQuestRoutes(app, { core });
	registerRetentionRoutes(app, { core });
	registerPollRoutes(app, { core });
	registerGiveawayRoutes(app, { core });
	registerFeedbackRoutes(app, { core });
	registerStaffRoutes(app, { core });
	registerTakeoverRoutes(app, { core });
	registerStreamRoutes(app, { core });
	registerStreamHookRoutes(app, { core });
	registerFeedRoutes(app, { core });
	registerFivemRoutes(app, { core });
	registerFivemEventRoutes(app, { core });
	registerDmRoutes(app, { core });
	registerTemplateRoutes(app, { core });
	registerCustomCommandRoutes(app, { core });
	registerBackupRoutes(app, { core });
	registerStaffActivityRoutes(app, { core });
	registerRpEventRoutes(app, { core });
	registerMusicRoutes(app, { core });
	registerPlaylistRoutes(app, { core });
	registerChannelRoutes(app, { core });
	registerModerationToolRoutes(app, { core });
	registerMeetingRoutes(app, { core });
	registerFivemDataRoutes(app, { core });
	registerMediaRoutes(app, { config, fetchImpl, logger });
	registerTebexRoutes(app, { core });
	registerPublicPageRoutes(app, { core });
	registerNotificationRoutes(app, { core });
	registerTelemetryRoutes(app, { core });
	// bl_telemetry (FiveM resource): /v1/batch, /v1/commands, own token
	registerTelemetryIngestRoutes(app, { core, logger });
	registerApiRoutes(app, { core, runtime, routes });
	onRoutes?.(routes);

	// Split deployment: the front serves the panel's files (SERVE_PANEL=false), the API only answers /api
	const hasPanel = config.SERVE_PANEL !== false && fs.existsSync(path.join(staticDir, 'index.html'));
	const sendPanel = (reply) => {
		if (config.SERVE_PANEL === false) return reply.code(404).type('text/plain').send(`This is the API of the panel. Open the panel at ${config.WEB_PUBLIC_URL}`);
		if (!hasPanel) return reply.type('text/plain').send('Panel not built: run "npm run build" in web/ (or use a release).');
		return reply.type('text/html').header('Cache-Control', 'no-cache').sendFile('index.html');
	};
	if (hasPanel) {
		await app.register(fastifyStatic, {
			root: staticDir,
			index: false,
			// .br / .gz written next to each built file (see web/vite.config.ts)
			preCompressed: true,
			// Built files carry a hash in their name: cached for good; the app page always fresh
			setHeaders(reply, file) {
				reply.header('Cache-Control', /[\\/]assets[\\/]/.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache');
			},
		});
	}
	// "/" is a directory for @fastify/static, which refuses it (403) when index is off: serve the app explicitly
	app.get('/', (request, reply) => sendPanel(reply));
	// The public page (no login) is part of the React app, but only exists while it is switched on
	app.get('/public', async (request, reply) => {
		if (!await core.publicPage.enabled()) return reply.code(404).type('text/plain; charset=utf-8').send('Page introuvable.');
		return sendPanel(reply);
	});

	// Unknown /api routes answer JSON, missing build files a real 404; everything else is the React app
	app.setNotFoundHandler((request, reply) => {
		if (isApiRoute(request)) return sendError(reply, 404, 'NOT_FOUND', 'Route d’API inconnue.');
		if (request.url.startsWith('/assets/')) return reply.code(404).type('text/plain').send('Not found');
		return sendPanel(reply);
	});

	// The self-signed certificate lives 397 days: renew it in place, without restarting the bot
	let renewTimer = null;
	if (https && config.WEB_MODE === 'https-selfsigned') {
		renewTimer = setInterval(async () => {
			try {
				const { cert, key, renewed } = await ensureSelfSigned(config, logger);
				if (renewed) {
					app.server.setSecureContext({ cert, key });
					logger.warn('Panel certificate renewed: browsers will show the warning once more.');
				}
			}
			catch (error) {
				logger.error('Certificate renewal failed:', error);
			}
		}, 24 * 3600_000);
		renewTimer.unref();
	}

	return {
		app,
		async listen() {
			await app.listen({ port: config.WEB_PORT, host: '0.0.0.0' });
			logger.info(`Panel listening on port ${config.WEB_PORT} (${config.WEB_MODE}) → ${config.WEB_PUBLIC_URL}`);
		},
		close: () => {
			clearInterval(renewTimer);
			return app.close();
		},
	};
}
