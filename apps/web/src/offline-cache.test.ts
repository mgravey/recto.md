import { expect, it, vi } from 'vitest';
import { downloadEngines, engineDownloads, engineStatus, loadOfflineManifest, removeEngines } from './offline.js';
import { ENGINE_CACHE, PREFETCH_HEADER, type OfflineManifest } from './offline-protocol.js';

// Node environment: Response, Blob and fetch share one realm here (jsdom's Blob does not mix with Node's Response).

class FakeCache {
  entries = new Map<string, Response>();
  async match(url: string) {
    return this.entries.get(url);
  }
  async put(url: string, response: Response) {
    this.entries.set(url, response);
  }
}

function fakeStorage() {
  const caches = new Map<string, FakeCache>();
  return {
    caches,
    storage: {
      open: vi.fn(async (name: string) => caches.get(name) ?? caches.set(name, new FakeCache()).get(name)!),
      delete: vi.fn(async (name: string) => caches.delete(name)),
    } as unknown as CacheStorage,
  };
}

const manifest: OfflineManifest = {
  version: 'v1',
  shell: [],
  engines: [
    { url: 'assets/pandoc.wasm', bytes: 6, label: 'Pandoc' },
    { url: 'assets/typst.wasm', bytes: 4, label: 'Typst' },
  ],
};

it('reports one PDF download until the compiler and every font are stored', () => {
  const files = [
    { ...manifest.engines[0]!, cached: true },
    { ...manifest.engines[1]!, cached: true },
    { label: 'Typst', url: 'text.ttf', bytes: 20, cached: false },
    { label: 'Typst', url: 'math.otf', bytes: 30, cached: false },
  ];
  expect(engineDownloads(files)).toEqual([
    { label: 'Pandoc', bytes: 0 },
    { label: 'Typst', bytes: 50 },
  ]);
  expect(engineDownloads(files.map((file) => ({ ...file, cached: true })))[1]?.bytes).toBe(0);
});

it('matches shell files and cached PDF fonts by URL even when the host varies on Origin', async () => {
  const scope = 'https://example.test/recto/';
  const url = new URL('assets/example.js', scope).href;
  const font = { url: 'assets/math.otf', label: 'Typst', bytes: 42 };
  const fontUrl = new URL(font.url, scope).href;
  const cached = new Response('example', { headers: { Vary: 'Origin' } });
  const match = vi.fn(async (key: Request | string) => (key === url ? cached : undefined));
  const cachedFont = new Response('font', { headers: { Vary: 'Origin' } });
  const fontMatch = vi.fn(async (key: Request | string) => (key === fontUrl ? cachedFont : undefined));
  const network = vi.fn(async () => {
    throw new Error('offline');
  });
  const worker = new EventTarget();
  vi.stubGlobal('self', Object.assign(worker, { registration: { scope } }));
  vi.stubGlobal('__RECTO_OFFLINE_MANIFEST__', { ...manifest, shell: ['assets/example.js'], engines: [font] });
  vi.stubGlobal('caches', { match, open: async () => ({ match: fontMatch }) });
  vi.stubGlobal('fetch', network);
  try {
    await import('./service-worker.js');
    const request = new Request(url, { headers: { Origin: new URL(scope).origin } });
    const respondWith = vi.fn<(response: Promise<Response>) => void>();
    worker.dispatchEvent(Object.assign(new Event('fetch'), { request, respondWith }));
    await expect(respondWith.mock.calls[0]?.[0]).resolves.toBe(cached);
    const fontRequest = new Request(fontUrl, { headers: { Origin: new URL(scope).origin } });
    worker.dispatchEvent(Object.assign(new Event('fetch'), { request: fontRequest, respondWith }));
    await expect(respondWith.mock.calls[1]?.[0]).resolves.toBe(cachedFont);
    expect(network).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('loads the manifest and reports which engines are stored', async () => {
  const fetcher = vi.fn(async () => Response.json(manifest)) as unknown as typeof fetch;
  expect(await loadOfflineManifest(fetcher)).toEqual(manifest);
  expect(await loadOfflineManifest(async () => new Response('', { status: 404 }))).toBeUndefined();
  expect(
    await loadOfflineManifest(async () => {
      throw new TypeError('offline');
    }),
  ).toBeUndefined();

  const { storage, caches } = fakeStorage();
  await (await storage.open(ENGINE_CACHE)).put('assets/typst.wasm', new Response('x'));
  const status = await engineStatus(manifest, storage);
  expect(status.map((engine) => engine.cached)).toEqual([false, true]);
  await removeEngines(storage);
  expect(caches.has(ENGINE_CACHE)).toBe(false);
});

it('downloads only missing engines with progress, bypassing the worker cache', async () => {
  const { storage, caches } = fakeStorage();
  const fetcher = vi.fn(async () => new Response(new Uint8Array([1, 2, 3, 4, 5, 6]))) as unknown as typeof fetch;
  const progress: number[] = [];
  await downloadEngines(
    [
      { ...manifest.engines[0]!, cached: false },
      { ...manifest.engines[1]!, cached: true },
    ],
    (value) => progress.push(value),
    undefined,
    storage,
    fetcher,
  );
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher).toHaveBeenCalledWith(
    'assets/pandoc.wasm',
    expect.objectContaining({ headers: { [PREFETCH_HEADER]: '1' } }),
  );
  expect(progress[0]).toBe(0);
  expect(progress.at(-1)).toBe(1);
  const stored = await caches.get(ENGINE_CACHE)!.match('assets/pandoc.wasm');
  expect(new Uint8Array(await stored!.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4, 5, 6]));
});

it('fails clearly on HTTP errors and does nothing when everything is stored', async () => {
  const { storage } = fakeStorage();
  const failing = (async () => new Response('', { status: 503 })) as typeof fetch;
  await expect(
    downloadEngines([{ ...manifest.engines[0]!, cached: false }], () => undefined, undefined, storage, failing),
  ).rejects.toThrow('Could not download Pandoc (HTTP 503).');
  const fetcher = vi.fn() as unknown as typeof fetch;
  await downloadEngines([{ ...manifest.engines[0]!, cached: true }], () => undefined, undefined, storage, fetcher);
  expect(fetcher).not.toHaveBeenCalled();
});
