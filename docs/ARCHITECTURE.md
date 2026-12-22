# LayoutGuard AI — Architecture Overview

LayoutGuard AI is a security-first visual QA and layout regression monitoring SaaS for web agencies and SaaS teams.

## Monorepo Layout
- `apps/api`: Express 5 REST API (auth, workspaces, projects, pages, incidents, channels, reports, Razorpay billing, `/healthz`, `/readyz`, `/metrics`)
- `apps/worker`: Isolated Playwright worker (round-robin `SKIP LOCKED` job claim, deterministic diff, Vision AI with quota/budget guards, outbox notifier, retention, expiry downgrade, public audits)
- `apps/dashboard`: React + Vite + TypeScript SPA
- `packages/config`: Zod-validated environment configuration
- `packages/contracts`: Shared Zod request/response schemas and TypeScript types
- `packages/security`: AES-256-GCM crypto with AAD, SHA-256/HMAC tokens, SSRF IP/DNS guard, Pino redaction
- `packages/db`: Role-based pg pools, `withTenant()`, migration runner
- `packages/browser`: Isolated Playwright capture, local HTTP CONNECT SSRF forwarding proxy (`SsrfForwardingProxy`), `LocalArtifactStore` & `R2ArtifactStore`
- `packages/diff`: Padding-aware PNG pixel diff (`height_changed`) and bucketed DOM structural signature
- `packages/ai`: Provider-agnostic `VisionAnalyzer`, Gemini 429/5xx retry + token tracking, prompt hardening, 20-pair Golden Eval harness
- `database/`: Numbered SQL migrations (`0000`–`0012`) and SQL test suite (`tests.sql`)

## Two-Stage Pipeline
1. **Stage 1 (Deterministic, $0 AI cost):** Desktop (1440x900) + Mobile (390x844) full-page (capped 12000px) PNG capture through `SsrfForwardingProxy`, bucketed DOM structural signature, baseline-diffed console errors, >=500 critical network failures, layout issues (`horizontal_overflow`, `clipped_cta`, `broken_images`, `small_tap_target`), and padding-aware pixel diff.
2. **Stage 2 (Semantic Vision AI):** Triggered only when deterministic thresholds or DOM/error signals fire and workspace + global AI quotas allow. Outputs strict Zod-validated `VisionFinding[]` with tiered deterministic severity overrides.
