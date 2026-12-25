import { expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { demoRoom } from './room.js';

it('relays guest edits through the host without creating any recovery records', async () => {
  const db = new IDBFactory();
  vi.stubGlobal('indexedDB', db);
  const room = demoRoom('sample');
  try {
    await vi.waitFor(() => expect(room.every((d) => d.getSnapshot().synced)).toBe(true));
    room[1].text.insert(0, 'updated ');
    await vi.waitFor(() => expect(room[2].source()).toBe('updated sample'));
    expect(room[0].source()).toBe('updated sample');
    await Promise.all(room.map((d) => d.flush()));
    expect(await db.databases()).toEqual([]);
  } finally {
    for (const draft of room) draft.dispose();
    vi.unstubAllGlobals();
  }
});
