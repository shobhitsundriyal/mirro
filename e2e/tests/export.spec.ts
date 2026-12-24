// Export: a viewer in light and an editor in dark download a board with every type and variant as
// PNG, SVG and PDF. The SVG has its own drawing code, so it is rasterised in the browser and
// compared, pixel by pixel, with the picture the canvas's components made.
import { readFile } from 'node:fs/promises';

import {
  boardSchema,
  OBJECT_TYPES,
  OBJECT_VARIANTS,
  type BoardObject,
  type CreateObjectInput,
} from '@mirro/shared';
import type { BrowserContext, Page } from '@playwright/test';

import { createObject, objects, request, type TestBoard } from '../helpers/api';
import { drawn } from '../helpers/canvas';
import { expect, test } from '../helpers/fixtures';

/** A channel this far out is a different colour, not anti-aliasing. */
const TOLERANCE = 48;
/** The share of pixels that may differ, over the whole picture and around any one object. */
const WHOLE_LIMIT = 0.0005;
const OBJECT_LIMIT = 0.004;

const TEXTS = {
  long: 'A long note that has to wrap over several lines, and then over several more, until it is cut off at the bottom with an ellipsis because a note has a fixed size. '.repeat(
    3,
  ),
  scripts: 'नमस्ते दुनिया, यह एक परीक्षण है\n这是一个很长的中文句子，没有空格也需要换行。',
  markup: '<script>alert("x")</script> & \'quotes\'',
};

const STROKE = [0, 0.8, 0.2, 0.1, 0.4, 0.9, 0.6, 0.2, 0.8, 0.7, 1, 0];

/** Every type and variant in a grid, then the harder cases, and one thing far away. */
async function fillBoard(board: TestBoard): Promise<void> {
  const inputs: CreateObjectInput[] = [];
  const cell = (at: number) => ({ x: (at % 6) * 260, y: Math.floor(at / 6) * 220 });
  const add = (fields: Partial<CreateObjectInput> & Pick<CreateObjectInput, 'type'>) =>
    inputs.push({ ...cell(inputs.length), w: 180, h: 130, text: '', ...fields });

  for (const type of OBJECT_TYPES) {
    if (type === 'connector') continue;
    for (const variant of OBJECT_VARIANTS[type]) {
      add({ type, variant, text: type === 'draw' ? '' : `${variant} ${type}`, points: undefined });
      if (type === 'draw') inputs[inputs.length - 1]!.points = STROKE;
    }
  }
  add({ type: 'sticky', text: TEXTS.long, rotation: 12 });
  add({ type: 'sticky', text: TEXTS.scripts, variant: 'blue', stroke: '#dc2626' });
  add({ type: 'rect', text: TEXTS.markup, fill: '#2563eb73', stroke: '#16a34a' });
  add({ type: 'rect', variant: 'cloud', fill: '#dc262673', rotation: -20, text: 'see-through' });
  add({ type: 'rect', variant: 'cylinder', fill: '#ea580c73', text: 'rotated', rotation: 30 });
  add({ type: 'text', variant: 'body', text: TEXTS.scripts, fill: '#7c3aed' });
  add({ type: 'ellipse', variant: 'actor', text: 'A person with a long name', w: 60 });
  add({ type: 'draw', variant: 'marker', points: STROKE, stroke: '#2563eb' });
  add({ type: 'draw', variant: 'thick', points: [0.5, 0.5], w: 20, h: 20 });
  add({ type: 'sticky', text: 'far away', x: 3200, y: 2400 });

  const ids: string[] = [];
  for (const input of inputs) ids.push(await createObject(board, input));

  const link = (
    variant: 'default' | 'straight' | 'elbow',
    from: number,
    to: number,
    text: string,
  ) =>
    createObject(board, {
      type: 'connector',
      variant,
      x: 0,
      y: 0,
      w: 0,
      h: 0,
      text,
      from: { objectId: ids[from]!, anchor: 'bottom' },
      to: { objectId: ids[to]!, anchor: 'left' },
    });
  await link('default', 7, 15, 'default link');
  await link('straight', 9, 17, '');
  await link('elbow', 11, 19, 'a labelled elbow connector');
}

/** Roughly where an object is painted, in board units. */
function region(object: BoardObject, all: BoardObject[]) {
  const around = (points: [number, number][], pad: number) => {
    const xs = points.map(([x]) => x);
    const ys = points.map(([, y]) => y);
    const x = Math.min(...xs) - pad;
    const y = Math.min(...ys) - pad;
    return { x, y, w: Math.max(...xs) + pad - x, h: Math.max(...ys) + pad - y };
  };
  const name = `${object.variant} ${object.type} "${object.text.slice(0, 20)}"`;
  if (object.type === 'connector') {
    const from = all.find((other) => other.id === object.from!.objectId)!;
    const to = all.find((other) => other.id === object.to!.objectId)!;
    const ends: [number, number][] = [
      [from.x + from.w / 2, from.y + from.h],
      [to.x, to.y + to.h / 2],
    ];
    return { name, ...around(ends, 12) };
  }
  const angle = (object.rotation * Math.PI) / 180;
  const corner = (x: number, y: number): [number, number] => [
    object.x + x * Math.cos(angle) - y * Math.sin(angle),
    object.y + x * Math.sin(angle) + y * Math.cos(angle),
  ];
  // A frame's title is above it, and an actor's label below and wider.
  const top = object.type === 'frame' ? -28 : 0;
  const actor = object.variant === 'actor';
  const side = actor ? Math.max(0, (140 - object.w) / 2) : 0;
  const bottom = object.h + (actor ? 26 : 0);
  const corners = [
    corner(-side, top),
    corner(object.w + side, top),
    corner(-side, bottom),
    corner(object.w + side, bottom),
  ];
  return { name, ...around(corners, 6) };
}

async function exportAs(page: Page, label: 'PNG image' | 'SVG image' | 'PDF document') {
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const started = page.waitForEvent('download');
  await page.getByRole('button', { name: label }).click();
  const download = await started;
  return { name: download.suggestedFilename(), bytes: await readFile(await download.path()) };
}

/** The JPEG inside our PDF. */
function jpegOf(pdf: Buffer): Buffer {
  const text = pdf.toString('latin1');
  const match = /\/DCTDecode \/Length (\d+) >>\nstream\n/.exec(text)!;
  const start = match.index + match[0].length;
  return pdf.subarray(start, start + Number(match[1]));
}

const view = (page: Page) =>
  page.evaluate(() => {
    const stages = window.Konva!.stages;
    const stage = stages[0]!;
    return { x: stage.x(), y: stage.y(), scale: stage.scaleX(), stages: stages.length };
  });

/** Loads the three pictures in the page and compares the other two with the PNG. */
function compare(
  page: Page,
  files: { png: Buffer; svg: Buffer; jpeg: Buffer },
  regions: ReturnType<typeof region>[],
) {
  return page.evaluate(
    async ({ png, svg, jpeg, regions, tolerance }) => {
      const load = async (base64: string, type: string) => {
        const image = new Image();
        image.src = `data:${type};base64,${base64}`;
        await image.decode();
        return image;
      };
      const source = new TextDecoder().decode(Uint8Array.from(atob(svg), (c) => c.charCodeAt(0)));
      const xml = new DOMParser().parseFromString(source, 'image/svg+xml');
      const [left = 0, top = 0, width = 0, height = 0] = xml.documentElement
        .getAttribute('viewBox')!
        .split(' ')
        .map(Number);

      const images = {
        png: await load(png, 'image/png'),
        svg: await load(svg, 'image/svg+xml'),
        jpeg: await load(jpeg, 'image/jpeg'),
      };
      const { naturalWidth: w, naturalHeight: h } = images.png;
      const pixels = (image: HTMLImageElement) => {
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const context = canvas.getContext('2d', { willReadFrequently: true })!;
        context.drawImage(image, 0, 0, w, h);
        return context.getImageData(0, 0, w, h).data;
      };
      const base = pixels(images.png);
      const scale = w / width;

      // JPEG keeps colour at half the sharpness, so small ink on a coloured note is off in single
      // channels while it looks the same: it is compared by brightness.
      const bright = (data: Uint8ClampedArray, i: number) =>
        0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
      const channels = (other: Uint8ClampedArray, i: number) =>
        Math.max(...[0, 1, 2].map((c) => Math.abs(base[i + c]! - other[i + c]!)));
      const brightness = (other: Uint8ClampedArray, i: number) =>
        Math.abs(bright(base, i) - bright(other, i));

      const against = (other: Uint8ClampedArray, distance: typeof channels) => {
        const wrong = new Uint8Array(w * h);
        let count = 0;
        for (let i = 0; i < wrong.length; i++) {
          if (distance(other, i * 4) > tolerance) {
            wrong[i] = 1;
            count++;
          }
        }
        let worst = { name: '', share: 0 };
        for (const box of regions) {
          const x0 = Math.max(0, Math.floor((box.x - left) * scale));
          const y0 = Math.max(0, Math.floor((box.y - top) * scale));
          const x1 = Math.min(w, Math.ceil((box.x + box.w - left) * scale));
          const y1 = Math.min(h, Math.ceil((box.y + box.h - top) * scale));
          let inside = 0;
          for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) inside += wrong[y * w + x]!;
          }
          const share = inside / ((x1 - x0) * (y1 - y0));
          if (share > worst.share) worst = { name: box.name, share };
        }
        return { whole: count / wrong.length, worst };
      };
      const rasterised = pixels(images.svg);
      return {
        parsed: xml.querySelector('parsererror') === null,
        scripts: xml.querySelectorAll('script').length,
        text: xml.documentElement.textContent,
        bounds: { width, height },
        png: { width: w, height: h },
        jpeg: { width: images.jpeg.naturalWidth, height: images.jpeg.naturalHeight },
        background: Array.from(base.slice(0, 3)),
        svgDiff: against(rasterised, channels),
        jpegDiff: against(pixels(images.jpeg), brightness),
      };
    },
    {
      png: files.png.toString('base64'),
      svg: files.svg.toString('base64'),
      jpeg: files.jpeg.toString('base64'),
      regions,
      tolerance: TOLERANCE,
    },
  );
}

const inTheme = (theme: 'light' | 'dark') => ({
  before: async (context: BrowserContext) => {
    await context.addInitScript((value) => {
      if (window.location.protocol.startsWith('http')) {
        window.localStorage.setItem('mirro.theme', value);
      }
    }, theme);
  },
});

test('a viewer and an editor export the board as PNG, SVG and PDF', async ({ board, open }) => {
  test.setTimeout(120_000);
  await fillBoard(board);
  const all = await objects(board);
  const loaded = await request('GET', `/boards/${board.id}`, board.tokens.owner);
  const title = boardSchema.safeParse(await loaded.json()).data!.title;

  for (const [role, theme, background] of [
    ['viewer', 'light', [0xee, 0xf4, 0xe8]],
    ['editor', 'dark', [0x1d, 0x1d, 0x20]],
  ] as const) {
    const { page } = await open(role, inTheme(theme));
    await expect.poll(async () => (await drawn(page)).length).toBeGreaterThan(0);
    // The far note is not on the canvas, and must be in the files all the same.
    expect((await drawn(page)).map((object) => object.text)).not.toContain('far away');
    const before = await view(page);

    const png = await exportAs(page, 'PNG image');
    const svg = await exportAs(page, 'SVG image');
    const pdf = await exportAs(page, 'PDF document');
    expect([png.name, svg.name, pdf.name]).toEqual(
      ['png', 'svg', 'pdf'].map((extension) => `${title}.${extension}`),
    );
    expect(await view(page)).toEqual(before);
    await expect(page.getByRole('alert')).toHaveCount(0);

    expect(png.bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(pdf.bytes.subarray(0, 5).toString()).toBe('%PDF-');
    const result = await compare(
      page,
      { png: png.bytes, svg: svg.bytes, jpeg: jpegOf(pdf.bytes) },
      all.map((object) => region(object, all)),
    );

    expect(result.parsed).toBe(true);
    expect(result.scripts).toBe(0);
    for (const object of all) {
      // Wrapped text is split over spans, so only the short ones are looked for whole.
      if (object.text && object.text.length < 12) expect(result.text).toContain(object.text);
    }
    expect(result.text).toContain('<script>');
    expect(result.text).toContain('नमस्ते');
    expect(result.text).toContain('中文');
    expect(result.text).toContain('far away');
    expect(result.bounds.width).toBeGreaterThan(3200);
    expect(result.png).toEqual({
      width: result.bounds.width * 2,
      height: result.bounds.height * 2,
    });
    expect(result.jpeg).toEqual(result.png);
    result.background.forEach((channel, i) => {
      expect(Math.abs(channel - background[i]!)).toBeLessThanOrEqual(2);
    });
    for (const diff of [result.svgDiff, result.jpegDiff]) {
      expect(diff.whole).toBeLessThan(WHOLE_LIMIT);
      expect(diff.worst.share, diff.worst.name).toBeLessThan(OBJECT_LIMIT);
    }
  }
});

test('an empty board has nothing to export', async ({ open }) => {
  const { page } = await open('viewer');
  let downloads = 0;
  page.on('download', () => downloads++);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByRole('button', { name: 'PNG image' }).click();
  await expect(page.getByRole('alert')).toHaveText(
    'This board is empty, so there is nothing to export.',
  );
  await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeEnabled();
  expect(downloads).toBe(0);
});
