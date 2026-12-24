import { expect, it } from 'vitest';
import { MemoryWorkspace } from '@recto/workspace';
import { documentEntries } from './hooks/useWorkspaceDocuments.js';
import { projectDocument } from './project-document.js';

async function open(files: Record<string, string>, lastFile?: string, browser = true) {
  const workspace = new MemoryWorkspace(files);
  return projectDocument(workspace, await documentEntries(workspace), lastFile, browser);
}
const papers = {
  'README.md': '',
  'index.qmd': '',
  'main.qmd': '',
  'chapters/start.md': '',
  'recto.json': '{"open":"chapters/start.md"}',
};
it('prefers a remembered file over a project hint, then a Quarto document over README', async () => {
  expect(await open(papers, 'README.md')).toBe('README.md');
  expect(await open(papers, 'missing.md')).toBe('chapters/start.md');
  expect(await open({ ...papers, 'recto.json': 'bad' })).toBe('index.qmd');
  expect(await open({ 'README.md': '', 'a.qmd': '', 'main.qmd': '' })).toBe('main.qmd');
  expect(await open({ 'README.md': '', 'xx.qmd': '', 'docs/a.qmd': '' })).toBe('xx.qmd');
  expect(await open({ 'README.md': '', 'docs/a/b.qmd': '', 'docs/note.QMD': '' })).toBe('docs/note.QMD');
  expect(await open({ 'README.md': '' })).toBe('README.md');
});
it('limits project configuration to a small root file naming visible Markdown', async () => {
  for (const config of [
    '{"open":"../paper.md"}',
    '{"open":".git/secret.md"}',
    '{"open":"file.js"}',
    ' '.repeat(16500) + papers['recto.json'],
  ]) {
    expect(await open({ ...papers, 'recto.json': config, 'file.js': '', '.git/secret.md': '' })).toBe('index.qmd');
  }
  expect(await open({ '.git/HEAD': '', 'docs/note.qmd': '' }, undefined, false)).toBe('docs/note.qmd');
  expect(await open({ 'docs/note.qmd': '' }, undefined, false)).toBeUndefined();
});
