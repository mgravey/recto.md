import { expect, it } from 'vitest';
import { newBranchError, suggestBranch } from './branch-name.js';

it('suggests a short valid name from the title, resolving known collisions', () => {
  const existing = ['recto-edit-resume-1234567', 'recto-edit-resume-1234567-2'];
  expect(suggestBranch('Edit résumé!\nOther words', '123456789', existing)).toBe('recto-edit-resume-1234567-3');
  expect(suggestBranch('中文', '')).toBe('recto-edits');
  expect(newBranchError(suggestBranch('x'.repeat(300), 'abcdef1234'), 'main')).toBe('');
});
it('rejects invalid and ambiguous new references', () => {
  for (const name of [
    'main',
    'HEAD',
    'a'.repeat(40),
    'a.lock/b',
    'a..b',
    'refs/heads/topic',
    'x//y',
    '.hidden',
    'end.',
    'bad branch',
    'first/-/',
    'bad@{',
    '',
  ]) {
    expect(newBranchError(name, 'main')).toBeTruthy();
  }
  expect(newBranchError('review/part-1', 'main')).toBe('');
});
