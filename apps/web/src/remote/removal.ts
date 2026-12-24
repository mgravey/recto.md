import { IsomorphicGitRepository, SnapshotStore } from '@recto/git';
import { hasProjectDrafts } from '@recto/settings';
import { FileSystemAccessWorkspace, type GuardedWorkspace } from '@recto/workspace';
import { deleteBrowserCopy, readLink } from './storage.js';

/** A fetch can advance link.local without changing HEAD. Check ancestry in that direction. */
export async function unpublishedWork(workspace: GuardedWorkspace) {
  const link = await readLink(workspace);
  const git = new IsomorphicGitRepository(workspace);
  const store = new SnapshotStore(workspace);
  const dirty = (await git.status()).some((file) => file.state !== 'unmodified');
  for (const ref of ['HEAD', ...(await git.branches()).map((name) => 'refs/heads/' + name)]) {
    const [tip] = await git.history(1, ref);
    if (!tip) throw new Error('Missing local commit.');
    if (!(await store.includes(link.local, tip.oid))) return { dirty, unpushed: true };
  }
  return { dirty, unpushed: false };
}

export async function removeCopy(
  handle: FileSystemDirectoryHandle,
  id: string,
  name: string,
  current: boolean,
  check: () => { dirty: boolean; close(): void },
) {
  const workspace = new FileSystemAccessWorkspace(handle, { id });
  const remove = async () => {
    const [work, drafts] = await Promise.all([
      unpublishedWork(workspace).catch(() => undefined),
      hasProjectDrafts(id).catch(() => undefined),
    ]);
    if (navigator.locks) {
      const { held } = await navigator.locks.query();
      const open = held?.filter((lock) => lock.name === 'recto:open:' + id).length ?? 0;
      if (open > (current ? 1 : 0))
        throw new Error('Close this copy in other Recto tabs and windows before deleting it.');
    }
    const state = check();
    const message = [
      'Delete the browser copy of “' + name + '”?',
      state.dirty || drafts ? 'There are unsaved edits or recovery drafts.' : '',
      work?.dirty ? 'There are uncommitted changes.' : '',
      work?.unpushed ? 'There are commits that have not been pushed.' : '',
      !work || drafts === undefined ? 'Some changes could not be checked. There may be unpublished work.' : '',
      'All files, local history and drafts in this copy will be erased. This cannot be undone. The remote repository will stay unchanged.',
    ]
      .filter(Boolean)
      .join('\n\n');
    if (!window.confirm(message)) return false;
    state.close();
    await deleteBrowserCopy(handle);
    return true;
  };
  try {
    return navigator.locks
      ? await navigator.locks.request(workspace.lockName, { ifAvailable: true }, async (lock) => {
          if (!lock) throw new Error('This project is being saved. Try again when it finishes.');
          return remove();
        })
      : await remove();
  } finally {
    workspace.close();
  }
}
