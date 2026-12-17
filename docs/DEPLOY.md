# Single-VPS Deployment Guide (Oracle Always Free / Hetzner 4 GB RAM)

## 1. Prerequisites (Accounts You Need)
1. **Domain** (`.com` on Cloudflare Registrar / Porkbun): point DNS `A` records for `app.<yourdomain>` and `api.<yourdomain>` to your VPS public IP.
2. **Ubuntu 22.04/24.04 VPS** (Oracle Cloud Always Free ARM 24 GB RAM or Hetzner CX22 4 GB RAM). Open ports `22`, `80`, `443`.
3. **Resend (`resend.com`)** API key for verification & alert emails.
4. **Razorpay (`razorpay.com`)** `KEY_ID`, `KEY_SECRET`, and `WEBHOOK_SECRET` (`https://api.<yourdomain>/v1/webhooks/razorpay`).

## 2. Server Setup (Copy-Paste on Ubuntu VPS)
```bash
# Install Docker & Node 22 + pnpm
curl -fsSL https://get.docker.com | sh
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
sudo npm install -g pnpm

# Clone repo and build dashboard static bundle
git clone <your-repo-url> layoutguard && cd layoutguard
cp .env.example .env
# Edit .env with strong random secrets, APP_DOMAIN, APP_ORIGIN, API_ORIGIN, COOKIE_SECURE=true,
# SESSION_COOKIE_NAME=__Host-session, EMAIL_PROVIDER=resend, VISION_PROVIDER=gemini, RAZORPAY_* keys.
pnpm install --frozen-lockfile
VITE_API_ORIGIN="https://api.<yourdomain>" pnpm --filter @layoutguard/dashboard build
```

## 3. Start Database, Run Migrations, Launch Production Stack
```bash
docker compose -f docker-compose.prod.yml up -d postgres
# Wait 10s, then apply 0000..0006 migrations against postgres container
for f in database/migrations/*.sql; do
  docker compose -f docker-compose.prod.yml exec -T postgres psql -U postgres -d layoutguard < "$f"
done

# Start API, Playwright Worker, and Caddy (auto-HTTPS)
APP_DOMAIN="<yourdomain>" docker compose -f docker-compose.prod.yml up -d --build
```
