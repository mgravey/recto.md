// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { IDBFactory } from 'fake-indexeddb';
import { act, createElement } from 'react';
import { afterAll, afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { button, changeValue, click, element, field, mountUi } from '../../test/ui-test-utils.js';
import Collaboration, { type HostDocument } from './Collaboration.js';
import { DoiCitationResolver } from '@recto/citations';
import { CommentStore, commentRevision, locateComments } from '@recto/comments';
import { RectoError, workspacePath } from '@recto/core';
import { UndoTree } from '@recto/history';
import { listTree, MemoryWorkspace } from '@recto/workspace';
import { defaultSettings } from '@recto/settings';
import * as resources from '../document-resources.js';
import { persistReviewComments } from './review-comments.js';
import type { PairState } from './transport.js';
import { SharedDraft } from './draft.js';
import { listDrafts } from './journal.js';
import { listDevices, newDeviceSecret, rememberDevice } from './trusted-devices.js';

const { peers, editors } = vi.hoisted(() => ({
  peers: [] as {
    name: string;
    onState(pair: PairState): void;
    onChannel(channel: RTCDataChannel): void;
  }[],
  editors: new Map<string, SharedDraft>(),
}));

vi.mock('./transport.js', () => ({
  isManualInvite: (fragment: string) => fragment === '#manual',
  PairTransport: class {
    constructor(private options: (typeof peers)[number]) {
      peers.push(options);
    }
    host(manual: boolean) {
      this.options.onState({
        phase: manual ? 'manual' : 'waiting',
        invite: 'https://recto.md/join.html#hidden' + (manual ? '.offer' : ''),
        manual,
      });
    }
    join(fragment: string) {
      this.options.onState(
        fragment === '#manual'
          ? { phase: 'manual', manual: true, answer: 'response' }
          : { phase: 'connecting', manual: false },
      );
    }
    answer(text: string) {
      this.options.onState({ phase: 'verify', manual: true, code: text });
    }
    approve() {
      this.options.onState({ phase: 'verify', manual: false, code: '654 321' });
    }
    verify() {
      this.options.onState({ phase: 'verify', manual: false, verified: true });
    }
    relay() {
      this.options.onState({ phase: 'connecting', manual: false, relayPending: true });
    }
    retry() {
      this.host(false);
    }
    close() {}
  },
}));

vi.mock('./SharedEditor.js', () => ({
  useSharedEditors: ({ draft, locked, visual }: { draft: SharedDraft; locked: boolean; visual: boolean }) => {
    editors.set(draft.awareness.getLocalState()?.user.name, draft);
    return { source: locked ? 'Read only' : 'Editing', visual: visual ? 'Editing both panes' : null };
  },
}));

vi.mock('./SharedPreview.js', () => ({
  SharedPreview: () => 'Text preview',
}));

class Pipe extends EventTarget {
  readyState = 'open';
  bufferedAmount = 0;
  peer!: Pipe;
  onmessage?: (e: { data: unknown }) => void;
  send(data: unknown) {
    queueMicrotask(() => this.peer.onmessage?.({ data }));
  }
  close() {
    this.readyState = 'closed';
  }
}

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal('indexedDB', new IDBFactory());
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
});
afterAll(() => {
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
});
afterEach(() => {
  editors.clear();
  peers.length = 0;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

const project = { path: 'secret/paper.qmd', workspaceId: 'local', source: 'First\r\n🌱' };
async function settle(condition: () => boolean) {
  for (let i = 0; i < 120 && !condition(); i++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  expect(condition()).toBe(true);
}
async function pair(options: Partial<HostDocument> = {}, recoverHost = false) {
  const save = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  const host = mountUi(createElement(Collaboration, { host: { ...project, save, ...options }, onClose })).host;
  const guest = mountUi(createElement(Collaboration, { invitation: '#invitation' })).host;
  if (recoverHost) {
    await settle(() => Boolean(host.querySelector('.share-recovery')));
    click(element(host, '.share-recovery summary'));
    click(element(host, '.share-recovery .together-actions input[type=radio]'));
  }
  click(button(host, 'Create invitation'));
  expect(field(host, 'Invitation').value).not.toContain('secret');
  click(button(guest, 'Join'));
  act(() => peers[0]!.onState({ phase: 'approve', peer: 'Guest', manual: false }));
  click(button(host, 'Approve'));
  expect(host.textContent).toContain('654 321');
  click(button(host, 'Codes match'));
  expect(host.textContent).toContain('Waiting for the other writer');
  expect(guest.textContent).not.toContain('First');
  expect(editors.size).toBe(0);
  const a = new Pipe(),
    b = new Pipe();
  a.peer = b;
  b.peer = a;
  act(() => {
    for (const [index, pipe] of [a, b].entries()) {
      peers[index]!.onState({ phase: 'connected', manual: false, route: 'Direct' });
      peers[index]!.onChannel(pipe as unknown as RTCDataChannel);
    }
  });
  const synced = () => Boolean(editors.get('Host')?.getSnapshot().synced && editors.get('Guest')?.getSnapshot().synced);
  await settle(synced);
  const remote = editors.get('Guest')!;
  const edit = async (text: string) => {
    act(() => {
      remote.text.insert(remote.text.length, text);
    });
    await settle(synced);
  };
  return { host, guest, edit, save, onClose, synced };
}

it('selects all referenced previews by default and keeps individual choices and other details collapsed', () => {
  const source = '![Plot](plot.png)\n\n![Photo](figures/photo.png)';
  const { host } = mountUi(
    createElement(Collaboration, {
      host: {
        ...project,
        source,
        save: vi.fn(),
        project: {
          name: 'Private project',
          entries: [],
          settings: defaultSettings(),
          workspace: new MemoryWorkspace({ [project.path]: source }),
          citations: [],
          branch: undefined,
          gitStatus: [],
        },
      },
    }),
  );
  expect(element(host, 'h1').textContent).toBe(project.path);
  expect(element(host, 'h1 + p').textContent).toContain('full source');
  expect(element(host, '.share-source pre').textContent).toBe(source);
  expect(element(host, '.share-privacy').textContent).toContain('IP address');
  expect(host.querySelector('details[open]')).toBeNull();
  const picker = element(host, '.shared-image-picker');
  const summary = element(picker, 'summary');
  const all = field<HTMLInputElement>(picker, 'All referenced images (2)');
  const plot = field<HTMLInputElement>(picker, 'secret/plot.png');
  const photo = field<HTMLInputElement>(picker, 'secret/figures/photo.png');
  expect(all.closest('details')).toBeNull();
  expect(all.checked).toBe(true);
  expect(all.indeterminate).toBe(false);
  expect(plot.checked && photo.checked).toBe(true);
  expect(summary.textContent).toContain('2 / 2');
  click(summary);
  click(photo);
  click(summary);
  expect(summary.textContent).toContain('1 / 2');
  expect(all.indeterminate).toBe(true);
  expect(plot.checked).toBe(true);
  expect(photo.checked).toBe(false);
  click(all);
  click(all);
  expect(all.indeterminate).toBe(false);
  expect(picker.querySelector(':checked')).toBeNull();
  expect(summary.textContent).toContain('0 / 2');
});

it.each([true, false])('keeps a skipped or deselected preview private (All checked = %s)', async (selected) => {
  const source = '![Plot](plot.png)';
  const workspace = new MemoryWorkspace({ [project.path]: source, 'secret/plot.png': 'image' });
  vi.spyOn(workspace, 'stat').mockResolvedValueOnce({
    path: workspacePath('secret/plot.png'),
    kind: 'file',
    size: 129 * 1024 * 1024,
  });
  const local = vi.spyOn(resources, 'loadPreviewResources').mockResolvedValue([]);
  const { host } = mountUi(
    createElement(Collaboration, {
      host: {
        ...project,
        source,
        save: vi.fn(),
        project: {
          name: 'Private project',
          entries: [],
          settings: defaultSettings(),
          workspace,
          citations: [],
          branch: undefined,
          gitStatus: [],
        },
      },
    }),
  );
  if (!selected) click(field<HTMLInputElement>(host, 'All referenced images (1)'));
  click(button(host, 'Create invitation'));
  await settle(() => local.mock.calls.length === 1);
  expect(local.mock.calls[0]![1]).toEqual([{ path: 'secret/plot.png', reference: 'plot.png' }]);
  expect(workspace.stat).toHaveBeenCalledTimes(selected ? 1 : 0);
});

it('labels icon actions for keyboard and screen-reader users and shows their names on hover', () => {
  vi.stubGlobal('navigator', { share: vi.fn() });
  const { host } = mountUi(createElement(Collaboration, { host: { ...project, save: vi.fn() } }));
  const checkIcon = (name: string) => {
    const control = button(host, name);
    expect(control.textContent).toBe('');
    expect(control.querySelector('svg')).toBeTruthy();
    expect(control.title).toBe(name);
    expect(control.getAttribute('aria-label')).toBe(name);
  };
  checkIcon('Trusted devices');
  checkIcon('Pair manually');
  click(button(host, 'Create invitation'));
  checkIcon('Share invitation');
  checkIcon('Copy invitation');
  checkIcon('Invite writer');
  checkIcon('Pair manually');
});

it('remembers the submitted display name across hosting, joining and manual pairing', () => {
  const openHost = () => mountUi(createElement(Collaboration, { host: { ...project, save: vi.fn() } })).host;
  const openGuest = () => mountUi(createElement(Collaboration, { invitation: '#invitation' })).host;
  const host = openHost();
  changeValue(field(host, 'Display name'), '  An\u202ea  ');
  expect(field(openGuest(), 'Display name').value).toBe('');
  click(button(host, 'Create invitation'));
  expect(peers[0]!.name).toBe('Ana');

  const guest = openGuest();
  expect(field(guest, 'Display name').value).toBe('Ana');
  changeValue(field(guest, 'Display name'), 'Jules');
  click(button(guest, 'Join'));
  const next = openHost();
  expect(field(next, 'Display name').value).toBe('Jules');
  changeValue(field(next, 'Display name'), 'Lou');
  click(button(next, 'Pair manually'));
  click(button(next, 'Cancel'));
  expect(field(next, 'Display name').value).toBe('Lou');

  changeValue(field(next, 'Display name'), '   ');
  click(button(next, 'Create invitation'));
  expect(peers.at(-1)!.name).toBe('Host');
  const fresh = openGuest();
  expect(field(fresh, 'Display name').value).toBe('');
  click(button(fresh, 'Join'));
  expect(peers.at(-1)!.name).toBe('Guest');
  expect(field(openHost(), 'Display name').value).toBe('');
});

it('manages device trust independently of the display name and defaults to no enrollment', async () => {
  await rememberDevice(newDeviceSecret(), 'Ana');
  const host = mountUi(createElement(Collaboration, { host: { ...project, save: vi.fn() } })).host;
  click(button(host, 'Trusted devices'));
  await settle(() => Boolean(host.querySelector('[aria-label="Forget Ana"]')));
  click(host.querySelector<HTMLButtonElement>('[aria-label="Forget Ana"]')!);
  await settle(() => host.textContent.includes('No trusted devices'));
  expect(await listDevices()).toEqual([]);
  click(button(host, 'Done'));
  click(button(host, 'Create invitation'));
  const showCode = (code: string) =>
    act(() => peers[0]!.onState({ phase: 'verify', manual: false, code, supportsTrust: true }));
  showCode('123');
  const box = () => host.querySelector<HTMLInputElement>('input[type=checkbox]')!;
  expect(box().checked).toBe(false);
  click(box());
  expect(box().checked).toBe(true);
  showCode('345');
  expect(box().checked).toBe(false);
  act(() => peers[0]!.onState({ phase: 'verify', manual: false, peer: 'Nick', trustedName: 'Ana' }));
  expect(host.textContent).toContain('Trusted device · Ana');
  expect(host.textContent).toContain('using the name Nick');
  expect(host.querySelector('.together-code')).toBeNull();
  click(button(host, 'Share draft'));
  expect(host.textContent).toContain('Waiting for the other writer');
});

it('still uses the chosen name when browser storage is blocked', () => {
  const blocked = () => {
    throw new DOMException('Storage blocked', 'SecurityError');
  };
  vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked });
  const guest = mountUi(createElement(Collaboration, { invitation: '#manual' })).host;
  changeValue(field(guest, 'Display name'), 'Sam');
  click(button(guest, 'Join'));
  expect(peers[0]!.name).toBe('Sam');
  expect(field(guest, 'Response').value).toBe('response');
});

it('keeps the review immutable and saves the final acknowledged text after pausing both replicas', async () => {
  const { host, guest, edit, save, onClose, synced } = await pair();
  expect(guest.textContent).not.toContain(project.path);
  expect(guest.textContent).not.toContain('Review & save');
  expect(guest.textContent).toContain('Text preview');
  click(button(host, 'Others’ edits'));
  expect(button(guest, 'Others’ edits').getAttribute('aria-pressed')).toBe('false');
  click(button(guest, 'Visual'));
  expect(guest.textContent).toContain('Editing both panes');
  expect(guest.querySelector('.workspace .right-pane')).toBeTruthy();
  click(button(guest, 'Rendered'));
  expect(guest.textContent).toContain('Text preview');
  click(button(guest, 'Visual'));
  expect(guest.textContent).toContain('Editing both panes');
  await edit(' reviewed');
  expect(editors.get('Host')!.changes.marks).toHaveLength(1);
  click(button(host, 'Clear marks'));
  expect(editors.get('Host')!.changes.marks).toEqual([]);
  click(button(host, 'Review & save'));
  await edit(' later');
  expect(host.textContent).toContain('More edits have arrived');
  click(button(host, 'Save reviewed version'));
  await settle(() => !host.querySelector('dialog'));
  expect(save).toHaveBeenCalledWith(project.source + ' reviewed');
  expect(guest.textContent).toContain('Unsaved changes');
  click(button(host, 'Finish'));
  await settle(synced);
  expect(guest.textContent).toContain('Read only');
  click(button(host, 'Cancel'));
  await settle(synced);
  expect(guest.textContent).toContain('Editing');
  click(button(host, 'Finish'));
  await settle(synced);
  click(button(host, 'Save and finish'));
  await settle(() => onClose.mock.calls.length === 1);
  expect(save).toHaveBeenLastCalledWith(project.source + ' reviewed later');
  expect(guest.textContent).toContain('Saved by host');
  expect(guest.textContent).toContain('The session ended');
  click(button(guest, 'Leave'));
  click(button(guest, 'Leave session'));
  await settle(() => guest.textContent.includes('Session closed'));
  expect(await listDrafts()).toHaveLength(0);
});

it('retries a transient save error using the frozen review and keeps later edits pending', async () => {
  const { host, edit, save, guest } = await pair();
  await edit(' reviewed');
  save.mockRejectedValueOnce(new RectoError('PERMISSION_DENIED', 'Permission denied'));
  click(button(host, 'Review & save'));
  click(button(host, 'Save reviewed version'));
  await settle(() => host.textContent.includes('Permission denied'));
  expect(guest.textContent).toContain('Unsaved changes');
  await edit(' later');
  click(button(host, 'Retry save'));
  await settle(() => !host.querySelector('dialog'));
  expect(save.mock.calls).toEqual([[project.source + ' reviewed'], [project.source + ' reviewed']]);
  expect(guest.textContent).toContain('Unsaved changes');
  expect(button(host, 'Review & save').disabled).toBe(false);
  expect((await listDrafts()).find((r) => r.host)).toMatchObject({
    source: project.source + ' reviewed later',
    savedSource: project.source + ' reviewed',
  });
});

it('retains the local recovery copy when a guarded retry detects a conflict, and refuses to resume over changed text', async () => {
  const { host, edit, save, onClose } = await pair();
  await edit(' keep this');
  save.mockRejectedValueOnce(new Error('Temporary interruption'));
  click(button(host, 'Review & save'));
  click(button(host, 'Save reviewed version'));
  await settle(() => host.textContent.includes('Temporary interruption'));
  click(button(host, 'Cancel'));
  expect(button(host, 'Review & save').disabled).toBe(false);
  save.mockRejectedValueOnce(new RectoError('CONFLICT', 'Outside change'));
  click(button(host, 'Review & save'));
  click(button(host, 'Save reviewed version'));
  await act(async () => {});
  expect(host.textContent).toContain('Outside change');
  click(button(host, 'Cancel'));
  expect(button(host, 'Review & save').disabled).toBe(true);
  click(button(host, 'Finish'));
  click(button(host, 'End without saving'));
  await settle(() => onClose.mock.calls.length === 1);
  const recovery = (await listDrafts()).find((r) => r.host)!;
  expect(recovery.source).toBe(project.source + ' keep this');
  const next = mountUi(createElement(Collaboration, { host: { ...project, source: 'external edit', save } })).host;
  await settle(() => next.textContent.includes(recovery.id.slice(0, 8)));
  const recoveryList = element<HTMLDetailsElement>(next, '.share-recovery');
  expect(recoveryList.open).toBe(false);
  click(element(recoveryList, 'summary'));
  click(next.querySelectorAll<HTMLInputElement>('input[type=radio]')[1]!);
  expect(element(recoveryList, 'summary').textContent).toContain(recovery.id.slice(0, 8));
  expect(button(next, 'Create invitation').disabled).toBe(true);
  expect(next.textContent).toContain('Download and compare');
});

it('shares only the complete private invitation on request and the manual answer as text', async () => {
  const share = vi.fn().mockResolvedValue(undefined);
  const canShare = vi.fn().mockReturnValue(true);
  vi.stubGlobal('navigator', { share, canShare });
  const host = mountUi(createElement(Collaboration, { host: { ...project, save: vi.fn() } })).host;
  changeValue(field(host, 'Display name'), 'Ana');
  click(button(host, 'Create invitation'));
  expect(share).not.toHaveBeenCalled();
  await act(async () => button(host, 'Share invitation').click());
  expect(share).toHaveBeenNthCalledWith(1, { url: 'https://recto.md/join.html#hidden' });
  click(button(host, 'Cancel'));
  click(button(host, 'Pair manually'));
  await act(async () => button(host, 'Share invitation').click());
  expect(share).toHaveBeenNthCalledWith(2, { url: 'https://recto.md/join.html#hidden.offer' });
  const guest = mountUi(createElement(Collaboration, { invitation: '#manual' })).host;
  click(button(guest, 'Join'));
  await act(async () => button(guest, 'Share response').click());
  expect(share).toHaveBeenNthCalledWith(3, { text: 'response' });
  expect(canShare).toHaveBeenCalledWith({ text: 'response' });
});

it('cancels the native menu quietly and keeps copying available after a share error', async () => {
  const share = vi
    .fn()
    .mockRejectedValueOnce({ name: 'AbortError' })
    .mockRejectedValueOnce({ name: 'NotAllowedError' });
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { share, clipboard: { writeText } });
  const host = mountUi(createElement(Collaboration, { host: { ...project, save: vi.fn() } })).host;
  click(button(host, 'Create invitation'));
  await act(async () => button(host, 'Share invitation').click());
  expect(host.textContent).not.toContain('Sharing failed');
  await act(async () => button(host, 'Share invitation').click());
  expect(host.textContent).toContain('Sharing failed');
  expect(writeText).not.toHaveBeenCalled();
  await act(async () => button(host, 'Copy invitation').click());
  expect(writeText).toHaveBeenCalledExactlyOnceWith(field(host, 'Invitation').value);
  expect(host.textContent).toContain('Copied');
});

it('keeps the copy control when the system has no compatible share target', () => {
  const share = vi.fn();
  for (const navigator of [
    {},
    { share, canShare: () => false },
    {
      share,
      canShare: () => {
        throw new Error();
      },
    },
  ]) {
    vi.stubGlobal('navigator', navigator);
    const host = mountUi(createElement(Collaboration, { host: { ...project, save: vi.fn() } })).host;
    click(button(host, 'Pair manually'));
    expect(host.querySelector('[aria-label="Share invitation"]')).toBeNull();
    expect(button(host, 'Copy invitation').disabled).toBe(false);
  }
  expect(share).not.toHaveBeenCalled();
});

it('provides manual copy and paste plus explicit relay consent on a failed automatic attempt', () => {
  const host = mountUi(createElement(Collaboration, { host: { ...project, save: vi.fn() } })).host;
  const guest = mountUi(createElement(Collaboration, { invitation: '#manual' })).host;
  click(button(host, 'Pair manually'));
  click(button(guest, 'Join'));
  changeValue(field(host, 'Paste their response'), field(guest, 'Response').value);
  click(button(host, 'Connect'));
  expect(host.textContent).toContain('response');
  click(button(host, 'Cancel'));
  changeValue(field(host, 'Display name'), 'Ana');
  click(button(host, 'Create invitation'));
  expect(peers[2]!.name).toBe('Ana');
  act(() => peers[2]!.onState({ phase: 'failed', manual: false, relayAvailable: true, error: 'Direct failed' }));
  expect(host.textContent).toContain('Retry direct');
  click(button(host, 'Use encrypted relay'));
  expect(host.textContent).toContain('Waiting for both writers');
  expect(host.querySelector('iframe')).toBeNull();
  const relayChallenge = crypto.randomUUID();
  act(() => peers[2]!.onState({ phase: 'connecting', manual: false, relayChallenge }));
  expect(host.querySelector('iframe')?.src).toBe(new URL('api/pair/verify#' + relayChallenge, location.href).href);
  act(() => peers[2]!.onState({ phase: 'connecting', manual: false, relaySubmitted: true }));
  expect(host.querySelector('iframe')).toBeNull();
  expect(host.textContent).toContain('Waiting for both relay checks');
});

it('retries a failed second invitation in the same slot and does not retry failed verification', () => {
  const host = mountUi(createElement(Collaboration, { host: { ...project, save: vi.fn() } })).host;
  click(button(host, 'Create invitation'));
  click(button(host, 'Invite writer'));
  const second = element(host, '[aria-label="Connection 2"]');
  for (const [retry, label] of [
    ['pair', 'Retry'],
    ['replace', 'New invitation'],
  ] as const) {
    act(() => peers[1]!.onState({ phase: 'failed', manual: false, retry }));
    click(button(second, label));
    expect(field(second, 'Invitation').value).toContain('join.html');
    expect(peers).toHaveLength(2);
  }
  act(() => peers[1]!.onState({ phase: 'failed', manual: false, error: 'Could not verify the connection.' }));
  expect(second.textContent).not.toMatch(/Retry|New invitation/);
});

it('reserves one place per invitation, ignores stale connections and keeps other manual answers intact', () => {
  const host = mountUi(createElement(Collaboration, { host: { ...project, save: vi.fn() } })).host;
  click(button(host, 'Create invitation'));
  click(button(host, 'Pair manually'));
  changeValue(field(host, 'Paste their response'), 'response in progress');
  for (let i = 2; i < 7; i++) click(button(host, 'Invite writer'));
  expect(peers).toHaveLength(7);
  expect(host.textContent).toContain('All 8 places');
  expect(host.querySelector('[aria-label="Invite writer"]')).toBeNull();

  const third = host.querySelector('[aria-label="Connection 3"]')!;
  click(button(third, 'Cancel invitation'));
  click(button(host, 'Invite writer'));
  const abandoned = new Pipe();
  act(() => {
    peers[2]!.onState({ phase: 'failed', manual: false, error: 'Old invitation failed' });
    peers[2]!.onChannel(abandoned as unknown as RTCDataChannel);
  });
  expect(abandoned.readyState).toBe('closed');
  expect(host.textContent).not.toContain('Old invitation failed');

  const stalled = new Pipe();
  stalled.peer = new Pipe();
  act(() => {
    peers[0]!.onState({ phase: 'connected', manual: false, peer: 'Jo', route: 'Direct' });
    peers[0]!.onChannel(stalled as unknown as RTCDataChannel);
  });
  expect(field(host, 'Paste their response').value).toBe('response in progress');
  expect(host.textContent).toContain('Waiting for the guest to sync');
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  click(button(host, 'Remove guest'));
  expect(stalled.readyState).toBe('closed');
  expect(button(host, 'Invite writer').disabled).toBe(false);
  expect(host.textContent).toContain('Editing');
});

it('shares the viewport only while presenting and requires opt-in again after a pause or handoff', async () => {
  const { host, guest, edit } = await pair();
  const local = (name: string) => editors.get(name)!.awareness.getLocalState()?.viewport;
  expect(local('Host')).toBeUndefined();
  expect(guest.querySelector('[aria-label="Follow Host"]')).toBeNull();
  click(button(host, 'Present my view'));
  await settle(() => Boolean(guest.querySelector('[aria-label="Follow Host"]')));
  const first = local('Host').session;
  expect(button(guest, 'Follow Host').getAttribute('aria-pressed')).toBe('false');
  click(button(guest, 'Follow Host'));
  expect(button(guest, 'Pause following Host').getAttribute('aria-pressed')).toBe('true');
  expect(local('Guest')).toBeUndefined();
  await edit(' local edit');
  expect(button(guest, 'Follow Host').getAttribute('aria-pressed')).toBe('false');
  click(button(guest, 'Follow Host'));
  click(button(host, 'Stop presenting'));
  await settle(() => !guest.querySelector('[aria-label="Pause following Host"]'));
  expect(local('Host')).toBeNull();
  click(button(host, 'Present my view'));
  expect(local('Host').session).not.toBe(first);
  await settle(() => Boolean(guest.querySelector('[aria-label="Follow Host"]')));
  click(button(guest, 'Present my view'));
  await settle(() => Boolean(host.querySelector('[aria-label="Follow Guest"]')));
  click(button(host, 'Follow Guest'));
  expect(local('Host')).toBeNull();
  expect(button(host, 'Pause following Guest').getAttribute('aria-pressed')).toBe('true');
  click(button(host, 'Pause following Guest'));
  expect(button(host, 'Follow Guest').getAttribute('aria-pressed')).toBe('false');
  click(button(host, 'Finish'));
  await settle(() => !local('Guest'));
  expect(guest.querySelector('.presentation-control')).toBeNull();
});

it('shows live membership and per-guest routes and removes only the chosen writer', async () => {
  const { host, guest, edit } = await pair();
  click(button(host, 'Invite writer'));
  const visitor = mountUi(createElement(Collaboration, { invitation: '#second' })).host;
  changeValue(field(visitor, 'Display name'), 'Kim');
  click(button(visitor, 'Join'));
  const a = new Pipe(),
    b = new Pipe();
  a.peer = b;
  b.peer = a;
  act(() => {
    for (const [index, pipe] of [a, b].entries()) {
      peers[2 + index]!.onState({ phase: 'connected', manual: false, route: 'Relayed', peer: index ? 'Host' : 'Kim' });
      peers[2 + index]!.onChannel(pipe as unknown as RTCDataChannel);
    }
  });
  await settle(() => editors.size === 3 && [...editors.values()].every((d) => d.getSnapshot().synced));
  for (const tab of [host, guest, visitor]) {
    expect(tab.querySelectorAll('.together-writers li')).toHaveLength(3);
    expect(tab.querySelector('.together-writers')?.textContent).toContain('Kim');
    expect(button(tab, 'Pointers').getAttribute('aria-pressed')).toBe('true');
  }
  click(button(guest, 'Pointers'));
  expect(button(guest, 'Pointers').getAttribute('aria-pressed')).toBe('false');
  expect(host.querySelector('[aria-label="Direct connection"]')).toBeTruthy();
  expect(host.textContent).toContain('Relayed');
  expect(visitor.querySelector('[aria-label="Invite writer"]')).toBeNull();
  expect(guest.querySelector('[aria-label="Remove Kim"]')).toBeNull();
  vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  click(button(host, 'Remove Kim'));
  expect(a.readyState).toBe('open');
  click(button(host, 'Remove Kim'));
  await settle(
    () =>
      visitor.textContent.includes('The session ended') && guest.querySelectorAll('.together-writers li').length === 2,
  );
  expect(host.textContent).not.toContain('Relayed');
  expect(editors.get('Kim')?.getSnapshot().finished).toBe(true);
  await edit(' still working');
  expect(editors.get('Host')!.source()).toBe(project.source + ' still working');
});

it('keeps the host journal when a guest disconnects while the final save is in flight', async () => {
  const { host, edit, save, synced, onClose } = await pair();
  await edit(' final');
  let done!: () => void;
  save.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      done = resolve;
    }),
  );
  click(button(host, 'Finish'));
  await settle(synced);
  click(button(host, 'Save and finish'));
  act(() => peers[0]!.onState({ phase: 'reconnecting', manual: false }));
  expect(host.textContent).toContain('A guest is offline');
  await act(async () => done());
  await settle(() => onClose.mock.calls.length === 1);
  const local = (await listDrafts()).find((r) => r.host);
  expect(local?.savedSource).toBe(project.source + ' final');
});

it('retains the recovered host history through a save and finish so a missing guest can rejoin later', async () => {
  const connect = async (host: SharedDraft, guest: SharedDraft) => {
    const a = new Pipe();
    const b = new Pipe();
    a.peer = b;
    b.peer = a;
    host.connect(a as unknown as RTCDataChannel);
    guest.connect(b as unknown as RTCDataChannel);
    await settle(() => host.getSnapshot().synced && guest.getSnapshot().synced);
  };
  const original = new SharedDraft({ host: project, alias: 'Host' });
  const offline = new SharedDraft({ alias: 'Offline' });
  onTestFinished(() => offline.dispose());
  await connect(original, offline);
  original.disconnect();
  offline.disconnect();
  offline.text.insert(0, 'offline ');
  await Promise.all([original.flush(), offline.flush()]);
  original.dispose();

  // After reloading, the recovered host sees only the newly invited guest.
  const { host, edit, synced, onClose } = await pair({}, true);
  await edit(' online');
  click(button(host, 'Finish'));
  await settle(synced);
  expect(host.textContent).toContain('Earlier guests may still be offline');
  click(button(host, 'Save and finish'));
  await settle(() => onClose.mock.calls.length === 1);
  const record = (await listDrafts()).find((r) => r.host);
  expect(record).toMatchObject({ id: offline.getSnapshot().id, savedSource: project.source + ' online' });
  const resumed = new SharedDraft({
    host: { ...project, source: project.source + ' online' },
    recovered: record,
    alias: 'Host',
  });
  onTestFinished(() => resumed.dispose());
  await connect(resumed, offline);
  expect(resumed.source()).toBe('offline ' + project.source + ' online');
  expect(offline.source()).toBe(resumed.source());
});

it('keeps project data private and gives guests the same writing controls', async () => {
  vi.stubGlobal('innerWidth', 1330);
  const workspace = new MemoryWorkspace({ 'other.md': 'Private note', [project.path]: project.source });
  const updateSettings = vi.fn();
  const history = new UndoTree('Earlier private version');
  history.record({ from: 0, to: history.text.length, insert: project.source }, { origin: 'source' });
  const store = new CommentStore(workspace);
  const path = workspacePath(project.path);
  await store.create(
    path,
    project.source,
    { from: 0, to: 5 },
    'Private discussion',
    { actorId: 'private', displayName: 'Private author' },
    await commentRevision(project.source, null),
  );
  const { host, guest } = await pair({
    project: {
      name: 'Private project',
      history,
      threads: await store.load(path),
      entries: await listTree(workspace),
      settings: defaultSettings(),
      updateSettings,
      workspace,
      citations: [],
      branch: 'local-branch',
      gitStatus: [],
    },
  });
  for (const pane of [host, guest]) {
    for (const name of ['Find', 'Export', 'Settings', 'Statistics', 'A4 paper view', 'Visual', 'Rendered'])
      expect(button(pane, name).disabled).toBe(false);
    expect(pane.querySelector('.shared-tools')).toBeNull();
    expect(pane.querySelector('.app .workspace .pane.source-pane')).toBeTruthy();
    expect(pane.querySelector('.viewer-toolbar .segmented')).toBeTruthy();
    click(button(pane, 'Hide source'));
    expect(pane.querySelector('.workspace.source-hidden')).toBeTruthy();
    click(button(pane, 'Show source'));
    click(button(pane, 'Find'));
    changeValue(field(pane, 'Find in source and rendered view'), 'First');
    expect(pane.textContent).toContain('1 source matches');
    click(button(pane, 'Next match'));
    click(button(pane, 'Close find'));
    click(button(pane, 'Settings'));
    expect(pane.textContent).toContain('Typography');
    changeValue(field(pane, 'Source font'), 'serif');
    expect(field(pane, 'Source font').value).toBe('serif');
    expect(pane.textContent).not.toContain('Git email');
    click(button(pane, 'Export'));
    expect(pane.textContent).toContain('DOCX');
    expect(pane.textContent).not.toContain('Beside source');
    click(button(pane, 'Statistics'));
    expect(pane.textContent).toContain('Include captions');
  }
  expect(updateSettings).toHaveBeenLastCalledWith(expect.objectContaining({ sourceFont: 'serif' }));
  expect(guest.querySelector('.file-tree')?.textContent).toBe('shared-draft.qmd');
  expect(guest.textContent).not.toContain('other.md');
  expect(guest.textContent).not.toContain('Private project');
  expect(guest.querySelector('[aria-label="History"]')).toBeNull();
  click(button(host, 'History'));
  click(host.querySelector<HTMLElement>('[data-history-id="h0"]')!);
  expect(field(host, 'Document version').value).toContain('Earlier private version');
  expect(history.currentId).not.toBe(history.rootId);
  click(button(host, 'Comments (1)'));
  click(button(guest, 'Comments'));
  for (const pane of [host, guest]) expect(pane.querySelector('.comments-panel .comment-composer')).toBeTruthy();
  changeValue(field(host, 'New comment'), 'Unsent thought');
  expect(host.textContent).toContain('Private · Read only');
  expect(host.textContent).toContain('Private discussion');
  expect(host.querySelector('[aria-label="Reply"]')).toBeNull();
  expect(guest.textContent).not.toContain('Private discussion');
  expect(guest.textContent).not.toContain('View private project comments');
  expect(editors.get('Guest')!.getSnapshot().comments).toHaveLength(0);
  click(button(host, 'Settings'));
  click(button(host, 'Comments (1)'));
  expect(field(host, 'New comment').value).toBe('Unsent thought');
  click(button(host, 'Git'));
  expect(host.textContent).toContain('local-branch');
  click(button(host, 'Citations'));
  expect(host.textContent).toContain('No BibTeX');
  click(button(host, 'other.md'));
  await settle(() => host.textContent.includes('Private note'));
  expect(guest.textContent).not.toContain('Private note');
  expect(editors.get('Guest')!.source()).toBe(project.source);
});

it('freezes the comment review, saves a reply separately and retries interrupted sidecar writes', async () => {
  const workspace = new MemoryWorkspace({ [project.path]: project.source });
  const path = workspacePath(project.path);
  const store = new CommentStore(workspace);
  const saveComments = vi
    .fn<NonNullable<HostDocument['saveComments']>>()
    .mockImplementation(async (source, threads) => {
      await persistReviewComments(store, path, source, threads, null);
    });
  const { host, guest, onClose, synced } = await pair({ saveComments });
  const draft = editors.get('Host')!;
  const remote = editors.get('Guest')!;
  click(button(guest, 'Comments'));
  changeValue(field(guest, 'New comment'), 'Keep this draft');
  click(button(guest, 'Close Comments panel'));
  click(button(guest, 'Comments'));
  expect(field(guest, 'New comment').value).toBe('Keep this draft');
  expect(button(guest, 'Add comment').disabled).toBe(true);
  expect(guest.textContent).toContain('Click a spot or select text');
  click(button(guest, 'Find'));
  changeValue(field(guest, 'Find in source and rendered view'), 'First');
  click(button(guest, 'Next match'));
  click(button(guest, 'Close find'));
  click(button(guest, 'Add comment'));
  await settle(() => synced() && draft.getSnapshot().pendingComments === 1);
  click(button(host, 'Comments (1)'));
  expect(host.textContent).toContain('Keep this draft');
  click(button(host, 'Review & save'));
  changeValue(field(guest, 'Reply'), 'Later reply');
  click(button(guest, 'Send'));
  await settle(() => synced() && draft.getSnapshot().pendingComments === 2);
  expect(host.querySelector('dialog')?.textContent).not.toContain('Later reply');
  click(button(host, 'Save reviewed version'));
  await settle(() => !host.querySelector('dialog') && remote.getSnapshot().pendingComments === 1);
  expect((await store.load(path))[0]?.messages.map((m) => m.body)).toEqual(['Keep this draft']);
  expect((await store.load(path))[0]?.selector.exact).toBe('First');
  expect(button(host, 'Review & save').disabled).toBe(false);
  await act(async () => {
    await draft.addComment({ from: 6, to: 8 }, 'After CRLF');
  });
  await settle(synced);
  saveComments.mockImplementationOnce(async (source, threads) => {
    await persistReviewComments(store, path, source, threads, null);
    throw new Error('Temporary interruption');
  });
  click(button(host, 'Finish'));
  await settle(synced);
  click(button(host, 'Save and finish'));
  await settle(() => host.textContent.includes('Comments are still pending'));
  expect(draft.getSnapshot().saved).toBe(false);
  click(button(host, 'Retry save'));
  await settle(() => onClose.mock.calls.length === 1);
  const threads = await store.load(path);
  expect(threads).toHaveLength(2);
  expect(threads[0]!.messages.map((message) => message.body)).toEqual(['Keep this draft', 'Later reply']);
  expect(threads[1]!.selector).toMatchObject({ from: 7, to: 9, exact: '🌱' });
  expect(locateComments(project.source, threads).orphans).toEqual([]);
  expect(threads[0]!.messages[0]!.author).toMatchObject({
    displayName: 'Guest',
    actorId: expect.stringMatching(/^shared:/),
  });
  expect(await workspace.readFile(path)).toBe(project.source);
  expect(remote.getSnapshot().saved).toBe(true);
});

const previewHeader = Uint8Array.of(
  137,
  80,
  78,
  71,
  13,
  10,
  26,
  10,
  0,
  0,
  0,
  13,
  73,
  72,
  68,
  82,
  0,
  0,
  0,
  1,
  0,
  0,
  0,
  1,
);

it.each([1024, 10_100_000])('checks the combined relay size for two %i-byte previews', async (size) => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:local');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const { host } = await pair();
  const images = ['a.png', 'b.png'].map((reference) => {
    const bytes = new Uint8Array(size);
    bytes.set(previewHeader);
    return { reference, bytes, sourceBytes: size };
  });
  act(() => {
    peers[0]!.onState({ phase: 'connected', manual: false, route: 'Relayed' });
    editors.get('Host')!.images.share(images);
  });
  const received = () => editors.get('Guest')!.images.getSnapshot().length;
  if (size === 1024) {
    await settle(() => received() === 2);
    expect(host.textContent).not.toContain('Send previews');
  } else {
    expect(host.textContent).toContain('20.20 MB of previews');
    click(button(host, 'Skip'));
    expect(received()).toBe(0);
  }
});

it('automatically shares a large source on direct links but waits for each relay decision', async () => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:local');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const { host } = await pair();
  const add = async (name: string) => {
    const start = peers.length;
    click(button(host, 'Invite writer'));
    const visitor = mountUi(createElement(Collaboration, { invitation: '#second' })).host;
    changeValue(field(visitor, 'Display name'), name);
    click(button(visitor, 'Join'));
    const a = new Pipe(),
      b = new Pipe();
    a.peer = b;
    b.peer = a;
    act(() => {
      for (const [index, pipe] of [a, b].entries()) {
        peers[start + index]!.onState({
          phase: 'connected',
          manual: false,
          route: 'Relayed',
          peer: index ? 'Host' : name,
        });
        peers[start + index]!.onChannel(pipe as unknown as RTCDataChannel);
      }
    });
    await settle(() => editors.has(name) && [...editors.values()].every((d) => d.getSnapshot().synced));
  };
  await add('Kim');
  const bytes = previewHeader;
  act(() => editors.get('Host')!.images.share([{ reference: 'plot.png', bytes, sourceBytes: 21_000_000 }]));
  const count = (name: string) => editors.get(name)!.images.getSnapshot().length;
  await settle(() => count('Guest') === 1);
  expect(count('Kim')).toBe(0);
  expect(host.textContent).toContain('largest original 21.00 MB');
  await add('Lee');
  expect(count('Lee')).toBe(0);
  expect(host.querySelectorAll('.together-pair')).toHaveLength(2);
  click(button(element(host, '[aria-label="Connection 2"]'), 'Send previews'));
  await settle(() => count('Kim') === 1);
  expect(count('Lee')).toBe(0);
  click(button(host, 'Skip'));
  expect(host.textContent).not.toContain('Send previews');
  expect(count('Lee')).toBe(0);
});

it('shares only cited DOI details, keeping private bibliography files and uncited records on the host', async () => {
  const source = 'See [@public].';
  const record = {
    key: 'public',
    type: 'article',
    author: 'Research Group',
    authors: [{ literal: 'Research Group' }],
    title: 'Paper',
    year: '2024',
    doi: '10.1234/abc',
    raw: 'private notes',
    source: workspacePath('private.bib'),
  };
  const { edit } = await pair({
    source,
    project: {
      name: 'Private project',
      entries: [],
      settings: defaultSettings(),
      workspace: new MemoryWorkspace({ [project.path]: source }),
      citations: [record, { ...record, key: 'private', title: 'Unpublished', source: workspacePath('doi.org') }],
      branch: undefined,
      gitStatus: [],
    },
  });
  const guest = editors.get('Guest')!;
  await settle(() => guest.getSnapshot().citations.length === 1);
  expect(guest.getSnapshot().citations[0]).toMatchObject({
    key: 'public',
    doi: record.doi,
    authors: record.authors,
    title: 'Paper',
    year: '2024',
    raw: '',
  });
  const cached = vi
    .spyOn(DoiCitationResolver.prototype, 'cached')
    .mockResolvedValue('@article{new,title={New article},author={Lee, Sam},year={2025}}');
  await edit(' [@private] [@doi:10.1234/second]');
  await settle(() => guest.getSnapshot().citations.length === 2);
  expect(cached).toHaveBeenCalledOnce();
  expect(guest.getSnapshot().citations[1]).toMatchObject({
    key: 'doi:10.1234/second',
    doi: '10.1234/second',
    title: 'New article',
    raw: '',
  });
  expect(JSON.stringify(guest.getSnapshot().citations)).not.toMatch(/private|Unpublished/);
});
