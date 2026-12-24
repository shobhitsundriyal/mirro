import { describe, expect, it } from 'vitest';

import { buildDiagramRequest, checkDiagram } from './diagram';

const node = (id: string, label = id, kind = 'step') => ({ id, label, kind });
const edge = (from: string, to: string, label = '') => ({ from, to, label });
const answer = (fields: object = {}) => ({
  supported: true,
  title: 'Flow',
  nodes: [node('a'), node('b')],
  edges: [edge('a', 'b')],
  ...fields,
});

describe('buildDiagramRequest', () => {
  it('sends the description as it is, with a strict schema', () => {
    const request = buildDiagramRequest('Users log in');
    expect(request).toMatchObject({ user: 'Users log in', name: 'diagram', maxTokens: 4000 });
    expect(request.schema).toMatchObject({
      additionalProperties: false,
      required: ['supported', 'title', 'nodes', 'edges'],
    });
  });
});

describe('checkDiagram', () => {
  it('accepts "not something to draw" as an answer', () => {
    const result = checkDiagram({ supported: false, title: '', nodes: [], edges: [] });
    expect(result).toEqual({ ok: true, value: null });
  });

  it('tidies labels and drops loops and repeated edges', () => {
    const result = checkDiagram(
      answer({
        title: ` ${'t'.repeat(80)}`,
        nodes: [node('a', 'n'.repeat(80)), node('b', ' B ')],
        edges: [edge('a', 'b', 'e'.repeat(50)), edge('a', 'a'), edge('a', 'b'), edge('b', 'a')],
      }),
    );
    expect(result).toMatchObject({
      ok: true,
      value: {
        title: 't'.repeat(60),
        nodes: [{ label: 'n'.repeat(60) }, { label: 'B' }],
        edges: [
          { from: 'a', to: 'b', label: 'e'.repeat(30) },
          { from: 'b', to: 'a', label: '' },
        ],
      },
    });
  });

  const many = (count: number) => Array.from({ length: count }, (_, i) => node(`n${i}`));
  it.each([
    ['one node', { nodes: [node('a')], edges: [] }],
    ['31 nodes', { nodes: many(31), edges: [] }],
    ['61 edges', { edges: Array.from({ length: 61 }, () => edge('a', 'b')) }],
    ['a repeated id', { nodes: [node('a'), node('a')], edges: [] }],
    ['a blank label', { nodes: [node('a'), node('b', ' ')] }],
    ['a blank title', { title: ' ' }],
    ['an unknown node', { edges: [edge('a', 'z')] }],
    ['an unknown kind', { nodes: [node('a'), node('b', 'b', 'star')] }],
  ])('rejects %s', (_, fields) => {
    expect(checkDiagram(answer(fields))).toMatchObject({ ok: false });
  });

  it('allows 30 nodes', () => {
    expect(checkDiagram(answer({ nodes: many(30), edges: [] }))).toMatchObject({ ok: true });
  });
});
