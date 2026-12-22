# LayoutGuard AI

**Low-noise visual QA, deterministic layout regression detection, and continuous availability monitoring for SaaS teams and digital agencies.**

LayoutGuard AI pairs a two-stage detection pipeline (deterministic pixel/DOM/network/layout checks followed by schema-validated Vision AI) with a strict multi-tenant PostgreSQL 16 backend—running natively without containers or Redis.

---

## Architecture Overview

```mermaid
flowchart LR
  UI["React Dashboard (Vite)"] -->|"Cookie Session + CSRF"| API["Express API (ra_dashboard)"]
  API -->|"withTenant() RLS"| PG[("PostgreSQL 16<br/>SKIP LOCKED Queue + Outbox + RLS")]
  API -->|"Isolated Pool"| PUB["ra_public_audit"]
  Worker["Worker Daemon (ra_worker)"] -->|"Claim Jobs + Scheduler"| PG
  Worker -->|"Pinned DNS Proxy"| PW["Playwright Chromium"]
  Worker -->|"Stage 2 (Only on Change)"| AI["Vision AI (Zod-validated)"]
  Worker -->|"S3 / Local Store"| ART["ArtifactStore (Baselines, Diffs, Previews)"]
  Worker -->|"Outbox / Digest"| NOTIFY["Email (Console / SMTP / Resend) & Slack"]
```

### Core Engineering Highlights

- **Two-Stage Low-Noise Detection (`@layoutguard/diff` + `@layoutguard/ai`)**:
  - **Stage 1 (Deterministic Gate)**: Full-page + mobile captures after font stabilization (`document.fonts.ready`), lazy-load scrolling, and caret/animation suppression. Evaluates structural DOM signatures, pixel diffs (height-padded), layout issues (horizontal overflow, clipped CTAs, broken images, small tap targets), missing critical selectors, and baseline-diffed console/network signatures (ignoring configurable third-party noise hosts).
  - **Stage 2 (Advisory Vision AI)**: Invoked only when deterministic checks indicate meaningful visual/structural change, bounded by per-workspace monthly limits (`workspaces.monthly_ai_limit`), global daily budgets (`AI_GLOBAL_DAILY_BUDGET_CALLS`), circuit breakers, and strict Zod output validation. Critical deterministic failures cannot be overridden by AI.
- **Strict Multi-Tenant PostgreSQL Security**:
  - Separate least-privilege database roles: `ra_migrator` (schema migrations only), `ra_dashboard` (API under fail-closed RLS via `withTenant()`), `ra_worker` (bounded background job processing), and `ra_public_audit` (isolated `public_audit` schema only).
  - Sensitive channel credentials and staging auth cookies/headers are encrypted with AES-256-GCM (`CHANNEL_ENCRYPTION_KEY_V1`) and record-scoped AAD; `ra_dashboard` has zero `SELECT` privileges on ciphertext/nonce columns.
- **SSRF Defense-in-Depth (`@layoutguard/browser` + `@layoutguard/security`)**:
  - Local HTTP CONNECT forwarding proxy resolves DNS, validates every resolved IP against private/loopback/link-local/metadata ranges, and connects directly to the pinned IP (preventing DNS rebinding), while Chromium disables independent DNS resolution (`--host-resolver-rules`).
- **Native PostgreSQL Job Queue & Retention (`apps/worker`)**:
  - Priority `SKIP LOCKED` queue with per-tenant round-robin fairness, lease heartbeats, exponential backoff with jitter, dead-letter tracking, cron scheduling (`cron-parser` with per-page timezones and plan intervals), incident auto-resolution, outbox notifications (with daily 08:00 UTC digest option), and batched artifact retention (`app.artifacts`).
- **Razorpay Billing & GST Invoicing (`apps/api/src/routes/billing.ts`)**:
  - Supports both Razorpay Subscriptions and Orders, transactional webhook deduplication via `SECURITY DEFINER` SQL handlers, 3-day payment-failure grace periods, full-refund downgrades, GSTIN/billing-state capture, financial-year invoice sequences, and downloadable PDF invoices.

---

## Monorepo Structure

```text
.
├── apps/
│   ├── api/                 # Express REST API (auth, workspaces, projects, pages, billing, metrics)
│   ├── worker/              # Background job processor, cron scheduler, outbox notifier, retention
│   └── dashboard/           # React + Vite SPA (monitoring UI, diff viewer, billing, public audit)
├── packages/
│   ├── ai/                  # Vision AI providers, circuit-breaker helpers, Golden Eval harness
│   ├── browser/             # Isolated Playwright runner, pinned-DNS SSRF proxy, Local/R2 ArtifactStore
│   ├── config/              # Strict Zod environment loader & production safety checks
│   ├── contracts/           # Shared schemas & single-source plan catalog (Starter/Solo/Agency/Team)
│   ├── db/                  # pg pools, withTenant/withUser helpers, forward migration runner
│   ├── diff/                # Pixelmatch comparison, DOM structural hashing, Stage-1 severity gate
│   └── security/            # Argon2id hashing, AES-256-GCM crypto, SSRF IP/URL validators
├── database/
│   ├── migrations/          # Forward-only SQL migrations (0000_roles.sql .. 0019_channel_digest_grants.sql)
│   └── tests/               # SQL role privilege & RLS boundary verification suite (tests.sql)
├── docs/                    # ARCHITECTURE.md, DECISIONS.md, DEPLOY.md (Ubuntu systemd/Caddy), RUNBOOKS.md
├── scripts/                 # db-setup.mjs, db-reset.mjs, db-test.mjs, backup.mjs, restore-drill.mjs
└── tests/integration/       # Real-Postgres integration tests running under ra_dashboard/ra_worker roles
```

---

## Prerequisites

- **Node.js** 22+ (LTS; CI verified on Node 24)
- **pnpm** 10+ (`12.9.1` configured via `packageManager`)
- **PostgreSQL 16** running natively on `localhost:5432` (no Redis or external queue required)

---

## Local Setup (Windows PowerShell / Linux)

1. **Install dependencies and configure environment:**
   ```bash
   cp .env.example .env
   # Edit .env and set DATABASE_URL_ADMIN to your local postgres superuser URL
   pnpm install
   ```

2. **Initialize database, roles, and run migrations:**
   ```bash
   pnpm db:setup
   pnpm db:test
   ```
   > `pnpm db:setup` creates the `layoutguard` database, configures `ra_migrator`, `ra_dashboard`, `ra_worker`, and `ra_public_audit` idempotently, and runs all migrations (`0001`–`0019`).
   > `pnpm db:test` runs `database/tests/tests.sql` via Node `pg` to verify least-privilege grants and RLS policies.

3. **Build packages and install Playwright Chromium:**
   ```bash
   pnpm build
   pnpm --filter @layoutguard/browser exec playwright install chromium
   ```

4. **Start local development:**
   ```bash
   pnpm dev
   ```
   In development, `EMAIL_PROVIDER=console` prints verification and alert emails directly to the terminal.

---

## Verification & Scripts

| Command | Description |
| --- | --- |
| `pnpm lint` | ESLint across all packages and apps (strict TypeScript, zero `any`) |
| `pnpm build` | Compile all TypeScript workspace packages and Vite dashboard bundle |
| `pnpm typecheck` | Run `tsc --noEmit` across every workspace package |
| `pnpm test` | Run all unit tests across packages and apps |
| `pnpm test:integration` | Spin up throwaway DBs and run real-Postgres tests as `ra_dashboard`/`ra_worker`/`ra_public_audit` |
| `pnpm db:setup` | Idempotently create DB/roles and apply pending SQL migrations |
| `pnpm db:reset` | Drop and recreate the local dev DB and apply all migrations cleanly |
| `pnpm db:test` | Execute `database/tests/tests.sql` security & schema assertions |
| `pnpm preflight` / `pnpm check:prod` | Validate production configuration invariants |
| `node scripts/backup.mjs` | Create encrypted `pg_dump` backup (`scripts/restore-drill.mjs` verifies restore) |

---

## Environment Variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL_ADMIN` | Setup/Tests | Superuser Postgres URL for `db:setup` / `db:reset` / integration harness |
| `DATABASE_URL_MIGRATOR` | Migrations | `ra_migrator` connection string |
| `DATABASE_URL_API` | API | `ra_dashboard` runtime URL (`NOBYPASSRLS`) |
| `DATABASE_URL_WORKER` | Worker | `ra_worker` runtime URL |
| `DATABASE_URL_PUBLIC_AUDIT` | Public Audit | `ra_public_audit` isolated pool URL |
| `APP_ORIGIN` / `API_ORIGIN` | Yes | Exact web & API origins for CORS and CSRF validation |
| `SESSION_HASH_PEPPER` | Yes | 32+ char secret for HMAC/token hashing |
| `CHANNEL_ENCRYPTION_KEY_V1` | Yes | 32-byte base64 AES-256-GCM key for channels and project auth credentials |
| `ADMIN_API_TOKEN` / `METRICS_TOKEN` | Prod | Bearer/header tokens protecting `/v1/admin/ai-spend` and `/metrics` |
| `ARTIFACT_STORE` | Yes | `local` (`ARTIFACT_LOCAL_DIR`) or `r2` (Cloudflare R2 S3-compatible bucket) |
| `EMAIL_PROVIDER` | Yes | `console` (dev), `smtp`, or `resend` (`EMAIL_API_KEY`) |
| `VISION_PROVIDER` / `VISION_MODEL` | Yes | `mock`, `gemini`, or `openai` with `VISION_API_KEY` & `AI_GLOBAL_DAILY_BUDGET_CALLS` |
| `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` | Billing | Razorpay Orders/Subscriptions + `RAZORPAY_WEBHOOK_SECRET` |

---

## Documentation & Production Deployment

- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) — System boundaries, tenant isolation, and job state machines
- [docs/DECISIONS.md](./docs/DECISIONS.md) — Architectural decision records and Golden Eval precision/recall benchmarks
- [docs/DEPLOY.md](./docs/DEPLOY.md) — Native Ubuntu VPS setup (PostgreSQL 16, systemd units, Caddy reverse proxy, unprivileged worker user, nftables egress rules)
- [docs/RUNBOOKS.md](./docs/RUNBOOKS.md) — Incident response, backup/restore drills, and queue recovery
