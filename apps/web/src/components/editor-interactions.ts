import type { Extension } from '@codemirror/state';
import { EditorView, keymap, ViewPlugin } from '@codemirror/view';
import type { SourceRange } from '@recto/core';
import { documentBlockAt, type DocumentBlock } from '@recto/document';
import { blockProgress, isScrollKey, type ScrollIntentGate, viewportCenter } from './scroll-sync.js';

interface InteractionHandlers {
  blocks: readonly DocumentBlock[];
  onSave(): void;
  onFind(): void;
  onScroll(blockId: string, progress: number): void;
}

function documentShortcuts(getProps: () => InteractionHandlers): Extension {
  return keymap.of([
    {
      key: 'Mod-s',
      preventDefault: true,
      run: () => {
        getProps().onSave();
        return true;
      },
    },
    {
      key: 'Mod-f',
      preventDefault: true,
      run: () => {
        getProps().onFind();
        return true;
      },
    },
  ]);
}

// Use the same shortcuts, comment gestures and semantic scroll position in
// every CodeMirror pane. Programmatic navigation must never echo to its sender.
export function editorInteractions(
  gate: ScrollIntentGate,
  getProps: () => InteractionHandlers,
  complete: (range: SourceRange) => void,
): Extension {
  return [
    documentShortcuts(getProps),
    ViewPlugin.define((editor) => {
      let active = false;
      let timer = 0;
      let frame = 0;
      const cancel = () => {
        active = false;
        window.clearTimeout(timer);
      };
      const controller = new AbortController();
      const options = { signal: controller.signal, passive: true };
      const { scrollDOM, contentDOM } = editor;
      scrollDOM.addEventListener(
        'scroll',
        () => {
          if (!gate.shouldPublish()) return;
          gate.continueScroll();
          cancelAnimationFrame(frame);
          frame = requestAnimationFrame(() => {
            if (!gate.shouldPublish()) return;
            const viewport = scrollDOM.getBoundingClientRect();
            const position =
              editor.posAtCoords({
                x: viewport.left + Math.min(80, viewport.width / 2),
                y: viewportCenter(viewport),
              }) ?? editor.viewport.from;
            const { blocks, onScroll } = getProps();
            const block = documentBlockAt(blocks, position);
            if (block) onScroll(block.id, blockProgress(position, block));
          });
        },
        options,
      );
      scrollDOM.addEventListener('wheel', () => gate.markIntent(), options);
      scrollDOM.addEventListener('pointerdown', () => gate.beginPointer(), options);
      scrollDOM.addEventListener(
        'keydown',
        (event) => {
          if (isScrollKey(event)) gate.markIntent();
        },
        options,
      );
      contentDOM.addEventListener(
        'pointerdown',
        (event) => {
          if (typeof event.button === 'number' && event.button !== 0) return;
          cancel();
          active = true;
        },
        options,
      );
      contentDOM.addEventListener('dragstart', cancel, options);
      window.addEventListener(
        'pointercancel',
        () => {
          gate.endPointer();
          cancel();
        },
        options,
      );
      window.addEventListener(
        'pointerup',
        () => {
          gate.endPointer();
          if (!active) return;
          active = false;
          // Wait until the DOM selection settles. Dragging or editing during
          // the gesture must never shift focus into the comment composer.
          timer = window.setTimeout(() => {
            const { from, to } = editor.state.selection.main;
            complete({ from, to });
          }, 0);
        },
        options,
      );
      return {
        update(update) {
          if (update.docChanged) cancel();
        },
        destroy() {
          cancel();
          controller.abort();
          cancelAnimationFrame(frame);
        },
      };
    }),
  ];
}

export function alignEditorScroll(
  editor: EditorView,
  gate: ScrollIntentGate,
  block: DocumentBlock,
  progress: number,
  alignment: 'center' | 'reveal',
) {
  const offset = Math.round((block.to - block.from) * Math.max(0, Math.min(1, progress)));
  // A rendered block may precede the latest incoming text update.
  const position = Math.min(editor.state.doc.length, block.from + offset);
  gate.beginProgrammatic();
  const aligned = alignment === 'center' ? positionCentered(editor, position) : positionVisible(editor, position);
  if (!aligned) editor.dispatch({ effects: EditorView.scrollIntoView(position, { y: 'center' }) });
  requestAnimationFrame(() => gate.endProgrammatic());
}

export function positionVisible(editor: EditorView, position: number): boolean {
  const coords = editor.coordsAtPos(position);
  const viewport = editor.scrollDOM.getBoundingClientRect();
  if (!coords) return false;
  const margin = Math.min(48, viewport.height * 0.12);
  return coords.top >= viewport.top + margin && coords.bottom <= viewport.bottom - margin;
}

function positionCentered(editor: EditorView, position: number): boolean {
  const coords = editor.coordsAtPos(position);
  if (!coords) return false;
  const viewport = editor.scrollDOM.getBoundingClientRect();
  const positionCenter = (coords.top + coords.bottom) / 2;
  return Math.abs(positionCenter - viewportCenter(viewport)) <= 1;
}
