import { useMemo, useState } from 'react';
import { locateComments, type CommentSelector, type CommentThread, type ParsedComments } from '@recto/comments';
import type { SourceRange } from '@recto/core';
import { useEvent } from '../hooks/useEvent.js';
import { CommentsPanel } from '../panels/CommentsPanel.js';
import { MAX_COMMENT_LENGTH, type DraftSnapshot, type SharedDraft } from './draft.js';
import { projectThread } from './review-comments.js';

interface Options {
  draft: SharedDraft;
  state: DraftSnapshot;
  selection: SourceRange | undefined;
  privateThreads: readonly CommentThread[];
  navigate(range: SourceRange): void;
  open: boolean;
  onOpen(): void;
  reportError(error: unknown): void;
}

// Project selectors can contain CRLF. The live document, Yjs anchors and both
// editor panes use LF. locateComments finds the new offsets from the context.
function lfSelector(selector: CommentSelector): CommentSelector {
  return {
    ...selector,
    exact: selector.exact.replaceAll('\r\n', '\n'),
    prefix: selector.prefix.replaceAll('\r\n', '\n'),
    suffix: selector.suffix.replaceAll('\r\n', '\n'),
  };
}

function lfThread(thread: CommentThread): CommentThread {
  const { selector, resolution } = thread;
  return {
    ...thread,
    selector: lfSelector(selector),
    ...(resolution && { resolution: { ...resolution, selector: lfSelector(resolution.selector) } }),
  };
}

/** Project comments are a local overlay. Only live threads have targets on the wire. */
export function useDraftComments({
  draft,
  state,
  selection,
  privateThreads,
  navigate,
  open,
  onOpen,
  reportError,
}: Options) {
  const [body, setBody] = useState('');
  const [replies, setReplies] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);
  const [activeId, setActiveId] = useState<string>();
  const [revealRequest, setRevealRequest] = useState(0);
  const [focusRequest, setFocusRequest] = useState(0);
  const { comments, source } = state;
  const local = useMemo(() => {
    // A recovered draft may already contain threads saved in the project.
    // Never append private replies to a live thread, even with the same ID.
    const shared = new Set(comments.map((thread) => thread.id));
    const threads = privateThreads.filter((thread) => !shared.has(thread.id));
    return draft.usesCRLF ? threads.map(lfThread) : threads;
  }, [comments, privateThreads, draft]);
  const privateThreadIds = useMemo(() => new Set(local.map((thread) => thread.id)), [local]);
  const messageStatus = useMemo(() => {
    const labels = new Map<string, string>();
    for (const thread of comments) {
      for (const message of thread.messages) labels.set(message.id, message.saved ? 'Saved' : 'Pending review');
    }
    return labels;
  }, [comments]);
  const parsed = useMemo<ParsedComments>(() => {
    const text = source.replaceAll('\r\n', '\n');
    const project = locateComments(text, local);
    const ranges = new Map(project.ranges);
    const orphans = [...project.orphans];
    const live = comments.map((thread) => {
      // Resolve against item identities, even when the passage occurs multiple times.
      const range = draft.commentRange(thread.id);
      if (range) ranges.set(thread.id, range);
      else orphans.push(thread.id);
      return projectThread(thread, text, range);
    });
    return { ...project, threads: [...live, ...local], ranges, orphans };
  }, [comments, draft, source, local]);

  const activate = useEvent((id: string) => {
    setActiveId(id);
    setFocusRequest(0);
    setRevealRequest((count) => count + 1);
    onOpen();
    const range = parsed.ranges.get(id);
    if (range) navigate(range);
  });
  const completeSelection = useEvent((range: SourceRange, fromPreview = false) => {
    if (open && (fromPreview || range.from !== range.to)) setFocusRequest((count) => count + 1);
  });
  const post = async (id?: string) => {
    if (sending || !state.canComment) return;
    if (id ? privateThreadIds.has(id) || !replies[id]?.trim() : !selection || !body.trim()) return;
    setSending(true);
    try {
      if (id) {
        await draft.reply(id, replies[id]!);
        setReplies((previous) => ({ ...previous, [id]: '' }));
      } else {
        await draft.addComment(selection!, body);
        setBody('');
      }
    } catch (error) {
      // Keep the text until the host confirms receipt, including after a reconnect.
      reportError(error);
    } finally {
      setSending(false);
    }
  };
  const postingUnavailable =
    state.canComment || sending
      ? undefined
      : state.finished
        ? 'This session has ended.'
        : state.paused
          ? 'Posting is paused during final review.'
          : !state.connected && state.self !== 0
            ? 'Reconnect to post.'
            : 'Comments unavailable. Check that everyone is up to date and the discussion has fewer than 256 messages.';
  const panel = open && (
    <CommentsPanel
      parsed={parsed}
      activeId={activeId}
      revealRequest={revealRequest}
      selection={selection}
      body={body}
      setBody={setBody}
      focusRequest={focusRequest}
      replies={replies}
      setReplies={setReplies}
      onAdd={() => void post()}
      onReply={(id) => void post(id)}
      onNavigate={activate}
      busy={sending || state.finished}
      maxLength={MAX_COMMENT_LENGTH}
      privateThreadIds={privateThreadIds}
      messageStatus={messageStatus}
      postingUnavailable={postingUnavailable}
      composerHint="All writers can see new comments and replies. The host saves them during review."
    />
  );
  return { parsed, activeId, activate, completeSelection, panel, privateThreadIds };
}
