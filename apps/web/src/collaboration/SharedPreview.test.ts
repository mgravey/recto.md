// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSelector, locateComments } from '@recto/comments';
import { workspacePath } from '@recto/core';
import { DocumentSession } from '@recto/document';
import { BasicDocumentEngine, type RenderCitation } from '@recto/rendering';
import { defaultSettings } from '@recto/settings';
import { element, mountUi } from '../../test/ui-test-utils.js';
import { ScrollStore } from '../hooks/scroll-store.js';
import { SharedPreview, safePreview } from './SharedPreview.js';

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperties(Range.prototype, {
    getClientRects: { configurable: true, value: () => [new DOMRect(5, 10, 40, 16)] },
    getBoundingClientRect: { configurable: true, value: () => new DOMRect(5, 10, 40, 16) },
  });
});
afterEach(() => {
  Reflect.deleteProperty(Range.prototype, 'getClientRects');
  Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
  Reflect.deleteProperty(document, 'caretPositionFromPoint');
  Reflect.deleteProperty(document, 'caretRangeFromPoint');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type Props = ComponentProps<typeof SharedPreview>;

async function mount(source: string, initial: Partial<Props> = {}, citations: readonly RenderCitation[] = []) {
  const snapshot = new DocumentSession(workspacePath('draft.qmd'), source.replaceAll('\r\n', '\n')).snapshot();
  const rendered = await new BasicDocumentEngine().render({ snapshot, dependencies: initial.images ?? [], citations });
  const callbacks = { onEdit: vi.fn(), onSelect: vi.fn(), onScroll: vi.fn(), onCommentActivate: vi.fn() };
  let props: Props = {
    rendered,
    renderedSnapshot: snapshot,
    current: true,
    images: [],
    settings: defaultSettings(),
    position: new ScrollStore().get(),
    search: '',
    regularExpression: false,
    ...callbacks,
    ...initial,
  };
  const ui = mountUi(createElement(SharedPreview, props));
  const preview = element(ui.host, '.preview');
  const shadow = preview.shadowRoot!;
  const article = () => element(shadow, 'article');
  const update = (patch: Partial<Props>) => {
    props = { ...props, ...patch };
    ui.render(createElement(SharedPreview, props));
  };
  return { preview, shadow, article, update, snapshot, rendered, ...callbacks };
}

function click(target: Element) {
  act(() => {
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
  });
}
function finishClick() {
  act(() => {
    vi.advanceTimersByTime(400);
  });
}
function select(range: Range) {
  // jsdom cannot install native selections in a shadow tree.
  const selection = window.getSelection()!;
  vi.spyOn(selection, 'rangeCount', 'get').mockReturnValue(1);
  vi.spyOn(selection, 'isCollapsed', 'get').mockReturnValue(false);
  vi.spyOn(selection, 'getRangeAt').mockReturnValue(range);
}

it('opens the clicked text in LF coordinates despite hidden front matter and inline markup', async () => {
  const source = '---\r\nformat: html\r\n---\r\n\r\n# Heading\r\n\r\nSee **inside** here.';
  const { shadow, onEdit, snapshot } = await mount(source);
  const strong = element(shadow, 'strong');
  Object.defineProperty(document, 'caretPositionFromPoint', {
    configurable: true,
    value: () => ({ offsetNode: strong.firstChild, offset: 3 }),
  });
  click(strong);
  finishClick();
  expect(onEdit).toHaveBeenCalledWith(snapshot.source.indexOf('inside') + 3);
  expect(shadow.querySelector('[contenteditable]')).toBeNull();
  expect(
    safePreview(
      '<p data-block-id="fake"><span data-block-id="fake" data-source-offset="9">text</span></p>',
      [],
      snapshot,
    ),
  ).toBe('<p><span>text</span></p>');
});

it('keeps an end-of-paragraph click before the source line break, including with legacy caret lookup', async () => {
  const { shadow, onEdit } = await mount('One.\n\nTwo.');
  const paragraph = element(shadow, 'p');
  const range = document.createRange();
  range.setStart(paragraph.firstChild!, 4);
  range.collapse(true);
  Object.defineProperty(document, 'caretRangeFromPoint', { configurable: true, value: () => range });
  click(paragraph);
  finishClick();
  expect(onEdit).toHaveBeenCalledWith(4);
});

it('ignores stale and locked previews including updates during the click delay', async () => {
  const { preview, shadow, onEdit, update } = await mount('A.\n\n$x$');
  const formula = element(shadow, 'math');
  const enter = () => preview.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }));
  click(formula);
  update({ current: false });
  finishClick();
  click(formula);
  enter();
  finishClick();
  expect(onEdit).not.toHaveBeenCalled();
  update({ current: true });
  enter();
  expect(onEdit).toHaveBeenCalledWith(0);
  click(formula);
  update({ onEdit: undefined });
  finishClick();
  enter();
  click(formula);
  finishClick();
  expect(onEdit).toHaveBeenCalledTimes(1);
});

it('renders inline and numbered block equations and navigates to the matching TeX', async () => {
  const source = '# Test\r\n\r\nSee $x^2$ here.\r\n\r\n$$\r\n\\frac{a}{b}\r\n$$ {#eq-fraction}';
  const { shadow, article, onEdit, snapshot } = await mount(source);
  expect(shadow.querySelectorAll('math')).toHaveLength(2);
  expect(shadow.querySelector('.math-display')?.textContent).toContain('(1)');
  expect(shadow.querySelector('annotation')).toBeNull();
  expect(article().textContent).not.toContain('\\frac');
  for (const selector of ['msup', 'math[display="block"] mfrac']) {
    click(element(shadow, selector));
    finishClick();
  }
  expect(onEdit.mock.calls).toEqual([[snapshot.source.indexOf('x^2')], [snapshot.source.indexOf('$$') + 2]]);
});

it('limits peer MathML to inert notation without links, styles or foreign markup', () => {
  const html = safePreview(
    '<math href="/private"><mi style="background:url(//peer)" onload="bad()">x</mi><mglyph src="/resource" />' +
      '<annotation-xml encoding="text/html"><img src="//peer"></annotation-xml></math>',
  );
  expect(html).toBe('<math><mi>x</mi></math>');
});

it('keeps formatting but removes active markup, attributes, and local as well as remote URLs', () => {
  expect(safePreview('<div class="comment-card active mr-hidden">Text</div>')).toBe('<div>Text</div>');
  const html = safePreview(
    '<p id="a" onclick="bad()" data-id="b" style="background:url(//x)"><strong>Title</strong><a href="/page">page</a></p><img src="//x"><video src="/project"></video><script>bad()</script><svg onload="bad()"></svg><iframe src="//x"></iframe>',
  );
  expect(html).toBe('<p><strong>Title</strong>page</p>');
});

it('shows citations and A4 pages in the standard viewer without fetching images or enabling workspace or DOI links', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const source =
    '# Shared\n\n![tracking](https://example.org/pixel)\n\n![secret](../plot.png)\n\n[link](https://example.org/) [other](here.md) [@test]';
  const { preview, shadow, article, rendered, update, onEdit } = await mount(
    source,
    {
      settings: { ...defaultSettings(), viewerA4: true, viewerA4Zoom: 120, viewerA4FontSize: 14 },
    },
    [{ key: 'test', title: 'Example title', author: 'Example', year: '1998', doi: '10.1234/abc' }],
  );
  expect(preview.classList.contains('paper')).toBe(true);
  expect(preview.style.getPropertyValue('--viewer-size')).toBe('14pt');
  expect(preview.style.getPropertyValue('--paper-zoom')).toBe('1.2');
  expect(shadow.querySelector('.paper-sheets')).not.toBeNull();
  expect(shadow.querySelector('h1')?.textContent).toContain('Shared');
  expect(article().textContent).toContain('Remote image blocked');
  expect(article().textContent).toContain('Image unavailable');
  expect(shadow.querySelector('.citation')?.textContent).toContain('1998');
  expect(article().querySelector('a, img, iframe, svg, [href], [src], [style], [data-doi-url]')).toBeNull();
  const id = rendered.outline![0]!.id;
  expect(shadow.getElementById(id)?.textContent).toContain('Shared');
  update({ search: 'Shared', anchorTarget: { id, request: 1 } });
  expect(shadow.querySelector('mark')?.textContent).toBe('Shared');
  expect(onEdit).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it('maps rendered selections to a comment range without switching panes or using stale text', async () => {
  const { shadow, onSelect, onEdit, update } = await mount('Intro\r\n\r\nFind this section.');
  const text = shadow.querySelectorAll('p')[1]!.firstChild!;
  const range = document.createRange();
  range.setStart(text, 5);
  range.setEnd(text, 9);
  select(range);
  click(text.parentElement!);
  finishClick();
  expect(onSelect).toHaveBeenCalledWith({ from: 12, to: 16 });
  expect(onEdit).not.toHaveBeenCalled();
  update({ current: false });
  click(text.parentElement!);
  finishClick();
  expect(onSelect).toHaveBeenCalledTimes(1);
});

it('activates the standard rendered comment cards and places cursor comments without opening Visual', async () => {
  const source = 'Look at this point.';
  const comments = locateComments(source, [
    {
      id: 'shared',
      selector: createSelector(source, { from: 0, to: 4 }),
      status: 'open',
      createdAt: 'now',
      updatedAt: 'now',
      messages: [{ id: 'one', author: { actorId: 'b', displayName: 'Ben' }, body: 'Check this', createdAt: 'now' }],
    },
  ]);
  const { shadow, onSelect, onEdit, onCommentActivate, update } = await mount(source, {
    comments,
    commenting: true,
    activeCommentId: 'shared',
  });
  click(element(shadow, '.comment-card.active'));
  expect(onCommentActivate).toHaveBeenCalledExactlyOnceWith('shared');
  const p = element(shadow, 'p');
  Object.defineProperty(document, 'caretPositionFromPoint', {
    configurable: true,
    value: () => ({ offsetNode: p.firstChild, offset: 8 }),
  });
  click(p);
  finishClick();
  expect(onSelect).toHaveBeenCalledExactlyOnceWith({ from: 8, to: 8 });
  expect(onEdit).not.toHaveBeenCalled();
  update({ privateThreadIds: new Set(['shared']) });
  expect(element(shadow, '.comment-card').textContent).toContain('Private · Ben');
  update({ search: 'point' });
  expect(element(shadow, '.comment-card').getAttribute('aria-label')).toBe('Open private comment by Ben');
});

it('keeps only approved image URLs in Rendered, including after images arrive or disappear', async () => {
  const images = [
    { path: '../images/graph.png', content: '', objectUrl: 'blob:approved' },
    { path: 'image 2.png', content: '', objectUrl: 'blob:two' },
    { path: 'untrusted.png', content: '', objectUrl: 'https://example.com/image' },
  ];
  const source = [
    '![Approved](../images/graph.png)',
    '![Caption](<image 2.png>)',
    '![Unknown](../images/hidden.png) ![Data](data:image/png;base64,AAAA)',
    '![Peer](blob:unapproved) ![](https://example.com/image.jpg)',
  ].join('\n\n');
  const { shadow, update } = await mount(source, { images });
  update({ images: [] });
  expect(shadow.querySelector('img')).toBeNull();
  update({ images });
  expect([...shadow.querySelectorAll('img')].map((img) => img.src)).toEqual(['blob:approved', 'blob:two']);
  expect(shadow.querySelector('[data-image-source], [srcset]')).toBeNull();
  update({ images: [] });
  expect(shadow.querySelector('img')).toBeNull();
});
