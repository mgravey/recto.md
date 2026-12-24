import { errorName, isAbortError, RectoError, workspacePath } from '@recto/core';

import { apiBase, apiRoot, names, projectRemote, server, serverFor, type Remote, type Server } from './server.js';
import { serverFetch } from './transport.js';
export { parseRemote, remoteUrl, type Remote } from './server.js';

/** The files of one commit by path. `executable` lists the paths with mode 100755. */
export class Snapshot extends Map<string, Uint8Array> {
  readonly executable = new Set<string>();
}

/** An HTTP failure from the provider API. `status` is 0 when the request did not get a response. */
export class RemoteError extends Error {
  constructor(
    readonly status: number,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'RemoteError';
  }
}

const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export const LIMITS = {
  files: 10_000,
  fileBytes: 100 * 1024 * 1024,
  totalBytes: 512 * 1024 * 1024,
  pages: 200,
  concurrency: 6,
};

function unsupported(message: string): never {
  throw new RectoError('NOT_SUPPORTED', message);
}

function checkOid(oid: string): string {
  if (!OID.test(oid)) throw new RectoError('GIT_ERROR', `Invalid commit id: ${oid}`);
  return oid;
}

function checkBranch(branch: string): string {
  if (!branch || /[\0-\x20\x7f~^:?*[\\]|\.\.|@\{|^\/|\/$|\/\/|\.lock$|^-/.test(branch))
    throw new RectoError('GIT_ERROR', `Invalid branch name: ${branch}`);
  return branch;
}

function checkPath(path: string): string {
  let valid = false;
  try {
    valid = workspacePath(path) === path && !/[\0-\x1f\x7f\\]/.test(path);
  } catch {
    // Reported below.
  }
  if (!valid) throw new RectoError('INVALID_PATH', `Unsafe repository path: ${JSON.stringify(path)}`);
  if (path.split('/').some((part) => part.toLowerCase() === '.git'))
    throw new RectoError('INVALID_PATH', `Repository path inside .git is not allowed: ${path}`);
  return path;
}

async function gitHash(bytes: Uint8Array, algorithm: 'SHA-1' | 'SHA-256'): Promise<string> {
  const header = new TextEncoder().encode(`blob ${bytes.byteLength}\0`);
  const data = new Uint8Array(header.byteLength + bytes.byteLength);
  data.set(header);
  data.set(bytes, header.byteLength);
  const digest = new Uint8Array(await crypto.subtle.digest(algorithm, data));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function nextLink(response: Response): string | undefined {
  return /<([^>]+)>\s*;\s*rel="next"/.exec(response.headers.get('Link') ?? '')?.[1];
}

type Entry = { path: string; mode: string; type: string; sha: string; size?: number | undefined };

/** Reads one GitHub or GitLab repository through its REST API, straight from the browser. */
export class Provider {
  readonly #token: string;
  readonly #base: string;

  constructor(
    readonly remote: Remote,
    token: string,
    readonly signal: AbortSignal,
  ) {
    this.#base = apiBase(remote);
    this.#token = token.trim();
  }

  /**
   * Call the API at `path`, relative to `/repos/owner/repo` (GitHub) or `/projects/:id` (GitLab), and parse JSON.
   * The request never follows redirects, sends cookies or uses the HTTP cache, and uses this provider's signal.
   */
  async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    if (!path.startsWith('/')) throw new RectoError('INVALID_PATH', `API path must start with "/": ${path}`);
    return this.#json<T>(await this.#send(path, init));
  }

  async branches(): Promise<{ branches: string[]; defaultBranch: string }> {
    const project = await this.#json<{ default_branch?: unknown }>(await this.#send('', {}));
    const branches: string[] = [];
    for await (const page of this.#pages<{ name?: unknown }[]>(
      '/branches?per_page=100',
      '/repository/branches?per_page=100',
    ))
      for (const branch of page) if (typeof branch.name === 'string') branches.push(branch.name);
    const defaultBranch = typeof project.default_branch === 'string' ? project.default_branch : (branches[0] ?? '');
    return { branches, defaultBranch };
  }

  /** The commit id at the tip of `branch`. */
  async head(branch: string): Promise<string> {
    checkBranch(branch);
    if (this.remote.provider === 'github') {
      const ref = await this.request<{ object?: { sha?: unknown; type?: unknown } }>(
        `/git/ref/heads/${branch.split('/').map(encodeURIComponent).join('/')}`,
      );
      if (ref.object?.type !== 'commit') throw new RectoError('GIT_ERROR', `Branch ${branch} is not a commit.`);
      return checkOid(String(ref.object.sha));
    }
    const result = await this.request<{ commit?: { id?: unknown } }>(
      `/repository/branches/${encodeURIComponent(branch)}`,
    );
    return checkOid(String(result.commit?.id));
  }

  /**
   * Every file of commit `oid` by path. Files whose Git blob hash matches a file in `previous` reuse its bytes.
   * Rejects symbolic links, submodules, `.git` paths, truncated listings and repositories over `LIMITS`.
   */
  async snapshot(
    oid: string,
    progress: (message: string) => void,
    previous?: ReadonlyMap<string, Uint8Array>,
  ): Promise<Snapshot> {
    checkOid(oid);
    progress('Reading the file list…');
    const files = this.#files(await this.#tree(oid));
    const algorithm = oid.length === 40 ? 'SHA-1' : 'SHA-256';
    const known = new Map<string, Uint8Array>();
    if (previous?.size) {
      progress('Comparing with local files…');
      await this.#pool([...previous.values()], async (bytes) => {
        known.set(await gitHash(bytes, algorithm), bytes);
      });
    }
    const contents: Uint8Array[] = [];
    let total = 0;
    let done = 0;
    const count = (bytes: number) => {
      total += bytes;
      if (total > LIMITS.totalBytes) unsupported('The repository is too large to open in the browser.');
    };
    const sized = files.reduce((sum, file) => sum + (file.size ?? 0), 0);
    if (sized > LIMITS.totalBytes) unsupported('The repository is too large to open in the browser.');
    await this.#pool(files, async (file, index) => {
      let bytes = known.get(file.sha);
      if (!bytes) {
        bytes = await this.#blob(file.sha);
        if ((await gitHash(bytes, algorithm)) !== file.sha)
          throw new RectoError('GIT_ERROR', `${this.#name} returned corrupt content for ${file.path}.`);
      }
      count(bytes.byteLength);
      contents[index] = bytes;
      done += 1;
      progress(`Downloading files ${done}/${files.length}…`);
    });
    const snapshot = new Snapshot();
    files.forEach((file, index) => {
      snapshot.set(file.path, contents[index]!);
      if (file.mode === '100755') snapshot.executable.add(file.path);
    });
    return snapshot;
  }

  get #name(): string {
    return names[this.remote.provider];
  }

  async #tree(oid: string): Promise<Entry[]> {
    if (this.remote.provider === 'github') {
      const commit = await this.request<{ sha?: unknown; tree?: { sha?: unknown } }>(`/git/commits/${oid}`);
      if (commit.sha !== oid) throw new RectoError('GIT_ERROR', `Commit ${oid} was not found.`);
      const tree = await this.request<{ tree?: unknown; truncated?: unknown }>(
        `/git/trees/${checkOid(String(commit.tree?.sha))}?recursive=1`,
      );
      if (tree.truncated !== false || !Array.isArray(tree.tree))
        unsupported('The repository has too many files to open in the browser.');
      return tree.tree as Entry[];
    }
    const entries: Entry[] = [];
    for await (const page of this.#pages<{ path?: unknown; mode?: unknown; type?: unknown; id?: unknown }[]>(
      '',
      `/repository/tree?ref=${oid}&recursive=true&per_page=100&pagination=keyset`,
    )) {
      for (const item of page)
        entries.push({
          path: typeof item.path === 'string' ? item.path : '',
          mode: String(item.mode),
          type: String(item.type),
          sha: String(item.id),
        });
      if (entries.length > LIMITS.files * 2) unsupported('The repository has too many files to open in the browser.');
    }
    return entries;
  }

  #files(entries: Entry[]): Entry[] {
    const files: Entry[] = [];
    const seen = new Set<string>();
    for (const entry of entries) {
      if (typeof entry !== 'object' || !entry) throw this.#invalid('file list');
      if (typeof entry.path !== 'string') throw this.#invalid('file path');
      const path = checkPath(entry.path);
      if (seen.has(path)) throw new RectoError('INVALID_PATH', `Duplicate repository path: ${path}`);
      seen.add(path);
      const mode = String(entry.mode).padStart(6, '0');
      if (entry.type === 'tree' && mode === '040000') continue;
      if (entry.type === 'commit' || mode === '160000') unsupported(`Submodules are not supported: ${path}`);
      if (mode === '120000') unsupported(`Symbolic links are not supported: ${path}`);
      if (entry.type !== 'blob' || (mode !== '100644' && mode !== '100755'))
        unsupported(`Unsupported file mode ${mode}: ${path}`);
      const sha = String(entry.sha);
      if (!OID.test(sha)) throw this.#invalid('file list');
      const size = typeof entry.size === 'number' ? entry.size : undefined;
      if (size !== undefined && size > LIMITS.fileBytes) unsupported(`${path} is too large to open in the browser.`);
      files.push({ path, mode, type: 'blob', sha, size });
      if (files.length > LIMITS.files) unsupported('The repository has too many files to open in the browser.');
    }
    return files;
  }

  async #blob(sha: string): Promise<Uint8Array> {
    const github = this.remote.provider === 'github';
    const response = await this.#send(github ? `/git/blobs/${sha}` : `/repository/blobs/${sha}/raw`, {
      headers: github ? { Accept: 'application/vnd.github.raw+json' } : {},
    });
    const length = Number(response.headers.get('Content-Length') ?? 0);
    if (length > LIMITS.fileBytes) unsupported('A repository file is too large to open in the browser.');
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > LIMITS.fileBytes) unsupported('A repository file is too large to open in the browser.');
    return bytes;
  }

  async *#pages<T>(github: string, gitlab: string): AsyncGenerator<T> {
    let path: string | undefined = this.remote.provider === 'github' ? github : gitlab;
    for (let page = 0; path !== undefined; page += 1) {
      if (page >= LIMITS.pages) unsupported('The repository listing is too long to open in the browser.');
      const response = await this.#send(path, {});
      const items = await this.#json<unknown>(response);
      if (!Array.isArray(items)) throw this.#invalid('listing');
      yield items as T;
      path = this.#nextPage(response, path);
    }
  }

  /**
   * Keep only the query of a `Link: rel="next"` URL: GitHub and GitLab may address the repository by its numeric id
   * there, so the endpoint must match but the query is sent to the original path.
   */
  #nextPage(response: Response, path: string): string | undefined {
    const link = nextLink(response);
    if (link === undefined) return undefined;
    const endpoint = path.split('?', 1)[0]!;
    let next: URL;
    try {
      next = new URL(link);
    } catch {
      throw this.#invalid('next page link');
    }
    if (next.origin !== new URL(this.#base).origin || !next.pathname.endsWith(endpoint) || next.hash)
      throw this.#invalid('next page link');
    return endpoint + next.search;
  }

  async #pool<T>(items: readonly T[], work: (item: T, index: number) => Promise<void>): Promise<void> {
    let index = 0;
    let failed = false;
    const worker = async () => {
      while (!failed && index < items.length) {
        this.signal.throwIfAborted();
        const current = index++;
        try {
          await work(items[current]!, current);
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(LIMITS.concurrency, items.length) }, worker));
  }

  async #json<T>(response: Response): Promise<T> {
    const text = await response.text();
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch (cause) {
      throw new RectoError('GIT_ERROR', `${this.#name} returned an invalid response.`, undefined, { cause });
    }
  }

  #invalid(what: string): RectoError {
    return new RectoError('GIT_ERROR', `${this.#name} returned an invalid ${what}.`);
  }

  async #send(path: string, init: RequestInit): Promise<Response> {
    const url = new URL(this.#base + path);
    if (!(url.href === this.#base || url.href.startsWith(`${this.#base}/`) || url.href.startsWith(`${this.#base}?`)))
      throw new RectoError('INVALID_PATH', `API path leaves the repository: ${path}`);
    return send(serverFor(this.remote), url, init, this.#token, this.signal);
  }
}

async function send(host: Server, url: URL, init: RequestInit, token: string, signal: AbortSignal) {
  const headers = new Headers(init.headers);
  if (host.provider === 'github') {
    if (!headers.has('Accept')) headers.set('Accept', 'application/vnd.github+json');
    headers.set('X-GitHub-Api-Version', '2022-11-28');
  } else if (!headers.has('Accept')) headers.set('Accept', 'application/json');
  headers.delete('Authorization');
  headers.delete('PRIVATE-TOKEN');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  signal.throwIfAborted();
  let response: Response;
  try {
    response = await serverFetch(host, url, { ...init, headers }, signal);
  } catch (cause) {
    if (isAbortError(cause) || signal.aborted) throw cause;
    if (errorName(cause) === 'TimeoutError')
      throw new RemoteError(0, `${names[host.provider]} timed out. Check the branch before retrying a push.`, {
        cause,
      });
    throw new RemoteError(
      0,
      `Could not reach ${names[host.provider]}. Check the connection and whether the server allows this site's origin (CORS).`,
      { cause },
    );
  }
  if (!response.ok) throw new RemoteError(response.status, await failure(response, host, token));
  return response;
}

async function failure(response: Response, host: Server, token: string): Promise<string> {
  let detail = '';
  try {
    const text = (await response.text()).slice(0, 2000);
    const body = JSON.parse(text) as { message?: unknown; error?: unknown };
    const message = body.message ?? body.error;
    detail = typeof message === 'string' ? message : JSON.stringify(message ?? '');
  } catch {
    // Keep the status-only message.
  }
  if (token) detail = detail.replaceAll(token, '***');
  detail = detail.replace(/\s+/g, ' ').trim().slice(0, 200);
  return `${names[host.provider]} request failed (HTTP ${response.status})${detail ? `: ${detail}` : '.'}`;
}

export async function accountProjects(selected: Server, credential: string, page: number, signal: AbortSignal) {
  const host = server(selected.provider, selected.base);
  const token = credential.trim();
  if (!token || !Number.isSafeInteger(page) || page < 1 || page > LIMITS.pages)
    throw new Error('Check the access token and page.');
  const github = host.provider === 'github';
  const root = apiRoot(host);
  const get = (path: string) => send(host, new URL(root + path), {}, token, signal);
  let username: string | undefined;
  if (page === 1) {
    const profile = await (await get('/user')).json();
    username = github ? profile.login : profile.username;
    if (typeof username !== 'string' || !username) throw new Error('Could not verify the signed-in account.');
  }
  const endpoint = github
    ? '/user/repos?sort=pushed&direction=desc'
    : '/projects?membership=true&simple=true&order_by=last_activity_at&sort=desc';
  const response = await get(endpoint + '&per_page=100&page=' + page);
  const items: unknown = await response.json();
  if (!Array.isArray(items)) throw new Error('The server returned an invalid repository list.');
  const projects = items.flatMap((item) => {
    const project = github ? item?.full_name : item?.path_with_namespace;
    if (typeof project !== 'string') return [];
    // Only the project name comes from the response. API-provided clone URLs cannot redirect credentials.
    try {
      return [projectRemote(host, project)];
    } catch {
      return [];
    }
  });
  return { username, projects, more: page < LIMITS.pages && (!!nextLink(response) || items.length === 100) };
}
