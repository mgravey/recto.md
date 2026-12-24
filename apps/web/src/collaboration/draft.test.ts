import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { MAX_WRITERS, SharedDraft, validateSource, writerName } from './draft.js';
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
function connect(host: SharedDraft, guest: SharedDraft, slot = 1) {
  const a = new Link(),
    b = new Link();
  a.peer = b;
  b.peer = a;
  host.connect(a.rtc(), slot);
  guest.connect(b.rtc());
  return [a, b] as const;
}
function presence(draft: SharedDraft, id: number) {
  return [...draft.awareness.getStates().values()].find((state) => state.user?.id === id);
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
    const peer = presence(host, 1)!;
    expect(peer.user).toMatchObject({ name: 'Ben', color: '#b45221' });
    expect(Y.createAbsolutePositionFromRelativePosition(peer.cursor.head, host.doc)?.index).toBe(2);
    guest.awareness.setLocalStateField('cursor', { anchor, head: { tname: 'other', type: 'bad' } });
    await Promise.resolve();
    expect(presence(host, 1)?.cursor).toBeNull();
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

  it('merges a returning guest journal after inviting a new writer into the same draft', async () => {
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
    await synced(host, other);
    expect(other.source()).toBe(project.source);
    const original = make({ alias: 'Ben', recovered });
    connect(host, original, 2);
    await synced(host, original, other);
    expect(host.source()).toBe('remote' + project.source);
    expect(other.source()).toBe(host.source());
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
    await vi.waitFor(() => expect(a.getSnapshot()).toMatchObject({ connected: false, finished: false }));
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
    const onDeparture = vi.fn();
    const restored = make({ host: project, alias: 'D', recovered, onDeparture });
    const fresh = make({ alias: 'C' });
    connect(restored, fresh);
    await synced(restored, fresh);
    expect(fresh.source()).toBe(project.source);
    await guest.flush();
    const journal = (await listDrafts()).find((item) => item.key === guest.getSnapshot().key)!;
    const id = crypto.randomUUID();
    const unrelated = make({ alias: 'E', recovered: { ...journal, id, key: 'guest:' + id } });
    const [wire] = connect(restored, unrelated, 2);
    await vi.waitFor(() =>
      expect(onDeparture).toHaveBeenCalledWith(2, expect.stringContaining('do not match'), undefined),
    );
    expect(wire.frames.some((f) => typeof f !== 'string')).toBe(false);
    await synced(restored, fresh);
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
    const onDeparture = vi.fn();
    const host = make({ alias: 'Ada', host: { ...project, source: '' }, onDeparture });
    const guest = make({ alias: 'Ben' });
    connect(host, guest);
    await synced(host, guest);
    guest.text.insertEmbed(0, { image: 'bad' });
    await vi.waitFor(() => expect(onDeparture).toHaveBeenCalledWith(1, expect.any(String), 'Ben'));
    expect(host.getSnapshot().error).toBeUndefined();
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

describe('host-mediated group editing', () => {
  it('admits seven guests, forwards edits once to every other writer and rejects a ninth person', async () => {
    expect(MAX_WRITERS).toBe(8);
    const host = make({ alias: 'Ada', host: project });
    const guests = Array.from({ length: 7 }, (_, i) => make({ alias: i === 0 ? 'ADA' : 'Guest' }));
    const links = guests.map((guest, i) => connect(host, guest, i + 1));
    const group = [host, ...guests];
    await synced(...group);
    const roster = host.getSnapshot().writers;
    expect(roster).toHaveLength(8);
    expect(new Set(roster.map((writer) => writer.color)).size).toBe(8);
    expect(new Set(roster.map((writer) => writer.name.toLowerCase())).size).toBe(8);
    expect(roster).toContainEqual(expect.objectContaining({ id: 0, name: 'Ada' }));
    for (const [id, writer] of group.entries()) {
      expect(writer.getSnapshot().self).toBe(id);
      expect(writer.getSnapshot().writers).toHaveLength(8);
      expect(writer.getSnapshot().writers).toEqual(expect.arrayContaining(roster));
      expect(writer.source()).toBe(project.source);
      expect(writer.getSnapshot().id).toBe(host.getSnapshot().id);
    }

    const extra = new Link();
    extra.peer = new Link();
    host.connect(extra.rtc(), 8);
    expect(extra.readyState).toBe('closed');
    expect(extra.frames).toHaveLength(0);

    for (const [id, writer] of group.entries()) {
      const pointer = Y.createRelativePositionFromTypeIndex(writer.text, id);
      writer.awareness.setLocalStateField('pointer', pointer);
    }
    await vi.waitFor(() => {
      for (const viewer of group) {
        expect(viewer.awareness.getStates().size).toBe(8);
        for (const { id, color, name } of roster) {
          const state = presence(viewer, id)!;
          expect(state.user).toMatchObject({ name, color });
          expect(Y.createAbsolutePositionFromRelativePosition(state.pointer, viewer.doc)?.index).toBe(id);
        }
      }
    });
    for (const [a, b] of links) a.frames.length = b.frames.length = 0;
    for (const [id, writer] of group.entries()) writer.text.insert(0, '[' + id + ']');
    await synced(...group);
    // Same-position insert order depends on Yjs IDs. Every insertion must appear exactly once.
    const text = host.source();
    expect(text.match(/\[\d\]/g)?.sort()).toEqual(group.map((_, id) => '[' + id + ']'));
    expect(text.endsWith(project.source)).toBe(true);
    for (const writer of group) expect(writer.source()).toBe(text);
    for (const [a, b] of links) {
      expect(a.frames.filter((frame) => typeof frame !== 'string')).toHaveLength(7);
      expect(b.frames.filter((frame) => typeof frame !== 'string')).toHaveLength(1);
    }
    await Promise.all(group.map((writer) => writer.flush()));
    const records = await listDrafts();
    expect(new Set(records.map((record) => record.key)).size).toBe(8);
    expect(records.filter((record) => !record.host)).toHaveLength(7);
    expect(records.every((record) => record.source === text)).toBe(true);
  });

  it('shares scoped selections and mouse pointers with later arrivals, rejecting spoofed identities', async () => {
    const [host, guest] = writers();
    const [, fromGuest] = connect(host, guest);
    await synced(host, guest);
    const at = (index: number) => Y.createRelativePositionFromTypeIndex(guest.text, index);
    guest.awareness.setLocalStateField('cursor', { anchor: at(1), head: at(3) });
    guest.awareness.setLocalStateField('pointer', at(6));
    host.awareness.setLocalStateField('pointer', Y.createRelativePositionFromTypeIndex(host.text, 4));
    const late = make({ alias: 'Cam' });
    connect(host, late, 2);
    await synced(host, guest, late);
    const index = (position: Y.RelativePosition) =>
      Y.createAbsolutePositionFromRelativePosition(position, late.doc)?.index;
    const ben = presence(late, 1)!;
    expect(ben.user.name).toBe('Ben');
    expect([index(ben.cursor.anchor), index(ben.cursor.head), index(ben.pointer)]).toEqual([1, 3, 6]);
    expect(index(presence(late, 0)!.pointer)).toBe(4);
    late.text.insert(0, '++');
    await synced(host, guest, late);
    expect(index(presence(late, 1)!.pointer)).toBe(8);

    fromGuest.send(
      JSON.stringify({
        type: 'cursor',
        id: 0,
        slot: 0,
        name: 'Ada',
        color: 'dangerous',
        user: { id: 0, name: 'Ada' },
        anchor: at(1),
        head: at(2),
        pointer: at(3),
      }),
    );
    await vi.waitFor(() => expect(index(presence(late, 1)!.pointer)).toBe(3));
    expect(presence(late, 1)!.user).toMatchObject({ name: 'Ben', color: '#b45221' });
    expect(index(presence(late, 0)!.pointer)).toBe(6);
    guest.awareness.setLocalStateField('pointer', null);
    await vi.waitFor(() => expect(presence(late, 1)!.pointer).toBeNull());
    expect(presence(late, 1)!.cursor).toBeTruthy();
  });

  it('attributes live changes to the sending writer on every other browser and keeps clearing local', async () => {
    const [host, guest] = writers();
    const third = make({ alias: 'Cam' });
    const [, fromGuest] = connect(host, guest);
    connect(host, third, 2);
    await synced(host, guest, third);
    for (const draft of [host, guest, third]) expect(draft.changes.marks).toEqual([]);
    guest.text.insert(0, 'Ben ');
    await synced(host, guest, third);
    third.text.delete(4, 5);
    await synced(host, guest, third);
    const ben = { from: 0, to: 4, author: { name: 'Ben', id: 1 } };
    const cam = { from: 4, to: 4, deleted: 'first', author: { name: 'Cam', id: 2 } };
    expect(host.changes.marks).toMatchObject([ben, cam]);
    expect(guest.changes.marks).toMatchObject([cam]);
    expect(third.changes.marks).toMatchObject([ben]);
    third.changes.reset();
    host.text.insert(0, 'Ada ');
    await synced(host, guest, third);
    expect(third.changes.marks).toMatchObject([{ from: 0, to: 4, author: { name: 'Ada' } }]);
    expect(host.changes.marks).toMatchObject([
      { ...ben, from: 4, to: 8 },
      { ...cam, from: 8, to: 8 },
    ]);
    for (const draft of [host, guest, third]) expect(draft.source()).toBe('Ada Ben \r\nsecond\r\n');
    const late = make({ alias: 'Dan' });
    connect(host, late, 3);
    await synced(host, guest, third, late);
    expect(late.changes.marks).toEqual([]);
    fromGuest.send(JSON.stringify({ type: 'author', update: 3, id: 2 }));
    await vi.waitFor(() => expect(guest.getSnapshot().connected).toBe(false));
    expect(host.getSnapshot().writers).toHaveLength(3);
  });

  it('keeps other guests editing during a disconnect and merges the offline edits on return', async () => {
    const [host, guest] = writers();
    const other = make({ alias: 'Cam' });
    connect(host, guest);
    connect(host, other, 2);
    await synced(host, guest, other);
    host.disconnect(1);
    await vi.waitFor(() => {
      expect(guest.getSnapshot().connected).toBe(false);
      expect(other.getSnapshot().writers.map((writer) => writer.id)).not.toContain(1);
      expect(presence(other, 1)).toBeUndefined();
    });
    other.text.delete(0, 1);
    guest.text.insert(guest.text.length, 'offline');
    await synced(host, other);
    expect(host.source()).toBe('irst\r\nsecond\r\n');
    connect(host, guest);
    await synced(host, guest, other);
    expect(guest.changes.marks).toMatchObject([{ author: 'unknown', deleted: 'f' }]);
    expect(other.changes.marks).toMatchObject([{ author: 'unknown' }]);
    for (const writer of [host, guest, other]) {
      expect(writer.source()).toBe('irst\r\nsecond\r\noffline');
      expect(writer.getSnapshot().writers).toHaveLength(3);
    }
  });

  it('isolates guests who leave, try to pause the group or are removed by the host', async () => {
    const onDeparture = vi.fn();
    const host = make({ alias: 'Ada', host: project, onDeparture });
    const departing = make({ alias: 'Ben' });
    const other = make({ alias: 'Cam' });
    const invalid = make({ alias: 'Dan' });
    connect(host, departing);
    connect(host, other, 2);
    const [, attacker] = connect(host, invalid, 3);
    await synced(host, departing, other, invalid);
    departing.end();
    attacker.send(JSON.stringify({ type: 'pause', value: true, sequence: 1 }));
    await vi.waitFor(() => {
      expect(onDeparture.mock.calls.map(([slot]) => slot).sort()).toEqual([1, 3]);
      expect(other.getSnapshot().writers).toHaveLength(2);
    });
    expect(onDeparture).toHaveBeenCalledWith(3, expect.any(String), 'Dan');
    expect(host.getSnapshot()).toMatchObject({ finished: false, paused: false, error: undefined });
    const replacement = make({ alias: 'Eve' });
    connect(host, replacement);
    await synced(host, replacement, other);
    expect(other.getSnapshot().writers).toContainEqual(expect.objectContaining({ id: 1, name: 'Eve' }));
    host.remove(1);
    await vi.waitFor(() => {
      expect(replacement.getSnapshot().finished).toBe(true);
      expect(other.getSnapshot().writers).toHaveLength(2);
      expect(presence(other, 1)).toBeUndefined();
    });
    expect(onDeparture).toHaveBeenCalledTimes(2);
    other.text.insert(0, 'still here');
    await synced(host, other);
    expect(host.source()).toBe('still here' + project.source);
  });

  it('waits for the last writer to acknowledge a pause, including any outstanding edits in the final save', async () => {
    const [host, guest] = writers();
    const slow = make({ alias: 'Cam' });
    connect(host, guest);
    const [, delayed] = connect(host, slow, 2);
    await synced(host, guest, slow);
    delayed.bufferedAmount = 400000;
    slow.text.insert(0, 'last edit ');
    host.pause(true);
    await vi.waitFor(() => {
      expect(guest.getSnapshot().paused).toBe(true);
      expect(slow.getSnapshot().paused).toBe(true);
    });
    await synced(guest);
    expect(host.getSnapshot()).toMatchObject({ synced: false, paused: true, source: project.source });
    delayed.bufferedAmount = 0;
    delayed.onbufferedamountlow?.();
    await synced(host, guest, slow);
    expect(host.source()).toBe('last edit ' + project.source);
    // A replacement connection during final review must also acknowledge the pause.
    connect(host, slow, 2);
    expect(host.getSnapshot()).toMatchObject({ paused: true, synced: false });
    await synced(host, guest, slow);
    expect(slow.getSnapshot().paused).toBe(true);
    await host.saved(host.source());
    host.end();
    await vi.waitFor(() => {
      for (const writer of [guest, slow]) {
        expect(writer.getSnapshot()).toMatchObject({ finished: true, saved: true, source: host.source() });
      }
    });
  });
});
