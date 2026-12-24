import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { EditorState, Compartment, StateEffect, StateField } from '@codemirror/state';
import { EditorView, keymap, showPanel, type PanelConstructor } from '@codemirror/view';
import { markdown } from '@codemirror/lang-markdown';
import { yCollab } from 'y-codemirror.next';
import { UndoManager } from 'yjs';
import { workspacePath } from '@recto/core';
import { DocumentSession } from '@recto/document';
import DOMPurify from 'dompurify';
import { sourceSetup } from '../components/source-setup.js';
import { usePreviewRender } from '../hooks/usePreviewRender.js';
import { MAX_SOURCE, type SharedDraft } from './draft.js';
import { pointerLayer } from './pointers.js';

const empty = [] as const;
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

// This editor has exactly one source of transactions. No React string writes or project undo stack.
export function SharedEditor({
  draft,
  locked,
  pointers = true,
}: {
  draft: SharedDraft;
  locked: boolean;
  pointers?: boolean;
}) {
  const parent = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | undefined>(undefined);
  const editing = useMemo(() => new Compartment(), []);
  useLayoutEffect(() => {
    const undoManager = new UndoManager(draft.text, { trackedOrigins: new Set() });
    const undo = (redo: boolean) => {
      if (view.current && !readOnly(view.current.state, draft)) {
        if (redo) undoManager.redo();
        else undoManager.undo();
      }
      return true;
    };
    const editor = new EditorView({
      parent: parent.current!,
      doc: draft.text.toString(),
      extensions: [
        editing.of(access(true)),
        warning,
        guardEdits(draft),
        EditorView.contentAttributes.of({ 'aria-label': 'Shared Markdown source' }),
        EditorView.domEventHandlers({
          // yCollab's own native history handler writes straight into Yjs.
          beforeinput: (_, editor) => readOnly(editor.state, draft),
          blur: () => {
            draft.awareness.setLocalStateField('cursor', null);
          },
        }),
        keymap.of([
          { key: 'Mod-z', run: () => undo(false) },
          { key: 'Mod-Shift-z', run: () => undo(true) },
          { key: 'Mod-y', run: () => undo(true) },
        ]),
        sourceSetup,
        markdown(),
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
      ],
    });
    view.current = editor;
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
      if (key === 'z' || key === 'y') {
        event.preventDefault();
        undo(key === 'y' || event.shiftKey);
      }
    };
    window.addEventListener('keydown', historyKey);
    return () => {
      window.removeEventListener('keydown', historyKey);
      view.current = undefined;
      editor.destroy();
      undoManager.destroy();
    };
  }, [draft, editing]);
  useLayoutEffect(() => {
    view.current?.dispatch({
      effects: editing.reconfigure([access(locked), pointers && !locked ? pointerLayer(draft) : []]),
    });
  }, [locked, pointers, draft, editing]);
  return <div ref={parent} className="shared-source" />;
}

// Constrain even same-origin resource attributes. Preview markup from a peer must be inert.
export function safePreview(html: string) {
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: [
      'article',
      'header',
      'section',
      'div',
      'span',
      'p',
      'h1',
      'h2',
      'h3',
      'h4',
      'h5',
      'h6',
      'em',
      'i',
      'b',
      'strong',
      'sup',
      'sub',
      's',
      'del',
      'ins',
      'pre',
      'code',
      'kbd',
      'br',
      'hr',
      'ul',
      'ol',
      'li',
      'blockquote',
      'table',
      'thead',
      'tbody',
      'th',
      'tr',
      'td',
      'caption',
      'figure',
      'figcaption',
      'dl',
      'dt',
      'dd',
    ],
    ALLOWED_ATTR: [],
    ALLOW_ARIA_ATTR: false,
    ALLOW_DATA_ATTR: false,
  });
}

export function SharedPreview({ source, extension }: { source: string; extension: string }) {
  const [delayed, setDelayed] = useState(source);
  useEffect(() => {
    const timer = window.setTimeout(() => setDelayed(source), 160);
    return () => window.clearTimeout(timer);
  }, [source]);
  const previewSnapshot = useMemo(
    () => new DocumentSession(workspacePath('draft.' + extension), delayed).snapshot(),
    [delayed, extension],
  );
  const [error, setError] = useState<unknown>();
  const { rendered, renderedCurrent } = usePreviewRender({
    previewSnapshot,
    workspace: undefined,
    citations: empty,
    allowRemoteResources: false,
    baseSource: undefined,
    reportError: setError,
  });
  const html = useMemo(() => safePreview(rendered?.html ?? ''), [rendered]);
  if (error && !renderedCurrent) return <p role="alert">This version could not be rendered.</p>;
  return <article className="shared-paper" dangerouslySetInnerHTML={{ __html: html }} />;
}
