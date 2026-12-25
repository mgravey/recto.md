import type { EditorView } from '@codemirror/view';
import type { SourceRange } from '@recto/core';

export interface EditorTools {
  select(range: SourceRange, focus?: boolean): void;
}

// Insert only markup so that other writers' text and comment anchors survive.
export function toggleEmphasis(view: EditorView, marker: '*' | '**') {
  const { doc, selection } = view.state;
  const { from, to, empty } = selection.main;
  const remove =
    !empty &&
    from >= marker.length &&
    doc.sliceString(from - marker.length, from) === marker &&
    doc.sliceString(to, to + marker.length) === marker;
  const shift = remove ? -marker.length : marker.length;
  view.dispatch({
    changes: remove
      ? [
          { from: from - marker.length, to: from },
          { from: to, to: to + marker.length },
        ]
      : empty
        ? [{ from, insert: marker + marker }]
        : [
            { from, insert: marker },
            { from: to, insert: marker },
          ],
    selection: { anchor: from + shift, head: to + shift },
    scrollIntoView: true,
    userEvent: 'input',
  });
}
