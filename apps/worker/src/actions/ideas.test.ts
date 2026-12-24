import { describe, expect, it } from 'vitest';

import { buildIdeasRequest, checkIdeas } from './ideas';

describe('buildIdeasRequest', () => {
  it('sends what was said as the user message, under a strict schema', () => {
    const request = buildIdeasRequest('um, dark mode');
    expect(request).toMatchObject({ user: 'um, dark mode', name: 'ideas', maxTokens: 4000 });
    expect(request.schema).toMatchObject({ required: ['ideas'], additionalProperties: false });
  });
});

describe('checkIdeas', () => {
  it('trims, and drops empty and repeated ideas', () => {
    const ideas = ['  Dark mode ', '', 'dark MODE', 'Faster search'];
    expect(checkIdeas({ ideas })).toEqual({ ok: true, value: ['Dark mode', 'Faster search'] });
  });

  it('cuts a long idea after a word', () => {
    const checked = checkIdeas({ ideas: ['word '.repeat(60)] });
    expect(checked).toEqual({ ok: true, value: ['word '.repeat(40).trim()] });
  });

  it('keeps the first 20', () => {
    const ideas = Array.from({ length: 25 }, (_, i) => `Idea ${i}`);
    expect(checkIdeas({ ideas })).toEqual({ ok: true, value: ideas.slice(0, 20) });
  });

  it('takes an empty list as an answer', () => {
    expect(checkIdeas({ ideas: [] })).toEqual({ ok: true, value: [] });
  });

  it.each([null, {}, { ideas: 'Dark mode' }, { ideas: [1] }, { ideas: ['  ', ''] }])(
    'refuses %j',
    (answer) => {
      expect(checkIdeas(answer).ok).toBe(false);
    },
  );
});
