// Bot process of a split deployment: the Discord connection, the periodic tasks and the services holding live
// state (music, tickets, raids…). It dials the API (API_URL, INTERNAL_TOKEN) and keeps a websocket open: no port
// to open on the bot.
// During an update two of them run together (docs/architecture.md, « Mises à jour sans coupure »): the new one connects to
// Discord and waits, the old one hands over when it is asked to stop.
import http from 'node:http';
import { pkg, consoleLog, ipc, isShuttingDown, logger, onShutdown, every, run, settleTasks, shutdown } from './app/process.js';
import { migrationBackupDir } from './db/dump.js';
import config from './utils/config.js';
import { scheduleLogCleanup } from './utils/logger.js';
import { startupChecks } from './utils/startupChecks.js';
import { openDb, databaseOptions } from './db/index.js';
import { schemaVersion } from './db/migrate.js';
import { createCore } from './core/context.js';
import { createVersionService } from './core/versions.js';
import { createBot } from './bot/client.js';
import { setPanelUrl } from './bot/musicUi.js';
import { createBotLink } from './bot/link.js';
import { createRuntime } from './runtime.js';
import { createLeader, saveHandover, takeHandover } from './app/leader.js';
import { startTasks, startUpdateCheck } from './app/tasks.js';

// How long the events and tasks in progress may take to finish before the other bot takes over
const SETTLE_MS = 2000;

// PORT (given by hosts running the bot as a web service): open once ready to take over. That is what tells the host to
// stop the previous copy. Says nothing but "ok".
async function openPort(port) {
	const server = http.createServer((req, res) => res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok'));
	await new Promise((resolve, reject) => server.once('error', reject).listen(port, '0.0.0.0', resolve));
	onShutdown(() => {
		server.close();
		server.closeAllConnections();
	});
}

run(async () => {
	logger.info(`Brothers Life bot v${pkg.version} (${config.ENV}) — bot process`);
	if (!await startupChecks(config, { role: 'bot' })) {
		await shutdown(1);
		return;
	}
	scheduleLogCleanup();

	const db = await openDb(databaseOptions(config), { backupDir: migrationBackupDir(config.DATA_DIR, { supervised: ipc.supervised }), appVersion: pkg.version, logger });
	onShutdown(() => db.close());
	if (db.migration.from !== db.migration.to) {
		logger.info(`Database migrated from schema v${db.migration.from} to v${db.migration.to}`);
	}

	const bot = createBot({ dataDir: config.DATA_DIR, standby: true });
	setPanelUrl(config.WEB_PUBLIC_URL);
	const core = createCore({ db, config, executor: bot.executor, logger });
	const versions = createVersionService({
		config,
		settings: core.settings,
		audit: core.audit,
		appVersion: pkg.version,
		dbSchemaVersion: () => schemaVersion(db),
	});
	const runtime = createRuntime({ ipc, logger, appVersion: pkg.version, shutdown });

	await bot.attachCore(core);
	onShutdown(() => bot.destroy());
	onShutdown(() => core.fivemData.close());
	onShutdown(() => core.cache.close());

	// Connected, servers and members in cache, but silent: the other bot (if any) still does everything
	await bot.connect(config.TOKEN);
	const mainId = await core.network.getMainId();
	await bot.client.guilds.cache.get(mainId)?.members.fetch().catch(() => null);
	if (Number(process.env.PORT)) await openPort(Number(process.env.PORT));

	const leader = createLeader({ options: databaseOptions(config), logger, onLost: () => shutdown(1) });
	let timers = [];
	let active = false;
	// Registered last, so done first: hand over, then close everything at leisure
	const handOver = async () => {
		const handled = bot.gate.close();
		timers.forEach(clearInterval);
		if (active) {
			await Promise.all([bot.gate.settle(SETTLE_MS), settleTasks(SETTLE_MS)]);
			await Promise.allSettled([core.stats.flush(), core.logs.flush()]);
			const music = core.music.handover();
			bot.executor.music.destroyAll();
			await saveHandover(db, { handled, music }).catch(error => logger.warn('Handover not saved:', error.message));
		}
		await leader.release();
		if (active) logger.info('Handed over.');
	};
	onShutdown(handOver);
	if ((await leader.acquire()).closed) return;

	const tookOverAt = Date.now();
	const handover = await takeHandover(db).catch(() => null);
	await core.init({ worker: true });
	active = true;
	const activated = bot.activate({ handled: handover?.handled ?? null });
	logger.success(`Active ${Date.now() - tookOverAt} ms after the previous bot stopped.`);

	const link = createBotLink({ config, core, executor: bot.executor, runtime, consoleLog, logger });
	link.start();
	onShutdown(() => link.close());
	if (handover?.music?.length) core.music.resume(handover.music).catch(error => logger.warn('Music not resumed:', error.message));
	await activated;
	link.pushSnapshot();
	bot.client.on('guildCreate', () => link.pushSnapshot());
	bot.client.on('guildDelete', () => link.pushSnapshot());
	await core.audit.record({ actorId: 'system', source: 'system', action: 'system.start', details: { version: `v${pkg.version}`, process: 'bot', supervised: ipc.supervised } });

	if (isShuttingDown()) return;
	timers = [...startTasks({ core, every }), ...startUpdateCheck({ config, versions, logger })];
	core.network.activeIds().then(ids => bot.executor.loadMembers(ids)).catch(error => logger.warn('Member lists not loaded:', error.message));

	ipc.send({ type: 'ready', version: `v${pkg.version}`, schemaVersion: await schemaVersion(db) });
	logger.success('Bot ready.');
});
