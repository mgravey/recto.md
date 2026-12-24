import { expect, it } from 'vitest';
import { engineLabel, routeRequest, scopePath, type OfflineManifest } from './offline-protocol.js';

const scope = new URL('https://www.example.com/recto/');
const manifest: OfflineManifest = {
  version: 'v1',
  shell: ['index.html', 'assets/index-abc.js', 'favicon.svg', 'agent-guide.md', 'llms.txt'],
  engines: [{ url: 'assets/pandoc-abc.wasm', bytes: 10, label: 'Pandoc' }],
};
const route = (url: string, init: Partial<{ method: string; mode: RequestMode; prefetch: boolean }> = {}) =>
  routeRequest({ url, method: 'GET', mode: 'cors', prefetch: false, ...init }, scope, manifest);

it('resolves paths only inside the service-worker scope', () => {
  expect(scopePath(new URL('https://www.example.com/recto/assets/a.js'), scope)).toBe('assets/a.js');
  expect(scopePath(new URL('https://www.example.com/other/a.js'), scope)).toBeUndefined();
  expect(scopePath(new URL('https://cdn.example.com/recto/a.js'), scope)).toBeUndefined();
});

it.each(['agent-guide.md', 'llms.txt', 'agent-guide.md?v=2'])(
  'serves the precached file when navigating to %s',
  (path) => {
    expect(route(new URL(path, scope).href, { mode: 'navigate' })).toBe('shell');
  },
);

it('routes navigations, shell assets, engines and everything else', () => {
  expect(route('https://www.example.com/recto/', { mode: 'navigate' })).toBe('navigation');
  expect(route('https://www.example.com/recto/?example', { mode: 'navigate' })).toBe('navigation');
  expect(route('https://www.example.com/recto/index.html?example', { mode: 'navigate' })).toBe('shell');
  expect(route('https://www.example.com/recto/assets/index-abc.js')).toBe('shell');
  expect(route('https://www.example.com/recto/assets/index-abc.js?v=2')).toBe('shell');
  expect(route('https://www.example.com/recto/assets/pandoc-abc.wasm')).toBe('engine');
  expect(route('https://www.example.com/recto/assets/new-chunk.js')).toBe('network');
  expect(route('https://images.example.org/figure.png')).toBe('network');
});

it.each(['github-callback.html', 'oauth-callback.html'])(
  'keeps %s separate from the editor even when the offline shell predates sign-in',
  (file) => {
    const request = {
      url: new URL(file + '?code=dummy&state=state&iss=https%3A%2F%2Fgithub.com', scope).href,
      method: 'GET',
      mode: 'navigate' as const,
      prefetch: false,
    };
    expect(routeRequest(request, scope, manifest)).toBe('callback');
    expect(routeRequest(request, scope, { ...manifest, shell: [...manifest.shell, file] })).toBe('callback');
    expect(routeRequest({ ...request, method: 'POST' }, scope, manifest)).toBe('network');
  },
);

it('allows navigations to new documents and API paths to reach the server', () => {
  for (const path of ['future.html?code=dummy', 'api/github-oauth', 'other/github-callback.html'])
    expect(route(new URL(path, scope).href, { mode: 'navigate' })).toBe('network');
});

it('never intercepts writes, foreign navigations or explicit engine prefetches', () => {
  expect(route('https://www.example.com/recto/index.html', { method: 'POST' })).toBe('network');
  expect(route('https://www.example.com/elsewhere/', { mode: 'navigate' })).toBe('network');
  expect(route('https://www.example.com/recto/assets/pandoc-abc.wasm', { prefetch: true })).toBe('network');
});

it('labels the known export engines', () => {
  expect(engineLabel('assets/pandoc-x.wasm')).toMatch(/Pandoc/);
  expect(engineLabel('assets/typst_ts_web_compiler_bg-x.wasm')).toMatch(/Typst/);
  expect(engineLabel('assets/other.wasm')).toBe('assets/other.wasm');
});
