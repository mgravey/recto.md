import { afterEach, expect, it, vi } from 'vitest';
import { deleteBrowserCopy } from './storage.js';
import { removeCopy } from './removal.js';

vi.mock('@recto/settings', () => ({ hasProjectDrafts: vi.fn().mockResolvedValue(true) }));

afterEach(() => vi.unstubAllGlobals());

function setup() {
  const handle = { name: 'paper' } as FileSystemDirectoryHandle;
  const target = { isSameEntry: vi.fn().mockResolvedValue(true) };
  const parent = {
    getDirectoryHandle: vi.fn().mockResolvedValue(target),
    removeEntry: vi.fn().mockResolvedValue(undefined),
  };
  const copies = {
    getDirectoryHandle: vi.fn().mockResolvedValue(parent),
    removeEntry: vi.fn().mockResolvedValue(undefined),
  };
  const root = {
    resolve: vi.fn().mockResolvedValue(['recto-repositories', 'unique', 'paper']),
    getDirectoryHandle: vi.fn().mockResolvedValue(copies),
  };
  const confirm = vi.fn().mockReturnValue(false);
  vi.stubGlobal('navigator', { storage: { getDirectory: async () => root } });
  vi.stubGlobal('window', { confirm });
  return { handle, target, parent, copies, root, confirm };
}

it('never deletes a local folder, another OPFS directory or a replaced handle', async () => {
  const { handle, target, parent, copies, root } = setup();
  for (const path of [
    null,
    ['other', 'unique', 'paper'],
    ['recto-repositories', 'unique', 'paper', 'docs'],
    ['recto-repositories', 'unique', 'different'],
  ]) {
    root.resolve.mockResolvedValueOnce(path);
    await expect(deleteBrowserCopy(handle)).rejects.toThrow('not a Recto browser copy');
  }
  target.isSameEntry.mockResolvedValueOnce(false);
  await expect(deleteBrowserCopy(handle)).rejects.toThrow('changed');
  expect(parent.removeEntry).not.toHaveBeenCalled();
  expect(copies.removeEntry).not.toHaveBeenCalled();
});

it('warns about recovery and unknown Git state, and only deletes the exact copy after confirmation', async () => {
  const { handle, parent, copies, confirm } = setup();
  const close = vi.fn();
  const remove = () => removeCopy(handle, 'id', 'paper', true, () => ({ dirty: false, close }));
  expect(await remove()).toBe(false);
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('recovery drafts'));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('could not be checked'));
  expect(close).not.toHaveBeenCalled();
  expect(parent.removeEntry).not.toHaveBeenCalled();
  confirm.mockReturnValue(true);
  expect(await remove()).toBe(true);
  expect(close).toHaveBeenCalledOnce();
  expect(parent.removeEntry).toHaveBeenCalledWith('paper', { recursive: true });
  expect(copies.removeEntry).toHaveBeenCalledWith('unique');
});
