import { RectoError, workspacePath, type WorkspacePath } from '@recto/core';
import type { ProjectWorkspace } from '@recto/workspace';
import { isTextFile } from './workspace-files.js';

export const skippedDirectories = new Set(['.git', '.recto', '.markroot', 'node_modules', '.quarto', '_freeze']);

function newPath(name: string) {
  const path = workspacePath(name);
  if (
    path !== name ||
    /[\0-\x1f\x7f:]/.test(name) ||
    name.split('/').some((part) => skippedDirectories.has(part.toLowerCase()) || /[ .]$/.test(part))
  )
    throw new Error('Choose a file path inside the visible workspace.');
  return path;
}

async function checkMissing(workspace: ProjectWorkspace, path: WorkspacePath) {
  try {
    await workspace.stat(path);
  } catch (error) {
    if (error instanceof RectoError && error.code === 'NOT_FOUND') return;
    throw error;
  }
  throw new Error(path + ' already exists. Choose a different name.');
}

/** Validate the full selection before writing. Recheck each path after reading the upload. */
export async function addFiles(workspace: ProjectWorkspace & { readonly lockName?: string }, input: string | File[]) {
  const files =
    typeof input === 'string'
      ? [{ path: newPath(input), file: undefined }]
      : input.map((file) => ({ path: newPath(file.name), file }));
  if (typeof input === 'string' && !isTextFile(input))
    throw new Error('Choose an editable file extension such as .qmd, .md, .bib or .txt.');
  if (new Set(files.map((item) => item.path.toLowerCase())).size !== files.length)
    throw new Error('Select files with distinct names.');
  const write = async () => {
    for (const { path } of files) await checkMissing(workspace, path);
    for (const { path, file } of files) {
      const bytes = file ? new Uint8Array(await file.arrayBuffer()) : new Uint8Array();
      await checkMissing(workspace, path);
      await workspace.writeBytes(path, bytes);
    }
    return files.map((item) => item.path);
  };
  return workspace.lockName && navigator.locks ? navigator.locks.request(workspace.lockName, write) : write();
}
