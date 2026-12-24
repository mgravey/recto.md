import { EditorSelection } from '@codemirror/state';
import { layer, RectangleMarker, type EditorView, type LayerMarker } from '@codemirror/view';
import * as Y from 'yjs';
import { MAX_WRITERS, type SharedDraft } from './draft.js';
import './pointers.css';

// Only a document anchor leaves the browser. The receiving editor resolves it
// against its own text, line wrapping and scroll position.
function trackPointer(view: EditorView, draft: SharedDraft) {
  const { awareness } = draft;
  let pending: number | undefined;
  let idle: number | undefined;
  let coords: { x: number; y: number };
  let published: Y.RelativePosition | undefined;
  function clear() {
    window.clearTimeout(pending);
    window.clearTimeout(idle);
    pending = idle = undefined;
    // Scrolling or closing the other pane must not erase the active pointer.
    if (published && awareness.getLocalState()?.pointer === published) awareness.setLocalStateField('pointer', null);
    published = undefined;
  }
  function publish() {
    pending = undefined;
    const { paused, finished } = draft.getSnapshot();
    if (paused || finished || document.hidden) return clear();
    const hit = view.posAndSideAtCoords(coords);
    if (!hit) return clear();
    const next = Y.createRelativePositionFromTypeIndex(draft.text, hit.pos, hit.assoc);
    if (!published || !Y.compareRelativePositions(awareness.getLocalState()?.pointer ?? null, next)) {
      published = next;
      awareness.setLocalStateField('pointer', next);
    }
    window.clearTimeout(idle);
    idle = window.setTimeout(clear, 3000);
  }
  function move(event: PointerEvent) {
    if (event.pointerType === 'touch') return;
    coords = { x: event.clientX, y: event.clientY };
    pending ??= window.setTimeout(publish, 50);
  }
  const controller = new AbortController();
  const options = { signal: controller.signal };
  view.contentDOM.addEventListener('pointermove', move, options);
  view.contentDOM.addEventListener('pointerleave', clear, options);
  view.contentDOM.addEventListener('pointercancel', clear, options);
  view.scrollDOM.addEventListener('scroll', clear, options);
  window.addEventListener('blur', clear, options);
  document.addEventListener('visibilitychange', clear, options);
  return () => {
    controller.abort();
    clear();
  };
}

// Prefer a label just below the arrow. Try both sides of the line when
// multiple writers point at the same text, without shifting any arrow tips.
const rows = Array.from({ length: MAX_WRITERS - 1 }, (_, i) => [13 + i * 22, -32 - i * 22]).flat();

class Pointer implements LayerMarker {
  constructor(
    readonly name: string,
    readonly color: string,
    readonly left: number,
    readonly top: number,
    readonly flip: boolean,
    readonly offset: number,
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
    marker.style.transform = `translate(${this.left}px, ${this.top}px)`;
    return true;
  }
}

export function pointerLayer(draft: SharedDraft) {
  let stop: () => void;
  return layer({
    above: true,
    class: 'cm-writerPointers',
    mount: (_, view) => {
      stop = trackPointer(view, draft);
    },
    destroy: () => stop(),
    // yCollab dispatches a transaction on remote awareness changes.
    update: (update) => update.viewportChanged || update.transactions.length > 0,
    markers(view) {
      const result: Pointer[] = [];
      const labels: { x: number; y: number }[] = [];
      const width = view.scrollDOM.clientWidth * view.scaleX;
      const height = view.scrollDOM.scrollHeight * view.scaleY;
      for (const [id, { user, pointer }] of draft.awareness.getStates()) {
        if (id === draft.doc.clientID || !user || !pointer) continue;
        const pos = Y.createAbsolutePositionFromRelativePosition(pointer, draft.doc);
        if (
          !pos ||
          pos.type !== draft.text ||
          !view.visibleRanges.some((r) => r.from <= pos.index && r.to >= pos.index)
        )
          continue;
        const [box] = RectangleMarker.forRange(view, '', EditorSelection.cursor(pos.index, pos.assoc));
        if (!box) continue;
        const flip = box.left > width / 2 && box.left + 132 > width;
        const top = box.top + box.height / 2;
        const x = box.left + (flip ? -126 : 10);
        const offset =
          rows.find((dy) => {
            const y = top + dy;
            return (
              y >= 0 && y + 20 <= height && labels.every((p) => Math.abs(x - p.x) >= 118 || Math.abs(y - p.y) >= 22)
            );
          }) ?? 13;
        labels.push({ x, y: top + offset });
        result.push(new Pointer(user.name, user.color, box.left, top, flip, offset));
      }
      return result;
    },
  });
}
