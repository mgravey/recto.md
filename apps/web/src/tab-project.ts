const KEY = 'recto:tab-project';

interface TabProject {
  id: string;
  path?: string;
}

/** A synchronous reload hint. Only a known bookmark and a path in its file tree may reopen. */
export function tabProject(): TabProject | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(KEY) ?? 'null');
    if (typeof value?.id !== 'string' || !value.id) return;
    return { id: value.id, ...(typeof value.path === 'string' ? { path: value.path } : {}) };
  } catch {
    return undefined;
  }
}

export function rememberTabProject(id?: string, path?: string) {
  try {
    if (id) sessionStorage.setItem(KEY, JSON.stringify({ id, path }));
    else sessionStorage.removeItem(KEY);
  } catch {
    // When session storage is disabled the IndexedDB bookmarks still work.
  }
}
