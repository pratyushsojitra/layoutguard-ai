# LayoutGuard AI — Engineering Rules & Context

## Non-Negotiable Architecture Rules
1. **TypeScript Strict:** `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, `useUnknownInCatchVariables: true`. Zero `any`.
2. **Database:** PostgreSQL 16 is the single source of truth (tenancy, jobs via `SKIP LOCKED`, outbox, baselines, incidents). No Redis/Kafka in MVP.
3. **Least-Privilege Roles:** `ra_migrator` (migrations only), `ra_dashboard` (API under RLS + `withTenant()`), `ra_worker` (jobs/capture/outbox), `ra_public_audit` (isolated public audit schema only). Never use superuser or `BYPASSRLS` in runtime apps.
4. **Tenant Isolation:** Every authenticated workspace query MUST run inside `withTenant(pool, userId, workspaceId, fn)` which sets transaction-local `app.user_id` and `app.workspace_id`. Never trust workspace IDs from request bodies.
5. **Two-Stage Detection:** Stage 1 deterministic check (pixel/DOM/console/network) runs first; skip Vision AI when unchanged. Stage 2 Vision AI is advisory only and Zod-validated; deterministic critical errors override AI "no bug" verdicts.
6. **SSRF Boundary:** Validate every target URL, redirect, and subresource against private/loopback/link-local/metadata IP ranges AND enforce container egress firewall in production.
7. **Secrets & Logging:** AES-256-GCM with per-record nonce & AAD; SHA-256 hash for tokens/sessions; Pino redaction for cookies, auth headers, webhook secrets, and tokens.
8. **Milestones:** Work M0 -> M8 in order. Run tests after each milestone and never claim passing checks without running them.
