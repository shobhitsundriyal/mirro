// The first process of the stack: prepares it, then stands in for Groq. It speaks as much of the
// chat completions API as the worker uses. It groups the notes it is sent into two themes,
// comments on the first item it is asked to review, and finds the same ideas in any text.
import { createServer, type IncomingMessage } from 'node:http';
import { z } from 'zod';

import { PORTS } from '../settings';
import { FAKE_KEY, IDEAS, REMARK, THEMES } from './groq-contract';
import { prepare } from './prepare';

const requestSchema = z.object({
  messages: z.tuple([
    z.object({ role: z.literal('system') }),
    z.object({ role: z.literal('user'), content: z.string() }),
  ]),
  response_format: z.object({
    json_schema: z.object({ name: z.enum(['themes', 'critique', 'ideas']) }),
  }),
});

const notesSchema = z.object({ notes: z.array(z.object({ id: z.string() })).min(2) });
const itemsSchema = z.object({ items: z.tuple([z.object({ id: z.string() })], z.unknown()) });

function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function read(request: IncomingMessage): Promise<string> {
  let body = '';
  for await (const chunk of request) body += chunk;
  return body;
}

function answer(body: string): string | null {
  const request = requestSchema.safeParse(json(body));
  if (!request.success) return null;
  if (request.data.response_format.json_schema.name === 'ideas') {
    return JSON.stringify({ ideas: IDEAS });
  }
  if (request.data.response_format.json_schema.name === 'critique') {
    const items = itemsSchema.safeParse(json(request.data.messages[1].content));
    if (!items.success) return null;
    return JSON.stringify({ comments: [{ id: items.data.items[0].id, text: REMARK }] });
  }
  const notes = notesSchema.safeParse(json(request.data.messages[1].content));
  if (!notes.success) return null;
  return JSON.stringify({
    themes: THEMES.map((title, i) => ({ number: i + 1, title })),
    notes: Object.fromEntries(notes.data.notes.map(({ id }, i) => [id, (i % THEMES.length) + 1])),
  });
}

let answered = 0;

const server = createServer(async (request, response) => {
  const send = (status: number, body: unknown) => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body));
  };
  if (request.url === '/health') return send(200, { answered });
  if (request.url !== '/openai/v1/chat/completions') return send(404, {});
  if (request.headers.authorization !== `Bearer ${FAKE_KEY}`) return send(401, {});
  const content = answer(await read(request));
  if (content === null) return send(400, {});
  answered += 1;
  send(200, { choices: [{ message: { content }, finish_reason: 'stop' }] });
});

await prepare();
server.listen(PORTS.groq, '127.0.0.1');
