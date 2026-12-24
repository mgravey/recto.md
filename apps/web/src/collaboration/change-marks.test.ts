// @vitest-environment jsdom
import { Compartment } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, expect, it, vi } from 'vitest';
import { changeMarks } from './change-marks.js';
import type { DraftMark } from './draft-changes.js';
import { writer } from './draft-presence.js';
import { visualMarkdown } from './visual-markdown.js';

let view: EditorView;

function editor(doc: string, visual = false) {
  const marks: DraftMark[] = [];
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  const changes = {
    marks,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const toggle = new Compartment();
  view = new EditorView({
    parent: document.body,
    doc,
    extensions: [
      visual ? visualMarkdown : [],
      toggle.of(changeMarks({ changes })),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) notify();
      }),
    ],
  });
  return { marks, listeners, notify, toggle, dom: view.contentDOM };
}

afterEach(() => {
  view.destroy();
  vi.restoreAllMocks();
});

it.each([false, true])(
  'shows safe, attributed changes without modifying the source or selection (visual=%s)',
  async (visual) => {
    const source = 'A **good** day';
    const { dom, marks, notify } = editor(source, visual);
    const author = { ...writer(1, '<img src="x">'), color: 'red; background:url(//peer)' };
    marks.push({ from: 4, to: 4, author, deleted: '<img src="y">\n' }, { from: 4, to: 8, author });
    view.dispatch({ selection: { anchor: 4, head: 8 } });
    notify();
    await Promise.resolve();
    const added = dom.querySelector('ins')!;
    expect(added.textContent).toBe('good');
    expect(added.title).toBe('Added by <img src="x">');
    expect(added.style.getPropertyValue('--writer-color')).toBe(writer(1, 'Guest').color);
    const deleted = dom.querySelector('del')!;
    expect(deleted.title).toBe('Deleted by <img src="x">');
    expect(deleted.textContent).toBe('<img src="y"> ↵ ');
    expect(deleted.getAttribute('aria-label')).toContain('Deleted by');
    expect(dom.querySelector('ins img, del img, [src], [style*="url"]')).toBeNull();
    expect(view.state.doc.toString()).toBe(source);
    expect(view.state.sliceDoc(4, 8)).toBe('good');
    expect(view.state.selection.main).toMatchObject({ from: 4, to: 8 });
    marks.length = 0;
    notify();
    await Promise.resolve();
    expect(dom.querySelector('ins, del')).toBeNull();
  },
);

it('reveals edits hidden by Visual link syntax, including separate authors in adjacent brackets', async () => {
  const source = '[Carl][Enzo] and [guide](file.md)';
  const { dom, marks, notify, toggle } = editor(source, true);
  expect(dom.textContent).toBe('Carl and guide');
  marks.push(
    { from: 0, to: 6, author: writer(1, 'Carl') },
    { from: 6, to: 12, author: writer(2, 'Enzo') },
    { from: source.indexOf('file'), to: source.indexOf('file') + 4, author: writer(3, 'Ada') },
  );
  notify();
  await Promise.resolve();
  expect(dom.textContent).toBe(source);
  for (const name of ['Carl', 'Enzo', 'Ada'])
    expect(dom.querySelector('ins[title="Added by ' + name + '"]')).toBeTruthy();
  view.dispatch({ effects: toggle.reconfigure([]) });
  expect(dom.textContent).toBe('Carl and guide');
  expect(view.state.doc.toString()).toBe(source);
});

it('coalesces updates from inside an edit and cancels pending work when disabled', async () => {
  const { dom, marks, listeners, notify, toggle } = editor('a');
  const dispatch = vi.spyOn(view, 'dispatch');
  marks.push({ from: 1, to: 3, author: 'unknown' });
  view.dispatch({ changes: { from: 1, insert: 'bc' } });
  notify();
  await Promise.resolve();
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(dom.querySelector('ins')?.title).toBe('Added by Other writers');
  expect(dom.querySelector('ins')?.textContent).toBe('bc');
  notify();
  view.dispatch({ effects: toggle.reconfigure([]) });
  await Promise.resolve();
  expect(listeners.size).toBe(0);
  expect(dispatch).toHaveBeenCalledTimes(3);
  expect(dom.querySelector('ins')).toBeNull();
});

it('clips long deletions at a character boundary and renders an end-of-document deletion', async () => {
  const { dom, marks, notify } = editor('');
  marks.push({ from: 0, to: 0, deleted: 'x'.repeat(95) + '💡'.repeat(50000), author: 'unknown' });
  notify();
  await Promise.resolve();
  expect(dom.querySelector('del')?.textContent).toBe('x'.repeat(95) + '…');
  expect(dom.querySelector('del')?.getAttribute('aria-label')?.length).toBeLessThan(150);
  expect(view.state.doc.length).toBe(0);
});

it('keeps peer insertions and deletions visible inside equations and renders again after review', async () => {
  const source = 'Inline $x_1$ and\n\n$$\ny^2\n$$';
  const { dom, marks, notify, toggle } = editor(source, true);
  expect(dom.querySelectorAll('math')).toHaveLength(2);
  const x = source.indexOf('x');
  const y = source.indexOf('y');
  marks.push({ from: x, to: x + 1, author: 'unknown' }, { from: y, to: y, author: 'unknown', deleted: '2' });
  notify();
  await Promise.resolve();
  expect(dom.querySelector('math')).toBeNull();
  expect(dom.querySelector('ins')?.textContent).toBe('x');
  expect(dom.querySelector('del')?.textContent).toBe('2');
  view.dispatch({ effects: toggle.reconfigure([]) });
  expect(dom.querySelectorAll('math')).toHaveLength(2);
  expect(view.state.doc.toString()).toBe(source);
});
