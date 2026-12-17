import { randomUUID } from 'node:crypto';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import type { Pool } from 'pg';
import { pinoHttp } from 'pino-http';
import type { ArtifactStore } from '@layoutguard/browser';
import type { AppEnv } from '@layoutguard/config';
import type { EmailSender } from './lib/mailer.js';
import { createLogger } from './lib/logger.js';
import { errorHandlerMiddleware, securityHeadersMiddleware } from './middleware/security.js';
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
    res.json({ ok: true });
  });

  app.get('/readyz', async (_req, res) => {
    await dashboardPool.query('SELECT 1');
    res.json({ ok: true });
  });

  app.use('/v1/auth', createAuthRouter(dashboardPool, env, mailer));
  app.use('/v1/workspaces', createWorkspacesRouter(dashboardPool, env));
  app.use('/v1/workspaces', createProjectsPagesRouter(dashboardPool, env));
  app.use('/v1/workspaces', createRunsIncidentsRouter(dashboardPool, env, artifacts));
  app.use('/', createChannelsReportsRouter(dashboardPool, publicAuditPool, env));
  app.use('/', createBillingRouter(dashboardPool, env));

  app.use(errorHandlerMiddleware());
  return app;
}
