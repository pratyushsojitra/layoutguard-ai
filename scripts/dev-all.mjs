import { spawn } from 'node:child_process';

const services = [
  { name: 'API', filter: '@layoutguard/api' },
  { name: 'WORKER', filter: '@layoutguard/worker' },
  { name: 'WEB', filter: '@layoutguard/dashboard' },
];

const children = [];

for (const svc of services) {
  const child = spawn('pnpm', ['--filter', svc.filter, 'dev'], {
    stdio: ['inherit', 'pipe', 'pipe'],
    shell: true,
  });
  child.stdout.on('data', (d) => process.stdout.write(`[${svc.name}] ${d}`));
  child.stderr.on('data', (d) => process.stderr.write(`[${svc.name}] ${d}`));
  children.push(child);
}

function shutdown() {
  for (const c of children) {
    c.kill();
  }
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
