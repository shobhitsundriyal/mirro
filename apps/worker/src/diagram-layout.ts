// Where a diagram's nodes and arrows go. The model says what joins what, never coordinates.
import { Graph, layout } from '@dagrejs/dagre';
import {
  elbowPoints,
  type AiEditRequest,
  type Anchor,
  type BoardObject,
  type CreateObjectInput,
} from '@mirro/shared';

import type { Diagram, NodeKind } from './actions/diagram';
import { boxesOf, clearLeft, type Box } from './place';

const PADDING = 40;
/** Room for two edge labels side by side under a decision, and for one between two ranks. */
const NODE_GAP = 120;
const RANK_GAP = 90;
const EDGE_LABEL = { width: 140, height: 18 };
/** An actor's label is drawn below it. */
const ACTOR_LABEL = { gap: 4, width: 140, height: 14 };

const SHAPES: Record<
  NodeKind,
  { type: 'rect' | 'ellipse'; variant: string; w: number; h: number }
> = {
  step: { type: 'rect', variant: 'default', w: 180, h: 80 },
  terminal: { type: 'rect', variant: 'rounded', w: 160, h: 60 },
  decision: { type: 'rect', variant: 'diamond', w: 200, h: 130 },
  user: { type: 'ellipse', variant: 'actor', w: 60, h: 110 },
  service: { type: 'rect', variant: 'server', w: 180, h: 100 },
  database: { type: 'rect', variant: 'cylinder', w: 160, h: 110 },
  queue: { type: 'rect', variant: 'parallelogram', w: 190, h: 80 },
  external: { type: 'rect', variant: 'cloud', w: 190, h: 120 },
};

interface Placed {
  id: string;
  /** An actor's label as it is likely to be drawn, or 0 for other shapes. */
  labelWidth: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

const box = (x: number, y: number, w: number, h: number): Box => ({
  left: x,
  top: y,
  right: x + w,
  bottom: y + h,
});

/** An actor's label, which is as much in the way of a line as a shape is. */
const labelBox = (node: Placed) =>
  box(
    node.x + (node.w - node.labelWidth) / 2,
    node.y + node.h + ACTOR_LABEL.gap,
    node.labelWidth,
    ACTOR_LABEL.height,
  );

function anchorPoint({ x, y, w, h }: Placed, anchor: Anchor) {
  if (anchor === 'top') return { x: x + w / 2, y };
  if (anchor === 'bottom') return { x: x + w / 2, y: y + h };
  return { x: anchor === 'left' ? x : x + w, y: y + h / 2 };
}

/** The segments of an elbow connector between these anchors. */
function segments(from: Placed, to: Placed, [start, end]: [Anchor, Anchor]): Box[] {
  const points = elbowPoints(anchorPoint(from, start), start, anchorPoint(to, end), end);
  const lines: Box[] = [];
  for (let i = 2; i < points.length; i += 2) {
    const [x1, y1, x2, y2] = points.slice(i - 2, i + 2) as [number, number, number, number];
    lines.push(box(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x1 - x2), Math.abs(y1 - y2)));
  }
  return lines;
}

/** Above zero if the line enters the box, which is first grown (or shrunk) by `by`. */
const enters = (line: Box, target: Box, by: number) =>
  line.left < target.right + by &&
  line.right > target.left - by &&
  line.top < target.bottom + by &&
  line.bottom > target.top - by;

/** How badly a line between these anchors gets in the way: through a shape is worse than along it. */
function cost(from: Placed, to: Placed, anchors: [Anchor, Anchor], nodes: Placed[]): number {
  let total = 0;
  for (const line of segments(from, to, anchors)) {
    for (const node of nodes) {
      const own = node === from || node === to;
      const shape = box(node.x, node.y, node.w, node.h);
      if (enters(line, shape, -1)) total += 10;
      else if (!own && enters(line, shape, 4)) total += 1;
      if (node.labelWidth > 0 && enters(line, labelBox(node), -1)) total += 10;
    }
  }
  return total;
}

/** The first of the pairs, in order of preference, that gets least in the way. */
function anchorsFor(from: Placed, to: Placed, nodes: Placed[]): [Anchor, Anchor] {
  const rightward = to.x + to.w / 2 >= from.x + from.w / 2;
  const facing: [Anchor, Anchor] = rightward ? ['right', 'left'] : ['left', 'right'];
  const sides: [Anchor, Anchor][] = [facing, ['right', 'right'], ['left', 'left']];
  const down: [Anchor, Anchor][] = [['bottom', 'top']];
  const goesDown = to.y > from.y + from.h;
  const actor = from.labelWidth > 0;
  // An actor's bottom is where its label is, so its sides come first.
  const choices =
    goesDown && !actor
      ? [...down, ...sides]
      : goesDown
        ? [...sides, ...down]
        : [...sides, ...down, ['top', 'bottom'] as [Anchor, Anchor]];
  const costs = choices.map((choice) => cost(from, to, choice, nodes));
  return choices[costs.indexOf(Math.min(...costs))]!;
}

/** Top to bottom, in one titled frame centred on `at` if there is room there. */
export function layoutDiagram(
  diagram: Diagram,
  at: { x: number; y: number },
  board: readonly BoardObject[],
): Pick<AiEditRequest, 'create' | 'move'> {
  const graph = new Graph();
  graph.setGraph({ rankdir: 'TB', nodesep: NODE_GAP, ranksep: RANK_GAP });
  graph.setDefaultEdgeLabel(() => ({}));
  for (const { id, kind } of diagram.nodes) {
    const { w, h } = SHAPES[kind];
    graph.setNode(
      id,
      kind === 'user'
        ? { width: ACTOR_LABEL.width, height: h + ACTOR_LABEL.gap + ACTOR_LABEL.height }
        : { width: w, height: h },
    );
  }
  for (const { from, to, label } of diagram.edges) {
    graph.setEdge(from, to, label ? { ...EDGE_LABEL, labelpos: 'c' } : {});
  }
  layout(graph);

  // dagre gives centres, of the room a node needs: an actor sits at the top of its own.
  const spots = diagram.nodes.map((node) => {
    const { x, y, height } = graph.node(node.id) as { x: number; y: number; height: number };
    const { w, h } = SHAPES[node.kind];
    return { node, x: x - w / 2, y: y - height / 2, w, h };
  });
  const covered = spots.map(({ node, x, y, w, h }) => {
    const wide = node.kind === 'user' ? ACTOR_LABEL.width : w;
    const tall = node.kind === 'user' ? h + ACTOR_LABEL.gap + ACTOR_LABEL.height : h;
    return box(x + (w - wide) / 2, y, wide, tall);
  });
  const origin = {
    x: Math.min(...covered.map((area) => area.left)),
    y: Math.min(...covered.map((area) => area.top)),
  };
  const size = {
    w: Math.ceil(Math.max(...covered.map((area) => area.right)) - origin.x + 2 * PADDING),
    h: Math.ceil(Math.max(...covered.map((area) => area.bottom)) - origin.y + 2 * PADDING),
  };
  const top = Math.round(at.y - size.h / 2);
  const left = clearLeft({ left: Math.round(at.x - size.w / 2), top }, size, boxesOf(board));

  const frameId = crypto.randomUUID();
  const create: AiEditRequest['create'] = [
    { id: frameId, object: { type: 'frame', x: left, y: top, ...size, text: diagram.title } },
  ];
  const placed = new Map<string, Placed>();
  for (const { node, x, y, w, h } of spots) {
    const { type, variant } = SHAPES[node.kind];
    const spot: Placed = {
      id: crypto.randomUUID(),
      // About half the font size for each character; a longer label is cut to the box.
      labelWidth: node.kind === 'user' ? Math.min(ACTOR_LABEL.width, node.label.length * 8) : 0,
      x: Math.round(left + PADDING + x - origin.x),
      y: Math.round(top + PADDING + y - origin.y),
      w,
      h,
    };
    placed.set(node.id, spot);
    create.push({
      id: spot.id,
      object: {
        type,
        variant: variant as CreateObjectInput['variant'],
        x: spot.x,
        y: spot.y,
        w,
        h,
        text: node.label,
        parentId: frameId,
      },
    });
  }

  // After the nodes, so that the arrows are drawn over them.
  const nodes = [...placed.values()];
  for (const edge of diagram.edges) {
    const from = placed.get(edge.from)!;
    const to = placed.get(edge.to)!;
    const [start, end] = anchorsFor(from, to, nodes);
    create.push({
      id: crypto.randomUUID(),
      object: {
        type: 'connector',
        variant: 'elbow',
        x: 0,
        y: 0,
        w: 0,
        h: 0,
        text: edge.label,
        from: { objectId: from.id, anchor: start },
        to: { objectId: to.id, anchor: end },
      },
    });
  }
  return { create, move: [] };
}
