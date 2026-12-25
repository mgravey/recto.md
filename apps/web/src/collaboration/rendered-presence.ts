import type { SourceRange } from '@recto/core';
import type { DocumentBlock } from '@recto/document';
import * as Y from 'yjs';
import { fastHoverSourceAtPoint, renderedDomRanges, renderedPointGeometry } from '../components/Preview.js';
import type { PairedPointerStore } from '../hooks/pointer-store.js';
import type { SharedDraft } from './draft.js';
import type { PointerDetail } from './draft-presence.js';
import { createPointerLayout, textPointerDetail, trackPointer, type Pointer } from './pointers.js';
import pointerStyle from './pointers.css?inline';

const overlayStyle = `
  :host { position: relative; }
  .writer-presence { position: absolute; inset: 0; z-index: 5; overflow: clip; pointer-events: none; user-select: none; }
  .writer-selection, .writer-caret { position: absolute; border-radius: 2px; }
  .writer-selection { background: color-mix(in srgb, currentColor 22%, transparent); box-shadow: inset 0 -2px color-mix(in srgb, currentColor 62%, transparent); }
  .writer-caret { width: 2px; background: currentColor; box-shadow: 0 0 0 1px var(--surface-strong); }
  .writer-caret::before { content: ''; position: absolute; top: -3px; left: -2px; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
  ${pointerStyle}
`;

// Rendered has no CodeMirror binding. Publish its selection in exactly the
// relative coordinates used by Source and Visual, without sharing selected text.
export function publishSelection(draft: SharedDraft, { from, to }: SourceRange) {
  if (from < 0 || from > to || to > draft.text.length) return;
  const { paused, finished } = draft.getSnapshot();
  if (paused || finished) return;
  const anchor = Y.createRelativePositionFromTypeIndex(draft.text, from);
  const head = Y.createRelativePositionFromTypeIndex(draft.text, to);
  const previous = draft.awareness.getLocalState()?.cursor;
  if (
    previous &&
    Y.compareRelativePositions(anchor, previous.anchor) &&
    Y.compareRelativePositions(head, previous.head)
  )
    return;
  draft.awareness.setLocalStateField('cursor', { anchor, head });
}

function hitTest(
  shadow: ShadowRoot,
  blocks: readonly DocumentBlock[],
  shared: ReadonlySet<string>,
  point: { x: number; y: number },
) {
  const { x, y } = point;
  const target = shadow.elementFromPoint?.(x, y);
  // Only document content can originate presence. Comment cards, private
  // figures, inspector panels and generated warnings are never targets.
  if (!target?.closest('[data-block-id]')) return;
  if (target.localName === 'img') {
    const source = target.getAttribute('data-source-offset');
    if (!source || !shared.has(target.getAttribute('src') ?? '')) return;
    const rect = target.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const detail: PointerDetail = { kind: 'image', x: (x - rect.left) / rect.width, y: (y - rect.top) / rect.height };
    return { pos: Number(source), assoc: 1, detail };
  }
  const pos = fastHoverSourceAtPoint(shadow, blocks, x, y)?.offset;
  if (pos === undefined) return;
  const box = renderedPointGeometry(shadow, blocks, pos, null)?.caretRect;
  return { pos, assoc: 1, detail: box && textPointerDetail(point, box) };
}

function pointerPoint(
  shadow: ShadowRoot,
  blocks: readonly DocumentBlock[],
  shared: ReadonlySet<string>,
  index: number,
  detail?: PointerDetail,
) {
  if (detail?.kind === 'image') {
    const image = shadow.querySelector<HTMLImageElement>(`img[data-source-offset="${index}"]`);
    if (!image || !shared.has(image.src)) return;
    const box = image.getBoundingClientRect();
    if (!box.width || !box.height) return;
    return { x: box.left + detail.x * box.width, y: box.top + detail.y * box.height };
  }
  const box = renderedPointGeometry(shadow, blocks, index, null)?.caretRect;
  if (!box) return;
  return { x: box.left + (detail?.x ?? 0) * box.height, y: box.top + (0.5 + (detail?.y ?? 0)) * box.height };
}

function paintSelection(
  shadow: ShadowRoot,
  blocks: readonly DocumentBlock[],
  layer: HTMLElement,
  bounds: DOMRect,
  color: string,
  anchor: number,
  head: number,
) {
  const fragment = layer.ownerDocument.createDocumentFragment();
  const mark = (rect: DOMRect, caret: boolean) => {
    const item = layer.ownerDocument.createElement('span');
    item.className = caret ? 'writer-caret' : 'writer-selection';
    item.style.color = color;
    item.style.left = rect.left - bounds.left + 'px';
    item.style.top = rect.top - bounds.top + 'px';
    if (!caret) item.style.width = rect.width + 'px';
    item.style.height = rect.height + 'px';
    fragment.append(item);
  };
  if (anchor !== head) {
    const range = { from: Math.min(anchor, head), to: Math.max(anchor, head) };
    for (const part of renderedDomRanges(shadow, blocks, range)) {
      for (const rect of part.getClientRects()) if (rect.height && rect.width) mark(rect, false);
    }
  }
  const caret = renderedPointGeometry(shadow, blocks, head, null)?.caretRect;
  if (caret) mark(caret, true);
  layer.replaceChildren(fragment);
}

interface Peer {
  selection: HTMLElement;
  range?: string;
  pointer?: { marker: Pointer; element: HTMLElement } | undefined;
}

export function bindRenderedPresence(
  host: HTMLDivElement,
  draft: SharedDraft,
  pointers: boolean,
  store?: PairedPointerStore,
) {
  let blocks: readonly DocumentBlock[] | undefined;
  let shared: ReadonlySet<string> = new Set();
  const shadow = host.shadowRoot!;
  const doc = host.ownerDocument;
  const win = doc.defaultView!;
  const style = doc.createElement('style');
  style.textContent = overlayStyle;
  // Keep the layer outside the scaled paper and the native selection tree.
  // All coordinates below are viewport rectangles relative to this layer.
  const root = doc.createElement('div');
  root.className = 'writer-presence';
  root.setAttribute('aria-hidden', 'true');
  const arrows = root.appendChild(doc.createElement('div'));
  arrows.className = 'cm-writerPointers';
  shadow.append(style, root);
  const tracker = pointers
    ? trackPointer(draft, host, host.parentElement ?? host, (point) =>
        blocks ? hitTest(shadow, blocks, shared, point) : 'pending',
      )
    : undefined;
  const peers = new Map<number, Peer>();
  const absolute = (position?: Y.RelativePosition) => {
    const result = position && Y.createAbsolutePositionFromRelativePosition(position, draft.doc);
    return result?.type === draft.text ? result.index : undefined;
  };
  let frame = 0;
  let resized = true;
  const draw = () => {
    frame = 0;
    const states = draft.awareness.getStates();
    for (const [id, peer] of peers) {
      const state = states.get(id);
      if (state) {
        // A peer may leave the document surface or stop selecting while the
        // next render is pending. These removals need no offset mapping.
        if (!blocks && !state.pointer) {
          peer.pointer?.element.remove();
          peer.pointer = undefined;
        }
        if (!blocks && !state.cursor) peer.selection.replaceChildren();
        continue;
      }
      peer.selection.remove();
      peer.pointer?.element.remove();
      peers.delete(id);
    }
    if (!blocks) return;
    const bounds = root.getBoundingClientRect();
    const place = createPointerLayout(bounds.width, bounds.height);
    for (const [id, { user, cursor, pointer, pointerDetail }] of states) {
      if (id === draft.doc.clientID || !user) continue;
      let peer = peers.get(id);
      if (!peer) {
        peer = { selection: root.insertBefore(doc.createElement('div'), arrows) };
        peers.set(id, peer);
      }
      // Keep expensive range mapping off the mouse-move path.
      const anchor = absolute(cursor?.anchor);
      const head = absolute(cursor?.head);
      const key = anchor + ':' + head;
      if (resized || peer.range !== key) {
        peer.range = key;
        if (anchor === undefined || head === undefined) peer.selection.replaceChildren();
        else paintSelection(shadow, blocks, peer.selection, bounds, user.color, anchor, head);
      }
      const index = pointers ? absolute(pointer) : undefined;
      const point = index !== undefined && pointerPoint(shadow, blocks, shared, index, pointerDetail);
      if (!point) {
        peer.pointer?.element.remove();
        peer.pointer = undefined;
        continue;
      }
      const marker = place(user.name, user.color, point.x - bounds.left, point.y - bounds.top);
      if (peer.pointer && marker.update(peer.pointer.element, peer.pointer.marker)) {
        peer.pointer.marker = marker;
      } else {
        peer.pointer?.element.remove();
        peer.pointer = { marker, element: arrows.appendChild(marker.draw()) };
      }
    }
    resized = false;
  };
  const schedule = () => {
    frame ||= win.requestAnimationFrame(draw);
  };
  const redraw = () => {
    resized = true;
    schedule();
  };
  const observer = win.ResizeObserver && new win.ResizeObserver(redraw);
  observer?.observe(host);
  let article: HTMLElement | null = null;
  doc.fonts?.addEventListener('loadingdone', redraw);
  shadow.addEventListener('load', redraw, true);
  shadow.addEventListener('scroll', redraw, true);
  draft.awareness.on('change', schedule);

  // Mirror an in-progress drag as well as the final selection. The local
  // paired-pointer preference is independent of sharing selections.
  let previous = store?.get().selection;
  const unsubscribe = store?.subscribe(() => {
    const selection = store.get().selection;
    if (selection === previous) return;
    previous = selection;
    if (blocks && selection?.origin === 'preview' && !selection.pulse) publishSelection(draft, selection.range);
  });
  return {
    update(next: readonly DocumentBlock[] | undefined, images: ReadonlySet<string>) {
      blocks = next;
      shared = images;
      if (!blocks) return;
      const current = shadow.querySelector('article');
      if (current !== article) {
        if (article) observer?.unobserve(article);
        if (current) observer?.observe(current);
        article = current;
      }
      tracker?.resume();
      redraw();
    },
    destroy() {
      unsubscribe?.();
      draft.awareness.off('change', schedule);
      tracker?.stop();
      win.cancelAnimationFrame(frame);
      observer?.disconnect();
      doc.fonts?.removeEventListener('loadingdone', redraw);
      shadow.removeEventListener('load', redraw, true);
      shadow.removeEventListener('scroll', redraw, true);
      root.remove();
      style.remove();
    },
  };
}
