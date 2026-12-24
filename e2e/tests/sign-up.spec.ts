// A new person signs up, makes a board and writes on it. Local only: it leaves an account behind.
import { randomUUID } from 'node:crypto';
import { authResponseSchema } from '@mirro/shared';

import { deleteBoard, objects } from '../helpers/api';
import { addNote, texts } from '../helpers/canvas';
import { expect, test } from '../helpers/fixtures';
import { settings } from '../settings';

test('sign up, make a board, add a note and find it after a reload', async ({ page }) => {
  test.skip(settings.remote, 'would leave an account on the site');
  const run = randomUUID();
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign up', exact: true }).click();
  await page.getByLabel('Name').fill('New person');
  await page.getByLabel('Email').fill(`e2e-${run}@example.test`);
  await page.getByLabel('Password').fill(run);
  await page.getByRole('button', { name: 'Create account' }).click();

  await page.getByLabel('New board title').fill('First board');
  await page.getByRole('button', { name: 'Create board' }).click();
  await expect(page).toHaveURL(/\/boards\/[0-9a-f-]{36}$/);
  const id = new URL(page.url()).pathname.split('/').at(-1)!;
  const stored = authResponseSchema.safeParse(
    JSON.parse((await page.evaluate(() => localStorage.getItem('mirro.session'))) ?? 'null'),
  );
  if (!stored.success) throw new Error('Signing up stored no session');
  const { token } = stored.data;

  try {
    await addNote(page, [300, 250], 'my first note');
    const board = { id, tokens: { owner: token, editor: '', commenter: '', viewer: '' } };
    await expect
      .poll(async () => (await objects(board)).map((object) => object.text))
      .toEqual(['my first note']);
    await page.reload();
    await expect(page.getByText('First board')).toBeVisible();
    await expect.poll(() => texts(page)).toEqual(['my first note']);
  } finally {
    // Left first, or the open page would be turned away from a board that is gone.
    await page.goto('about:blank');
    await deleteBoard(id, token);
  }
});
