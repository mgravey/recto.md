let requested: StorageManager | undefined;

/** Storage persistence is origin-wide. Ask once per page and never block a save on the browser's decision. */
export function requestPersistentStorage() {
  try {
    const storage = globalThis.navigator?.storage;
    if (!storage?.persist || requested === storage) return;
    requested = storage;
    void storage.persist().catch(() => undefined);
  } catch {
    // Private browsing and restrictive policies can throw before returning a promise.
  }
}
