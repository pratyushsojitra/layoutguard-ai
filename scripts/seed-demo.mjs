import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

const require = createRequire(import.meta.url);
const pg = require(resolve('packages/db/node_modules/pg'));
const argon2 = require(resolve('apps/api/node_modules/argon2'));
const { loadEnv } = await import('../packages/config/dist/index.js');
const { createArtifactStore } = await import('../packages/browser/dist/index.js');

const DEMO_EMAIL = process.env.DEMO_EMAIL ?? 'demo@layoutguard.app';
const DEMO_PASSWORD = process.env.DEMO_PASSWORD ?? 'LayoutDemo#2026!';
const DEMO_NAME = 'Demo QA Engineer';
const DEMO_WS_SLUG = 'acme-saas-demo';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function makeDemoPng(width, height, variant) {
  const rows = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 4);
    row[0] = 0;
    for (let x = 0; x < width; x++) {
      const idx = 1 + x * 4;
      let r = 248;
      let g = 250;
      let b = 252;
      if (y < 44) {
        r = 15;
        g = 23;
        b = 42;
      } else if (variant === 'current' && y >= 74 && y <= 148 && x >= 32 && x <= 368) {
        r = 254;
        g = 226;
        b = 226;
      } else if (variant === 'diff' && y >= 74 && y <= 148 && x >= 32 && x <= 368) {
        r = 239;
        g = 68;
        b = 68;
      } else if (y >= 64 && y <= 138 && x >= 32 && x <= 368) {
        r = 219;
        g = 234;
        b = 254;
      }
      row[idx] = r;
      row[idx + 1] = g;
      row[idx + 2] = b;
      row[idx + 3] = 255;
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const compressed = deflateSync(Buffer.concat(rows));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

async function ensureArtifactFiles(store, keys) {
  const baselinePng = makeDemoPng(400, 220, 'baseline');
  const currentPng = makeDemoPng(400, 220, 'current');
  const diffPng = makeDemoPng(400, 220, 'diff');

  for (const item of keys) {
    const buf = item.kind === 'baseline' ? baselinePng : item.kind === 'diff' ? diffPng : currentPng;
    try {
      await store.getObject(item.key);
    } catch {
      await store.putObject(item.key, buf, 'image/png');
    }
  }
}

async function main() {
  const rawEnv = loadEnv();
  const repoRoot = resolve(import.meta.dirname, '..');
  const env =
    rawEnv.ARTIFACT_STORE === 'local' && !isAbsolute(rawEnv.ARTIFACT_LOCAL_DIR)
      ? { ...rawEnv, ARTIFACT_LOCAL_DIR: resolve(repoRoot, rawEnv.ARTIFACT_LOCAL_DIR) }
      : rawEnv;
  const store = createArtifactStore(env);

  const connStr = process.env.DATABASE_URL_ADMIN ?? process.env.DATABASE_URL_MIGRATOR;
  if (!connStr) {
    // Runtime boot inside container (no admin creds): restore demo artifact files if missing
    const workerPool = new pg.Pool({ connectionString: env.DATABASE_URL_WORKER, max: 2 });
    try {
      const wsRes = await workerPool.query('SELECT id FROM app.workspaces WHERE slug = $1 LIMIT 1', [DEMO_WS_SLUG]);
      const wsId = wsRes.rows[0]?.id;
      if (!wsId) return;
      const artRes = await workerPool.query(
        `SELECT key, kind FROM app.artifacts WHERE workspace_id = $1
         UNION
         SELECT artifact_key AS key, 'baseline' AS kind FROM app.baselines WHERE workspace_id = $1`,
        [wsId],
      );
      await ensureArtifactFiles(store, artRes.rows);
      await workerPool.query(
        `UPDATE app.monitored_pages mp
         SET created_by = (
           SELECT wm.user_id FROM app.workspace_members wm
           WHERE wm.workspace_id = mp.workspace_id AND wm.role = 'owner'
           ORDER BY wm.created_at ASC LIMIT 1
         )
         WHERE mp.workspace_id = $1 AND mp.created_by IS NULL`,
        [wsId],
      );
      console.log(`[seed-demo] Verified ${artRes.rowCount} demo artifact files.`);
    } finally {
      await workerPool.end();
    }
    return;
  }

  const pool = new pg.Pool({ connectionString: connStr, max: 3 });
  try {
    const pwHash = await argon2.hash(DEMO_PASSWORD, {
      type: argon2.argon2id,
      memoryCost: env.ARGON2_MEMORY_KIB,
      timeCost: env.ARGON2_TIME_COST,
      parallelism: env.ARGON2_PARALLELISM,
    });

    const userRes = await pool.query(
      `INSERT INTO app.users (email, password_hash, email_verified_at, display_name)
       VALUES ($1, $2, now(), $3)
       ON CONFLICT (email) DO UPDATE SET
         password_hash = EXCLUDED.password_hash,
         email_verified_at = COALESCE(app.users.email_verified_at, now()),
         display_name = EXCLUDED.display_name
       RETURNING id`,
      [DEMO_EMAIL, pwHash, DEMO_NAME],
    );
    const userId = userRes.rows[0].id;

    let wsId;
    const existingWs = await pool.query('SELECT id FROM app.workspaces WHERE slug = $1', [DEMO_WS_SLUG]);
    if (existingWs.rows[0]) {
      wsId = existingWs.rows[0].id;
    } else {
      const wsIns = await pool.query(
        `INSERT INTO app.workspaces (name, slug, plan, timezone, monthly_ai_limit)
         VALUES ('Acme SaaS Monitoring', $1, 'agency', 'UTC', 2000)
         RETURNING id`,
        [DEMO_WS_SLUG],
      );
      wsId = wsIns.rows[0].id;
    }

    await pool.query(
      `INSERT INTO app.workspace_members (workspace_id, user_id, role)
       VALUES ($1, $2, 'owner')
       ON CONFLICT (workspace_id, user_id) DO NOTHING`,
      [wsId, userId],
    );

    const existingProj = await pool.query(
      'SELECT id FROM app.projects WHERE workspace_id = $1 LIMIT 1',
      [wsId],
    );
    if (existingProj.rows[0]) {
      await pool.query(
        `UPDATE app.monitored_pages SET created_by = $2 WHERE workspace_id = $1 AND created_by IS NULL`,
        [wsId, userId],
      );
      const artRes = await pool.query('SELECT key, kind FROM app.artifacts WHERE workspace_id = $1', [wsId]);
      await ensureArtifactFiles(store, artRes.rows);
      console.log(`[seed-demo] Demo workspace already seeded (${DEMO_EMAIL}).`);
      return;
    }

    const projRes = await pool.query(
      `INSERT INTO app.projects (workspace_id, name, site_origin)
       VALUES ($1, 'Marketing & Checkout UI', 'https://example.com')
       RETURNING id`,
      [wsId],
    );
    const projectId = projRes.rows[0].id;

    const p1Res = await pool.query(
      `INSERT INTO app.monitored_pages (workspace_id, project_id, url, normalized_url, label, enabled, threshold_pct, created_by)
       VALUES ($1, $2, 'https://example.com/pricing', 'https://example.com/pricing', 'Pricing Page', true, 0.50, $3)
       RETURNING id`,
      [wsId, projectId, userId],
    );
    const p1Id = p1Res.rows[0].id;

    const p2Res = await pool.query(
      `INSERT INTO app.monitored_pages (workspace_id, project_id, url, normalized_url, label, enabled, threshold_pct, created_by)
       VALUES ($1, $2, 'https://example.com/', 'https://example.com/', 'Homepage', true, 0.50, $3)
       RETURNING id`,
      [wsId, projectId, userId],
    );
    const p2Id = p2Res.rows[0].id;

    const baseKey = `${wsId}/demo/${p1Id}-desktop-base.png`;
    const curKey = `${wsId}/demo/${p1Id}-desktop-cur.png`;
    const diffKey = `${wsId}/demo/${p1Id}-desktop-diff.png`;
    const basePng = makeDemoPng(400, 220, 'baseline');
    const curPng = makeDemoPng(400, 220, 'current');
    const diffPng = makeDemoPng(400, 220, 'diff');

    await ensureArtifactFiles(store, [
      { key: baseKey, kind: 'baseline' },
      { key: curKey, kind: 'current' },
      { key: diffKey, kind: 'diff' },
    ]);

    await pool.query(
      `INSERT INTO app.baselines (workspace_id, page_id, viewport, artifact_key, dom_hash, browser_version, mask_config_version, approved_by)
       VALUES ($1, $2, 'desktop', $3, 'demo-dom-hash-v1', 'chromium-134', 1, $4)`,
      [wsId, p1Id, baseKey, userId],
    );

    const run1 = await pool.query(
      `INSERT INTO app.check_runs (workspace_id, page_id, status, trigger_source, started_at, finished_at, pixel_diff_pct, dom_changed, new_console_errors, critical_network_failures, ai_called, ai_model, diagnostics)
       VALUES ($1, $2, 'regression', 'manual', now() - interval '10 minutes', now() - interval '9 minutes', 4.820, true, 0, 0, true, 'gemini-2.5-flash', '{"loadTimeMs":842,"consoleErrors":[],"networkFailures":[],"missingSelectors":[]}')
       RETURNING id`,
      [wsId, p1Id],
    );
    const run1Id = run1.rows[0].id;

    await pool.query(
      `INSERT INTO app.check_runs (workspace_id, page_id, status, trigger_source, started_at, finished_at, pixel_diff_pct, dom_changed, new_console_errors, critical_network_failures, ai_called, diagnostics)
       VALUES ($1, $2, 'passed', 'schedule', now() - interval '1 hour', now() - interval '59 minutes', 0.010, false, 0, 0, false, '{"loadTimeMs":615,"consoleErrors":[],"networkFailures":[],"missingSelectors":[]}')`,
      [wsId, p2Id],
    );

    const findings = [
      {
        severity: 'high',
        category: 'layout',
        isDynamicNoise: false,
        boundingRegion: { x: 32, y: 74, width: 336, height: 74 },
        humanSummary: 'Primary pricing CTA button shifted 18px vertically and overlapped subheading container on desktop viewport.',
        suggestedFix: 'Check flex-wrap gap and min-height rules on .pricing-hero-cta container.',
        confidence: 0.94,
      },
    ];

    await pool.query(
      `INSERT INTO app.visual_diffs (workspace_id, run_id, viewport, baseline_artifact_key, current_artifact_key, diff_artifact_key, pixel_diff_pct, findings)
       VALUES ($1, $2, 'desktop', $3, $4, $5, 4.820, $6::jsonb)`,
      [wsId, run1Id, baseKey, curKey, diffKey, JSON.stringify(findings)],
    );

    await pool.query(
      `INSERT INTO app.incidents (workspace_id, page_id, first_run_id, latest_run_id, status, severity, title, summary, fingerprint)
       VALUES ($1, $2, $3, $3, 'open', 'high', 'Pricing CTA Overlap on Desktop', 'Primary pricing CTA shifted 18px and clipped container bounds (4.82% pixel diff).', 'demo-pricing-cta-overlap')`,
      [wsId, p1Id, run1Id],
    );

    for (const [key, kind, buf] of [
      [baseKey, 'baseline', basePng],
      [curKey, 'current', curPng],
      [diffKey, 'diff', diffPng],
    ]) {
      await pool.query(
        `INSERT INTO app.artifacts (key, workspace_id, run_id, kind, bytes)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (key) DO NOTHING`,
        [key, wsId, run1Id, kind, buf.byteLength],
      );
    }

    console.log(`[seed-demo] Seeded demo workspace (${DEMO_EMAIL}) with project, 2 pages, runs, visual diff, and open incident.`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('[seed-demo] failed:', err);
  process.exit(1);
});
