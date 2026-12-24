// @vitest-environment jsdom
import { markdown } from '@codemirror/lang-markdown';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { visualMarkdown } from './visual-markdown.js';

let view: EditorView;

function show(doc: string) {
  view = new EditorView({
    parent: document.body,
    doc,
    extensions: [visualMarkdown, markdown(), EditorView.lineWrapping],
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
