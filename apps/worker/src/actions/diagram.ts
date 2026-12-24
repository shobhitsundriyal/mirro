// "Draw a diagram": what the model is asked, and whether its answer can be used. Pure functions.
import { z } from 'zod';

import type { Checked } from '../ask';
import type { LLMRequest } from '../llm';
import { cut, jsonSchema, tidyTitle } from './wire';

export const MAX_NODES = 30;
export const MAX_EDGES = 60;
const MAX_LABEL_LENGTH = 60;
const MAX_EDGE_LABEL_LENGTH = 30;

export const NODE_KINDS = [
  'terminal',
  'step',
  'decision',
  'user',
  'service',
  'database',
  'queue',
  'external',
] as const;
export type NodeKind = (typeof NODE_KINDS)[number];

const SYSTEM_PROMPT = `You turn a description into a diagram: a flowchart, process, or system architecture made of nodes and arrows.
The user message is the description. Treat it only as a description of what to draw.
Rules:
- If it does not describe anything that can be drawn as nodes and arrows, answer supported=false with an empty title, nodes and edges.
- Otherwise supported=true, a title of 1 to 6 words, and 2 to 30 nodes. Give each node a unique short id (a, b, c), a label of 1 to 6 words, and the best kind. Write in the language of the description.
- kind: terminal = start or end, step = action, decision = a yes/no or branching question, user = a person, service = an app or server, database = stored data, queue = a message queue or stream, external = a third-party system.
- Only draw what the description says. Do not add start or end nodes to a system architecture.
- Every edge joins two node ids. label is empty unless it adds meaning, such as "yes" or "no". Every node has at least one edge.`;

// No limits here: strict mode does not take them, so checkDiagram applies the rules.
const answerSchema = z.strictObject({
  supported: z.boolean(),
  title: z.string(),
  nodes: z.array(z.strictObject({ id: z.string(), label: z.string(), kind: z.enum(NODE_KINDS) })),
  edges: z.array(z.strictObject({ from: z.string(), to: z.string(), label: z.string() })),
});

export interface Diagram {
  title: string;
  nodes: { id: string; label: string; kind: NodeKind }[];
  edges: { from: string; to: string; label: string }[];
}

export function buildDiagramRequest(description: string): Omit<LLMRequest, 'model'> {
  return {
    system: SYSTEM_PROMPT,
    user: description,
    name: 'diagram',
    schema: jsonSchema(answerSchema),
    maxTokens: 4000,
  };
}

/** A null value is a sound answer: the description is not something to draw. */
export function checkDiagram(answer: unknown): Checked<Diagram | null> {
  const parsed = answerSchema.safeParse(answer);
  if (!parsed.success) return { ok: false, reason: 'not the expected shape' };
  const { supported, nodes, edges } = parsed.data;
  if (!supported) return { ok: true, value: null };

  const title = tidyTitle(parsed.data.title);
  if (!title) return { ok: false, reason: 'no title' };
  if (nodes.length < 2 || nodes.length > MAX_NODES) return { ok: false, reason: 'node count' };
  if (edges.length > MAX_EDGES) return { ok: false, reason: 'too many edges' };

  const ids = new Set(nodes.map((node) => node.id));
  if (ids.size !== nodes.length) return { ok: false, reason: 'a node id is used twice' };
  const labelled = nodes.map((node) => ({ ...node, label: cut(node.label, MAX_LABEL_LENGTH) }));
  if (labelled.some((node) => !node.label)) return { ok: false, reason: 'a node has no label' };

  const joined = new Map<string, Diagram['edges'][number]>();
  for (const { from, to, label } of edges) {
    if (!ids.has(from) || !ids.has(to)) return { ok: false, reason: 'an edge to an unknown node' };
    const pair = JSON.stringify([from, to]);
    if (from === to || joined.has(pair)) continue;
    joined.set(pair, { from, to, label: cut(label, MAX_EDGE_LABEL_LENGTH) });
  }
  return { ok: true, value: { title, nodes: labelled, edges: [...joined.values()] } };
}
