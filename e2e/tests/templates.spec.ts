// Board templates: picking one from the empty board's card or the header, undoing it, and who
// gets to see them.
import { boundsOf, type BoardObject } from '@mirro/shared';
import type { Page } from '@playwright/test';

import { createObject, note, objects, type TestBoard } from '../helpers/api';
import { addNote, asDrawn, drawn, expectDrawn, texts } from '../helpers/canvas';
import { expect, test } from '../helpers/fixtures';
import { syncSwitch } from '../helpers/sync-switch';

const card = (page: Page) => page.getByRole('group', { name: 'Start with a template' });
const menuButton = (page: Page) => page.getByRole('button', { name: 'Templates', exact: true });

const pick = (page: Page, group: 'Start with a template' | 'Add a template', name: string) =>
  page
    .getByRole('group', { name: group })
    .getByRole('button', { name: new RegExp(`^${name}`) })
    .click();

const count = (board: TestBoard) => async () => (await objects(board)).length;

/** Fits the board, as only what is near the screen is mounted, and compares it. */
async function expectAll(page: Page, stored: BoardObject[]): Promise<void> {
  await expect(async () => {
    await page.keyboard.press('Shift+1');
    expect(await drawn(page)).toEqual(asDrawn(stored));
  }).toPass();
}

/** The template's frames, how much of each type it has, and that all of it sits in the frames. */
function checkTemplate(
  added: BoardObject[],
  frameTitles: string[],
  counts: Record<string, number>,
): void {
  const frames = added.filter((object) => object.type === 'frame');
  expect(frames.map((frame) => frame.text).sort()).toEqual([...frameTitles].sort());
  const found: Record<string, number> = {};
  for (const object of added) found[object.type] = (found[object.type] ?? 0) + 1;
  expect(found).toEqual({ frame: frameTitles.length, ...counts });
  const ids = frames.map((frame) => frame.id);
  for (const object of added) {
    if (object.type !== 'frame') expect(ids).toContain(object.parentId);
    if (object.type === 'sticky') expect(object.variant).not.toBe('default');
  }
}

function overlap(a: BoardObject, b: BoardObject): boolean {
  const p = boundsOf(a)!;
  const q = boundsOf(b)!;
  return p.left < q.right && q.left < p.right && p.top < q.bottom && q.top < p.bottom;
}

test('a template from the empty board reaches both, and one undo removes it', async ({
  board,
  open,
}) => {
  const owner = (await open('owner')).page;
  const editor = (await open('editor')).page;
  await expect(card(owner)).toBeVisible();
  await expect(card(editor)).toBeVisible();

  await pick(editor, 'Start with a template', 'Retro');
  await expect.poll(count(board)).toBe(6);
  const stored = await objects(board);
  checkTemplate(stored, ['Went well', 'To improve', 'Actions'], { sticky: 3 });
  const parents = stored.filter((o) => o.type === 'sticky').map((o) => o.parentId);
  expect(new Set(parents).size).toBe(3);
  await expect(card(owner)).toBeHidden();
  await expect(card(editor)).toBeHidden();
  // The editor's view has moved to show all of it, without being asked.
  await expectDrawn(editor, stored);
  await expectAll(owner, stored);

  await editor.keyboard.press('ControlOrMeta+z');
  await expect.poll(count(board)).toBe(0);
  for (const page of [owner, editor]) {
    await expectDrawn(page, []);
    await expect(card(page)).toBeVisible();
  }
});

test('a template added beside content overlaps nothing, and undo takes only it', async ({
  board,
  open,
}) => {
  const editor = (await open('editor')).page;
  const centre = await editor.evaluate(() => {
    const stage = window.Konva!.stages[0]!;
    return {
      x: (stage.width() / 2 - stage.x()) / stage.scaleX(),
      y: (stage.height() / 2 - stage.y()) / stage.scaleX(),
    };
  });
  await createObject(board, note('in the middle', centre.x, centre.y));
  await createObject(board, note('elsewhere', centre.x - 400, centre.y + 150));
  const before = await objects(board);
  const owner = (await open('owner')).page;
  await expectDrawn(editor, before);
  await expectDrawn(owner, before);
  await expect(card(editor)).toHaveCount(0);

  await menuButton(editor).click();
  await pick(editor, 'Add a template', 'Brainstorm');
  await expect.poll(count(board)).toBe(10);
  const old = new Set(before.map((object) => object.id));
  const added = (await objects(board)).filter((object) => !old.has(object.id));
  checkTemplate(added, ['Question', 'Ideas', 'Best ideas'], { text: 1, sticky: 4 });
  for (const object of added) {
    for (const other of before) expect(overlap(object, other)).toBe(false);
  }

  // The owner's view has not moved: above 'elsewhere' is on their screen and free.
  await addNote(owner, [centre.x - 400, centre.y - 200], 'from the owner');
  await expect.poll(count(board)).toBe(11);
  const all = await objects(board);
  const theirs = all.find((object) => object.text === 'from the owner')!;
  for (const object of all) {
    if (object.id !== theirs.id) expect(overlap(theirs, object)).toBe(false);
  }
  // The editor has it before undoing.
  await expectAll(editor, all);

  await editor.keyboard.press('ControlOrMeta+z');
  await expect.poll(count(board)).toBe(3);
  const left = await objects(board);
  expect(left).toEqual([...before, theirs]);
  await expectAll(editor, left);
  await expectAll(owner, left);
});

for (const [role, chip] of [
  ['commenter', 'Can comment'],
  ['viewer', 'View only'],
] as const) {
  test(`a ${role} is offered no templates`, async ({ open }) => {
    const owner = (await open('owner')).page;
    const { page } = await open(role);
    await expect(page.getByText(chip)).toBeVisible();
    // A note comes and goes, which shows that this browser is in sync with the empty board.
    await addNote(owner, [500, 300], 'here and gone');
    await expect.poll(() => texts(page)).toEqual(['here and gone']);
    await owner.keyboard.press('ControlOrMeta+a');
    await owner.keyboard.press('Delete');
    await expectDrawn(page, []);
    await expect(card(owner)).toBeVisible();
    await expect(card(page)).toHaveCount(0);
    await expect(menuButton(page)).toHaveCount(0);
  });
}

test('a template picked offline reaches the server on reconnecting', async ({ board, open }) => {
  let line!: Awaited<ReturnType<typeof syncSwitch>>;
  const cut = await open('editor', { before: async (c) => void (line = await syncSwitch(c)) });
  await expect(card(cut.page)).toBeVisible();

  await line.block();
  await cut.context.setOffline(true);
  await expect(cut.page.getByText('Offline — changes saved locally')).toBeVisible();

  await pick(cut.page, 'Start with a template', 'User journey');
  await expect(async () => {
    await cut.page.keyboard.press('Shift+1');
    expect(await drawn(cut.page)).toHaveLength(30);
  }).toPass();
  const local = await drawn(cut.page);
  expect(await objects(board)).toEqual([]);

  line.unblock();
  await cut.context.setOffline(false);
  await expect.poll(count(board)).toBe(30);
  const stored = await objects(board);
  expect(asDrawn(stored)).toEqual(local);
  const titles = stored.filter((o) => o.type === 'frame').map((o) => o.text);
  expect(titles).toHaveLength(1);
  checkTemplate(stored, titles, { rect: 9, sticky: 20 });
});

test('an old version being previewed offers no templates', async ({ board, open }) => {
  const { page } = await open('editor');
  // The board stays empty, so the card would show if a preview did not hide it.
  await expect(card(page)).toBeVisible();
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await page.getByRole('textbox', { name: 'Version name' }).fill('Blank start');
  await page.getByRole('button', { name: 'Save version' }).click();
  await page.getByRole('button', { name: /^Blank start/ }).click();

  const preview = page.getByRole('region', { name: 'Version preview' });
  await expect(preview).toBeVisible();
  await expect(card(page)).toHaveCount(0);
  await expect(menuButton(page)).toHaveCount(0);

  await preview.getByRole('button', { name: 'Back to the board' }).click();
  await expect(menuButton(page)).toBeVisible();
  await expect(card(page)).toBeVisible();
  expect(await objects(board)).toEqual([]);
});
