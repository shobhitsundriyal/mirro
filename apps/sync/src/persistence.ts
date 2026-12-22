import type { Document } from '@hocuspocus/server';
import { boards, boardSnapshots, boardUpdates, type Db } from '@mirro/db';
import { asc, and, eq, gt, lte } from 'drizzle-orm';
import type { Logger } from 'pino';
import * as Y from 'yjs';

const COMPACT_AFTER_ROWS = 200;
const COMPACT_AFTER_BYTES = 512 * 1024;

export interface BoardStore {
  exists(boardId: string): Promise<boolean>;
  /** The snapshot and the updates after it, as of one instant. */
  load(boardId: string): Promise<{ snapshot: Uint8Array | null; updates: Uint8Array[] }>;
  /** False if the board no longer exists. */
  append(boardId: string, update: Uint8Array): Promise<boolean>;
  compact(boardId: string): Promise<void>;
}

export function createBoardStore(db: Db): BoardStore {
  return {
    async exists(boardId) {
      const rows = await db.select({ id: boards.id }).from(boards).where(eq(boards.id, boardId));
      return rows.length > 0;
    },

    load(boardId) {
      // Repeatable read: a compaction committing between the two selects would otherwise
      // hide the rows it deleted while we still hold the older snapshot.
      return db.transaction(
        async (tx) => {
          const [snapshot] = await tx
            .select({ seqUpto: boardSnapshots.seqUpto, state: boardSnapshots.state })
            .from(boardSnapshots)
            .where(eq(boardSnapshots.boardId, boardId));
          const rows = await tx
            .select({ update: boardUpdates.update })
            .from(boardUpdates)
            .where(
              and(eq(boardUpdates.boardId, boardId), gt(boardUpdates.id, snapshot?.seqUpto ?? 0)),
            )
            .orderBy(asc(boardUpdates.id));
          return { snapshot: snapshot?.state ?? null, updates: rows.map((row) => row.update) };
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      );
    },

    append(boardId, update) {
      return db.transaction(async (tx) => {
        // The lock MUST be taken before the insert allocates its id. It conflicts with
        // compaction's FOR UPDATE, so no id below a snapshot's seq_upto can commit after it.
        // The foreign key check locks too late: the id already exists by then.
        const [board] = await tx
          .select({ id: boards.id })
          .from(boards)
          .where(eq(boards.id, boardId))
          .for('key share');
        if (!board) return false;
        await tx.insert(boardUpdates).values({ boardId, update });
        return true;
      });
    },

    compact(boardId) {
      return db.transaction(async (tx) => {
        const [board] = await tx
          .select({ id: boards.id })
          .from(boards)
          .where(eq(boards.id, boardId))
          .for('update');
        if (!board) return;
        const [snapshot] = await tx
          .select({ state: boardSnapshots.state })
          .from(boardSnapshots)
          .where(eq(boardSnapshots.boardId, boardId));
        const rows = await tx
          .select({ id: boardUpdates.id, update: boardUpdates.update })
          .from(boardUpdates)
          .where(eq(boardUpdates.boardId, boardId))
          .orderBy(asc(boardUpdates.id));
        const last = rows.at(-1);
        if (!last) return;

        const doc = new Y.Doc();
        if (snapshot) Y.applyUpdate(doc, snapshot.state);
        for (const row of rows) Y.applyUpdate(doc, row.update);
        const state = Y.encodeStateAsUpdate(doc);
        doc.destroy();

        const values = { seqUpto: last.id, state, createdAt: new Date() };
        await tx
          .insert(boardSnapshots)
          .values({ boardId, ...values })
          .onConflictDoUpdate({ target: boardSnapshots.boardId, set: values });
        await tx
          .delete(boardUpdates)
          .where(and(eq(boardUpdates.boardId, boardId), lte(boardUpdates.id, last.id)));
      });
    },
  };
}

interface DocumentState {
  buffer: Uint8Array[];
  /** Settles when the last scheduled write has finished. */
  tail: Promise<unknown>;
  /** A write that has not taken the buffer yet, so new callers can share it. */
  queued?: Promise<void> | undefined;
  /** Rows and bytes in board_updates that no snapshot covers. */
  rows: number;
  bytes: number;
  compacting: boolean;
  deleted: boolean;
}

/** Drizzle wraps the pg error, so follow the `cause` chain. */
function errorCause(error: unknown): { code?: unknown; message: string } {
  let current = error;
  while (current instanceof Error && current.cause instanceof Error) current = current.cause;
  const code = (current as { code?: unknown } | null)?.code;
  return { code, message: current instanceof Error ? current.message : String(current) };
}

export class Persistence {
  private readonly states = new WeakMap<Document, DocumentState>();
  private readonly compactions = new Set<Promise<void>>();

  constructor(
    private readonly store: BoardStore,
    private readonly logger: Logger,
  ) {}

  private state(document: Document): DocumentState {
    let state = this.states.get(document);
    if (!state) {
      state = {
        buffer: [],
        tail: Promise.resolve(),
        rows: 0,
        bytes: 0,
        compacting: false,
        deleted: false,
      };
      this.states.set(document, state);
    }
    return state;
  }

  async load(document: Document): Promise<Uint8Array | undefined> {
    const { snapshot, updates } = await this.store.load(document.name);
    const state = this.state(document);
    state.rows = updates.length;
    state.bytes = updates.reduce((sum, update) => sum + update.byteLength, 0);
    const all = snapshot ? [snapshot, ...updates] : updates;
    return all.length > 0 ? Y.mergeUpdates(all) : undefined;
  }

  /** Call once the stored state is applied, so that loading is not written back. */
  attach(document: Document): void {
    const state = this.state(document);
    // Synchronous on purpose: Hocuspocus's onChange runs too late for a following flush().
    document.on('update', (update: Uint8Array) => {
      if (!state.deleted) state.buffer.push(update);
    });
  }

  isDeleted(document: Document): boolean {
    return this.state(document).deleted;
  }

  /** Resolves once every update buffered before this call is committed. */
  flush(document: Document): Promise<void> {
    const state = this.state(document);
    if (!state.queued) {
      const write = state.tail.then(() => {
        state.queued = undefined;
        return this.write(document, state);
      });
      state.queued = write;
      state.tail = write.catch(() => {});
    }
    return state.queued;
  }

  /** Waits for running compactions. */
  async idle(): Promise<void> {
    await Promise.all(this.compactions);
  }

  private async write(document: Document, state: DocumentState): Promise<void> {
    const batch = state.buffer;
    if (batch.length === 0) return;
    state.buffer = [];

    const boardId = document.name;
    let size: number;
    try {
      const update = batch.length === 1 ? batch[0]! : Y.mergeUpdates(batch);
      size = update.byteLength;
      if (!(await this.store.append(boardId, update))) return this.drop(document, state);
    } catch (error) {
      const cause = errorCause(error);
      if (cause.code === '23503') return this.drop(document, state);
      state.buffer = batch.concat(state.buffer);
      // Not the error itself: drizzle's message contains the whole update.
      this.logger.error({ boardId, code: cause.code, reason: cause.message }, 'flush failed');
      // eslint-disable-next-line preserve-caught-error -- the cause would carry the update
      throw new Error(`Could not store updates of board ${boardId}`);
    }

    state.rows += 1;
    state.bytes += size;
    if (state.rows > COMPACT_AFTER_ROWS || state.bytes > COMPACT_AFTER_BYTES) {
      this.compact(boardId, state);
    }
  }

  private compact(boardId: string, state: DocumentState): void {
    if (state.compacting) return;
    state.compacting = true;
    const { rows, bytes } = state;
    const run = this.store
      .compact(boardId)
      .catch((error: unknown) => {
        const cause = errorCause(error);
        this.logger.error(
          { boardId, code: cause.code, reason: cause.message },
          'compaction failed',
        );
      })
      .finally(() => {
        // Also after a failure, so that the retry waits for another full batch.
        state.rows -= rows;
        state.bytes -= bytes;
        state.compacting = false;
        this.compactions.delete(run);
      });
    this.compactions.add(run);
  }

  private drop(document: Document, state: DocumentState): void {
    state.deleted = true;
    state.buffer = [];
    this.logger.warn({ boardId: document.name }, 'board no longer exists, updates dropped');
    for (const connection of document.getConnections()) {
      connection.readOnly = true;
      connection.close({ code: 4205, reason: 'Reset Connection' });
    }
  }
}
