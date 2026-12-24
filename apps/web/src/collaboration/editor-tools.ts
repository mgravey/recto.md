import type { EditorView } from '@codemirror/view';
import type { SourceRange } from '@recto/core';

export type Format = 'bold' | 'italic' | 'code' | 'heading' | 'bullet' | 'quote' | 'inline' | 'display';
export interface EditorTools {
  format(command: Format): void;
  undo(redo: boolean): void;
  find(): void;
  select(range: SourceRange, focus?: boolean): void;
}

const wrap = { bold: '**', italic: '*', code: '`', inline: '$' };
const linePrefix = { heading: '## ', bullet: '- ', quote: '> ' };

/** Insert only markup. Replacing the selected text would delete Yjs anchors and
 * turn someone else's words into a local edit. Keep the whole command undoable. */
export function formatSelection(view: EditorView, command: Format) {
  const { doc, selection } = view.state;
  const { from, to, empty } = selection.main;
  if (command === 'heading' || command === 'bullet' || command === 'quote') {
    const prefix = linePrefix[command];
    const starts = [];
    const last = doc.lineAt(empty ? to : to - 1).number;
    for (let i = doc.lineAt(from).number; i <= last; i++) starts.push(doc.line(i).from);
    const remove = starts.every((at) => doc.sliceString(at, at + prefix.length) === prefix);
    view.dispatch({
      changes: starts.map((at) => (remove ? { from: at, to: at + prefix.length } : { from: at, insert: prefix })),
      scrollIntoView: true,
      userEvent: 'input',
    });
  } else {
    let before: string, after: string;
    if (command === 'display') {
      before = (from === 0 || doc.sliceString(from - 1, from) === '\n' ? '' : '\n\n') + '$$\n';
      after = '\n$$' + (to === doc.length || doc.sliceString(to, to + 1) === '\n' ? '' : '\n\n');
    } else before = after = wrap[command];
    const remove =
      !empty &&
      from >= before.length &&
      doc.sliceString(from - before.length, from) === before &&
      doc.sliceString(to, to + after.length) === after;
    const shift = remove ? -before.length : before.length;
    const changes = remove
      ? [
          { from: from - before.length, to: from },
          { from: to, to: to + after.length },
        ]
      : empty
        ? [{ from, insert: before + after }]
        : [
            { from, insert: before },
            { from: to, insert: after },
          ];
    view.dispatch({
      changes,
      selection: { anchor: from + shift, head: to + shift },
      scrollIntoView: true,
      userEvent: 'input',
    });
  }
  view.focus();
}
