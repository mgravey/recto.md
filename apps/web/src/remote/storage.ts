import { workspacePath } from '@recto/core';
import { FileSystemAccessWorkspace, type ProjectWorkspace } from '@recto/workspace';
import { requestPersistentStorage } from '../browser-persistence.js';
import { parseRemote, remoteUrl, type Provider } from './provider.js';
import { serverFor, server, type Server } from './server.js';

const ROOT = 'recto-repositories';
const LINK = workspacePath('.git/recto.json');
export interface RemoteLink {
  url: string;
  server?: Server;
  branch: string;
  remote: string;
  local: string;
}

export function browserStorageAvailable() {
  return (
    typeof navigator.storage?.getDirectory === 'function' &&
    typeof FileSystemFileHandle !== 'undefined' &&
    'createWritable' in FileSystemFileHandle.prototype
  );
}

export async function isBrowserCopy(handle: FileSystemDirectoryHandle) {
  if (!browserStorageAvailable()) return false;
  const root = await navigator.storage.getDirectory();
  const path = await root.resolve(handle);
  return path?.length === 3 && path[0] === ROOT;
}

/** Re-resolve the exact OPFS handle immediately before removal. A folder name is never sufficient. */
export async function deleteBrowserCopy(handle: FileSystemDirectoryHandle) {
  const root = await navigator.storage.getDirectory();
  const path = await root.resolve(handle);
  if (path?.length !== 3 || path[0] !== ROOT || !path[1] || path[2] !== handle.name)
    throw new Error('This is not a Recto browser copy.');
  const copies = await root.getDirectoryHandle(ROOT);
  const parent = await copies.getDirectoryHandle(path[1]);
  const target = await parent.getDirectoryHandle(handle.name);
  if (!(await target.isSameEntry(handle))) throw new Error('The saved copy changed. Reopen the list.');
  await parent.removeEntry(handle.name, { recursive: true });
  // Only remove an empty container. Never recurse into another project's directory.
  await copies.removeEntry(path[1]).catch(() => undefined);
}

export async function readLink(workspace: ProjectWorkspace): Promise<RemoteLink> {
  const { url, branch, remote, local, server: instance } = JSON.parse(await workspace.readFile(LINK)) as RemoteLink;
  const host = instance ? server(instance.provider, instance.base) : undefined;
  if (
    typeof branch !== 'string' ||
    !branch ||
    !/^[0-9a-f]{40}$/.test(remote) ||
    !/^[0-9a-f]{40}$/.test(local) ||
    remoteUrl(parseRemote(url, host)) !== url
  )
    throw new Error('Invalid browser repository metadata.');
  return { url, branch, remote, local, ...(host ? { server: host } : {}) };
}

export async function saveLink(workspace: ProjectWorkspace, link: RemoteLink) {
  const { url, branch, remote, local } = link;
  const host = link.server ? server(link.server.provider, link.server.base) : undefined;
  await workspace.writeFile(LINK, JSON.stringify({ url, branch, remote, local, server: host }));
}

async function repositories() {
  return (await navigator.storage.getDirectory()).getDirectoryHandle(ROOT, { create: true });
}

interface IterableDirectory extends FileSystemDirectoryHandle {
  values(): AsyncIterableIterator<FileSystemDirectoryHandle | FileSystemFileHandle>;
}

/** Includes copies no longer in the twelve most recent bookmarks. */
export async function listCopies() {
  const copies: Array<{ handle: FileSystemDirectoryHandle; link: RemoteLink }> = [];
  for await (const dir of ((await repositories()) as IterableDirectory).values()) {
    if (dir.kind !== 'directory') continue;
    for await (const handle of (dir as IterableDirectory).values()) {
      if (handle.kind !== 'directory') continue;
      const link = await readLink(new FileSystemAccessWorkspace(handle)).catch(() => undefined);
      if (link) copies.push({ handle, link });
    }
  }
  return copies;
}

export function copyLabel(project: string, branch: string) {
  return `${project.split('/').at(-1)} · ${branch}`.replace(/[^\w. ·-]/gu, '-').slice(0, 100);
}

export async function importBranch(api: Provider, branch: string, progress: (text: string) => void) {
  const remote = await api.head(branch);
  if (remote.length !== 40) throw new Error('Only SHA-1 Git repositories are supported.');
  const files = await api.snapshot(remote, progress);
  api.signal.throwIfAborted();
  progress('Saving a browser copy…');
  requestPersistentStorage();
  const root = await repositories();
  const id = crypto.randomUUID();
  const directory = await root.getDirectoryHandle(id, { create: true });
  try {
    const label = copyLabel(api.remote.project, branch);
    const handle = await directory.getDirectoryHandle(label, { create: true });
    const workspace = new FileSystemAccessWorkspace(handle);
    const { SnapshotStore } = await import('@recto/git');
    const local = await new SnapshotStore(workspace).initialize(
      'main',
      files,
      files.executable,
      `Import ${branch} at ${remote}`,
    );
    api.signal.throwIfAborted();
    await saveLink(workspace, {
      url: remoteUrl(api.remote),
      ...(api.remote.base ? { server: serverFor(api.remote) } : {}),
      branch,
      remote,
      local,
    });
    return handle;
  } catch (error) {
    await root.removeEntry(id, { recursive: true }).catch(() => undefined);
    throw error;
  }
}
