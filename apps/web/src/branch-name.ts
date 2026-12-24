/** Suggest a short, editable ref from the review title and the local commit. */
export function suggestBranch(title: string, oid: string, existing: readonly string[] = []) {
  const slug =
    title
      .split('\n')[0]!
      .toLowerCase()
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 48)
      .replace(/^-|-$/g, '') || 'edits';
  const base = 'recto-' + slug + (oid ? '-' + oid.slice(0, 7) : '');
  let name = base;
  for (let n = 2; existing.includes(name); n++) name = base + '-' + n;
  return name;
}

/** A conservative subset of Git refs accepted by both hosts. */
export function newBranchError(name: string, current: string) {
  if (!name) return 'Enter a new branch name.';
  if (name === current) return 'Choose a name different from the current branch.';
  if (
    !/^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/.test(name) ||
    name.length > 200 ||
    name.endsWith('.') ||
    name.includes('..') ||
    name.split('/').some((part) => !part || part.startsWith('.') || part.endsWith('.lock')) ||
    /^(?:HEAD$|refs\/|[0-9a-f]{40}$)/i.test(name)
  )
    return 'Use letters, numbers, hyphens, underscores, dots or slashes in a valid branch name.';
  return '';
}
