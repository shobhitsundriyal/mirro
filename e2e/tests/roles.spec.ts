// What a viewer and a commenter can see and do in the UI.
import type { Page } from '@playwright/test';

import { createObject, note, objects, type TestBoard } from '../helpers/api';
import {
  addNote,
  clickBoard,
  drag,
  editor,
  expectDrawn,
  onScreen,
  texts,
  tool,
} from '../helpers/canvas';
import { expect, test } from '../helpers/fixtures';

/** Tries to make, change and move things: none of it may change the board. */
async function tryToEdit(page: Page, board: TestBoard): Promise<void> {
  const before = await objects(board);
  await page.keyboard.press('s');
  await clickBoard(page, [600, 300]);
  const point = await onScreen(page, 200, 200);
  await page.mouse.dblclick(point.x, point.y);
  await expect(editor(page)).toHaveCount(0);
  await page.keyboard.press('Delete');
  await drag(page, [200, 200], [200, 450]);
  await expectDrawn(page, before);
  expect(await objects(board)).toEqual(before);
}

test('a viewer sees edits live and cannot make one', async ({ board, open }) => {
  await createObject(board, note('already here', 200, 200));
  const owner = (await open('owner')).page;
  const viewer = (await open('viewer')).page;
  await expectDrawn(viewer, await objects(board));

  await addNote(owner, [600, 200], 'added while watching');
  await expect.poll(() => texts(viewer)).toEqual(['added while watching', 'already here']);

  await expect(viewer.getByRole('navigation', { name: 'Tools' })).toHaveCount(0);
  await tryToEdit(viewer, board);
});

test('a commenter can comment but not edit', async ({ board, open }) => {
  await createObject(board, note('already here', 200, 200));
  const owner = (await open('owner')).page;
  const { page } = await open('commenter');
  await expectDrawn(page, await objects(board));

  await expect(page.getByText('Can comment')).toBeVisible();
  await expect(tool(page, 'Sticky')).toHaveCount(0);
  await tryToEdit(page, board);

  await tool(page, 'Comment').click();
  await clickBoard(page, [500, 400]);
  await page.getByRole('combobox', { name: 'New comment' }).fill('Looks good to me');
  await page.getByRole('button', { name: 'Comment', exact: true }).click();

  await owner.getByRole('button', { name: 'Comments (1)' }).click();
  await expect(owner.getByText('Looks good to me')).toBeVisible();
});
