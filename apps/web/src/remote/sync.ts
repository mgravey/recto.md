import { SnapshotStore, type IsomorphicGitRepository } from '@recto/git';
import type { GuardedWorkspace } from '@recto/workspace';
import { parseRemote, remoteUrl, type Provider } from './provider.js';
import { planPush, publish, type PushPlan } from './publish.js';
import { readLink, saveLink, type RemoteLink } from './storage.js';

export interface BrowserRepository {
  workspace: GuardedWorkspace;
  git: IsomorphicGitRepository;
  link: RemoteLink;
}

export async function inspectCopy({ workspace, git, link }: BrowserRepository) {
  const store = new SnapshotStore(workspace);
  const [head] = await git.history(1);
  if (!head || (await git.currentBranch()) !== 'main')
    throw new Error('Check out the local main branch to sync this copy.');
  if (!(await store.includes(head.oid, link.local))) return { incoming: true, head };
  const plan = await planPush(store, link.local, head.oid);
  return { incoming: false, head, plan };
}

export async function syncCopy(
  copy: BrowserRepository,
  api: Provider,
  action: 'fetch' | 'pull' | { plan: PushPlan; message: string; newBranch?: string },
  progress: (text: string) => void,
  update: (link: RemoteLink) => void,
) {
  const { workspace, git } = copy;
  const store = new SnapshotStore(workspace);
  const run = async () => {
    const link = await readLink(workspace);
    const destination = parseRemote(link.url, link.server);
    if (
      link.url !== remoteUrl(api.remote) ||
      link.branch !== copy.link.branch ||
      destination.provider !== api.remote.provider ||
      destination.project !== api.remote.project
    )
      throw new Error('The destination has changed. Reopen this browser copy before syncing.');
    if (link.local !== copy.link.local || link.remote !== copy.link.remote) {
      update(link);
      throw new Error('This copy changed in another tab. Reopen sync and review the latest changes.');
    }
    const remember = async (local: string, remote: string, branch = link.branch) => {
      const next = { ...link, local, remote, branch };
      await saveLink(workspace, next);
      update(next);
    };
    const done = (message: string, pulled = false) => ({ message, pulled });
    if (typeof action === 'object') {
      const { plan, message, newBranch } = action;
      const [head] = await git.history(1);
      if (head?.oid !== plan.head || (await git.currentBranch()) !== 'main')
        throw new Error('Local commits changed. Review the changes again.');
      const remote = await publish(api, store, link.branch, link.remote, plan, message, progress, newBranch);
      const target = newBranch ?? link.branch;
      try {
        await remember(head.oid, remote, target);
      } catch (cause) {
        throw new Error(
          `Published on ${target}, but Recto could not save the sync details. Check the branch before retrying.`,
          { cause },
        );
      }
      return done(`Published ${remote.slice(0, 8)} on ${target}.`);
    }

    const remote = await api.head(link.branch);
    let local = link.local;
    if (remote.length !== 40) throw new Error('Only SHA-1 Git repositories are supported.');
    if (remote !== link.remote) {
      const previous = new Map<string, Uint8Array>();
      for (const [path, file] of (await store.files(link.local)).files) {
        api.signal.throwIfAborted();
        previous.set(path, await store.bytes(file.oid));
      }
      const files = await api.snapshot(remote, progress, previous);
      progress('Saving the fetched snapshot…');
      local = await store.capture(files, files.executable, `Fetch ${link.branch} at ${remote}`, link.local);
      await remember(local, remote);
    }
    if (action === 'fetch') return done(`Fetched ${remote.slice(0, 8)}. Working files unchanged.`);
    api.signal.throwIfAborted();
    if ((await git.currentBranch()) !== 'main') throw new Error('Check out the local main branch to pull.');
    const [head] = await git.history(1);
    if (!head) throw new Error('Missing local branch.');
    if (await store.includes(head.oid, local)) return done('No incoming changes.');
    if ((await git.status()).some((item) => item.state !== 'unmodified'))
      throw new Error('Commit or remove local changes before pulling.');
    progress('Applying changes…');
    const preview = await git.previewMerge(local);
    if (!preview.clean) {
      const name = `incoming-${local.slice(0, 10)}`;
      if (!(await git.branches()).includes(name)) await git.createBranch(name, local);
      throw new Error(
        `Could not merge automatically. Your files are unchanged. Compare the local ${name} branch to review the incoming files.`,
      );
    }
    await git.merge(
      local,
      { displayName: 'Recto import', email: 'import@recto.invalid', actorId: 'import' },
      `Pull ${link.branch} at ${remote}`,
      { branch: 'main', oid: head.oid },
    );
    return done(`Pulled ${remote.slice(0, 8)} from ${link.branch}.`, true);
  };
  return typeof navigator !== 'undefined' && navigator.locks
    ? navigator.locks.request(`recto:sync:${copy.link.url}#${copy.link.branch}`, run)
    : run();
}
