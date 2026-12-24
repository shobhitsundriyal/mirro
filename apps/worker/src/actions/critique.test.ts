import { describe, expect, it } from 'vitest';

import { object } from '../fixtures';
import { buildCritiqueRequest, checkCritique } from './critique';

const none = new Set<string>();
const link = (id: string, from: string, to: string, text = '') =>
  object(id, {
    type: 'connector',
    text,
    from: { objectId: from, anchor: 'right' },
    to: { objectId: to, anchor: 'left' },
  });

describe('buildCritiqueRequest', () => {
  it('sends the items in reading order, with their frames and links', () => {
    const items = [
      object('db', { type: 'rect', variant: 'cylinder', y: 9, parentId: 'area' }),
      object('area', { type: 'frame' }),
      object('box', { type: 'rect', y: 5, parentId: 'gone' }),
      object('idea', { y: 7 }),
    ];
    const connectors = [
      link('c1', 'idea', 'db', `  ${'x'.repeat(80)} `),
      link('c2', 'box', 'idea'),
      link('c3', 'box', 'elsewhere'),
    ];
    const { request, aliases } = buildCritiqueRequest(items, connectors, new Set(['idea']));

    expect(JSON.parse(request.user)).toEqual({
      items: [
        { id: 'n1', type: 'frame', text: 'area' },
        { id: 'n2', type: 'shape', text: 'box' },
        { id: 'n3', type: 'note', text: 'idea', commented: true },
        { id: 'n4', type: 'cylinder', text: 'db', in: 'n1' },
      ],
      links: [
        { from: 'n3', to: 'n4', label: 'x'.repeat(60) },
        { from: 'n2', to: 'n3' },
      ],
    });
    expect(aliases.get('n4')?.id).toBe('db');
    expect(request.name).toBe('critique');
    expect(request.schema).toMatchObject({ required: ['comments'] });
  });

  it('sends only as many links and as much text as fit', () => {
    const items = [object('a', { text: 'a'.repeat(20_000) }), object('b')];
    const connectors = Array.from({ length: 500 }, (_, i) =>
      link(`c${i}`, 'a', 'b', '漢'.repeat(60)),
    );
    const { request } = buildCritiqueRequest(items, connectors, none);
    const user = JSON.parse(request.user) as { items: { text: string }[]; links: unknown[] };
    expect(user.links.length).toBeGreaterThan(10);
    expect(Buffer.byteLength(JSON.stringify(user.links))).toBeLessThan(4200);
    expect(user.items[0]!.text.length).toBeLessThan(12_000);
  });
});

describe('checkCritique', () => {
  const items = Array.from({ length: 10 }, (_, i) => object(`o${i}`, { y: i }));
  const { aliases } = buildCritiqueRequest(items, [], none);
  const comment = (id: string, text = 'Who owns this?') => ({ id, text });
  const check = (comments: unknown, commented = none) =>
    checkCritique({ comments }, aliases, commented);

  it('drops what cannot be used and keeps the first 8', () => {
    const result = check(
      [
        comment('n1', ' first '),
        comment('n1', 'second'),
        comment('n2', '  '),
        comment('n99'),
        comment('n3'),
        ...Array.from({ length: 8 }, (_, i) => comment(`n${i + 3}`)),
      ],
      new Set(['o2']),
    );
    const kept = result.ok ? result.value : [];
    expect(kept.map((remark) => remark.objectId)).toEqual([
      'o0',
      'o3',
      'o4',
      'o5',
      'o6',
      'o7',
      'o8',
      'o9',
    ]);
    expect(kept[0]!.text).toBe('first');
  });

  it('cuts a long comment after a word', () => {
    const result = check([comment('n1', 'word '.repeat(200))]);
    const text = result.ok ? result.value[0]!.text : '';
    expect(text.length).toBeLessThanOrEqual(500);
    expect(text.endsWith(' word')).toBe(true);
  });

  it('accepts that there is nothing to say', () => {
    expect(check([])).toEqual({ ok: true, value: [] });
    expect(check([comment('n1')], new Set(['o0']))).toEqual({ ok: true, value: [] });
  });

  it.each([[[comment('n99')]], [[comment('n1', ' ')]], ['none'], [[{ id: 'n1' }]]])(
    'rejects %o',
    (comments) => {
      expect(check(comments)).toMatchObject({ ok: false });
    },
  );
});
