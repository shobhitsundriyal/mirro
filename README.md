# Mirro

A realtime collaborative whiteboard. Several people edit one board at once, see each other's cursors, and an AI facilitator can cluster sticky notes, turn text into diagrams and summarise a board.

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
| `pnpm format` / `pnpm format:check` | Prettier write or check                               |
