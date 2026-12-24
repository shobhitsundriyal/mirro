// Group notes with the AI, another person undoing it, a critique, and notes from dictation.
// Locally the model is stack/fake-groq.ts.
import { createObject, note, objects } from '../helpers/api';
import { drawn, expectDrawn, texts, tool } from '../helpers/canvas';
import { expect, test } from '../helpers/fixtures';
import { PORTS, settings } from '../settings';
import { IDEAS, REMARK, THEMES } from '../stack/groq-contract';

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

/** Stands in for the browser's speech recognition: it hears one sentence as soon as it starts. */
function fakeSpeech() {
  class FakeRecognition {
    onresult: ((event: unknown) => void) | null = null;
    onend: (() => void) | null = null;

    start() {
      const hear = (transcript: string, isFinal: boolean) =>
        this.onresult?.({ results: [Object.assign([{ transcript }], { isFinal })] });
      setTimeout(() => hear('dark mode and', false), 50);
      setTimeout(() => hear('dark mode and faster sign-in', true), 100);
    }
    stop() {
      setTimeout(() => this.onend?.(), 50);
    }
    abort() {
      this.stop();
    }
  }
  Object.assign(window, {
    SpeechRecognition: FakeRecognition,
    webkitSpeechRecognition: FakeRecognition,
  });
}

test('an editor dictates, corrects the text and gets notes', async ({ board, open }) => {
  test.skip(settings.remote, 'uses the fake model and a fake microphone');
  const { page: asker } = await open('editor', {
    before: async (context) => {
      await context.addInitScript(fakeSpeech);
    },
  });
  const watcher = (await open('owner')).page;

  await asker.getByRole('button', { name: 'AI', exact: true }).click();
  const box = asker.getByRole('textbox', { name: 'Say your ideas' });
  await asker.getByRole('button', { name: 'Start dictation' }).click();
  await expect(box).toHaveValue('dark mode and faster sign-in');
  await expect(box).not.toBeEditable();
  await expect(asker.getByRole('button', { name: 'Make notes' })).toBeDisabled();

  const stop = asker.getByRole('button', { name: 'Stop dictation' });
  await stop.click();
  await expect(asker.getByRole('button', { name: 'Start dictation' })).toBeFocused();
  await box.fill('dark mode and faster sign-in, ask Asha about pricing');
  await asker.getByRole('button', { name: 'Make notes' }).click();

  await expect.poll(async () => (await objects(board)).length, { timeout: 30_000 }).toBe(3);
  const made = await objects(board);
  expect(made.map((object) => object.text).sort()).toEqual([...IDEAS].sort());
  await expectDrawn(watcher, made);
  await expect(box).toHaveValue('');
});

test('without speech recognition the ideas are typed', async ({ open }) => {
  const { page } = await open('editor', {
    before: async (context) => {
      await context.addInitScript(() => {
        Reflect.deleteProperty(window, 'SpeechRecognition');
        Reflect.deleteProperty(window, 'webkitSpeechRecognition');
      });
    },
  });
  await page.getByRole('button', { name: 'AI', exact: true }).click();
  await expect(page.getByText('Type or paste your ideas instead.')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Say your ideas' })).toBeEditable();
  await expect(page.getByRole('button', { name: 'Start dictation' })).toHaveCount(0);
});

test('a viewer has no AI button', async ({ board, open }) => {
  await createObject(board, note('something', 200, 200));
  const { page } = await open('viewer');
  await expect.poll(async () => (await drawn(page)).length).toBe(1);
  await expect(page.getByText('View only')).toBeVisible();
  await expect(page.getByRole('button', { name: 'AI', exact: true })).toHaveCount(0);
  await expect(tool(page, 'Sticky')).toHaveCount(0);
});
