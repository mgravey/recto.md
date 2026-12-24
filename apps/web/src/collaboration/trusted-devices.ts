import { decode, encode, randomId, type Role } from './crypto.js';
import { writerName } from './draft-presence.js';

export interface TrustedDevice {
  id: string;
  name: string;
  created: number;
}

interface DeviceRecord extends TrustedDevice {
  key: CryptoKey;
}

const store = 'devices';
const limit = 32;
const encoded256 = /^[\w-]{43}$/;

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('recto-trusted-devices', 1);
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(new Error('Device storage is blocked in another tab.'));
    };
    request.onupgradeneeded = () => {
      request.result.createObjectStore(store, { keyPath: 'id' });
      request.result.createObjectStore('profile').put(randomId(), 'local');
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
  });
}

// Two tabs in the same profile share *all* keys and would appear to be one
// of the other writers. Compare a session-specific tag before using any keys.
export async function profileTag(context: string) {
  const db = await open();
  try {
    const id = await new Promise<string>((resolve, reject) => {
      const request = db.transaction('profile').objectStore('profile').get('local');
      request.onsuccess = () =>
        typeof request.result === 'string' ? resolve(request.result) : reject(new Error('Missing profile'));
      request.onerror = () => reject(request.error);
    });
    const input = new TextEncoder().encode(JSON.stringify(['recto-profile-1', context, id]));
    return encode(new Uint8Array(await crypto.subtle.digest('SHA-256', input)));
  } finally {
    db.close();
  }
}

// Keep the capacity check and insert in one transaction, including across tabs.
async function devices<T>(mode: IDBTransactionMode, action: (rows: DeviceRecord[], table: IDBObjectStore) => T) {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const table = tx.objectStore(store);
      const request = table.getAll(undefined, limit);
      let result: T;
      request.onsuccess = () => {
        try {
          result = action(request.result, table);
        } catch (error) {
          tx.abort();
          reject(error);
        }
      };
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error ?? new Error('Device storage unavailable.'));
    });
  } finally {
    db.close();
  }
}

export function newDeviceSecret() {
  return encode(crypto.getRandomValues(new Uint8Array(32)));
}

export async function rememberDevice(secret: string, name: string) {
  if (typeof secret !== 'string' || !encoded256.test(secret)) throw new Error('Invalid device secret.');
  const bytes = decode(secret);
  if (encode(bytes) !== secret) throw new Error('Invalid device secret.');
  const key = await crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const record: DeviceRecord = { id: randomId(), name: writerName(name), created: Date.now(), key };
  await devices('readwrite', (rows, table) => {
    if (rows.length >= limit) throw new Error('Forget a trusted device before adding another.');
    table.add(record);
  });
}

export function listDevices(): Promise<TrustedDevice[]> {
  return devices('readonly', (rows) =>
    rows.map(({ id, name, created }) => ({ id, name, created })).sort((a, b) => b.created - a.created),
  );
}

export function forgetDevice(id: string) {
  return devices('readwrite', (_, table) => {
    table.delete(id);
  });
}

// The role prevents reflection. A new transcript gives each pair a new proof,
// so the counterparty sees neither the local identifier nor a persistent tag.
function message(context: string, role: Role) {
  return new TextEncoder().encode(JSON.stringify(['recto-device-1', role, context]));
}

async function proof(key: CryptoKey, data: Uint8Array<ArrayBuffer>) {
  return encode(new Uint8Array(await crypto.subtle.sign('HMAC', key, data)));
}

export async function deviceProofs(context: string, role: Role) {
  const records = await devices('readonly', (rows) => rows);
  const data = message(context, role);
  return Promise.all(records.map(({ key }) => proof(key, data)));
}

// Keep the number of remembered browsers and their local order private.
export async function paddedDeviceProofs(context: string, role: Role) {
  const proofs = await deviceProofs(context, role).catch(() => []);
  const order = crypto.getRandomValues(new Uint32Array(limit));
  return Array.from(order, (rank, i) => ({ rank, value: proofs[i] ?? newDeviceSecret() }))
    .sort((a, b) => a.rank - b.rank)
    .map(({ value }) => value);
}

export async function matchDevice(context: string, remoteRole: Role, proofs: unknown) {
  if (!Array.isArray(proofs) || !proofs.length || proofs.length > limit) return;
  if (!proofs.every((p) => typeof p === 'string' && encoded256.test(p))) return;
  const records = await devices('readonly', (rows) => rows);
  const data = message(context, remoteRole);
  const candidates = new Set(proofs);
  const expected = await Promise.all(records.map(({ key }) => proof(key, data)));
  const match = records[expected.findIndex((value) => candidates.has(value))];
  if (!match) return;
  const reply = await proof(match.key, message(context, remoteRole === 'host' ? 'guest' : 'host'));
  return { id: match.id, name: match.name, reply };
}
