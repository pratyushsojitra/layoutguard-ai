import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

const port = process.env.PORT ?? process.env.PORT_API ?? '10000';
const sharedEnv = {
  ...process.env,
  PORT_API: port,
};

console.log(`[start:free] Starting LayoutGuard API on port ${port} + Playwright Worker...`);

const apiProc = spawn(process.execPath, [resolve('apps/api/dist/server.js')], {
  stdio: 'inherit',
  env: sharedEnv,
});

const workerProc = spawn(process.execPath, [resolve('apps/worker/dist/index.js')], {
  stdio: 'inherit',
  env: sharedEnv,
});

if (process.env.SEED_DEMO_ON_BOOT === 'true') {
  setTimeout(() => {
    const seedProc = spawn(process.execPath, [resolve('scripts/seed-demo.mjs')], {
      stdio: 'inherit',
      env: sharedEnv,
    });
    seedProc.on('exit', (code) => {
      if (code !== 0) {
        console.warn(`[start:free] seed-demo exited with code ${code}`);
      }
    });
  }, 2000);
}

function shutdown(signal) {
  console.log(`[start:free] Received ${signal}, stopping API & Worker...`);
  apiProc.kill('SIGTERM');
  workerProc.kill('SIGTERM');
  setTimeout(() => process.exit(0), 3000);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

apiProc.on('exit', (code) => {
  console.error(`[start:free] API exited with code ${code}`);
  workerProc.kill('SIGTERM');
  process.exit(code ?? 1);
});

workerProc.on('exit', (code) => {
  console.error(`[start:free] Worker exited with code ${code}`);
  apiProc.kill('SIGTERM');
  process.exit(code ?? 1);
});
