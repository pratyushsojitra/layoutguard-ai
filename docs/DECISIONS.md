# Architecture Decision Log

| ID | Decision | Rationale & Trade-off |
| --- | --- | --- |
| D-001 | Postgres `SKIP LOCKED` + lease for job queue | Zero extra infra cost (no Redis/Kafka) on single small VPS; move to dedicated queue only if DB contention proves it. |
| D-002 | Single worker process, concurrency 1 on 2 GB VPS | Prevents Chromium OOM crashes; raise concurrency only after RSS benchmarks on 4 GB+. |
| D-003 | Deterministic gate before Vision AI | Keeps AI API costs near $0 for unchanged pages; DOM/critical-selector overrides catch low-pixel layout shifts. |
| D-004 | Vision AI is advisory with deterministic overrides | Prevents prompt-injection or low-confidence model outputs from hiding real console/network/DOM failures; no auto-baseline approval. |
| D-005 | App SSRF validation + DNS checks + network egress firewall | `page.route()` alone can be bypassed by DNS rebinding or browser internals; container egress firewall is the hard boundary. |
| D-006 | RLS + transaction-local `withTenant()` + composite FKs | Defense-in-depth against cross-tenant data leaks. |
| D-007 | Argon2id + opaque `__Host-session` cookie + HMAC CSRF | Strong browser session security without localStorage token exposure. |
| D-008 | `ArtifactStore` abstraction (local dev / private R2 prod) | Zero-cost local dev with identical interface to Cloudflare R2 signed URLs in production. |
| D-009 | Partial unique index on active `incidents` | `UNIQUE(workspace_id, fingerprint) WHERE status IN ('open','acknowledged')` allows recurring historical incidents without unique violations. |
| D-010 | Position as "low-noise, evidence-backed visual QA" | Honest engineering claim backed by measured Golden Eval (`packages/ai/src/eval.test.ts`, 20 synthetic pairs: 10 TP, 0 FP, 0 FN, 10 TN; precision 1.00, recall 1.00) rather than an impossible "zero false positives" promise. |
| D-011 | Native Postgres + systemd + Caddy (no Docker) | Eliminates Docker runtime overhead on small VPSs and simplifies local Windows/Linux dev via `scripts/db-setup.mjs` and `scripts/db-test.mjs`. |
| D-012 | Local HTTP CONNECT SSRF proxy with pinned IP | `--proxy-server` + `--host-resolver-rules="MAP * ~NOTFOUND , EXCLUDE 127.0.0.1"` ensures Chromium cannot bypass DNS rebinding checks; paired with `nftables` egress rules for `layoutguard-worker`. |
| D-013 | Padding-aware PNG diff & bucketed DOM hash | Prevents 100% false diffs on vertical page growth (`height_changed`) and avoids AI triggers from volatile ad/list `div` counts. |
| D-014 | Atomic workspace & global AI quota enforcement | `workspaces.monthly_ai_limit` and `ai_global_daily_budget` are decremented atomically before Gemini calls; exhausted runs still execute deterministic checks (`analysis_skipped_quota`). |
| D-015 | Postgres-backed rate limiting & tenant round-robin | `app.rate_limit_buckets` persists limits across restarts; `claimNextJob` partitions by `(workspace_id, priority)` so one noisy tenant cannot starve others. |
| D-016 | Idempotent Razorpay webhooks + GST invoices | `app.billing_webhook_events` deduplicates webhooks, `billing_mark_order_paid` enforces workspace ownership and amount/currency inside `SECURITY DEFINER`, and `app.billing_invoices` generates sequential GST invoices. |
