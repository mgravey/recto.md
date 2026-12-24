// @vitest-environment jsdom
import { act, createElement } from 'react';
import { Compartment } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, expect, it, vi } from 'vitest';
import { mountHook } from '../hooks/hook-test-utils.js';
import { mountUi } from '../../test/ui-test-utils.js';
import { SharedPreview } from './SharedPreview.js';
import { DraftImages } from './draft-images.js';
import { useSharedImages } from './shared-image-resources.js';
import { changeMarks } from './change-marks.js';
import { visualImages } from './visual-images.js';
import { visualMarkdown } from './visual-markdown.js';

let view: EditorView | undefined;
afterEach(() => {
  view?.destroy();
  view = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const resources = [
  { path: '../images/graph.png', content: '', objectUrl: 'blob:approved' },
  { path: 'image 2.png', content: '', objectUrl: 'blob:two' },
  { path: 'untrusted.png', content: '', objectUrl: 'https://example.com/image' },
];

it('keeps only approved image URLs in Rendered, including after images arrive or disappear', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const source = [
    '![Approved](../images/graph.png)',
    '![Caption](<image 2.png>)',
    '![Unknown](../images/hidden.png) ![Data](data:image/png;base64,AAAA)',
    '![Peer](blob:unapproved) ![](https://example.com/image.jpg)',
  ].join('\n\n');
  const show = (withImages: boolean) =>
    createElement(SharedPreview, { source, extension: 'qmd', images: withImages ? resources : [] });
  const { host, render } = mountUi(show(false));
  const update = () => act(() => vi.advanceTimersByTimeAsync(30));
  await update();
  expect(host.querySelector('img')).toBeNull();
  render(show(true));
  await update();
  expect([...host.querySelectorAll('img')].map((img) => img.src)).toEqual(['blob:approved', 'blob:two']);
  expect(host.querySelector('[data-image-source], [srcset]')).toBeNull();
  render(show(false));
  await update();
  expect(host.querySelector('img')).toBeNull();
});

it('updates Visual when approved previews arrive and exposes original Markdown on click', () => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  const source = [
    'First line',
    '![An image](../images/graph.png)',
    '![Two](<image 2.png> "title")',
    '![X](untrusted.png) ![](../private.png) ![](blob:arbitrary) ![](https://example.com/x.png)',
    '`![](../images/graph.png)`',
  ].join('\n\n');
  const compartment = new Compartment();
  view = new EditorView({
    parent: document.body,
    doc: source,
    extensions: [visualMarkdown, compartment.of(visualImages([]))],
  });
  const doc = view.contentDOM;
  expect(doc.querySelector('[src]')).toBeNull();
  view.dispatch({ effects: compartment.reconfigure(visualImages(resources)) });
  expect([...doc.querySelectorAll<HTMLImageElement>('img[src]')].map((img) => [img.alt, img.src])).toEqual([
    ['An image', 'blob:approved'],
    ['Two', 'blob:two'],
  ]);
  doc.querySelector<HTMLImageElement>('img[src]')!.click();
  expect(view.state.selection.main.from).toBe(source.indexOf('An image'));
  expect(doc.textContent).toContain('![An image](../images/graph.png)');
  expect(view.state.doc.toString()).toBe(source);
  view.dispatch({ selection: { anchor: 0 } });
  expect(doc.querySelectorAll<HTMLImageElement>('img[src]')).toHaveLength(2);
  view.dispatch({ effects: compartment.reconfigure([]) });
  expect(doc.querySelector<HTMLImageElement>('img[src]')).toBeNull();
});

it('keeps additions in the image destination visible while reviewing changes', () => {
  const source = '![Result](../images/graph.png)';
  const toggle = new Compartment();
  const changes = {
    marks: [{ from: source.indexOf('graph'), to: source.indexOf('.png'), author: 'unknown' as const }],
    subscribe: () => () => true,
  };
  view = new EditorView({
    parent: document.body,
    doc: source,
    extensions: [visualMarkdown, visualImages(resources), toggle.of(changeMarks({ changes }))],
  });
  expect(view.contentDOM.querySelector<HTMLImageElement>('img[src]')).toBeNull();
  expect(view.contentDOM.querySelector('ins')?.textContent).toBe('graph');
  view.dispatch({ effects: toggle.reconfigure([]) });
  expect(view.contentDOM.querySelector<HTMLImageElement>('img[src]')?.src).toBe('blob:approved');
});

it('leases one local URL per blob and revokes it on session changes and unmount', () => {
  const create = vi.fn(() => 'blob:local');
  const revoke = vi.fn();
  vi.stubGlobal('URL', { createObjectURL: create, revokeObjectURL: revoke });
  const owner = new DraftImages();
  const hook = mountHook<DraftImages | undefined, ReturnType<typeof useSharedImages>>(useSharedImages, owner);
  const bytes = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1);
  act(() =>
    owner.share([
      { reference: 'a.png', bytes },
      { reference: './a.png', bytes },
    ]),
  );
  expect(hook.current.map((r) => r.objectUrl)).toEqual(['blob:local', 'blob:local']);
  hook.render(owner);
  expect(create).toHaveBeenCalledTimes(1);
  hook.render(undefined);
  expect(hook.current).toHaveLength(0);
  expect(revoke).toHaveBeenCalledWith('blob:local');
  hook.render(owner);
  hook.unmount();
  expect(revoke).toHaveBeenCalledTimes(2);
  owner.dispose();
});
