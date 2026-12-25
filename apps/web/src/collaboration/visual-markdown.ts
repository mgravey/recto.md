import { defaultKeymap } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { syntaxTree } from '@codemirror/language';
import type { Extension, Range } from '@codemirror/state';
import { Decoration, dropCursor, EditorView, keymap, ViewPlugin, WidgetType } from '@codemirror/view';
import { findFrontmatter } from '@recto/metadata';
import { mathLengthAt, renderMath } from '@recto/rendering';
import DOMPurify from 'dompurify';
import { mathAttributes, mathTags } from './shared-math.js';
import { approvedImages, imageDecoration } from './visual-images.js';
import { refreshChanges, trackedChanges } from './change-marks.js';
import type { DraftMark } from './draft-changes.js';

// Let the Markdown parser skip code spans, fences, escapes and link destinations.
// TeX punctuation inside a formula must never become Markdown emphasis or links.
const language = markdown({
  extensions: {
    defineNodes: ['Equation'],
    parseInline: [
      {
        name: 'Equation',
        parse(context, char, from) {
          if (char !== 36) return -1;
          const length = mathLengthAt(context.text, from - context.offset);
          return length ? context.addElement(context.elt('Equation', from, from + length)) : -1;
        },
      },
    ],
  },
});

class Equation extends WidgetType {
  constructor(
    readonly tex: string,
    readonly display: boolean,
  ) {
    super();
  }

  override eq(other: Equation) {
    return this.tex === other.tex && this.display === other.display;
  }

  toDOM(view: EditorView) {
    const span = view.dom.ownerDocument.createElement('span');
    span.className = this.display ? 'visual-equation display' : 'visual-equation';
    span.title = 'Edit equation';
    try {
      const fragment = DOMPurify.sanitize(renderMath(this.tex, this.display), {
        RETURN_DOM_FRAGMENT: true,
        ALLOWED_TAGS: mathTags,
        ALLOWED_ATTR: mathAttributes,
        ADD_FORBID_CONTENTS: ['annotation'],
        ALLOW_ARIA_ATTR: false,
        ALLOW_DATA_ATTR: false,
      });
      span.append(fragment);
    } catch {
      // Malformed input from a peer must never disable the rest of Visual.
      span.textContent = this.tex;
    }
    span.addEventListener('click', () => {
      if (view.state.readOnly) return;
      const anchor = view.posAtDOM(span) + (this.display ? 2 : 1);
      view.focus();
      view.dispatch({ selection: { anchor }, scrollIntoView: true });
    });
    return span;
  }
}

const bullet = new (class extends WidgetType {
  toDOM() {
    const marker = document.createElement('span');
    marker.className = 'visual-bullet';
    marker.textContent = '•';
    return marker;
  }
})();
const hidden = Decoration.replace({});
const dot = Decoration.replace({ widget: bullet });
const punctuation = Decoration.mark({ class: 'visual-syntax' });
const inline = {
  StrongEmphasis: Decoration.mark({ tagName: 'strong' }),
  Emphasis: Decoration.mark({ tagName: 'em' }),
  InlineCode: Decoration.mark({ tagName: 'code' }),
  Link: Decoration.mark({ class: 'visual-link' }),
};

// The marks are sorted and disjoint. A hidden link destination, for example,
// can be another writer's entire contribution. Reveal it during review.
function intersectsChange(marks: readonly DraftMark[], from: number, to: number) {
  let low = 0,
    high = marks.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (marks[mid]!.to <= from) low = mid + 1;
    else high = mid;
  }
  return low < marks.length && marks[low]!.from < to;
}

// Decoration offsets stay in the shared Markdown, including for peer selections.
// Only host-approved images can supply URLs. Never interpret document HTML.
function format(view: EditorView) {
  const { state, hasFocus } = view;
  const { doc, selection } = state;
  const changes = state.facet(trackedChanges)[0]?.marks;
  // CommonMark can mistake the end of YAML for a Setext heading underline.
  // Bound the lookahead even for an unterminated header in a large draft.
  const yamlEnd = doc.sliceString(0, 3) === '---' ? (findFrontmatter(doc.sliceString(0, 65536))?.to ?? 0) : 0;
  const decorations: Range<Decoration>[] = [];
  const collapsed: Range<Decoration>[] = [];
  function touches(from: number, to: number) {
    return (
      (hasFocus && selection.main.from <= to && selection.main.to >= from) ||
      (changes && intersectsChange(changes, from, to))
    );
  }
  function delimiter(from: number, to: number, replacement = hidden, reveal = touches(from, to)) {
    // Reveal the exact text before a caret or selection can modify it.
    if (reveal) {
      decorations.push(punctuation.range(from, to));
    } else if (to <= doc.lineAt(from).to) {
      collapsed.push(replacement.range(from, to));
    }
  }

  for (const range of view.visibleRanges) {
    function codeBlock(from: number, to: number) {
      const end = Math.min(range.to, to);
      for (let pos = Math.max(range.from, from); pos <= end;) {
        const line = doc.lineAt(pos);
        decorations.push(Decoration.line({ class: 'visual-code' }).range(line.from));
        pos = line.to + 1;
      }
    }
    if (yamlEnd) codeBlock(0, yamlEnd - 1);
    syntaxTree(state).iterate({
      ...range,
      enter(ref) {
        const { name, from, to } = ref;
        if (from < yamlEnd || from === to) return;
        if (name === 'Image') {
          const url = ref.node.getChild('URL');
          if (url && to <= doc.lineAt(from).to && to - from < 4096 && !touches(from, to)) {
            const image = imageDecoration(state, from, url.from, url.to);
            if (image) collapsed.push(image.range(from, to));
          }
          return false;
        }
        if (name === 'Equation') {
          // A ViewPlugin cannot replace line breaks. Render once and hide the
          // continuation text one line at a time, keeping source positions intact.
          if (to - from > 4096 || touches(from, to)) return;
          const display = doc.sliceString(from, from + 2) === '$$';
          const edge = display ? 2 : 1;
          const tex = doc.sliceString(from + edge, to - edge).trim();
          if (!tex) return;
          const widget = new Equation(tex, display);
          for (let pos = from; pos < to;) {
            const line = doc.lineAt(pos);
            const end = Math.min(line.to, to);
            if (end > pos) collapsed.push((pos === from ? Decoration.replace({ widget }) : hidden).range(pos, end));
            if (pos > from && pos === line.from && end === line.to) {
              decorations.push(Decoration.line({ class: 'visual-equation-gap' }).range(pos));
            }
            pos = line.to + 1;
          }
        } else if (name === 'StrongEmphasis' || name === 'Emphasis' || name === 'InlineCode') {
          decorations.push(inline[name].range(from, to));
        } else if (name === 'EmphasisMark' || (name === 'CodeMark' && ref.node.parent?.name === 'InlineCode')) {
          delimiter(from, to);
        } else if (name === 'Link') {
          const close = ref.node.getChildren('LinkMark')[1];
          // A bare [label] may be a citation. Keep unresolved syntax visible.
          if (close && close.from > from + 1 && close.to < to && doc.lineAt(close.from).to >= to) {
            decorations.push(inline.Link.range(from + 1, close.from));
            const reveal = touches(from, from + 1) || touches(close.from, to);
            delimiter(from, from + 1, hidden, reveal);
            delimiter(close.from, to, hidden, reveal);
          }
        } else if (name.startsWith('ATXHeading') || name.startsWith('SetextHeading')) {
          const line = doc.lineAt(from);
          decorations.push(Decoration.line({ class: 'visual-heading visual-h' + name.at(-1) }).range(line.from));
        } else if (name === 'HeaderMark' || name === 'QuoteMark') {
          const line = doc.lineAt(from);
          if (name === 'QuoteMark') decorations.push(Decoration.line({ class: 'visual-quote' }).range(line.from));
          const space = doc.sliceString(to, to + 1) === ' ';
          delimiter(from, space ? to + 1 : to);
        } else if (name === 'ListMark') {
          if (to - from === 1) delimiter(from, to, dot);
          else decorations.push(punctuation.range(from, to));
        } else if (name === 'FencedCode' || name === 'CodeBlock') {
          codeBlock(from, to);
        } else if (name === 'CodeMark' || name === 'CodeInfo' || name === 'HorizontalRule') {
          decorations.push(punctuation.range(from, to));
        }
      },
    });
  }
  return { marks: Decoration.set([...decorations, ...collapsed], true), atomic: Decoration.set(collapsed, true) };
}

const renderedMarkdown = ViewPlugin.define(
  (view) => ({
    ranges: format(view),
    update(update) {
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.selectionSet ||
        update.focusChanged ||
        update.state.facet(approvedImages) !== update.startState.facet(approvedImages) ||
        update.state.facet(trackedChanges) !== update.startState.facet(trackedChanges) ||
        update.transactions.some((tr) => tr.annotation(refreshChanges)) ||
        syntaxTree(update.state) !== syntaxTree(update.startState)
      )
        this.ranges = format(view);
    },
  }),
  {
    decorations: (plugin) => plugin.ranges.marks,
    provide: (plugin) => EditorView.atomicRanges.of((view) => view.plugin(plugin)?.ranges.atomic ?? Decoration.none),
  },
);

export const visualMarkdown: Extension = [keymap.of(defaultKeymap), dropCursor(), language, renderedMarkdown];
