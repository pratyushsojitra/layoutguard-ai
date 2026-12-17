# LayoutGuard AI

Security-first visual QA and layout regression monitoring for agencies and SaaS teams.

## Prerequisites
- Node.js 22+ (Active LTS)
- `pnpm` 12+
- Docker Desktop (for local PostgreSQL 16 + Mailpit)

## Quick Start
```bash
cp .env.example .env
pnpm install
pnpm db:up
pnpm build
pnpm test
```

## Milestones
- **M0**: Monorepo, strict TS, ESLint/Prettier, Zod env config, Docker Compose, CI, docs skeleton
- **M1–M8**: DB migrations & RLS -> Auth/Tenancy -> Projects/Pages -> Browser Capture -> Diff & Queue -> Vision AI -> Alerts & Reports -> Hardening & Beta
