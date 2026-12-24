import { describe, expect, it } from 'vitest';

import { exportFileName, PICTURE_AREAS, pictureScale, wholeBounds } from './export-size';

const box = (w: number, h: number) => ({ x: 0, y: 0, w, h });

describe('pictureScale', () => {
  it('is 2 for a small board', () => {
    expect(pictureScale(box(1000, 800), PICTURE_AREAS[0]!)).toBe(2);
  });

  it('keeps every side within 16,384 pixels', () => {
    expect(pictureScale(box(32_768, 10), PICTURE_AREAS[0]!)).toBe(0.5);
    expect(pictureScale(box(10, 32_768), PICTURE_AREAS[0]!)).toBe(0.5);
  });

  it('keeps the area within the limit, smaller each time', () => {
    const scales = PICTURE_AREAS.map((area) => pictureScale(box(8000, 8000), area));
    expect(scales).toEqual([1, 0.512, 0.25]);
  });
});

it('widens bounds to whole numbers', () => {
  expect(wholeBounds({ x: -1.5, y: 2.25, w: 10, h: 3.75 })).toEqual({ x: -2, y: 2, w: 11, h: 4 });
});

describe('exportFileName', () => {
  it('drops what a file name may not hold', () => {
    expect(exportFileName(' ../a\\b/c:d*e?f"g<h>i|j\u0000\u007f. ', 'png')).toBe('abcdefghij.png');
    expect(exportFileName('one \n\t  two', 'svg')).toBe('one two.svg');
  });

  it('keeps any script and emoji', () => {
    expect(exportFileName('योजना 计划 🚀', 'pdf')).toBe('योजना 计划 🚀.pdf');
  });

  it('cuts at 80 code points without splitting a pair', () => {
    expect(exportFileName('🚀'.repeat(100), 'png')).toBe(`${'🚀'.repeat(80)}.png`);
    expect(exportFileName(`${'a'.repeat(79)} b`, 'png')).toBe(`${'a'.repeat(79)}.png`);
  });

  it('falls back to "board"', () => {
    expect(exportFileName('', 'png')).toBe('board.png');
    expect(exportFileName(' .. //\ud800 ', 'svg')).toBe('board.svg');
  });
});
