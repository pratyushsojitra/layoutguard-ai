import { existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import { pino } from 'pino';
import { GeminiVisionAnalyzer, MockVisionAnalyzer, type VisionAnalyzer } from '@layoutguard/ai';
import { IsolatedBrowserRunner, LocalArtifactStore } from '@layoutguard/browser';
import { loadEnv } from '@layoutguard/config';
import { createRolePool } from '@layoutguard/db';
import { PINO_REDACT_PATHS } from '@layoutguard/security';
import { CircuitBreaker, processNotificationOutbox } from './notifier.js';
import { processCheckJob } from './processor.js';
import { processNextPublicAudit } from './publicAudit.js';
import { claimNextJob, completeJob, failJob, renewJobLease, sweepExpiredLeases } from './queue.js';
import { enqueueDueScheduledChecks } from './scheduler.js';

const rootEnv = resolve(import.meta.dirname, '../../../.env');
if (existsSync(rootEnv)) {
  process.loadEnvFile(rootEnv);
}

const env = loadEnv();
const logger = pino({ level: env.LOG_LEVEL, redact: { paths: PINO_REDACT_PATHS, censor: '[REDACTED]' } });
const pool = createRolePool(env.DATABASE_URL_WORKER, 5);
const publicAuditPool = env.DATABASE_URL_PUBLIC_AUDIT
  ? createRolePool(env.DATABASE_URL_PUBLIC_AUDIT, 2)
  : null;
const runner = new IsolatedBrowserRunner(30);
const artifacts = new LocalArtifactStore(env.ARTIFACT_LOCAL_DIR);
const circuitBreaker = new CircuitBreaker(5, 60_000);

const vision: VisionAnalyzer =
  env.VISION_PROVIDER === 'gemini' && env.VISION_API_KEY
    ? new GeminiVisionAnalyzer(env.VISION_API_KEY, env.VISION_MODEL)
    : new MockVisionAnalyzer();

const workerId = `${hostname()}-${process.pid}`;
let stopping = false;

async function loop(): Promise<void> {
  logger.info({ workerId }, 'LayoutGuard worker started');
  while (!stopping) {
    try {
      await sweepExpiredLeases(pool);
      await enqueueDueScheduledChecks(pool);

      const job = await claimNextJob(pool, workerId);
      if (job) {
        const heartbeat = setInterval(() => {
          void renewJobLease(pool, job.id, workerId);
        }, 15_000);

        try {
          if (job.kind === 'check') {
            await processCheckJob(job, { pool, runner, artifacts, vision, circuitBreaker });
          }
          await completeJob(pool, job.id);
        } catch (err: unknown) {
          const code = err instanceof Error ? err.message : 'job_failed';
          logger.error({ jobId: job.id, code }, 'Job execution failed');
          await failJob(pool, job.id, code, code !== 'target_blocked');
        } finally {
          clearInterval(heartbeat);
        }
      }

      await processNotificationOutbox(pool, env);
      if (publicAuditPool) {
        await processNextPublicAudit(publicAuditPool, runner);
      }
    } catch (err) {
      logger.error({ err }, 'Worker tick error');
    }

    if (!stopping) {
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

async function shutdown(): Promise<void> {
  stopping = true;
  logger.info('Shutting down worker gracefully...');
  await runner.close();
  await pool.end();
  if (publicAuditPool) {
    await publicAuditPool.end();
  }
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());

void loop();
