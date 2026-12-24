// Group notes with the AI, another person undoing it, and a critique. Locally the model is stack/fake-groq.ts.
import { createObject, note, objects } from '../helpers/api';
import { drawn, expectDrawn, texts, tool } from '../helpers/canvas';
import { expect, test } from '../helpers/fixtures';
import { PORTS, settings } from '../settings';
import { REMARK, THEMES } from '../stack/groq-contract';

const NOTES = ['faster search', 'dark mode', 'export to PDF', 'fix sign-in'];

test('one editor groups the notes and another undoes it, for both', async ({ board, open }) => {
  test.skip(settings.remote && !settings.remoteAi, 'calls the AI: set E2E_REMOTE_AI=1');
  for (const [i, text] of NOTES.entries()) {
    await createObject(board, note(text, 150 + (i % 2) * 260, 200 + Math.floor(i / 2) * 220));
  }
  const before = await objects(board);
  const asker = (await open('editor')).page;
  const undoer = (await open('owner')).page;
  await expectDrawn(asker, before);
  await expectDrawn(undoer, before);

  await asker.getByRole('button', { name: 'AI', exact: true }).click();
  await asker.getByRole('button', { name: 'Group notes' }).click();

  // The notes and a frame for each theme.
  const grouped = async () => (await objects(board)).length;
  await expect.poll(grouped, { timeout: 30_000 }).toBeGreaterThan(before.length);
  const after = await objects(board);
  const frames = after.filter((object) => object.type === 'frame');
  if (settings.remote) expect(frames.length).toBeGreaterThan(0);
  else expect(frames.map((frame) => frame.text).sort()).toEqual([...THEMES].sort());
  for (const page of [asker, undoer]) {
    await expectDrawn(page, after);
    expect(await texts(page)).toEqual([...NOTES, ...frames.map((frame) => frame.text)].sort());
  }
  if (!settings.remote) {
    const response = await fetch(`http://127.0.0.1:${PORTS.groq}/health`);
    expect(await response.json()).not.toEqual({ answered: 0 });
  }

  await undoer.getByRole('button', { name: 'AI', exact: true }).click();
  await undoer
    .getByRole('list', { name: 'Recent AI edits' })
    .getByRole('button', { name: 'Undo' })
    .click();

  await expect.poll(() => objects(board)).toEqual(before);
  await expectDrawn(asker, before);
  await expectDrawn(undoer, before);
});

test('an editor asks for a critique and everyone sees the comment', async ({ board, open }) => {
  test.skip(settings.remote && !settings.remoteAi, 'calls the AI: set E2E_REMOTE_AI=1');
  for (const [i, text] of NOTES.entries()) {
    await createObject(board, note(text, 150 + (i % 2) * 260, 200 + Math.floor(i / 2) * 220));
  }
  const before = await objects(board);
  const asker = (await open('editor')).page;
  const watcher = (await open('owner')).page;
  await expectDrawn(asker, before);
  await expectDrawn(watcher, before);

  await asker.getByRole('button', { name: 'AI', exact: true }).click();
  await asker.getByRole('button', { name: 'Critique' }).click();

  const notice = asker.getByRole('status').filter({ hasText: 'Mirro AI left comments' });
  await expect(notice).toBeVisible({ timeout: 30_000 });
  await asker.getByRole('button', { name: 'Show', exact: true }).click();
  const panel = asker.getByRole('complementary', { name: 'Comments' });
  await expect(panel.getByText('Mirro AI').first()).toBeVisible();
  if (!settings.remote) {
    await expect(panel.getByText(REMARK)).toBeVisible();
    await expect(
      watcher.getByRole('button', { name: 'Comment by Mirro AI, 0 replies' }),
    ).toBeVisible();
  } else {
    await expect(
      watcher.getByRole('button', { name: 'Comment by Mirro AI, 0 replies' }).first(),
    ).toBeVisible();
  }
  expect(await objects(board)).toEqual(before);
});

test('a viewer has no AI button', async ({ board, open }) => {
  await createObject(board, note('something', 200, 200));
  const { page } = await open('viewer');
  await expect.poll(async () => (await drawn(page)).length).toBe(1);
  await expect(page.getByText('View only')).toBeVisible();
  await expect(page.getByRole('button', { name: 'AI', exact: true })).toHaveCount(0);
  await expect(tool(page, 'Sticky')).toHaveCount(0);
});
