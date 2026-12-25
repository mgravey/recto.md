import { EditorSelection } from '@codemirror/state';
import { layer, RectangleMarker, type EditorView, type LayerMarker } from '@codemirror/view';
import * as Y from 'yjs';
import { MAX_WRITERS, type SharedDraft } from './draft.js';
import type { PointerDetail } from './draft-presence.js';
import { equationDetail, equationPoint } from './equation-pointer.js';
import { approvedImages } from './visual-images.js';
import './pointers.css';

interface Point {
  x: number;
  y: number;
}

interface PointerHit {
  pos: number;
  assoc: number;
  detail?: PointerDetail | undefined;
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

export function textPointerDetail(
  point: Point,
  box: { left: number; top: number; bottom: number },
): PointerDetail | undefined {
  const height = box.bottom - box.top;
  if (height <= 0) return;
  return {
    kind: 'text',
    x: clamp((point.x - box.left) / height, -128, 128),
    y: clamp((point.y - box.top) / height - 0.5, -0.5, 0.5),
  };
}

// Each pane owns its last published anchor. The other writers receive only
// document-relative geometry, independent of window position and zoom.
export function trackPointer(
  draft: SharedDraft,
  surface: HTMLElement,
  scroll: HTMLElement,
  locate: (point: Point) => PointerHit | 'pending' | undefined | null,
) {
  const { awareness } = draft;
  const doc = surface.ownerDocument;
  let pending: number | undefined;
  let idle: number | undefined;
  let coords: Point;
  let published: Y.RelativePosition | undefined;
  let deferred = false;
  function clear() {
    window.clearTimeout(pending);
    window.clearTimeout(idle);
    pending = idle = undefined;
    deferred = false;
    // Scrolling or closing the other pane must not erase the active pointer.
    const state = awareness.getLocalState();
    if (published && state?.pointer === published)
      awareness.setLocalState({ ...state, pointer: null, pointerDetail: null });
    published = undefined;
  }
  function publish() {
    pending = undefined;
    const { paused, finished } = draft.getSnapshot();
    const state = awareness.getLocalState();
    if (paused || finished || doc.hidden || !state) return clear();
    const hit = locate(coords);
    // Rendered can still be showing the previous document. Keep the last
    // valid anchor until the new layout can resolve the most recent motion.
    if (hit === 'pending') {
      deferred = true;
      return;
    }
    deferred = false;
    // An unmapped gap keeps the existing anchor until the next sample or
    // idle timeout. Null is an explicit exit or private target and must clear.
    if (hit === undefined && draft.precisePointers) return;
    if (!hit || !Number.isInteger(hit.pos) || hit.pos < 0 || hit.pos > draft.text.length) return clear();
    const next = Y.createRelativePositionFromTypeIndex(draft.text, hit.pos, hit.assoc);
    const detail = hit.detail;
    if (
      state.pointer !== published ||
      !Y.compareRelativePositions(state.pointer ?? null, next) ||
      detail?.kind !== state.pointerDetail?.kind ||
      (detail?.kind === 'math' && detail.part !== state.pointerDetail?.part) ||
      detail?.x !== state.pointerDetail?.x ||
      detail?.y !== state.pointerDetail?.y
    ) {
      published = next;
      awareness.setLocalState({ ...state, pointer: next, pointerDetail: detail ?? null });
    }
  }
  function move(event: PointerEvent) {
    if (event.pointerType === 'touch') return;
    coords = { x: event.clientX, y: event.clientY };
    pending ??= window.setTimeout(publish, 50);
    window.clearTimeout(idle);
    idle = window.setTimeout(clear, 3000);
  }
  const controller = new AbortController();
  const options = { signal: controller.signal };
  surface.addEventListener('pointermove', move, options);
  surface.addEventListener('pointerleave', clear, options);
  surface.addEventListener('pointercancel', clear, options);
  scroll.addEventListener('scroll', clear, options);
  doc.defaultView?.addEventListener('blur', clear, options);
  doc.addEventListener('visibilitychange', clear, options);
  return {
    resume() {
      if (deferred && pending === undefined) publish();
    },
    stop() {
      controller.abort();
      clear();
    },
  };
}

// Prefer a label just below the arrow. Try both sides of the line when
// multiple writers point at the same text, without shifting any arrow tips.
const rows = Array.from({ length: MAX_WRITERS - 1 }, (_, i) => [13 + i * 22, -32 - i * 22]).flat();

type Bounds = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>;
export type PointerBox = Bounds & { measure?: () => Bounds | undefined };
export type MovePointer = (element: HTMLElement, x: number, y: number, box?: PointerBox) => void;

export class Pointer implements LayerMarker {
  constructor(
    readonly name: string,
    readonly color: string,
    readonly left: number,
    readonly top: number,
    readonly flip: boolean,
    readonly offset: number,
    readonly move?: MovePointer,
    readonly box?: PointerBox,
  ) {}

  eq(other: Pointer) {
    return (
      this.name === other.name &&
      this.color === other.color &&
      this.left === other.left &&
      this.top === other.top &&
      this.flip === other.flip &&
      this.offset === other.offset
    );
  }

  draw() {
    const marker = document.createElement('div');
    marker.style.color = this.color;
    const label = marker.appendChild(document.createElement('bdi'));
    label.textContent = this.name;
    label.style.backgroundColor = this.color;
    this.update(marker, this);
    return marker;
  }

  update(marker: HTMLElement, previous: Pointer) {
    if (previous.name !== this.name || previous.color !== this.color) return false;
    marker.classList.toggle('flip', this.flip);
    marker.style.setProperty('--label-offset', this.offset + 'px');
    if (this.move) this.move(marker, this.left, this.top, this.box);
    else marker.style.transform = `translate(${this.left}px, ${this.top}px)`;
    return true;
  }
}

export function createPointerLayout(width: number, height: number, move?: MovePointer) {
  const labels: Point[] = [];
  return (name: string, color: string, left: number, top: number, box?: PointerBox) => {
    if (width > 0) left = clamp(left, 0, width - 1);
    if (height > 0) top = clamp(top, 0, height - 1);
    const flip = left > width / 2 && left + 132 > width;
    const x = left + (flip ? -128 : 12);
    const offset =
      rows.find((dy) => {
        const y = top + dy;
        return y >= 0 && y + 20 <= height && labels.every((p) => Math.abs(x - p.x) >= 118 || Math.abs(y - p.y) >= 22);
      }) ?? 13;
    labels.push({ x, y: top + offset });
    return new Pointer(name, color, left, top, flip, offset, move, box);
  };
}

function isSharedImage(view: EditorView, draft: SharedDraft, image: HTMLImageElement) {
  // The host can see additional private figures in the same editor.
  const urls = view.state.facet(approvedImages)[0];
  return draft.images.getSnapshot().some(({ path }) => urls?.get(path) === image.src);
}

function editorHit(view: EditorView, draft: SharedDraft, point: Point): PointerHit | null | undefined {
  const doc = view.dom.ownerDocument;
  const target = doc.elementFromPoint?.(point.x, point.y);
  // Pointer capture can deliver motion even after leaving the document.
  if (typeof doc.elementFromPoint === 'function' && !view.contentDOM.contains(target)) return null;
  if (draft.precisePointers && target) {
    const widget = target.closest('.visual-equation');
    const detail = widget && equationDetail(target, point);
    if (widget && detail) return { pos: view.posAtDOM(widget), assoc: 1, detail };
  }
  if (target?.matches('img.cm-writerImage')) {
    if (!isSharedImage(view, draft, target as HTMLImageElement)) return null;
    const box = target.getBoundingClientRect();
    if (!box.width || !box.height) return null;
    return {
      pos: view.posAtDOM(target),
      assoc: 1,
      detail: {
        kind: 'image',
        x: clamp((point.x - box.left) / box.width, 0, 1),
        y: clamp((point.y - box.top) / box.height, 0, 1),
      },
    };
  }
  const hit = view.posAndSideAtCoords(point);
  if (!hit) return;
  const caret = view.coordsAtPos(hit.pos, hit.assoc);
  return { pos: hit.pos, assoc: hit.assoc, detail: caret ? textPointerDetail(point, caret) : undefined };
}

function editorPoint(view: EditorView, draft: SharedDraft, pos: Y.AbsolutePosition, detail: PointerDetail | null) {
  const [caret] = RectangleMarker.forRange(view, '', EditorSelection.cursor(pos.index, pos.assoc));
  if (!caret) return;
  if (detail?.kind === 'math') {
    for (const widget of view.contentDOM.querySelectorAll('.visual-equation')) {
      if (view.posAtDOM(widget) !== pos.index) continue;
      const point = equationPoint(widget, detail);
      const origin = view.coordsAtPos(pos.index, 1);
      if (!point || !origin) return;
      return { x: caret.left + point.x - origin.left, y: caret.top + point.y - origin.top };
    }
  }
  if (detail?.kind === 'image') {
    for (const image of view.contentDOM.querySelectorAll<HTMLImageElement>('img.cm-writerImage')) {
      if (view.posAtDOM(image) !== pos.index || !isSharedImage(view, draft, image)) continue;
      const rect = image.getBoundingClientRect();
      const origin = view.coordsAtPos(pos.index, pos.assoc < 0 ? -1 : 1);
      if (!origin || !rect.width || !rect.height) break;
      return {
        x: caret.left + rect.left - origin.left + rect.width * detail.x,
        y: caret.top + rect.top - origin.top + rect.height * detail.y,
      };
    }
  }
  const offset = detail?.kind === 'text' ? detail : undefined;
  return {
    x: caret.left + (offset?.x ?? 0) * caret.height,
    y: caret.top + (0.5 + (offset?.y ?? 0)) * caret.height,
  };
}

export function pointerLayer(draft: SharedDraft, move?: MovePointer) {
  let stop: () => void;
  let previous: Map<number, Pointer> | undefined;
  return layer({
    above: true,
    class: 'cm-writerPointers',
    mount: (_, view) => {
      stop = trackPointer(draft, view.contentDOM, view.scrollDOM, (point) => editorHit(view, draft, point)).stop;
    },
    destroy: () => stop(),
    // yCollab dispatches a transaction on remote awareness changes.
    update: (update) => update.viewportChanged || update.transactions.length > 0,
    markers(view) {
      const result: Pointer[] = [];
      const current = draft.precisePointers ? new Map<number, Pointer>() : undefined;
      const width = view.scrollDOM.clientWidth * view.scaleX;
      const height = view.scrollDOM.scrollHeight * view.scaleY;
      const layout = createPointerLayout(width, height, move);
      for (const [id, { user, pointer, pointerDetail }] of draft.awareness.getStates()) {
        if (id === draft.doc.clientID || !user || !pointer) continue;
        const pos = Y.createAbsolutePositionFromRelativePosition(pointer, draft.doc);
        if (
          pos &&
          (pos.type !== draft.text || !view.visibleRanges.some((r) => r.from <= pos.index && r.to >= pos.index))
        )
          continue;
        const point = pos && editorPoint(view, draft, pos, pointerDetail);
        // A visible anchor can temporarily have no measurable caret.
        // Rebuild the cache each pass so clears and departures discard it.
        const last = pointerDetail?.kind !== 'image' ? previous?.get(id) : undefined;
        const marker = point ? layout(user.name, user.color, point.x, point.y) : last;
        if (!marker || marker.name !== user.name || marker.color !== user.color) continue;
        result.push(marker);
        current?.set(id, marker);
      }
      previous = current;
      return result;
    },
  });
}
