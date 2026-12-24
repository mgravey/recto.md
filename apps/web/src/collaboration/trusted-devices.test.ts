import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  deviceProofs,
  forgetDevice,
  listDevices,
  matchDevice,
  newDeviceSecret,
  paddedDeviceProofs,
  rememberDevice,
} from './trusted-devices.js';

const transcript = JSON.stringify(['room', 'offer', 'answer']);

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it('matches only the shared pair in two separate browser registries, even when roles change', async () => {
  const first = indexedDB;
  const second = new IDBFactory();
  const secret = newDeviceSecret();
  expect(await deviceProofs(transcript, 'guest')).toEqual([]);
  await rememberDevice(newDeviceSecret(), 'Other');
  await rememberDevice(secret, 'Ben');
  const proofs = await deviceProofs(transcript, 'host');
  expect(proofs).toHaveLength(2);
  expect(proofs).not.toContain(secret);

  vi.stubGlobal('indexedDB', second);
  await rememberDevice(newDeviceSecret(), 'Ada');
  expect(await matchDevice(transcript, 'host', proofs)).toBeUndefined();
  await rememberDevice(secret, 'Ada');
  const host = await matchDevice(transcript, 'host', proofs);
  expect(host?.name).toBe('Ada');
  expect(await matchDevice(transcript, 'guest', proofs)).toBeUndefined();
  expect(await matchDevice(transcript + 'changed', 'host', proofs)).toBeUndefined();
  const reversed = await deviceProofs('different project', 'host');

  vi.stubGlobal('indexedDB', first);
  const guest = await matchDevice(transcript, 'guest', [host?.reply]);
  expect(guest?.name).toBe('Ben');
  expect(guest?.id).not.toBe(host?.id);
  expect(proofs).toContain(guest?.reply);
  expect(await matchDevice('different project', 'host', reversed)).toMatchObject({ name: 'Ben' });
  await forgetDevice(guest!.id);
  expect(await matchDevice(transcript, 'guest', [host?.reply])).toBeUndefined();
  expect(await listDevices()).toMatchObject([{ name: 'Other' }]);
});

it('stores a non-extractable CryptoKey and returns only the local label and metadata', async () => {
  const secret = newDeviceSecret();
  await rememberDevice(secret, '  A\u202ed\u0000a ');
  const devices = await listDevices();
  expect(devices).toEqual([{ name: 'Ada', id: expect.any(String), created: expect.any(Number) }]);
  const row = await new Promise<{ key: CryptoKey }>((resolve, reject) => {
    const request = indexedDB.open('recto-trusted-devices');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const read = request.result.transaction('devices').objectStore('devices').get(devices[0]!.id);
      read.onsuccess = () => resolve(read.result);
      read.onerror = () => reject(read.error);
      request.result.close();
    };
  });
  expect(row).toEqual({ ...devices[0], key: expect.anything() });
  expect(row.key.extractable).toBe(false);
  await expect(crypto.subtle.exportKey('raw', row.key)).rejects.toThrow();
});

it('pads fresh, enrolled and unavailable registries to the same size without reusing padding', async () => {
  const empty = await paddedDeviceProofs(transcript, 'guest');
  await rememberDevice(newDeviceSecret(), 'Ada');
  const first = await paddedDeviceProofs(transcript, 'guest');
  const second = await paddedDeviceProofs(transcript, 'guest');
  expect(first.filter((value) => second.includes(value))).toEqual(await deviceProofs(transcript, 'guest'));
  expect(await matchDevice(transcript, 'guest', first)).toMatchObject({ name: 'Ada' });
  expect(await matchDevice(transcript, 'guest', empty)).toBeUndefined();
  vi.stubGlobal('indexedDB', undefined);
  const unavailable = await paddedDeviceProofs(transcript, 'guest');
  for (const batch of [empty, first, second, unavailable]) {
    expect(batch).toHaveLength(32);
    expect(new Set(batch).size).toBe(32);
    expect(batch.every((value) => /^[\w-]{43}$/.test(value))).toBe(true);
  }
});

it('rejects malformed or oversized proof sets, non-canonical secrets and unavailable storage', async () => {
  await expect(rememberDevice('', 'Ben')).rejects.toThrow('Invalid');
  await expect(rememberDevice('B'.repeat(43), 'Ben')).rejects.toThrow('Invalid');
  await rememberDevice(newDeviceSecret(), 'Ben');
  const [proof] = await deviceProofs(transcript, 'host');
  for (const invalid of [null, [], proof, [proof, 1], [proof, 'x'.repeat(44)], Array(33).fill(proof)]) {
    expect(await matchDevice(transcript, 'host', invalid)).toBeUndefined();
  }
  vi.stubGlobal('indexedDB', undefined);
  await expect(deviceProofs(transcript, 'host')).rejects.toThrow();
  await expect(rememberDevice(newDeviceSecret(), 'Ben')).rejects.toThrow();
});

it('enforces the limit across concurrent writes and allows replacing a forgotten browser', async () => {
  const attempts = await Promise.allSettled(Array.from({ length: 33 }, () => rememberDevice(newDeviceSecret(), 'Ben')));
  expect(attempts.filter((a) => a.status === 'rejected')).toHaveLength(1);
  const devices = await listDevices();
  expect(devices).toHaveLength(32);
  await forgetDevice(devices[0]!.id);
  await rememberDevice(newDeviceSecret(), 'New device');
  expect(await listDevices()).toHaveLength(32);
});

it('allows immediate fallback when storage is blocked and closes a late connection', async () => {
  const close = vi.fn();
  const request = { result: { close }, onblocked: () => {}, onsuccess: () => {} };
  vi.stubGlobal('indexedDB', { open: () => request });
  const pending = listDevices();
  request.onblocked();
  await expect(pending).rejects.toThrow('blocked');
  request.onsuccess();
  expect(close).toHaveBeenCalledOnce();
});
