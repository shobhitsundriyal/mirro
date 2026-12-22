// A real Yjs client, as the browser would be.
import { HocuspocusProvider } from '@hocuspocus/provider';
import {
  createObject,
  listObjects,
  statelessMessageSchema,
  updateObject,
  type BoardObject,
  type CreateObjectInput,
  type Role,
  type StatelessMessage,
  type UpdateObjectInput,
} from '@mirro/shared';
import * as Y from 'yjs';

import { shape } from './shape';
import { waitFor } from './wait';

export const sticky = (
  text: string,
  extra: Partial<CreateObjectInput> = {},
): CreateObjectInput => ({
  type: 'sticky',
  x: 10,
  y: 20,
  w: 100,
  h: 100,
  text,
  ...extra,
});

export function connect(url: string, boardId: string, token: string, doc = new Y.Doc()) {
  const roles: Role[] = [];
  const messages: StatelessMessage[] = [];
  const closes: string[] = [];
  let settle: (outcome: 'synced' | 'denied') => void = () => {};
  const outcome = new Promise<'synced' | 'denied'>((resolve) => (settle = resolve));

  const provider = new HocuspocusProvider({
    url,
    name: boardId,
    token,
    document: doc,
    onSynced: () => settle('synced'),
    onAuthenticationFailed: () => settle('denied'),
    onClose: ({ event }) => closes.push(event.reason),
    onStateless: ({ payload }) => {
      const message = shape(statelessMessageSchema, JSON.parse(payload));
      messages.push(message);
      if (message.type === 'role') roles.push(message.role);
    },
  });
  let destroyed = false;

  return {
    doc,
    provider,
    roles,
    messages,
    closes,
    outcome,
    objects: (): BoardObject[] => listObjects(doc),
    get: (id: string) => listObjects(doc).find((object) => object.id === id),
    create(input: CreateObjectInput, createdBy = 'ws-test'): string {
      return createObject(doc, input, { createdBy, origin: 'test' });
    },
    update(id: string, patch: UpdateObjectInput): void {
      if (!updateObject(doc, id, patch, 'test')) throw new Error(`No object ${id}`);
    },
    /** Resolves when the server has acknowledged every local edit. */
    async acked(): Promise<void> {
      await waitFor(() => !provider.hasUnsyncedChanges, 'the server to acknowledge edits');
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      provider.destroy();
    },
  };
}

export type WsClient = ReturnType<typeof connect>;
