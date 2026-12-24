import { afterEach, expect, it, vi } from 'vitest';
import worker from './index.js';

vi.mock('../../apps/web/src/remote/oauth-apps.json', () => ({
  default: {
    site: 'https://recto.md/',
    github: {
      'https://github.com': 'public-id',
      'https://git.example.test:8443': 'enterprise-id',
      'http://untrusted.test': 'insecure',
    },
  },
}));

const enterprise = 'https://git.example.test:8443';
const config = {
  RECTO_URL: 'https://recto.md/',
  GITHUB_CLIENT_SECRET: 'site-secret',
  GITHUB_ENTERPRISE_SECRETS: JSON.stringify({ [enterprise]: 'enterprise-secret' }),
};
const grant = {
  server: 'https://github.com',
  client_id: 'public-id',
  code: 'temporary',
  code_verifier: '7'.repeat(64),
};
function exchange(
  data: object = grant,
  overrides: Record<string, string> = {},
  url = 'https://recto.md/api/github-oauth',
) {
  const body = JSON.stringify(data);
  return new Request(url, {
    method: 'POST',
    headers: {
      Origin: 'https://recto.md',
      'Sec-Fetch-Site': 'same-origin',
      'Content-Type': 'application/json',
      ...overrides,
    },
    body,
  });
}
afterEach(() => vi.unstubAllGlobals());

it.each([
  {
    base: grant.server,
    client: grant.client_id,
    secret: config.GITHUB_CLIENT_SECRET,
    redirect: 'https://recto.md/github-callback.html',
  },
  {
    base: enterprise,
    client: 'enterprise-id',
    secret: 'enterprise-secret',
    redirect: 'https://recto.md/github-callback.html?server=' + encodeURIComponent(enterprise),
  },
])(
  'exchanges only on the configured $base and returns only the access token',
  async ({ base, client, secret, redirect }) => {
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ access_token: 'grant', refresh_token: 'never-return', scope: 'repo' }));
    vi.stubGlobal('fetch', send);
    const response = await worker.fetch(
      exchange(
        { ...grant, server: base, client_id: client },
        { Cookie: 'session=local', Authorization: 'Bearer local' },
      ),
      config,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.has('Access-Control-Allow-Origin')).toBe(false);
    expect(await response.json()).toEqual({ access_token: 'grant' });
    expect(send).toHaveBeenCalledOnce();
    const [url, init] = send.mock.calls[0]!;
    expect(url).toBe(base + '/login/oauth/access_token');
    expect(init).toMatchObject({ redirect: 'manual', credentials: 'omit', method: 'POST' });
    for (const name of ['Authorization', 'Cookie', 'Origin']) expect(new Headers(init?.headers).has(name)).toBe(false);
    expect(Object.fromEntries(new URLSearchParams(String(init?.body)))).toEqual({
      client_id: client,
      client_secret: secret,
      code: grant.code,
      code_verifier: grant.code_verifier,
      redirect_uri: redirect,
    });
  },
);

it('does not use the production app when a different deployment has no explicit client ID', async () => {
  const send = vi.fn();
  vi.stubGlobal('fetch', send);
  const request = exchange(grant, { Origin: 'https://preview.example' }, 'https://preview.example/api/github-oauth');
  const result = await worker.fetch(request, { ...config, RECTO_URL: 'https://preview.example/' });
  expect(result.status).toBe(403);
  expect(send).not.toHaveBeenCalled();
});

it('supports a loopback test deployment and path prefix', async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ access_token: 'grant' }));
  vi.stubGlobal('fetch', send);
  const origin = 'http://127.0.0.1:4217';
  const request = exchange({ ...grant, client_id: 'dev' }, { Origin: origin }, origin + '/editor/api/github-oauth');
  const response = await worker.fetch(request, { ...config, RECTO_URL: origin + '/editor/', GITHUB_CLIENT_ID: 'dev' });
  expect(response.status).toBe(200);
  expect(new URLSearchParams(String(send.mock.calls[0]![1]?.body)).get('redirect_uri')).toBe(
    origin + '/editor/github-callback.html',
  );
});

it('rejects invalid requests, origin changes and unconfigured servers before contacting any provider', async () => {
  const send = vi.fn();
  vi.stubGlobal('fetch', send);
  for (const request of [
    new Request('https://recto.md/api/github-oauth'),
    exchange(grant, {}, 'https://recto.md/api/github-oauth?extra=1'),
    exchange(grant, {}, 'https://other.example/api/github-oauth'),
    exchange(grant, { Origin: 'https://other.example' }),
    exchange(grant, { Origin: 'null' }),
    exchange(grant, { 'Sec-Fetch-Site': 'cross-site' }),
    exchange(grant, { 'Content-Type': 'text/plain' }),
    exchange({ ...grant, code: 'a'.repeat(5000) }, { 'Content-Length': '12' }),
    exchange({ ...grant, redirect_uri: 'https://elsewhere.test/' }),
    exchange({ ...grant, code: 'bad value' }),
    exchange({ ...grant, code_verifier: 'malformed' }),
    exchange({ ...grant, server: 'https://github.com.attacker.test' }),
    exchange({ ...grant, server: 'http://untrusted.test', client_id: 'insecure' }),
    exchange({ ...grant, server: enterprise }),
    exchange({ ...grant, client_id: 'other-app' }),
  ]) {
    const response = await worker.fetch(request, config);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  }
  expect((await worker.fetch(exchange(), { RECTO_URL: config.RECTO_URL })).status).toBe(403);
  expect((await worker.fetch(exchange(), { ...config, RECTO_URL: 'http://public.test/' })).status).toBe(503);
  expect(
    (
      await worker.fetch(exchange({ ...grant, server: enterprise, client_id: 'enterprise-id' }), {
        ...config,
        GITHUB_ENTERPRISE_SECRETS: '',
      })
    ).status,
  ).toBe(403);
  expect(send).not.toHaveBeenCalled();
});

it('keeps upstream errors and returned secrets out of responses', async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ error: 'invalid_grant', error_description: 'private message' }))
    .mockResolvedValueOnce(Response.redirect('https://elsewhere.test/'))
    .mockResolvedValueOnce(new Response('private message', { status: 401 }))
    .mockRejectedValueOnce(new Error('private message'));
  vi.stubGlobal('fetch', send);
  for (const status of [400, 502, 502, 502]) {
    const response = await worker.fetch(exchange(), config);
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: 'github_sign_in_failed' });
  }
});
