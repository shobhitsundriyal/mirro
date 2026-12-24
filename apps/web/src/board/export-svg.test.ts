import { OBJECT_TYPES, OBJECT_VARIANTS, type BoardObject, type ObjectType } from '@mirro/shared';
import { describe, expect, it } from 'vitest';

import { boardToSvg, type SvgTools } from './export-svg';
import { PALETTES } from './palette';

function object(id: string, fields: Partial<BoardObject> = {}): BoardObject {
  return {
    id,
    type: 'rect',
    variant: 'default',
    x: 0,
    y: 0,
    w: 100,
    h: 60,
    rotation: 0,
    fill: null,
    stroke: null,
    z: 'a0',
    text: '',
    parentId: null,
    from: null,
    to: null,
    createdBy: 'test',
    createdAt: 0,
    ...fields,
  };
}

/** No browser: a line per newline, and any string passes for a colour, so that the check is ours. */
const tools: SvgTools = {
  layoutText: (text) => text.split('\n').map((line, i) => ({ text: line, y: 14 + 20 * i })),
  canonicalColor: (value) => value,
};

const svg = (objects: BoardObject[], paths = new Map<string, number[]>()) =>
  boardToSvg({
    objects,
    paths,
    bounds: { x: -200, y: -200, w: 2000, h: 2000 },
    palette: PALETTES.light,
    background: '#eef4e8',
    tools,
  });

const POINTS = [0, 0, 0.5, 1, 1, 0, 1, 1];
const PATH = [0, 0, 100, 0, 100, 80, 200, 80];

describe('boardToSvg', () => {
  it('is a whole document with the background and the miter limit of a canvas', () => {
    const out = svg([]);
    expect(out).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="2000"/);
    expect(out).toContain('viewBox="-200 -200 2000 2000"');
    expect(out).toContain('stroke-miterlimit="10"');
    expect(out).toContain('<rect x="-200" y="-200" width="2000" height="2000" fill="#eef4e8"/>');
    expect(out.endsWith('</svg>')).toBe(true);
  });

  const every = OBJECT_TYPES.flatMap((type: ObjectType) =>
    OBJECT_VARIANTS[type].map((variant) => ({ type, variant })),
  );

  it.each(every)('draws a $variant $type', ({ type, variant }) => {
    const item = object('a', { type, variant, text: 'words', points: POINTS });
    const paths = new Map(type === 'connector' ? [['a', PATH]] : []);
    const out = svg([item], paths);
    expect(out).not.toMatch(/NaN|undefined|Infinity|null/);
    expect(out.length).toBeGreaterThan(svg([]).length + 30);
    if (type !== 'draw') expect(out).toContain('>words</tspan>');
  });

  it('escapes text', () => {
    const out = svg([object('a', { text: `<script>alert("1")</script> & 'x'` })]);
    expect(out).not.toContain('<script');
    expect(out).toContain(
      '&lt;script&gt;alert(&quot;1&quot;)&lt;/script&gt; &amp; &apos;x&apos;</tspan>',
    );
  });

  it('drops characters XML forbids and keeps the rest', () => {
    const text = 'a\u0000b\u000bc\u001fd\ud800e\udc00f\ufffeg\uffffh\tनमस्ते 世界 🚀';
    expect(svg([object('a', { text })])).toContain('>abcdefgh\tनमस्ते 世界 🚀</tspan>');
  });

  it.each([
    'red" onload="x',
    'url(#x)',
    'url(http://example.test/a.png)',
    'rgb(1,2,3)" onclick="x',
    'rgb(calc(1),2,3)',
    '#12345',
    'javascript:alert(1)',
  ])('falls back from the colour %s', (color) => {
    const items = [
      object('a', { fill: color, stroke: color }),
      object('b', { type: 'sticky', fill: color, stroke: color, text: 't' }),
      object('c', { type: 'text', fill: color, text: 't' }),
      object('d', { type: 'draw', stroke: color, points: POINTS }),
    ];
    const plain = items.map((item) => ({ ...item, fill: null, stroke: null }));
    expect(svg(items)).toBe(svg(plain));
  });

  it('splits a colour with alpha into colour and opacity', () => {
    const out = svg([object('a', { fill: '#64748b73', stroke: 'rgba(1, 2, 3, 0.5)' })]);
    expect(out).toContain('fill="#64748b" fill-opacity="0.451"');
    expect(out).toContain('stroke="#010203" stroke-opacity="0.5"');
    expect(svg([object('a', { fill: '#f008' })])).toContain('fill="#ff0000" fill-opacity="0.533"');
  });

  it('writes no id, z or other string of the board', () => {
    const out = svg([object('secret-id', { createdBy: 'secret-user', z: 'secret-z' })]);
    expect(out).not.toContain('secret');
  });

  it('puts frames first and keeps the rest in order', () => {
    const out = svg([
      object('a', { text: 'first' }),
      object('b', { type: 'frame', text: 'frame' }),
      object('c', { text: 'second' }),
    ]);
    const order = ['frame', 'first', 'second'].map((text) => out.indexOf(`>${text}</tspan>`));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order[0]).toBeGreaterThan(0);
  });

  it('places and turns an object', () => {
    const out = svg([object('a', { x: 10.12345, y: 20, rotation: 30 })]);
    expect(out).toContain('<g transform="translate(10.123 20) rotate(30)">');
  });

  it('skips a connector with a missing end', () => {
    const lost = object('a', { type: 'connector', text: 'lost' });
    expect(svg([lost])).toBe(svg([]));
  });

  it('turns the arrowhead to the last segment that has a length', () => {
    const line = object('a', { type: 'connector' });
    const out = svg([line], new Map([['a', [0, 0, 100, 0, 100, 0]]]));
    expect(out).toContain('d="M100 0L90 4.5L90 -4.5Z"');
  });

  it('makes a one-point stroke a dot and draws nothing without points', () => {
    const dot = object('a', { type: 'draw', points: [0.5, 0.5] });
    expect(svg([dot])).toContain('d="M50 30L50.01 30"');
    expect(svg([object('a', { type: 'draw', points: [] })])).not.toContain('<path');
  });

  it('smooths a stroke as Konva does', () => {
    const stroke = object('a', { type: 'draw', w: 100, h: 100, points: [0, 0, 0.5, 0, 1, 0] });
    expect(svg([stroke])).toContain('d="M0 0Q35 0 50 0Q65 0 100 0"');
  });

  it('gives each clip of two clouds its own id', () => {
    const cloud = { variant: 'cloud' } as const;
    const out = svg([object('a', cloud), object('b', cloud)]);
    const ids = [...out.matchAll(/<clipPath id="([^"]+)"/g)].map((match) => match[1]!);
    expect(ids).toHaveLength(24);
    expect(new Set(ids).size).toBe(24);
    for (const id of ids) expect(out).toContain(`clip-path="url(#${id})"`);
    expect(out.match(/<g[\s>]/g)).toHaveLength(out.match(/<\/g>/g)!.length);
  });
});
