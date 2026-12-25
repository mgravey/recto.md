import { commentRevision, createSelector, type CommentStore, type CommentThread } from '@recto/comments';
import type { SourceRange, WorkspacePath } from '@recto/core';
import type { DraftComment, SharedDraft } from './draft.js';

/** Present exactly the same authors and thread identities in the live panel and after a save. */
export function projectThread(thread: DraftComment, source: string, range: SourceRange | undefined): CommentThread {
  const selector = range
    ? createSelector(source, range)
    : { from: 0, to: thread.exact.length, exact: thread.exact, prefix: '', suffix: '', blockLevel: false };
  const messages = thread.messages.map(({ id, createdAt, author, body }) => ({
    id,
    createdAt,
    body,
    // A chosen display name never grants edit rights to a project identity.
    author: { actorId: 'shared:' + id, displayName: author },
  }));
  return {
    id: thread.id,
    createdAt: thread.createdAt,
    updatedAt: messages.at(-1)!.createdAt,
    selector,
    status: 'open',
    messages,
  };
}

// Freeze both the messages and the positions against the precise source under review.
// Editors use LF offsets, even for a CRLF project. Convert once, in ascending order.
export function reviewComments(draft: SharedDraft): CommentThread[] {
  const { source, comments } = draft.getSnapshot();
  const pending = comments.filter((thread) => thread.messages.some((message) => !message.saved));
  if (!pending.length) return [];
  const ranges = pending.map((thread) => draft.commentRange(thread.id));
  const offsets = new Map<number, number>();
  if (draft.usesCRLF) {
    const points = ranges.flatMap((range) => (range ? [range.from, range.to] : [])).sort((a, b) => a - b);
    let position = 0,
      extra = 0;
    for (const point of points) {
      while (position < point + extra) if (source[position++] === '\r') extra++;
      offsets.set(point, point + extra);
    }
  }
  return pending.map((thread, index) => {
    const range = ranges[index];
    return projectThread(
      { ...thread, messages: thread.messages.filter((message) => !message.saved) },
      source,
      range && { from: offsets.get(range.from) ?? range.from, to: offsets.get(range.to) ?? range.to },
    );
  });
}

/** Stable host-assigned IDs make retries safe even when the previous save stopped mid-thread. */
export async function persistReviewComments(
  store: CommentStore,
  path: WorkspacePath,
  source: string,
  threads: readonly CommentThread[],
  commit: string | null,
) {
  await store.importLegacy(path, threads, await commentRevision(source, commit));
  const loaded = await store.loadWithIssues(path);
  for (const thread of threads) {
    const saved = loaded.threads.find((item) => item.id === thread.id);
    if (
      !saved ||
      thread.messages.some((message) => !saved.messages.some((m) => m.id === message.id && m.body === message.body))
    )
      throw new Error('Some comments could not be verified in the project. Check the comment files and retry.');
  }
  return loaded;
}
