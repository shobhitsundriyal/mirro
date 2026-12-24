import type { AiEdit, AiJob, BoardObject } from '@mirro/shared';
import { describe, expect, it } from 'vitest';

import {
  applyFetched,
  describeEdit,
  itemsToUse,
  jobListSchema,
  mergeJobs,
  notesToUse,
  progressText,
  settlePrompt,
} from './ai-jobs';
import { parseStateless } from './stateless';

const job = (patch: Partial<AiJob> = {}): AiJob => ({
  id: '6f6c1a52-4a54-4d0e-9d0c-0c6a3b9a1e01',
  kind: 'cluster',
  status: 'queued',
  progress: 0,
  error: null,
  requestedBy: { id: 'u1', name: 'Ada' },
  createdAt: '2026-12-24T10:00:00.000Z',
  ...patch,
});
const OTHER = '6f6c1a52-4a54-4d0e-9d0c-0c6a3b9a1e02';

describe('mergeJobs', () => {
  it('takes news that is further along', () => {
    const running = job({ status: 'running', progress: 40 });
    expect(mergeJobs([job()], [running])).toEqual([running]);
    const done = job({ status: 'succeeded', progress: 100 });
    expect(mergeJobs([running], [done])).toEqual([done]);
  });

  it('ignores late news', () => {
    const done = job({ status: 'failed', error: 'No' });
    expect(mergeJobs([done], [job({ status: 'running', progress: 90 })])).toEqual([done]);
    expect(mergeJobs([done], [job({ status: 'succeeded', progress: 100 })])).toEqual([done]);
  });

  it('lets a running job go back to waiting, as the provider limit makes it do', () => {
    const running = job({ status: 'running', progress: 30 });
    expect(mergeJobs([running], [job()])).toEqual([job()]);
  });

  it('keeps jobs apart by id, newest first', () => {
    const later = job({ id: OTHER, createdAt: '2026-12-24T10:01:00.000Z' });
    expect(mergeJobs([job()], [later])).toEqual([later, job()]);
  });
});

describe('applyFetched', () => {
  it('drops a live job the server no longer lists, but not one heard of since asking', () => {
    expect(applyFetched([job()], new Set([job().id]), [])).toEqual([]);
    expect(applyFetched([job()], new Set(), [])).toEqual([job()]);
    const failed = job({ status: 'failed' });
    expect(applyFetched([failed], new Set([failed.id]), [])).toEqual([failed]);
  });
});

const note = (id: string, text = 'idea', type = 'sticky') => ({ id, text, type }) as BoardObject;

describe('notesToUse', () => {
  const board = [note('a'), note('b'), note('c'), note('blank', '  '), note('r', 'x', 'rect')];

  it('uses every note with text when none is selected', () => {
    const all = { ids: ['a', 'b', 'c'], line: 'Uses all 3 notes on the board', usable: true };
    expect(notesToUse(board, [], 2)).toEqual(all);
    expect(notesToUse(board, ['r', 'blank'], 1)).toEqual(all);
  });

  it('uses the selected notes, and needs as many as asked for', () => {
    expect(notesToUse(board, ['a', 'c', 'r'], 2)).toEqual({
      ids: ['a', 'c'],
      line: 'Uses the 2 selected notes',
      usable: true,
    });
    expect(notesToUse(board, ['a', 'blank'], 2)).toMatchObject({
      usable: false,
      line: 'Select at least 2 notes, or none to use them all',
    });
    expect(notesToUse(board, ['a'], 1)).toEqual({
      ids: ['a'],
      line: 'Uses the selected note',
      usable: true,
    });
  });

  it('refuses too many and too few', () => {
    const many = Array.from({ length: 101 }, (_, i) => note(`n${i}`));
    expect(notesToUse(many, [], 1)).toMatchObject({
      usable: false,
      line: 'The AI works with up to 100 notes at a time. Select fewer notes.',
    });
    expect(notesToUse(many, ['n1', 'n2'], 2).usable).toBe(true);
    expect(notesToUse([note('a')], [], 2)).toMatchObject({
      usable: false,
      line: 'Write on at least 2 notes first',
    });
    expect(notesToUse([note('a')], [], 1).line).toBe('Uses the only note on the board');
    expect(notesToUse([], [], 1)).toMatchObject({ usable: false, line: 'Write on a note first' });
  });
});

describe('itemsToUse', () => {
  const board = [
    note('a'),
    note('r', 'x', 'rect'),
    note('f', 'x', 'frame'),
    note('blank', ' ', 'text'),
    note('line', 'x', 'connector'),
  ];

  it('uses every item with text, or the selected ones', () => {
    expect(itemsToUse(board, ['blank', 'line'])).toEqual({
      ids: ['a', 'r', 'f'],
      line: 'Uses all 3 items with text on the board',
      usable: true,
    });
    expect(itemsToUse(board, ['a', 'r']).line).toBe('Uses the 2 selected items');
    expect(itemsToUse(board, ['f']).line).toBe('Uses the selected item');
    expect(itemsToUse([note('a')], []).line).toBe('Uses the only item with text on the board');
  });

  it('refuses none and too many', () => {
    expect(itemsToUse([], [])).toMatchObject({
      usable: false,
      line: 'Write something on the board first',
    });
    const many = Array.from({ length: 101 }, (_, i) => note(`n${i}`));
    expect(itemsToUse(many, [])).toMatchObject({
      usable: false,
      line: 'The AI works with up to 100 items at a time. Select fewer items.',
    });
  });
});

describe('wording', () => {
  const edit = (kind: AiEdit['kind']) => ({ kind, created: [], moved: [] }) as unknown as AiEdit;

  it('says what a diagram and a summary did, and are doing', () => {
    expect(describeEdit(edit('diagram'))).toBe('added a diagram');
    expect(describeEdit(edit('summary'))).toBe('added a summary');
    expect(progressText(job({ kind: 'diagram', status: 'running' }))).toBe('Drawing the diagram…');
    expect(progressText(job({ kind: 'summary', status: 'running' }))).toBe('Summarising notes…');
    expect(progressText(job({ kind: 'summary' }))).toBe('Waiting for the AI…');
    expect(progressText(job({ kind: 'critique', status: 'running' }))).toBe('Reviewing the board…');
  });

  it.each([
    [1, 'added 1 note'],
    [5, 'added 5 notes'],
  ])('counts the %i notes made from ideas', (notes, said) => {
    const created = Array.from({ length: notes }, (_, i) => ({ id: `${i}`, text: 'an idea' }));
    expect(describeEdit({ ...edit('ideas'), created })).toBe(said);
    expect(progressText(job({ kind: 'ideas', status: 'running' }))).toBe('Writing notes…');
  });
});

describe('jobListSchema', () => {
  it('leaves out a job it cannot read, and keeps the rest', () => {
    const newer = { ...job({ id: OTHER }), kind: 'translate' };
    const parsed = jobListSchema.safeParse({ jobs: [newer, job()], usedToday: 2 });
    expect(parsed.data).toEqual({ jobs: [job()], usedToday: 2 });
  });
});

describe('settlePrompt', () => {
  const prompt = { text: 'a flow', sent: { jobId: job().id, text: 'a flow' } };

  it('waits while the diagram is being drawn, or is not heard of', () => {
    expect(settlePrompt(prompt, [job({ status: 'running' })])).toBe(prompt);
    expect(settlePrompt(prompt, [])).toBe(prompt);
  });

  it('empties the description once drawn, and keeps it after a failure or a change', () => {
    const done = [job({ status: 'succeeded' })];
    expect(settlePrompt(prompt, done)).toEqual({ text: '', sent: null });
    expect(settlePrompt(prompt, [job({ status: 'failed' })])).toEqual({
      text: 'a flow',
      sent: null,
    });
    expect(settlePrompt({ ...prompt, text: 'another' }, done).text).toBe('another');
  });
});

describe('parseStateless', () => {
  it('passes a job on, and nothing that is malformed', () => {
    const message = { type: 'ai-job', job: job() };
    expect(parseStateless(JSON.stringify(message))).toEqual(message);
    expect(parseStateless(JSON.stringify({ type: 'ai-job' }))).toBeNull();
    expect(parseStateless('not json')).toBeNull();
  });
});
