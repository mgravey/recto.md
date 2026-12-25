// @vitest-environment jsdom
import { workspacePath } from '@recto/core';
import { DocumentSession } from '@recto/document';
import { BasicDocumentEngine } from '@recto/rendering';
import { expect, it, onTestFinished, vi } from 'vitest';
import { mountHook } from './hook-test-utils.js';
import { ScrollStore } from './scroll-store.js';
import { usePaneNavigation } from './usePaneNavigation.js';

it('reveals an outline heading in Visual without focusing Source and keeps Rendered anchor navigation', async () => {
  const snapshot = new DocumentSession(workspacePath('note.md'), '# One\n\nText.\n\n## Two').snapshot();
  const { outline } = await new BasicDocumentEngine().render({ snapshot, dependencies: [] });
  const item = outline![1]!;
  const options = {
    snapshot,
    review: undefined,
    reviewPreviewSnapshot: undefined,
    visual: true,
    scroll: new ScrollStore(),
    setSelection: vi.fn(),
    setSourceCursorTarget: vi.fn(),
    setSourceSelectionTarget: vi.fn(),
    setVisualSelection: vi.fn(),
    setPreviewAnchor: vi.fn(),
  };
  vi.useFakeTimers();
  const navigation = mountHook(usePaneNavigation, options);
  onTestFinished(() => {
    navigation.unmount();
    vi.useRealTimers();
  });
  const navigate = navigation.current.navigateOutline;
  navigate(item);
  vi.advanceTimersByTime(1);
  expect(options.scroll.get()).toMatchObject({ origin: 'command', alignment: 'reveal', target: item.blockId });
  const range = { from: item.from, to: item.from };
  expect(options.setSelection).toHaveBeenCalledWith(range);
  expect(options.setVisualSelection).toHaveBeenCalledWith(range);
  expect(options.setSourceSelectionTarget).toHaveBeenCalledWith(range);
  expect(options.setSourceCursorTarget).not.toHaveBeenCalledWith(item.from);
  expect(options.setPreviewAnchor.mock.lastCall![0]({ id: 'one', request: 1 })).toBeUndefined();
  navigate({ ...item, blockId: 'stale' });
  expect(options.setVisualSelection).toHaveBeenCalledTimes(1);

  navigation.render({ ...options, visual: false });
  navigate(item);
  vi.advanceTimersByTime(1);
  expect(options.scroll.get()).toMatchObject({ origin: 'right', target: item.blockId });
  expect(options.setPreviewAnchor.mock.lastCall![0](undefined)).toEqual({ id: item.id, request: 1 });
  expect(options.setSourceCursorTarget).toHaveBeenLastCalledWith(item.from);
  expect(options.setVisualSelection).toHaveBeenCalledTimes(1);
});
