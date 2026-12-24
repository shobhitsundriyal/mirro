# Mirro — Build Plan

Goal: get every mandatory item (M1–M6) solid, then G1/G2, then all the bonus items.
**Deadline: in production by 2026-12-25.** Work is split into stages. Each stage ends in a working state that we could demo, and we don't start the next stage until its exit check passes.

---

## 1. Decisions

| Area | Decision | Status |
|---|---|---|
| Language | TypeScript everywhere (one shared type and schema package) | ✅ |
| Repo | pnpm workspaces + Turborepo monorepo | ✅ |
| Canvas | Konva + react-konva, with our own shape components | ✅ |
| CRDT | Yjs | ✅ |
| Sync server | Hocuspocus (Yjs WebSocket server, with auth, persistence and Redis hooks) | ✅ |
| API | Fastify + Drizzle ORM + Postgres | ✅ |
| Login | Our own email + password with JWTs. No Auth.js or Clerk | ✅ |
| Queue / worker | BullMQ on Redis | ✅ |
| Validation | Zod for all schema validation, always `safeParse`, never `parse` (see Coding conventions) | ✅ |
| LLM provider | Groq's free plan: `openai/gpt-oss-120b`, with `openai/gpt-oss-20b` as backup. Behind an `LLMProvider` interface, model names are settings | ✅ |
| Deployment | One Hostinger KVM 2 VPS (2 vCPU, 8 GB). Docker Compose behind Caddy, on one domain (see section 14) | ✅ |

### Why this stack
- **Yjs + Hocuspocus**: the most proven CRDT stack. It has awareness (cursors), `UndoManager`, IndexedDB offline storage and a Redis extension for the 2-instance bonus.
- **Konva**: a Canvas2D scene graph. It handles hit-testing, the transformer (resize handles), layers and caching. We still own every shape and all of the interaction code, so it's easy to explain in the walkthrough.
- **Fastify + Drizzle**: fast, typed and light. Drizzle stores Yjs binaries as `bytea` without trouble.
- **BullMQ**: async jobs with built-in `job.updateProgress()`, which we need for "AI runs async with progress".

---

## 2. Architecture

```
            ┌──────────────────────────── Browser (apps/web) ───────────────────────────┐
            │ React + react-konva canvas │ Zustand (UI state) │ Y.Doc + y-indexeddb (offline) │
            └──────────┬───────────────────────────────┬────────────────────────────────┘
                REST (JWT)                       WebSocket (Yjs + awareness)
                       │                               │
              ┌────────▼────────┐   internal RPC   ┌───▼──────────────────┐   pub/sub   ┌──────────┐
              │  apps/api       │ ───────────────▶ │  apps/sync (×2)      │ ◀─────────▶ │  Redis   │
              │  Fastify        │  apply ops to    │  Hocuspocus          │             │ (BullMQ, │
              │  auth/roles/    │  the board doc   │  auth, persistence,  │             │  pub/sub)│
              │  comments/eval  │                  │  compaction          │             └────▲─────┘
              └───┬─────────┬───┘                  └──────────┬───────────┘                  │
                  │ enqueue │                                 │                              │
                  │         └─────────────────────────────────┼──────────────────────────────┘
              ┌───▼─────────────┐                  ┌──────────▼───────────┐
              │  Postgres       │ ◀────────────────│  apps/worker (AI)    │── LLM provider (Groq)
              │ users, boards,  │                  │  BullMQ consumer     │
              │ snapshots, ...  │                  │  applies result via  │
              └─────────────────┘                  │  sync internal RPC   │
                                                   └──────────────────────┘
```

**Rule: every board mutation goes through the Y.Doc on the sync server.** The REST eval hooks and the AI worker do not write board objects to Postgres. They call the sync server's internal endpoint (`POST /internal/boards/:id/apply`, protected by a shared secret). That endpoint uses Hocuspocus `openDirectConnection()` to apply the change in a Yjs transaction with a tagged origin. Browsers see the change live, and the brief requires this.

### Backend libraries
Versions are pinned in S0.

| Need | Library | Used by |
|---|---|---|
| HTTP server | `fastify` | api |
| Route validation | `zod` + `fastify-type-provider-zod` (confirm it uses `safeParse` in the pinned version) | api |
| Login tokens | `jose`, through one shared helper (api signs, sync verifies) | api, sync |
| Password hashing | `@node-rs/argon2` | api |
| CORS and headers | `@fastify/cors`, `@fastify/helmet` | api |
| Rate limiting | `@fastify/rate-limit`, on login and AI routes only, so the graders' parallel requests are never throttled | api |
| Logging | `pino` | api, sync, worker |
| Internal calls to sync | Node's built-in `fetch` | api, worker |
| Database | `drizzle-orm`, `drizzle-kit`, `pg` | api, sync, worker |
| Realtime | `@hocuspocus/server`, `yjs`, `@hocuspocus/extension-redis` (bonus) | sync |
| Job queue | `bullmq` + `ioredis` | api, worker |
| Diagram layout | `@dagrejs/dagre` | worker |
| Dev and build | `tsx`, `tsup` | all |
| Tests | `vitest`, Fastify `inject()`, `@hocuspocus/provider` as test clients | all |

### Coding conventions: validation
- **Zod is the only schema validation library.** Shared schemas live in `packages/shared`, and TypeScript types come from them with `z.infer`.
- **Always `safeParse` (or `safeParseAsync` for async refinements). Never `parse` or `parseAsync`.** Check `result.success` and handle the failure explicitly.
- Validate at every boundary: REST body/params/query, env vars, JWT payloads, internal RPC, stateless WebSocket messages, BullMQ job data, LLM output, and API responses in the web app.
- On failure: REST returns 400 with the field issues, WebSocket messages are dropped and logged, jobs are marked failed, and bad env vars stop the service at startup with a readable message.
- A lint rule flags `.parse()` on Zod schemas, with `JSON.parse` still allowed.

### Development workflow: which model does what
This covers how we build Mirro with Claude Code. It is separate from the LLM inside the product, which is still a TODO.

| Role | Model | Work |
|---|---|---|
| Lead | **Opus** | Thinking: architecture, breaking down stages, writing worker briefs, hard debugging, reviewing every worker's output |
| Worker, complex code | **Sonnet** subagent | CRDT and sync logic, persistence and compaction, restore diff, undo, permissions, canvas interactions, AI worker, multi-service tests |
| Worker, simple code | **Haiku** subagent | Scaffolding, config, CRUD routes, Zod schemas from a given spec, simple UI components, templates, simple unit tests, docs formatting |

- Each brief names the files to touch, the interfaces to follow, the conventions (including Zod `safeParse`) and the check that proves it is done.
- Workers run in parallel only when their files don't overlap.
- Opus reviews the diff and runs the checks before a task counts as done.
- If Haiku gets a task wrong, it moves to Sonnet. If Sonnet gets stuck, Opus works out the approach and writes a new brief.
- When unsure how complex a task is, use Sonnet.

### Repo layout
```
mirro/
  apps/web        Vite + React + react-konva
  apps/api        Fastify REST (auth, workspaces, boards, comments, eval hooks, AI job submit)
  apps/sync       Hocuspocus server
  apps/worker     BullMQ AI worker
  packages/shared zod schemas, object types, Yjs board helpers (createObject/updateObject), roles
  packages/db     Drizzle schema + migrations
  e2e/            Playwright multi-browser tests
  docker-compose.yml   postgres + redis (+ 2x sync + nginx for the bonus)
```

---

## 3. Data model

### Yjs document (one per board)
```
doc.getMap('objects')   : Y.Map<objectId, Y.Map>     // one nested map per object
   fields: id, type, variant, x, y, w, h, rotation, fill, stroke, z (fractional index string),
           text: Y.Text, parentId (frame), from/to (connector: {objectId, anchor}),
           createdBy, createdAt
doc.getMap('meta')      : title, background, etc.
doc.getMap('aiEdits')   : jobId → { kind, requestedBy, objectIds, inverse, undone }
```
- Objects live in a **map, not an array**. This avoids Y.Array move conflicts, and z-order uses a **fractional index** string.
- Each object is a nested **Y.Map**, so concurrent edits to *different fields* (A moves it, B recolours it) both survive.
- `text` is a **Y.Text**, so two people typing in the same sticky merge at the character level.

### How a conflict is resolved (walkthrough answer)
- Two users set the same field at once: if one person had already seen the other's change, the later one wins. If the two were truly concurrent, Yjs picks the one from the higher client ID. No clock is compared, and every replica picks the same winner with no coordination.
- Concurrent text edits: the YATA sequence CRDT merges both inserts, and nothing is lost.
- One user deletes while another moves: delete wins, because the entry is removed. The move edits a map that no longer exists.
- Connector to a deleted shape: the renderer hides the dangling connector. It comes back if the delete is undone.

### Postgres (Drizzle)
```
users(id, email, name, password_hash)
workspaces(id, name, owner_id)
workspace_members(workspace_id, user_id, role)
boards(id, workspace_id, title, created_by)
board_members(board_id, user_id, role)                         -- owner|editor|commenter|viewer
share_links(token, board_id, role, expires_at, revoked)
invites(id, workspace_id, board_id, email, role, created_at)    -- no account yet; board_id null = whole workspace
board_snapshots(board_id, seq_upto, state bytea, created_at)   -- latest compacted state
board_updates(id bigserial, board_id, update bytea, created_at) -- incremental Yjs updates
board_versions(id, board_id, label, state bytea, created_by, created_at) -- history points
comments(id, board_id, object_id, parent_id, author_id, body, resolved, created_at)
mentions(comment_id, user_id)
notifications(id, user_id, kind, payload jsonb, read_at, created_at)
ai_jobs(id, board_id, kind, status, progress, input jsonb, result jsonb, requested_by)
```

### How snapshots and updates are stored (walkthrough answer)
1. On every client update, Hocuspocus `onStoreDocument` (debounced at about 1s) appends the **binary Yjs update** to `board_updates`.
2. **Load** = the latest `board_snapshots.state` plus the updates after it, joined with `Y.mergeUpdates` and sent to the client in one binary. That is fast even at 2k objects.
3. **Compaction**: past 200 updates or 512 KB, encode the full doc state and write a new snapshot. Then delete the updates it covers, in one SQL transaction.
4. **Version history**: an automatic version is taken on the first save after 10 minutes without a version. It holds the board as it was stored just **before** that save, so even "select all, delete" can be recovered. The newest 50 automatic versions are kept, and named versions are kept forever. All are stored as full state blobs.
5. **Restore** runs in the browser. It fetches the version's objects, saves the current board as a named version first, then applies one **forward transaction** (`restoreObjects` in `packages/shared`) that adds, deletes and sets fields until the boards match. It goes through sync like any edit, so roles are enforced, everyone sees it live, and Ctrl+Z undoes it.

---

## 4. Permissions (M1)

| Role | Read board | Edit objects | Comment | Manage members/links |
|---|---|---|---|---|
| owner | ✅ | ✅ | ✅ | ✅ |
| editor | ✅ | ✅ | ✅ | ❌ |
| commenter | ✅ | ❌ | ✅ | ❌ |
| viewer | ✅ | ❌ | ❌ | ❌ |

- **API**: a `requireBoardRole(minRole)` preHandler on every route. It returns 403 on failure.
- **Sync**: Hocuspocus `onAuthenticate` checks the JWT and looks up the role. Commenters and viewers get `connection.readOnly = true`, so the server **drops their document updates**. They still send awareness (their cursor).
- **Share links**: `/s/:token` joins the user to the board with the link's role.
- **Auth**: simple email + password only. Passwords are hashed with argon2 and login returns a JWT. No Auth.js, Clerk, social login or guest access for now. Opening a share link while logged out goes to login/sign-up, then back to the board.
- **Tokens hold only the user ID, never the role.** The server looks the role up on every API request and on every sync connection. When a role changes or access is removed, the user's open sync connections are closed so they reconnect with the new role.

---

## 5. Canvas (M2) — our own Konva shapes

All shapes are our own React components on top of Konva primitives. The object `type`s are those below. Extra looks come from a `variant` field, which text-to-diagram uses heavily.

| type | variants / details |
|---|---|
| `sticky` | 6 colours, soft shadow, folded corner, fixed size, text shrinks to fit down to size 10, then ends in "…", author tag |
| `rect` | `rounded`, `diamond` (decision), `cylinder` (database), `cloud`, `parallelogram` (queue/IO), `server` |
| `ellipse` | circle, ellipse, `actor` (user) |
| `text` | free text, heading or body size |
| `frame` | titled container. Children (by `parentId`) move with it. Used for clusters and templates |
| `connector` | straight or elbow, arrowheads, sticks to the anchors of its shapes and follows them as they move, optional label |
| `draw` | freehand pen stroke: thin, default, thick or marker width; points stored relative to its box |

**Interactions**: infinite pan (space+drag, trackpad), zoom-to-cursor, zoom buttons and Fit (Shift+1). Click, shift-click and marquee select. A Konva `Transformer` handles move and resize, except that sticky notes are not resized. Also: duplicate, delete, copy/paste, keyboard nudge, double-click to edit text (HTML textarea overlay bound to Y.Text), and toolbar plus shortcuts (V, S, R, O, T, F, C, P for the pen, M for the comment tool), and `]` / `[` to bring forward or send backward (with Shift: to front or back). A frame also has a grip beside its top-left corner to move it by. Rectangles, ellipses and frames can be dragged out to any size (Shift for equal sides), and a plain click places one at the default size. While the Shape or Ellipse tool is active, a bar above the toolbar picks which shape it places (a circle always has equal sides), and placed rectangles and ellipses have no Style dropdown. Rectangles and ellipses, in every variant, can be given one of six see-through fill colours, as see-through as the marker pen (stored as `#rrggbbaa` in `fill`). Light and dark mode (following the system until chosen) cover the whole app; the theme is per viewer and never stored on the board.

**Undo/redo per user**: one `Y.UndoManager` per client with `trackedOrigins = {localOrigin}`. Only *your own* edits are undone, never a teammate's. A drag is grouped into one undo step with `captureTimeout` and an explicit `stopCapturing()`.

**Performance (M4/G2)**:
- **Viewport culling** is a linear scan with half a screen of margin. At 2,000 objects a spatial index is not worth it. Only changed objects are re-read from Yjs and keep their identity, so memoized shapes do not re-render. Below 25% zoom, text and shadows are skipped. Objects are not hit-tested during a pan or zoom.
- Three layers: static objects, the selection/drag layer, and a cursors layer.
- `listening(false)` on objects while panning, `perfectDrawEnabled(false)`, and bitmap caching for complex shapes.
- Remote updates are batched per animation frame. Each React shape is memoized and subscribes to its own Y.Map.
- The seed script is `pnpm seed:board`, which makes a 2,000-object board. Measured on 2026-12-22 with a production build and local servers: a cold load takes about 0.3 s. Playwright measurement (time-to-first-render, target < 2s, and pan FPS) comes in S5.

---

## 6. Realtime and offline (M3)

- **Presence**: Yjs awareness carries `{name, color, cursor (world coords), selection, viewport}`. Cursor moves are sent at most every 50 ms (20 a second). The UI shows live cursors with name tags, others' selection outlines and an avatar stack.
- **10+ editors**: comes naturally from the CRDT. We verify it with a Node script that opens 20 Yjs clients doing random edits and checks that every doc converges to the same state.
- **Offline**: `y-indexeddb` stores the doc locally. The UI shows an "Offline — changes saved locally" banner. On reconnect the provider resyncs with state vectors and the merge is automatic.
- **Tests**: Playwright with `context.setOffline(true)`. Edit on both sides, reconnect, and assert both sides have every edit.

---

## 7. Comments, mentions, notifications (M5)

- Comments and threads are stored in Postgres and pinned to an `objectId`, with a fallback to a canvas point. Pins show on the canvas. Comments are fetched over REST.
- Typing `@` autocompletes board members. Mentions are written to `mentions`, and a `notifications` row is created for each mentioned user.
- The socket only sends "comments changed" and "notification" signals for open boards, and browsers refetch over REST. The bell icon shows unread items. It also refreshes on window focus and every minute, because the boards list has no socket. Notifications for boards the user can no longer open are hidden.
- Commenters can comment but not edit. Viewers can only read. Resolve and reopen is for commenters and up. Deleting is for the comment's author or an owner.

---

## 8. AI facilitator (M6)

The flow is the same for all features:
1. The client calls `POST /api/boards/:id/ai/{cluster|diagram|summary|critique|ideas}`. The server creates an `ai_jobs` row and a BullMQ job.
2. The worker writes progress to the `ai_jobs` row, and sync passes it to the board's editors as a stateless message. A progress chip shows on the canvas.
3. The worker calls the LLM with **structured output (JSON schema)** and validates the result with Zod `safeParse`. An invalid or failed result is tried once more on the backup model, then the job is marked failed with a clear error. Limits: 100 notes per request, 10 requests per person a day, one at a time. The provider's own limits make a job wait, not fail.
4. We compute the layout ourselves, not the LLM. Clustering uses a grid of frames, and diagrams use **dagre** for layered layout. Coordinates are reliable this way.
5. The result is applied through sync's `/internal/boards/:id/aiedits` in **one Yjs transaction**, with origin `ai:<jobId>`. Sync refuses a job it has applied before.

| Feature | Output on canvas |
|---|---|
| (a) Cluster | Frames with theme labels. The selected stickies are moved into them (we change their x, y and parentId and copy nothing) |
| (b) Text → diagram | Shapes (with variants: db = cylinder, user = actor, queue = parallelogram) plus connectors, all editable |
| (c) Summary | A summary frame with a text block and action-item stickies |
| Bonus: Critique (built) | Up to 8 comments pinned on the relevant objects, authored by "Mirro AI". It changes nothing in the doc, so steps 4 and 5 do not apply |

### How the AI edit stays undoable for everyone (walkthrough answer)
- In the same transaction as the edit, sync records the **inverse** in `doc.getMap('aiEdits')[jobId]`: the objects it created, plus the previous x, y and parentId of objects it moved. That record syncs with the doc.
- Every editor sees an **"AI: Clustered 24 notes · Undo"** entry in the AI history panel. Undo applies the inverse as a normal CRDT transaction and marks `undone: true`. Then everyone sees the undo. Whoever undid it can bring it back with their own undo or redo keys.
- For the person who asked for it, Ctrl+Z also undoes the AI edit. The client keeps a combined undo stack ordered by time: `Y.UndoManager` items plus AI items.
- If someone edited an AI-created object afterwards, undo still removes or restores only the fields the AI touched. Later edits by people are kept.

---

## 9. Good-to-have and bonus

| Item | Plan |
|---|---|
| G1 Export PNG (built) | The canvas's own components on a second, hidden stage, for the board bounds at 2×, or smaller when the browser's canvas limit requires it |
| G1 Export SVG (built) | Our own serializer from the object model to SVG, sharing the shape outlines with the canvas |
| G1 Export PDF (built) | One page holding the picture as a JPEG, written by a small writer of our own instead of jsPDF: nothing to load, and it works offline |
| G1 Templates (built) | Retro (Went well / To improve / Actions frames), User journey (5 stages × 4 lanes, a note per cell), Brainstorm (Question, Ideas and Best ideas frames), each with prompt notes. Applied as one CRDT transaction and one undo step, in clear space. Picked from the header or on an empty board |
| Bonus: Redis 2 instances | `@hocuspocus/extension-redis`. docker-compose runs 2 sync instances behind nginx with round-robin. Demo: two browsers on different instances seeing each other live |
| Bonus: AI critique (built) | See section 8. It leaves comments |
| Bonus: Voice → stickies (built) | The browser's Web Speech API turns speech into text, which can be corrected or typed instead. The LLM splits it into up to 20 ideas, which become stickies in one undoable AI edit. Recording audio and transcribing it on the server was left out |

---

## 10. Test hooks (do not change)

Enabled only when `EVAL_HOOKS=1`.
- `POST /api/eval/session` returns `{board_id, owner_token, editor_token, commenter_token, viewer_token}`.
- `GET /api/boards/:id/objects` returns `{objects:[{id,type,x,y,w,h,text,...}]}`. It reads from the live Y.Doc through sync.
- `POST /api/boards/:id/objects` takes `{type,x,y,w,h,text}` and returns `{id}`. It needs the editor role or higher, otherwise 403.
- `PATCH /api/boards/:id/objects/:objectId` updates fields. Editor role or higher.
- Writes go through `/internal/apply`, so they are in the CRDT and live for browsers. Load test: 50 parallel POST/PATCH calls from 4 tokens, then assert that no edits were lost.

---

## 11. Testing and engineering

- **Unit (Vitest)**: Yjs board helpers, the restore diff, the AI inverse/undo, the permission matrix, the compaction merge.
- **Integration**: API + sync + Postgres with real Yjs clients, the 20-client convergence test, and the role-enforcement test on both REST and WS.
- **E2E (Playwright)**: 6 browser contexts editing at once with no lost edits, the offline merge, the 2k load time, and the AI cluster plus undo.
- **Docs**: README (setup and architecture), ARCHITECTURE.md (the three walkthrough answers with diagrams), and a `.env.example`.
- **CI**: GitHub Actions with lint, typecheck, unit and integration tests (Postgres/Redis services).
- **Repo**: must be **public** on GitHub and created after the brief unlocked.

---

## 12. Stages

| Stage | Name | Scope | Exit check (must pass before moving on) |
|---|---|---|---|
| **S0** | Foundation | Monorepo (pnpm + Turborepo), docker-compose (Postgres + Redis), Drizzle schema and migrations, shared package, lint/typecheck, `pnpm dev` runs every service | One command starts all services locally |
| **S1** | Backend core (M1 + CRDT backbone) | Auth (JWT), workspaces, boards, roles, share links. Hocuspocus with auth, read-only for commenter/viewer, persistence (updates + snapshots). Internal `/apply` endpoint. **Eval hooks** | `POST /api/eval/session` and object CRUD work. A Node Yjs client sees REST edits live. Viewer/commenter writes are rejected on both REST and WS |
| **S2** | Canvas + realtime (M2, M3) | Pan/zoom, all 6 types and custom variants, select/move/resize, text editing, connectors, frames, per-user undo/redo. Cursors and presence, offline storage, reconnect | 6 browsers editing at once with no lost edits. An offline edit merges on reconnect. 20-client convergence test passes |
| **S2.5** | First deploy | Set up the Hostinger VPS, deploy every service with Docker Compose, check that WebSockets work in production | The public URL works in 2 browsers. Deploying early avoids last-minute surprises |
| **S3** | History, performance, comments (M4, M5, G2) | Compaction, version history and restore, 2k-object performance (culling, layers), comments, mentions, notifications | A 2k board loads in under 2s and pans smoothly. Restore syncs live. A mention creates a notification |
| **S3.5** | New look | Split sign-in page with an illustration, boards page with a workspace sidebar and cards, and the canvas in the same colours, all in light and dark | Every current feature still works in both themes and at phone width |
| **S4** | AI facilitator (M6) | BullMQ worker with progress: cluster, text→diagram, summary. AI edit history and undo for everyone | All 3 features land as CRDT edits, are seen by every browser, and can be undone by any editor |
| **S5** | Production hardening | Playwright E2E (multi-browser, offline, AI), load test on the eval hooks, README and ARCHITECTURE.md, CI, redeploy | **Must be done by Dec 25.** Production passes the E2E suite. The repo is public |
| **S6** | Extras (each item is optional and can be deployed on its own) | G1 export (PNG/SVG/PDF) and templates → Redis 2-instance sync → AI critique → voice → stickies | Each item is merged only when working in production. A half-done item is never shipped |

**Rules**
- M1–M6 (S0–S5) come first. S6 items are worked in the order above, and only when the current production build is green.
- If time is short, S6 can be squeezed in alongside S5. S1–S4 cannot be cut.
- Every stage ends with a commit and a local smoke test. From S2.5 on, every stage also ends with a deploy.

---

## 13. Open TODOs
- [x] Choose the LLM provider and model for the AI worker: Groq's free plan (see section 1)
- [x] Before deploying S4: add `GROQ_API_KEY` to `deploy/.env` on the server
- [x] Choose the deployment host (S2.5): one Hostinger KVM 2 VPS
- [x] Create the public GitHub repo (https://github.com/shobhitsundriyal/mirro)
- [x] S2: when sync sends a `{type:'role'}` message, the web client must drop its local doc and resync. Otherwise edits made while read-only stay stuck, or get uploaded after a promotion
- [x] S2.5: set Fastify `trustProxy`, so the login rate limit is per visitor (checked live on IPv4 and IPv6)
- [x] Web app: add a Share button and dialog (add members by email with a role, create share links). The API already supports both
- [ ] S2.5: choose where the nightly Postgres backup is copied, outside Hostinger
- [ ] S6: with two sync instances, the API's "access changed" and "close board" calls must reach both, and saving must be re-checked, because both would store the same edit
- [ ] Optional, later: sign-up verification and invite emails (Resend's free plan is the likely pick; needs our own domain). Normal sign-up should keep working without verifying; only claiming an email invite should require it
- [ ] Later: make cursor messages smaller. Awareness sends the whole state each time, so every cursor move also carries the selected ids: with 500 objects selected that is about 20 KB (estimated), up to 20 times a second, passed on to everyone on the board. Send the selection only when it changes, or cap it
- [ ] After grading: set `EVAL_HOOKS=0` in production

---

## 14. Deployment (S2.5)

One machine runs everything. Only Caddy is reachable from the internet.

| Path | Goes to |
|---|---|
| `/api/*`, `/health` | api |
| `/sync` (WebSocket) | sync |
| `/internal/*` | Nothing, answered with 404. api and worker call sync over the private Docker network |
| Everything else | The built web app |

- **Sync stays a single instance until S6.** Each board lives in that process's memory, so two unlinked copies would not see each other's edits. A deploy stops the old one before starting the new one; browsers reconnect and merge.
- **S6 needs no second machine**: two sync containers on this server, linked by Redis pub/sub.
- **Address**: `srv2299086.hstgr.cloud`, supplied by Hostinger.
- **Possible later change**: host the web app on Vercel and keep everything else here. That needs the API and sync URLs set as Vercel build variables, and the Vercel address allowed in `WEB_ORIGIN`, which today comes from `DOMAIN`.
- **Accepted risk**: if the server goes down, the whole app does.
