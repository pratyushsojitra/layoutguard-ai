import { randomUUID } from 'node:crypto';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import { createHash, timingSafeEqual } from 'node:crypto';
import express from 'express';
import type { Pool } from 'pg';
import { pinoHttp } from 'pino-http';
import type { ArtifactStore } from '@layoutguard/browser';
import type { AppEnv } from '@layoutguard/config';
import type { EmailSender } from './lib/mailer.js';
import { createLogger } from './lib/logger.js';
import { errorHandlerMiddleware, securityHeadersMiddleware } from './middleware/security.js';
import { PostgresTokenBucketLimiter, postgresRateLimitMiddleware } from './lib/rateLimit.js';
import { createAuthRouter } from './routes/auth.js';
import { createWorkspacesRouter } from './routes/workspaces.js';
import { createProjectsPagesRouter } from './routes/projectsPages.js';
import { createRunsIncidentsRouter } from './routes/runsIncidents.js';
import { createChannelsReportsRouter } from './routes/channelsReports.js';
import { createBillingRouter } from './routes/billing.js';

export interface AppDeps {
  env: AppEnv;
  dashboardPool: Pool;
  publicAuditPool: Pool;
  mailer: EmailSender;
  artifacts: ArtifactStore;
}

export function createApp(deps: AppDeps): express.Express {
  const { env, dashboardPool, publicAuditPool, mailer, artifacts } = deps;
  const app = express();
  const logger = createLogger(env.LOG_LEVEL);

  app.set('trust proxy', env.TRUSTED_PROXY_HOPS);
  app.disable('x-powered-by');
  app.use(
    pinoHttp({
      logger,
      genReqId: () => randomUUID(),
    }),
  );
  app.use(securityHeadersMiddleware(env));
  app.use(
    cors({
      origin: env.APP_ORIGIN,
      credentials: true,
    }),
  );
  app.use(
    express.json({
      limit: '100kb',
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
      },
    }),
  );
  app.use(cookieParser());

  app.get('/healthz', (_req, res) => {
    res.json({ ok: true, uptimeSeconds: Math.round(process.uptime()) });
  });

  app.get('/readyz', async (_req, res) => {
    const start = Date.now();
    await dashboardPool.query('SELECT 1');
    res.json({ ok: true, dbLatencyMs: Date.now() - start });
  });

  function timingSafeEqualSha256(a: string, b: string): boolean {
    const da = createHash('sha256').update(a, 'utf8').digest();
    const db = createHash('sha256').update(b, 'utf8').digest();
    return timingSafeEqual(da, db);
  }

  app.get('/metrics', async (req, res) => {
    if (env.METRICS_TOKEN) {
      const auth = req.header('authorization') ?? '';
      const prefix = 'Bearer ';
      if (!auth.startsWith(prefix) || !timingSafeEqualSha256(auth.slice(prefix.length), env.METRICS_TOKEN)) {
        res.status(401).json({ error: { code: 'unauthorized', message: 'Metrics bearer token required' } });
        return;
      }
    } else if (env.NODE_ENV === 'production') {
      res.status(404).end();
      return;
    }

    const mRes = await dashboardPool
      .query<{
        queue_depth: string;
        oldest_age_sec: number;
        dead_letter_total: string;
        pending_notifications: string;
        ai_calls_today: number;
        sum_ms: string;
        run_count: string;
        le_1000: string;
        le_5000: string;
        le_15000: string;
        le_60000: string;
      }>('SELECT * FROM app.get_system_metrics()')
      .catch(() => ({
        rows: [
          {
            queue_depth: '0',
            oldest_age_sec: 0,
            dead_letter_total: '0',
            pending_notifications: '0',
            ai_calls_today: 0,
            sum_ms: '0',
            run_count: '0',
            le_1000: '0',
            le_5000: '0',
            le_15000: '0',
            le_60000: '0',
          },
        ],
      }));

    const m = mRes.rows[0];
    const depth = Number(m?.queue_depth ?? '0');
    const oldestAgeSec = Number(m?.oldest_age_sec ?? 0);
    const deadLetterTotal = Number(m?.dead_letter_total ?? '0');
    const pendingNotifications = Number(m?.pending_notifications ?? '0');
    const aiCallsToday = Number(m?.ai_calls_today ?? 0);
    const sumMs = Number(m?.sum_ms ?? '0');
    const runCount = Number(m?.run_count ?? '0');
    const le1000 = Number(m?.le_1000 ?? '0');
    const le5000 = Number(m?.le_5000 ?? '0');
    const le15000 = Number(m?.le_15000 ?? '0');
    const le60000 = Number(m?.le_60000 ?? '0');

    if (oldestAgeSec > 300) {
      logger.warn({ alert: 'queue_backlog', oldestAgeSec, depth }, 'Oldest queued job age exceeds 300s');
    }

    res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    res.send(
      [
        '# HELP layoutguard_queue_depth Number of queued jobs',
        '# TYPE layoutguard_queue_depth gauge',
        `layoutguard_queue_depth ${depth}`,
        '# HELP layoutguard_oldest_queued_job_age_seconds Age of oldest queued job in seconds',
        '# TYPE layoutguard_oldest_queued_job_age_seconds gauge',
        `layoutguard_oldest_queued_job_age_seconds ${oldestAgeSec}`,
        '# HELP layoutguard_jobs_dead_letter_total Total dead-lettered jobs',
        '# TYPE layoutguard_jobs_dead_letter_total counter',
        `layoutguard_jobs_dead_letter_total ${deadLetterTotal}`,
        '# HELP layoutguard_notifications_pending Pending notifications count',
        '# TYPE layoutguard_notifications_pending gauge',
        `layoutguard_notifications_pending ${pendingNotifications}`,
        '# HELP layoutguard_ai_calls_today Global AI vision calls today',
        '# TYPE layoutguard_ai_calls_today counter',
        `layoutguard_ai_calls_today ${aiCallsToday}`,
        '# HELP layoutguard_capture_duration_ms Capture load time histogram (24h)',
        '# TYPE layoutguard_capture_duration_ms histogram',
        `layoutguard_capture_duration_ms_bucket{le="1000"} ${le1000}`,
        `layoutguard_capture_duration_ms_bucket{le="5000"} ${le5000}`,
        `layoutguard_capture_duration_ms_bucket{le="15000"} ${le15000}`,
        `layoutguard_capture_duration_ms_bucket{le="60000"} ${le60000}`,
        `layoutguard_capture_duration_ms_bucket{le="+Inf"} ${runCount}`,
        `layoutguard_capture_duration_ms_sum ${sumMs}`,
        `layoutguard_capture_duration_ms_count ${runCount}`,
      ].join('\n') + '\n',
    );
  });

  const adminLimiter = new PostgresTokenBucketLimiter(dashboardPool, 20, 20 / 60);
  app.get(
    '/v1/admin/ai-spend',
    postgresRateLimitMiddleware(adminLimiter, (req) => `admin:${req.ip ?? 'unknown'}`, { failClosed: true }),
    async (req, res) => {
      if (env.ADMIN_IP_ALLOWLIST) {
        const allowedIps = env.ADMIN_IP_ALLOWLIST.split(',').map((s) => s.trim()).filter(Boolean);
        if (allowedIps.length > 0 && !allowedIps.includes(req.ip ?? '')) {
          logger.warn({ ip: req.ip, route: '/v1/admin/ai-spend' }, 'Denied admin access by IP allowlist');
          res.status(403).json({ error: { code: 'forbidden', message: 'Forbidden', requestId: req.id } });
          return;
        }
      }
      const token = req.header('x-admin-token');
      const expected = env.ADMIN_API_TOKEN;
      if (
        !expected ||
        !token ||
        expected === env.SESSION_HASH_PEPPER ||
        !timingSafeEqualSha256(token, expected)
      ) {
        logger.warn({ ip: req.ip, route: '/v1/admin/ai-spend' }, 'Denied admin access: invalid or missing token');
        res.status(403).json({ error: { code: 'forbidden', message: 'Admin token required', requestId: req.id } });
        return;
      }
      const spendRes = await dashboardPool.query(
        `SELECT day, calls_used, budget_limit, updated_at
         FROM app.ai_global_daily_budget
         ORDER BY day DESC
         LIMIT 30`,
      );
      res.json({
        data: {
          globalDailyBudgetLimit: env.AI_GLOBAL_DAILY_BUDGET_CALLS,
          history: spendRes.rows,
        },
        requestId: req.id,
      });
    },
  );

  app.use('/v1/auth', createAuthRouter(dashboardPool, env, mailer));
  app.use('/v1/workspaces', createWorkspacesRouter(dashboardPool, env));
  app.use('/v1/workspaces', createProjectsPagesRouter(dashboardPool, env));
  app.use('/v1/workspaces', createRunsIncidentsRouter(dashboardPool, env, artifacts));
  app.use('/', createChannelsReportsRouter(dashboardPool, publicAuditPool, env, artifacts));
  app.use('/', createBillingRouter(dashboardPool, env));

  app.use(errorHandlerMiddleware());
  return app;
}
