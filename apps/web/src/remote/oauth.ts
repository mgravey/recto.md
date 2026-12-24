import applications from './oauth-apps.json';
import { SIGN_IN_CALLBACKS } from '../offline-protocol.js';
import { names, publicServers, server, type Server } from './server.js';
import { serverFetch } from './transport.js';

export type GitHubScope = '' | 'public_repo' | 'repo';

/** Only public IDs live in the static build. A custom installation never inherits the cloud app. */
export function sharedClient(host: Server) {
  const ids: Record<string, string> = applications[host.provider];
  if (host.base === publicServers[host.provider]) {
    const override =
      host.provider === 'github' ? import.meta.env.VITE_GITHUB_CLIENT_ID : import.meta.env.VITE_GITLAB_CLIENT_ID;
    if (override?.trim()) return override.trim() as string;
  }
  // The checked-in applications have callbacks registered for one deployment directory.
  if (new URL('.', window.location.href).href !== applications.site) return '';
  return ids[host.base]?.trim() ?? '';
}

function nonce() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function challenge(verifier: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

/** Keep callback addresses distinct across authorization servers, including custom deployments. */
export function callbackUrl(host: Server) {
  const url = new URL(SIGN_IN_CALLBACKS[host.provider], window.location.href);
  if (host.base !== publicServers[host.provider]) url.searchParams.set('server', host.base);
  return url.href;
}

async function approval(host: Server, clientId: string, scope: string, verifier: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const popup = window.open('about:blank', '_blank', 'popup,width=640,height=760');
  if (!popup) throw new Error('Allow pop-ups for Recto and sign in again.');
  popup.opener = null;
  const state = nonce();
  const callback = callbackUrl(host);
  const channel = new BroadcastChannel('recto-oauth-' + state);
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(600_000)]);
  try {
    const github = host.provider === 'github';
    const url = new URL(host.base + (github ? '/login/oauth/authorize' : '/oauth/authorize'));
    url.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: callback,
      ...(!github && { response_type: 'code' }),
      state,
      ...(scope && { scope }),
      code_challenge_method: 'S256',
      code_challenge: await challenge(verifier),
    }).toString();
    bounded.throwIfAborted();
    return await new Promise<string>((resolve, reject) => {
      bounded.addEventListener('abort', () => reject(bounded.reason), { once: true });
      channel.onmessage = ({ data }) => {
        if (data?.state !== state) return;
        if (data.callback !== callback || data.error || typeof data.code !== 'string' || !data.code)
          reject(new Error(names[host.provider] + ' authorization was declined or could not be verified.'));
        else resolve(data.code);
      };
      // A provider can isolate the popup with COOP, making popup.closed true before approval.
      popup.location.replace(url.href);
    });
  } finally {
    channel.close();
    popup.close();
  }
}

async function exchange(host: Server, clientId: string, scope: string, signal: AbortSignal) {
  if (!clientId.trim()) throw new Error('Sign-in is not configured for this server. Use an access token.');
  const verifier = nonce();
  const code = await approval(host, clientId, scope, verifier, signal);
  signal.throwIfAborted();
  const grant = { client_id: clientId, code, code_verifier: verifier };
  const github = host.provider === 'github';
  let response: Response;
  try {
    if (github) {
      // Only a fixed, same-origin handler may receive the GitHub code and verifier.
      response = await fetch(new URL('api/github-oauth', window.location.href), {
        method: 'POST',
        mode: 'same-origin',
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ ...grant, server: host.base }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
      });
    } else {
      response = await serverFetch(
        host,
        new URL(host.base + '/oauth/token'),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
          body: new URLSearchParams({
            ...grant,
            redirect_uri: callbackUrl(host),
            grant_type: 'authorization_code',
          }).toString(),
        },
        signal,
      );
    }
  } catch (cause) {
    signal.throwIfAborted();
    throw new Error(
      github
        ? 'The GitHub sign-in service could not be reached. Retry or use an access token.'
        : 'GitLab token exchange failed. Check the connection and that the server permits browser requests (CORS).',
      { cause },
    );
  }
  const result = response.ok ? await response.json().catch(() => undefined) : undefined;
  signal.throwIfAborted();
  if (typeof result?.access_token !== 'string' || !result.access_token)
    throw new Error(
      github
        ? 'GitHub could not finish sign-in. Check the site’s sign-in service and registered callback, or use an access token.'
        : 'GitLab could not finish sign-in. Check the Application ID, redirect URI and that Confidential is off.',
    );
  return result.access_token as string;
}

export function gitlabLogin(selected: Server, clientId: string, write: boolean, signal: AbortSignal) {
  if (selected.provider !== 'gitlab') throw new Error('Select a GitLab server.');
  return exchange(server('gitlab', selected.base), clientId, write ? 'api' : 'read_api', signal);
}

export function githubLogin(selected: Server, clientId: string, requestedScope: GitHubScope, signal: AbortSignal) {
  if (selected.provider !== 'github') throw new Error('Select a GitHub server.');
  return exchange(server('github', selected.base), clientId, clientId.startsWith('Iv') ? '' : requestedScope, signal);
}
