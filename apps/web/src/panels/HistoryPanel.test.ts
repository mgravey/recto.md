// @vitest-environment jsdom
import { createElement } from 'react';
import { expect, it } from 'vitest';
import { UndoTree } from '@recto/history';
import { button, click, element, field, mountUi } from '../../test/ui-test-utils.js';
import { ReadOnlyHistoryPanel } from './HistoryPanel.js';

it('uses the ordinary tree to read an older version without changing the current document', () => {
  const tree = new UndoTree('Before sharing');
  const current = tree.record({ from: 0, to: tree.text.length, insert: 'Reviewed text' }, { origin: 'review' });
  const { host } = mountUi(createElement(ReadOnlyHistoryPanel, { tree }));
  expect(host.querySelectorAll('[role="treeitem"]')).toHaveLength(2);
  expect(host.querySelector('button:not([role="treeitem"])')).toBeNull();
  const earlier = element(host, '[data-history-id="h0"]');
  click(earlier);
  const version = field<HTMLTextAreaElement>(host, 'Document version');
  expect(version.readOnly).toBe(true);
  expect(version.value).toBe('Before sharing');
  expect(earlier.getAttribute('aria-selected')).toBe('true');
  expect(tree.currentId).toBe(current);
  expect(tree.text).toBe('Reviewed text');
  expect(host.textContent).not.toMatch(/Star|Switch to|Compare with/);
  click(button(host, 'Close preview'));
  expect(host.querySelector('textarea')).toBeNull();
});

it('drops a pruned preview and keeps the current node keyboard accessible', () => {
  const tree = new UndoTree('A', { maxNodes: 2 });
  const selected = tree.record({ from: 1, to: 1, insert: 'B' }, { origin: 'review' });
  const { host, render } = mountUi(createElement(ReadOnlyHistoryPanel, { tree }));
  click(element(host, `[data-history-id="${selected}"]`));
  expect(field(host, 'Document version').value).toBe('AB');
  tree.record({ from: 2, to: 2, insert: 'C' }, { origin: 'review' });
  render(createElement(ReadOnlyHistoryPanel, { tree }));
  expect(host.querySelector('textarea')).toBeNull();
  expect(element(host, '[aria-current="true"]').tabIndex).toBe(0);
  render(createElement(ReadOnlyHistoryPanel, { tree: undefined }));
  expect(host.querySelector('[role="tree"]')).toBeNull();
});
