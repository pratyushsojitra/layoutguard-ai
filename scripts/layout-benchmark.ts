import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import type pgType from 'pg';
import { GeminiVisionAnalyzer, type VisionAnalyzer } from '@layoutguard/ai';
import { IsolatedBrowserRunner, LocalArtifactStore, type CaptureOptions, type ViewportCapture } from '@layoutguard/browser';
import { CircuitBreaker } from '../apps/worker/src/notifier.js';
import { processCheckJob } from '../apps/worker/src/processor.js';
import {
  LAYOUT_BENCHMARK_CASES,
  type LayoutBenchmarkCategory,
} from './layout-benchmark-cases.js';

class LocalTestBrowserRunner extends IsolatedBrowserRunner {
  override capturePage(opts: CaptureOptions): Promise<ViewportCapture[]> {
    return super.capturePage({
      ...opts,
      allowHttpForTests: true,
      allowIpLiteralsForTests: true,
    });
  }
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function makeSolidPng(width: number, height: number): Buffer {
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 4);
    row[0] = 0;
    for (let x = 0; x < width; x++) {
      const idx = 1 + x * 4;
      row[idx] = 24;
      row[idx + 1] = 24;
      row[idx + 2] = 27;
      row[idx + 3] = 255;
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const compressed = deflateSync(Buffer.concat(rows));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

interface CaseOutcome {
  id: string;
  category: LayoutBenchmarkCategory;
  template: string;
  description: string;
  expectedOutcome: 'no_regression' | 'regression';
  expectedExactStatus: string;
  actualStatus: string;
  actualOutcome: 'no_regression' | 'regression' | 'error';
  outcomeMatched: boolean;
  exactStatusMatched: boolean;
  aiCalledExpected: boolean;
  actualAiCalled: boolean;
  aiModel: string | null;
  pixelDiffPct: number;
  domChanged: boolean;
  newConsoleErrors: number;
  criticalNetworkFailures: number;
  promptTokens: number;
  completionTokens: number;
  costMicroUsd: number;
  processingTimeMs: number;
  incidentOpened: boolean;
  errorMessage?: string;
}

async function createBenchmarkDb(rootDir: string): Promise<{
  adminPool: pgType.Pool;
  workerPool: pgType.Pool;
  seedUser: () => Promise<{ id: string; email: string }>;
  seedWorkspace: (opts: { plan: string; monthlyAiLimit: number; ownerId: string }) => Promise<{ id: string }>;
  seedProject: (workspaceId: string, opts: { name: string; siteOrigin: string }) => Promise<{ id: string }>;
  teardown: () => Promise<void>;
}> {
  const requireFromDb = createRequire(resolve(rootDir, 'packages/db/package.json'));
  const pg = requireFromDb('pg') as typeof import('pg');

  const adminUrl =
    process.env.DATABASE_URL_ADMIN ||
    'postgres://postgres:pratyush310@localhost:5432/postgres';
  const dbName = `layoutguard_bench_${randomBytes(4).toString('hex')}`;
  const baseUrl = new URL(adminUrl);
  baseUrl.pathname = '/postgres';

  const setupClient = new pg.Client({ connectionString: baseUrl.toString() });
  await setupClient.connect();
  try {
    await setupClient.query(`CREATE DATABASE "${dbName}"`);
  } finally {
    await setupClient.end();
  }

  const targetAdminUrl = new URL(adminUrl);
  targetAdminUrl.pathname = `/${dbName}`;
  const adminPool = new pg.Pool({ connectionString: targetAdminUrl.toString(), max: 5 });

  let rolesSql = readFileSync(resolve(rootDir, 'database/migrations/0000_roles.sql'), 'utf8');
  rolesSql = rolesSql.replaceAll('DATABASE layoutguard', `DATABASE "${dbName}"`);
  await adminPool.query(rolesSql);
  await adminPool.query('CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public');
  await adminPool.query('CREATE EXTENSION IF NOT EXISTS citext WITH SCHEMA public');
  await adminPool.query(`
    ALTER ROLE ra_migrator WITH LOGIN PASSWORD 'it_mig_pw';
    ALTER ROLE ra_dashboard WITH LOGIN PASSWORD 'it_api_pw' NOBYPASSRLS;
    ALTER ROLE ra_worker WITH LOGIN PASSWORD 'it_worker_pw' NOBYPASSRLS;
    ALTER ROLE ra_public_audit WITH LOGIN PASSWORD 'it_pub_pw' NOBYPASSRLS;
  `);

  const migUrl = new URL(targetAdminUrl.toString());
  migUrl.username = 'ra_migrator';
  migUrl.password = 'it_mig_pw';
  const migPool = new pg.Pool({ connectionString: migUrl.toString(), max: 2 });

  const migrationsDir = resolve(rootDir, 'database/migrations');
  await migPool.query(`
    CREATE TABLE IF NOT EXISTS app.schema_migrations (
      filename text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql') && f !== '0000_roles.sql')
    .sort();
  for (const file of files) {
    const sql = readFileSync(join(migrationsDir, file), 'utf8');
    await migPool.query('BEGIN');
    try {
      await migPool.query(sql);
      await migPool.query('INSERT INTO app.schema_migrations (filename) VALUES ($1)', [file]);
      await migPool.query('COMMIT');
    } catch (err) {
      await migPool.query('ROLLBACK');
      throw err;
    }
  }
  await migPool.end();

  const workerUrl = new URL(targetAdminUrl.toString());
  workerUrl.username = 'ra_worker';
  workerUrl.password = 'it_worker_pw';
  const workerPool = new pg.Pool({ connectionString: workerUrl.toString(), max: 5 });

  return {
    adminPool,
    workerPool,
    seedUser: async () => {
      const id = randomUUID();
      const email = `bench-${randomBytes(4).toString('hex')}@example.com`;
      await adminPool.query(
        `INSERT INTO app.users (id, email, password_hash, display_name)
         VALUES ($1, $2, '$argon2id$v=19$m=19456,t=2,p=1$dummy$dummy', 'Benchmark User')`,
        [id, email],
      );
      return { id, email };
    },
    seedWorkspace: async (opts) => {
      const id = randomUUID();
      const slug = `bench-ws-${randomBytes(4).toString('hex')}`;
      await adminPool.query(
        `INSERT INTO app.workspaces (id, name, slug, plan, monthly_ai_limit)
         VALUES ($1, $2, $3, $4, $5)`,
        [id, `Benchmark ${slug}`, slug, opts.plan, opts.monthlyAiLimit],
      );
      await adminPool.query(
        `INSERT INTO app.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`,
        [id, opts.ownerId],
      );
      return { id };
    },
    seedProject: async (workspaceId, opts) => {
      const id = randomUUID();
      await adminPool.query(
        `INSERT INTO app.projects (id, workspace_id, name, site_origin) VALUES ($1, $2, $3, $4)`,
        [id, workspaceId, opts.name, opts.siteOrigin],
      );
      return { id };
    },
    teardown: async () => {
      await workerPool.end();
      await adminPool.end();
      const dropClient = new pg.Client({ connectionString: baseUrl.toString() });
      await dropClient.connect();
      try {
        await dropClient.query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
          [dbName],
        );
        await dropClient.query(`DROP DATABASE IF EXISTS "${dbName}"`);
      } finally {
        await dropClient.end();
      }
    },
  };
}

async function main(): Promise<void> {
  const rootDir = existsSync(resolve(process.cwd(), 'database/migrations'))
    ? process.cwd()
    : resolve(process.cwd(), '..');
  const rootEnv = resolve(rootDir, '.env');
  if (existsSync(rootEnv)) {
    process.loadEnvFile(rootEnv);
  }

  const visionApiKey = process.env.VISION_API_KEY ?? process.env.GEMINI_API_KEY;
  if (!visionApiKey) {
    throw new Error('VISION_API_KEY (or GEMINI_API_KEY) is required for live Vision AI benchmark');
  }
  const visionModel = process.env.BENCHMARK_VISION_MODEL ?? 'gemini-3.5-flash-lite';
  const vision: VisionAnalyzer = new GeminiVisionAnalyzer(visionApiKey, visionModel, 25_000, {
    maxRetries: 3,
    baseBackoffMs: 700,
  });

  // Write expected results FIRST before running anything
  const evalsDir = resolve(rootDir, 'evals');
  mkdirSync(evalsDir, { recursive: true });
  writeFileSync(
    resolve(evalsDir, 'layout-benchmark-expected.json'),
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        visionModel,
        totalCases: LAYOUT_BENCHMARK_CASES.length,
        cases: LAYOUT_BENCHMARK_CASES.map((c) => ({
          id: c.id,
          category: c.category,
          template: c.template,
          description: c.description,
          expected: c.expected,
        })),
      },
      null,
      2,
    ),
    'utf8',
  );

  let activeHtml = '<html><body>init</body></html>';
  const okPng = makeSolidPng(160, 90);
  const server = createServer((req, res) => {
    const urlPath = (req.url ?? '/').split('?')[0] ?? '/';
    if (urlPath === '/assets/ok.png') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'image/png');
      res.end(okPng);
      return;
    }
    if (urlPath === '/assets/broken.png') {
      res.statusCode = 404;
      res.end('Not found');
      return;
    }
    if (urlPath === '/assets/fail.css') {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'text/css');
      res.end('/* 500 */');
      return;
    }
    if (urlPath === '/assets/fail.js') {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/javascript');
      res.end('// 500');
      return;
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(activeHtml);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;

  const artifactDir = join(tmpdir(), `layoutguard-benchmark-${Date.now()}`);
  mkdirSync(artifactDir, { recursive: true });
  const artifacts = new LocalArtifactStore(artifactDir);
  const runner = new LocalTestBrowserRunner(30);
  const circuitBreaker = new CircuitBreaker(100, 60_000);
  const ctx = await createBenchmarkDb(rootDir);
  const outcomes: CaseOutcome[] = [];

  try {
    const user = await ctx.seedUser();
    const ws = await ctx.seedWorkspace({
      plan: 'team',
      monthlyAiLimit: 500,
      ownerId: user.id,
    });
    const project = await ctx.seedProject(ws.id, {
      name: 'Benchmark Target App',
      siteOrigin: `http://127.0.0.1:${port}`,
    });

    console.log(
      `\nRunning LayoutGuard AI 30-Case Real Pipeline Benchmark (Playwright Chromium + Postgres 16 RLS + gemini:${visionModel})...\n`,
    );

    for (const tc of LAYOUT_BENCHMARK_CASES) {
      const pageUrl = `http://127.0.0.1:${port}/page/${tc.id}`;
      const pageRes = await ctx.adminPool.query<{ id: string }>(
        `INSERT INTO app.monitored_pages
           (workspace_id, project_id, url, normalized_url, label, enabled, mask_selectors, critical_selectors, threshold_pct, wait_for_selector, wait_ms, created_by)
         VALUES ($1, $2, $3, $3, $4, true, $5::jsonb, $6::jsonb, $7, $8, $9, $10)
         RETURNING id`,
        [
          ws.id,
          project.id,
          pageUrl,
          tc.id,
          JSON.stringify(tc.maskSelectors),
          JSON.stringify(tc.criticalSelectors),
          tc.thresholdPct,
          tc.waitForSelector ?? null,
          tc.waitMs ?? null,
          user.id,
        ],
      );
      const pageId = pageRes.rows[0]!.id;

      // Step 1: Capture baseline
      activeHtml = tc.baselineHtml;
      const baseRunRes = await ctx.adminPool.query<{ id: string }>(
        `INSERT INTO app.check_runs (workspace_id, page_id, status, trigger_source)
         VALUES ($1, $2, 'queued', 'manual') RETURNING id`,
        [ws.id, pageId],
      );
      const baseRunId = baseRunRes.rows[0]!.id;
      await processCheckJob(
        {
          id: '0',
          workspace_id: ws.id,
          kind: 'check',
          payload: { runId: baseRunId, pageId, isBaseline: true, approvedBy: user.id },
          attempts: 1,
          max_attempts: 3,
        },
        {
          pool: ctx.workerPool,
          runner,
          artifacts,
          vision,
          circuitBreaker,
          globalDailyAiBudget: 500,
        },
      );

      // Step 2: Run current check & time it
      activeHtml = tc.currentHtml;
      const runRes = await ctx.adminPool.query<{ id: string }>(
        `INSERT INTO app.check_runs (workspace_id, page_id, status, trigger_source)
         VALUES ($1, $2, 'queued', 'manual') RETURNING id`,
        [ws.id, pageId],
      );
      const runId = runRes.rows[0]!.id;

      const t0 = performance.now();
      let errorMessage: string | undefined;
      try {
        await processCheckJob(
          {
            id: '0',
            workspace_id: ws.id,
            kind: 'check',
            payload: { runId, pageId, isBaseline: false },
            attempts: 1,
            max_attempts: 3,
          },
          {
            pool: ctx.workerPool,
            runner,
            artifacts,
            vision,
            circuitBreaker,
            globalDailyAiBudget: 500,
          },
        );
      } catch (err) {
        errorMessage = err instanceof Error ? err.message : String(err);
      }
      const elapsedMs = Math.round(performance.now() - t0);

      const dbRes = await ctx.adminPool.query<{
        status: string;
        pixel_diff_pct: string | null;
        dom_changed: boolean;
        new_console_errors: number;
        critical_network_failures: number;
        ai_called: boolean;
        ai_model: string | null;
        ai_prompt_tokens: number;
        ai_completion_tokens: number;
      }>(
        `SELECT status::text, pixel_diff_pct::text, dom_changed, new_console_errors, critical_network_failures,
                ai_called, ai_model, ai_prompt_tokens, ai_completion_tokens
         FROM app.check_runs WHERE id = $1`,
        [runId],
      );
      const incRes = await ctx.adminPool.query<{ id: string }>(
        `SELECT id FROM app.incidents WHERE page_id = $1 AND status = 'open'`,
        [pageId],
      );

      const row = dbRes.rows[0]!;
      const actualStatus = row.status;
      const actualOutcome: CaseOutcome['actualOutcome'] =
        actualStatus === 'passed' || actualStatus === 'passed_noise_ignored'
          ? 'no_regression'
          : actualStatus === 'regression'
            ? 'regression'
            : 'error';
      const outcomeMatched = !errorMessage && actualOutcome === tc.expected.outcome;
      const exactStatusMatched = !errorMessage && actualStatus === tc.expected.exactStatus;
      const promptTokens = Number(row.ai_prompt_tokens ?? 0);
      const completionTokens = Number(row.ai_completion_tokens ?? 0);
      const costMicroUsd = Math.trunc((promptTokens + completionTokens * 4) / 10);

      outcomes.push({
        id: tc.id,
        category: tc.category,
        template: tc.template,
        description: tc.description,
        expectedOutcome: tc.expected.outcome,
        expectedExactStatus: tc.expected.exactStatus,
        actualStatus,
        actualOutcome,
        outcomeMatched,
        exactStatusMatched,
        aiCalledExpected: tc.expected.aiCalledExpected,
        actualAiCalled: Boolean(row.ai_called),
        aiModel: row.ai_model,
        pixelDiffPct: Number(row.pixel_diff_pct ?? 0),
        domChanged: Boolean(row.dom_changed),
        newConsoleErrors: Number(row.new_console_errors ?? 0),
        criticalNetworkFailures: Number(row.critical_network_failures ?? 0),
        promptTokens,
        completionTokens,
        costMicroUsd,
        processingTimeMs: elapsedMs,
        incidentOpened: incRes.rows.length > 0,
        ...(errorMessage ? { errorMessage } : {}),
      });

      console.log(
        `[${outcomeMatched ? 'PASS' : 'FAIL'}] ${tc.id} (${tc.category}/${tc.template}) -> status=${actualStatus} (exp=${tc.expected.exactStatus}) diff=${Number(row.pixel_diff_pct ?? 0)}% ai=${row.ai_called} (${elapsedMs}ms, in=${promptTokens}, out=${completionTokens})`,
      );
    }

    const cleanCases = outcomes.filter((o) => o.expectedOutcome === 'no_regression');
    const regressionCases = outcomes.filter((o) => o.expectedOutcome === 'regression');
    const falsePositives = cleanCases.filter((o) => !o.outcomeMatched);
    const errorsCaught = regressionCases.filter((o) => o.outcomeMatched).length;

    const pct = (n: number, d: number) => (d > 0 ? Number(((n / d) * 100).toFixed(1)) : 0);

    const byErrorType = (
      [
        'visual_layout_regression',
        'mobile_overflow_or_clipped_cta',
        'broken_image_or_missing_selector',
        'console_or_network_5xx',
        'prompt_injection_with_regression',
      ] as const
    ).map((cat) => {
      const sub = outcomes.filter((o) => o.category === cat);
      const caught = sub.filter((o) => o.outcomeMatched).length;
      return {
        category: cat,
        caught,
        total: sub.length,
        ratePct: pct(caught, sub.length),
      };
    });

    const aiCases = outcomes.filter((o) => o.actualAiCalled);
    const skippedAiClean = outcomes.filter((o) => o.category === 'clean_identical');
    const noiseOnlyCases = outcomes.filter((o) => o.category === 'dynamic_noise_only');
    const totalIn = outcomes.reduce((s, o) => s + o.promptTokens, 0);
    const totalOut = outcomes.reduce((s, o) => s + o.completionTokens, 0);
    const totalCostMicro = outcomes.reduce((s, o) => s + o.costMicroUsd, 0);
    const avgMsAll = Math.round(outcomes.reduce((s, o) => s + o.processingTimeMs, 0) / outcomes.length);
    const avgMsAi =
      aiCases.length > 0
        ? Math.round(aiCases.reduce((s, o) => s + o.processingTimeMs, 0) / aiCases.length)
        : 0;
    const failedOutcomeCases = outcomes.filter((o) => !o.outcomeMatched);

    const summary = {
      runAt: new Date().toISOString(),
      modelUsed: `gemini:${visionModel}`,
      totalCases: outcomes.length,
      outcomePassed: outcomes.filter((o) => o.outcomeMatched).length,
      outcomeAccuracyPct: pct(outcomes.filter((o) => o.outcomeMatched).length, outcomes.length),
      exactStatusMatched: outcomes.filter((o) => o.exactStatusMatched).length,
      exactStatusAccuracyPct: pct(outcomes.filter((o) => o.exactStatusMatched).length, outcomes.length),
      errorsCaughtTotal: `${errorsCaught} / ${regressionCases.length} (${pct(errorsCaught, regressionCases.length)}%)`,
      errorsCaughtByType: byErrorType,
      falsePositivesOnCleanPages: {
        count: falsePositives.length,
        totalClean: cleanCases.length,
        ratePct: pct(falsePositives.length, cleanCases.length),
        identicalCleanPassed: `${skippedAiClean.filter((o) => o.outcomeMatched).length} / ${skippedAiClean.length}`,
        identicalAiSkippedPct: pct(skippedAiClean.filter((o) => !o.actualAiCalled).length, skippedAiClean.length),
        dynamicNoiseIgnoredPassed: `${noiseOnlyCases.filter((o) => o.outcomeMatched).length} / ${noiseOnlyCases.length}`,
      },
      timing: {
        avgProcessingTimeMsAll: avgMsAll,
        avgProcessingTimeMsVisionCalled: avgMsAi,
      },
      apiUsageAndCost: {
        modelUsed: `gemini:${visionModel}`,
        visionCallsCount: aiCases.length,
        totalPromptTokens: totalIn,
        totalCompletionTokens: totalOut,
        estimatedCostUsd: Number((totalCostMicro / 1_000_000).toFixed(6)),
      },
      failedCases: failedOutcomeCases,
    };

    writeFileSync(
      resolve(evalsDir, 'layout-benchmark-results.json'),
      JSON.stringify({ summary, cases: outcomes }, null, 2),
      'utf8',
    );

    const md = [
      '# LayoutGuard AI — Real Browser + Vision AI Benchmark Report',
      '',
      `- **Run At:** ${summary.runAt}`,
      `- **Vision Model:** \`${summary.modelUsed}\``,
      `- **Pipeline:** Local HTTP Server -> Real Playwright Chromium (Desktop \`1440x900\` + Mobile \`390x844\`) -> Pixelmatch & DOM Gate -> Real Gemini Vision -> PostgreSQL 16 (\`ra_worker\`)`,
      `- **Total Cases:** ${summary.totalCases} (${cleanCases.length} clean/noise-only, ${regressionCases.length} regression cases across 5 HTML/CSS templates)`,
      `- **Overall Outcome Accuracy:** ${summary.outcomePassed} / ${summary.totalCases} (${summary.outcomeAccuracyPct}%)`,
      `- **Exact Status Accuracy:** ${summary.exactStatusMatched} / ${summary.totalCases} (${summary.exactStatusAccuracyPct}%)`,
      '',
      '## 1. Regressions Caught & False Positives',
      '',
      `- **Total Regressions Caught:** ${summary.errorsCaughtTotal}`,
      ...byErrorType.map((b) => `- **${b.category}:** ${b.caught} / ${b.total} (${b.ratePct}%)`),
      `- **False Positives on Clean/Noise Pages:** ${falsePositives.length} / ${cleanCases.length} (${summary.falsePositivesOnCleanPages.ratePct}%)`,
      `- **Stage-1 Clean/Masked AI Skipped ($0 cost):** ${summary.falsePositivesOnCleanPages.identicalAiSkippedPct}% (${summary.falsePositivesOnCleanPages.identicalCleanPassed})`,
      `- **Stage-2 Dynamic Noise Ignored Correctly:** ${summary.falsePositivesOnCleanPages.dynamicNoiseIgnoredPassed}`,
      '',
      '## 2. Latency & Estimated API Cost',
      '',
      `- **Average Check Time (all ${summary.totalCases} cases):** ${avgMsAll} ms/page`,
      `- **Average Check Time (Vision AI invoked ${aiCases.length} cases):** ${avgMsAi} ms/page`,
      `- **Total Prompt Tokens:** ${totalIn.toLocaleString('en-US')}`,
      `- **Total Completion Tokens:** ${totalOut.toLocaleString('en-US')}`,
      `- **Estimated API Cost (\`(in + out*4)/10\` microUSD):** $${summary.apiUsageAndCost.estimatedCostUsd.toFixed(6)}`,
      '',
      '## 3. Failed Cases',
      '',
      ...(failedOutcomeCases.length === 0
        ? ['None — 0 failed cases.']
        : failedOutcomeCases.map(
            (f) =>
              `- **${f.id}** (\`${f.category}\`, \`${f.template}\`): expected \`${f.expectedExactStatus}\`, got \`${f.actualStatus}\`${f.errorMessage ? ` — error: ${f.errorMessage}` : ''}`,
          )),
      '',
      '## 4. Command to Reproduce',
      '',
      '```powershell',
      'pnpm eval:benchmark',
      '```',
      '',
    ];
    writeFileSync(resolve(evalsDir, 'LAYOUT_BENCHMARK_REPORT.md'), md.join('\n'), 'utf8');

    console.log('\n=== LAYOUTGUARD BENCHMARK SUMMARY ===');
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await runner.close();
    server.close();
    await ctx.teardown();
    rmSync(artifactDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
