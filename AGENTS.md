# AGENTS.md

Orientation for anyone, human or AI, working on this repo. `PLAN.md` holds the full design and the stage plan, and `README.md` covers setup, scripts and deploying. When you change behaviour described here, update this file in the same commit.

## What Mirro is

A realtime collaborative whiteboard. The deadline is production by 2026-12-25.

| Part              | Job                                                                         |
| ----------------- | --------------------------------------------------------------------------- |
| `apps/web`        | React + react-konva canvas, with an IndexedDB copy of the board for offline |
| `apps/api`        | Fastify REST: login, workspaces, boards, roles, comments, versions          |
| `apps/sync`       | Hocuspocus (Yjs over WebSocket): live edits, saving, version snapshots      |
| `apps/worker`     | BullMQ worker for AI jobs. Only a shell until S4                            |
| `packages/shared` | Zod schemas, roles, limits, and the Yjs board helpers                       |
| `packages/db`     | Drizzle schema, migrations and access queries                               |
| `tests`           | Integration tests against real Postgres, API and sync; the board seeder     |

## Rules that must not be broken

1. **Every change to a board goes through its Y.Doc on the sync server.** Never write board objects to Postgres. The API uses sync's internal endpoints.
2. **Zod for all validation, always `safeParse`, never `parse`.** Validate at every boundary (see `PLAN.md` section 2).
3. **Roles are enforced on the server**, on both REST and the socket. Hiding a button is not a permission check.
4. **Sync runs as one instance until S6.** Boards live in that process's memory.
5. **Production data is real.** Migrations must be safe on existing rows.
6. **The LLM provider is not chosen yet.** Do not pick one without asking.
7. **The API and sync URLs stay configurable**, because the web app may move to another host.
8. **The eval hooks in `PLAN.md` section 10 are a fixed contract.** Do not change their shape.
9. **Never commit secrets or server access details.** This repo is public.

## Product limits

| Limit                | Value                                  | Constant in `packages/shared/src/api.ts` |
| -------------------- | -------------------------------------- | ---------------------------------------- |
| Boards per workspace | 5                                      | `MAX_BOARDS_PER_WORKSPACE`               |
| Workspaces per owner | 3, plus the default one made at signup | `MAX_EXTRA_WORKSPACES`                   |
| People per workspace | 20, besides the creator                | `MAX_WORKSPACE_MEMBERS`                  |

- The API enforces them all and answers 409. It locks the workspace or user row before counting, so parallel requests cannot go over.
- The people limit counts everyone with access to the workspace or any of its boards, plus invited emails that have not signed up, each person once. Joining through a share link counts too.
- Only workspaces a person created count. Workspaces they were invited to do not, even as an owner.
- Anything already over a limit keeps working; only creating more is refused.

## Access

- Roles, strongest first: owner, editor, commenter, viewer. Commenters can comment but not edit; viewers only read.
- A workspace has one creator, who cannot be removed or demoted, and any number of members with the owner role.
- An explicit board role replaces the workspace role on that board, except that workspace owners own every board.
- **Adding an email that has no account stores a pending invite** (`invites` table). Signing up with that email turns it into a membership. There is no invite link, so another email cannot use it. Mirro sends no email, so the owner has to tell the person.
- **A share link works for anyone who has it**, until it is revoked or expires. It can never grant ownership. Revoking it does not remove people who already joined.
- **Signup does not check that a person owns their email address**, so whoever registers an invited email first gets its access. Closing this needs email verification.
- Someone removed from an open board loses it at once, and their browser deletes its local copy.

## What is built

- **S0–S1:** monorepo, login, workspaces, boards, roles, share links, live sync, saving with compaction, eval hooks.
- **S2:** canvas with six object types, cursors, per-user undo, offline editing, dark mode, default workspace.
- **S2.5:** production deploy with Docker Compose behind Caddy.
- **S3:** share dialog, version history, 2,000-object performance, comments, mentions, notifications.
- **After S3:** the product limits above, pending email invites, a workspace members dialog, a delete button for board owners, a dotted canvas background, dragging out rectangles, ellipses and frames to size (`dragBox` in `geometry.ts`), see-through fill colours for shapes, and picking the shape before placing it.
- **S3.5:** the "sticky wall" look, forest green in light and charcoal with lime in dark: a split sign-in page with an illustration, a boards page with a workspace sidebar and cards, and a canvas in the same colours.

Next: S4 (AI facilitator), S5 (hardening), S6 (extras).

## Decisions worth knowing

- **Restore runs in the browser** as one forward transaction (`restoreObjects`), so it syncs live and Ctrl+Z undoes it. There is deliberately no restore endpoint. The current board is saved as a named version first.
- **An automatic version stores the board from before the save that triggers it**, so "select all, delete" can be recovered. It happens at most every 10 minutes and the newest 50 are kept. Named versions are kept for ever.
- **Sticky notes are a fixed size in the UI, on purpose.** A selection that includes one cannot be resized.
- **Comments live in Postgres, not in the Y.Doc.** The socket only says "comments changed" or "notification", and browsers refetch over REST.
- **Canvas speed** comes from drawing only what is visible, keeping unchanged objects identical so memoized shapes skip rendering, and dropping text and shadows below 25% zoom. Keep those properties when you touch `ObjectsLayer.tsx`, `object-store.ts` or `viewport.ts`.
- **Hocuspocus sends "access removed" as a message on a socket that stays open**, so `useBoardSession.ts` handles it itself.
- **Colours live in two places.** Pages and the canvas background use the variables in `apps/web/src/index.css`; Konva cannot read those, so canvas objects use `board/palette.ts` and `board/sticky.ts`. Change both, for light and dark. Boards store pen and shape fill colours as values, so do not change those; sticky colours are stored by name. New notes are `lime`; the name `default` means yellow and must stay so, because older notes use it. The main colour is lime in dark, so text on it uses `--on-color`, never plain white.
- **A board card's cover is decoration made from the board's id** (`board-cover.ts`). It does not show what is on the board.

## Working here

- `pnpm dev` starts everything. Someone may already be running it, so do not stop servers you did not start.
- Before calling work done, run `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:integration` (needs `pnpm infra:up`) and `pnpm format:check`.
- New behaviour needs a test. Check visible changes in a browser, and anything about sharing with two accounts.
- Opus plans and reviews; Sonnet (complex) and Haiku (simple) subagents write the code.
- Ask before committing, pushing to `main` or deploying.

## Known gaps

- When a board is deleted, other people's browsers keep their local copy of it, which the app no longer shows.
- Someone removed while their board is closed keeps the local copy in their browser.
- The Space key does not activate a focused button on the board page, because the canvas uses it to pan.
- Two people can get the same cursor colour.
