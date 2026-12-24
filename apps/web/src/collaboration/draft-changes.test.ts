import { afterEach, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { DraftChanges, type ChangeAuthor } from './draft-changes.js';
import { writer } from './draft-presence.js';

const ben = writer(1, 'Ben');
const jo = writer(2, 'Jo');
const docs: Y.Doc[] = [];
function draft(initial = '') {
  const doc = new Y.Doc();
  docs.push(doc);
  const text = doc.getText('source');
  text.insert(0, initial);
  const changes = new DraftChanges(text, (origin) =>
    origin === 'batch' ? 'unknown' : (origin as { author?: ChangeAuthor } | null)?.author,
  );
  const replace = (author: ChangeAuthor | undefined, at: number, remove: number, insert = '') =>
    doc.transact(
      () => {
        if (remove) text.delete(at, remove);
        if (insert) text.insert(at, insert);
      },
      { author },
    );
  return { doc, text, changes, replace };
}
afterEach(() => {
  for (const doc of docs) doc.destroy();
  docs.length = 0;
});

it('carries remote marks through local typing, multiple writers and overlapping deletions', () => {
  const { text, changes, replace } = draft('Original');
  replace(undefined, 0, 0, '📖\n');
  expect(changes.marks).toEqual([]);
  replace(ben, 3, 0, 'ABC');
  replace({ ...ben }, 6, 0, 'D');
  replace(undefined, 4, 0, 'mine');
  replace(jo, 9, 0, 'y');
  expect(text.toString()).toBe('📖\nAmineByCDOriginal');
  expect(changes.marks).toEqual([
    { from: 3, to: 4, author: ben },
    { from: 8, to: 9, author: ben },
    { from: 9, to: 10, author: jo },
    { from: 10, to: 12, author: ben },
  ]);
  replace(jo, 8, 6);
  expect(text.toString()).toBe('📖\nAmineiginal');
  expect(changes.marks).toEqual([
    { from: 3, to: 4, author: ben },
    { from: 8, to: 8, author: jo, deleted: 'Or' },
  ]);
  replace(undefined, 0, 4);
  expect(changes.marks).toEqual([{ from: 4, to: 4, author: jo, deleted: 'Or' }]);
});

it('tracks remote replacements through real Yjs undo and redo with no writes to the shared text', () => {
  const { doc, text, changes } = draft('A first draft.');
  const peer = new Y.Doc();
  docs.push(peer);
  const shared = peer.getText('source');
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
  const undo = new Y.UndoManager(shared);
  const sync = () => Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(doc)), { author: ben });
  peer.transact(() => {
    shared.delete(2, 5);
    shared.insert(2, 'second');
  });
  const updates = vi.fn();
  doc.on('update', updates);
  sync();
  expect(text.toString()).toBe('A second draft.');
  const replacement = [
    { from: 2, to: 2, author: ben, deleted: 'first' },
    { from: 2, to: 8, author: ben },
  ];
  expect(changes.marks).toEqual(replacement);
  undo.undo();
  sync();
  expect(text.toString()).toBe('A first draft.');
  expect(changes.marks).toEqual([]);
  undo.redo();
  sync();
  expect(changes.marks).toEqual(replacement);
  expect(updates).toHaveBeenCalledTimes(3);
  undo.destroy();
});

it('keeps restored characters and adjacent deletions in the right order', () => {
  const { changes, replace } = draft('hello!');
  replace(ben, 2, 3);
  replace(jo, 0, 2);
  expect(changes.marks).toEqual([
    { from: 0, to: 0, author: jo, deleted: 'he' },
    { from: 0, to: 0, author: ben, deleted: 'llo' },
  ]);
  replace(jo, 0, 0, 'hell');
  expect(changes.marks).toEqual([{ from: 4, to: 4, author: ben, deleted: 'o' }]);
  replace(ben, 4, 0, 'o');
  expect(changes.marks).toEqual([]);
  replace(ben, 0, 2);
  replace(jo, 0, 3);
  replace(jo, 0, 0, 'llo');
  expect(changes.marks).toEqual([{ from: 0, to: 0, author: ben, deleted: 'he' }]);
  replace(ben, 0, 0, 'he');
  replace(ben, 0, 0, 'draft ');
  replace(ben, 0, 6);
  expect(changes.marks).toEqual([]);
});

it('handles multiple ranges in one batch, reset and observer cleanup', () => {
  const { doc, text, changes, replace } = draft('123456');
  const notify = vi.fn();
  const off = changes.subscribe(notify);
  doc.transact(() => {
    text.insert(1, 'foo');
    text.delete(6, 1);
    text.insert(8, 'bar');
  }, 'batch');
  expect(text.toString()).toBe('1foo2356bar');
  expect(changes.marks).toEqual([
    { from: 1, to: 4, author: 'unknown' },
    { from: 6, to: 6, author: 'unknown', deleted: '4' },
    { from: 8, to: 11, author: 'unknown' },
  ]);
  changes.reset();
  expect(changes.marks).toEqual([]);
  expect(notify).toHaveBeenCalledTimes(2);
  off();
  replace(ben, 1, 3);
  expect(changes.marks).toEqual([{ from: 1, to: 1, author: ben, deleted: 'foo' }]);
  const last = changes.marks;
  changes.dispose();
  replace(ben, 1, 0, 'other');
  expect(changes.marks).toBe(last);
  expect(notify).toHaveBeenCalledTimes(2);
});

it('rebases unusually fragmented changes and continues tracking without blocking edits', () => {
  const { doc, text, changes, replace } = draft('a'.repeat(1100));
  doc.transact(
    () => {
      for (let i = 0; i < 1100; i++) text.insert(i * 2, 'b');
    },
    { author: ben },
  );
  expect(text.toString()).toBe('ba'.repeat(1100));
  expect(changes.truncated).toBe(true);
  expect(changes.marks).toEqual([]);
  replace(jo, 1, 2);
  expect(changes.marks).toEqual([{ from: 1, to: 1, author: jo, deleted: 'ab' }]);
  changes.reset();
  expect(changes.truncated).toBe(false);
});
