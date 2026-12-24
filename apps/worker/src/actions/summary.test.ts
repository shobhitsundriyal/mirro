import { describe, expect, it } from 'vitest';

import { object } from '../fixtures';
import { buildSummaryRequest, checkSummary } from './summary';

const action = (text: string, owner: string | null = null) => ({ text, owner });
const check = (fields: object = {}) =>
  checkSummary({ title: 'T', summary: 'S', actions: [], ...fields });

describe('buildSummaryRequest', () => {
  it('sends the notes in reading order', () => {
    const request = buildSummaryRequest([object('b', { y: 9 }), object('a')]);
    expect(JSON.parse(request.user)).toEqual({
      notes: [
        { id: 'n1', text: 'a' },
        { id: 'n2', text: 'b' },
      ],
    });
    expect(request.schema).toMatchObject({ required: ['title', 'summary', 'actions'] });
  });
});

describe('checkSummary', () => {
  it('cuts a long summary after a word', () => {
    const result = check({ summary: 'word '.repeat(400) });
    const summary = result.ok ? result.value.summary : '';
    expect(summary.length).toBeLessThanOrEqual(1200);
    expect(summary.length).toBeGreaterThan(1190);
    expect(summary.endsWith(' word')).toBe(true);
  });

  it('cuts a script without spaces between characters', () => {
    const result = check({ summary: '漢'.repeat(2000) });
    expect(result.ok && result.value.summary).toBe('漢'.repeat(1200));
  });

  it('keeps 8 real actions, and owners only when there is one', () => {
    const actions = [
      action(' '),
      action('a'.repeat(200), ' Asha '),
      action('b', 'null'),
      action('c', '  '),
      ...Array.from({ length: 9 }, (_, i) => action(`more ${i}`)),
    ];
    const result = check({ actions });
    const kept = result.ok ? result.value.actions : [];
    expect(kept).toHaveLength(8);
    expect(kept.slice(0, 3)).toEqual([
      { text: 'a'.repeat(120), owner: 'Asha' },
      { text: 'b', owner: null },
      { text: 'c', owner: null },
    ]);
  });

  it.each([{ title: ' ' }, { summary: ' ' }, { actions: 'none' }])('rejects %o', (fields) => {
    expect(check(fields)).toMatchObject({ ok: false });
  });
});
