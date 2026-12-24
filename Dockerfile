# Targets: `server` (api, sync, worker, migrate) and `web` (Caddy with the built client).

FROM node:24-bookworm-slim AS base
ENV CI=true
RUN npm install -g pnpm@11.18.0
WORKDIR /app

FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/sync/package.json apps/sync/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/db/package.json packages/db/
COPY packages/shared/package.json packages/shared/
COPY tests/package.json tests/
COPY e2e/package.json e2e/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @mirro/api --filter @mirro/sync --filter @mirro/worker build

# Vite writes these URLs into the bundle, so only this stage depends on the domain.
FROM build AS web-build
ARG VITE_API_URL
ARG VITE_SYNC_URL
RUN if [ -z "$VITE_API_URL" ] || [ -z "$VITE_SYNC_URL" ]; then \
      echo 'The web build needs --build-arg VITE_API_URL and VITE_SYNC_URL.' >&2; exit 1; \
    fi
RUN pnpm --filter @mirro/web build

FROM base AS server
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/sync/package.json apps/sync/
COPY apps/worker/package.json apps/worker/
COPY packages/db/package.json packages/db/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --prod --store-dir /tmp/pnpm-store \
      --filter '@mirro/api...' --filter '@mirro/sync...' --filter '@mirro/worker...' \
    && rm -rf /tmp/pnpm-store
# The migration runs from TypeScript source through tsx.
COPY tsconfig.base.json ./
COPY packages packages
COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=build /app/apps/sync/dist apps/sync/dist
COPY --from=build /app/apps/worker/dist apps/worker/dist
ENV NODE_ENV=production
USER node

FROM caddy:2-alpine AS web
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=web-build /app/apps/web/dist /srv
