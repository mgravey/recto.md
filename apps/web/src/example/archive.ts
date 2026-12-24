import { zipSync } from 'fflate';
import type { DocumentSnapshot } from '@recto/document';
import { listTree, type GuardedWorkspace } from '@recto/workspace';

/** Download the working files, including comments and unsaved editor text, without carrying Git history. */
export async function exampleArchive(workspace: GuardedWorkspace, current: DocumentSnapshot) {
  const files: Record<string, Uint8Array> = {};
  for (const { path, kind } of await listTree(workspace)) {
    if (kind !== 'file' || path.startsWith('.git/')) continue;
    files[path] = path === current.path ? new TextEncoder().encode(current.source) : await workspace.readBytes(path);
  }
  return new Blob([zipSync(files)], { type: 'application/zip' });
}
