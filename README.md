# Mirro

A realtime collaborative whiteboard. Several people edit one board at once, see each other's cursors, and an AI facilitator can cluster sticky notes, turn text into diagrams, turn dictated ideas into notes, summarise a board and leave comments on it as a reviewer. A board can start from a template (retro, user journey, brainstorm) and be exported as PNG, SVG or PDF.

[ARCHITECTURE.md](ARCHITECTURE.md) explains how it works: merging edits, storing boards, and undoing AI edits.

## Prerequisites

- Node 24 (see `.nvmrc`)
- pnpm 11.18.0
- Docker (for Postgres and Redis)

## Getting started

```sh
pnpm install
pnpm dev
```

`pnpm dev` creates `.env` from `.env.example` if it is missing, starts Postgres and Redis, runs database migrations, then starts every service.

The AI features need a Groq key. Create one at console.groq.com, turn on Zero Data Retention under Data Controls, and put it in `.env` as `GROQ_API_KEY`. Without it everything else works, and AI requests say that the AI is not set up.

## Services and ports

| Service                               | Package        | Port | Notes                         |
| ------------------------------------- | -------------- | ---- | ----------------------------- |
| Web (Vite + React + react-konva)      | `apps/web`     | 5173 | http://localhost:5173         |
| API (Fastify)                         | `apps/api`     | 4000 | `GET /health`                 |
| Sync (Hocuspocus, Yjs over WebSocket) | `apps/sync`    | 4001 | `GET /health`                 |
| Worker (BullMQ, AI jobs)              | `apps/worker`  | none | queue `ai`                    |
| Postgres 17                           | docker-compose | 5433 | user, password and db `mirro` |
| Redis 7                               | docker-compose | 6380 | `noeviction` policy           |

## Scripts

| Script                              | What it does                                          |
| ----------------------------------- | ----------------------------------------------------- |
| `pnpm dev`                          | Ensure `.env`, start infra, migrate, run all services |
| `pnpm infra:up` / `pnpm infra:down` | Start or stop Postgres and Redis                      |
| `pnpm db:generate`                  | Generate Drizzle migrations from the schema           |
| `pnpm db:migrate`                   | Apply Drizzle migrations                              |
| `pnpm db:studio`                    | Open Drizzle Studio                                   |
| `pnpm build`                        | Build every package                                   |
| `pnpm typecheck`                    | Type-check every package                              |
| `pnpm lint`                         | ESLint for the whole repo                             |
| `pnpm test`                         | Run tests                                             |
| `pnpm test:integration`             | API + sync + Postgres tests; needs `pnpm infra:up`    |
| `pnpm test:e2e`                     | Browser tests on their own local stack; see below     |
| `pnpm seed:board`                   | Create a 2,000-object board and print a share link    |
| `pnpm format` / `pnpm format:check` | Prettier write or check                               |

## Browser tests

`pnpm test:e2e` builds the app and tests it in Chromium: six people editing at once, working offline, loading 2,000 objects, the AI with undo, exporting a board, templates, and the roles. It needs `pnpm infra:up`, and once:

```sh
pnpm --filter @mirro/e2e exec playwright install chromium
```

It starts its own services on ports 5273, 4100, 4101 and 4199, with their own database, so `pnpm dev` can keep running. A stand-in answers for Groq.

To test a deployed site that has `EVAL_HOOKS=1`:

```sh
E2E_BASE_URL=https://board.example.com pnpm test:e2e
```

That deletes the boards it makes, but leaves their test users behind. It skips sign-up, and also the AI test unless `E2E_REMOTE_AI=1`, which calls the real model. `E2E_LOAD_BUDGET_MS` changes the 2,000 ms allowed for the big board.

GitHub runs every check on each push to `main` and each pull request (`.github/workflows/ci.yml`).

## Deploying

One Ubuntu server runs everything with Docker Compose, behind Caddy, on one domain. Images are built on the server from a git checkout. The server needs Git, Docker with the Compose plugin, and ports 80 and 443 (TCP, plus UDP 443) open.

1. Point a DNS `A` record for the domain at the server. An `AAAA` record is fine too, with Docker 27 or newer: older versions hide IPv6 client addresses, which would put all those users in one rate-limit bucket.
2. Clone and configure:

   ```sh
   git clone <repository-url> mirro && cd mirro
   deploy/init-env.sh board.example.com
   ```

   This writes `deploy/.env` with fresh secrets. Keep a copy somewhere safe.

3. Deploy, now and for every later release:

   ```sh
   deploy/deploy.sh
   ```

   It pulls, builds, backs up the database if one is running, and waits until the services are healthy. `--no-pull` deploys the checkout as it is.

To turn on the AI features, set `GROQ_API_KEY` in `deploy/.env` before deploying.

### Backups

`deploy/backup.sh` writes a dump into `backups/` and deletes dumps older than 14 days. To run it nightly, add this line with `crontab -e`, adjusting the path:

```
0 3 * * * /root/mirro/deploy/backup.sh >>/var/log/mirro-backup.log 2>&1
```

The dumps live on the same server, so copy them elsewhere too.

### Restoring

This replaces the whole database. The site is down until the last command finishes.

```sh
c() { docker compose -f deploy/compose.yml --env-file deploy/.env "$@"; }
c stop web api sync worker
c exec -T postgres dropdb -U mirro --force mirro
c exec -T postgres createdb -U mirro mirro
c exec -T postgres pg_restore -U mirro -d mirro --exit-on-error --single-transaction \
  < backups/mirro-YYYYMMDDTHHMMSSZ.dump
deploy/deploy.sh --no-pull
```

### Turning the test hooks off

`EVAL_HOOKS=1` exposes unauthenticated test routes for grading. Afterwards, set `EVAL_HOOKS=0` in `deploy/.env` and run `deploy/deploy.sh --no-pull`.
