/** Undo and redo stacks plus the state before a running drag. The caller owns the current state. */
export class UndoHistory<T> {
  private past: T[] = [];
  private future: T[] = [];
  private dragBefore: T | null = null;

  constructor(private readonly maxDepth = 24) {}

  /** Undo and redo steps available. */
  get counts(): [number, number] {
    return [this.past.length, this.future.length];
  }

  /** A new state replaces `before`. */
  commit(before: T | null) {
    this.dragBefore = null;
    if (before) this.past.push(before);
    if (this.past.length > this.maxDepth) this.past.shift();
    this.future = [];
  }

  beginDrag(current: T | null) {
    this.dragBefore ??= current;
  }

  /** The state to undo to when the drag changed something. */
  endDrag(current: T | null): T | null {
    const before = this.dragBefore;
    this.dragBefore = null;
    return before && current && before !== current ? before : null;
  }

  undo(current: T): T | null {
    return this.step(this.past, this.future, current);
  }

  redo(current: T): T | null {
    return this.step(this.future, this.past, current);
  }

  clear() {
    this.past = [];
    this.future = [];
    this.dragBefore = null;
  }

  private step(from: T[], to: T[], current: T): T | null {
    const target = from.pop();
    if (target === undefined) return null;
    this.dragBefore = null;
    to.push(current);
    return target;
  }
}
