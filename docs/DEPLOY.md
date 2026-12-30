# Production Deployment (Native Ubuntu VPS — No Docker)

## 1. Environment Separation (Strict Least Privilege)
- `/etc/layoutguard/api.env` (mode `0600`, owner `root:layoutguard-api`):
  - Contains `DATABASE_URL_API`, `SESSION_HASH_PEPPER`, `ADMIN_API_TOKEN`, `METRICS_TOKEN`, `CHANNEL_ENCRYPTION_KEY_V1`, `RAZORPAY_*`, `EMAIL_*`, `R2_*`, `WEB_ORIGIN`, `APP_ORIGIN`, `API_ORIGIN`, `COOKIE_SECURE=true`, `SESSION_COOKIE_NAME=__Host-session`.
  - **NEVER** include `DATABASE_URL_ADMIN` or `DATABASE_URL_MIGRATOR`.
- `/etc/layoutguard/worker.env` (mode `0600`, owner `root:layoutguard-worker`):
  - Contains `DATABASE_URL_WORKER`, `CHANNEL_ENCRYPTION_KEY_V1`, `VISION_PROVIDER`, `VISION_MODEL`, `VISION_API_KEY`, `R2_*`, `EMAIL_*`, `PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright`, `WORKER_CONCURRENCY`, `WORKER_MAX_RSS_MB`.
  - **NEVER** include `DATABASE_URL_ADMIN` or `DATABASE_URL_MIGRATOR`.

## 2. Migrations (One-Shot Service)
Run migrations via a dedicated `layoutguard-migrate.service` or manual script using `/etc/layoutguard/migrate.env` (`DATABASE_URL_MIGRATOR` only, mode `0600`, owner `root:root`).

## 3. Playwright Chromium (Shared Read-Only Path)
```bash
sudo PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright npx playwright install --with-deps chromium
sudo chmod -R a+rX /opt/ms-playwright
```
Verify as the worker OS user:
```bash
sudo -u layoutguard-worker PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright pnpm check:browser
```

## 4. Caddy Reverse Proxy (Public `/metrics` Blocked)
```caddyfile
api.layoutguard.ai {
  handle /metrics* {
    respond 404
  }
  reverse_proxy 127.0.0.1:3001
}
```

## 5. AI Data Handling Policy
Production customer screenshots contain proprietary UI and potentially sensitive data. Free-tier AI keys that retain or train on inputs are forbidden in production; configure a paid tier / zero-data-retention key for `VISION_PROVIDER` (`gemini` or `openai`).

## 6. Startup Preflight
Both services must pass `pnpm preflight` and `pnpm check:prod` before entering active traffic.

## 7. Low-Budget Ubuntu 24.04 VPS Setup (1–2 GB RAM + Free Neon/R2/Resend)
To run LayoutGuard AI reliably for under ₹2,000/year:
1. Add a 2 GB swapfile so Playwright Chromium captures never hit OOM on a 1 GB VPS:
   ```bash
   sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
   echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
   ```
2. Use **Neon Postgres (Free)** for `DATABASE_URL_*`, **Cloudflare R2 (Free 10 GB)** for `ARTIFACT_STORE=r2`, and **Resend (Free 3,000 emails/mo)** for `EMAIL_PROVIDER=resend` + `EMAIL_API_KEY`.
3. Keep `WORKER_CONCURRENCY=1` and `WORKER_MAX_RSS_MB=768` on 1–2 GB VPS instances.
4. Build static dashboard assets (`pnpm --filter @layoutguard/dashboard build`) and serve `apps/dashboard/dist` directly from **Cloudflare Pages ($0)** or Caddy `file_server` with SPA fallback (`try_files {path} /index.html`).
