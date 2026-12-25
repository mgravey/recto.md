// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EditorView } from '@codemirror/view';
import { getSearchQuery } from '@codemirror/search';
import { workspacePath, type SourceRange } from '@recto/core';
import { DocumentSession } from '@recto/document';
import type { ScrollState } from '../hooks/scroll-store.js';
import { defaultSettings } from '@recto/settings';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { MAX_SOURCE, SharedDraft } from './draft.js';
import type { EditorTools } from './editor-tools.js';
import { SharedEditor } from './editor-test-utils.js';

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

function editor(locked = false, visual = false, visualSelection?: SourceRange) {
  act(() => root.render(createElement(SharedEditor, { draft, locked, visual, visualSelection })));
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

  it('keeps undo local when two writers share a window', () => {
    const other = new SharedDraft({
      alias: 'B',
      host: { source: 'two', path: 'doc.md', workspaceId: 'demo' },
      memoryOnly: true,
    });
    const second = document.body.appendChild(document.createElement('div'));
    const secondRoot = createRoot(second);
    try {
      const first = editor();
      act(() => secondRoot.render(createElement(SharedEditor, { draft: other, locked: false })));
      const guest = EditorView.findFromDOM(second.querySelector<HTMLElement>('.cm-editor')!)!;
      first.dispatch({ changes: { from: 0, insert: 'Ada ' } });
      guest.dispatch({ changes: { from: 0, insert: 'Ben ' } });
      expect(shortcut(guest.contentDOM, 'z')).toBe(true);
      expect(other.source()).toBe('two');
      expect(draft.source()).toBe('Ada one\r\ntwo');
    } finally {
      act(() => secondRoot.unmount());
      other.dispose();
      second.remove();
    }
  });

  it('carries a rendered selection into Visual and applies pause, history and size guards', () => {
    const source = editor(false, true, { from: 4, to: 5 });
    const visual = visualEditor();
    expect(visual.state.selection.main).toMatchObject({ anchor: 4, head: 5 });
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

it('uses emphasis shortcuts without replacing anchored words or undoing peer edits', async () => {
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
  expect(shortcut(rich.contentDOM, 'i')).toBe(true);
  expect(draft.source()).toBe('one\r\n*two*');
  expect(draft.commentRange(id)).toEqual({ from: 5, to: 8 });
  expect(onSelection).toHaveBeenLastCalledWith({ from: 5, to: 8 }, 2);
  show(false);
  act(() => draft.doc.transact(() => draft.text.insert(0, 'peer '), 'peer'));
  shortcut(window, 'z');
  expect(draft.source()).toBe('peer one\r\ntwo');
  act(() => tools.current!.select({ from: 9, to: 12 }));
  shortcut(document.activeElement!, 'b');
  expect(draft.source()).toBe('peer one\r\n**two**');
  expect(draft.commentRange(id)).toEqual({ from: 11, to: 14 });
  shortcut(document.activeElement!, 'b');
  expect(draft.source()).toBe('peer one\r\ntwo');
  act(() => draft.pause(true));
  shortcut(document.activeElement!, 'i');
  expect(draft.source()).toBe('peer one\r\ntwo');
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

it('uses the ordinary source editor and routes both panes to the workspace find bar and save action', () => {
  const onFind = vi.fn();
  const onSave = vi.fn();
  const show = (search: string) =>
    act(() =>
      root.render(
        createElement(SharedEditor, {
          draft,
          visual: true,
          locked: false,
          sourceProps: { onFind, onSave, search, regularExpression: true },
        }),
      ),
    );
  show('');
  const source = EditorView.findFromDOM(container.querySelector<HTMLElement>('.source-editor .cm-editor')!)!;
  const visual = visualEditor();
  expect(source.dom.querySelector('.cm-line-change-gutter')).not.toBeNull();
  show('t.o');
  for (const view of [source, visual]) {
    expect(getSearchQuery(view.state)).toMatchObject({ search: 't.o', regexp: true });
    expect(shortcut(view.contentDOM, 'f')).toBe(true);
    expect(shortcut(view.contentDOM, 's')).toBe(true);
  }
  expect(onFind).toHaveBeenCalledTimes(2);
  expect(onSave).toHaveBeenCalledTimes(2);
  expect(container.querySelector('.cm-search')).toBeNull();
});

it('waits for a local comment target and then follows it through peer edits', () => {
  const onSelection = vi.fn();
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  act(() => root.render(createElement(SharedEditor, { draft, visual: true, locked: false, onSelection })));
  const peerEdit = () => act(() => draft.doc.transact(() => draft.text.insert(0, 'peer '), 'peer'));
  peerEdit();
  expect(onSelection).not.toHaveBeenCalled();
  const visual = visualEditor();
  act(() => {
    visual.focus();
    visual.dispatch({ selection: { anchor: 5, head: 8 } });
  });
  expect(onSelection).toHaveBeenLastCalledWith({ from: 5, to: 8 }, 1);
  act(() => visual.contentDOM.blur());
  peerEdit();
  expect(onSelection).toHaveBeenLastCalledWith({ from: 10, to: 13 }, 1);
});

it('keeps focus in the comments panel while navigating ranges and collapsed anchors from either pane', () => {
  const tools: { current: EditorTools | null } = { current: null };
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  act(() => root.render(createElement(SharedEditor, { draft, visual: true, tools, locked: false })));
  const composer = container.appendChild(document.createElement('textarea'));
  const source = EditorView.findFromDOM(container.querySelector<HTMLElement>('.source-editor .cm-editor')!)!;
  for (const view of [source, visualEditor()]) {
    view.focus();
    view.dispatch({ selection: { anchor: 0 } });
    composer.focus();
    for (const range of [
      { from: 1, to: 2 },
      { from: 6, to: 6 },
    ]) {
      act(() => tools.current!.select(range, false));
      expect(document.activeElement).toBe(composer);
      expect(source.state.selection.main).toMatchObject(range);
      expect(visualEditor().state.selection.main).toMatchObject(range);
    }
  }
});

it('reports completed pointer and keyboard selections in both panes, without sending a completion on typing', () => {
  const onSelectionComplete = vi.fn();
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  act(() =>
    root.render(
      createElement(SharedEditor, { draft, visual: true, locked: false, sourceProps: { onSelectionComplete } }),
    ),
  );
  const source = EditorView.findFromDOM(container.querySelector<HTMLElement>('.source-editor .cm-editor')!)!;
  for (const view of [source, visualEditor()]) {
    onSelectionComplete.mockClear();
    view.focus();
    view.contentDOM.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    view.dispatch({ selection: { anchor: 0, head: 3 } });
    window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));
    vi.advanceTimersByTime(10);
    expect(onSelectionComplete).toHaveBeenCalledExactlyOnceWith({ from: 0, to: 3 });
    view.dispatch({ selection: { anchor: 4, head: 7 } });
    view.contentDOM.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }));
    expect(onSelectionComplete).toHaveBeenLastCalledWith({ from: 4, to: 7 });
    view.contentDOM.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    view.dispatch({ changes: { from: 7, insert: '!' } });
    window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));
    vi.advanceTimersByTime(10);
    expect(onSelectionComplete).toHaveBeenCalledTimes(2);
  }
});

it('does not echo stale React snapshots back into Yjs when workspace settings change', () => {
  const source = editor(false, true);
  const old = draft.getSnapshot();
  draft.doc.transact(() => draft.text.insert(0, 'first '), 'peer');
  editor(false, true);
  draft.doc.transact(() => draft.text.insert(0, 'second '), 'peer');
  const current = draft.getSnapshot();
  const stale = vi.spyOn(draft, 'getSnapshot').mockReturnValue(old);
  const changed = vi.fn();
  draft.doc.on('update', changed);
  const settings = { ...defaultSettings(), sourceFontSize: 20, viewerFontSize: 25, viewerJustified: true };
  act(() => root.render(createElement(SharedEditor, { draft, visual: true, locked: false, settings })));
  stale.mockRestore();
  expect(changed).not.toHaveBeenCalled();
  expect(source.state.doc.toString()).toBe(current.source.replaceAll('\r\n', '\n'));
  expect(visualEditor().state.doc.eq(source.state.doc)).toBe(true);
  expect(
    container.querySelector<HTMLElement>('.visual-editor.justified')?.style.getPropertyValue('--viewer-size'),
  ).toBe('25px');
  expect(getComputedStyle(source.dom).fontSize).toBe('20px');
});

it('publishes user Visual scrolling, follows source commands and suppresses scroll echoes', () => {
  const { blocks } = new DocumentSession(workspacePath('draft.md'), draft.text.toString()).snapshot();
  const block = blocks[0]!;
  const onVisualScroll = vi.fn();
  const onScroll = vi.fn();
  function show(origin: ScrollState['origin']) {
    act(() =>
      root.render(
        createElement(SharedEditor, {
          draft,
          locked: false,
          visual: true,
          onVisualScroll,
          visualPosition: { origin, alignment: 'center', target: block.id, progress: 0.5 },
          sourceProps: { blocks, onScroll },
        }),
      ),
    );
  }
  show('right');
  const visual = visualEditor();
  vi.spyOn(visual, 'posAtCoords').mockReturnValue(3);
  const position = vi.spyOn(visual, 'coordsAtPos');
  const scroll = () => {
    visual.scrollDOM.dispatchEvent(new Event('scroll'));
    act(() => void vi.advanceTimersToNextFrame());
  };
  show('source');
  expect(position).toHaveBeenCalledWith(Math.round((block.to + block.from) / 2));
  scroll();
  expect(onVisualScroll).not.toHaveBeenCalled();
  visual.scrollDOM.dispatchEvent(new WheelEvent('wheel'));
  scroll();
  expect(onVisualScroll).toHaveBeenCalledExactlyOnceWith(block.id, 3 / (block.to - block.from));
  show('command');
  scroll();
  expect(onVisualScroll).toHaveBeenCalledOnce();
  expect(onScroll).not.toHaveBeenCalled();
});
