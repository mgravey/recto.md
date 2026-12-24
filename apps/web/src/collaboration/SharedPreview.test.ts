// @vitest-environment jsdom
import { act, createElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { click, element, mountUi } from '../../test/ui-test-utils.js';
import { SharedPreview, safePreview } from './SharedPreview.js';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  document.getSelection()?.removeAllRanges();
  Reflect.deleteProperty(document, 'caretPositionFromPoint');
  Reflect.deleteProperty(document, 'caretRangeFromPoint');
  vi.useRealTimers();
});
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

it('opens the clicked text in LF coordinates despite hidden front matter and inline markup', async () => {
  const onEdit = vi.fn();
  const source = '---\r\nformat: html\r\n---\r\n\r\n# Heading\r\n\r\nSee **inside** here.';
  const { host } = mountUi(createElement(SharedPreview, { source, extension: 'qmd', onEdit }));
  await advance(20);
  const strong = element(host, 'strong');
  const offsetNode = strong.firstChild;
  Object.defineProperty(document, 'caretPositionFromPoint', {
    configurable: true,
    value: () => ({ offsetNode, offset: 3 }),
  });
  click(strong);
  expect(onEdit).toHaveBeenCalledWith(source.replaceAll('\r\n', '\n').indexOf('inside') + 3);
  expect(host.querySelector('[data-block-id], [data-source-from], [contenteditable]')).toBeNull();
  expect(safePreview('<p data-block-id="fake"><span data-block-id="fake">text</span></p>')).toBe(
    '<p><span>text</span></p>',
  );
});

it('keeps an end-of-paragraph click before the source line break', async () => {
  const onEdit = vi.fn();
  const { host } = mountUi(createElement(SharedPreview, { source: 'One.\n\nTwo.', extension: 'md', onEdit }));
  await advance(20);
  const paragraph = element(host, 'p');
  Object.defineProperty(document, 'caretPositionFromPoint', {
    configurable: true,
    value: () => ({ offsetNode: paragraph.firstChild, offset: 4 }),
  });
  click(paragraph);
  expect(onEdit).toHaveBeenCalledWith(4);
});

it('preserves selection for copying, supports legacy caret lookup and ignores stale or locked previews', async () => {
  const onEdit = vi.fn();
  const show = (source: string, locked = false) =>
    createElement(SharedPreview, { source, extension: 'md', onEdit: locked ? undefined : onEdit });
  const { host, render } = mountUi(show('Old text'));
  await advance(20);
  const paragraph = element(host, 'p');
  const range = document.createRange();
  range.selectNodeContents(paragraph);
  document.getSelection()!.addRange(range);
  click(paragraph);
  expect(onEdit).not.toHaveBeenCalled();
  document.getSelection()!.removeAllRanges();
  range.setStart(paragraph.firstChild!, 4);
  range.collapse(true);
  Object.defineProperty(document, 'caretRangeFromPoint', { configurable: true, value: () => range });
  click(paragraph);
  expect(onEdit).toHaveBeenCalledWith(4);
  onEdit.mockClear();
  render(show('New text'));
  click(element(host, 'p'));
  await advance(160);
  click(element(host, 'p'));
  expect(onEdit).not.toHaveBeenCalled();
  await advance(20);
  const paper = element(host, '.shared-paper');
  const enter = () => paper.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }));
  enter();
  expect(onEdit).toHaveBeenCalledWith(0);
  render(show('New text', true));
  enter();
  click(element(host, 'p'));
  expect(onEdit).toHaveBeenCalledTimes(1);
});

it('renders inline and numbered block equations and navigates to the matching TeX', async () => {
  const onEdit = vi.fn();
  const source = '# Test\r\n\r\nSee $x^2$ here.\r\n\r\n$$\r\n\\frac{a}{b}\r\n$$ {#eq-fraction}';
  const { host } = mountUi(createElement(SharedPreview, { source, extension: 'qmd', onEdit }));
  await advance(20);
  expect(host.querySelectorAll('math')).toHaveLength(2);
  expect(host.querySelector('.math-display')?.textContent).toContain('(1)');
  expect(host.querySelector('[data-source-offset], annotation')).toBeNull();
  expect(host.textContent).not.toContain('\\frac');
  for (const selector of ['msup', 'math[display="block"] mfrac']) {
    element(host, selector).dispatchEvent(new MouseEvent('click', { bubbles: true }));
  }
  const lf = source.replaceAll('\r\n', '\n');
  expect(onEdit.mock.calls).toEqual([[lf.indexOf('x^2')], [lf.indexOf('$$') + 2]]);
});

it('limits peer MathML to inert notation without links, styles or foreign markup', () => {
  const html = safePreview(
    '<math href="/private"><mi style="background:url(//peer)" onload="bad()">x</mi><mglyph src="/resource" />' +
      '<annotation-xml encoding="text/html"><img src="//peer"></annotation-xml></math>',
  );
  expect(html).toBe('<math><mi>x</mi></math>');
});

it('maps rendered selections to a comment range without switching panes or using stale text', async () => {
  const onRange = vi.fn(),
    onEdit = vi.fn();
  const show = (source: string) => createElement(SharedPreview, { source, extension: 'md', onEdit, onRange });
  const { host, render } = mountUi(show('Intro\r\n\r\nFind this section.'));
  await advance(20);
  const text = host.querySelectorAll('p')[1]!.firstChild!;
  const selection = document.createRange();
  selection.setStart(text, 5);
  selection.setEnd(text, 9);
  document.getSelection()!.addRange(selection);
  const select = () => element(host, '.shared-paper').dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  select();
  expect(onRange).toHaveBeenCalledWith({ from: 12, to: 16 });
  expect(onEdit).not.toHaveBeenCalled();
  render(show('New text'));
  select();
  expect(onRange).toHaveBeenCalledTimes(1);
});
