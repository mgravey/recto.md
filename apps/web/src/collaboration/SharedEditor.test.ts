// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { MAX_SOURCE, SharedDraft } from './draft.js';
import type { EditorTools } from './editor-tools.js';
import { SharedEditor } from './SharedEditor.js';
import { SharedPreview, safePreview } from './SharedPreview.js';

let container: HTMLDivElement;
let root: Root;
let draft: SharedDraft;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('crypto', webcrypto);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  Object.defineProperties(Range.prototype, {
    getClientRects: { configurable: true, value: () => [] },
    getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
  });
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  draft = new SharedDraft({ alias: 'A', host: { source: 'one\r\ntwo', path: 'doc.md', workspaceId: 'w' } });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  draft.dispose();
  Reflect.deleteProperty(Range.prototype, 'getClientRects');
  Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function editor(locked = false, visual = false, visualAnchor?: number) {
  act(() => root.render(createElement(SharedEditor, { draft, locked, visual, visualAnchor })));
  return EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-editor')!)!;
}

function visualEditor() {
  return EditorView.findFromDOM(container.querySelector<HTMLElement>('.shared-visual .cm-editor')!)!;
}

function shortcut(target: EventTarget, key: string, shiftKey = false) {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    key: shiftKey ? key.toUpperCase() : key,
    keyCode: key.toUpperCase().charCodeAt(0),
    ctrlKey: true,
    shiftKey,
  });
  act(() => {
    target.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

function historyInput(view: EditorView, inputType: string) {
  const event = new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType });
  act(() => {
    view.contentDOM.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

describe('SharedEditor', () => {
  it('syncs both panes immediately and keeps local undo across pane switches and remote edits', () => {
    const source = editor(false, true);
    const visual = visualEditor();
    const changed = vi.fn();
    draft.doc.on('update', changed);
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    source.focus();
    source.dispatch({ changes: { from: 0, insert: '# ' }, selection: { anchor: 2 } });
    expect(visual.state.doc.toString()).toBe('# one\ntwo');
    expect(changed).toHaveBeenCalledTimes(1);
    visual.focus();
    visual.dispatch({ changes: { from: 6, to: 9, insert: '**two**' }, selection: { anchor: 10 } });
    expect(draft.awareness.getLocalState()?.cursor.head).toEqual(Y.createRelativePositionFromTypeIndex(draft.text, 10));
    expect(source.state.doc.toString()).toBe('# one\n**two**');
    expect(changed).toHaveBeenCalledTimes(2);
    draft.doc.transact(() => draft.text.insert(5, ' peer'), 'peer');
    expect(visual.state.doc.toString()).toBe('# one peer\n**two**');
    expect(visual.state.doc.eq(source.state.doc)).toBe(true);
    expect(editor()).toBe(source);
    expect(container.querySelector('.shared-visual')).toBeNull();
    shortcut(source.contentDOM, 'z');
    expect(draft.source()).toBe('# one peer\r\ntwo');
    editor(false, true);
    expect(visualEditor()).not.toBe(visual);
    shortcut(visualEditor().contentDOM, 'z', true);
    expect(draft.source()).toBe('# one peer\r\n**two**');
    expect(visualEditor().state.doc.eq(source.state.doc)).toBe(true);
  });

  it('starts editing at a preview offset and applies pause, history and size guards to Visual', () => {
    const source = editor(false, true, 5);
    const visual = visualEditor();
    expect(visual.state.selection.main.head).toBe(5);
    expect(document.activeElement).toBe(visual.contentDOM);
    const paste = 'x'.repeat(MAX_SOURCE - visual.state.doc.length);
    visual.dispatch({ changes: { from: 0, insert: paste }, userEvent: 'input.paste' });
    expect(container.querySelector('.shared-visual [role=alert]')?.textContent).toContain('Edit skipped');
    visual.dispatch({ changes: { from: 0, insert: 'A' } });
    draft.pause(true);
    visual.dispatch({ changes: { from: 0, insert: 'B' } });
    shortcut(visual.contentDOM, 'z');
    historyInput(visual, 'historyUndo');
    expect(draft.source()).toBe('Aone\r\ntwo');
    editor(true, true);
    expect(visualEditor()).toBe(visual);
    expect(visual.contentDOM.getAttribute('contenteditable')).toBe('false');
    draft.doc.transact(() => draft.text.insert(0, 'peer '), 'peer');
    expect(visual.state.doc.toString()).toBe('peer Aone\ntwo');
    expect(source.state.doc.eq(visual.state.doc)).toBe(true);
  });

  it('undoes only local edits and retains the peer change and the host line endings', () => {
    const view = editor();
    expect(view.state.doc.toString()).toBe('one\ntwo');
    const peer = new Y.Doc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(draft.doc));
    const shared = peer.getText('source');
    shared.insert(shared.length, ' theirs');
    view.dispatch({ changes: { from: 0, insert: 'mine ' }, selection: { anchor: 5 } });
    Y.applyUpdate(draft.doc, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(draft.doc)), 'peer');
    peer.destroy();
    expect(draft.source()).toBe('mine one\r\ntwo theirs');
    expect(shortcut(view.contentDOM, 'z')).toBe(true);
    expect(view.state.doc.toString()).toBe('one\ntwo theirs');
    expect(shortcut(view.contentDOM, 'z', true)).toBe(true);
    expect(draft.source()).toBe('mine one\r\ntwo theirs');
    expect(historyInput(view, 'historyUndo')).toBe(true);
    expect(draft.source()).toBe('one\r\ntwo theirs');
    expect(historyInput(view, 'historyRedo')).toBe(true);
    expect(draft.source()).toBe('mine one\r\ntwo theirs');
  });

  it('blocks local input and native and keyboard undo while locked, including before React re-renders', () => {
    const view = editor();
    view.dispatch({ changes: { from: 0, insert: 'A' } });
    expect(editor(true)).toBe(view);
    expect(view.contentDOM.getAttribute('contenteditable')).toBe('false');
    const changed = vi.fn();
    draft.doc.on('update', changed);
    view.dispatch({ changes: { from: 0, to: 1, insert: 'A' } });
    view.dispatch({ changes: { from: 0, to: 1, insert: 'x' } });
    expect(shortcut(window, 'z')).toBe(true);
    expect(historyInput(view, 'historyUndo')).toBe(true);
    expect(changed).not.toHaveBeenCalled();
    draft.doc.transact(() => draft.text.insert(0, 'B'), 'peer');
    expect(view.state.doc.toString()).toBe('BAone\ntwo');
    expect(editor().contentDOM.getAttribute('contenteditable')).toBe('true');
    shortcut(window, 'z');
    expect(draft.source()).toBe('Bone\r\ntwo');
    expect(shortcut(window, 'y')).toBe(true);
    draft.end();
    shortcut(view.contentDOM, 'z');
    historyInput(view, 'historyUndo');
    view.dispatch({ changes: { from: 0, insert: 'x' } });
    expect(draft.source()).toBe('BAone\r\ntwo');
  });

  it('does not intercept text fields or leave a history shortcut registered after unmounting', () => {
    const view = editor();
    view.dispatch({ changes: { from: 0, insert: 'A' } });
    const input = container.appendChild(document.createElement('input'));
    expect(shortcut(input, 'z')).toBe(false);
    act(() => root.render(null));
    expect(shortcut(window, 'z')).toBe(false);
    expect(draft.source()).toBe('Aone\r\ntwo');
  });

  it('rejects a paste exceeding the limit after CRLF conversion without altering the draft', () => {
    const view = editor();
    const paste = 'x'.repeat(MAX_SOURCE - view.state.doc.length);
    view.dispatch({ changes: { from: 0, insert: paste }, userEvent: 'input.paste' });
    expect(view.state.doc.length).toBe(7);
    expect(draft.source().length).toBe(8);
    expect(container.querySelector('[role=alert]')?.textContent).toContain('Edit skipped');
    view.dispatch({ changes: { from: 0, insert: 'A' } });
    expect(container.querySelector('[role=alert]')).toBeNull();
    expect(draft.source()).toBe('Aone\r\ntwo');
  });

  it('publishes the local selection, clears it on blur and renders peer awareness with text-only labels', () => {
    const view = editor();
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    view.focus();
    view.dispatch({ selection: { anchor: 0, head: 2 } });
    expect(draft.awareness.getLocalState()?.cursor).toBeTruthy();
    view.contentDOM.blur();
    expect(draft.awareness.getLocalState()?.cursor).toBeNull();
    draft.awareness.states.set(-1, {
      user: { name: '<b>Peer</b>', color: '#b45221', colorLight: '#b4522133' },
      cursor: {
        anchor: Y.createRelativePositionFromTypeIndex(draft.text, 0),
        head: Y.createRelativePositionFromTypeIndex(draft.text, 2),
      },
    });
    draft.awareness.emit('change', [{ added: [-1], updated: [], removed: [] }, 'peer']);
    expect(container.querySelector('.cm-ySelection')?.textContent).toBe('on');
    expect(container.querySelector('.cm-ySelectionInfo')?.textContent).toBe('<b>Peer</b>');
    expect(container.querySelector('.cm-ySelectionInfo b')).toBeNull();
  });
});

describe('SharedPreview', () => {
  it('keeps formatting but removes active markup, attributes, and local as well as remote URLs', () => {
    const html = safePreview(
      '<p id="a" onclick="bad()" data-id="b" style="background:url(//x)"><strong>Title</strong><a href="/page">page</a></p><img src="//x"><video src="/project"></video><script>bad()</script><svg onload="bad()"></svg><iframe src="//x"></iframe>',
    );
    expect(html).toBe('<p><strong>Title</strong>page</p>');
  });

  it('renders only the delayed draft without fetching remote images, links, citations or project files', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const render = (source: string) =>
      act(() => root.render(createElement(SharedPreview, { source, extension: 'qmd' })));
    render(
      '# Shared\n\n![tracking](https://example.org/pixel)\n\n![secret](../plot.png)\n\n[link](https://example.org/) [@other]',
    );
    await act(() => vi.advanceTimersByTimeAsync(20));
    expect(container.querySelector('h1')?.textContent).toContain('Shared');
    expect(container.textContent).toContain('Remote image blocked');
    expect(container.textContent).toContain('Image unavailable');
    expect(container.querySelector('a, img, iframe, svg, [href], [src], [style]')).toBeNull();
    render('# Changed');
    await act(() => vi.advanceTimersByTimeAsync(160));
    expect(container.querySelector('h1')?.textContent).toContain('Shared');
    await act(() => vi.advanceTimersByTimeAsync(20));
    expect(container.querySelector('h1')?.textContent).toContain('Changed');
    expect(fetch).not.toHaveBeenCalled();
  });
});

it('inserts equation delimiters at the active selection without replacing anchored words or undoing peer edits', async () => {
  const tools: { current: EditorTools | null } = { current: null };
  const onSelection = vi.fn();
  const show = (visual: boolean) =>
    act(() => root.render(createElement(SharedEditor, { draft, visual, tools, locked: false, onSelection })));
  show(true);
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  const rich = visualEditor();
  act(() => {
    rich.focus();
    rich.dispatch({ selection: { anchor: 4, head: 7 } });
  });
  await act(async () => {
    await draft.addComment({ from: 4, to: 7 }, 'Units?');
  });
  const id = draft.getSnapshot().comments[0]!.id;
  act(() => tools.current!.format('inline'));
  expect(draft.source()).toBe('one\r\n$two$');
  expect(draft.commentRange(id)).toEqual({ from: 5, to: 8 });
  expect(onSelection).toHaveBeenLastCalledWith({ from: 5, to: 8 }, 2);
  show(false);
  act(() => draft.doc.transact(() => draft.text.insert(0, 'peer '), 'peer'));
  act(() => tools.current!.undo(false));
  expect(draft.source()).toBe('peer one\r\ntwo');
  act(() => tools.current!.select({ from: 9, to: 12 }));
  act(() => tools.current!.format('display'));
  expect(draft.source()).toBe('peer one\r\n$$\r\ntwo\r\n$$');
  expect(draft.commentRange(id)).toEqual({ from: 12, to: 15 });
  act(() => draft.pause(true));
  act(() => tools.current!.format('bullet'));
  expect(draft.source()).toBe('peer one\r\n$$\r\ntwo\r\n$$');
});

it('only formats with keyboard shortcuts when the writer is editing a pane', () => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  const source = editor();
  expect(shortcut(window, 'b')).toBe(false);
  expect(draft.source()).toBe('one\r\ntwo');
  source.focus();
  source.dispatch({ selection: { anchor: 0, head: 3 } });
  expect(shortcut(source.contentDOM, 'b')).toBe(true);
  expect(draft.source()).toBe('**one**\r\ntwo');
  act(() => root.render(createElement(SharedEditor, { draft, locked: false, hideSource: true })));
  expect(shortcut(window, 'f')).toBe(false);
});

it('finds text and formats the active pane, including a blank equation and multiline lists', () => {
  const tools: { current: EditorTools | null } = { current: null };
  act(() => root.render(createElement(SharedEditor, { draft, tools, locked: false })));
  act(() => tools.current!.select({ from: 0, to: 7 }));
  act(() => tools.current!.format('bullet'));
  expect(draft.source()).toBe('- one\r\n- two');
  act(() => tools.current!.format('bullet'));
  expect(draft.source()).toBe('one\r\ntwo');
  act(() => tools.current!.select({ from: 0, to: 3 }));
  act(() => tools.current!.format('bold'));
  expect(draft.source()).toBe('**one**\r\ntwo');
  act(() => tools.current!.format('bold'));
  expect(draft.source()).toBe('one\r\ntwo');
  act(() => tools.current!.select({ from: 3, to: 3 }));
  act(() => tools.current!.format('inline'));
  expect(draft.source()).toBe('one$$\r\ntwo');
  expect(EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-editor')!)!.state.selection.main.head).toBe(
    4,
  );
  act(() => tools.current!.find());
  expect(container.querySelector('.cm-search')).not.toBeNull();
});
