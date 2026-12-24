import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryWorkspace } from '@recto/workspace';
import { accountProjects } from './provider.js';
import { apiBase, apiRoot, parseRemote, remoteUrl, server } from './server.js';
import { readLink, saveLink } from './storage.js';
import { callbackUrl, gitlabLogin, githubLogin, sharedClient } from './oauth.js';
import applications from './oauth-apps.json';

const enterprise = server('github', 'https://code.example.org:8443/');
const lab = server('gitlab', 'https://git.example.org/team/gitlab/');
const signal = new AbortController().signal;
const site = new URL('http://127.0.0.1:4217/editor/?example');

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('binds custom repositories to the selected provider, port and prefix across reloads', async () => {
  const url = lab.base + '/sub/group/paper.git';
  const remote = parseRemote(url, lab);
  expect(remoteUrl(remote)).toBe(url);
  expect(apiBase(remote)).toBe(lab.base + '/api/v4/projects/sub%2Fgroup%2Fpaper');
  expect(apiRoot(enterprise)).toBe('https://code.example.org:8443/api/v3');
  expect(apiRoot(server('github'))).toBe('https://api.github.com');
  const workspace = new MemoryWorkspace();
  const link = { url, server: lab, branch: 'draft', remote: '1'.repeat(40), local: '2'.repeat(40) };
  await saveLink(workspace, link);
  expect(await readLink(workspace)).toEqual(link);
  await saveLink(workspace, { ...link, server: enterprise });
  await expect(readLink(workspace)).rejects.toThrow();
  expect(() => parseRemote(url)).toThrow();
  expect(() => parseRemote(lab.base + '-other/sub/paper', lab)).toThrow();
  expect(() => parseRemote(enterprise.base + '/sub/group/paper', enterprise)).toThrow();
});

it.each([
  'http://example.org',
  'https://user:pass@git.example.org',
  'https://git.example.org/a/../b',
  'https://git.example.org/%2f',
  'https://git.example.org?token=redacted',
  'https://github.com',
  'https://api.github.com',
  'https://gitlab.com/group',
  'https://git.example.org/#section',
])('rejects invalid GitLab server %s', (value) => {
  expect(() => server('gitlab', value)).toThrow();
});

it('verifies identity, ignores untrusted URLs and pages only on the chosen server', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ username: 'tester' }))
    .mockResolvedValueOnce(
      Response.json(
        [
          { path_with_namespace: 'team/docs', http_url_to_repo: 'https://elsewhere.test/spoof' },
          { path_with_namespace: '../bad' },
          { path_with_namespace: 'https://other.test/x' },
        ],
        { headers: { Link: '<https://other.test/next>; rel="next"' } },
      ),
    )
    .mockResolvedValueOnce(Response.json([]));
  vi.stubGlobal('fetch', fetch);
  const first = await accountProjects(lab, 'private', 1, signal);
  expect(first).toMatchObject({ username: 'tester', more: true, projects: [{ ...lab, project: 'team/docs' }] });
  expect((await accountProjects(lab, 'private', 2, signal)).more).toBe(false);
  expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
    lab.base + '/api/v4/user',
    lab.base + '/api/v4/projects?membership=true&simple=true&order_by=last_activity_at&sort=desc&per_page=100&page=1',
    lab.base + '/api/v4/projects?membership=true&simple=true&order_by=last_activity_at&sort=desc&per_page=100&page=2',
  ]);
  for (const [, init] of fetch.mock.calls) {
    expect(init).toMatchObject({
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    });
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer private');
  }
});

it('uses the enterprise REST path for both GitHub identity and repository list', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ login: 'admin' }))
    .mockResolvedValueOnce(Response.json([{ full_name: 'team/paper' }, {}]));
  vi.stubGlobal('fetch', fetch);
  const result = await accountProjects(enterprise, 'credential', 1, signal);
  expect(result).toEqual({ username: 'admin', more: false, projects: [{ ...enterprise, project: 'team/paper' }] });
  expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
    enterprise.base + '/api/v3/user',
    enterprise.base + '/api/v3/user/repos?sort=pushed&direction=desc&per_page=100&page=1',
  ]);
});

function popup(deny = false, wrongIssuer = false) {
  let authorize: URL;
  const close = vi.fn();
  const replace = vi.fn((href: string) => {
    authorize = new URL(href);
    const state = authorize.searchParams.get('state');
    const channel = new BroadcastChannel('recto-oauth-' + state);
    channel.postMessage({ state: 'mismatched', code: 'wrong' });
    const callback = wrongIssuer
      ? 'https://other.example/oauth-callback.html'
      : authorize.searchParams.get('redirect_uri');
    channel.postMessage(deny ? { state, callback, error: 'access_denied' } : { state, callback, code: 'correct' });
    channel.close();
  });
  vi.stubGlobal('window', { location: site, open: () => ({ location: { replace }, close }) });
  return { close, url: () => authorize };
}

it('selects the registered GitHub and GitLab IDs only for the matching deployment directory', () => {
  vi.stubEnv('VITE_GITHUB_CLIENT_ID', '');
  vi.stubEnv('VITE_GITLAB_CLIENT_ID', '');
  const github = server('github');
  const gitlab = server('gitlab');
  vi.stubGlobal('window', { location: new URL('index.html?example', applications.site) });
  expect(sharedClient(github)).toBe(applications.github['https://github.com']);
  expect(sharedClient(gitlab)).toBe(applications.gitlab['https://gitlab.com']);
  expect(sharedClient(lab)).toBe('');
  vi.stubGlobal('window', { location: new URL('preview/', applications.site) });
  expect(sharedClient(github)).toBe('');
  expect(sharedClient(gitlab)).toBe('');
  vi.stubGlobal('window', { location: site });
  expect(sharedClient(github)).toBe('');
  expect(sharedClient(gitlab)).toBe('');
  vi.stubEnv('VITE_GITHUB_CLIENT_ID', 'local-test-app');
  vi.stubEnv('VITE_GITLAB_CLIENT_ID', 'local-lab-app');
  expect(sharedClient(github)).toBe('local-test-app');
  expect(sharedClient(gitlab)).toBe('local-lab-app');
});

it('uses distinct callback URLs and never offers a public provider ID to a custom server', () => {
  vi.stubGlobal('window', { location: new URL('https://recto.md/?example') });
  vi.stubEnv('VITE_GITHUB_CLIENT_ID', 'shared-hub');
  vi.stubEnv('VITE_GITLAB_CLIENT_ID', 'shared-lab');
  expect(sharedClient(server('github'))).toBe('shared-hub');
  expect(sharedClient(server('gitlab'))).toBe('shared-lab');
  expect(sharedClient(lab)).toBe('');
  expect(sharedClient(enterprise)).toBe('');
  expect(callbackUrl(server('github'))).toBe('https://recto.md/github-callback.html');
  expect(callbackUrl(server('gitlab'))).toBe('https://recto.md/oauth-callback.html');
  expect(new URL(callbackUrl(lab)).searchParams.get('server')).toBe(lab.base);
  expect(new URL(callbackUrl(enterprise)).searchParams.get('server')).toBe(enterprise.base);
});

it('performs GitLab PKCE and sends the verifier only to the selected token endpoint', async () => {
  const { close, url } = popup();
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ access_token: 'grant' }));
  vi.stubGlobal('fetch', fetch);
  await expect(gitlabLogin(lab, 'client', false, signal)).resolves.toBe('grant');
  expect(close).toHaveBeenCalledOnce();
  expect(callbackUrl(lab)).toBe(
    'http://127.0.0.1:4217/editor/oauth-callback.html?server=' + encodeURIComponent(lab.base),
  );
  const [target, init] = fetch.mock.calls[0]!;
  expect(String(target)).toBe(lab.base + '/oauth/token');
  const body = new URLSearchParams(String(init?.body));
  expect(Object.fromEntries(body)).toEqual({
    code: 'correct',
    client_id: 'client',
    grant_type: 'authorization_code',
    redirect_uri: callbackUrl(lab),
    code_verifier: expect.any(String),
  });
  expect(url().pathname).toBe('/team/gitlab/oauth/authorize');
  expect(Object.fromEntries(url().searchParams)).toEqual({
    client_id: 'client',
    scope: 'read_api',
    state: expect.stringMatching(/^[a-f0-9]{64}$/),
    response_type: 'code',
    redirect_uri: callbackUrl(lab),
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(body.get('code_verifier')!).digest('base64url'),
  });
});

it('never exchanges a declined GitLab request and handles a blocked popup', async () => {
  const { url } = popup(true);
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  await expect(gitlabLogin(lab, 'client', true, signal)).rejects.toThrow('declined');
  expect(url().searchParams.get('scope')).toBe('api');
  vi.stubGlobal('window', { open: () => null });
  await expect(gitlabLogin(lab, 'client', false, signal)).rejects.toThrow('pop-ups');
  expect(fetch).not.toHaveBeenCalled();
});

it.each([server('github'), enterprise])(
  'performs GitHub web approval with PKCE and a same-origin exchange on $base',
  async (host) => {
    const { url, close } = popup();
    const exchange = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ access_token: 'grant' }));
    vi.stubGlobal('fetch', exchange);
    await expect(githubLogin(host, 'app', 'repo', signal)).resolves.toBe('grant');
    expect(close).toHaveBeenCalledOnce();
    const [target, init] = exchange.mock.calls[0]!;
    expect(String(target)).toBe('http://127.0.0.1:4217/editor/api/github-oauth');
    expect(init).toMatchObject({
      method: 'POST',
      mode: 'same-origin',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
    });
    const data = JSON.parse(String(init?.body));
    expect(data).toEqual({
      server: host.base,
      client_id: 'app',
      code: 'correct',
      code_verifier: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(url().origin + url().pathname).toBe(host.base + '/login/oauth/authorize');
    expect(Object.fromEntries(url().searchParams)).toEqual({
      client_id: 'app',
      scope: 'repo',
      redirect_uri: callbackUrl(host),
      state: expect.stringMatching(/^[a-f0-9]{64}$/),
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(data.code_verifier).digest('base64url'),
    });
  },
);

it('rejects a mismatched callback and an aborted sign-in without sending the verifier', async () => {
  popup(false, true);
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  await expect(githubLogin(enterprise, 'client', '', signal)).rejects.toThrow('verified');
  const { close } = popup();
  const controller = new AbortController();
  const result = githubLogin(enterprise, 'client', '', controller.signal);
  controller.abort();
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  expect(close).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
});

it('requests no extra scopes for a public read and handles a static host without an exchange', async () => {
  const { url } = popup();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>Static fallback</html>')));
  await expect(githubLogin(server('github'), 'client', '', signal)).rejects.toThrow('access token');
  expect(url().searchParams.has('scope')).toBe(false);
});
