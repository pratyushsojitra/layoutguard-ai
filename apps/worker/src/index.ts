import { existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import { pino } from 'pino';
import { GeminiVisionAnalyzer, MockVisionAnalyzer, type VisionAnalyzer } from '@layoutguard/ai';
import { createArtifactStore, IsolatedBrowserRunner } from '@layoutguard/browser';
import { loadEnv } from '@layoutguard/config';
import { createRolePool } from '@layoutguard/db';
import { PINO_REDACT_PATHS } from '@layoutguard/security';
import { CircuitBreaker, processNotificationOutbox } from './notifier.js';
import { processCheckJob } from './processor.js';
import { processNextPublicAudit, sweepExpiredPublicAudits } from './publicAudit.js';
import {
  claimNextJob,
  completeJob,
  dispatchJob,
  failJob,
  isRetryableError,
  releaseJobLease,
  renewJobLease,
  sanitizeErrorCode,
  sweepExpiredLeases,
} from './queue.js';
import { downgradeExpiredWorkspaces } from './billingExpiry.js';
import { enqueueDailyRetentionJob, runRetentionJob } from './retention.js';
import { enqueueDueScheduledChecks } from './scheduler.js';

const rootEnv = resolve(import.meta.dirname, '../../../.env');
if (existsSync(rootEnv)) {
  process.loadEnvFile(rootEnv);
}

const rawEnv = loadEnv();
const repoRoot = resolve(import.meta.dirname, '../../..');
const env =
  rawEnv.ARTIFACT_STORE === 'local' && !isAbsolute(rawEnv.ARTIFACT_LOCAL_DIR)
    ? { ...rawEnv, ARTIFACT_LOCAL_DIR: resolve(repoRoot, rawEnv.ARTIFACT_LOCAL_DIR) }
    : rawEnv;
const logger = pino({ level: env.LOG_LEVEL, redact: { paths: PINO_REDACT_PATHS, censor: '[REDACTED]' } });
const pool = createRolePool(env.DATABASE_URL_WORKER, Math.max(5, env.WORKER_CONCURRENCY + 3));
const publicAuditPool = env.DATABASE_URL_PUBLIC_AUDIT
  ? createRolePool(env.DATABASE_URL_PUBLIC_AUDIT, 2)
  : null;
const runner = new IsolatedBrowserRunner(30);
const artifacts = createArtifactStore(env);
const circuitBreaker = new CircuitBreaker(5, 60_000);

const vision: VisionAnalyzer =
  env.VISION_PROVIDER === 'gemini' && env.VISION_API_KEY
    ? new GeminiVisionAnalyzer(env.VISION_API_KEY, env.VISION_MODEL)
    : new MockVisionAnalyzer();

const workerId = `${hostname()}-${process.pid}`;
let stopping = false;
const activeJobs = new Set<{ jobId: string; workerTag: string; promise: Promise<void> }>();

async function maybeEnforceMemoryGuard(): Promise<void> {
  const rssMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
  if (rssMb > env.WORKER_MAX_RSS_MB) {
    logger.warn({ rssMb, limitMb: env.WORKER_MAX_RSS_MB }, 'Worker RSS exceeded limit; restarting Chromium');
    await runner.close();
  }
}

const expiryMailer = {
  async send(opts: { to: string; subject: string; text: string }) {
    if (env.EMAIL_PROVIDER === 'console') {
      console.log(`[EMAIL:console] to=${opts.to} subject=${opts.subject}\n${opts.text}`);
      return;
    }
    if (env.EMAIL_PROVIDER === 'smtp' && env.SMTP_HOST) {
      const nodemailer = await import('nodemailer');
      const transport = nodemailer.createTransport({
        host: env.SMTP_HOST,
        port: env.SMTP_PORT,
        secure: env.SMTP_PORT === 465,
        auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
      });
      await transport.sendMail({
        from: env.EMAIL_FROM,
        to: opts.to,
        subject: opts.subject,
        text: opts.text,
      });
      return;
    }
    if (env.EMAIL_PROVIDER === 'resend') {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.EMAIL_API_KEY ?? ''}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: env.EMAIL_FROM,
          to: [opts.to],
          subject: opts.subject,
          text: opts.text,
        }),
      });
      if (!res.ok) {
        logger.error({ status: res.status, to: opts.to }, 'Resend expiry mailer failed');
      }
      return;
    }
    logger.info({ to: opts.to, subject: opts.subject }, opts.text);
  },
};

async function runPoller(slot: number): Promise<void> {
  const workerTag = `${workerId}-${slot}`;
  while (!stopping) {
    try {
      await maybeEnforceMemoryGuard();
      const job = await claimNextJob(pool, workerTag);
      if (job) {
        const heartbeat = setInterval(() => {
          void renewJobLease(pool, job.id, workerTag);
        }, 15_000);

        const jobPromise = (async () => {
          try {
            await dispatchJob(job, {
              check: async (j) => {
                await processCheckJob(j, {
                  pool,
                  runner,
                  artifacts,
                  vision,
                  circuitBreaker,
                  encryptionKeyBase64: env.CHANNEL_ENCRYPTION_KEY_V1,
                  globalDailyAiBudget: env.AI_GLOBAL_DAILY_BUDGET_CALLS,
                });
              },
              retention: async () => {
                await runRetentionJob(pool, artifacts, publicAuditPool);
              },
            });
            await completeJob(pool, job.id);
          } catch (err: unknown) {
            const code = sanitizeErrorCode(err);
            logger.error({ jobId: job.id, code }, 'Job execution failed');
            await failJob(pool, job.id, code, isRetryableError(code));
          } finally {
            clearInterval(heartbeat);
          }
        })();

        const entry = { jobId: job.id, workerTag, promise: jobPromise };
        activeJobs.add(entry);
        try {
          await jobPromise;
        } finally {
          activeJobs.delete(entry);
        }
        continue;
      }

      if (publicAuditPool && slot === 0 && !stopping) {
        await processNextPublicAudit(publicAuditPool, runner, artifacts, 10_000);
      }
    } catch (err) {
      logger.error({ err, slot }, 'Worker poller error');
    }

    if (!stopping) {
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
}

const timers: NodeJS.Timeout[] = [];

function startTimers(): void {
  timers.push(
    setInterval(() => {
      if (!stopping) void enqueueDueScheduledChecks(pool).catch((err) => logger.error({ err }, 'Scheduler error'));
    }, 10_000),
  );
  timers.push(
    setInterval(() => {
      if (!stopping) {
        void sweepExpiredLeases(pool).catch((err) => logger.error({ err }, 'Sweeper error'));
        if (publicAuditPool) {
          void sweepExpiredPublicAudits(publicAuditPool).catch((err) =>
            logger.error({ err }, 'Public audit sweeper error'),
          );
        }
      }
    }, 15_000),
  );
  timers.push(
    setInterval(() => {
      if (!stopping) void processNotificationOutbox(pool, env).catch((err) => logger.error({ err }, 'Outbox error'));
    }, 5_000),
  );
  timers.push(
    setInterval(() => {
      if (!stopping) {
        void enqueueDailyRetentionJob(pool).catch((err) => logger.error({ err }, 'Retention enqueue error'));
        void downgradeExpiredWorkspaces(pool, expiryMailer).catch((err) => logger.error({ err }, 'Billing expiry error'));
      }
    }, 60 * 60 * 1000),
  );
  void enqueueDailyRetentionJob(pool).catch(() => {});
}

async function shutdown(): Promise<void> {
  if (stopping) return;
  stopping = true;
  logger.info({ activeCount: activeJobs.size }, 'Shutting down worker gracefully (waiting up to 60s)...');
  for (const t of timers) clearInterval(t);

  if (activeJobs.size > 0) {
    await Promise.race([
      Promise.allSettled([...activeJobs].map((j) => j.promise)),
      new Promise<void>((r) => setTimeout(r, 60_000)),
    ]);
    for (const remaining of activeJobs) {
      await releaseJobLease(pool, remaining.jobId, remaining.workerTag).catch(() => {});
    }
  }

  await runner.close();
  await pool.end();
  if (publicAuditPool) {
    await publicAuditPool.end();
  }
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());

logger.info({ workerId, concurrency: env.WORKER_CONCURRENCY, maxRssMb: env.WORKER_MAX_RSS_MB }, 'LayoutGuard worker started');
startTimers();
for (let i = 0; i < env.WORKER_CONCURRENCY; i++) {
  void runPoller(i);
}
