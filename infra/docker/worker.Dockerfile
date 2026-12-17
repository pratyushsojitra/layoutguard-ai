FROM mcr.microsoft.com/playwright:v1.51.1-noble AS base
RUN corepack enable && corepack prepare pnpm@12.9.1 --activate
WORKDIR /app

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages ./packages
COPY apps/worker ./apps/worker

RUN pnpm install --frozen-lockfile
RUN pnpm -r build

USER pwuser
CMD ["node", "apps/worker/dist/index.js"]
