// The board is drawn with Konva, so there is no DOM to look at. Konva puts itself on `window`
// (for tools and tests like these), and what each browser draws is read from its scene graph.
// Only objects near the screen are mounted, and text is hidden below 25% zoom.
import type { BoardObject } from '@mirro/shared';
import { expect, type Page } from '@playwright/test';

export interface Drawn {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
}

interface SceneNode {
  id(): string;
  x(): number;
  y(): number;
  width(): number;
  height(): number;
  text(): string;
  findOne(selector: string): SceneNode | undefined;
  getChildren?(): SceneNode[];
}

interface Stage {
  x(): number;
  y(): number;
  scaleX(): number;
  width(): number;
  height(): number;
  container(): HTMLElement;
  getLayers(): { getChildren(): SceneNode[] }[];
}

declare global {
  interface Window {
    Konva?: { stages: Stage[] };
  }
}

/** Every object on this browser's canvas, but connectors, in the order of its id. */
export function drawn(page: Page): Promise<Drawn[]> {
  return page.evaluate(() => {
    // The first layer holds the board's objects; the others hold tools and cursors.
    const nodes = window.Konva?.stages[0]?.getLayers()[0]?.getChildren() ?? [];
    return nodes
      .flatMap((node) => {
        // The first thing in an object's group is its body. A connector is not a group.
        const body = node.getChildren?.()[0];
        if (!node.id() || !body) return [];
        return [
          {
            id: node.id(),
            x: node.x(),
            y: node.y(),
            w: body.width(),
            h: body.height(),
            text: node.findOne('Text')?.text() ?? '',
          },
        ];
      })
      .sort((a, b) => a.id.localeCompare(b.id));
  });
}

/** The server's objects in the same shape. */
export const asDrawn = (objects: BoardObject[]): Drawn[] =>
  objects
    .map(({ id, x, y, w, h, text }) => ({ id, x, y, w, h, text }))
    .sort((a, b) => a.id.localeCompare(b.id));

/** Waits until the canvas shows exactly these objects. */
export async function expectDrawn(page: Page, objects: BoardObject[]): Promise<void> {
  await expect.poll(() => drawn(page)).toEqual(asDrawn(objects));
}

export const texts = async (page: Page) => (await drawn(page)).map((o) => o.text).sort();

/** Where a point of the board is in the window. */
export function onScreen(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  return page.evaluate(
    ([x, y]) => {
      const stage = window.Konva!.stages[0]!;
      const box = stage.container().getBoundingClientRect();
      return {
        x: box.left + stage.x() + x * stage.scaleX(),
        y: box.top + stage.y() + y * stage.scaleX(),
      };
    },
    [x, y] as const,
  );
}

export type Point = [x: number, y: number];

/** Presses on a board point and moves, without letting go. */
export async function startDrag(page: Page, from: Point, to: Point): Promise<void> {
  const start = await onScreen(page, ...from);
  const end = await onScreen(page, ...to);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 8 });
}

export async function drag(page: Page, from: Point, to: Point): Promise<void> {
  await startDrag(page, from, to);
  await page.mouse.up();
}

export async function clickBoard(page: Page, at: Point): Promise<void> {
  const point = await onScreen(page, ...at);
  await page.mouse.click(point.x, point.y);
}

export const editor = (page: Page) => page.getByRole('textbox', { name: 'Text', exact: true });

export const tool = (page: Page, name: 'Select' | 'Sticky' | 'Comment') =>
  page.getByRole('button', { name: new RegExp(`^${name} [A-Z]$`) });

/** Makes a note with the sticky tool and types on it. */
export async function addNote(page: Page, at: Point, text: string): Promise<void> {
  await tool(page, 'Sticky').click();
  await clickBoard(page, at);
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type(text);
  await page.keyboard.press('Escape');
  await expect(editor(page)).toBeHidden();
}

/** Types at the end of an object's text. */
export async function typeOn(page: Page, at: Point, text: string): Promise<void> {
  const point = await onScreen(page, ...at);
  await page.mouse.dblclick(point.x, point.y);
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type(text);
  await page.keyboard.press('Escape');
  await expect(editor(page)).toBeHidden();
}
