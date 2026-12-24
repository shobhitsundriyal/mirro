// The real API, the real sync server and real Postgres, in this process.
import { randomBytes, randomUUID } from 'node:crypto';
import { buildApp } from '@mirro/api/app';
import { createSyncClient, type SyncClient } from '@mirro/shared/sync-client';
import { boardSnapshots, boardUpdates, createDb } from '@mirro/db';
import {
  authResponseSchema,
  boardSchema,
  listObjects,
  objectsResponseSchema,
  workspaceSchema,
  type Role,
} from '@mirro/shared';
import { createSyncServer, type SyncServerOptions } from '@mirro/sync/server';
import type { LLMProvider } from '@mirro/worker/llm';
import { runJob } from '@mirro/worker/run-job';
import { asc, eq } from 'drizzle-orm';
import { inject } from 'vitest';
import * as Y from 'yjs';
import { z } from 'zod';

import { shape } from './shape';
import { connect, type WsClient } from './ws';

export const JWT_SECRET = randomBytes(32).toString('hex');
const INTERNAL_SECRET = randomBytes(32).toString('hex');

export interface StackOptions {
  debounceMs?: number;
  accessSweepMs?: number;
  autoVersionIntervalMs?: number;
  evalHooks?: boolean;
  /** Makes the API's "access changed" call to sync fail. */
  failAccessChanged?: boolean;
  /** Runs AI jobs in this process with a fake model. Without it they are only queued. */
  ai?: { provider: LLMProvider };
}

export interface RequestOptions {
  token?: string | undefined;
  body?: unknown;
  /** Sent as is, instead of `body`. */
  rawBody?: string;
  headers?: Record<string, string>;
}

export interface TestUser {
  id: string;
  email: string;
  token: string;
}

export async function startStack(options: StackOptions = {}) {
  const { db, pool } = createDb(inject('databaseUrl'));
  // Test files run in parallel with several stacks each, against Postgres's 100 connections.
  pool.options.max = 4;
  /** What the sync server logged as warnings and errors. */
  const logs: unknown[][] = [];
  const record = (...args: unknown[]) => void logs.push(args);
  const ignore = () => {};
  const logger = {
    fatal: record,
    error: record,
    warn: record,
    info: ignore,
    debug: ignore,
    trace: ignore,
  } as unknown as SyncServerOptions['logger'];

  const extraServers: { destroy(): Promise<void> }[] = [];
  const clients: WsClient[] = [];

  async function startSync() {
    const server = createSyncServer({
      db,
      logger,
      jwtSecret: JWT_SECRET,
      internalSecret: INTERNAL_SECRET,
      debounceMs: options.debounceMs ?? 50,
      ...(options.accessSweepMs !== undefined && { accessSweepMs: options.accessSweepMs }),
      ...(options.autoVersionIntervalMs !== undefined && {
        autoVersionIntervalMs: options.autoVersionIntervalMs,
      }),
    });
    const port = await server.listen(0);
    const client = createSyncClient({ url: `http://127.0.0.1:${port}`, secret: INTERNAL_SECRET });
    return { server, client, wsUrl: `ws://127.0.0.1:${port}` };
  }

  let sync = await startSync();

  // Delegates to whichever sync server is current, so the API survives a sync restart.
  const delegate: SyncClient = {
    apply: (boardId, request) => sync.client.apply(boardId, request),
    listObjects: (boardId) => sync.client.listObjects(boardId),
    saveVersion: (boardId, request) => sync.client.saveVersion(boardId, request),
    commentsChanged: (boardId, userIds) => sync.client.commentsChanged(boardId, userIds),
    accessChanged: (userId) =>
      options.failAccessChanged
        ? Promise.reject(new Error('access-changed is down'))
        : sync.client.accessChanged(userId),
    closeBoard: (boardId) => sync.client.closeBoard(boardId),
    applyAiEdit: (boardId, edit) => sync.client.applyAiEdit(boardId, edit),
    aiJobChanged: (boardId, job) => sync.client.aiJobChanged(boardId, job),
  };

  /** What the API put in the AI queue. */
  const enqueued: string[] = [];
  const running: Promise<unknown>[] = [];
  const aiQueue = {
    async add(jobId: string) {
      enqueued.push(jobId);
      if (!options.ai) return;
      const deps = {
        db,
        sync: delegate,
        provider: options.ai.provider,
        models: { main: 'main', backup: 'backup' },
        logger: { info: ignore, warn: record, error: record },
      };
      // Not awaited: a real worker runs after the request is answered.
      running.push(runJob(deps, jobId));
    },
  };

  const app = buildApp({
    checks: { db: async () => {}, redis: async () => {} },
    corsOrigin: 'http://localhost:5173',
    db,
    jwtSecret: JWT_SECRET,
    sync: delegate,
    aiQueue,
    evalHooks: options.evalHooks ?? true,
    authRateLimitMax: 100_000,
  });
  const apiUrl = await app.listen({ port: 0, host: '127.0.0.1' });

  async function request(method: string, path: string, opts: RequestOptions = {}) {
    const hasBody = opts.rawBody === undefined && opts.body !== undefined;
    const response = await fetch(`${apiUrl}/api${path}`, {
      method,
      headers: {
        ...(opts.token !== undefined && { authorization: `Bearer ${opts.token}` }),
        ...(hasBody && { 'content-type': 'application/json' }),
        ...opts.headers,
      },
      body: opts.rawBody ?? (hasBody ? JSON.stringify(opts.body) : null),
    });
    const text = await response.text();
    const body: unknown = text ? JSON.parse(text) : undefined;
    return { status: response.status, body };
  }

  /** A request that must succeed. */
  async function ok<S extends z.ZodType>(
    schema: S,
    method: string,
    path: string,
    opts: RequestOptions = {},
  ): Promise<z.output<S>> {
    const response = await request(method, path, opts);
    if (response.status >= 300) {
      throw new Error(
        `${method} ${path} -> ${response.status} ${JSON.stringify(response.body)} ` +
          JSON.stringify(logs.slice(-5)),
      );
    }
    return shape(schema, response.body);
  }

  async function createUser(name = 'Test user'): Promise<TestUser> {
    const email = `it-${randomUUID()}@example.com`;
    const { token, user } = await ok(authResponseSchema, 'POST', '/auth/signup', {
      body: { email, name, password: 'integration-password' },
    });
    return { id: user.id, email, token };
  }

  /** The personal workspace created at signup. */
  async function workspaceOf(user: TestUser): Promise<string> {
    const [workspace] = await ok(z.array(workspaceSchema), 'GET', '/workspaces', {
      token: user.token,
    });
    return workspace!.id;
  }

  async function createBoard(owner: TestUser): Promise<string> {
    const board = await ok(boardSchema, 'POST', '/boards', {
      token: owner.token,
      body: { workspaceId: await workspaceOf(owner), title: 'Integration board' },
    });
    return board.id;
  }

  async function addMember(owner: TestUser, boardId: string, user: TestUser, role: Role) {
    await ok(z.unknown(), 'POST', `/boards/${boardId}/members`, {
      token: owner.token,
      body: { email: user.email, role },
    });
  }

  /** A board with one user per role, and one with no access. */
  async function createTeam() {
    const [owner, editor, commenter, viewer, outsider] = await Promise.all(
      ['Owner', 'Editor', 'Commenter', 'Viewer', 'Outsider'].map((name) => createUser(name)),
    );
    const boardId = await createBoard(owner!);
    await addMember(owner!, boardId, editor!, 'editor');
    await addMember(owner!, boardId, commenter!, 'commenter');
    await addMember(owner!, boardId, viewer!, 'viewer');
    return {
      boardId,
      owner: owner!,
      editor: editor!,
      commenter: commenter!,
      viewer: viewer!,
      outsider: outsider!,
    };
  }

  async function objects(boardId: string, token: string) {
    return (await ok(objectsResponseSchema, 'GET', `/boards/${boardId}/objects`, { token }))
      .objects;
  }

  /** Creates an object over REST and returns its id. */
  async function postObject(boardId: string, token: string, body: unknown): Promise<string> {
    const path = `/boards/${boardId}/objects`;
    return (await ok(z.object({ id: z.string() }), 'POST', path, { token, body })).id;
  }

  /** What Postgres holds right now, read the way a fresh server would. */
  async function storedObjects(boardId: string) {
    const [snapshot] = await db
      .select()
      .from(boardSnapshots)
      .where(eq(boardSnapshots.boardId, boardId));
    const rows = await db
      .select()
      .from(boardUpdates)
      .where(eq(boardUpdates.boardId, boardId))
      .orderBy(asc(boardUpdates.id));
    const doc = new Y.Doc();
    if (snapshot) Y.applyUpdate(doc, snapshot.state);
    for (const row of rows) {
      if (row.id > (snapshot?.seqUpto ?? 0)) Y.applyUpdate(doc, row.update);
    }
    const result = listObjects(doc);
    doc.destroy();
    return result;
  }

  function open(url: string, boardId: string, token: string, doc?: Y.Doc): WsClient {
    const client = connect(url, boardId, token, doc);
    clients.push(client);
    return client;
  }

  return {
    db,
    logs,
    enqueued,
    /** Resolves when every job started so far is over. */
    aiIdle: () => Promise.all(running),
    get sync() {
      return sync.server;
    },
    get syncClient() {
      return sync.client;
    },
    request,
    ok,
    createUser,
    workspaceOf,
    createBoard,
    addMember,
    createTeam,
    objects,
    postObject,
    storedObjects,
    /** A connection that the server accepted and synced. */
    async connect(boardId: string, token: string, url = sync.wsUrl): Promise<WsClient> {
      const client = open(url, boardId, token);
      const outcome = await client.outcome;
      if (outcome !== 'synced') throw new Error(`Connection to ${boardId} was ${outcome}`);
      return client;
    },
    /** Opens a connection without requiring it to be accepted. */
    tryConnect: (boardId: string, token: string, doc?: Y.Doc) =>
      open(sync.wsUrl, boardId, token, doc),
    /** Destroys the sync server and starts a new one with an empty memory. */
    async restartSync(): Promise<void> {
      await sync.server.destroy();
      sync = await startSync();
    },
    /** A second sync server on the same database. */
    async addSync() {
      const extra = await startSync();
      extraServers.push(extra.server);
      return extra;
    },
    async stop(): Promise<void> {
      await Promise.allSettled(running);
      for (const client of clients) client.destroy();
      await app.close();
      await sync.server.destroy();
      await Promise.all(extraServers.map((server) => server.destroy()));
      await pool.end();
    },
  };
}

export type Stack = Awaited<ReturnType<typeof startStack>>;
