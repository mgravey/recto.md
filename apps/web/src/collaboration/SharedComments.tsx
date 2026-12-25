import { useState } from 'react';
import { CornerDownRight, MessageSquarePlus } from 'lucide-react';
import type { SourceRange } from '@recto/core';
import type { CommentThread } from '@recto/comments';
import { commentExcerpt } from './draft-comments.js';
import { MAX_COMMENT_LENGTH, type SharedDraft, type DraftSnapshot } from './draft.js';

interface Props {
  open: boolean;
  draft: SharedDraft;
  state: DraftSnapshot;
  selection: SourceRange;
  navigate(range: SourceRange): void;
  onOpenPrivate: (() => void) | undefined;
}

export function SharedComments({ open, draft, state, selection, navigate, onOpenPrivate }: Props) {
  const [bodies, setBodies] = useState<Record<string, string>>({});
  const [reply, setReply] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  if (!open) return null;
  const target = state.comments.find((thread) => thread.id === reply);
  const key = target?.id ?? '';
  const body = bodies[key] ?? '';
  const { from, to } = selection;
  const quote = commentExcerpt(draft.text.toString(), selection);
  const post = async () => {
    if (!body.trim() || !state.canComment || sending) return;
    setSending(true);
    setError('');
    try {
      if (target) await draft.reply(target.id, body);
      else await draft.addComment(selection, body);
      setBodies((previous) => ({ ...previous, [key]: '' }));
      setReply('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not post. Try again when connected.');
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="shared-comments">
      <div className="inspector-body">
        {onOpenPrivate && (
          <button className="wide" onClick={onOpenPrivate}>
            View private project comments
          </button>
        )}
        <p className="microcopy">
          Everyone in this draft can read these comments. The host saves them to the project during review.
        </p>
        {!state.comments.length && <p>Select text in either pane or place your cursor to start a discussion.</p>}
        {state.comments.map((thread) => {
          const range = draft.commentRange(thread.id);
          return (
            <article key={thread.id}>
              <button className="shared-excerpt" disabled={!range} onClick={() => range && navigate(range)}>
                {range ? thread.exact || 'At cursor' : 'Removed passage · ' + thread.exact}
              </button>
              {thread.messages.map((message) => (
                <div key={message.id}>
                  <strong>
                    <bdi>{message.author}</bdi>
                  </strong>
                  <small>{message.saved ? 'Saved' : 'Pending review'}</small>
                  <p>{message.body}</p>
                </div>
              ))}
              <button
                className="shared-reply"
                disabled={!state.canComment || sending}
                onClick={() => setReply(thread.id)}
              >
                <CornerDownRight size={14} /> Reply
              </button>
            </article>
          );
        })}
      </div>
      <div className="shared-composer">
        {target ? (
          <div>
            Reply to <bdi>{target.messages[0]?.author}</bdi>{' '}
            <button disabled={sending} onClick={() => setReply('')}>
              Cancel reply
            </button>
          </div>
        ) : (
          <div className="shared-excerpt">{quote ? '“' + quote + (to - from > 120 ? '…' : '') + '”' : 'At cursor'}</div>
        )}
        <textarea
          aria-label={target ? 'Reply' : 'New comment'}
          rows={3}
          value={body}
          maxLength={MAX_COMMENT_LENGTH}
          placeholder={target ? 'Write a reply…' : 'Write a comment…'}
          disabled={sending || state.finished}
          onChange={(event) => setBodies({ ...bodies, [key]: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void post();
            }
          }}
        />
        {!state.canComment && !state.finished && !state.paused && !sending && (
          <p role="status">
            {state.connected || state.self === 0
              ? 'Comments unavailable. Check that both browsers are up to date and the discussion has fewer than 256 messages.'
              : 'Reconnect to post.'}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        <button className="primary" onClick={() => void post()} disabled={sending || !state.canComment || !body.trim()}>
          <MessageSquarePlus size={15} />
          {target ? 'Send reply' : 'Add comment'}
        </button>
      </div>
    </div>
  );
}

export function PrivateComments({ threads, onBack }: { threads: readonly CommentThread[]; onBack(): void }) {
  return (
    <div className="inspector-body shared-private-comments">
      <button className="wide" onClick={onBack}>
        Back to shared comments
      </button>
      <p className="microcopy">Private · Comments from before sharing. Finish the session to reply or resolve them.</p>
      {threads.map((thread) => (
        <article key={thread.id}>
          <div className="shared-excerpt">{thread.selector.exact || 'At cursor'}</div>
          <small>{thread.status === 'resolved' ? 'Resolved' : 'Open'}</small>
          {thread.messages.map((message) => (
            <div key={message.id}>
              <strong>
                <bdi>{message.author.displayName}</bdi>
              </strong>
              <p>{message.body}</p>
            </div>
          ))}
        </article>
      ))}
    </div>
  );
}
