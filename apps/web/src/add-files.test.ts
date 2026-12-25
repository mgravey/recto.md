import { expect, it, vi } from 'vitest';
import { RectoError, workspacePath } from '@recto/core';
import { MemoryWorkspace } from '@recto/workspace';
import { addFiles } from './add-files.js';

it('creates a new document and imports files byte-for-byte', async () => {
  const workspace = new MemoryWorkspace();
  expect(await addFiles(workspace, 'docs/Introduction.qmd')).toEqual(['docs/Introduction.qmd']);
  expect(await workspace.readFile(workspacePath('docs/Introduction.qmd'))).toBe('');
  await addFiles(workspace, [
    new File(['ref'], 'references.bib'),
    new File([new Uint8Array([0, 255, 1])], 'figure.png'),
  ]);
  expect(await workspace.readBytes(workspacePath('figure.png'))).toEqual(new Uint8Array([0, 255, 1]));
});
it('refuses traversal, metadata paths, existing files and folders before starting a batch', async () => {
  const workspace = new MemoryWorkspace({ 'paper.md': 'original', 'docs/file.md': '' });
  const write = vi.spyOn(workspace, 'writeBytes');
  for (const name of [
    'paper.md',
    '../paper.md',
    'docs/../notes.md',
    '/outside.md',
    '.git/HEAD.md',
    'nested/.GIT/config.md',
    '.recto/meta.json',
    '.markroot/comments/old/thread.yaml',
    'image.png',
    'bad\\path.md',
  ]) {
    await expect(addFiles(workspace, name)).rejects.toThrow();
  }
  await expect(addFiles(workspace, [new File([], 'docs')])).rejects.toThrow('already exists');
  await expect(addFiles(workspace, [new File([], 'other.md'), new File([], 'paper.md')])).rejects.toThrow(
    'already exists',
  );
  await expect(addFiles(workspace, [new File([], 'other.md'), new File([], 'Other.md')])).rejects.toThrow('distinct');
  vi.spyOn(workspace, 'stat').mockRejectedValueOnce(new RectoError('NOT_SUPPORTED', 'cannot read'));
  await expect(addFiles(workspace, 'test.md')).rejects.toThrow('cannot read');
  expect(write).not.toHaveBeenCalled();
});
