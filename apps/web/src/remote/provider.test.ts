import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LIMITS, parseRemote, Provider, remoteUrl, Snapshot, type Remote } from './provider.js';

const GITHUB = 'https://api.github.com/repos/owner/repo';
const GITLAB = 'https://gitlab.com/api/v4/projects/group%2Fsub%2Frepo';
const text = new TextEncoder();

function blobSha(content: string): string {
  const bytes = text.encode(content);
  return createHash('sha1')
    .update(Buffer.concat([Buffer.from(`blob ${bytes.byteLength}\0`), bytes]))
    .digest('hex');
}

type Route = (init: RequestInit) => Response;

function serve(routes: Record<string, Route | object | string>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = vi.fn(async (input: URL | string, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init });
    const route = routes[url];
    if (route === undefined) return Response.json({ message: 'Not Found' }, { status: 404 });
    if (typeof route === 'function') return (route as Route)(init);
    if (typeof route === 'string') return new Response(route);
    return Response.json(route);
  });
  vi.stubGlobal('fetch', fetch);
  return calls;
}

function provider(remote: Remote, token = '', signal = new AbortController().signal) {
  return new Provider(remote, token, signal);
}

const github: Remote = { provider: 'github', project: 'owner/repo' };
const gitlab: Remote = { provider: 'gitlab', project: 'group/sub/repo' };
const OID = 'a'.repeat(40);
const TREE = 'b'.repeat(40);

afterEach(() => vi.unstubAllGlobals());

describe('remote URLs', () => {
  it('parses GitHub and nested GitLab HTTPS URLs and prints canonical clone URLs', () => {
    expect(parseRemote('https://github.com/owner/repo')).toEqual(github);
    expect(parseRemote(' https://github.com/owner/repo.git ')).toEqual(github);
    expect(parseRemote('https://www.github.com/owner/repo/')).toEqual(github);
    expect(parseRemote('https://gitlab.com/group/sub/repo.git')).toEqual(gitlab);
    expect(remoteUrl(github)).toBe('https://github.com/owner/repo.git');
    expect(remoteUrl(gitlab)).toBe('https://gitlab.com/group/sub/repo.git');
    expect(parseRemote(remoteUrl(gitlab))).toEqual(gitlab);
  });

  it.each([
    'not a url',
    'http://github.com/owner/repo',
    'git@github.com:owner/repo.git',
    'https://example.com/owner/repo',
    'https://github.com:8443/owner/repo',
    'https://user:secret@github.com/owner/repo',
    'https://github.com/owner/repo?tab=readme',
    'https://github.com/owner',
    'https://github.com/owner/repo/tree/main',
    'https://github.com/owner/..',
    'https://gitlab.com/project',
    'https://gitlab.com/group/project/-/tree/main',
  ])('rejects %s', (url) => {
    expect(() => parseRemote(url)).toThrow(expect.objectContaining({ name: 'RectoError', code: 'NOT_SUPPORTED' }));
  });

  it('refuses to build an API base from an unsafe project', () => {
    expect(() => provider({ provider: 'github', project: '../../user' })).toThrow();
  });
});

describe('requests', () => {
  it('sends the token only as a bearer header and never with cookies, cache or redirects', async () => {
    const calls = serve({ [`${GITHUB}/pulls`]: [] });
    await provider(github, ' secret ').request('/pulls', {
      method: 'POST',
      headers: { Authorization: 'token other', 'Content-Type': 'application/json' },
      credentials: 'include',
      redirect: 'follow',
      body: '{}',
    });
    const { init } = calls[0]!;
    const headers = init.headers as Headers;
    expect(headers.get('Authorization')).toBe('Bearer secret');
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(headers.get('Accept')).toBe('application/vnd.github+json');
    expect(init).toMatchObject({
      method: 'POST',
      body: '{}',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    });
  });

  it('sends no authorization for public repositories and returns undefined for empty bodies', async () => {
    const calls = serve({ [`${GITLAB}/repository/files`]: () => new Response(null, { status: 204 }) });
    await expect(provider(gitlab).request('/repository/files')).resolves.toBeUndefined();
    expect((calls[0]!.init.headers as Headers).has('Authorization')).toBe(false);
    expect((calls[0]!.init.headers as Headers).get('Accept')).toBe('application/json');
  });

  it('rejects paths that leave the repository API', async () => {
    serve({});
    const client = provider(github);
    await expect(client.request('pulls')).rejects.toMatchObject({ code: 'INVALID_PATH' });
    await expect(client.request('/../../../user')).rejects.toMatchObject({ code: 'INVALID_PATH' });
    await expect(client.request('/%2e%2e/%2e%2e/other')).rejects.toMatchObject({ code: 'INVALID_PATH' });
    await expect(client.request('@evil.test/x')).rejects.toMatchObject({ code: 'INVALID_PATH' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reports HTTP failures with their status and without the token', async () => {
    serve({
      [`${GITHUB}/x`]: () => Response.json({ message: 'Bad credentials for secret-token' }, { status: 401 }),
      [`${GITLAB}/x`]: () => new Response('<html>', { status: 503 }),
    });
    const error = await provider(github, 'secret-token')
      .request('/x')
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ name: 'RemoteError', status: 401 });
    expect((error as Error).message).toBe('GitHub request failed (HTTP 401): Bad credentials for ***');
    await expect(provider(gitlab).request('/x')).rejects.toMatchObject({
      status: 503,
      message: 'GitLab request failed (HTTP 503).',
    });
  });

  it('reports network failures as status 0 and lets aborts through', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    await expect(provider(github).request('/x')).rejects.toMatchObject({ name: 'RemoteError', status: 0 });
    const controller = new AbortController();
    controller.abort();
    await expect(provider(github, '', controller.signal).request('/x')).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('rejects invalid JSON', async () => {
    serve({ [`${GITHUB}/x`]: 'not json' });
    await expect(provider(github).request('/x')).rejects.toMatchObject({ code: 'GIT_ERROR' });
  });
});

describe('branches and heads', () => {
  it('lists every GitHub branch page and the default branch', async () => {
    serve({
      [GITHUB]: { default_branch: 'main' },
      [`${GITHUB}/branches?per_page=100`]: () =>
        Response.json([{ name: 'main' }, { name: 'feature/a' }], {
          headers: {
            Link: '<https://api.github.com/repositories/42/branches?per_page=100&page=2>; rel="next", <https://api.github.com/repositories/42/branches?per_page=100&page=9>; rel="last"',
          },
        }),
      [`${GITHUB}/branches?per_page=100&page=2`]: [{ name: 'draft' }],
    });
    await expect(provider(github).branches()).resolves.toEqual({
      branches: ['main', 'feature/a', 'draft'],
      defaultBranch: 'main',
    });
  });

  it.each([
    'https://evil.test/api/v4/projects/1/repository/branches?page=2',
    'https://gitlab.com/api/v4/projects/1/repository/tree?page=2',
    'not a url',
  ])('refuses the next-page link %s', async (link) => {
    const calls = serve({
      [GITLAB]: { default_branch: 'main' },
      [`${GITLAB}/repository/branches?per_page=100`]: () =>
        Response.json([{ name: 'main' }], { headers: { Link: `<${link}>; rel="next"` } }),
    });
    await expect(provider(gitlab).branches()).rejects.toMatchObject({ code: 'GIT_ERROR' });
    expect(calls).toHaveLength(2);
  });

  it('bounds pagination', async () => {
    const pages = LIMITS.pages;
    LIMITS.pages = 1;
    try {
      serve({
        [GITLAB]: {},
        [`${GITLAB}/repository/branches?per_page=100`]: () =>
          Response.json([{ name: 'main' }], {
            headers: { Link: `<${GITLAB}/repository/branches?page=2>; rel="next"` },
          }),
      });
      await expect(provider(gitlab).branches()).rejects.toMatchObject({ code: 'NOT_SUPPORTED' });
    } finally {
      LIMITS.pages = pages;
    }
  });

  it('reads branch heads with encoded names', async () => {
    serve({
      [`${GITHUB}/git/ref/heads/feature/a%23b`]: { object: { type: 'commit', sha: OID } },
      [`${GITLAB}/repository/branches/feature%2Fa`]: { commit: { id: OID } },
    });
    await expect(provider(github).head('feature/a#b')).resolves.toBe(OID);
    await expect(provider(gitlab).head('feature/a')).resolves.toBe(OID);
    await expect(provider(github).head('../x')).rejects.toMatchObject({ code: 'GIT_ERROR' });
  });

  it('rejects heads that are not commit ids', async () => {
    serve({
      [`${GITHUB}/git/ref/heads/tag`]: { object: { type: 'tag', sha: OID } },
      [`${GITLAB}/repository/branches/main`]: { commit: { id: 'nope' } },
    });
    await expect(provider(github).head('tag')).rejects.toMatchObject({ code: 'GIT_ERROR' });
    await expect(provider(gitlab).head('main')).rejects.toMatchObject({ code: 'GIT_ERROR' });
  });
});

describe('snapshots', () => {
  const readme = '# Paper\n';
  const script = '#!/bin/sh\n';
  const unchanged = 'same';

  function githubTree(entries: object[], truncated = false) {
    return {
      [`${GITHUB}/git/commits/${OID}`]: { sha: OID, tree: { sha: TREE } },
      [`${GITHUB}/git/trees/${TREE}?recursive=1`]: { sha: TREE, truncated, tree: entries },
    };
  }

  it('downloads GitHub files, verifies them, keeps modes and reuses unchanged blobs', async () => {
    const calls = serve({
      ...githubTree([
        { path: 'docs', mode: '040000', type: 'tree', sha: TREE },
        { path: 'docs/README.md', mode: '100644', type: 'blob', sha: blobSha(readme), size: 8 },
        { path: 'run.sh', mode: '100755', type: 'blob', sha: blobSha(script), size: 10 },
        { path: 'moved.txt', mode: '100644', type: 'blob', sha: blobSha(unchanged), size: 4 },
      ]),
      [`${GITHUB}/git/blobs/${blobSha(readme)}`]: readme,
      [`${GITHUB}/git/blobs/${blobSha(script)}`]: script,
    });
    const progress = vi.fn();
    const previous = new Map([['old.txt', text.encode(unchanged)]]);
    const snapshot = await provider(github, 'token').snapshot(OID, progress, previous);
    expect(snapshot).toBeInstanceOf(Snapshot);
    expect([...snapshot.keys()]).toEqual(['docs/README.md', 'run.sh', 'moved.txt']);
    expect(new TextDecoder().decode(snapshot.get('docs/README.md'))).toBe(readme);
    expect(snapshot.get('moved.txt')).toBe(previous.get('old.txt'));
    expect([...snapshot.executable]).toEqual(['run.sh']);
    expect(calls.filter(({ url }) => url.includes('/git/blobs/'))).toHaveLength(2);
    expect((calls.find(({ url }) => url.includes('/git/blobs/'))!.init.headers as Headers).get('Accept')).toBe(
      'application/vnd.github.raw+json',
    );
    expect(progress).toHaveBeenLastCalledWith('Downloading files 3/3…');
  });

  it('reads GitLab trees across keyset pages', async () => {
    const first = `${GITLAB}/repository/tree?ref=${OID}&recursive=true&per_page=100&pagination=keyset`;
    const second = `${GITLAB}/repository/tree?ref=${OID}&recursive=true&per_page=100&pagination=keyset&page_token=x`;
    serve({
      [first]: () =>
        Response.json([{ path: 'a', mode: '040000', type: 'tree', id: TREE }], {
          headers: { Link: `<${second}>; rel="next"` },
        }),
      [second]: [{ path: 'a/README.md', mode: '100644', type: 'blob', id: blobSha(readme) }],
      [`${GITLAB}/repository/blobs/${blobSha(readme)}/raw`]: readme,
    });
    const snapshot = await provider(gitlab).snapshot(OID, () => {});
    expect([...snapshot.keys()]).toEqual(['a/README.md']);
    expect(snapshot.executable.size).toBe(0);
  });

  it.each([
    ['symbolic links', { path: 'link', mode: '120000', type: 'blob' }, 'NOT_SUPPORTED'],
    ['submodules', { path: 'lib', mode: '160000', type: 'commit' }, 'NOT_SUPPORTED'],
    ['other modes', { path: 'x', mode: '100664', type: 'blob' }, 'NOT_SUPPORTED'],
    ['.git paths', { path: 'a/.GIT/config', mode: '100644', type: 'blob' }, 'INVALID_PATH'],
    ['unsafe paths', { path: 'a/../b', mode: '100644', type: 'blob' }, 'INVALID_PATH'],
    ['backslashes', { path: 'a\\b', mode: '100644', type: 'blob' }, 'INVALID_PATH'],
    ['huge files', { path: 'big', mode: '100644', type: 'blob', size: LIMITS.fileBytes + 1 }, 'NOT_SUPPORTED'],
    ['invalid ids', { path: 'x', mode: '100644', type: 'blob', sha: 'zz' }, 'GIT_ERROR'],
  ])('rejects %s', async (_, entry, code) => {
    serve(githubTree([{ sha: blobSha('x'), ...entry }]));
    await expect(provider(github).snapshot(OID, () => {})).rejects.toMatchObject({ code });
  });

  it('rejects truncated trees, duplicate paths, corrupt blobs and unknown commits', async () => {
    serve(githubTree([], true));
    await expect(provider(github).snapshot(OID, () => {})).rejects.toMatchObject({ code: 'NOT_SUPPORTED' });
    const entry = { path: 'a', mode: '100644', type: 'blob', sha: blobSha('x') };
    serve(githubTree([entry, entry]));
    await expect(provider(github).snapshot(OID, () => {})).rejects.toMatchObject({ code: 'INVALID_PATH' });
    serve({ ...githubTree([entry]), [`${GITHUB}/git/blobs/${blobSha('x')}`]: 'y' });
    await expect(provider(github).snapshot(OID, () => {})).rejects.toMatchObject({
      message: 'GitHub returned corrupt content for a.',
    });
    serve({ [`${GITHUB}/git/commits/${OID}`]: { sha: TREE, tree: { sha: TREE } } });
    await expect(provider(github).snapshot(OID, () => {})).rejects.toMatchObject({ code: 'GIT_ERROR' });
    await expect(provider(github).snapshot('main', () => {})).rejects.toMatchObject({ code: 'GIT_ERROR' });
  });

  it('bounds file counts and total size', async () => {
    const limits = { ...LIMITS };
    try {
      LIMITS.files = 1;
      const entries = ['a', 'b'].map((path) => ({ path, mode: '100644', type: 'blob', sha: blobSha(path) }));
      serve(githubTree(entries));
      await expect(provider(github).snapshot(OID, () => {})).rejects.toMatchObject({ code: 'NOT_SUPPORTED' });
      LIMITS.files = 10;
      LIMITS.totalBytes = 1;
      serve({
        ...githubTree(entries),
        [`${GITHUB}/git/blobs/${blobSha('a')}`]: 'a',
        [`${GITHUB}/git/blobs/${blobSha('b')}`]: 'b',
      });
      await expect(provider(github).snapshot(OID, () => {})).rejects.toMatchObject({ code: 'NOT_SUPPORTED' });
    } finally {
      Object.assign(LIMITS, limits);
    }
  });

  it('limits concurrent downloads', async () => {
    let active = 0;
    let peak = 0;
    const contents = Array.from({ length: 20 }, (_, index) => `file ${index}`);
    const routes: Record<string, Route | object> = githubTree(
      contents.map((content, index) => ({ path: `f${index}`, mode: '100644', type: 'blob', sha: blobSha(content) })),
    );
    for (const content of contents)
      routes[`${GITHUB}/git/blobs/${blobSha(content)}`] = () => {
        active += 1;
        peak = Math.max(peak, active);
        return new Response(
          new ReadableStream({
            async pull(controller) {
              await new Promise((resolve) => setTimeout(resolve, 1));
              active -= 1;
              controller.enqueue(text.encode(content));
              controller.close();
            },
          }),
        );
      };
    serve(routes);
    const snapshot = await provider(github).snapshot(OID, () => {});
    expect(snapshot.size).toBe(20);
    expect(peak).toBeLessThanOrEqual(LIMITS.concurrency);
  });
});

describe('account file name lookup', () => {
  it('scans a GitHub tree without fetching any blobs, preserving partial results', async () => {
    const calls = serve({
      [GITHUB + '/git/trees/topic%2Fname?recursive=1']: {
        truncated: true,
        tree: [
          { path: 'chapter.QMD', type: 'blob' },
          { path: 'not-paper.md', type: 'blob' },
          { path: 'docs/Paper.md', type: 'blob' },
          { path: 'folder.qmd', type: 'tree' },
        ],
      },
    });
    expect(await provider(github).writingFiles('topic/name')).toEqual({
      matches: ['docs/Paper.md', 'chapter.QMD'],
      partial: true,
    });
    expect(calls).toHaveLength(1);
  });
  it('follows validated GitLab tree pages and stops at ten pages per repository', async () => {
    const url = GITLAB + '/repository/tree';
    const more = () =>
      Response.json([{ path: 'misc.md', type: 'blob' }], { headers: { Link: '<' + url + '?page=2>; rel="next"' } });
    const first = url + '?recursive=true&per_page=100&pagination=keyset&ref=trunk';
    const calls = serve({ [first]: more, [url + '?page=2']: [{ path: 'docs/paper.qmd', type: 'blob' }] });
    expect(await provider(gitlab).writingFiles('trunk')).toEqual({ matches: ['docs/paper.qmd'], partial: false });
    expect(calls).toHaveLength(2);
    const limited = serve({ [first]: more, [url + '?page=2']: more });
    expect(await provider(gitlab).writingFiles('trunk')).toEqual({ matches: [], partial: true });
    expect(limited).toHaveLength(10);
  });
});
