// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { act, createElement, type ComponentProps } from 'react';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import * as Y from 'yjs';
import { createSelector, locateComments } from '@recto/comments';
import { workspacePath } from '@recto/core';
import { DocumentSession } from '@recto/document';
import { BasicDocumentEngine, type RenderCitation } from '@recto/rendering';
import { defaultSettings } from '@recto/settings';
import { element, mountUi } from '../../test/ui-test-utils.js';
import { ScrollStore } from '../hooks/scroll-store.js';
import { PairedPointerStore } from '../hooks/pointer-store.js';
import { SharedDraft } from './draft.js';
import { cursor, updatePresence, updateRoster, writer } from './draft-presence.js';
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
  const callbacks = { onSelect: vi.fn(), onScroll: vi.fn(), onCommentActivate: vi.fn() };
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

function liveDraft(source: string) {
  vi.stubGlobal('crypto', webcrypto);
  const draft = new SharedDraft({ alias: 'A', host: { source, path: 'doc.md', workspaceId: 'w' } });
  onTestFinished(() => draft.dispose());
  return draft;
}

it('broadcasts drag selections and finalized ranges from Rendered without requiring Source focus or mouse sharing', async () => {
  const source = 'One\r\n\r\nTwo **words**.';
  const draft = liveDraft(source);
  const pointerStore = new PairedPointerStore();
  const { shadow, update } = await mount(source, { draft, pointerStore, pointers: false });
  const state = () => cursor(0, draft.awareness.getLocalState());
  const offset = (value: Y.RelativePosition) => Y.createAbsolutePositionFromRelativePosition(value, draft.doc)?.index;
  expect(state().anchor).toBeUndefined();
  pointerStore.setSelection({ origin: 'preview', range: { from: 5, to: 7 } });
  expect([offset(state().anchor), offset(state().head)]).toEqual([5, 7]);
  const word = element(shadow, 'strong');
  const range = document.createRange();
  range.setStart(word.firstChild!, 0);
  range.setEnd(word.firstChild!, 5);
  select(range);
  click(word);
  finishClick();
  expect([offset(state().anchor), offset(state().head)]).toEqual([11, 16]);
  expect(state().pointer).toBeFalsy();
  const previous = state();
  update({ current: false });
  pointerStore.setSelection({ origin: 'preview', range: { from: 0, to: 1 } });
  expect(state()).toEqual(previous);
});

it('replaces a previous highlight with a caret when Chromium collapses the range after click', async () => {
  const source = 'One paragraph.';
  const draft = liveDraft(source);
  const { shadow, onSelect } = await mount(source, { draft });
  const paragraph = element(shadow, 'p');
  Object.defineProperty(document, 'caretPositionFromPoint', {
    configurable: true,
    value: () => ({ offsetNode: paragraph.firstChild, offset: 7 }),
  });
  const range = document.createRange();
  range.setStart(paragraph.firstChild!, 4);
  range.setEnd(paragraph.firstChild!, 13);
  select(range);
  click(paragraph);
  finishClick();
  expect(onSelect).toHaveBeenLastCalledWith({ from: 4, to: 13 });
  const options = { bubbles: true, composed: true, cancelable: true };
  act(() => {
    paragraph.dispatchEvent(new PointerEvent('pointerdown', options));
    paragraph.dispatchEvent(new PointerEvent('pointerup', options));
    expect(paragraph.dispatchEvent(new MouseEvent('click', { ...options, detail: 1 }))).toBe(true);
    vi.spyOn(window.getSelection()!, 'isCollapsed', 'get').mockReturnValue(true);
  });
  finishClick();
  expect(onSelect).toHaveBeenLastCalledWith({ from: 7, to: 7 });
  const { anchor, head } = cursor(0, draft.awareness.getLocalState());
  expect(Y.createAbsolutePositionFromRelativePosition(anchor, draft.doc)?.index).toBe(7);
  expect(Y.compareRelativePositions(anchor, head)).toBe(true);
});

it('draws peer selections and named arrows outside the article, even with Source hidden, and cleans up on departure', async () => {
  const source = 'Hello **world**.';
  const draft = liveDraft(source);
  const { shadow, update, article } = await mount(source, {
    draft,
    settings: { ...defaultSettings(), sourceHidden: true },
  });
  const at = (index: number) => Y.createRelativePositionFromTypeIndex(draft.text, index);
  const remote = (x: number) =>
    updatePresence(draft.awareness, writer(1, '<b>Ben</b>'), {
      anchor: at(13),
      head: at(8),
      pointer: at(9),
      pointerDetail: { kind: 'text', x, y: 0.25 },
    });
  remote(0.25);
  vi.advanceTimersByTime(50);
  expect(element(shadow, '.writer-selection').style.width).toBe('40px');
  expect(element(shadow, '.writer-caret').style.height).toBe('16px');
  expect(element(shadow, '.cm-writerPointers bdi').textContent).toBe('<b>Ben</b>');
  expect(article().textContent).not.toContain('Ben');
  const marker = element(shadow, '.cm-writerPointers > div');
  expect(marker.style.transform).toBe('translate(9px, 22px)');
  remote(0.5);
  vi.advanceTimersByTime(50);
  expect(marker.style.transform).toBe('translate(13px, 22px)');
  update({ pointers: false });
  vi.advanceTimersByTime(50);
  expect(shadow.querySelector('.cm-writerPointers bdi')).toBeNull();
  expect(shadow.querySelector('.writer-selection')).toBeTruthy();
  updateRoster(draft.awareness, 0, [writer(0, 'A')]);
  vi.advanceTimersByTime(50);
  expect(shadow.querySelector('.writer-caret, .writer-selection')).toBeNull();
  update({ draft: undefined });
  expect(shadow.querySelector('.writer-presence')).toBeNull();
});

it('keeps resting arrows and highlights through an edit and maps subsequent motion to the fresh render', async () => {
  const source = 'One paragraph.';
  const draft = liveDraft(source);
  const { preview, shadow, update, snapshot } = await mount(source, { draft });
  const line = () => element(shadow, 'p');
  Object.defineProperty(shadow, 'elementFromPoint', { value: line });
  const caret = vi.fn(() => ({ offsetNode: line().firstChild, offset: 4 }));
  Object.defineProperty(document, 'caretPositionFromPoint', { configurable: true, value: caret });
  const move = () => {
    preview.dispatchEvent(new PointerEvent('pointermove', { clientX: 5, clientY: 18 }));
    vi.advanceTimersByTime(50);
  };
  const local = () => draft.awareness.getLocalState()?.pointer;
  const index = () => Y.createAbsolutePositionFromRelativePosition(local(), draft.doc)?.index;
  const at = (offset: number) => Y.createRelativePositionFromTypeIndex(draft.text, offset);
  updatePresence(draft.awareness, writer(1, 'Ben'), { anchor: at(4), head: at(13), pointer: at(6) });
  move();
  const point = local();
  const arrow = element(shadow, '.cm-writerPointers > div');
  const highlight = element(shadow, '.writer-selection');
  expect(index()).toBe(4);
  const sent = vi.fn();
  draft.awareness.on('update', sent);
  draft.text.insert(0, 'New ');
  update({ current: false });
  vi.advanceTimersByTime(250);
  expect(local()).toBe(point);
  expect(index()).toBe(8);
  expect(element(shadow, '.cm-writerPointers > div')).toBe(arrow);
  expect(element(shadow, '.writer-selection')).toBe(highlight);
  const renderedSnapshot = new DocumentSession(snapshot.path, draft.text.toString()).snapshot();
  const rendered = await new BasicDocumentEngine().render({ snapshot: renderedSnapshot, dependencies: [] });
  update({ current: true, renderedSnapshot, rendered });
  vi.advanceTimersByTime(50);
  expect(sent).not.toHaveBeenCalled();
  expect(local()).toBe(point);
  expect(element(shadow, '.cm-writerPointers > div')).toBe(arrow);
  expect(element(shadow, '.writer-selection')).toBeTruthy();

  update({ current: false });
  caret.mockClear();
  move();
  expect(caret).not.toHaveBeenCalled();
  expect(local()).toBe(point);
  update({ current: true });
  expect(index()).toBe(4);
  expect(sent).toHaveBeenCalledTimes(1);
  update({ current: false });
  updatePresence(draft.awareness, writer(1, 'Ben'), {});
  vi.advanceTimersByTime(3000);
  expect(local()).toBeNull();
  expect(shadow.querySelector('.writer-caret, .writer-selection, .cm-writerPointers bdi')).toBeNull();
});

it('projects pointers onto approved images at the reader’s own size and clears them over private content', async () => {
  const source = '![Shared](plot.png)\n\n![Private](note.png)';
  const draft = liveDraft(source);
  const images = [
    { path: 'plot.png', content: '', objectUrl: 'blob:shared' },
    { path: 'note.png', content: '', objectUrl: 'blob:private' },
  ];
  const { preview, shadow, update } = await mount(source, { draft, images, sharedImages: images.slice(0, 1) });
  const image = element(shadow, 'img[alt=Shared]');
  const hit = vi.fn(() => image);
  Object.defineProperty(shadow, 'elementFromPoint', { value: hit });
  const box = vi.spyOn(image, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 200, 100));
  const move = () => {
    preview.dispatchEvent(new PointerEvent('pointermove', { clientX: 60, clientY: 100 }));
    vi.advanceTimersByTime(50);
  };
  move();
  const message = cursor(0, draft.awareness.getLocalState());
  expect(message.pointerDetail).toEqual({ kind: 'image', x: 0.25, y: 0.8 });
  box.mockReturnValue(new DOMRect(30, 40, 100, 50));
  updatePresence(draft.awareness, writer(1, 'Guest'), message);
  vi.advanceTimersByTime(50);
  expect(element(shadow, '.cm-writerPointers > div').style.transform).toBe('translate(55px, 80px)');
  update({ current: false });
  move();
  expect(hit).toHaveBeenCalledOnce();
  update({ current: true, sharedImages: [] });
  vi.advanceTimersByTime(50);
  expect(draft.awareness.getLocalState()).toMatchObject({ pointer: null, pointerDetail: null });
  expect(shadow.querySelector('.cm-writerPointers > div')).toBeNull();
  update({ sharedImages: images.slice(0, 1) });
  box.mockReturnValue(new DOMRect(10, 20, 200, 100));
  move();
  expect(draft.awareness.getLocalState()?.pointer).toBeTruthy();
  hit.mockReturnValue(element(shadow, 'img[alt=Private]'));
  move();
  expect(draft.awareness.getLocalState()?.pointer).toBeNull();
  hit.mockReturnValue(preview);
  move();
  expect(draft.awareness.getLocalState()?.pointer).toBeNull();
});

it('places the caret in Rendered in LF coordinates despite hidden front matter and inline markup', async () => {
  const source = '---\r\nformat: html\r\n---\r\n\r\n# Heading\r\n\r\nSee **inside** here.';
  const { shadow, onSelect, snapshot } = await mount(source);
  const strong = element(shadow, 'strong');
  Object.defineProperty(document, 'caretPositionFromPoint', {
    configurable: true,
    value: () => ({ offsetNode: strong.firstChild, offset: 3 }),
  });
  click(strong);
  finishClick();
  const from = snapshot.source.indexOf('inside') + 3;
  expect(onSelect).toHaveBeenCalledWith({ from, to: from });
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
  const { shadow, onSelect } = await mount('One.\n\nTwo.');
  const paragraph = element(shadow, 'p');
  const range = document.createRange();
  range.setStart(paragraph.firstChild!, 4);
  range.collapse(true);
  Object.defineProperty(document, 'caretRangeFromPoint', { configurable: true, value: () => range });
  click(paragraph);
  finishClick();
  expect(onSelect).toHaveBeenCalledWith({ from: 4, to: 4 });
});

it('ignores stale previews including updates during the click delay and has no implicit edit action', async () => {
  const { preview, shadow, onSelect, update } = await mount('A.\n\n$x$');
  const formula = element(shadow, 'math');
  click(formula);
  update({ current: false });
  finishClick();
  click(formula);
  finishClick();
  expect(onSelect).not.toHaveBeenCalled();
  update({ current: true });
  expect(preview.hasAttribute('title')).toBe(false);
  expect(preview.hasAttribute('tabindex')).toBe(false);
  preview.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }));
  expect(onSelect).not.toHaveBeenCalled();
});

it('renders inline and numbered block equations and navigates to the matching TeX', async () => {
  const source = '# Test\r\n\r\nSee $x^2$ here.\r\n\r\n$$\r\n\\frac{a}{b}\r\n$$ {#eq-fraction}';
  const { shadow, article, onSelect, snapshot } = await mount(source);
  expect(shadow.querySelectorAll('math')).toHaveLength(2);
  expect(shadow.querySelector('.math-display')?.textContent).toContain('(1)');
  expect(shadow.querySelector('annotation')).toBeNull();
  expect(article().textContent).not.toContain('\\frac');
  for (const selector of ['msup', 'math[display="block"] mfrac']) {
    click(element(shadow, selector));
    finishClick();
  }
  const inline = snapshot.source.indexOf('x^2');
  const display = snapshot.source.indexOf('$$') + 2;
  expect(onSelect.mock.calls).toEqual([[{ from: inline, to: inline }], [{ from: display, to: display }]]);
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
  const { preview, shadow, article, rendered, update, onSelect } = await mount(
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
  expect(onSelect).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it('maps rendered selections to a comment range without switching panes or using stale text', async () => {
  const { shadow, onSelect, update } = await mount('Intro\r\n\r\nFind this section.');
  const text = shadow.querySelectorAll('p')[1]!.firstChild!;
  const range = document.createRange();
  range.setStart(text, 5);
  range.setEnd(text, 9);
  select(range);
  click(text.parentElement!);
  finishClick();
  expect(onSelect).toHaveBeenCalledWith({ from: 12, to: 16 });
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
  const { shadow, onSelect, onCommentActivate, update } = await mount(source, {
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

it('points at each fraction token independently of the local equation size', async () => {
  const source = '$$\\frac{7}{7}$$';
  vi.stubGlobal('crypto', webcrypto);
  const draft = new SharedDraft({
    alias: 'A',
    host: { source, path: 'doc.md', workspaceId: 'demo' },
    precisePointers: true,
    memoryOnly: true,
  });
  onTestFinished(() => draft.dispose());
  const { preview, shadow } = await mount(source, { draft });
  const [top, bottom] = shadow.querySelectorAll('mn');
  const hit = vi.fn(() => top);
  Object.defineProperty(shadow, 'elementFromPoint', { value: hit });
  vi.spyOn(top!, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 20, 20));
  const rect = vi.spyOn(bottom!, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 40, 20, 20));
  function point(y: number) {
    preview.dispatchEvent(new PointerEvent('pointermove', { clientX: 20, clientY: y }));
    vi.advanceTimersByTime(60);
    return cursor(0, draft.awareness.getLocalState());
  }
  expect(point(20).pointerDetail).toEqual({ kind: 'math', part: 1, x: 0.5, y: 0.5 });
  hit.mockReturnValue(bottom);
  const message = point(50);
  expect(message.pointerDetail).toEqual({ kind: 'math', part: 2, x: 0.5, y: 0.5 });
  rect.mockReturnValue(new DOMRect(80, 60, 30, 40));
  updatePresence(draft.awareness, writer(1, 'B'), message, true);
  vi.advanceTimersByTime(50);
  expect(element(shadow, '.cm-writerPointers > div').style.transform).toBe('translate(95px, 80px)');
  expect(updatePresence(draft.awareness, writer(1, 'B'), message).pointerDetail).toBeNull();
  for (const part of [-1, 0.5, 4097, Infinity, '2']) {
    expect(
      updatePresence(
        draft.awareness,
        writer(1, 'B'),
        { ...message, pointerDetail: { ...message.pointerDetail, part } },
        true,
      ).pointerDetail,
    ).toBeNull();
  }
});

it('holds the last demo arrow on layout misses, but clears over a private image or on departure', async () => {
  const source = 'One paragraph.\n\n![Private](note.png)';
  vi.stubGlobal('crypto', webcrypto);
  const draft = new SharedDraft({
    alias: 'A',
    host: { source, path: 'doc.md', workspaceId: 'demo' },
    precisePointers: true,
    memoryOnly: true,
  });
  onTestFinished(() => draft.dispose());
  const { preview, shadow, article } = await mount(source, {
    draft,
    images: [{ path: 'note.png', content: '', objectUrl: 'blob:private' }],
    sharedImages: [],
  });
  const paragraph = element(shadow, 'p');
  const hit = vi.fn(() => paragraph);
  Object.defineProperty(shadow, 'elementFromPoint', { value: hit });
  Object.defineProperty(document, 'caretPositionFromPoint', {
    configurable: true,
    value: () => ({ offsetNode: paragraph.firstChild, offset: 2 }),
  });
  const sample = () => {
    preview.dispatchEvent(new PointerEvent('pointermove', { clientX: 5, clientY: 18 }));
    vi.advanceTimersByTime(60);
    return draft.awareness.getLocalState()?.pointer;
  };
  const last = sample();
  expect(last).toBeTruthy();
  hit.mockReturnValue(article());
  expect(sample()).toBe(last);
  hit.mockReturnValue(element(shadow, 'img'));
  expect(sample()).toBeNull();
  const remote = (pointerDetail: unknown) => {
    updatePresence(draft.awareness, writer(1, 'B'), { pointer: last, pointerDetail }, true);
    vi.advanceTimersByTime(50);
  };
  remote({ kind: 'text', x: 0, y: 0 });
  const marker = element(shadow, '.cm-writerPointers > div');
  const initial = marker.style.transform;
  remote({ kind: 'math', part: 1, x: 0.5, y: 0.5 });
  expect(element(shadow, '.cm-writerPointers > div')).toBe(marker);
  expect(marker.style.transform).toBe(initial);
  remote({ kind: 'text', x: 1, y: 0 });
  expect(marker.style.transform).not.toBe(initial);
  remote({ kind: 'math', part: 1, x: 0.5, y: 0.5 });
  updateRoster(draft.awareness, 0, [writer(0, 'A')]);
  vi.advanceTimersByTime(50);
  expect(shadow.querySelector('.cm-writerPointers > div')).toBeNull();
});
