import { expect, it } from 'vitest';
import { workspacePath } from '@recto/core';
import { MemoryWorkspace } from '@recto/workspace';
import { IsomorphicGitRepository, SnapshotStore } from './index.js';

it('fetches immutable snapshots without disturbing the index, then merges into the working copy', async () => {
  const workspace = new MemoryWorkspace();
  const git = new IsomorphicGitRepository(workspace);
  const store = new SnapshotStore(workspace);
  const data = new Map([
    ['docs/paper.md', new Uint8Array([65])],
    ['run', new Uint8Array([0, 255])],
    ['.gitignore', new TextEncoder().encode('run\n')],
  ]);
  const modes = new Set(['run']);
  const base = await store.initialize('main', data, modes, 'Import');
  expect((await git.status()).every((item) => item.state === 'unmodified')).toBe(true);
  const { files } = await store.files(base);
  expect(files.get('run')?.executable).toBe(true);
  expect(Array.from(await store.bytes(files.get('run')!.oid))).toEqual([0, 255]);
  data.set('docs/paper.md', new Uint8Array([66]));
  const next = await store.capture(data, modes, 'Fetch', base);
  expect(await store.includes(next, base)).toBe(true);
  expect(await store.includes(base, next)).toBe(false);
  const path = workspacePath('docs/paper.md');
  expect(await workspace.readFile(path)).toBe('A');
  await git.merge(next, { actorId: 'local', displayName: 'Test', email: 'test@example.test' });
  expect(await workspace.readFile(path)).toBe('B');
  expect((await git.history())[0]?.oid).toBe(next);
  await expect(store.capture(new Map([['.git/config', new Uint8Array()]]), modes, 'Invalid')).rejects.toThrow(
    'Invalid',
  );
});
