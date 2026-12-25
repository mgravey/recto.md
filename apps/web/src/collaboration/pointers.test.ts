// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { createElement } from 'react';
import { EditorView, RectangleMarker } from '@codemirror/view';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { element, mountUi } from '../../test/ui-test-utils.js';
import { SharedDraft } from './draft.js';
import { cursor, updatePresence, writer } from './draft-presence.js';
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
  Reflect.deleteProperty(document, 'elementFromPoint');
  Reflect.deleteProperty(Range.prototype, 'getClientRects');
  Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('sends motion within a single character in one awareness update and projects it at the reader’s scale', () => {
  const { view } = editor();
  vi.spyOn(view, 'posAndSideAtCoords').mockReturnValue({ pos: 2, assoc: 1 });
  const caret = vi.spyOn(view, 'coordsAtPos').mockReturnValue(new DOMRect(30, 10, 0, 20));
  const update = vi.fn();
  const { awareness } = draft;
  awareness.on('update', update);
  const point = (x: number, y: number) => {
    view.contentDOM.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y }));
    vi.advanceTimersByTime(50);
  };
  point(30, 20);
  expect(awareness.getLocalState()?.pointerDetail).toEqual({ kind: 'text', x: 0, y: 0 });
  point(32, 25);
  point(32, 25);
  expect(update).toHaveBeenCalledTimes(2);
  const message = cursor(1, awareness.getLocalState());
  expect(message.pointerDetail).toEqual({ kind: 'text', x: 0.1, y: 0.25 });
  caret.mockReturnValue(new DOMRect(60, 30, 0, 40));
  updatePresence(awareness, writer(1, 'Anna'), message);
  vi.advanceTimersByTime(50);
  expect(element(view.dom, '.cm-writerPointers > div').style.transform).toBe('translate(64px, 60px)');
  view.contentDOM.dispatchEvent(new PointerEvent('pointerleave'));
  expect(awareness.getLocalState()).toMatchObject({ pointer: null, pointerDetail: null });
});

it('retains the document anchor when detail is malformed and only forwards accepted fields', () => {
  const pointer = Y.createRelativePositionFromTypeIndex(draft.text, 2);
  const send = (pointerDetail: unknown) =>
    updatePresence(draft.awareness, writer(1, 'Anna'), { pointer, pointerDetail });
  for (const invalid of [
    { kind: 'text', x: 129, y: 0 },
    { kind: 'text', x: 1, y: -0.51 },
    { kind: 'image', x: -0.1, y: 0 },
    { kind: 'image', x: 0, y: 1.1 },
    { kind: 'image', x: NaN, y: 0 },
    { kind: 'screen', x: 1, y: 0 },
    { kind: 'text', x: '1', y: 0 },
    null,
    undefined,
  ]) {
    expect(send(invalid)).toMatchObject({ pointer, pointerDetail: null });
  }
  const detail = { kind: 'image', x: 0.2, y: 0.8 };
  const accepted = send({ ...detail, extra: 'unexpected' });
  expect(cursor(1, accepted).pointerDetail).toEqual(detail);
  expect(updatePresence(draft.awareness, writer(1, 'Anna'), { pointerDetail: detail }).pointerDetail).toBeNull();
});

it('projects approved image positions relative to the local widget and ignores private images and overlays', () => {
  draft.text.insert(draft.text.length, '\n\n![Plot](plot.png)\n\n![Private](note.png)');
  vi.spyOn(draft.images, 'getSnapshot').mockReturnValue([{ path: 'plot.png', content: '' }]);
  const dependencies = [
    { path: 'plot.png', content: '', objectUrl: 'blob:approved' },
    { path: 'note.png', content: '', objectUrl: 'blob:private' },
  ];
  const { host } = mountUi(createElement(SharedEditor, { draft, locked: false, visual: true, dependencies }));
  const view = EditorView.findFromDOM(element(host, '.shared-visual .cm-editor'))!;
  const image = element(view.dom, 'img[alt=Plot]');
  const privateImage = element(view.dom, 'img[alt=Private]');
  const hit = vi.fn(() => image);
  Object.defineProperty(document, 'elementFromPoint', { value: hit, configurable: true });
  const rect = vi.spyOn(image, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 200, 80));
  vi.spyOn(view, 'coordsAtPos').mockReturnValue(new DOMRect(10, 20, 0, 80));
  const move = () => {
    view.contentDOM.dispatchEvent(new PointerEvent('pointermove', { clientX: 60, clientY: 80 }));
    vi.advanceTimersByTime(50);
  };
  move();
  const message = cursor(1, draft.awareness.getLocalState());
  expect(message.pointerDetail).toEqual({ kind: 'image', x: 0.25, y: 0.75 });
  expect(Y.createAbsolutePositionFromRelativePosition(message.pointer, draft.doc)?.index).toBe(
    draft.text.toString().indexOf('![Plot]'),
  );
  rect.mockReturnValue(new DOMRect(15, 25, 100, 40));
  updatePresence(draft.awareness, writer(1, 'Anna'), message);
  vi.advanceTimersByTime(50);
  expect(element(view.dom, '.cm-writerPointers > div').style.transform).toBe('translate(40px, 55px)');
  hit.mockReturnValue(privateImage);
  move();
  expect(draft.awareness.getLocalState()).toMatchObject({ pointer: null, pointerDetail: null });
  hit.mockReturnValue(document.body);
  move();
  expect(draft.awareness.getLocalState()?.pointer).toBeNull();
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

function demoEditor() {
  draft.dispose();
  draft = new SharedDraft({
    alias: 'A',
    host: { source: 'abcdef', path: 'doc.md', workspaceId: 'demo' },
    precisePointers: true,
    memoryOnly: true,
  });
  return editor();
}

it('holds the demo pointer across unmapped editor positions without sending a clear', () => {
  const { view, move } = demoEditor();
  const locate = vi.spyOn(view, 'posAndSideAtCoords').mockReturnValue({ pos: 1, assoc: 1 });
  const sample = () => {
    move(10);
    vi.advanceTimersByTime(50);
    return draft.awareness.getLocalState()?.pointer;
  };
  const last = sample();
  expect(last).toBeTruthy();
  const update = vi.fn();
  draft.awareness.on('update', update);
  locate.mockReturnValue(null);
  expect(sample()).toBe(last);
  expect(update).not.toHaveBeenCalled();
  locate.mockReturnValue({ pos: 4, assoc: 1 });
  expect(sample()).toEqual(Y.createRelativePositionFromTypeIndex(draft.text, 4, 1));
  locate.mockReturnValue(null);
  sample();
  vi.advanceTimersByTime(3000);
  expect(draft.awareness.getLocalState()?.pointer).toBeNull();
});

it('keeps a remote demo arrow during a missing caret measurement and forgets it on clear', () => {
  const { view } = demoEditor();
  vi.spyOn(view, 'coordsAtPos').mockImplementation((pos) => new DOMRect(pos * 20, 10, 0, 20));
  const remote = (index?: number) => {
    const pointer = index === undefined ? null : Y.createRelativePositionFromTypeIndex(draft.text, index);
    updatePresence(draft.awareness, writer(1, 'Anna'), { pointer });
    vi.advanceTimersByTime(50);
    return view.dom.querySelector<HTMLElement>('.cm-writerPointers > div')?.style.transform;
  };
  const initial = remote(1);
  expect(initial).toBe('translate(20px, 20px)');
  const measure = vi.spyOn(RectangleMarker, 'forRange').mockReturnValue([]);
  expect(remote(2)).toBe(initial);
  measure.mockRestore();
  expect(remote(3)).toBe('translate(60px, 20px)');
  vi.spyOn(RectangleMarker, 'forRange').mockReturnValue([]);
  expect(remote()).toBeUndefined();
  expect(remote(4)).toBeUndefined();
});
