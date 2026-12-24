// @vitest-environment jsdom
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { visualMarkdown } from './visual-markdown.js';

let view: EditorView;

function show(doc: string) {
  view = new EditorView({
    parent: document.body,
    doc,
    extensions: [visualMarkdown, EditorView.lineWrapping],
  });
  return view.contentDOM;
}

afterEach(() => {
  view.destroy();
  vi.restoreAllMocks();
});

describe('shared visual Markdown', () => {
  it('renders structured text without changing the source or creating resource elements', () => {
    const source = [
      '# Title',
      '',
      '**Bold** and *italic* with `inline`.',
      '',
      '> Quoted',
      '',
      '- [Caption](https://example.com)',
      '',
      '![Do not fetch](https://example.com/picture.png)',
      '',
      '<iframe src="https://example.com"></iframe>',
      '',
      '```{r}',
      'print(1)',
      '```',
    ].join('\n');
    const doc = show(source);
    expect(doc.querySelector('.visual-h1')?.textContent).toBe('Title');
    expect(doc.querySelector('strong')?.textContent).toBe('Bold');
    expect(doc.querySelector('em')?.textContent).toBe('italic');
    expect(doc.querySelector('code')?.textContent).toBe('inline');
    expect(doc.querySelector('.visual-quote')?.textContent).toBe('Quoted');
    expect(doc.querySelector('.visual-bullet')?.textContent).toBe('•');
    expect(doc.querySelector('.visual-link')?.textContent).toBe('Caption');
    expect(doc.querySelectorAll('.visual-code')).toHaveLength(3);
    expect(doc.querySelector('a, iframe, [src], [srcset], [href]')).toBeNull();
    expect(view.state.doc.toString()).toBe(source);
  });

  it('recomputes marks on edits and reveals delimiters for focused navigation and deletion', () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const doc = show('**Good** day');
    view.focus();
    view.dispatch({ selection: { anchor: 4 } });
    expect(doc.textContent).toBe('Good day');
    view.dispatch({ changes: { from: 4, insert: 'o' }, selection: { anchor: 5 } });
    expect(doc.textContent).toBe('Goood day');
    expect(view.state.doc.toString()).toBe('**Goood** day');
    view.dispatch({ selection: { anchor: 9 } });
    expect(doc.textContent).toContain('** day');
    view.dispatch({ changes: { from: 8, to: 9 } });
    expect(doc.querySelector('strong')).toBeNull();
    expect(view.state.doc.toString()).toBe('**Goood* day');
  });

  it('keeps citations, malformed links and unresolved shortcuts visible and editable', () => {
    const source = '[@key] and [label] and [missing](target';
    const doc = show(source);
    expect(doc.textContent).toBe(source);
    view.dispatch({ changes: { from: source.length, insert: ')' } });
    expect(doc.textContent).toBe('[@key] and [label] and missing');
  });

  it('distinguishes YAML metadata from a heading and keeps its delimiters intact', () => {
    const doc = show('---\ntitle: **Report**\n---\n\n## Summary');
    expect(doc.querySelectorAll('.visual-code')).toHaveLength(3);
    expect(doc.querySelector('strong')).toBeNull();
    expect(doc.querySelectorAll('.visual-heading')).toHaveLength(1);
    expect(doc.querySelector('.visual-heading')?.textContent).toBe('Summary');
    expect(doc.textContent).toContain('---title: **Report**---');
  });

  it('exposes an entire link when editing its destination and collapses it after moving away', () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const source = '[Example](https://example.com) next';
    const doc = show(source);
    expect(doc.textContent).toBe('Example next');
    view.focus();
    view.dispatch({ selection: { anchor: 12 } });
    expect(doc.textContent).toBe(source);
    view.dispatch({ selection: { anchor: source.length } });
    expect(doc.textContent).toBe('Example next');
  });
});

it('renders inline and multiline equations and opens the correct TeX for editing', () => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  const source = 'Compare $a^2$ to $b_i$ here.\n\n$$\n\\frac{x}{y}\n$$ {#eq-test}\n\nLast.';
  const doc = show(source);
  expect(doc.querySelectorAll('math')).toHaveLength(3);
  expect(doc.querySelector('.display math mfrac')?.textContent).toBe('xy');
  expect(doc.querySelector('annotation')).toBeNull();
  expect(view.state.doc.toString()).toBe(source);
  doc.querySelectorAll<HTMLElement>('.visual-equation')[1]!.click();
  expect(view.state.selection.main.head).toBe(source.indexOf('b_i'));
  expect(doc.textContent).toContain('$b_i$');
  expect(doc.querySelectorAll('math')).toHaveLength(2);
  doc.querySelector<HTMLElement>('.visual-equation.display')!.click();
  expect(view.state.selection.main.head).toBe(source.indexOf('$$') + 2);
  expect(doc.textContent).toContain('$$\\frac{x}{y}$$');
  const x = source.indexOf('{x}') + 1;
  view.dispatch({ changes: { from: x, to: x + 1, insert: '2' }, selection: { anchor: source.length } });
  expect(doc.querySelector('.display math mfrac')?.textContent).toBe('2y');
  expect(view.state.doc.toString()).toBe(source.replace('{x}', '{2}'));
});

it('leaves dollars in YAML, code, escaped syntax, currency and link destinations alone', () => {
  const doc = show(
    [
      '---',
      'title: "$title$"',
      '---',
      '',
      'Pay $10 or $20. Text \\$x$ and `$example$` or [link](/$file$).',
      '',
      '```',
      '$$x$$',
      '```',
      '',
      'Plain $y_1$ and $$z^2$$.',
    ].join('\n'),
  );
  expect(doc.querySelectorAll('math')).toHaveLength(2);
  expect(doc.querySelector('msub')?.textContent).toBe('y1');
  expect(doc.querySelector('msup')?.textContent).toBe('z2');
});

it('never creates resources, links or user styles from peer math', () => {
  const source = '$\\href{https://peer}{link}$ $\\includegraphics{/image}$ $\\htmlStyle{color:red}{X}$ $\\bad{$';
  const doc = show(source);
  expect(doc.querySelectorAll('.visual-equation')).toHaveLength(4);
  expect(doc.querySelector('.visual-equation img, a, svg, [src], [href], .visual-equation [style]')).toBeNull();
  expect(view.state.doc.toString()).toBe(source);
});
