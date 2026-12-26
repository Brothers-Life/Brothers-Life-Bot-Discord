import { networkTargets, resolveNames } from './helpers.js';
import { PERIODS } from '../../core/retention.js';

// What becomes of the people who arrive on the servers
export function registerRetentionRoutes(app, { core }) {
	const { retention, executor } = core;

	app.get('/api/retention', {
		config: { permission: 'stats.view' },
		schema: { querystring: { type: 'object', properties: { guildId: { type: 'string', pattern: '^(\\d{17,20}|all)$' }, days: { type: 'integer', enum: PERIODS } } } },
	}, async (request) => {
		const [report, guilds] = await Promise.all([retention.report(request.query), networkTargets(core)]);
		const names = await resolveNames(executor, report.quiet.map(p => p.userId));
		return { ...report, guilds, quiet: report.quiet.map(p => ({ ...p, user: names.get(p.userId) ?? null })) };
	});
}
