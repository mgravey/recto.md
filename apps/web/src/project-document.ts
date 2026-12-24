import { workspacePath } from '@recto/core';
import type { ProjectWorkspace, WorkspaceEntry } from '@recto/workspace';
import { isTextFile } from './workspace-files.js';

/** Project hints are data, never paths to read until matched against the visible file tree. */
export async function projectDocument(
  workspace: ProjectWorkspace,
  entries: readonly WorkspaceEntry[],
  lastFile: string | undefined,
  browserCopy: boolean,
) {
  const files = entries.filter((entry) => entry.kind === 'file').map((entry) => entry.path);
  const remembered = files.find((path) => path === lastFile && isTextFile(path));
  if (remembered) return remembered;
  const config = files.find((path) => path === 'recto.json');
  if (config) {
    try {
      if ((await workspace.stat(config)).size <= 16_384) {
        const { open } = JSON.parse(await workspace.readFile(config));
        const selected = files.find((path) => path === open && /\.(?:qmd|md|markdown)$/i.test(path));
        if (selected) return selected;
      }
    } catch {
      // A missing, unreadable or malformed hint must never prevent opening the project.
    }
  }
  for (const name of ['index.qmd', 'main.qmd', 'paper.qmd']) {
    const match = files.find((path) => path.toLowerCase() === name);
    if (match) return match;
  }
  const candidates = files.filter((path) => /\.qmd$/i.test(path));
  const root = candidates.find((path) => !path.includes('/'));
  if (root) return root;
  // Leave ordinary folders with unrelated subfolders at the file picker.
  if (
    candidates.length &&
    (browserCopy ||
      (await workspace.stat(workspacePath('.git/HEAD')).then(
        () => true,
        () => false,
      )))
  ) {
    return candidates.sort((a, b) => a.split('/').length - b.split('/').length)[0];
  }
  if (!browserCopy) return undefined;
  return files.find((path) => /^paper\.md$/i.test(path)) ?? files.find((path) => /^readme\.(md|markdown)$/i.test(path));
}
