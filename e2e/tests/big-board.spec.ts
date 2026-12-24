// How long a board of 2,000 objects takes from navigation until it is on screen.
import type { CreateObjectInput } from '@mirro/shared';

import { createObject, objects, signedIn } from '../helpers/api';
import { drawn } from '../helpers/canvas';
import { expect, signIn, test } from '../helpers/fixtures';
import { settings } from '../settings';

const COUNT = 2000;
const PARALLEL = 40;
const LOADS = 3;

const KINDS = ['sticky', 'rect', 'ellipse', 'text'] as const;

/** A grid 50 across, of four kinds of object, spaced as `pnpm seed:board` does. */
const items: CreateObjectInput[] = Array.from({ length: COUNT }, (_, i) => ({
  type: KINDS[i % KINDS.length]!,
  x: 20 + (i % 50) * 260,
  y: 20 + Math.floor(i / 50) * 210,
  w: 180,
  h: 140,
  text: `object ${i} plan ship review`,
}));

test('a board of 2,000 objects is drawn within the budget', async ({
  browser,
  contextOptions,
  baseURL,
  viewport,
  board,
}) => {
  // Seeding a remote board over REST takes a while.
  test.setTimeout(180_000);
  let next = 0;
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      while (next < items.length) await createObject(board, items[next++]!);
    }),
  );
  expect(await objects(board)).toHaveLength(COUNT);

  const session = await signedIn(board.tokens.editor);
  const times: number[] = [];
  for (let load = 1; load <= LOADS; load++) {
    // A new context each time: nothing cached, and no local copy of the board.
    const context = await browser.newContext({ ...contextOptions, baseURL, viewport });
    await signIn(context, session);
    const page = await context.newPage();
    await page.goto(`/boards/${board.id}`, { waitUntil: 'commit' });
    // Timed by the page's own clock, which starts at the navigation.
    const drawnAt = await page.waitForFunction((all) => {
      const stage = window.Konva?.stages[0];
      const nodes = stage?.getLayers()[0]?.getChildren();
      if (!stage || !nodes?.length) return 0;
      // Everything the first view, at 100% from the corner, shows any part of.
      const shown = all.filter((o) => o.x < stage.width() && o.y < stage.height());
      const mounted = new Set(nodes.map((node) => `${node.x()},${node.y()}`));
      if (!shown.every((o) => mounted.has(`${o.x},${o.y}`))) return 0;
      // The canvas paints on the next frame.
      return new Promise<number>((done) => requestAnimationFrame(() => done(performance.now())));
    }, items);
    times.push(Math.round(Number(await drawnAt.jsonValue())));
    console.log(`load ${load}: ${times.at(-1)} ms`);
    // The objects off screen arrived too: zoomed to fit, all of them are mounted.
    if (load === LOADS) {
      await page.keyboard.press('Shift+Digit1');
      await expect.poll(async () => (await drawn(page)).length).toBe(COUNT);
    }
    await context.close();
  }

  const best = Math.min(...times);
  console.log(`best of ${LOADS}: ${best} ms, budget ${settings.loadBudgetMs} ms`);
  expect(best).toBeLessThan(settings.loadBudgetMs);
});
