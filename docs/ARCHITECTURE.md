# LayoutGuard AI — Architecture Overview

LayoutGuard AI is a security-first visual QA and layout regression monitoring SaaS for web agencies and SaaS teams.

## Monorepo Layout
- `apps/api`: Express 5 REST API (auth, workspaces, projects, pages, incidents, channels, reports, webhooks)
- `apps/worker`: Isolated Playwright worker (job claim via `SKIP LOCKED`, deterministic diff, Vision AI, outbox notifier, retention)
- `apps/dashboard`: React + Vite + TypeScript SPA
- `packages/config`: Zod-validated environment configuration
- `packages/contracts`: Shared Zod request/response schemas and TypeScript types
- `packages/security`: AES-256-GCM crypto, SHA-256/HMAC tokens, SSRF IP/DNS guard, Pino redaction
- `packages/db`: Role-based pg pools, `withTenant()`, migration runner
- `packages/browser`: Isolated Playwright capture + DOM/console/network diagnostics
- `packages/diff`: Pixel/SSIM and DOM structural comparison
- `packages/ai`: Provider-agnostic `VisionAnalyzer`, prompt hardening, Golden Eval runner
- `packages/observability`: Structured Pino logging and metrics helpers
- `database/`: Numbered SQL migrations (`0000`–`0003`+) and SQL test suite

## Two-Stage Pipeline
1. **Stage 1 (Deterministic, $0 AI cost):** Desktop (1440x900) + Mobile (390x844) WebP capture, DOM structural signature, console errors, >=500 / blocked critical network failures, pixel diff vs approved baseline.
2. **Stage 2 (Semantic Vision AI):** Triggered only when deterministic thresholds or DOM/error signals fire. Outputs strict Zod-validated `VisionFinding[]`. Dynamic noise is suppressible only when no deterministic critical failure exists.
