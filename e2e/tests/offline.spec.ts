// Editing with the connection cut, and merging when it comes back.
import type { Page } from '@playwright/test';

import { createObject, note, objects, type TestBoard } from '../helpers/api';
import { addNote, drag, expectDrawn, texts, typeOn } from '../helpers/canvas';
import { expect, test } from '../helpers/fixtures';
import { syncSwitch } from '../helpers/sync-switch';

const serverTexts = async (board: TestBoard) =>
  (await objects(board)).map((object) => object.text).sort();

/**
 * Resolves when the local copy's writes so far are on disk: IndexedDB runs a later transaction
 * after them. A page killed within milliseconds of a keystroke can otherwise lose it.
 */
const localCopyWritten = (page: Page) =>
  page.evaluate(async () => {
    const [database] = await indexedDB.databases();
    await new Promise<void>((resolve, reject) => {
      const opening = indexedDB.open(database!.name!);
      opening.onerror = () => reject(opening.error);
      opening.onsuccess = () => {
        const transaction = opening.result.transaction('updates', 'readonly');
        transaction.objectStore('updates').count();
        transaction.oncomplete = () => {
          opening.result.close();
          resolve();
        };
      };
    });
  });

test('edits made on both sides of a cut connection all survive', async ({ board, open }) => {
  await createObject(board, note('shared', 150, 150));
  const hers = await createObject(board, note('moved offline', 400, 150));
  const theirs = await createObject(board, note('moved online', 650, 150));
  let line!: Awaited<ReturnType<typeof syncSwitch>>;
  const cut = await open('owner', { before: async (c) => void (line = await syncSwitch(c)) });
  const other = await open('editor');
  const start = await objects(board);
  await expectDrawn(cut.page, start);
  await expectDrawn(other.page, start);

  await line.block();
  await cut.context.setOffline(true);
  await expect(cut.page.getByText('Offline — changes saved locally')).toBeVisible();

  await typeOn(cut.page, [150, 150], ' +offline');
  await addNote(cut.page, [150, 400], 'made offline');
  await drag(cut.page, [400, 150], [400, 400]);
  await typeOn(other.page, [150, 150], ' +online');
  await addNote(other.page, [900, 400], 'made online');
  await drag(other.page, [650, 150], [650, 400]);

  // The line really is cut: neither side has what the other did.
  await expect
    .poll(() => serverTexts(board))
    .toEqual(['made online', 'moved offline', 'moved online', 'shared +online']);
  expect(await texts(cut.page)).toEqual([
    'made offline',
    'moved offline',
    'moved online',
    'shared +offline',
  ]);

  line.unblock();
  await cut.context.setOffline(false);

  await expect.poll(async () => (await objects(board)).length).toBe(5);
  await expect(async () => {
    const stored = await objects(board);
    await expectDrawn(cut.page, stored);
    await expectDrawn(other.page, stored);
  }).toPass();
  const stored = await objects(board);
  const shared = stored.find((object) => object.text.startsWith('shared'))!.text;
  expect(shared).toContain(' +offline');
  expect(shared).toContain(' +online');
  expect(await serverTexts(board)).toEqual(
    ['made offline', 'made online', 'moved offline', 'moved online', shared].sort(),
  );
  for (const id of [hers, theirs]) {
    expect(stored.find((object) => object.id === id)!.y).toBeCloseTo(320, -1);
  }
});

test('edits made offline survive closing and reopening the page', async ({ board, open }) => {
  await createObject(board, note('before', 150, 150));
  let line!: Awaited<ReturnType<typeof syncSwitch>>;
  const cut = await open('editor', { before: async (c) => void (line = await syncSwitch(c)) });
  await expectDrawn(cut.page, await objects(board));

  await line.block();
  await cut.context.setOffline(true);
  await addNote(cut.page, [450, 150], 'kept');
  await localCopyWritten(cut.page);
  await cut.page.close();

  // The site itself has to load again, but the board's socket stays cut.
  await cut.context.setOffline(false);
  const page = await cut.context.newPage();
  await page.goto(`/boards/${board.id}`);
  await expect.poll(() => texts(page)).toEqual(['before', 'kept']);
  expect(await serverTexts(board)).toEqual(['before']);

  line.unblock();
  // Tells the app to connect now, without waiting for its next retry.
  await cut.context.setOffline(true);
  await cut.context.setOffline(false);
  await expect.poll(() => serverTexts(board)).toEqual(['before', 'kept']);
  await expectDrawn(page, await objects(board));
});
