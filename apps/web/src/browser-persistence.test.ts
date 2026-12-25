import { afterEach, expect, it, vi } from 'vitest';
import { requestPersistentStorage } from './browser-persistence.js';

afterEach(() => vi.unstubAllGlobals());

it('asks once across browser copies, shared drafts and engine downloads even when denied', () => {
  const persist = vi.fn().mockResolvedValue(false);
  vi.stubGlobal('navigator', { storage: { persist } });
  requestPersistentStorage();
  requestPersistentStorage();
  expect(persist).toHaveBeenCalledOnce();
});

it('continues when persistence is unavailable or blocked by the browser', () => {
  vi.stubGlobal('navigator', {});
  expect(requestPersistentStorage).not.toThrow();
  vi.stubGlobal('navigator', { storage: { persist: vi.fn().mockRejectedValue(new Error('Denied')) } });
  expect(requestPersistentStorage).not.toThrow();
  vi.stubGlobal('navigator', {
    get storage() {
      throw new Error('Blocked');
    },
  });
  expect(requestPersistentStorage).not.toThrow();
});
