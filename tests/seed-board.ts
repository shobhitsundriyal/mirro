// Makes a large board on the running local servers, to measure the canvas with:
//   pnpm seed:board [--count 2000] [--api URL] [--sync URL] [--web URL]
// It signs up a throwaway account each run and prints an editor share link.
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';

import { HocuspocusProvider } from '@hocuspocus/provider';
import {
  authResponseSchema,
  boardSchema,
  createObject,
  OBJECT_VARIANTS,
  shareLinkSchema,
  workspaceSchema,
  type Anchor,
  type CreateObjectInput,
} from '@mirro/shared';
import { generateNKeysBetween } from 'fractional-indexing';
import * as Y from 'yjs';
import { z } from 'zod';

const argsSchema = z.object({
  count: z.coerce.number().int().min(1).max(20_000),
  api: z.url(),
  sync: z.url(),
  web: z.url(),
});

const { values } = parseArgs({
  // pnpm passes a literal `--` through.
  args: process.argv.slice(2).filter((arg) => arg !== '--'),
  options: {
    count: { type: 'string', default: '2000' },
    api: { type: 'string', default: 'http://localhost:4000' },
    sync: { type: 'string', default: 'ws://localhost:4001' },
    web: { type: 'string', default: 'http://localhost:5173' },
  },
});
const parsedArgs = argsSchema.safeParse(values);
if (!parsedArgs.success) {
  console.error(z.prettifyError(parsedArgs.error));
  process.exit(1);
}
const { count, api, sync, web } = parsedArgs.data;

async function request<S extends z.ZodType>(
  schema: S,
  path: string,
  token?: string,
  body?: unknown,
): Promise<z.output<S>> {
  const response = await fetch(`${api}/api${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
      ...(token && { Authorization: `Bearer ${token}` }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${path} failed: ${response.status} ${await response.text()}`);
  const parsed = schema.safeParse(await response.json());
  if (!parsed.success) throw new Error(`${path}: unexpected response`);
  return parsed.data;
}

// ---- the objects ----------------------------------------------------------------------------

const CELL = { w: 260, h: 210 };
const WORDS = 'plan ship review users sync board latency cache queue retry deploy metrics'.split(
  ' ',
);
const words = (i: number, n: number) =>
  Array.from({ length: n }, (_, k) => WORDS[(i * 7 + k * 5) % WORDS.length]).join(' ');
const pick = <T>(list: readonly T[], i: number): T => list[i % list.length]!;

type Item = CreateObjectInput & { id: string };

function sticky(i: number, x: number, y: number, parentId: string | null = null): Item {
  return {
    id: crypto.randomUUID(),
    type: 'sticky',
    variant: pick(OBJECT_VARIANTS.sticky, i),
    x,
    y,
    w: 180,
    h: 140,
    text: words(i, 2 + (i % 8)),
    parentId,
  };
}

function build(total: number): Item[] {
  const items: Item[] = [];
  const add = (item: Item) => items.length < total && items.push(item);

  // Frames along the top, each holding a 4 x 3 block of stickies.
  const frames = Math.floor(total / 100);
  const perRow = 5;
  for (let f = 0; f < frames; f++) {
    const x = (f % perRow) * 900;
    const y = Math.floor(f / perRow) * 600;
    const id = crypto.randomUUID();
    add({ id, type: 'frame', x, y, w: 860, h: 540, text: `Cluster ${f + 1}` });
    for (let c = 0; c < 12; c++) {
      add(sticky(f * 12 + c, x + 30 + (c % 4) * 205, y + 40 + Math.floor(c / 4) * 165, id));
    }
  }

  // A grid of everything else, with connectors between neighbours.
  const top = Math.ceil(frames / perRow) * 600 + 100;
  const columns = Math.ceil(Math.sqrt(total));
  let cell = 0;
  let previous: Item | null = null;
  while (items.length < total) {
    const i = cell++;
    const x = (i % columns) * CELL.w;
    const y = top + Math.floor(i / columns) * CELL.h;
    const id = crypto.randomUUID();
    const kind = i % 20;
    let item: Item;
    if (kind < 8) item = sticky(i, x, y);
    else if (kind < 13) {
      const variant = pick(OBJECT_VARIANTS.rect, i);
      item = { id, type: 'rect', variant, x, y, w: 160, h: 100, text: words(i, 2) };
      if (i % 11 === 0) item.rotation = 15;
    } else if (kind < 16) {
      const variant = pick(OBJECT_VARIANTS.ellipse, i);
      const w = variant === 'actor' ? 60 : 140;
      item = { id, type: 'ellipse', variant, x, y, w, h: 100, text: words(i, 1) };
    } else if (kind < 18) {
      const variant = pick(OBJECT_VARIANTS.text, i);
      item = { id, type: 'text', variant, x, y, w: 220, h: 60, text: words(i, 3) };
    } else {
      const points = Array.from({ length: 40 }, (_, p) => [
        p / 39,
        0.5 + 0.45 * Math.sin((p + i) / 4),
      ]).flat();
      const variant = pick(OBJECT_VARIANTS.draw, i);
      item = { id, type: 'draw', variant, x, y, w: 180, h: 100, text: '', points };
    }
    add(item);

    // Every fourth cell links to the one before it, on the same row.
    if (i % 4 === 1 && previous && i % columns !== 0) {
      const right: Anchor = 'right';
      add({
        id: crypto.randomUUID(),
        type: 'connector',
        variant: i % 8 === 1 ? 'elbow' : 'straight',
        x,
        y,
        w: 0,
        h: 0,
        text: i % 16 === 1 ? 'calls' : '',
        from: { objectId: previous.id, anchor: right },
        to: { objectId: item.id, anchor: 'left' },
      });
    }
    previous = item;
  }
  return items;
}

// ---- the run --------------------------------------------------------------------------------

const run = crypto.randomUUID().slice(0, 8);
const { token, user } = await request(authResponseSchema, '/auth/signup', undefined, {
  email: `seed-${run}@example.test`,
  name: `Seed ${run}`,
  password: crypto.randomUUID(),
});
const workspaces = await request(z.array(workspaceSchema), '/workspaces', token);
const board = await request(boardSchema, '/boards', token, {
  workspaceId: workspaces[0]!.id,
  title: `Seed board (${count})`,
});

const doc = new Y.Doc();
let synced = false;
let refused = false;
const provider = new HocuspocusProvider({
  url: sync,
  name: board.id,
  token,
  document: doc,
  onSynced: () => (synced = true),
  onAuthenticationFailed: () => (refused = true),
});

async function waitFor(done: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (!done()) {
    if (refused) throw new Error('The sync server refused the token');
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await sleep(20);
  }
}

await waitFor(() => synced, 'the first sync');
const items = build(count);
// Keys made up front: createObject's default scans the whole board for the top one.
const keys = generateNKeysBetween(null, null, items.length);
for (let start = 0; start < items.length; start += 200) {
  doc.transact(() => {
    items.slice(start, start + 200).forEach(({ id, ...input }, i) => {
      createObject(
        doc,
        { ...input, z: keys[start + i] },
        { createdBy: user.id, origin: 'seed', id },
      );
    });
  });
  await waitFor(() => !provider.hasUnsyncedChanges, 'the server to acknowledge');
}

const link = await request(shareLinkSchema, `/boards/${board.id}/share-links`, token, {
  role: 'editor',
});
provider.destroy();
console.log(`${items.length} objects on board ${board.id}`);
console.log(`${web.replace(/\/$/, '')}/s/${link.token}`);
process.exit(0);
