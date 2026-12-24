import { zipSync } from 'fflate';
import type { WorkspacePath } from '@recto/core';
import type { DocumentSnapshot } from '@recto/document';
import type { GuardedWorkspace } from '@recto/workspace';

/** Keep working files, saved comments and active editor text. Never traverse the local Git store. */
export async function projectArchive(workspace: GuardedWorkspace, current?: DocumentSnapshot) {
  const files = Object.create(null) as Record<string, Uint8Array>;
  async function collect(parent?: WorkspacePath) {
    for (const { path, kind } of await workspace.listFiles(parent)) {
      if (path === '.git' || path === '.recto/agent') continue;
      if (kind === 'directory') await collect(path);
      else
        files[path] =
          path === current?.path ? new TextEncoder().encode(current.source) : await workspace.readBytes(path);
    }
  }
  await collect();
  return new Blob([zipSync(files)], { type: 'application/zip' });
}
