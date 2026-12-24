// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { EditorView } from '@codemirror/view';
import { yCollab } from 'y-codemirror.next';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { commentMarks } from './comment-marks.js';
import { SharedDraft } from './draft.js';
import { visualMarkdown } from './visual-markdown.js';

let draft: SharedDraft;
const views = new Set<EditorView>();

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  draft = new SharedDraft({
    alias: '<b>Ada</b>',
    host: { source: 'See **here**.\r\nNext.', workspaceId: 'w', path: 'chapter.md' },
  });
});

function editor(visual = false) {
  const view = new EditorView({
    parent: document.body,
    doc: draft.text.toString(),
    extensions: [
      visual ? visualMarkdown : [],
      yCollab(draft.text, draft.awareness, { undoManager: false }),
      commentMarks(draft),
    ],
  });
  views.add(view);
  return view;
}

afterEach(() => {
  for (const view of views) view.destroy();
  views.clear();
  draft.dispose();
  vi.unstubAllGlobals();
});

it('shows point and passage comments in both editors, preserving markup and literal titles', async () => {
  await draft.addComment({ from: 6, to: 10 }, '<img src="peer">\nCheck this.');
  const source = editor();
  const visual = editor(true);
  source.dispatch({ selection: { anchor: 6, head: 10 } });
  await draft.addComment({ from: 14, to: 14 }, 'At this line');
  for (const { contentDOM } of [source, visual]) {
    const range = contentDOM.querySelector<HTMLElement>('.cm-commentRange')!;
    expect(range.textContent).toBe('here');
    expect(range.title).toBe('Comment by <b>Ada</b> · <img src="peer"> Check this.');
    expect(contentDOM.querySelector('.cm-commentPoint')?.getAttribute('aria-label')).toContain('At this line');
    expect(contentDOM.querySelector('[src], b')).toBeNull();
  }
  expect(visual.contentDOM.querySelector('strong')?.textContent).toBe('here');
  expect(source.state.selection.main).toMatchObject({ from: 6, to: 10 });
  expect(draft.source()).toBe('See **here**.\r\nNext.');
});

it('maps peer and local edits and drops the mark for a removed passage', async () => {
  const source = editor();
  const visual = editor(true);
  await draft.addComment({ from: 6, to: 10 }, 'Check this');
  draft.text.insert(0, 'Now ');
  visual.dispatch({ changes: { from: 12, insert: 'r' } });
  await Promise.resolve();
  for (const view of [source, visual]) {
    expect(view.contentDOM.querySelector('.cm-commentRange')?.textContent).toBe('herre');
  }
  source.dispatch({ changes: { from: 10, to: 15 } });
  await Promise.resolve();
  for (const view of [source, visual]) {
    expect(view.contentDOM.querySelector('.cm-commentRange,.cm-commentPoint')).toBeNull();
  }
  expect(draft.getSnapshot().comments).toHaveLength(1);
});

it('pins comments in an empty document without intercepting text input', async () => {
  draft.text.delete(0, draft.text.length);
  const view = editor();
  await draft.addComment({ from: 0, to: 0 }, 'x'.repeat(119) + '💡'.repeat(200));
  const pin = view.contentDOM.querySelector<HTMLElement>('.cm-commentPoint')!;
  expect(pin.title).toBe('Comment by <b>Ada</b> · ' + 'x'.repeat(119) + '…');
  view.dispatch({ changes: { from: 0, insert: 'hello' } });
  await Promise.resolve();
  expect(draft.source()).toBe('hello');
  expect(view.contentDOM.textContent).toBe('hello');
  expect(view.contentDOM.querySelector('.cm-commentPoint')).toBeTruthy();
});

it('ignores status and selection changes, coalesces new comments and cancels refresh on unmount', async () => {
  const view = editor();
  const resolve = vi.spyOn(draft, 'commentRange');
  await Promise.all([draft.addComment({ from: 0, to: 3 }, 'One'), draft.addComment({ from: 4, to: 5 }, 'Two')]);
  expect(resolve).toHaveBeenCalledTimes(2);
  view.dispatch({ selection: { anchor: 1 } });
  draft.pause(true);
  draft.pause(false);
  await Promise.resolve();
  expect(resolve).toHaveBeenCalledTimes(2);
  const dispatch = vi.spyOn(view, 'dispatch');
  const pending = draft.addComment({ from: 0, to: 0 }, 'Three');
  view.destroy();
  views.delete(view);
  await pending;
  await draft.addComment({ from: 0, to: 0 }, 'Four');
  expect(dispatch).not.toHaveBeenCalled();
});
