import type { WorkspacePath } from '@recto/core';
import { IsomorphicGitRepository, SnapshotStore } from '@recto/git';
import { hasProjectDrafts } from '@recto/settings';
import { FileSystemAccessWorkspace, type GuardedWorkspace } from '@recto/workspace';
import { deleteBrowserCopy, readLink } from './storage.js';

// Git omits ignored files from status, but deleting this copy would erase those files too.
async function hasExtraFiles(
  workspace: GuardedWorkspace,
  tracked: Set<WorkspacePath>,
  directory?: WorkspacePath,
): Promise<boolean> {
  for (const entry of await workspace.listFiles(directory)) {
    if (entry.path === '.git') continue;
    if (entry.kind === 'file' ? !tracked.has(entry.path) : await hasExtraFiles(workspace, tracked, entry.path))
      return true;
  }
  return false;
}

/** A fetch can advance link.local without changing HEAD. Check ancestry in that direction. */
export async function unpublishedWork(workspace: GuardedWorkspace) {
  const link = await readLink(workspace);
  const git = new IsomorphicGitRepository(workspace);
  const store = new SnapshotStore(workspace);
  const files = await git.status();
  const dirty =
    files.some((file) => file.state !== 'unmodified') ||
    (await hasExtraFiles(workspace, new Set(files.map((file) => file.path))));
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
    const warnings = [
      state.dirty || drafts ? 'There are unsaved edits, comments or recovery drafts.' : '',
      work?.dirty ? 'There are uncommitted changes.' : '',
      work?.unpushed ? 'There are commits that have not been pushed.' : '',
      !work || drafts === undefined || workspace.skippedEntries.size > 0
        ? 'Some changes could not be checked. There may be unpublished work.'
        : '',
    ].filter(Boolean);
    if (
      warnings.length &&
      !window.confirm(
        [
          'Delete the browser copy of “' + name + '”?',
          ...warnings,
          'All files, local history and drafts in this copy will be erased. This cannot be undone. The remote repository will stay unchanged.',
        ].join('\n\n'),
      )
    )
      return false;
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
