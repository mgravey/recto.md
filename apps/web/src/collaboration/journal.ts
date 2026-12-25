import type { CommentEntry } from './draft-comments.js';

/** A single atomic Yjs checkpoint per writer, independent of ordinary workspace recovery.
 * The key contains no invitation, and only the host's record names a project. */
export interface DraftRecord {
  key: string;
  id: string;
  alias?: string;
  host?: { workspaceId: string; path: string };
  extension: 'md' | 'qmd';
  crlf: boolean;
  seed: string;
  state: Uint8Array;
  source: string;
  comments?: readonly CommentEntry[];
  savedSource: string;
  savedDigest: string;
  updatedAt: number;
  version: number;
}

const store = 'drafts';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('recto-shared-drafts', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(store, { keyPath: 'key' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transaction<T>(mode: IDBTransactionMode, action: (table: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(store, mode);
      tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('The saved draft has changed in another tab.'));
      const request = action(tx.objectStore(store));
      tx.oncomplete = () => resolve(request.result);
    });
  } finally {
    db.close();
  }
}

export async function listDrafts(): Promise<DraftRecord[]> {
  const records = await transaction('readonly', (table) => table.getAll());
  return records
    .filter(
      (r): r is DraftRecord =>
        typeof r?.key === 'string' &&
        typeof r.source === 'string' &&
        typeof r.id === 'string' &&
        (!r.host || (typeof r.host.workspaceId === 'string' && typeof r.host.path === 'string')) &&
        (r.extension === 'md' || r.extension === 'qmd') &&
        Number.isFinite(r.updatedAt),
    )
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function deleteDraft(key: string, expectedVersion?: number): Promise<void> {
  await transaction('readwrite', (table) => {
    const request = table.get(key);
    request.onsuccess = () => {
      if (!request.result) return;
      if (expectedVersion !== undefined && request.result.version !== expectedVersion) {
        table.transaction.abort();
        return;
      }
      table.delete(key);
    };
    return request;
  });
}

export async function saveDraft(record: DraftRecord): Promise<void> {
  await transaction('readwrite', (table) => {
    const request = table.get(record.key);
    request.onsuccess = () => {
      // Both tabs can recover the same journal before either writes. Avoid clobbering
      // the newer copy or resurrecting a draft explicitly deleted in another tab.
      if ((request.result?.version ?? 0) + 1 !== record.version) {
        table.transaction.abort();
        return;
      }
      table.put(record);
    };
    return request;
  });
}
