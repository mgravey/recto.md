import { afterEach, expect, it, vi } from 'vitest';
import { workspacePath } from '@recto/core';
import { MemoryWorkspace } from '@recto/workspace';
import { SnapshotStore, IsomorphicGitRepository } from '@recto/git';
import { Provider, RemoteError, remoteUrl, Snapshot } from './provider.js';
import { readLink, saveLink, type RemoteLink } from './storage.js';
import { unpublishedWork } from './removal.js';
import { inspectCopy, syncCopy } from './sync.js';

const first = '1'.repeat(40);
const second = '2'.repeat(40);
const paper = workspacePath('docs/paper.md');
const author = { displayName: 'Author', email: 'author@example.com', actorId: 'author' };
const bytes = (value: string) => new TextEncoder().encode(value);
async function setup(provider: 'github' | 'gitlab' = 'github') {
  const workspace = new MemoryWorkspace();
  const git = new IsomorphicGitRepository(workspace);
  const api = new Provider({ provider, project: 'owner/project' }, 'secret', new AbortController().signal);
  const files = new Snapshot([
    [paper, bytes('old')],
    ['image.png', new Uint8Array([0, 255])],
  ]);
  const local = await new SnapshotStore(workspace).initialize('main', files, files.executable, 'Import');
  const link = { url: remoteUrl(api.remote), branch: 'topic/1', remote: first, local };
  await saveLink(workspace, link);
  const copy = { workspace, git, link };
  const head = vi.spyOn(api, 'head').mockResolvedValue(first);
  const snapshot = vi.spyOn(api, 'snapshot').mockResolvedValue(files);
  const sync = (action: Parameters<typeof syncCopy>[2]) =>
    syncCopy(copy, api, action, vi.fn(), (next: RemoteLink) => {
      copy.link = next;
    });
  async function commit() {
    await workspace.writeFile(paper, 'edited');
    await git.stage(paper);
    await git.commit('Edit', author);
    const { plan } = await inspectCopy(copy);
    return { plan: plan!, message: 'Edit' };
  }
  return { workspace, git, api, files, copy, head, snapshot, sync, commit };
}
afterEach(() => vi.unstubAllGlobals());

it('fetches without checkout and only pulls a clean copy', async () => {
  const { workspace, files, copy, head, snapshot, sync } = await setup();
  head.mockResolvedValue(second);
  files.set(paper, bytes('new'));
  await sync('fetch');
  expect((await inspectCopy(copy)).incoming).toBe(true);
  expect(await unpublishedWork(workspace)).toEqual({ dirty: false, unpushed: false });
  expect(await workspace.readFile(paper)).toBe('old');
  await workspace.writeFile(paper, 'unsaved');
  await expect(sync('pull')).rejects.toThrow('Commit or remove');
  expect(await workspace.readFile(paper)).toBe('unsaved');
  await workspace.writeFile(paper, 'old');
  await sync('pull');
  expect(snapshot).toHaveBeenCalledTimes(1);
  expect(await workspace.readFile(paper)).toBe('new');
  expect((await inspectCopy(copy)).plan?.changes).toEqual([]);
  expect((await sync('pull')).message).toMatch(/No incoming/);
});

it('merges non-overlapping changes and publishes only the local delta', async () => {
  const { files, workspace, head, copy, commit, sync } = await setup();
  await commit();
  files.set('notes.md', bytes('notes'));
  head.mockResolvedValue(second);
  await sync('pull');
  expect(await workspace.readFile(paper)).toBe('edited');
  expect(await workspace.readFile(workspacePath('notes.md'))).toBe('notes');
  expect((await inspectCopy(copy)).plan?.changes.map((change) => change.path)).toEqual([paper]);
});

it('preserves both versions on a merge conflict', async () => {
  const { files, git, workspace, head, commit, sync } = await setup();
  await commit();
  files.set(paper, bytes('incoming'));
  head.mockResolvedValue(second);
  await expect(sync('pull')).rejects.toThrow('incoming-');
  expect(await workspace.readFile(paper)).toBe('edited');
  const incoming = (await git.branches()).find((name) => name.startsWith('incoming-'))!;
  expect(await git.readFileAtRef(paper, incoming)).toBe('incoming');
});

it('prevents stale tabs, new local commits and moved remote branches from publishing', async () => {
  const { head, workspace, copy, commit, sync, git } = await setup();
  const change = await commit();
  head.mockResolvedValue(second);
  await expect(sync(change)).rejects.toThrow('remote branch changed');
  await workspace.writeFile(paper, 'later');
  await git.stage(paper);
  await git.commit('Later', author);
  await expect(sync(change)).rejects.toThrow('Local commits changed');
  await saveLink(workspace, { ...copy.link, remote: second });
  await expect(sync('fetch')).rejects.toThrow('another tab');
});

it('publishes reviewed GitHub blobs and tree with a non-forced branch update, excluding uncommitted content', async () => {
  const { workspace, copy, commit, sync } = await setup();
  const change = await commit();
  await workspace.writeFile(paper, 'do not publish');
  const responses = [
    { sha: change.plan.changes[0]!.after!.oid },
    { sha: change.plan.tree },
    { sha: second },
    { ok: true },
  ];
  const send = vi.fn(async (_url: URL, _init: RequestInit) => Response.json(responses.shift()));
  vi.stubGlobal('fetch', send);
  await sync(change);
  expect(send.mock.calls.map(([url]) => url.pathname.split('/git/')[1])).toEqual([
    'blobs',
    'trees',
    'commits',
    'refs/heads/topic/1',
  ]);
  expect(send.mock.calls.map(([, init]) => JSON.parse(String(init.body)) as unknown)).toMatchObject([
    { content: btoa('edited') },
    { base_tree: change.plan.baseTree },
    { parents: [first], message: 'Edit' },
    { sha: second, force: false },
  ]);
  expect(send.mock.calls[3]![1].method).toBe('PATCH');
  expect((await readLink(workspace)).remote).toBe(second);
  expect((await inspectCopy(copy)).plan?.changes).toEqual([]);
  expect(await workspace.readFile(paper)).toBe('do not publish');
  expect(await workspace.readFile(workspacePath('.git/recto.json'))).not.toContain('secret');
});

it('guards GitLab updates and deletions by file revision in one batch', async () => {
  const { workspace, git, copy, sync } = await setup('gitlab');
  await workspace.writeFile(paper, 'edited');
  await workspace.remove(workspacePath('image.png'));
  await workspace.writeFile(workspacePath('new.md'), 'new');
  for (const path of [paper, 'image.png', 'new.md']) await git.stage(workspacePath(path));
  await git.commit('Changes', author);
  const { plan } = await inspectCopy(copy);
  const send = vi.fn(async (url: URL, _init: RequestInit) => {
    if (url.pathname.endsWith('/commits')) return Response.json({ id: second, parent_ids: [first] });
    const path = decodeURIComponent(url.pathname.split('/files/')[1]!);
    return Response.json({
      blob_id: plan!.changes.find((change) => change.path === path)?.before?.oid,
      last_commit_id: first,
    });
  });
  vi.stubGlobal('fetch', send);
  await sync({ plan: plan!, message: 'Publish' });
  const body = JSON.parse(String(send.mock.calls.at(-1)![1].body)) as { actions: unknown[] };
  expect(body).toMatchObject({ branch: 'topic/1', commit_message: 'Publish' });
  expect(body.actions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ action: 'update', file_path: paper, last_commit_id: first, content: btoa('edited') }),
      expect.objectContaining({ action: 'delete', file_path: 'image.png', last_commit_id: first }),
      expect.objectContaining({ action: 'create', file_path: 'new.md', content: btoa('new') }),
    ]),
  );
  expect((await readLink(workspace)).remote).toBe(second);
});

it('rejects changed destinations and never sends credentials to a replacement provider', async () => {
  const { workspace, copy, head, sync } = await setup();
  await saveLink(workspace, { ...copy.link, url: 'https://gitlab.com/group/other.git' });
  await expect(sync('fetch')).rejects.toThrow('destination has changed');
  expect(head).not.toHaveBeenCalled();
});

it('does not advance either checkpoint when GitHub rejects the branch update', async () => {
  const { workspace, copy, commit, sync } = await setup();
  const change = await commit();
  const responses = [{ sha: change.plan.changes[0]!.after!.oid }, { sha: change.plan.tree }, { sha: second }];
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      responses.length
        ? Response.json(responses.shift())
        : Response.json({ message: 'Protected branch' }, { status: 403 }),
    ),
  );
  await expect(sync(change)).rejects.toThrow('Protected branch');
  expect((await readLink(workspace)).remote).toBe(first);
  expect((await inspectCopy(copy)).plan).toEqual(change.plan);
});

it('keeps the previous checkpoint if GitLab reports a concurrent publication', async () => {
  const { workspace, commit, sync } = await setup('gitlab');
  const change = await commit();
  const responses = [
    { blob_id: change.plan.changes[0]!.before!.oid, last_commit_id: first },
    { id: second, parent_ids: ['3'.repeat(40)] },
  ];
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(responses.shift())),
  );
  await expect(sync(change)).rejects.toThrow('newer branch');
  expect((await readLink(workspace)).remote).toBe(first);
});

it('checks untracked files and unpushed commits including other branches before deleting a copy', async () => {
  const { workspace, git, commit } = await setup();
  expect(await unpublishedWork(workspace)).toEqual({ dirty: false, unpushed: false });
  await git.createBranch('other');
  await git.checkout('other');
  await workspace.writeFile(paper, 'edited');
  await git.stage(paper);
  await git.commit('new branch', author);
  await git.checkout('main');
  expect(await unpublishedWork(workspace)).toEqual({ dirty: false, unpushed: true });
  await git.deleteBranch('other');
  await workspace.writeFile(workspacePath('untracked.qmd'), 'new');
  expect(await unpublishedWork(workspace)).toEqual({ dirty: true, unpushed: false });
  await commit();
  expect(await unpublishedWork(workspace)).toEqual({ dirty: true, unpushed: true });
});

it.each(['github', 'gitlab'] as const)(
  'creates a new %s branch at the reviewed parent and follows it for sync',
  async (provider) => {
    const { workspace, commit, sync, head, copy } = await setup(provider);
    const change = await commit();
    const newBranch = 'team/review';
    head.mockImplementation(async (name) => {
      if (name === newBranch) throw new RemoteError(404, 'missing');
      return first;
    });
    const responses =
      provider === 'github'
        ? [
            { sha: change.plan.changes[0]!.after!.oid },
            { sha: change.plan.tree },
            { sha: second },
            { ref: 'refs/heads/team/review', object: { sha: second } },
          ]
        : [
            { blob_id: change.plan.changes[0]!.before!.oid, last_commit_id: first },
            { id: second, parent_ids: [first] },
          ];
    const send = vi.fn(async (_url: URL, _init: RequestInit) => Response.json(responses.shift()));
    vi.stubGlobal('fetch', send);
    await sync({ ...change, newBranch });
    const [url, init] = send.mock.calls.at(-1)!;
    expect(init.method).toBe('POST');
    const body = JSON.parse(String(init.body));
    if (provider === 'github') {
      expect(url.pathname).toMatch(/\/git\/refs$/);
      expect(body).toEqual({ ref: 'refs/heads/team/review', sha: second });
    } else {
      expect(url.pathname).toMatch(/\/repository\/commits$/);
      expect(body).toMatchObject({ branch: newBranch, start_sha: first, force: false });
    }
    expect(await readLink(workspace)).toMatchObject({ branch: newBranch, remote: second, local: change.plan.head });
    expect((await inspectCopy(copy)).plan?.changes).toEqual([]);
    head.mockResolvedValue(second);
    await sync('fetch');
    expect(head).toHaveBeenLastCalledWith(newBranch);
  },
);

it.each(['github', 'gitlab'] as const)(
  'never updates an existing or inaccessible %s branch when asked to create one',
  async (provider) => {
    const { workspace, commit, sync, head } = await setup(provider);
    const change = await commit();
    const send = vi.fn();
    vi.stubGlobal('fetch', send);
    await expect(sync({ ...change, newBranch: '../bad' })).rejects.toThrow('valid branch');
    await expect(sync({ ...change, newBranch: 'topic/1' })).rejects.toThrow('different');
    expect(head).not.toHaveBeenCalled();
    await expect(sync({ ...change, newBranch: 'taken' })).rejects.toThrow('already exists');
    head.mockResolvedValueOnce(first).mockRejectedValueOnce(new RemoteError(403, 'denied'));
    await expect(sync({ ...change, newBranch: 'restricted' })).rejects.toThrow('denied');
    expect(send).not.toHaveBeenCalled();
    expect(await readLink(workspace)).toMatchObject({ branch: 'topic/1', remote: first });
  },
);

it.each(['github', 'gitlab'] as const)(
  'keeps the original %s destination if the final branch creation fails',
  async (provider) => {
    const { workspace, commit, sync, head, copy } = await setup(provider);
    const change = await commit();
    head.mockResolvedValueOnce(first).mockRejectedValueOnce(new RemoteError(404, 'missing'));
    const responses =
      provider === 'github'
        ? [{ sha: change.plan.changes[0]!.after!.oid }, { sha: change.plan.tree }, { sha: second }]
        : [{ blob_id: change.plan.changes[0]!.before!.oid, last_commit_id: first }];
    const send = vi.fn(async () =>
      responses.length ? Response.json(responses.shift()) : Response.json({ message: 'conflict' }, { status: 409 }),
    );
    vi.stubGlobal('fetch', send);
    await expect(sync({ ...change, newBranch: 'review' })).rejects.toMatchObject({ status: 409 });
    expect(send).toHaveBeenCalledTimes(provider === 'github' ? 4 : 2);
    expect(await readLink(workspace)).toMatchObject({ branch: 'topic/1', remote: first });
    expect((await inspectCopy(copy)).plan).toEqual(change.plan);
  },
);

it('counts local files excluded by .gitignore before erasing a copy', async () => {
  const { workspace, git, copy } = await setup();
  const ignore = workspacePath('.gitignore');
  await workspace.writeFile(ignore, '*.local\n');
  await git.stage(ignore);
  const local = await git.commit('Ignore scratch files', author);
  await saveLink(workspace, { ...copy.link, local });
  await workspace.writeFile(workspacePath('notes.local'), 'draft');
  expect((await git.status()).every((item) => item.state === 'unmodified')).toBe(true);
  expect(await unpublishedWork(workspace)).toEqual({ dirty: true, unpushed: false });
});
