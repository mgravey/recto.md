import apps from '../../apps/web/src/remote/oauth-apps.json';

interface Bindings {
  RECTO_URL: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  /** A separate secret for each explicitly registered Enterprise origin. */
  GITHUB_ENTERPRISE_SECRETS?: string;
}

const cloud = 'https://github.com';
const ids: Record<string, string> = apps.github;
const responseHeaders = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

function failure(status: number) {
  // Never send provider errors, codes, credentials or exception details to the browser or a log.
  return Response.json({ error: 'github_sign_in_failed' }, { status, headers: responseHeaders });
}

// Some clients omit Content-Length. Bound the bytes read, including for a streamed body.
async function readGrant(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return failure(400);
  const buffer = new Uint8Array(4096);
  let length = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    if (chunk.value.byteLength > buffer.length - length) {
      await reader.cancel();
      return failure(413);
    }
    buffer.set(chunk.value, length);
    length += chunk.value.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(buffer.subarray(0, length))) as Record<string, unknown> | null;
  } catch {
    return failure(400);
  }
}

function registration(env: Bindings, origin: string) {
  const registeredSite = env.RECTO_URL === apps.site;
  if (origin === cloud) {
    const id = env.GITHUB_CLIENT_ID?.trim() || (registeredSite ? ids[cloud]?.trim() : undefined);
    return { base: cloud, id, secret: env.GITHUB_CLIENT_SECRET };
  }
  if (!registeredSite) return;
  // An unrecognized origin must never receive a fetch, even if the request supplies a valid public client ID.
  const base = Object.keys(ids).find((key) => key === origin);
  if (!base || !env.GITHUB_ENTERPRISE_SECRETS) return;
  const target = new URL(base);
  if (target.protocol !== 'https:' || target.origin !== base) return;
  const secrets = JSON.parse(env.GITHUB_ENTERPRISE_SECRETS);
  return { base, id: ids[base]?.trim(), secret: secrets?.[base] as unknown };
}

export default {
  async fetch(request: Request, env: Bindings): Promise<Response> {
    try {
      const site = new URL(env.RECTO_URL);
      if (
        (site.protocol !== 'https:' &&
          !(site.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(site.hostname))) ||
        site.username ||
        site.password ||
        site.search ||
        site.hash ||
        !site.pathname.endsWith('/')
      )
        return failure(503);
      if (request.url !== new URL('api/github-oauth', site).href) return failure(404);
      if (request.method !== 'POST') return failure(405);
      const source = request.headers.get('Sec-Fetch-Site');
      if (request.headers.get('Origin') !== site.origin || (source && source !== 'same-origin')) return failure(403);
      if (request.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json')
        return failure(415);
      const data = await readGrant(request);
      if (data instanceof Response) return data;
      if (
        !data ||
        typeof data.server !== 'string' ||
        typeof data.client_id !== 'string' ||
        typeof data.code !== 'string' ||
        !/^[A-Za-z0-9._~-]{1,512}$/.test(data.code) ||
        typeof data.code_verifier !== 'string' ||
        !/^[a-f0-9]{64}$/.test(data.code_verifier) ||
        Object.keys(data).length !== 4
      )
        return failure(400);

      const app = registration(env, data.server);
      if (!app?.id || app.id !== data.client_id || typeof app.secret !== 'string' || !app.secret) return failure(403);
      const callback = new URL('github-callback.html', site);
      if (app.base !== cloud) callback.searchParams.set('server', app.base);
      const upstream = await fetch(app.base + '/login/oauth/access_token', {
        method: 'POST',
        // Workers expose 3xx with "manual". Reject it below without forwarding the form or secret.
        redirect: 'manual',
        credentials: 'omit',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'Recto-OAuth',
        },
        body: new URLSearchParams({
          client_id: app.id,
          client_secret: app.secret,
          code: data.code,
          redirect_uri: callback.href,
          code_verifier: data.code_verifier,
        }),
        signal: AbortSignal.timeout(15000),
      });
      if (!upstream.ok) return failure(502);
      const grant = await upstream.json();
      if (grant?.error || typeof grant?.access_token !== 'string' || !grant.access_token) return failure(400);
      return Response.json({ access_token: grant.access_token }, { headers: responseHeaders });
    } catch {
      return failure(502);
    }
  },
};
