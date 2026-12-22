# LayoutGuard AI

Security-first visual QA and layout regression monitoring for agencies and SaaS teams.

## Prerequisites
- Node.js 22+ (Active LTS)
- `pnpm` 10+
- Native PostgreSQL 16 (no Docker required)

## Quick Start (Native Postgres, No Docker)
```bash
cp .env.example .env
# Set DATABASE_URL_ADMIN with your local postgres password
pnpm install
pnpm db:setup
pnpm build
pnpm test
pnpm db:test
```
In development, `EMAIL_PROVIDER=console` logs verification/alert emails directly to the terminal (no Mailpit required).

## Key Scripts
- `pnpm db:setup`: Creates database + least-privilege roles (`ra_migrator`, `ra_dashboard`, `ra_worker`, `ra_public_audit`) and runs migrations `0000`–`0012`.
- `pnpm db:reset`: Drops and recreates the dev database, then runs `db:setup`.
- `pnpm db:test`: Runs `database/tests/tests.sql` against `layoutguard_test` using the `pg` driver.
- `node scripts/backup.mjs` / `node scripts/restore-drill.mjs`: Encrypted `pg_dump` backup & restore verification.
