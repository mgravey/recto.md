import { server, apiRoot } from './server.js';

declare const self: DedicatedWorkerGlobalScope;

// A single short-lived worker per self-hosted request. Enforce the destination again at the network boundary.
self.onmessage = ({ data }) => {
  void request(data).catch(() => self.postMessage({ error: true }));
};
async function request({
  host,
  url,
  method,
  headers,
  body,
}: {
  host: ReturnType<typeof server>;
  url: string;
  method: string;
  headers: [string, string][];
  body?: string;
}) {
  const destination = server(host.provider, host.base);
  const target = new URL(url);
  if (
    !target.href.startsWith(apiRoot(destination) + '/') &&
    !(host.provider === 'gitlab' && target.href === destination.base + '/oauth/token' && method === 'POST')
  )
    throw new Error('Unrecognized provider endpoint.');
  const response = await fetch(target, {
    method,
    headers,
    ...(body === undefined ? {} : { body }),
    mode: 'cors',
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
  });
  const bytes = response.body ? await response.arrayBuffer() : null;
  self.postMessage({ status: response.status, headers: [...response.headers], body: bytes }, bytes ? [bytes] : []);
}
