import type { SnapshotFile, SnapshotStore } from '@recto/git';
import { newBranchError } from '../branch-name.js';
import { RemoteError, type Provider } from './provider.js';

interface Change {
  path: string;
  before: SnapshotFile | undefined;
  after: SnapshotFile | undefined;
}

export async function planPush(store: SnapshotStore, base: string, head: string) {
  if (!(await store.includes(head, base))) throw new Error('Pull the fetched changes before pushing.');
  const { files: previous, tree: baseTree } = await store.files(base);
  const { files, tree } = await store.files(head);
  const changes: Change[] = [];
  for (const path of new Set([...previous.keys(), ...files.keys()])) {
    const before = previous.get(path);
    const after = files.get(path);
    if (before?.oid !== after?.oid || before?.executable !== after?.executable) {
      if (path === '.recto/agent' || path.startsWith('.recto/agent/'))
        throw new Error('Agent channel files cannot be published.');
      changes.push({ path, before, after });
    }
  }
  return { changes, tree, baseTree, head };
}

export type PushPlan = Awaited<ReturnType<typeof planPush>>;

function json(body: unknown, method = 'POST'): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

function base64(bytes: Uint8Array) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

const moved = 'The remote branch changed. Pull before pushing again.';
function checkedId(id: string) {
  if (!/^[0-9a-f]{40}$/.test(id)) throw new Error('Unexpected commit ID. Fetch to verify the branch.');
  return id;
}

/** Publish exactly the reviewed tree delta. Never upload uncommitted files or force a ref update. */
export async function publish(
  api: Provider,
  store: SnapshotStore,
  branch: string,
  parent: string,
  plan: PushPlan,
  message: string,
  progress: (text: string) => void,
  newBranch?: string,
) {
  if (!message.trim() || !plan.changes.length) throw new Error('A message and committed changes are required.');
  if (newBranch !== undefined) {
    const error = newBranchError(newBranch, branch);
    if (error) throw new Error(error);
  }
  if ((await api.head(branch)) !== parent) throw new Error(moved);
  if (newBranch !== undefined) {
    const exists = await api.head(newBranch).then(
      () => true,
      (error: unknown) => {
        if (error instanceof RemoteError && error.status === 404) return false;
        throw error;
      },
    );
    if (exists) throw new Error('That branch already exists. Choose another name.');
  }
  if (api.remote.provider === 'github') {
    const tree = [];
    for (const { path, before, after } of plan.changes) {
      progress(`Preparing ${path}…`);
      if (after && after.oid !== before?.oid) {
        const { sha } = await api.request<{ sha: string }>(
          '/git/blobs',
          json({ content: base64(await store.bytes(after.oid)), encoding: 'base64' }),
        );
        if (sha !== after.oid) throw new Error('Uploaded file differs from the local commit.');
      }
      tree.push({
        path,
        type: 'blob',
        mode: (after ?? before)?.executable ? '100755' : '100644',
        sha: after?.oid ?? null,
      });
    }
    const result = await api.request<{ sha: string }>('/git/trees', json({ base_tree: plan.baseTree, tree }));
    if (result.sha !== plan.tree)
      throw new Error('GitHub returned a different file tree. The branch was left unchanged.');
    const commit = await api.request<{ sha: string }>(
      '/git/commits',
      json({ message, tree: plan.tree, parents: [parent] }),
    );
    const sha = checkedId(commit.sha);
    if ((await api.head(branch)) !== parent) throw new Error(moved);
    if (newBranch !== undefined) {
      const ref = 'refs/heads/' + newBranch;
      const created = await api.request<{ ref: string; object?: { sha?: string } }>('/git/refs', json({ ref, sha }));
      if (created.ref !== ref || created.object?.sha !== sha)
        throw new Error('Check the new branch on GitHub before retrying. Its creation could not be verified.');
      return sha;
    }
    const ref = branch.split('/').map(encodeURIComponent).join('/');
    await api.request(`/git/refs/heads/${ref}`, json({ sha, force: false }, 'PATCH'));
    return sha;
  }

  const actions = [];
  for (const { path, before, after } of plan.changes) {
    progress(`Preparing ${path}…`);
    if (before && after && before.executable !== after.executable)
      throw new Error('Changing executable permissions through GitLab is unsupported.');
    const file = before
      ? await api.request<{ last_commit_id: string; blob_id: string }>(
          `/repository/files/${encodeURIComponent(path)}?ref=${parent}`,
        )
      : undefined;
    if (file && file.blob_id !== before?.oid) throw new Error(moved);
    actions.push({
      file_path: path,
      action: !after ? 'delete' : before ? 'update' : 'create',
      ...(file ? { last_commit_id: checkedId(file.last_commit_id) } : {}),
      ...(after
        ? { encoding: 'base64', content: base64(await store.bytes(after.oid)), execute_filemode: after.executable }
        : {}),
    });
  }
  if ((await api.head(branch)) !== parent) throw new Error(moved);
  const result = await api.request<{ id: string; parent_ids: string[] }>(
    '/repository/commits',
    json({
      branch: newBranch ?? branch,
      ...(newBranch !== undefined ? { start_sha: parent, force: false } : {}),
      commit_message: message,
      actions,
    }),
  );
  if (result.parent_ids?.[0] !== parent)
    throw new Error('GitLab accepted the commit on a newer branch. Fetch and pull before continuing.');
  return checkedId(result.id);
}
