import type { Comment } from '@mirro/shared';
import { describe, expect, it } from 'vitest';

import { activeQuery, applyChoice, matchMembers, mentionIds, mentionSegments } from './mentions';
import { toThreads } from './useComments';

const comment = (id: string, minute: number, parentId: string | null = null): Comment => ({
  id,
  boardId: 'board',
  objectId: null,
  x: parentId ? null : 0,
  y: parentId ? null : 0,
  parentId,
  author: null,
  isAi: false,
  body: id,
  resolved: false,
  mentions: [],
  createdAt: new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString(),
});

describe('toThreads', () => {
  it('groups replies under their thread, oldest first', () => {
    const threads = toThreads([
      comment('b', 5),
      comment('a2', 4, 'a'),
      comment('a', 1),
      comment('a1', 2, 'a'),
      comment('orphan', 3, 'gone'),
    ]);
    expect(threads.map((t) => [t.root.id, t.replies.map((r) => r.id)])).toEqual([
      ['a', ['a1', 'a2']],
      ['b', []],
    ]);
  });
});

describe('mentionSegments', () => {
  const marked = (body: string, names: string[]) =>
    mentionSegments(body, names)
      .filter((s) => s.mention)
      .map((s) => s.text);

  it('takes the longest name first and keeps the whole text', () => {
    const body = 'Hi @Ana Lima,\nand @Ana!';
    expect(marked(body, ['Ana', 'Ana Lima'])).toEqual(['@Ana Lima', '@Ana']);
    expect(
      mentionSegments(body, ['Ana', 'Ana Lima'])
        .map((s) => s.text)
        .join(''),
    ).toBe(body);
  });

  it('ignores names inside longer words and addresses', () => {
    expect(marked('@Anabel me@Ana @Bo', ['Ana'])).toEqual([]);
  });
});

describe('activeQuery', () => {
  it('finds an @ at the start or after space or punctuation', () => {
    expect(activeQuery('@an', 3)).toEqual({ start: 0, query: 'an' });
    expect(activeQuery('hi (@ana li', 11)).toEqual({ start: 4, query: 'ana li' });
    expect(activeQuery('@', 1)).toEqual({ start: 0, query: '' });
  });

  it('ignores addresses, a following space, other lines and text after the caret', () => {
    expect(activeQuery('me@ana', 6)).toBeNull();
    expect(activeQuery('@ x', 3)).toBeNull();
    expect(activeQuery('@a\nb', 4)).toBeNull();
    expect(activeQuery('a @bo', 1)).toBeNull();
  });
});

describe('matchMembers', () => {
  const members = [{ name: 'Ana Lima', email: 'al@example.com' }];
  it('matches the start of any word of the name, or of the email', () => {
    for (const query of ['', 'an', 'li', 'ana l', 'al@']) {
      expect(matchMembers(members, query)).toHaveLength(1);
    }
    expect(matchMembers(members, 'na')).toHaveLength(0);
  });
});

describe('applyChoice', () => {
  it('replaces the query and leaves one space', () => {
    expect(applyChoice('hi @an there', { start: 3, query: 'an' }, 6, 'Ana Lima')).toEqual({
      text: 'hi @Ana Lima there',
      caret: 13,
    });
  });
});

describe('mentionIds', () => {
  it('keeps the chosen ids that are still named', () => {
    const chosen = [
      { id: '1', name: 'Sam' },
      { id: '2', name: 'Sam' },
      { id: '3', name: 'Bo' },
      { id: '1', name: 'Sam' },
    ];
    expect(mentionIds('@Sam hello', chosen)).toEqual(['1', '2']);
    expect(mentionIds('nobody', chosen)).toEqual([]);
  });

  it('does not count a name that is only part of another', () => {
    const chosen = [
      { id: '1', name: 'Ana' },
      { id: '2', name: 'Ana Lima' },
    ];
    expect(mentionIds('@Ana Lima', chosen)).toEqual(['2']);
  });
});
