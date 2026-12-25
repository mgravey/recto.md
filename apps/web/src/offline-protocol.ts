// Shared between the service worker (bundled separately into sw.js) and the page. Keep it dependency-free.

export interface OfflineEngine {
  /** Scope-relative URL, e.g. `assets/pandoc-abc123.wasm`. */
  readonly url: string;
  readonly bytes: number;
  readonly label: string;
}

export interface OfflineManifest {
  readonly version: string;
  /** Scope-relative URLs precached on install: the app shell, lazy chunks, fonts, icons. */
  readonly shell: readonly string[];
  /** Large export engines, cached on first use or on request from Settings. */
  readonly engines: readonly OfflineEngine[];
}

export const SHELL_CACHE_PREFIX = 'recto-shell-';
export const ENGINE_CACHE = 'recto-engines';
export const OFFLINE_MANIFEST_PATH = 'offline-manifest.json';
export const SERVICE_WORKER_PATH = 'sw.js';
/** Requests carrying this header bypass the service worker's engine cache; the page stores the response itself. */
export const PREFETCH_HEADER = 'x-recto-prefetch';

export type ServiceWorkerMessage = { readonly type: 'skip-waiting' };

export type Route = 'navigation' | 'callback' | 'shell' | 'engine' | 'network';

export const SIGN_IN_CALLBACKS = { github: 'github-callback.html', gitlab: 'oauth-callback.html' } as const;

export function shellCacheName(version: string): string {
  return `${SHELL_CACHE_PREFIX}${version}`;
}

/** Path of `url` relative to the service-worker scope, or undefined when it is outside the scope or origin. */
export function scopePath(url: URL, scope: URL): string | undefined {
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return undefined;
  return url.pathname.slice(scope.pathname.length);
}

export function routeRequest(
  request: { readonly url: string; readonly method: string; readonly mode: RequestMode; readonly prefetch: boolean },
  scope: URL,
  manifest: OfflineManifest,
): Route {
  if (request.method !== 'GET') return 'network';
  const path = scopePath(new URL(request.url), scope);
  if (path === undefined) return 'network';
  // A return from a provider is a separate document, even across shell updates.
  if (path === SIGN_IN_CALLBACKS.github || path === SIGN_IN_CALLBACKS.gitlab) return 'callback';
  // Direct links to precached files (including the agent guide) are navigations too.
  if (manifest.shell.includes(path)) return 'shell';
  // Unrecognized documents may belong to a newer deployment. Never substitute the editor for those.
  if (request.mode === 'navigate') return path === '' ? 'navigation' : 'network';
  if (manifest.engines.some((engine) => engine.url === path)) return request.prefetch ? 'network' : 'engine';
  return 'network';
}

/** All files with the same label form one download in Settings. */
export function engineLabel(fileName: string): string {
  if (/pandoc/i.test(fileName)) return 'Pandoc (HTML, DOCX and PDF export)';
  if (/typst|\.(?:ttf|otf)$/i.test(fileName)) return 'Typst (PDF export)';
  return fileName;
}
