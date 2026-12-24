import { useLayoutEffect, useRef, type RefObject } from 'react';
import { openSearchPanel, search, searchKeymap } from '@codemirror/search';
import type { SourceRange } from '@recto/core';
import type { RenderDependency } from '@recto/rendering';
import { useEvent } from '../hooks/useEvent.js';
import { formatSelection, type EditorTools } from './editor-tools.js';
import { visualImages } from './visual-images.js';
import { EditorState, Compartment, StateEffect, StateField } from '@codemirror/state';
import { EditorView, keymap, showPanel, type PanelConstructor } from '@codemirror/view';
import { markdown } from '@codemirror/lang-markdown';
import { yCollab } from 'y-codemirror.next';
import { UndoManager } from 'yjs';
import { sourceSetup } from '../components/source-setup.js';
import { MAX_SOURCE, type SharedDraft } from './draft.js';
import { pointerLayer } from './pointers.js';
import { commentMarks } from './comment-marks.js';
import { changeMarks } from './change-marks.js';
import { visualMarkdown } from './visual-markdown.js';
import './visual-markdown.css';

const access = (locked: boolean) => [EditorState.readOnly.of(locked), EditorView.editable.of(!locked)];

const tooLarge = StateEffect.define<null>();
const sizeWarning: PanelConstructor = () => {
  const dom = document.createElement('p');
  dom.setAttribute('role', 'alert');
  dom.textContent = 'Edit skipped. Shared drafts are limited to 2 million characters.';
  return { dom };
};
const warning = StateField.define<PanelConstructor | null>({
  create: () => null,
  update(value, tr) {
    if (tr.docChanged) return null;
    return tr.effects.some((effect) => effect.is(tooLarge)) ? sizeWarning : value;
  },
  provide: (field) => showPanel.from(field),
});

function readOnly(state: EditorState, draft: SharedDraft) {
  const { paused, finished } = draft.getSnapshot();
  return state.readOnly || paused || finished;
}

function guardEdits(draft: SharedDraft) {
  return EditorState.transactionFilter.of((tr) => {
    if (!tr.docChanged) return tr;
    const locked = readOnly(tr.startState, draft);
    const length = tr.newDoc.length + (draft.usesCRLF ? tr.newDoc.lines - 1 : 0);
    if (!locked && length <= MAX_SOURCE) return tr;
    // Yjs changes (including in-flight peer edits during pause) have already
    // applied to Y.Text. Never leave the editor behind its authoritative text.
    if (
      tr.newDoc.length === draft.text.length &&
      !tr.newDoc.eq(tr.startState.doc) &&
      tr.newDoc.toString() === draft.text.toString()
    )
      return tr;
    return locked ? [] : { effects: tooLarge.of(null) };
  });
}

// Each pane writes incremental changes to the same Y.Text. A single undo manager
// tracks both local bindings and lives as long as the source editor.
function mountEditors(
  draft: SharedDraft,
  parent: HTMLDivElement,
  onSelection: (range: SourceRange, line: number) => void,
) {
  let active: EditorView | undefined;
  const images = new Compartment();
  function report(view: EditorView) {
    const { from, to, head } = view.state.selection.main;
    onSelection({ from, to }, view.state.doc.lineAt(head).number);
  }
  const undoManager = new UndoManager(draft.text, { trackedOrigins: new Set() });
  const editing = new Compartment();
  let visual: EditorView | undefined;
  function undo(redo: boolean) {
    if (!readOnly(source.state, draft)) {
      if (redo) undoManager.redo();
      else undoManager.undo();
    }
    return true;
  }
  function createPane(root: HTMLDivElement, rich: boolean) {
    return new EditorView({
      parent: root,
      doc: draft.text.toString(),
      extensions: [
        editing.of(access(true)),
        warning,
        guardEdits(draft),
        commentMarks(draft),
        EditorView.contentAttributes.of({ 'aria-label': rich ? 'Shared visual editor' : 'Shared Markdown source' }),
        EditorView.domEventHandlers({
          // yCollab's own native history handler writes straight into Yjs.
          beforeinput: (_, editor) => readOnly(editor.state, draft),
          blur: () => {
            undoManager.stopCapturing();
            draft.awareness.setLocalStateField('cursor', null);
          },
        }),
        keymap.of([
          { key: 'Mod-z', run: () => undo(false) },
          { key: 'Mod-Shift-z', run: () => undo(true) },
          { key: 'Mod-y', run: () => undo(true) },
        ]),
        rich ? [visualMarkdown, images.of([]), search(), keymap.of(searchKeymap)] : [sourceSetup, markdown()],
        EditorView.lineWrapping,
        EditorView.theme(
          {
            '&': { height: '100%' },
            '.cm-content': { padding: '18px 14px 80px' },
            '.cm-scroller': { fontFamily: '"IBM Plex Mono", monospace', lineHeight: '1.65' },
            '.cm-gutters': { background: 'var(--surface)', color: 'var(--muted)', borderColor: 'var(--line)' },
            '.cm-cursor': { borderColor: 'var(--ink)' },
            '.cm-activeLine': { background: 'var(--active-line)' },
          },
          { dark: document.documentElement.dataset.theme === 'dark' },
        ),
        yCollab(draft.text, draft.awareness, { undoManager }),
        // Follow local typing in the opposite pane without moving its selection.
        EditorView.updateListener.of(({ view, selectionSet, state, focusChanged, docChanged }) => {
          if (view.hasFocus) active = view;
          if ((view.hasFocus || view === active) && (focusChanged || selectionSet || docChanged)) report(view);
          if (!selectionSet || !view.hasFocus || !visual) return;
          const other = rich ? source : visual;
          other.dispatch({ effects: EditorView.scrollIntoView(state.selection.main.head) });
        }),
      ],
    });
  }
  const source = createPane(parent, false);
  active = source;
  const tools: EditorTools = {
    format(command) {
      const view = active ?? source;
      if (readOnly(view.state, draft)) return;
      undoManager.stopCapturing();
      formatSelection(view, command);
      undoManager.stopCapturing();
    },
    undo,
    find() {
      openSearchPanel(active ?? source);
    },
    select(range, focus = true) {
      const view = active ?? source;
      if (range.from < 0 || range.to > view.state.doc.length || range.from > range.to) return;
      if (focus) view.focus();
      view.dispatch({ selection: { anchor: range.from, head: range.to }, scrollIntoView: true });
    },
  };
  const historyKey = (event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      !(event.metaKey || event.ctrlKey) ||
      event.altKey ||
      (event.target as Element | null)?.closest?.('input, textarea, select, dialog')
    )
      return;
    const key = event.key.toLowerCase();
    if (key === 'f' && !event.shiftKey && (!parent.hidden || visual)) {
      event.preventDefault();
      tools.find();
    } else if ((key === 'b' || key === 'i') && !event.shiftKey && active?.hasFocus) {
      event.preventDefault();
      tools.format(key === 'b' ? 'bold' : 'italic');
    } else if (key === 'z' || key === 'y') {
      event.preventDefault();
      undo(key === 'y' || event.shiftKey);
    }
  };
  window.addEventListener('keydown', historyKey);
  return {
    tools,
    setImages(dependencies: readonly RenderDependency[]) {
      visual?.dispatch({ effects: images.reconfigure(visualImages(dependencies)) });
    },
    configure(
      root: HTMLDivElement | null,
      locked: boolean,
      pointers: boolean,
      showChanges: boolean,
      hideSource: boolean,
    ) {
      if (root && !visual) {
        visual = createPane(root, true);
        visual.dispatch({ effects: EditorView.scrollIntoView(source.state.selection.main.head) });
      } else if (!root && visual) {
        if (active === visual) {
          source.dispatch({ selection: visual.state.selection.main, scrollIntoView: true });
          active = source;
          report(source);
        }
        visual.destroy();
        visual = undefined;
      }
      if (hideSource && visual && active === source) {
        active = visual;
        visual.dispatch({ selection: source.state.selection.main, scrollIntoView: true });
        report(visual);
      }
      for (const pane of [source, visual]) {
        pane?.dispatch({
          effects: editing.reconfigure([
            access(locked),
            pointers && !locked ? pointerLayer(draft) : [],
            showChanges ? changeMarks(draft) : [],
          ]),
        });
      }
    },
    editAt(offset: number) {
      if (!visual || readOnly(visual.state, draft)) return;
      const anchor = Math.min(offset, visual.state.doc.length);
      visual.focus();
      visual.dispatch({ selection: { anchor }, scrollIntoView: true });
    },
    destroy() {
      window.removeEventListener('keydown', historyKey);
      visual?.destroy();
      source.destroy();
      undoManager.destroy();
    },
  };
}

export function SharedEditor({
  draft,
  locked,
  pointers = true,
  showChanges = false,
  visual = false,
  visualAnchor,
  tools,
  onSelection,
  dependencies,
  hideSource = false,
}: {
  tools?: RefObject<EditorTools | null>;
  onSelection?: (range: SourceRange, line: number) => void;
  dependencies?: readonly RenderDependency[];
  hideSource?: boolean;
  draft: SharedDraft;
  locked: boolean;
  pointers?: boolean;
  showChanges?: boolean;
  visual?: boolean;
  visualAnchor?: number | undefined;
}) {
  const report = useEvent((range: SourceRange, line: number) => onSelection?.(range, line));
  const sourceRoot = useRef<HTMLDivElement>(null);
  const visualRoot = useRef<HTMLDivElement>(null);
  const editors = useRef<ReturnType<typeof mountEditors> | undefined>(undefined);
  useLayoutEffect(() => {
    const mounted = mountEditors(draft, sourceRoot.current!, report);
    if (tools) tools.current = mounted.tools;
    editors.current = mounted;
    return () => {
      if (tools) tools.current = null;
      editors.current = undefined;
      mounted.destroy();
    };
  }, [draft, tools, report]);
  useLayoutEffect(() => {
    editors.current?.configure(visualRoot.current, locked, pointers, showChanges, hideSource);
  }, [draft, locked, pointers, visual, showChanges, hideSource]);
  useLayoutEffect(() => {
    if (visual && dependencies) editors.current?.setImages(dependencies);
  }, [draft, dependencies, visual]);
  useLayoutEffect(() => {
    if (visual && visualAnchor !== undefined) editors.current?.editAt(visualAnchor);
  }, [draft, visual, visualAnchor]);
  return (
    <>
      <div ref={sourceRoot} className="shared-source" hidden={hideSource} />
      {visual && <div ref={visualRoot} className="shared-visual" />}
    </>
  );
}
