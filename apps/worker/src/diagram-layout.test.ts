import {
  boundsOf,
  createObjectInputSchema,
  elbowPoints,
  type Anchor,
  type BoardObject,
} from '@mirro/shared';
import { describe, expect, it } from 'vitest';

import { MAX_EDGES, MAX_NODES, NODE_KINDS, type Diagram } from './actions/diagram';
import { layoutDiagram } from './diagram-layout';
import { object } from './fixtures';
import type { Box } from './place';

const at = { x: 1000, y: 500 };

const diagram = (
  kinds: readonly Diagram['nodes'][number]['kind'][],
  edges: [number, number][],
) => ({
  title: 'Flow',
  nodes: kinds.map((kind, i) => ({ id: `${i}`, label: `node ${i}`, kind })),
  edges: edges.map(([from, to]) => ({ from: `${from}`, to: `${to}`, label: 'yes' })),
});

function draw(input: Diagram, board: BoardObject[] = []) {
  const edit = layoutDiagram(input, at, board);
  const [frame, ...rest] = edit.create;
  const nodes = rest.filter((created) => created.object.type !== 'connector');
  const connectors = rest.filter((created) => created.object.type === 'connector');
  return { edit, frame: frame!, nodes, connectors };
}

/** What a node covers, with the label under an actor. */
function area({ object: node }: ReturnType<typeof draw>['nodes'][number]): Box {
  const actor = node.variant === 'actor';
  const extra = actor ? 40 : 0;
  return {
    left: node.x - extra,
    right: node.x + node.w + extra,
    top: node.y,
    bottom: node.y + node.h + (actor ? 18 : 0),
  };
}

/** No line goes inside a shape, its own ends included, or an actor's label; none leaves the frame. */
function expectClear({ frame, nodes, connectors }: ReturnType<typeof draw>) {
  const byId = new Map(nodes.map((node) => [node.id, node.object]));
  const point = (end: { objectId: string; anchor: Anchor }) => {
    const { x, y, w, h } = byId.get(end.objectId)!;
    if (end.anchor === 'top') return { x: x + w / 2, y };
    if (end.anchor === 'bottom') return { x: x + w / 2, y: y + h };
    return { x: end.anchor === 'left' ? x : x + w, y: y + h / 2 };
  };
  const obstacles = nodes.flatMap(({ object: n }) => {
    const shape = { left: n.x, top: n.y, right: n.x + n.w, bottom: n.y + n.h };
    if (n.variant !== 'actor') return [shape];
    const half = Math.min(140, n.text.length * 8) / 2;
    const centre = n.x + n.w / 2;
    const label = { left: centre - half, right: centre + half };
    return [shape, { ...label, top: n.y + n.h + 4, bottom: n.y + n.h + 18 }];
  });
  const inside = frame.object;
  for (const { object: connector } of connectors) {
    const from = connector.from!;
    const to = connector.to!;
    const points = elbowPoints(point(from), from.anchor, point(to), to.anchor);
    for (let i = 0; i < points.length; i += 2) {
      const [x, y] = [points[i]!, points[i + 1]!];
      expect(x > inside.x && x < inside.x + inside.w).toBe(true);
      expect(y > inside.y && y < inside.y + inside.h).toBe(true);
    }
    for (let i = 2; i < points.length; i += 2) {
      const [x1, y1, x2, y2] = points.slice(i - 2, i + 2) as [number, number, number, number];
      for (const box of obstacles) {
        const enters =
          Math.min(x1, x2) < box.right - 1 &&
          Math.max(x1, x2) > box.left + 1 &&
          Math.min(y1, y2) < box.bottom - 1 &&
          Math.max(y1, y2) > box.top + 1;
        expect(enters, `${connector.text} ${from.anchor}-${to.anchor}`).toBe(false);
      }
    }
  }
}

function expectSound({ edit, frame, nodes, connectors }: ReturnType<typeof draw>) {
  expect(edit.move).toEqual([]);
  expect(frame.object.type).toBe('frame');
  for (const { object: created } of edit.create) {
    expect(createObjectInputSchema.safeParse(created).success).toBe(true);
  }
  const boxes = nodes.map(area);
  boxes.forEach((a, i) =>
    boxes.slice(i + 1).forEach((b) => {
      const overlap = a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
      expect(overlap).toBe(false);
    }),
  );
  const { x, y, w, h } = frame.object;
  for (const box of boxes) {
    expect(box.left).toBeGreaterThanOrEqual(x + 39);
    expect(box.top).toBeGreaterThanOrEqual(y + 39);
    expect(box.right).toBeLessThanOrEqual(x + w - 39);
    expect(box.bottom).toBeLessThanOrEqual(y + h - 39);
  }
  expect(nodes.every((node) => node.object.parentId === frame.id)).toBe(true);
  const ids = new Set(nodes.map((node) => node.id));
  for (const { object: connector } of connectors) {
    expect(connector).toMatchObject({ variant: 'elbow', x: 0, y: 0, w: 0, h: 0 });
    expect(ids.has(connector.from!.objectId) && ids.has(connector.to!.objectId)).toBe(true);
  }
}

describe('layoutDiagram', () => {
  it('draws every kind of node as its shape, then the arrows', () => {
    const chain = NODE_KINDS.slice(1).map((_, i) => [i, i + 1] as [number, number]);
    const drawn = draw(diagram(NODE_KINDS, chain));
    expectSound(drawn);
    expect(drawn.nodes.map(({ object: n }) => [n.type, n.variant, n.w, n.h])).toEqual([
      ['rect', 'rounded', 160, 60],
      ['rect', 'default', 180, 80],
      ['rect', 'diamond', 200, 130],
      ['ellipse', 'actor', 60, 110],
      ['rect', 'server', 180, 100],
      ['rect', 'cylinder', 160, 110],
      ['rect', 'parallelogram', 190, 80],
      ['rect', 'cloud', 190, 120],
    ]);
    expect(drawn.edit.create.slice(-7).every((c) => c.object.type === 'connector')).toBe(true);
    const tops = drawn.nodes.map((node) => node.object.y);
    expect(tops).toEqual([...tops].sort((a, b) => a - b));
  });

  it('runs a chain bottom to top, and a back edge round the side', () => {
    const drawn = draw(
      diagram(
        ['step', 'step', 'step'],
        [
          [0, 1],
          [1, 2],
          [2, 0],
        ],
      ),
    );
    expectSound(drawn);
    const [first, second, back] = drawn.connectors.map((c) => c.object);
    for (const down of [first!, second!]) {
      expect([down.from!.anchor, down.to!.anchor]).toEqual(['bottom', 'top']);
    }
    for (const anchor of [back!.from!.anchor, back!.to!.anchor]) {
      expect(['left', 'right']).toContain(anchor);
    }
  });

  it('leaves an actor by its sides when its targets are off to them', () => {
    const drawn = draw(
      diagram(
        ['user', 'service', 'service'],
        [
          [0, 1],
          [0, 2],
        ],
      ),
    );
    expectSound(drawn);
    const anchors = drawn.connectors.map((c) => c.object.from!.anchor);
    expect(anchors.sort()).toEqual(['left', 'right']);
  });

  // By the bottom the line would cross its own label, so it goes round the outside instead.
  it('leaves an actor by a side when it is straight above its target', () => {
    const drawn = draw(diagram(['user', 'service'], [[0, 1]]));
    expectSound(drawn);
    expectClear(drawn);
    const { from, to } = drawn.connectors[0]!.object;
    expect([from!.anchor, to!.anchor]).toEqual(['right', 'right']);
  });

  it('keeps every line of a flow with loops out of the shapes', () => {
    const kinds = {
      user: 'user',
      check: 'step',
      stock: 'decision',
      notify: 'step',
      change: 'step',
      take: 'step',
      paid: 'decision',
      another: 'step',
      pack: 'step',
      ship: 'terminal',
    } as const;
    const names = Object.keys(kinds) as (keyof typeof kinds)[];
    const edges: [keyof typeof kinds, keyof typeof kinds, string][] = [
      ['user', 'check', ''],
      ['check', 'stock', ''],
      ['stock', 'notify', 'no'],
      ['notify', 'change', ''],
      ['change', 'check', ''],
      ['stock', 'take', 'yes'],
      ['take', 'paid', ''],
      ['paid', 'another', 'no'],
      ['another', 'take', ''],
      ['paid', 'pack', 'yes'],
      ['pack', 'ship', ''],
    ];
    const drawn = draw({
      title: 'Order',
      nodes: names.map((name) => ({ id: name, label: name, kind: kinds[name] })),
      edges: edges.map(([from, to, label]) => ({ from, to, label })),
    });
    expectSound(drawn);
    expect(drawn.connectors).toHaveLength(edges.length);
    expectClear(drawn);
  });

  it('copes with cycles and the most nodes and edges', () => {
    const kinds = Array.from({ length: MAX_NODES }, (_, i) => NODE_KINDS[i % NODE_KINDS.length]!);
    const edges = Array.from(
      { length: MAX_EDGES },
      (_, i) => [i % MAX_NODES, (i * 7 + 1) % MAX_NODES] as [number, number],
    );
    const drawn = draw(diagram(kinds, edges));
    expectSound(drawn);
    expect(drawn.edit.create).toHaveLength(1 + MAX_NODES + MAX_EDGES);
    expect(drawn.edit.create.length).toBeLessThanOrEqual(500);
  });

  it('centres on the given point, or goes right of everything', () => {
    const input = diagram(['step', 'step'], [[0, 1]]);
    const clear = draw(input, [object('far', { x: -5000 })]).frame.object;
    expect(Math.abs(clear.x + clear.w / 2 - at.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(clear.y + clear.h / 2 - at.y)).toBeLessThanOrEqual(1);

    const inTheWay = object('there', { x: at.x, y: at.y });
    const aside = draw(input, [inTheWay, object('far', { x: 3000 })]).frame.object;
    expect(aside.x).toBe(boundsOf(object('far', { x: 3000 }))!.right + 120);
    expect(aside.y).toBe(clear.y);
  });
});
