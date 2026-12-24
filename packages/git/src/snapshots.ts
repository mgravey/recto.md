import './buffer-runtime.js';
import {
  checkout,
  init,
  isDescendent,
  readBlob,
  readCommit,
  readTree,
  writeBlob,
  writeCommit,
  writeRef,
  writeTree,
  type TreeObject,
} from 'isomorphic-git';
import { workspacePath } from '@recto/core';
import type { ProjectWorkspace } from '@recto/workspace';
import { createGitFs } from './index.js';

interface Directory {
  children: Map<string, Directory>;
  entries: TreeObject;
}

export interface SnapshotFile {
  oid: string;
  executable: boolean;
}

/** Separate local history for browser copies. A provider ID is never passed off as a local commit ID. */
export class SnapshotStore {
  private readonly repo;
  constructor(workspace: ProjectWorkspace) {
    this.repo = { fs: createGitFs(workspace), dir: '/repo' };
  }

  /** Only called on a newly allocated, empty workspace. */
  async initialize(
    branch: string,
    files: ReadonlyMap<string, Uint8Array>,
    executable: ReadonlySet<string>,
    message: string,
  ) {
    await init({ ...this.repo, defaultBranch: branch });
    const oid = await this.capture(files, executable, message);
    await writeRef({ ...this.repo, ref: `refs/heads/${branch}`, value: oid });
    await checkout({ ...this.repo, ref: branch });
    return oid;
  }

  /** Build immutable objects without modifying HEAD, the index, or the user's working files. */
  async capture(
    files: ReadonlyMap<string, Uint8Array>,
    executable: ReadonlySet<string>,
    message: string,
    parent?: string,
  ) {
    const directory = (): Directory => ({ children: new Map(), entries: [] });
    const root = directory();
    for (const [path, blob] of files) {
      if (workspacePath(path) !== path || path.split('/').some((part) => part.toLowerCase() === '.git'))
        throw new Error('Invalid repository path.');
      const parts = path.split('/');
      const name = parts.pop()!;
      let current = root;
      for (const part of parts) {
        if (!current.children.has(part)) current.children.set(part, directory());
        current = current.children.get(part)!;
      }
      current.entries.push({
        path: name,
        type: 'blob',
        mode: executable.has(path) ? '100755' : '100644',
        oid: await writeBlob({ ...this.repo, blob }),
      });
    }
    const save = async (dir: Directory): Promise<string> => {
      for (const [path, child] of dir.children) {
        dir.entries.push({ path, type: 'tree', mode: '040000', oid: await save(child) });
      }
      return writeTree({ ...this.repo, tree: dir.entries });
    };
    const author = {
      name: 'Recto import',
      email: 'import@recto.invalid',
      timestamp: Math.floor(Date.now() / 1000),
      timezoneOffset: 0,
    };
    return writeCommit({
      ...this.repo,
      commit: { tree: await save(root), author, committer: author, message, parent: parent ? [parent] : [] },
    });
  }

  async files(oid: string) {
    const { commit } = await readCommit({ ...this.repo, oid });
    const files = new Map<string, SnapshotFile>();
    const visit = async (tree: string, prefix: string) => {
      for (const entry of (await readTree({ ...this.repo, oid: tree })).tree) {
        const path = prefix + entry.path;
        if (entry.type === 'tree') await visit(entry.oid, path + '/');
        else if (entry.mode === '100644' || entry.mode === '100755')
          files.set(path, { oid: entry.oid, executable: entry.mode === '100755' });
        else throw new Error(`Unsupported Git entry at ${path}.`);
      }
    };
    await visit(commit.tree, '');
    return { files, tree: commit.tree };
  }

  async bytes(oid: string) {
    return (await readBlob({ ...this.repo, oid })).blob;
  }

  async includes(oid: string, ancestor: string) {
    return oid === ancestor || isDescendent({ ...this.repo, oid, ancestor, depth: -1 });
  }
}
