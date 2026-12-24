import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { SharedDraft, validateSource, writerName } from './draft.js';
import { listDrafts, deleteDraft } from './journal.js';
import { DraftChannel, UPDATE } from './draft-channel.js';

class Link extends EventTarget {
  readyState = 'open';
  bufferedAmount = 0;
  onbufferedamountlow?: () => void;
  onmessage?: (e: { data: unknown }) => void;
  peer!: Link;
  frames: (string | ArrayBuffer)[] = [];
  send(data: string | ArrayBuffer) {
    if (this.readyState !== 'open') throw new Error('Channel is closed');
    this.frames.push(data);
    queueMicrotask(() => this.peer.onmessage?.({ data }));
  }
  close() {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    queueMicrotask(() => this.peer?.dispatchEvent(new Event('close')));
  }
  rtc() {
    return this as unknown as RTCDataChannel;
  }
}

const project = { source: 'first\r\nsecond\r\n', workspaceId: 'a', path: 'secrets/paper.qmd' };
const live: SharedDraft[] = [];
function make(options: ConstructorParameters<typeof SharedDraft>[0]) {
  const d = new SharedDraft(options);
  live.push(d);
  return d;
}
function writers(source = project.source) {
  return [make({ host: { ...project, source }, alias: 'Ada' }), make({ alias: 'Ben' })] as const;
}
function connect(host: SharedDraft, guest: SharedDraft) {
  const a = new Link(),
    b = new Link();
  a.peer = b;
  b.peer = a;
  host.connect(a.rtc());
  guest.connect(b.rtc());
  return [a, b] as const;
}
async function synced(...drafts: SharedDraft[]) {
  await vi.waitFor(
    () => {
      for (const d of drafts) {
        expect(d.getSnapshot().error).toBeUndefined();
        expect(d.getSnapshot().synced).toBe(true);
      }
    },
    { interval: 5 },
  );
}

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
});
afterEach(() => {
  for (const d of live) d.dispose();
  live.length = 0;
  vi.unstubAllGlobals();
});

describe('single document replication', () => {
  it('initializes exactly once, omits project identity and confirms deletions and pause on both sides', async () => {
    const [host, guest] = writers();
    const [a] = connect(host, guest);
    expect(guest.getSnapshot().ready).toBe(false);
    await synced(host, guest);
    expect(guest.source()).toBe(project.source);
    expect(guest.text.toString()).toBe('first\nsecond\n');
    expect(guest.getSnapshot()).toMatchObject({ extension: 'qmd', ready: true, peer: 'Ada', saved: true });
    expect(a.frames.join('')).not.toContain('secrets');
    const before = Y.encodeStateVector(host.doc);
    host.text.delete(0, 1);
    expect(host.getSnapshot().synced).toBe(false);
    expect(Y.encodeStateVector(host.doc)).toEqual(before);
    await synced(host, guest);
    expect(guest.getSnapshot().saved).toBe(false);
    expect(guest.source()).toBe('irst\r\nsecond\r\n');
    host.pause(true);
    expect(host.getSnapshot()).toMatchObject({ paused: true, synced: false });
    await synced(host, guest);
    expect(guest.getSnapshot().paused).toBe(true);
    host.pause(false);
    await synced(host, guest);
    expect(guest.getSnapshot().paused).toBe(false);
    host.end();
    await vi.waitFor(() =>
      expect(guest.getSnapshot()).toMatchObject({ connected: false, finished: true, synced: false }),
    );
    expect(host.getSnapshot().finished).toBe(true);
  });

  it('handles chunked data, bounded backpressure, simultaneous edits and local undo', async () => {
    const source = '🌊'.repeat(22000);
    const [host, guest] = writers(source);
    const [a, b] = connect(host, guest);
    a.bufferedAmount = 400000;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(a.frames).toHaveLength(0);
    a.bufferedAmount = 0;
    a.onbufferedamountlow?.();
    await synced(host, guest);
    expect(a.frames.filter((f) => typeof f !== 'string')).toHaveLength(12);
    expect(guest.source()).toBe(source);
    const undo = new Y.UndoManager(host.text);
    host.text.insert(0, 'start');
    guest.text.insert(guest.text.length, '終');
    await synced(host, guest);
    expect(host.source()).toBe('start' + source + '終');
    undo.undo();
    await synced(host, guest);
    expect(guest.source()).toBe(source + '終');
    expect(host.source()).toBe(guest.source());
    expect(b.frames.some((f) => typeof f === 'string' && f.includes('ack'))).toBe(true);
  });

  it('removes controls from names and transmits only trusted relative cursors and colors', async () => {
    expect(writerName(' \t\n\u202e')).toBe('Writer');
    expect(writerName('x'.repeat(200))).toHaveLength(40);
    const [host, guest] = writers();
    connect(host, guest);
    await synced(host, guest);
    guest.awareness.setLocalStateField('user', { name: 'bad', color: 'url(unsafe)' });
    const anchor = Y.createRelativePositionFromTypeIndex(guest.text, 2);
    guest.awareness.setLocalStateField('cursor', { anchor, head: anchor });
    await Promise.resolve();
    const peer = host.awareness.states.get(-1)!;
    expect(peer.user).toMatchObject({ name: 'Ben', color: '#b45221' });
    expect(Y.createAbsolutePositionFromRelativePosition(peer.cursor.head, host.doc)?.index).toBe(2);
    guest.awareness.setLocalStateField('cursor', { anchor, head: { tname: 'other', type: 'bad' } });
    await Promise.resolve();
    expect(host.awareness.states.get(-1)?.cursor).toBeNull();
    host.disconnect();
    expect(host.awareness.states.size).toBe(1);
  });

  it('matches exact save receipts even as more changes arrive', async () => {
    const [host, guest] = writers('baseline');
    connect(host, guest);
    await synced(host, guest);
    guest.text.insert(0, 'one');
    await synced(host, guest);
    const captured = host.source();
    const save = host.saved(captured);
    guest.text.insert(0, 'two');
    await save;
    await synced(host, guest);
    expect(host.getSnapshot().saved).toBe(false);
    expect(guest.getSnapshot().saved).toBe(false);
    await host.saved(host.source());
    await vi.waitFor(() => expect(guest.getSnapshot().saved).toBe(true));
    expect((await listDrafts()).find((item) => item.host)?.savedSource).toBe('twoonebaseline');
  });

  it('accepts a final host save immediately followed by finish and clears only completed copies', async () => {
    const [host, guest] = writers();
    connect(host, guest);
    await synced(host, guest);
    guest.text.insert(0, 'updated');
    await synced(host, guest);
    await host.saved(host.source());
    host.end();
    await vi.waitFor(() => expect(guest.getSnapshot()).toMatchObject({ finished: true, saved: true }));
    await Promise.all([host.flush(), guest.flush()]);
    expect(await listDrafts()).toHaveLength(2);
    await host.clearSavedCopy();
    await guest.clearSavedCopy();
    expect(await listDrafts()).toHaveLength(0);
    const [unsaved] = writers();
    unsaved.text.insert(0, 'unsaved');
    unsaved.end();
    await unsaved.flush();
    await unsaved.clearSavedCopy();
    expect((await listDrafts())[0]?.source).toBe(unsaved.source());
  });

  it('re-pairs a disconnected host with the guest journal, rejecting a fresh guest', async () => {
    const [host, guest] = writers();
    connect(host, guest);
    await synced(host, guest);
    host.disconnect();
    guest.disconnect();
    guest.text.insert(0, 'remote');
    await guest.flush();
    const recovered = (await listDrafts()).find((record) => !record.host)!;
    guest.dispose();
    const other = make({ alias: 'X' });
    connect(host, other);
    await vi.waitFor(() => expect(host.getSnapshot().error).toMatch('do not match'));
    const original = make({ alias: 'Ben', recovered });
    connect(host, original);
    await synced(host, original);
    expect(host.source()).toBe('remote' + project.source);
  });

  it('converges on a fresh channel after overlapping offline changes, reload and a deletion', async () => {
    const [host, guest] = writers();
    connect(host, guest);
    await synced(host, guest);
    host.disconnect();
    guest.disconnect();
    host.text.insert(2, 'mine');
    guest.text.insert(2, 'theirs');
    guest.text.delete(0, 1);
    await Promise.all([host.flush(), guest.flush()]);
    expect(host.getSnapshot().stored).toBe(true);
    const records = await listDrafts();
    expect(records).toHaveLength(2);
    const original = records.find((r) => r.host)!;
    const visitor = records.find((r) => !r.host)!;
    expect(visitor.host).toBeUndefined();
    expect(visitor.source).toContain('theirs');
    host.dispose();
    guest.dispose();
    const a = make({ host: project, alias: 'A', recovered: original });
    const b = make({ alias: 'B', recovered: visitor });
    connect(a, b);
    await synced(a, b);
    expect(a.source()).toBe(b.source());
    expect(a.source()).toMatch(/^i(minetheirs|theirsmine)rst\r\nsecond\r\n$/);
    b.end();
    await vi.waitFor(() => expect(a.getSnapshot().finished).toBe(true));
    await Promise.all([a.flush(), b.flush()]);
    await deleteDraft(visitor.key);
    expect((await listDrafts()).map((r) => r.key)).toEqual([original.key]);
  });

  it('rejects resuming a different file, a changed host baseline, or an unrelated guest', async () => {
    const [host, guest] = writers();
    connect(host, guest);
    await synced(host, guest);
    await host.flush();
    const recovered = (await listDrafts()).find((item) => item.host)!;
    for (const change of [{ source: 'different' }, { workspaceId: 'b' }, { path: 'new.md' }]) {
      expect(() => make({ alias: 'A', host: { ...project, ...change }, recovered })).toThrow('do not match');
    }
    expect(() => make({ alias: 'A', recovered })).toThrow('do not match');
    expect(() => make({ alias: 'A', host: project, recovered: { ...recovered, source: 'untrusted' } })).toThrow(
      'damaged',
    );
    const fresh = make({ alias: 'C' });
    const restored = make({ host: project, alias: 'D', recovered });
    const [wire] = connect(restored, fresh);
    await vi.waitFor(() => expect(restored.getSnapshot().error).toMatch('do not match'));
    expect(wire.frames.some((f) => typeof f !== 'string')).toBe(false);
    expect(fresh.source()).toBe('');
  });

  it('avoids losing a newer journal when another tab edits the same recovery copy', async () => {
    const [host] = writers();
    host.text.insert(0, 'seed');
    await host.flush();
    const [recovered] = await listDrafts();
    const other = make({ host: project, alias: 'other', recovered });
    host.text.insert(0, 'host');
    await host.flush();
    await expect(deleteDraft(recovered!.key, recovered!.version)).rejects.toThrow('another tab');
    other.text.insert(0, 'other');
    await other.flush();
    expect(other.getSnapshot().storageError).toContain('Download');
    expect(other.getSnapshot().stored).toBe(false);
    expect((await listDrafts())[0]?.source).toBe(host.source());
  });

  it('fails softly on storage loss and allows another flush', async () => {
    const [host] = writers();
    const callback = vi.fn();
    const unsubscribe = host.subscribe(callback);
    host.text.insert(0, 'more');
    vi.stubGlobal('indexedDB', undefined);
    await host.flush();
    expect(host.getSnapshot().storageError).toBeTruthy();
    expect(host.getSnapshot().stored).toBe(false);
    expect(callback).toHaveBeenCalled();
    unsubscribe();
    vi.stubGlobal('indexedDB', new IDBFactory());
    await Promise.all([host.flush(), host.flush()]);
    expect(host.getSnapshot()).toMatchObject({ storageError: undefined, stored: true });
  });

  it('limits unsupported sources and rejects non-text operations without changing the manuscript', async () => {
    expect(() => validateSource('a\r\nb\n')).toThrow('line endings');
    expect(() => validateSource('a\r')).toThrow('line endings');
    expect(() => validateSource('x'.repeat(3 * 1024 * 1024))).toThrow('2 million');
    const [host, guest] = writers('');
    connect(host, guest);
    await synced(host, guest);
    guest.text.insertEmbed(0, { image: 'bad' });
    await vi.waitFor(() => expect(host.getSnapshot().error).toBeTruthy());
    expect(host.source()).toBe('');
    expect(host.getSnapshot().connected).toBe(false);
  });

  it('fails closed on malformed control messages and malformed or oversized frames', () => {
    const a = new Link();
    const problem = vi.fn(),
      message = vi.fn();
    const channel = new DraftChannel(a.rtc(), message, message, vi.fn(), problem);
    for (const data of [
      'bad JSON',
      'x'.repeat(8300),
      new Uint8Array([0x82, 1]).buffer,
      new ArrayBuffer(9000),
      new ArrayBuffer(0),
    ]) {
      a.onmessage?.({ data });
    }
    channel.sendBinary(UPDATE, new Uint8Array(8 * 1024 * 1024 + 1));
    expect(problem).toHaveBeenCalledTimes(6);
    expect(message).not.toHaveBeenCalled();
    channel.close();
  });
});
