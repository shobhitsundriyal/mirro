// Six people edit one board at the same moment, and nothing is lost.
import type { Page } from '@playwright/test';

import { createObject, note, objects } from '../helpers/api';
import {
  addNote,
  drag,
  expectDrawn,
  startDrag,
  texts,
  typeOn,
  type Point,
} from '../helpers/canvas';
import { expect, test } from '../helpers/fixtures';

// Room for three areas side by side and two down, above a row of shared notes.
test.use({ viewport: { width: 1600, height: 1050 } });

const ROLES = ['owner', 'owner', 'owner', 'editor', 'editor', 'editor'] as const;

/** The top left corner of each person's own area. */
const area = (i: number): Point => [20 + (i % 3) * 440, 20 + Math.floor(i / 3) * 340];
const inArea = (i: number, x: number, y: number): Point => [area(i)[0] + x, area(i)[1] + y];

const SHARED = { dragged: [400, 780], typedB: [750, 780], typedC: [1050, 780] } as const;

test('six browsers editing at once all end up with every edit', async ({ board, open }) => {
  const dragged = await createObject(board, note('dragged by two', ...SHARED.dragged));
  await createObject(board, note('B:', ...SHARED.typedB));
  await createObject(board, note('C:', ...SHARED.typedC));

  const pages = await Promise.all(ROLES.map(async (role) => (await open(role)).page));
  await Promise.all(pages.map(async (page) => expectDrawn(page, await objects(board))));

  // Everyone makes three notes in their own area and moves the last one.
  await Promise.all(
    pages.map(async (page, i) => {
      await addNote(page, inArea(i, 105, 85), `p${i} first`);
      await addNote(page, inArea(i, 320, 85), `p${i} second`);
      await addNote(page, inArea(i, 105, 250), `p${i} third`);
      await drag(page, inArea(i, 105, 250), inArea(i, 300, 250));
    }),
  );

  const [first, second, third, fourth, fifth, sixth] = pages as [
    Page,
    Page,
    Page,
    Page,
    Page,
    Page,
  ];
  const [x, y] = SHARED.dragged;
  await Promise.all([
    // Two hold the same note at once, and let go after both have moved it.
    (async () => {
      await Promise.all([
        startDrag(first, [x, y], [x - 150, y]),
        startDrag(second, [x, y], [x + 120, y]),
      ]);
      await Promise.all([first.mouse.up(), second.mouse.up()]);
    })(),
    // Two type on different notes, and the other two move their own, all meanwhile.
    typeOn(third, [...SHARED.typedB], ' typed by the third'),
    typeOn(fourth, [...SHARED.typedC], ' typed by the fourth'),
    drag(fifth, inArea(4, 320, 85), inArea(4, 320, 250)),
    drag(sixth, inArea(5, 320, 85), inArea(5, 320, 105)),
  ]);

  const expected = [
    'B: typed by the third',
    'C: typed by the fourth',
    'dragged by two',
    ...ROLES.flatMap((_, i) => [`p${i} first`, `p${i} second`, `p${i} third`]),
  ].sort();

  await expect
    .poll(async () => (await objects(board)).map((object) => object.text).sort())
    .toEqual(expected);
  // Every browser, against the server.
  await expect(async () => {
    const stored = await objects(board);
    for (const page of pages) await expectDrawn(page, stored);
  }).toPass();
  for (const page of pages) expect(await texts(page)).toEqual(expected);

  // The moves are there too.
  const stored = await objects(board);
  const centre = (text: string) => {
    const object = stored.find((candidate) => candidate.text === text)!;
    return [object.x + object.w / 2, object.y + object.h / 2] as const;
  };
  const near = (actual: readonly number[], wanted: Point) => {
    expect(actual[0]).toBeCloseTo(wanted[0], -1);
    expect(actual[1]).toBeCloseTo(wanted[1], -1);
  };
  ROLES.forEach((_, i) => near(centre(`p${i} third`), inArea(i, 300, 250)));
  near(centre('p4 second'), inArea(4, 320, 250));
  near(centre('p5 second'), inArea(5, 320, 105));
  // The shared note went to one of the two places, the same for everyone.
  const shared = stored.find((object) => object.id === dragged)!;
  const landed = shared.x + shared.w / 2;
  expect([x - 150, x + 120].some((wanted) => Math.abs(landed - wanted) < 3)).toBe(true);
});
