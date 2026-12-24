// Ctrl+Z and redo for someone who asks the AI for a change. The change is made by the server, so
// the board's own undo manager does not hold it; this slots it into the person's undo order.
import { getAiEditsMap, getObjectsMap, listAiEdits, undoAiEdit } from '@mirro/shared';
import * as Y from 'yjs';

/** Not tracked by the main manager, so that the next Ctrl+Z goes on to the user's earlier edits. */
export const AI_UNDO_ORIGIN = 'ai-undo';

type StackItem = Y.UndoManager['undoStack'][number];

interface Remembered {
  jobId: string;
  /** The top of the main undo stack when the edit arrived: it is next to undo while that holds. */
  top: StackItem | undefined;
}

interface TakenBack {
  step: StackItem;
  undoTop: StackItem | undefined;
  redoTop: StackItem | undefined;
}

/**
 * Runs an undo or redo that sees only the top step. When someone, or the AI, has since written over
 * that step, Yjs would go on to the one below: often the note's creation, so the note would vanish.
 */
function oneStep(stack: StackItem[], run: () => void): void {
  const below = stack.splice(0, Math.max(0, stack.length - 1));
  try {
    run();
  } finally {
    stack.unshift(...below);
  }
}

export class AiUndo {
  private readonly edits: Y.Map<unknown>;
  private readonly own: Y.UndoManager;
  private readonly seen = new Set<string>();
  private readonly listeners = new Set<(jobId: string) => void>();
  private started = false;
  private readonly remembered: Remembered[] = [];
  private readonly takenBack: TakenBack[] = [];
  /** Steps the main manager has undone and may redo. */
  private popped: StackItem[] = [];

  constructor(
    private readonly doc: Y.Doc,
    private readonly main: Y.UndoManager,
    private readonly userId: string,
  ) {
    this.edits = getAiEditsMap(doc);
    this.own = new Y.UndoManager([getObjectsMap(doc), this.edits], {
      trackedOrigins: new Set([AI_UNDO_ORIGIN]),
    });
    this.edits.observe(this.onEdits);
    main.on('stack-item-popped', this.onPopped);
    main.on('stack-item-added', this.onAdded);
  }

  /** Call once the server's copy has arrived: what is on the board by then is old news. */
  start(): void {
    if (this.started) return;
    for (const jobId of this.edits.keys()) this.seen.add(jobId);
    this.started = true;
  }

  /** Told of each AI edit that lands from now on, whoever asked for it. */
  onArrive(listener: (jobId: string) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  undo(): void {
    const top = this.main.undoStack.at(-1);
    const live = new Set(
      listAiEdits(this.doc)
        .filter((edit) => !edit.undone)
        .map((edit) => edit.jobId),
    );
    const newest = this.remembered.findLast((entry) => live.has(entry.jobId));
    if (newest && newest.top === top) {
      this.own.stopCapturing();
      if (undoAiEdit(this.doc, newest.jobId, AI_UNDO_ORIGIN)) {
        this.main.stopCapturing();
        this.takenBack.push({
          step: this.own.undoStack.at(-1)!,
          undoTop: top,
          redoTop: this.main.redoStack.at(-1),
        });
        return;
      }
    }
    oneStep(this.main.undoStack, () => this.main.undo());
  }

  redo(): void {
    const last = this.takenBack.at(-1);
    if (
      last &&
      last.undoTop === this.main.undoStack.at(-1) &&
      last.redoTop === this.main.redoStack.at(-1) &&
      last.step === this.own.undoStack.at(-1)
    ) {
      this.takenBack.pop();
      // Reversing the undo is what redoes the edit.
      this.own.undo();
      this.main.stopCapturing();
      return;
    }
    oneStep(this.main.redoStack, () => this.main.redo());
  }

  destroy(): void {
    this.edits.unobserve(this.onEdits);
    this.main.off('stack-item-popped', this.onPopped);
    this.main.off('stack-item-added', this.onAdded);
    this.own.destroy();
    this.listeners.clear();
  }

  private onEdits = (event: Y.YMapEvent<unknown>): void => {
    const added = [...event.keysChanged].filter(
      (jobId) => this.edits.has(jobId) && !this.seen.has(jobId),
    );
    for (const jobId of added) this.seen.add(jobId);
    if (!this.started || added.length === 0) return;
    for (const edit of listAiEdits(this.doc)) {
      if (!added.includes(edit.jobId) || edit.undone) continue;
      if (edit.requestedBy?.id === this.userId) {
        // Or an edit made right after would merge into the step below this one.
        this.main.stopCapturing();
        this.remembered.push({ jobId: edit.jobId, top: this.main.undoStack.at(-1) });
      }
      for (const listener of this.listeners) listener(edit.jobId);
    }
  };

  private onPopped = ({ stackItem, type }: { stackItem: StackItem; type: string }): void => {
    if (type === 'undo') this.popped.push(stackItem);
  };

  // A redone step comes back as a new item, which must stand for the old one wherever it is noted.
  private onAdded = (event: { stackItem: StackItem; origin: unknown; type: string }): void => {
    if (event.type !== 'undo') return;
    if (event.origin !== this.main) {
      this.popped = [];
      return;
    }
    const before = this.popped.pop();
    if (!before) return;
    for (const entry of this.remembered) {
      if (entry.top === before) entry.top = event.stackItem;
    }
    for (const entry of this.takenBack) {
      if (entry.undoTop === before) entry.undoTop = event.stackItem;
    }
  };
}
