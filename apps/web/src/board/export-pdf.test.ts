import { describe, expect, it } from 'vitest';

import { jpegToPdf, pdfPageSize } from './export-pdf';

// Not a real picture: the writer only copies it. It has bytes above 127 and a newline.
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0x0a, 0x00, 0x80, 0xff, 0xd9]);
const pdf = jpegToPdf({ jpeg, pixelWidth: 40, pixelHeight: 20, pageWidth: 15, pageHeight: 7.5 });
// One character per byte, so that positions in the string are positions in the file.
const text = Array.from(pdf, (byte) => String.fromCharCode(byte)).join('');

describe('jpegToPdf', () => {
  it('is a PDF 1.4 of one page', () => {
    expect(text.startsWith('%PDF-1.4\n')).toBe(true);
    expect(text.endsWith('%%EOF\n')).toBe(true);
    expect(text).toContain('/Count 1');
    expect(text).toContain('/MediaBox [0 0 15 7.5]');
    expect(text).toContain('/Width 40 /Height 20');
    expect(text).toContain('/ColorSpace /DeviceRGB');
    expect(text).toContain('/Filter /DCTDecode');
    expect(text).toContain('q 15 0 0 7.5 0 0 cm /Im0 Do Q');
  });

  it('has an xref that points at the objects', () => {
    const xref = Number(/startxref\n(\d+)\n/.exec(text)![1]);
    expect(text.slice(xref, xref + 9)).toBe('xref\n0 6\n');
    const offsets = [...text.slice(xref).matchAll(/(\d{10}) 00000 n \n/g)].map((m) => Number(m[1]));
    expect(offsets).toHaveLength(5);
    offsets.forEach((offset, i) => {
      expect(text.slice(offset).startsWith(`${i + 1} 0 obj\n`)).toBe(true);
    });
  });

  it('gives each stream its true length', () => {
    const streams = [...text.matchAll(/\/Length (\d+) >>\nstream\n/g)];
    expect(streams).toHaveLength(2);
    for (const match of streams) {
      const start = match.index + match[0].length;
      expect(text.slice(start + Number(match[1])).startsWith('\nendstream')).toBe(true);
    }
    const start = streams[0]!.index + streams[0]![0].length;
    expect(pdf.slice(start, start + jpeg.length)).toEqual(jpeg);
  });
});

describe('pdfPageSize', () => {
  it('is 0.75 points per board unit', () => {
    expect(pdfPageSize(1000, 400)).toEqual({ width: 750, height: 300 });
  });

  it('scales a large board down evenly to 14,400 points', () => {
    expect(pdfPageSize(96_000, 48_000)).toEqual({ width: 14_400, height: 7200 });
  });

  it('keeps every side at least 3 points', () => {
    expect(pdfPageSize(1_000_000, 60)).toEqual({ width: 14_400, height: 3 });
  });
});
