import { Annotation, type Extension, type Range } from '@codemirror/state';
import { Decoration, ViewPlugin, WidgetType, type EditorView } from '@codemirror/view';
import type { SharedDraft } from './draft.js';
import './comment-marks.css';

const refresh = Annotation.define<true>();

class CommentPoint extends WidgetType {
  constructor(readonly title: string) {
    super();
  }

  override eq(other: CommentPoint) {
    return this.title === other.title;
  }

  toDOM(view: EditorView) {
    const pin = view.dom.ownerDocument.createElement('span');
    pin.className = 'cm-commentPoint';
    pin.title = this.title;
    pin.setAttribute('role', 'img');
    pin.setAttribute('aria-label', this.title);
    return pin;
  }

  override ignoreEvent() {
    return false;
  }
}

// The room bounds the total number of messages. CodeMirror clips the marks to
// its viewport, so scrolling never needs to resolve Yjs positions again.
function decorations(draft: SharedDraft) {
  const ranges: Range<Decoration>[] = [];
  for (const thread of draft.getSnapshot().comments) {
    const range = draft.commentRange(thread.id);
    const first = thread.messages[0];
    if (!range || !first) continue;
    const { from, to } = range;
    const body = first.body.replace(/\s+/gu, ' ');
    const excerpt = body.length > 120 ? body.slice(0, 120).replace(/[\uD800-\uDBFF]$/, '') + '…' : body;
    const title = 'Comment by ' + first.author + ' · ' + excerpt;
    if (from === to) {
      ranges.push(Decoration.widget({ widget: new CommentPoint(title), side: -1 }).range(from));
    } else {
      ranges.push(
        Decoration.mark({ class: 'cm-commentRange', attributes: { title, 'aria-description': title } }).range(from, to),
      );
    }
  }
  return Decoration.set(ranges, true);
}

export function commentMarks(draft: SharedDraft): Extension {
  return ViewPlugin.define(
    (view) => {
      let { comments } = draft.getSnapshot();
      let pending = false;
      // Either editor can be inside its own Yjs transaction. Resolve anchors
      // once both panes have received the edit, including detached passages.
      const schedule = () => {
        if (pending) return;
        pending = true;
        queueMicrotask(() => {
          if (!pending) return;
          pending = false;
          view.dispatch({ annotations: refresh.of(true) });
        });
      };
      const unsubscribe = draft.subscribe(() => {
        const next = draft.getSnapshot().comments;
        if (comments === next) return;
        comments = next;
        schedule();
      });
      return {
        marks: decorations(draft),
        update(update) {
          if (update.docChanged) {
            this.marks = this.marks.map(update.changes);
            if (comments.length) schedule();
          } else if (update.transactions.some((tr) => tr.annotation(refresh))) {
            this.marks = decorations(draft);
          }
        },
        destroy() {
          pending = false;
          unsubscribe();
        },
      };
    },
    { decorations: (plugin) => plugin.marks },
  );
}
