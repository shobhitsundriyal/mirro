# AGENTS.md

Orientation for anyone, human or AI, working on this repo. `ARCHITECTURE.md` explains how it works, `PLAN.md` holds the full design and the stage plan, and `README.md` covers setup, scripts and deploying. When you change behaviour described here, update this file in the same commit.

## What Mirro is

A realtime collaborative whiteboard. The deadline is production by 2026-12-25.

| Part              | Job                                                                         |
| ----------------- | --------------------------------------------------------------------------- |
| `apps/web`        | React + react-konva canvas, with an IndexedDB copy of the board for offline |
| `apps/api`        | Fastify REST: login, workspaces, boards, roles, comments, versions          |
| `apps/sync`       | Hocuspocus (Yjs over WebSocket): live edits, saving, version snapshots      |
| `apps/worker`     | BullMQ worker for AI jobs: asks the model, lays out the result              |
| `packages/shared` | Zod schemas, roles, limits, and the Yjs board helpers                       |
| `packages/db`     | Drizzle schema, migrations and access queries                               |
| `tests`           | Integration tests against real Postgres, API and sync; the board seeder     |
| `e2e`             | Playwright tests in real browsers, local or against a deployed site         |

## Rules that must not be broken

1. **Every change to a board goes through its Y.Doc on the sync server.** Never write board objects to Postgres. The API uses sync's internal endpoints.
2. **Zod for all validation, always `safeParse`, never `parse`.** Validate at every boundary (see `PLAN.md` section 2).
3. **Roles are enforced on the server**, on both REST and the socket. Hiding a button is not a permission check.
4. **Sync runs as one instance until S6.** Boards live in that process's memory.
5. **Production data is real.** Migrations must be safe on existing rows.
6. **The LLM provider is Groq, on its free plan**, behind the `LLMProvider` interface in `apps/worker/src/llm.ts`. Model names are settings. Tests use a fake provider and must never call Groq.
7. **The API and sync URLs stay configurable**, because the web app may move to another host.
8. **The eval hooks in `PLAN.md` section 10 are a fixed contract.** Do not change their shape.
9. **Never commit secrets or server access details.** This repo is public.

## Product limits

| Limit                | Value                                  | Constant in `packages/shared/src/api.ts` |
| -------------------- | -------------------------------------- | ---------------------------------------- |
| Boards per workspace | 5                                      | `MAX_BOARDS_PER_WORKSPACE`               |
| Workspaces per owner | 3, plus the default one made at signup | `MAX_EXTRA_WORKSPACES`                   |
| People per workspace | 20, besides the creator                | `MAX_WORKSPACE_MEMBERS`                  |
| AI requests          | 10 per person in 24 hours, one running | `MAX_AI_JOBS_PER_DAY` in `ai.ts`         |
| Notes per AI request | 100                                    | `MAX_AI_NOTES` in `ai.ts`                |

- The API enforces them all and answers 409 (429 for the daily AI limit, 400 for too many notes). It locks the workspace or user row before counting, so parallel requests cannot go over.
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
- **S3.5:** the "sticky wall" look, forest green in light and charcoal with lime in dark: a split sign-in page with an illustration (in dark, charcoal beside a forest green form), a boards page with a workspace sidebar and cards, and a canvas in the same colours.

- **S4:** the AI facilitator, with Group notes, Text to diagram and Summarise. See below.

- **S5:** browser tests (`e2e`), GitHub checks and `ARCHITECTURE.md`. The browser tests have not been run against production yet.

- **S6, first item:** export of a board as PNG, SVG or PDF, for everyone who can open it. See below.

- **S6, second item:** board templates (Retro, User journey, Brainstorm), for editors, from the header or on an empty board. See below.

- **S6, AI critique:** Mirro AI reviews the board and leaves comments, for editors. See The AI facilitator below.

- **S6, voice to stickies:** dictate in the AI panel, correct the text, and the AI splits it into notes, for editors. See The AI facilitator below.

Next: what is left of S6 (extras): two sync instances over Redis.

## Decisions worth knowing

- **Restore runs in the browser** as one forward transaction (`restoreObjects`), so it syncs live and Ctrl+Z undoes it. There is deliberately no restore endpoint. The current board is saved as a named version first.
- **An automatic version stores the board from before the save that triggers it**, so "select all, delete" can be recovered. It happens at most every 10 minutes and the newest 50 are kept. Named versions are kept for ever.
- **Sticky notes are a fixed size in the UI, on purpose.** A selection that includes one cannot be resized.
- **Comments live in Postgres, not in the Y.Doc.** The socket only says "comments changed" or "notification", and browsers refetch over REST.
- **Canvas speed** comes from drawing only what is visible, keeping unchanged objects identical so memoized shapes skip rendering, and dropping text and shadows below 25% zoom. Keep those properties when you touch `ObjectsLayer.tsx`, `object-store.ts` or `viewport.ts`.
- **Hocuspocus sends "access removed" as a message on a socket that stays open**, so `useBoardSession.ts` handles it itself.
- **Colours live in two places.** Pages and the canvas background use the variables in `apps/web/src/index.css`; Konva cannot read those, so canvas objects use `board/palette.ts` and `board/sticky.ts`. Change both, for light and dark. Boards store pen and shape fill colours as values, so do not change those; sticky colours are stored by name. New notes are `lime`; the name `default` means yellow and must stay so, because older notes use it. The main colour is lime in dark, so text on it uses `--on-color`, never plain white.
- **A board card's cover is decoration made from the board's id** (`board-cover.ts`). It does not show what is on the board.

## The AI facilitator

- **Flow:** the API checks the role and limits, writes an `ai_jobs` row and queues its id. The worker reads the board through sync, asks the model, checks the answer, and sends one edit to sync (`/internal/boards/:id/aiedits`), or for a critique stores comments. Editors see progress through the `ai-job` socket message, and poll in case one is lost.
- **The model never gets tools or coordinates.** It sees short aliases (`n1`, `n2`) and returns JSON in a fixed format, which we check. Our code does the layout. Note text is untrusted, and these checks are the protection.
- **A bad or failed answer gets one try on the backup model**, then a clear error with the board unchanged. When both models are rate limited, the job goes back to waiting.
- **For grouping, every note is a required field of the answer.** Asked for lists of notes per group, both models dropped or repeated notes from about 40 up. Groq's strict mode is not a full guarantee either, so keep the checks.
- **Every editor can undo an AI edit.** Its record sits in the doc's `aiEdits` map, written in the same transaction, and also stops a job from being applied twice. The newest 20 are kept. Undo (`undoAiEdit`) keeps what people did since: moved notes stay, and a frame whose title was changed stays.
- **Ctrl+Z covers the requester's own AI edits** through `ai-undo.ts`, and undoes one step per press. An earlier drag of a note that the AI then moved cannot be undone.
- **To add a kind of job:** a route calling `startJob` in the API, an entry in `apps/worker/src/kinds.ts`, and its prompt and checks in `actions/`. `run-job.ts` does the steps they share.
- **Text to diagram and Say your ideas are the free-text requests.** For a diagram, the model may answer `supported: false`, which is a sound answer (no backup call) and reaches the user as an error saying what does work.
- **A critique only leaves comments** (`actions/critique.ts`), so the Y.Doc does not change and there is nothing to undo. It reads notes, shapes, text and frames, and the connectors between them. The comments are stored in the same Postgres transaction as the job's success, so a job run twice posts once.
- **An item with an open AI comment gets no other** until that one is resolved. This relies on the worker running one job at a time. AI comments have no author, so only board owners can delete them; editors and commenters can resolve them.
- **Dictation is the browser's own speech recognition** (`dictation.ts`), so Mirro never gets the audio, but the browser may send it to its maker, and the panel says so. The text can be corrected before it is sent as an `ideas` job. Where a browser has no recognition, the box is for typing.
- **Dictated text is rebuilt from all of a run's results**, never appended, and a run the browser ends after a silence is started again. The microphone is let go of when the panel closes.
- **Diagrams are laid out with dagre**, then each arrow takes the sides that cross the fewest shapes. `elbowPoints` in `packages/shared` is the one rule for an elbow line, used by the canvas and the worker. A line whose ends leave by the same side goes round the outside.
- **A summary's text height is estimated from its length** (`summary-layout.ts`), since the worker has no fonts. Its action items are ordinary `lime` notes, so a later request on all notes includes them.
- **Never log note text, model answers or the key.**

## Export

- **It all happens in the browser**, with no library, so it works offline. An old version being previewed is exported as shown.
- **The file follows the viewer's theme**, canvas colour included but without the dots. The user chose this.
- **PNG and PDF are drawn by `ObjectsLayer` on a second, hidden stage** (`export-board.tsx`), because the visible one mounts only what is near the screen. The PDF is one page holding a JPEG, so any script shows correctly, but its text cannot be selected.
- **SVG has its own serializer** (`export-svg.ts`). `shape-paths.ts` holds the outlines and sizes both use, but a visual change in `shapes.tsx` may need one there too. `e2e/tests/export.spec.ts` compares the two pixel by pixel.
- **Board text and colours are untrusted in the SVG.** Text goes through `escapeXml` and colours through `parseColor`; write no other board string into it.
- **Pictures are 2x, or smaller for a large board** (`export-size.ts`). Past its canvas limit a browser returns a blank picture without an error, so a corner pixel is checked and a smaller size tried. Under 100% the user is told.

## Templates

- **They are plain data** in `apps/web/src/board/templates.ts`, so they work offline and need no API. Every item sits in a frame. The tests there check any template you add.
- **`addTemplate` in `ops.ts` adds one in a single transaction**, as its own undo step. It goes in the middle of the view, or right of everything if that place is taken, connector lines included. Nothing is replaced.
- **`clearLeft` in `packages/shared/src/place.ts` is the one rule for finding clear space**, shared with the AI worker.
- **The card on an empty board waits for `loaded`** from `useBoardSession`, or it would flash on a board whose objects are still arriving.
- **Header menus let Ctrl and Cmd keys through** (`holdKeys` in `HeaderMenu.tsx`) and stop all others, so that Ctrl+Z works straight after picking a template.

## Working here

- `pnpm dev` starts everything. Someone may already be running it, so do not stop servers you did not start.
- Before calling work done, run `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:integration` (needs `pnpm infra:up`), `pnpm test:e2e` and `pnpm format:check`.
- The browser tests read the canvas from Konva's scene graph (`e2e/helpers/canvas.ts`). Changing how `ObjectsLayer.tsx` or `shapes.tsx` nests its nodes may need a change there.
- New behaviour needs a test. Check visible changes in a browser, and anything about sharing with two accounts.
- Opus plans and reviews; Sonnet (complex) and Haiku (simple) subagents write the code.
- Ask before committing, pushing to `main` or deploying.

## Known gaps

- Dictation was tested with a simulated recogniser. Android Chrome may repeat words, and Safari may refuse to go on after a silence without a new press.
- At phone width a side panel (History, Comments, AI) leaves only a strip of the canvas.
- When a board is deleted, other people's browsers keep their local copy of it, which the app no longer shows.
- An offline edit can be lost if the page is killed within milliseconds of it, before the browser has written it down.
- Someone removed while their board is closed keeps the local copy in their browser.
- The Space key does not activate a focused button on the board page, because the canvas uses it to pan.
- Two people can get the same cursor colour.
- Export was tested in Chromium only. An exported SVG uses the reader's own system font, so text widths can differ a little on another machine.
