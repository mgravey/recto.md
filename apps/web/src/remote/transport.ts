import { publicServers, type Server } from './server.js';

/** The main document keeps its narrow connect-src policy. Only this worker contacts custom servers. */
export async function serverFetch(host: Server, url: URL, init: RequestInit, signal: AbortSignal) {
  const policy = {
    mode: 'cors',
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
  } as const;
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(90_000)]);
  timeout.throwIfAborted();
  if (host.base === publicServers[host.provider] || typeof Worker === 'undefined')
    return fetch(url, { ...init, ...policy, signal: timeout });

  const worker = new Worker(new URL('./server.worker.ts', import.meta.url), { type: 'module' });
  return new Promise<Response>((resolve, reject) => {
    const cancel = () => reject(timeout.reason);
    timeout.addEventListener('abort', cancel, { once: true });
    worker.onmessage = ({ data }) => {
      timeout.removeEventListener('abort', cancel);
      if (!data || data.error) reject(new Error('Server request failed.'));
      else resolve(new Response(data.body, { status: data.status, headers: data.headers }));
    };
    worker.onerror = () => {
      timeout.removeEventListener('abort', cancel);
      reject(new Error('The server connection could not start.'));
    };
    worker.postMessage({
      host,
      url: url.href,
      method: init.method ?? 'GET',
      body: init.body,
      headers: [...new Headers(init.headers)],
    });
  }).finally(() => worker.terminate());
}
