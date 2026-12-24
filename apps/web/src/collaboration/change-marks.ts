import { Annotation, Facet, type Extension, type Range } from '@codemirror/state';
import { Decoration, ViewPlugin, WidgetType, type EditorView } from '@codemirror/view';
import type { DraftChanges } from './draft-changes.js';
import { writer, validSlot } from './draft-presence.js';
import './change-marks.css';

type TrackedDraft = { changes: Pick<DraftChanges, 'marks' | 'subscribe'> };
export const refreshChanges = Annotation.define<true>();
export const trackedChanges = Facet.define<TrackedDraft['changes']>();

class Deletion extends WidgetType {
  constructor(
    readonly name: string,
    readonly text: string,
  ) {
    super();
  }

  override eq(other: Deletion) {
    return this.name === other.name && this.text === other.text;
  }

  toDOM(view: EditorView) {
    const deleted = view.dom.ownerDocument.createElement('del');
    deleted.className = 'cm-writerDeletion';
    deleted.title = 'Deleted by ' + this.name;
    deleted.setAttribute('aria-label', deleted.title + ', ' + this.text);
    deleted.textContent = this.text;
    return deleted;
  }
}

// Never put an unbounded deletion into the DOM, even in a tooltip.
function excerpt(text: string) {
  const part = text
    .slice(0, 96)
    .replace(/[\uD800-\uDBFF]$/, '')
    .replaceAll('\n', ' ↵ ');
  return text.length > 96 ? part + '…' : part;
}

function visibleChanges(view: EditorView, draft: TrackedDraft) {
  const ranges: Range<Decoration>[] = [];
  const marks = draft.changes.marks;
  // An empty document has no visible text ranges but can still have deletions.
  for (const range of view.state.doc.length ? view.visibleRanges : [view.viewport]) {
    for (const mark of marks) {
      if (mark.from > range.to) break;
      if (mark.to < range.from) continue;
      const { author } = mark;
      const name = author === 'unknown' ? 'Other writers' : author.name;
      if (mark.deleted !== undefined) {
        const widget = new Deletion(name, excerpt(mark.deleted));
        ranges.push(Decoration.widget({ widget, side: -1 }).range(mark.from));
      } else {
        const from = Math.max(mark.from, range.from);
        const to = Math.min(mark.to, range.to);
        if (from >= to) continue;
        // Only local roster colors may enter an inline style.
        const color = author !== 'unknown' && validSlot(author.id) ? writer(author.id, name).color : 'var(--accent)';
        const title = 'Added by ' + name;
        const insertion = Decoration.mark({
          tagName: 'ins',
          class: 'cm-writerInsertion',
          attributes: { title, 'aria-description': title, style: '--writer-color: ' + color },
        });
        ranges.push(insertion.range(from, to));
      }
    }
  }
  return Decoration.set(ranges, true);
}

export function changeMarks(draft: TrackedDraft): Extension {
  return ViewPlugin.define(
    (view) => {
      let pending = false;
      // Y.Text observers can run inside either editor's dispatch. Let both
      // panes finish applying the change before reading the new coordinates.
      const unsubscribe = draft.changes.subscribe(() => {
        if (pending) return;
        pending = true;
        queueMicrotask(() => {
          if (!pending) return;
          pending = false;
          view.dispatch({ annotations: refreshChanges.of(true) });
        });
      });
      return {
        marks: visibleChanges(view, draft),
        update(update) {
          if (update.docChanged) this.marks = this.marks.map(update.changes);
          else if (update.viewportChanged || update.transactions.some((tr) => tr.annotation(refreshChanges))) {
            this.marks = visibleChanges(view, draft);
          }
        },
        destroy() {
          pending = false;
          unsubscribe();
        },
      };
    },
    { decorations: (plugin) => plugin.marks, provide: () => trackedChanges.of(draft.changes) },
  );
}
