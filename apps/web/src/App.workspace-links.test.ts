// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { workspacePath } from '@recto/core';
import { rememberProject } from '@recto/settings';
import type { MemoryWorkspace } from '@recto/workspace';
import { BasicDocumentEngine, type RenderArtifact } from '@recto/rendering';
import { App } from './App.js';
import { AGENT_CONNECT_PATH } from './agent-activation.js';
import { SourceEditor } from './components/SourceEditor.js';
import { deferred } from './hooks/hook-test-utils.js';

let workspace: MemoryWorkspace;

vi.mock('./components/SourceEditor.js', () => ({ SourceEditor: vi.fn(() => null) }));
vi.mock('@recto/settings', async (original) => {
  const actual = await original<typeof import('@recto/settings')>();
  return {
    ...actual,
    loadSettings: vi.fn().mockResolvedValue(actual.defaultSettings()),
    loadRecentWorkspace: vi.fn().mockResolvedValue({ name: 'test' }),
    listRecentProjects: vi.fn().mockResolvedValue([]),
    rememberProject: vi.fn().mockResolvedValue(undefined),
    workspaceIdFor: vi.fn().mockResolvedValue('folder-id'),
    loadPendingSession: vi.fn().mockResolvedValue(undefined),
  };
});
vi.mock('@recto/workspace', async (original) => {
  const actual = await original<typeof import('@recto/workspace')>();
  return {
    ...actual,
    ensureDirectoryPermission: vi.fn().mockResolvedValue('granted'),
    FileSystemAccessWorkspace: class extends actual.MemoryWorkspace {
      readonly skippedEntries = new Set<string>();
      constructor() {
        super({
          'a.md': '[Methods](b.qmd#methods%20alias)',
          'b.qmd': '# Intro\n\nIntro text.\n\n## Methods\n\nMethods text.',
        });
        workspace = this;
      }
    },
  };
});

it('locks the solo workspace during share preparation and checks only the host file on focus', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  vi.stubGlobal('showDirectoryPicker', vi.fn());
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const ready = deferred();
  vi.mocked(rememberProject).mockImplementationOnce(async (handle) => {
    await ready.promise;
    return { id: 'folder-id', name: handle.name, handle, lastOpenedAt: 1 };
  });
  const focus = () => window.dispatchEvent(new Event('focus'));
  const button = (label: string) =>
    [...host.querySelectorAll('button')].find((item) => item.textContent?.trim() === label)!;
  try {
    await act(async () => root.render(createElement(App)));
    await act(async () => host.querySelector<HTMLButtonElement>('button[title="a.md"]')!.click());
    const share = host.querySelector<HTMLButtonElement>('[aria-label="Write together"]')!;
    expect(share.disabled).toBe(true);
    await act(async () => {
      ready.resolve();
      await vi.dynamicImportSettled();
    });
    const path = workspacePath('a.md');
    const baseline = await workspace.readBytes(path);
    const check = deferred<Uint8Array>();
    const read = vi.spyOn(workspace, 'readBytes').mockReturnValueOnce(check.promise);
    const stat = vi.spyOn(workspace, 'stat');
    expect(share.disabled).toBe(false);
    await act(async () => share.click());
    expect(read).toHaveBeenCalledWith(path);
    expect(host.textContent).toContain('Preparing the document');
    expect(host.querySelector('button[title="b.qmd"]')).toBeNull();
    await act(async () => check.resolve(baseline));
    await act(async () => vi.dynamicImportSettled());
    expect(host.textContent).toContain('Create invitation');
    expect(button('Create invitation').disabled).toBe(false);
    await act(async () => {
      await workspace.writeFile(path, 'Changed by another tab');
      focus();
    });
    expect(button('Create invitation').disabled).toBe(true);
    expect(host.querySelector('pre')?.textContent).toBe(new TextDecoder().decode(baseline));
    expect(stat.mock.calls.every(([target]) => target === path)).toBe(true);
    await act(async () => button('Cancel').click());
    expect(host.querySelector('button[title="b.qmd"]')).not.toBeNull();
    expect(stat).toHaveBeenCalledWith(AGENT_CONNECT_PATH);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('opens a workspace fragment through Preview only after the target render is ready, including alias anchors', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^\w-]/g, '\\$&') });
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  Object.assign(window, { showDirectoryPicker: vi.fn() });
  const pending = deferred<RenderArtifact>();
  let targetArtifact!: RenderArtifact;
  let targetOffset!: number;
  const render = vi.spyOn(BasicDocumentEngine.prototype, 'render').mockImplementation((request) => {
    const block = request.snapshot.blocks[0]!;
    if (request.snapshot.path === 'a.md')
      return Promise.resolve({
        revision: 0,
        engine: 'test',
        warnings: [],
        unresolvedCitations: [],
        anchors: [],
        // A matching alias in the previous document must never receive target navigation.
        html: `<p data-block-id="${block.id}" data-source-from="0"><span id="methods alias"></span><a href="b.qmd#methods%20alias">Methods</a></p>`,
      });
    const methods = request.snapshot.blocks.find((item) => item.text.includes('## Methods'))!;
    targetOffset = methods.from;
    targetArtifact = {
      revision: 0,
      engine: 'test',
      warnings: [],
      unresolvedCitations: [],
      anchors: [],
      html: `<h2 data-block-id="${methods.id}" data-source-from="${methods.from}" id="sec-methods"><span id="methods alias"></span>Methods</h2>`,
    };
    return pending.promise;
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(createElement(App));
    });
    const open = host.querySelector<HTMLButtonElement>('button[title="a.md"]')!;
    expect(open).not.toBeNull();
    await act(async () => {
      open.click();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120);
    });
    const viewer = () => host.querySelector('.preview')?.shadowRoot;
    const link = viewer()?.querySelector<HTMLAnchorElement>('a');
    expect(link).toBeDefined();
    expect(link).not.toBeNull();
    await act(async () => {
      link!.click();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120);
    });
    expect(render).toHaveBeenCalledTimes(2);
    expect(vi.mocked(SourceEditor).mock.lastCall?.[0]).toMatchObject({ path: 'b.qmd', cursorTarget: undefined });
    await act(async () => {
      pending.resolve(targetArtifact);
      await pending.promise;
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(viewer()?.querySelector('#sec-methods')?.textContent).toBe('Methods');
    expect(vi.mocked(SourceEditor).mock.lastCall?.[0]).toMatchObject({ path: 'b.qmd', cursorTarget: targetOffset });
  } finally {
    act(() => root.unmount());
    host.remove();
    render.mockRestore();
    delete (window as Window & { showDirectoryPicker?: unknown }).showDirectoryPicker;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
