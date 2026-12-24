import type * as Y from 'yjs';
import type { Writer } from './draft-presence.js';

export type ChangeAuthor = Writer | 'unknown';
export interface DraftMark {
  readonly from: number;
  readonly to: number;
  readonly author: ChangeAuthor;
  readonly deleted?: string;
}

// Keep just the current text and the removed fragments. Plain runs include our
// own edits. Deleted runs occupy no space in the live Y.Text.
interface Run {
  text: string;
  author?: ChangeAuthor;
  deleted?: true;
}

const maxRuns = 2048;
const maxDeleted = 2 * 1024 * 1024;

function sameWriter(a: ChangeAuthor | undefined, b: ChangeAuthor | undefined) {
  return (
    a === b ||
    (a && b && a !== 'unknown' && b !== 'unknown' && a.id === b.id && a.name === b.name && a.color === b.color)
  );
}

// Both the delta and the runs use UTF-16 offsets. Walk them once in document
// order so even a scattered update does not require diffing the whole file.
function apply(runs: Run[], delta: Y.YTextEvent['delta'], author: ChangeAuthor | undefined) {
  if (delta.length > maxRuns * 2) return;
  const next: Run[] = [];
  let index = 0;
  let offset = 0;
  function append(run: Run) {
    if (!run.text) return;
    const last = next.at(-1);
    if (last && last.deleted === run.deleted && sameWriter(last.author, run.author)) last.text += run.text;
    else next.push({ ...run });
  }
  function keepDeleted() {
    while (runs[index]?.deleted) append(runs[index++]!);
  }
  function take(length: number, remove: boolean) {
    while (length > 0) {
      keepDeleted();
      const run = runs[index]!;
      const size = Math.min(length, run.text.length - offset);
      const text = run.text.slice(offset, offset + size);
      if (!remove) append({ ...run, text });
      // Erasing an earlier addition cancels that addition instead of leaving
      // both an insertion and a deletion for text that was never in the base.
      else if (author && !run.author) append({ text, author, deleted: true });
      offset += size;
      length -= size;
      if (offset === run.text.length) {
        index++;
        offset = 0;
      }
    }
  }

  let remove = 0;
  let insert = '';
  function replace() {
    if (!remove && !insert) return;
    take(remove, true);
    remove = 0;
    keepDeleted();
    // A replacement may arrive as insert/delete or delete/insert. Restore
    // matching removed text on undo, even across adjacent authors' deletions.
    if (insert && next.at(-1)?.deleted) {
      let start = next.length - 1;
      while (next[start - 1]?.deleted) start--;
      const removed = next
        .slice(start)
        .map((run) => run.text)
        .join('');
      if (insert.startsWith(removed)) {
        next.length = start;
        append({ text: removed });
        insert = insert.slice(removed.length);
      } else {
        const from = removed.indexOf(insert);
        if (from >= 0) {
          let pos = 0;
          for (const run of next.splice(start)) {
            const left = Math.max(0, from - pos);
            const right = Math.max(0, from + insert.length - pos);
            append({ ...run, text: run.text.slice(0, left) });
            append({ text: run.text.slice(left, right) });
            append({ ...run, text: run.text.slice(right) });
            pos += run.text.length;
          }
          insert = '';
        }
      }
    }
    if (insert) append(author ? { text: insert, author } : { text: insert });
    insert = '';
  }

  for (const op of delta) {
    if (op.retain) {
      replace();
      take(op.retain, false);
    } else if (op.delete) remove += op.delete;
    else if (typeof op.insert === 'string') insert += op.insert;
    else return;
  }
  replace();
  for (; index < runs.length; index++) {
    const run = runs[index]!;
    append({ ...run, text: run.text.slice(offset) });
    offset = 0;
  }
  if (next.length > maxRuns) return;

  const marks: DraftMark[] = [];
  let from = 0;
  let deleted = 0;
  for (const run of next) {
    if (run.deleted) {
      deleted += run.text.length;
      if (deleted > maxDeleted) return;
      marks.push({ from, to: from, author: run.author!, deleted: run.text });
    } else {
      const to = from + run.text.length;
      if (run.author) marks.push({ from, to, author: run.author });
      from = to;
    }
  }
  return { runs: next, marks };
}

/** A local projection of live edits. Never writes to Yjs or the shared file. */
export class DraftChanges {
  private runs: Run[] = [];
  private current: readonly DraftMark[] = [];
  private readonly listeners = new Set<() => void>();
  truncated = false;

  constructor(
    private readonly text: Y.Text,
    private readonly author: (origin: unknown) => ChangeAuthor | undefined,
  ) {
    this.reset();
    text.observe(this.observe);
  }

  get marks() {
    return this.current;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  reset(truncated = false) {
    this.truncated = truncated;
    this.runs = this.text.length ? [{ text: this.text.toString() }] : [];
    this.current = [];
    this.notify();
  }

  private observe = (event: Y.YTextEvent, transaction: Y.Transaction) => {
    const updated = apply(this.runs, event.delta, this.author(transaction.origin));
    // A pathological batch or a long editing session should never block sync.
    if (!updated) return this.reset(true);
    this.runs = updated.runs;
    this.current = updated.marks;
    this.notify();
  };

  private notify() {
    for (const listener of this.listeners) listener();
  }

  dispose() {
    this.text.unobserve(this.observe);
    this.listeners.clear();
  }
}
