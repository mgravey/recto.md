import { useEffect, useRef, type ComponentProps, type RefObject } from 'react';
import { search, setSearchQuery, SearchQuery } from '@codemirror/search';
import type { RectoSettings } from '@recto/settings';
import type { SourceRange } from '@recto/core';
import type { RenderDependency } from '@recto/rendering';
import { useEvent } from '../hooks/useEvent.js';
import { toggleEmphasis, type EditorTools } from './editor-tools.js';
import { visualImages } from './visual-images.js';
import { EditorState, Compartment, StateEffect, StateField } from '@codemirror/state';
import { EditorView, keymap, showPanel, type PanelConstructor } from '@codemirror/view';
import { VisualSurface } from '../components/VisualSurface.js';
import { yCollab } from 'y-codemirror.next';
import { UndoManager } from 'yjs';
import { SourceEditor, type SourceBinding } from '../components/SourceEditor.js';
import { alignEditorScroll, editorInteractions } from '../components/editor-interactions.js';
import { ScrollIntentGate } from '../components/scroll-sync.js';
import type { ScrollState } from '../hooks/scroll-store.js';
import { MAX_SOURCE, type SharedDraft } from './draft.js';
import { pointerLayer, type MovePointer } from './pointers.js';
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

type SourceProps = Omit<ComponentProps<typeof SourceEditor>, 'onChange' | 'onSelection' | 'readOnly' | 'binding'>;
interface Options {
  tools?: RefObject<EditorTools | null>;
  onSelection?: (range: SourceRange, line: number) => void;
  dependencies?: readonly RenderDependency[];
  hideSource?: boolean;
  draft: SharedDraft;
  locked: boolean;
  pointers?: boolean;
  movePointer?: MovePointer;
  showChanges?: boolean;
  visual?: boolean;
  visualSelection?: SourceRange | undefined;
  sourceProps: SourceProps;
  visualPosition?: ScrollState;
  onVisualScroll?(id: string, progress: number): void;
  settings: RectoSettings;
}

// SourceEditor owns the source view and its lifetime. Both panes bind to one
// Y.Text and share a writer-local undo manager across viewer mode switches.
function createBinding(
  draft: SharedDraft,
  report: (range: SourceRange, line: number) => void,
  getProps: () => SourceProps,
) {
  let source: EditorView;
  // Only an explicit local selection can become a comment target. Remote edits
  // can move that target, but cannot create one at the initial editor caret.
  let active: EditorView | undefined;
  let visual: EditorView | undefined;
  const visualScroll = new ScrollIntentGate();
  const images = new Compartment();
  const editing = new Compartment();
  const undoManager = new UndoManager(draft.text, { trackedOrigins: new Set() });
  function select(view: EditorView) {
    const { from, to, head } = view.state.selection.main;
    report({ from, to }, view.state.doc.lineAt(head).number);
  }
  function undo(redo: boolean) {
    if (!readOnly(source.state, draft)) {
      if (redo) undoManager.redo();
      else undoManager.undo();
    }
    return true;
  }
  function emphasize(view: EditorView, marker: '*' | '**') {
    if (!readOnly(view.state, draft)) {
      undoManager.stopCapturing();
      toggleEmphasis(view, marker);
      undoManager.stopCapturing();
    }
    return true;
  }
  function extensions(rich: boolean) {
    return [
      editing.of([]),
      warning,
      guardEdits(draft),
      commentMarks(draft),
      EditorView.contentAttributes.of({ 'aria-label': rich ? 'Shared visual editor' : 'Shared Markdown source' }),
      EditorView.domEventHandlers({
        // yCollab's own native history handler writes straight into Yjs.
        beforeinput: (_, editor) => readOnly(editor.state, draft),
        blur: (event, view) => {
          undoManager.stopCapturing();
          // A completed selection can focus the comment composer immediately.
          // Keep the passage visible to the other writers while typing the note.
          if (
            !view.state.selection.main.empty &&
            event.relatedTarget instanceof Element &&
            event.relatedTarget.closest('.comments-panel')
          )
            return;
          draft.awareness.setLocalStateField('cursor', null);
        },
        keyup: (event, view) => {
          if (event.key !== 'Shift' || event.isComposing || !view.hasFocus) return;
          const { from, to } = view.state.selection.main;
          if (from !== to) getProps().onSelectionComplete?.({ from, to });
        },
      }),
      keymap.of([
        { key: 'Mod-b', run: (view) => emphasize(view, '**') },
        { key: 'Mod-i', run: (view) => emphasize(view, '*') },
        { key: 'Mod-z', run: () => undo(false) },
        { key: 'Mod-Shift-z', run: () => undo(true) },
        { key: 'Mod-y', run: () => undo(true) },
      ]),
      yCollab(draft.text, draft.awareness, { undoManager }),
      EditorView.updateListener.of(({ view, selectionSet, state, focusChanged, docChanged, transactions }) => {
        if (view.hasFocus) active = view;
        if (transactions.some((tr) => tr.isUserEvent('select.preview') || tr.isUserEvent('select.agent'))) {
          active ??= view;
          return;
        }
        if (view === active && (focusChanged || selectionSet || docChanged)) select(view);
        if (!selectionSet || !view.hasFocus || !visual) return;
        const other = rich ? source : visual;
        other.dispatch({ effects: EditorView.scrollIntoView(state.selection.main.head) });
      }),
    ];
  }
  const tools: EditorTools = {
    select(range, focus = true) {
      const target = active ?? source;
      if (range.from < 0 || range.to > target.state.doc.length || range.from > range.to) return;
      const selection = { anchor: range.from, head: range.to };
      if (focus) {
        target.focus();
        target.dispatch({ selection, scrollIntoView: true });
      } else {
        // Navigation from a thread or find bar must not feed back as a local
        // text selection and steal focus from the control that issued it.
        for (const pane of [source, visual])
          pane?.dispatch({ selection, scrollIntoView: true, userEvent: 'select.preview' });
      }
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
    // A window can contain several independent writers in the follow demo.
    const editor = (event.target as Element | null)?.closest?.('.cm-editor');
    if (editor && editor !== source.dom && editor !== visual?.dom) return;
    const key = event.key.toLowerCase();
    if (key === 'z' || key === 'y') {
      event.preventDefault();
      undo(key === 'y' || event.shiftKey);
    }
  };
  return {
    tools,
    extensions: extensions(false),
    value: draft.text.toString(),
    mount(view: EditorView) {
      source = view;
      window.addEventListener('keydown', historyKey);
    },
    setImages(dependencies: readonly RenderDependency[]) {
      visual?.dispatch({ effects: images.reconfigure(visualImages(dependencies)) });
    },
    setSearch(query: string, regexp: boolean) {
      visual?.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: query, regexp, literal: !regexp })) });
    },
    configure(
      root: HTMLDivElement | null,
      locked: boolean,
      pointers: boolean,
      showChanges: boolean,
      hideSource: boolean,
      movePointer?: MovePointer,
    ) {
      if (root && !visual) {
        visual = new EditorView({
          parent: root,
          doc: draft.text.toString(),
          extensions: [
            extensions(true),
            visualMarkdown,
            images.of([]),
            EditorView.lineWrapping,
            editorInteractions(visualScroll, getProps, (range) => getProps().onSelectionComplete?.(range)),
            search(),
          ],
        });
        visual.dispatch({ effects: EditorView.scrollIntoView(source.state.selection.main.head) });
      } else if (!root && visual) {
        if (active === visual) {
          source.dispatch({ selection: visual.state.selection.main, scrollIntoView: true });
          active = source;
          select(source);
        }
        visual.destroy();
        visual = undefined;
      }
      if (hideSource && visual && active === source) {
        active = visual;
        visual.dispatch({ selection: source.state.selection.main, scrollIntoView: true });
      }
      for (const pane of [source, visual]) {
        pane?.dispatch({
          effects: editing.reconfigure([
            pane === visual ? access(locked) : [],
            pointers && !locked ? pointerLayer(draft, movePointer) : [],
            showChanges ? changeMarks(draft) : [],
          ]),
        });
      }
    },
    follow(position: ScrollState) {
      if (!visual || position.origin === 'right' || !position.target) return;
      // Selection updates from either editor use the same source offsets.
      // Let CodeMirror keep its own caret in view while typing in Visual.
      if (visual.hasFocus && position.origin === 'source' && position.alignment === 'reveal') return;
      const block = getProps().blocks.find((block) => block.id === position.target);
      if (block) alignEditorScroll(visual, visualScroll, block, position.progress, position.alignment);
    },
    editAt(range: SourceRange) {
      if (!visual || readOnly(visual.state, draft)) return;
      const anchor = Math.max(0, Math.min(range.from, visual.state.doc.length));
      const head = Math.max(anchor, Math.min(range.to, visual.state.doc.length));
      visual.focus();
      visual.dispatch({ selection: { anchor, head }, scrollIntoView: true });
    },
    destroy() {
      window.removeEventListener('keydown', historyKey);
      visual?.destroy();
      undoManager.destroy();
    },
  };
}

export function useSharedEditors({
  draft,
  locked,
  pointers = true,
  movePointer,
  showChanges = false,
  visual = false,
  visualSelection,
  tools,
  onSelection,
  dependencies,
  hideSource = false,
  sourceProps,
  settings,
  visualPosition,
  onVisualScroll,
}: Options) {
  const visualRoot = useRef<HTMLDivElement>(null);
  const editors = useRef<ReturnType<typeof createBinding> | undefined>(undefined);
  const report = useEvent((range: SourceRange, line: number) => onSelection?.(range, line));
  const getProps = useEvent(() => ({ ...sourceProps, onScroll: onVisualScroll ?? sourceProps.onScroll }));
  const bind = useEvent((): SourceBinding => {
    const mounted = createBinding(draft, report, getProps);
    editors.current = mounted;
    return {
      value: mounted.value,
      extensions: mounted.extensions,
      mount(editor) {
        mounted.mount(editor);
        if (tools) tools.current = mounted.tools;
      },
      destroy() {
        if (tools) tools.current = null;
        editors.current = undefined;
        mounted.destroy();
      },
    };
  });
  useEffect(() => {
    editors.current?.configure(visualRoot.current, locked, pointers, showChanges, hideSource, movePointer);
  }, [draft, locked, pointers, visual, showChanges, hideSource, movePointer]);
  useEffect(() => {
    if (visual && dependencies) editors.current?.setImages(dependencies);
  }, [draft, dependencies, visual]);
  useEffect(() => {
    if (visual) editors.current?.setSearch(sourceProps.search, sourceProps.regularExpression);
  }, [draft, visual, sourceProps.search, sourceProps.regularExpression]);
  useEffect(() => {
    if (visual && visualPosition) editors.current?.follow(visualPosition);
  }, [draft, visual, visualPosition, sourceProps.blocks]);
  useEffect(() => {
    if (visual && visualSelection !== undefined) editors.current?.editAt(visualSelection);
  }, [draft, visual, visualSelection]);
  return {
    source: (
      <SourceEditor
        key={draft.doc.clientID}
        {...sourceProps}
        readOnly={locked}
        binding={bind}
        onChange={() => {}}
        onSelection={() => {}}
      />
    ),
    visual: visual ? (
      <VisualSurface
        className="shared-visual"
        ref={visualRoot}
        fontFamily={settings.viewerFont}
        fontSize={settings.viewerFontSize}
        lineHeight={settings.viewerLineHeight}
        justified={settings.viewerJustified}
      />
    ) : null,
  };
}
