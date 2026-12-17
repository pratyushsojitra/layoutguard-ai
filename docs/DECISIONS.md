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
| D-010 | Position as "low-noise, evidence-backed visual QA" | Honest engineering claim backed by measured Golden Eval precision/recall rather than an impossible "zero false positives" promise. |
