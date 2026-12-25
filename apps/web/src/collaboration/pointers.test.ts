// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { createElement } from 'react';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { element, mountUi } from '../../test/ui-test-utils.js';
import { SharedDraft } from './draft.js';
import { SharedEditor } from './editor-test-utils.js';

let draft: SharedDraft;

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  Object.defineProperties(Range.prototype, {
    getClientRects: { configurable: true, value: () => [] },
    getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
  });
  draft = new SharedDraft({ alias: 'A', host: { source: 'one\ntwo', path: 'doc.md', workspaceId: 'w' } });
});

afterEach(() => {
  draft.dispose();
  Reflect.deleteProperty(Range.prototype, 'getClientRects');
  Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function editor() {
  const { host, render } = mountUi(createElement(SharedEditor, { draft, locked: false }));
  const view = EditorView.findFromDOM(element(host, '.cm-editor'))!;
  const move = (x: number) => view.contentDOM.dispatchEvent(new PointerEvent('pointermove', { clientX: x }));
  return { view, move, render };
}

it('coalesces mouse motion, sends text anchors and clears stale or cancelled positions', () => {
  const { view, move } = editor();
  const locate = vi.spyOn(view, 'posAndSideAtCoords').mockImplementation(({ x }) => ({ pos: x / 10, assoc: -1 }));
  const local = () => draft.awareness.getLocalState()?.pointer;
  move(10);
  move(20);
  vi.advanceTimersByTime(50);
  expect(locate).toHaveBeenCalledTimes(1);
  expect(local()).toEqual(Y.createRelativePositionFromTypeIndex(draft.text, 2, -1));
  move(50);
  view.contentDOM.dispatchEvent(new PointerEvent('pointerleave'));
  vi.advanceTimersByTime(50);
  expect(local()).toBeNull();
  expect(locate).toHaveBeenCalledTimes(1);
  move(30);
  vi.advanceTimersByTime(50);
  view.scrollDOM.dispatchEvent(new Event('scroll'));
  expect(local()).toBeNull();
  move(40);
  vi.advanceTimersByTime(50);
  expect(local()).toBeTruthy();
  vi.advanceTimersByTime(3000);
  expect(local()).toBeNull();
});

it('stops sharing on hide, toggle, lock, and editor teardown without replacing the editor', () => {
  const { view, move, render } = editor();
  vi.spyOn(view, 'posAndSideAtCoords').mockReturnValue({ pos: 2, assoc: 1 });
  const local = () => draft.awareness.getLocalState()?.pointer;
  const point = () => {
    move(10);
    vi.advanceTimersByTime(50);
    return local();
  };
  expect(point()).toBeTruthy();
  document.dispatchEvent(new Event('visibilitychange'));
  expect(local()).toBeNull();
  expect(point()).toBeTruthy();
  render(createElement(SharedEditor, { draft, pointers: false, locked: false }));
  expect(point()).toBeNull();
  expect(view.dom.querySelector('.cm-writerPointers')).toBeNull();
  render(createElement(SharedEditor, { draft, locked: true }));
  expect(point()).toBeNull();
  render(createElement(SharedEditor, { draft, locked: false }));
  expect(point()).toBeTruthy();
  render(createElement('p'));
  expect(point()).toBeNull();
});

it('keeps the active pane’s pointer when the opposite editor scrolls', () => {
  const { host, render } = mountUi(createElement(SharedEditor, { draft, locked: false, visual: true }));
  const source = EditorView.findFromDOM(element(host, '.shared-source .cm-editor'))!;
  const visual = EditorView.findFromDOM(element(host, '.shared-visual .cm-editor'))!;
  vi.spyOn(visual, 'posAndSideAtCoords').mockReturnValue({ pos: 4, assoc: 1 });
  visual.contentDOM.dispatchEvent(new PointerEvent('pointermove'));
  vi.advanceTimersByTime(50);
  source.scrollDOM.dispatchEvent(new Event('scroll'));
  expect(draft.awareness.getLocalState()?.pointer).toEqual(Y.createRelativePositionFromTypeIndex(draft.text, 4, 1));
  render(createElement(SharedEditor, { draft, locked: false, visual: true, pointers: false }));
  expect(draft.awareness.getLocalState()?.pointer).toBeNull();
  expect(host.querySelectorAll('.cm-writerPointers')).toHaveLength(0);
});

it('draws labeled remote pointers at local coordinates and follows edits and departures', () => {
  const { view } = editor();
  Object.defineProperty(view.scrollDOM, 'clientWidth', { value: 300 });
  vi.spyOn(view, 'coordsAtPos').mockImplementation((pos) => new DOMRect(pos * 40, 10, 0, 20));
  const { awareness } = draft;
  const show = (id: number, name: string, index: number, color: string) => {
    awareness.states.set(id, {
      user: { name, color },
      pointer: Y.createRelativePositionFromTypeIndex(draft.text, index),
    });
  };
  const labels = () => Array.from(view.dom.querySelectorAll('.cm-writerPointers bdi'), (el) => el.textContent);
  show(-1, '<b>Guest</b>', 1, '#004440');
  show(-2, 'Anna', 6, '#901102');
  awareness.emit('change', [{ added: [-1, -2], updated: [], removed: [] }, 'peer']);
  vi.advanceTimersByTime(50);
  expect(labels()).toEqual(['<b>Guest</b>', 'Anna']);
  expect(view.dom.querySelector('.cm-writerPointers b')).toBeNull();
  const marker = element(view.dom, '.cm-writerPointers > div');
  expect(marker.style.transform).toBe('translate(40px, 20px)');
  expect(view.dom.querySelector('.cm-writerPointers .flip')?.textContent).toBe('Anna');
  view.dispatch({ changes: { from: 0, insert: 'a' } });
  vi.advanceTimersByTime(50);
  expect(marker.style.transform).toBe('translate(80px, 20px)');
  awareness.states.delete(-1);
  awareness.emit('change', [{ added: [], updated: [], removed: [-1] }, 'peer']);
  vi.advanceTimersByTime(50);
  expect(labels()).toEqual(['Anna']);
});

it('keeps all seven guest labels distinct when pointing at the same text', () => {
  const { view } = editor();
  Object.defineProperty(view.scrollDOM, 'scrollHeight', { value: 300 });
  vi.spyOn(view, 'coordsAtPos').mockReturnValue(new DOMRect(30, 0, 0, 20));
  const ids = [-1, -2, -3, -4, -5, -6, -7];
  for (const id of ids) {
    draft.awareness.states.set(id, {
      user: { name: 'Guest ' + id, color: '#004440' },
      pointer: Y.createRelativePositionFromTypeIndex(draft.text, 1),
    });
  }
  draft.awareness.emit('change', [{ added: ids, updated: [], removed: [] }, 'peer']);
  vi.advanceTimersByTime(50);
  const markers = view.dom.querySelectorAll<HTMLElement>('.cm-writerPointers > div');
  expect(new Set(Array.from(markers, (el) => el.style.getPropertyValue('--label-offset'))).size).toBe(7);
});
