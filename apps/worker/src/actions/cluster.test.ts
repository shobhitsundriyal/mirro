import { describe, expect, it } from 'vitest';

import { object } from '../fixtures';
import { buildClusterRequest, checkCluster } from './cluster';

const notes = [object('bottom', { y: 200 }), object('right', { x: 300 }), object('left', { x: 0 })];
const { aliases } = buildClusterRequest(notes);
const THEMES = [
  { number: 1, title: 'First' },
  { number: 2, title: 'Second' },
];
const check = (themes: unknown, notes: unknown) => checkCluster({ themes, notes }, aliases);

const userNotes = (request: { user: string }) =>
  (JSON.parse(request.user) as { notes: { id: string; text: string }[] }).notes;

describe('buildClusterRequest', () => {
  it('names notes in reading order', () => {
    expect(userNotes(buildClusterRequest(notes).request)).toEqual([
      { id: 'n1', text: 'left' },
      { id: 'n2', text: 'right' },
      { id: 'n3', text: 'bottom' },
    ]);
  });

  it('trims long texts to fit, without halving a character', () => {
    const long = [
      object('a', { text: `x${'😀'.repeat(5000)}` }),
      object('b', { text: 'é'.repeat(9000) }),
      object('c', { text: 'short' }),
    ];
    const texts = userNotes(buildClusterRequest(long).request).map((note) => note.text);
    expect(texts).toContain('short');
    const total = texts.reduce((sum, text) => sum + Buffer.byteLength(text), 0);
    expect(total).toBeLessThanOrEqual(12_000);
    expect(total).toBeGreaterThan(11_900);
    for (const text of texts) expect(Buffer.from(text).toString()).toBe(text);
    // Only the model sees the trimmed text.
    expect(long[1]!.text).toHaveLength(9000);
  });

  it('asks for fewer themes when there are fewer notes', () => {
    const system = (count: number) =>
      buildClusterRequest(Array.from({ length: count }, (_, i) => object(`${i}`))).request.system;
    expect(system(2)).toContain('2 to 2 themes');
    expect(system(12)).toContain('2 to 4 themes');
    expect(system(100)).toContain('2 to 8 themes');
  });

  it('sends a strict schema', () => {
    const { schema } = buildClusterRequest(notes).request;
    expect(schema).toMatchObject({ additionalProperties: false, required: ['themes', 'notes'] });
    expect(schema).toMatchObject({ properties: { notes: { required: ['n1', 'n2', 'n3'] } } });
    expect(JSON.stringify(schema)).not.toMatch(/minLength|maxItems|\$schema/);
  });
});

describe('checkCluster', () => {
  it('returns the notes of each theme in reading order, with a tidy title', () => {
    const themes = [{ number: 1, title: `  ${'t'.repeat(80)} ` }, THEMES[1]];
    const result = check(themes, { n3: 1, n1: 1, n2: 2 });
    expect(
      result.ok &&
        result.value.map(({ title, notes }) => ({ title, ids: notes.map((note) => note.id) })),
    ).toEqual([
      { title: 't'.repeat(60), ids: ['left', 'bottom'] },
      { title: 'Second', ids: ['right'] },
    ]);
  });

  it('leaves out a theme that no note is in', () => {
    const result = check(THEMES, { n1: 2, n2: 2, n3: 2 });
    expect(result.ok && result.value.map((group) => group.title)).toEqual(['Second']);
  });

  const all = { n1: 1, n2: 1, n3: 2 };
  it.each([
    ['a missing note', THEMES, { n1: 1, n2: 1 }],
    ['an unknown note', THEMES, { ...all, n4: 1 }],
    ['an unknown theme', THEMES, { ...all, n3: 3 }],
    ['a blank title', [THEMES[0], { number: 2, title: '  ' }], all],
    ['a repeated theme number', [...THEMES, { number: 2, title: 'Third' }], all],
    ['no themes', [], all],
    ['the wrong shape', 'themes', all],
  ])('rejects %s', (_, themes, notes) => {
    expect(check(themes, notes)).toMatchObject({ ok: false, reason: expect.any(String) });
  });
});
