import type { Socket } from 'node:net';

import { Server, type Document } from '@hocuspocus/server';
import { getBoardRole, type Db } from '@mirro/db';
import { applyAiEdit, listObjects, type StatelessMessage } from '@mirro/shared';
import { canEdit, type Role } from '@mirro/shared/roles';
import { verifyToken } from '@mirro/shared/token';
import type { Logger } from 'pino';
import { z } from 'zod';

import { applyOps } from './apply.js';
import {
  boardNotFound,
  createInternalHandler,
  HttpError,
  type InternalService,
} from './internal.js';
import { createBoardStore, Persistence } from './persistence.js';

export interface SyncServerOptions {
  db: Db;
  logger: Logger;
  jwtSecret: string;
  internalSecret: string;
  /** 0 (the default) picks a free port. */
  port?: number;
  debounceMs?: number;
  accessSweepMs?: number;
  autoVersionIntervalMs?: number;
}

export interface ConnectionContext {
  userId: string;
  role: Role;
}

// Upper case would open a second in-memory document for the same board.
const documentNameSchema = z.uuid().refine((name) => name === name.toLowerCase());

export function createSyncServer(options: SyncServerOptions) {
  const { db, logger, jwtSecret, internalSecret } = options;
  const debounce = options.debounceMs ?? 1000;
  const store = createBoardStore(db);
  const persistence = new Persistence(store, logger, options.autoVersionIntervalMs);
  let closing = false;

  const server = new Server({
    port: options.port ?? 0,
    stopOnSignals: false,
    quiet: true,
    debounce,
    maxDebounce: Math.max(5000, debounce),

    async onAuthenticate({ token, documentName, connectionConfig }) {
      const rejected = new Error('Not authorised');
      if (closing || !documentNameSchema.safeParse(documentName).success) throw rejected;
      const userId = await verifyToken(token, jwtSecret);
      if (!userId) throw rejected;
      let role: Role | null;
      try {
        role = await getBoardRole(db, userId, documentName);
      } catch (error) {
        logger.error({ err: error, boardId: documentName }, 'role lookup failed');
        throw rejected;
      }
      if (!role) throw rejected;
      connectionConfig.readOnly = !canEdit(role);
      return { userId, role } satisfies ConnectionContext;
    },

    onLoadDocument: ({ document }) => persistence.load(document),

    async afterLoadDocument({ document }) {
      persistence.attach(document);
    },

    onStoreDocument: ({ document }) => persistence.flush(document),

    // Runs before every unload. Throwing keeps the document, and its unsaved edits, in memory.
    async beforeUnloadDocument({ document, instance }) {
      try {
        await persistence.flush(document);
      } catch (error) {
        // During shutdown nothing would retry, and destroy() would wait for ever.
        if (!instance.isShuttingDown) throw error;
        logger.error({ boardId: document.name }, 'unsaved changes lost at shutdown');
      }
    },
  });
  const { hocuspocus, httpServer } = server;

  /** Runs `use` on the live document, which stays loaded until `use` has finished. */
  async function withDocument<T>(
    boardId: string,
    context: { origin: string },
    use: (document: Document) => T | Promise<T>,
  ): Promise<T> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const connection = await hocuspocus.openDirectConnection(boardId, context);
      const document = connection.document!;
      // It can be unloaded between being loaded and the connection registering on it. A
      // destroyed one is left alone: disconnecting would schedule a store under its name.
      if (hocuspocus.documents.get(boardId) !== document || document.isDestroyed) continue;
      try {
        return await use(document);
      } finally {
        await connection.disconnect({ unloadImmediately: false });
      }
    }
    throw new Error(`Could not open board ${boardId}`);
  }

  let accessChain: Promise<unknown> = Promise.resolve();

  async function checkAccess(onlyUserId?: string): Promise<void> {
    const roles = new Map<string, Promise<Role | null>>();
    let failure: unknown;
    for (const document of [...hocuspocus.documents.values()]) {
      for (const connection of document.getConnections()) {
        const context = connection.context as ConnectionContext;
        if (onlyUserId && context.userId !== onlyUserId) continue;

        const key = `${context.userId} ${document.name}`;
        let lookup = roles.get(key);
        if (!lookup) {
          lookup = getBoardRole(db, context.userId, document.name);
          roles.set(key, lookup);
        }
        let role: Role | null;
        try {
          role = await lookup;
        } catch (error) {
          failure = error;
          continue;
        }
        if (!document.hasConnection(connection)) continue;

        if (!role) {
          // Messages already queued are still processed after close().
          connection.readOnly = true;
          connection.close({ code: 4403, reason: 'Forbidden' });
        } else if (role !== context.role) {
          context.role = role;
          connection.readOnly = !canEdit(role);
          const message: StatelessMessage = { type: 'role', role };
          connection.sendStateless(JSON.stringify(message));
        }
      }
    }
    if (failure) throw failure;
  }

  // One check at a time, so that an older lookup never overwrites a newer one.
  function recheckAccess(userId?: string): Promise<void> {
    const run = accessChain.then(() => checkAccess(userId));
    accessChain = run.catch(() => {});
    return run;
  }

  let sweeping = false;
  const sweep = setInterval(() => {
    hocuspocus.retryFailedStores();
    // Catches any idle document that a failed unload left behind.
    for (const document of hocuspocus.documents.values()) {
      if (document.getConnectionsCount() === 0) unload(document);
    }
    if (sweeping) return;
    sweeping = true;
    recheckAccess()
      .catch((error: unknown) => logger.error({ err: error }, 'access sweep failed'))
      .finally(() => (sweeping = false));
  }, options.accessSweepMs ?? 30_000);
  sweep.unref();

  function unload(document: Document): void {
    hocuspocus
      .unloadDocument(document)
      .catch((error: unknown) => logger.error({ err: error }, 'unload failed'));
  }

  const inFlight = new Set<Promise<unknown>>();

  /** Lets destroy() wait for requests that are already changing something. */
  async function tracked<T>(work: () => Promise<T>): Promise<T> {
    if (closing) throw new HttpError(503, 'unavailable', 'Server is shutting down');
    const run = work();
    inFlight.add(run);
    try {
      return await run;
    } finally {
      inFlight.delete(run);
    }
  }

  async function requireBoard(boardId: string): Promise<void> {
    if (!(await store.exists(boardId))) throw boardNotFound();
  }

  /** Commits what the document has buffered, or fails the request. */
  async function save(document: Document): Promise<void> {
    try {
      await persistence.flush(document);
    } catch {
      throw new HttpError(503, 'unavailable', 'Could not save the change');
    }
    if (persistence.isDeleted(document)) throw boardNotFound();
  }

  const service: InternalService = {
    apply: (boardId, { ops, origin }) =>
      tracked(async () => {
        await requireBoard(boardId);
        return withDocument(boardId, { origin }, async (document) => {
          const results = applyOps(document, ops, { source: 'local', context: { origin } });
          await save(document);
          return results;
        });
      }),

    objects: (boardId) =>
      tracked(async () => {
        await requireBoard(boardId);
        return withDocument(boardId, { origin: 'read' }, listObjects);
      }),

    saveVersion: (boardId, request) =>
      tracked(async () => {
        await requireBoard(boardId);
        return withDocument(boardId, { origin: 'version' }, async (document) => {
          await save(document);
          const saved = await persistence.saveVersion(document, request).catch(() => {
            throw new HttpError(503, 'unavailable', 'Could not save the version');
          });
          if (!saved) throw boardNotFound();
          return { id: saved.id, createdAt: saved.createdAt.toISOString() };
        });
      }),

    commentsChanged: (boardId, notifyUserIds) =>
      tracked(async () => {
        const notify = new Set(notifyUserIds.map((id) => id.toLowerCase()));
        const comments = JSON.stringify({ type: 'comments' } satisfies StatelessMessage);
        const notification = JSON.stringify({ type: 'notification' } satisfies StatelessMessage);
        // Only loaded documents: a board nobody has open has nobody to tell.
        for (const document of hocuspocus.documents.values()) {
          for (const connection of document.getConnections()) {
            const { userId } = connection.context as ConnectionContext;
            if (document.name === boardId) connection.sendStateless(comments);
            if (notify.has(userId)) connection.sendStateless(notification);
          }
        }
      }),

    applyAiEdit: (boardId, edit) =>
      tracked(async () => {
        await requireBoard(boardId);
        const origin = `ai:${edit.jobId}`;
        return withDocument(boardId, { origin }, async (document) => {
          const applied = applyAiEdit(document, edit, { source: 'local', context: { origin } });
          // Also when nothing changed: an earlier attempt may have applied it and not saved.
          await save(document);
          return { applied };
        });
      }),

    aiJobChanged: (boardId, job) =>
      tracked(async () => {
        const message = JSON.stringify({ type: 'ai-job', job } satisfies StatelessMessage);
        for (const connection of hocuspocus.documents.get(boardId)?.getConnections() ?? []) {
          const { role } = connection.context as ConnectionContext;
          if (canEdit(role)) connection.sendStateless(message);
        }
      }),

    accessChanged: (userId) => tracked(() => recheckAccess(userId)),

    closeBoard: (boardId) =>
      tracked(async () => {
        for (const connection of hocuspocus.documents.get(boardId)?.getConnections() ?? []) {
          connection.readOnly = true;
          connection.close({ code: 4205, reason: 'Reset Connection' });
        }
      }),
  };

  const internal = createInternalHandler({ secret: internalSecret, service, logger });

  // Hocuspocus answers every plain HTTP request with "Welcome to Hocuspocus!" and its onRequest
  // hook cannot end the response itself. So take over the request listener: /health and
  // /internal are ours, and every other request goes to Hocuspocus unchanged.
  httpServer.removeAllListeners('request');
  httpServer.on('request', (req, res) => {
    const path = req.url?.split('?')[0] ?? '';
    if (req.method === 'GET' && path === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }
    if (path.startsWith('/internal/')) return internal(req, res);
    void server.requestHandler(req, res);
  });

  // Upgraded sockets outlive httpServer.close(), so track them to drop them on destroy.
  const sockets = new Set<Socket>();
  httpServer.on('upgrade', (_request, socket: Socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });

  async function shutDown(): Promise<void> {
    closing = true;
    clearInterval(sweep);
    await Promise.allSettled(inFlight);
    await accessChain;
    const destroyed = server.destroy();
    // Destroy waits for every document; one with nothing scheduled needs a push.
    for (const document of [...hocuspocus.documents.values()]) {
      if (document.getConnectionsCount() === 0) unload(document);
    }
    await destroyed;
    await persistence.idle();
    for (const socket of sockets) socket.destroy();
    httpServer.closeAllConnections();
  }

  let destroyed: Promise<void> | undefined;

  return {
    hocuspocus,
    httpServer,
    persistence,
    recheckAccess,
    /** The bound port, once listening. */
    get port(): number {
      return server.address.port;
    },
    /** Resolves with the bound port. */
    async listen(port = options.port ?? 0): Promise<number> {
      // Server.listen() ignores a falsy port argument, so 0 has to go through configuration.
      server.configuration.port = port;
      await new Promise<void>((resolve, reject) => {
        httpServer.once('error', reject);
        server.listen().then(() => {
          httpServer.off('error', reject);
          resolve();
        }, reject);
      });
      return server.address.port;
    },
    destroy: (): Promise<void> => (destroyed ??= shutDown()),
  };
}

export type SyncServer = ReturnType<typeof createSyncServer>;
