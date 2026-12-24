import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { diffLines } from 'diff';
import { Download, Eye, FileDiff, MousePointer2, PenLine, Save } from 'lucide-react';
import { BrandMark } from '../components/BrandMark.js';
import { PaneErrorBoundary } from '../components/PaneErrorBoundary.js';
import { useEvent } from '../hooks/useEvent.js';
import type { HostDocument } from './Collaboration.js';
import { SharedEditor } from './SharedEditor.js';
import { TrustedDevices } from './TrustedDevices.js';
import { SharedPreview } from './SharedPreview.js';
import { validateSource, type SharedDraft, type DraftSnapshot } from './draft.js';

export function downloadSource(source: string, extension: 'md' | 'qmd') {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([source], { type: 'text/plain;charset=utf-8' }));
  link.download = 'shared-draft.' + extension;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

interface Props {
  draft: SharedDraft;
  state: DraftSnapshot;
  host?: HostDocument;
  writers: ReactNode;
  landing: ReactNode;
  hasOfflineGuest(): boolean;
  conflict?: boolean;
  leave(): void;
  children: ReactNode;
}

function ChangeStatus({ draft }: { draft: SharedDraft }) {
  const { changes } = draft;
  const status = useSyncExternalStore(changes.subscribe, () =>
    changes.truncated ? 'Only recent edits shown' : changes.marks.length ? 'Others’ edits' : 'No edits from others',
  );
  return (
    <span className="together-changes">
      {status}
      <button
        disabled={!changes.truncated && !changes.marks.length}
        title="Start tracking from this version on this device. The draft stays unchanged."
        onClick={() => changes.reset()}
      >
        Clear marks
      </button>
    </span>
  );
}

function Changes({ before, after }: { before: string; after: string }) {
  const parts = useMemo(() => diffLines(before, after, { timeout: 150, maxEditLength: 2000 }), [before, after]);
  if (before === after) return <p>This version is already saved.</p>;
  if (!parts)
    return (
      <>
        <p>Large change. Review the full replacement below.</p>
        <pre>{after}</pre>
      </>
    );
  return (
    <pre aria-label="Changes since the last save">
      {parts.map((part, index) =>
        part.added ? (
          <ins key={index}>{part.value}</ins>
        ) : part.removed ? (
          <del key={index}>{part.value}</del>
        ) : (
          part.value
        ),
      )}
    </pre>
  );
}

function ReviewDialog({ children, cancel }: { children: ReactNode; cancel(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      className="together-card together-review"
      aria-labelledby="review-heading"
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        cancel();
      }}
    >
      {children}
    </dialog>
  );
}

export function DraftSession({
  draft,
  state,
  host,
  writers,
  landing,
  hasOfflineGuest,
  conflict,
  leave,
  children,
}: Props) {
  const starting = Boolean(landing);
  const offlineGuest = hasOfflineGuest();
  const [pane, setPane] = useState<{ mode: 'source' | 'visual' | 'preview'; anchor?: number }>({ mode: 'visual' });
  const locked = state.paused || state.finished;
  const [pointers, setPointers] = useState(true);
  const [showChanges, setShowChanges] = useState(false);
  const [baseline, setBaseline] = useState(host?.source ?? '');
  const [review, setReview] = useState<{ finish: boolean; source: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [blocked, setBlocked] = useState(false);
  const open = (finish: boolean) => {
    if (review || busy) return;
    if (host && finish) draft.pause(true);
    setReview({ finish, source: draft.source() });
    setError('');
  };
  const cancel = () => {
    if (busy) return;
    if (host && review?.finish) draft.pause(false);
    setReview(undefined);
  };
  const download = () => downloadSource(draft.source(), state.extension);
  const shortcut = useEvent((event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      !(event.ctrlKey || event.metaKey) ||
      event.key.toLowerCase() !== 's'
    )
      return;
    event.preventDefault();
    if (host) open(false);
    else download();
  });
  useEffect(() => {
    if (starting) return;
    const warn = (event: BeforeUnloadEvent) => {
      const s = draft.getSnapshot();
      if ((s.ready && (!s.saved || !s.synced) && !s.finished) || (!s.stored && !s.saved)) {
        event.preventDefault();
        event.returnValue = true;
      }
    };
    window.addEventListener('keydown', shortcut);
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('keydown', shortcut);
      window.removeEventListener('beforeunload', warn);
    };
  }, [draft, shortcut, starting]);

  // A normal review is frozen at opening. Finishing waits for the pause acknowledgement
  // so a last in-flight edit is included before the final review.
  const source = review?.finish ? state.source : review?.source;
  const waiting = host && review?.finish && state.connected && (!state.paused || !state.synced);
  const issue =
    conflict || blocked
      ? 'Saving stopped. The original file changed or is unavailable. Download this draft and compare it with the project.'
      : undefined;
  const finish = async (clear: boolean) => {
    // A guest may disconnect while the file is being saved. Keep the host's
    // existing draft ID so that guest can merge outstanding edits later.
    const retain = hasOfflineGuest();
    draft.end();
    await draft.flush();
    const latest = draft.getSnapshot();
    if (
      !latest.saved &&
      !latest.stored &&
      !window.confirm('There is no recovery copy of these edits. Leave and lose this version?')
    ) {
      setBusy(false);
      return;
    }
    if (clear && !retain && !issue && latest.saved && latest.stored) {
      try {
        await draft.clearSavedCopy();
      } catch {
        setError('Could not clear the recovery copy. You can delete it later from Write together.');
        setBusy(false);
        return;
      }
    }
    leave();
  };
  const exit = () => {
    const now = draft.getSnapshot();
    setBusy(true);
    void finish((now.synced || now.finished || Boolean(host && !now.connected)) && !error);
  };
  const save = async () => {
    if (!host || busy || issue || source === undefined) return;
    if (review?.finish && (draft.source() !== source || waiting)) return;
    setBusy(true);
    try {
      validateSource(source);
      await host.save(source);
      setBaseline(source);
      await draft.saved(source);
      const now = draft.getSnapshot();
      if (review?.finish && now.saved && (now.finished || !now.connected || (now.synced && now.paused))) {
        await finish(true);
      } else if (!review?.finish) setReview(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save this version.');
      setBlocked(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className={starting ? 'together together-landing' : 'together together-session'}>
      {!starting && (
        <header className="together-toolbar">
          <BrandMark className="brand-mark" title="Recto" motion="still" />
          <strong title={host?.path}>{host?.path ?? 'Shared draft.' + state.extension}</strong>
          <div className="together-actions">
            <button
              aria-pressed={pointers}
              onClick={() => setPointers(!pointers)}
              title="Share your mouse pointer and show other writers’ pointers"
            >
              <MousePointer2 />
              Pointers
            </button>
            <button
              aria-pressed={showChanges}
              onClick={() => setShowChanges(!showChanges)}
              title="Show other writers’ additions and deletions in Source and Visual. Hover a change to see its author."
            >
              <FileDiff />
              Others’ edits
            </button>
            <button
              aria-pressed={pane.mode === 'visual'}
              onClick={() => setPane({ mode: pane.mode === 'visual' ? 'source' : 'visual' })}
              title="Show or hide the visual editor beside the Markdown source"
            >
              <PenLine />
              Visual
            </button>
            <button
              aria-pressed={pane.mode === 'preview'}
              onClick={() => setPane({ mode: pane.mode === 'preview' ? 'visual' : 'preview' })}
              title="Preview the rendered document. Click text to edit it in Visual."
            >
              <Eye />
              Preview
            </button>
            <button onClick={download}>
              <Download />
              Download source
            </button>
            {host && (
              <button className="primary" disabled={state.saved || Boolean(issue)} onClick={() => open(false)}>
                <Save />
                Review &amp; save
              </button>
            )}
            <button onClick={() => open(true)}>{host ? 'Finish' : 'Leave'}</button>
          </div>
        </header>
      )}
      {!starting && writers}
      {/* Keep other guests' verification frames and manual answers mounted as the first writer joins. */}
      {(starting || children || state.finished || state.paused || state.error || state.storageError || issue) && (
        <section className={starting ? 'together-card' : 'together-alerts'}>
          {starting && (
            <header>
              <BrandMark className="brand-mark" title="Recto" motion="still" /> <span> / </span> Write together
            </header>
          )}
          {state.finished && <p>The session ended. You can still download this copy.</p>}
          {state.paused && !host && <p>The host is reviewing the final version. Editing is paused.</p>}
          {state.error && <p role="alert">{state.error}</p>}
          {issue && <p role="alert">{issue}</p>}
          {state.storageError && <p role="alert">{state.storageError}</p>}
          {children}
          {landing}
        </section>
      )}
      {!starting && (
        <div className={'together-panes' + (pane.mode === 'source' ? '' : ' split')}>
          <SharedEditor
            draft={draft}
            pointers={pointers}
            showChanges={showChanges}
            locked={locked}
            visual={pane.mode === 'visual'}
            visualAnchor={pane.anchor}
          />
          {pane.mode === 'preview' && (
            <PaneErrorBoundary label="Shared preview">
              <SharedPreview
                source={state.source}
                extension={state.extension}
                onEdit={locked ? undefined : (anchor) => setPane({ mode: 'visual', anchor })}
              />
            </PaneErrorBoundary>
          )}
        </div>
      )}
      {!starting && (
        <footer className="together-info">
          {showChanges && <ChangeStatus draft={draft} />}
          <span>
            {state.stored ? 'Copy on this device' : state.storageError ? 'Recovery unavailable' : 'Storing local copy…'}
          </span>
          {state.id && <span>Draft {state.id.slice(0, 8)}</span>}
          <span>
            {state.finished
              ? 'Disconnected'
              : !state.connected
                ? host
                  ? 'No guests connected'
                  : 'Offline'
                : !state.synced
                  ? 'Syncing…'
                  : host
                    ? 'Synced with connected guests'
                    : 'Synced with host'}
          </span>
          <span>{state.saved ? 'Saved by host' : 'Unsaved changes'}</span>
          <TrustedDevices />
        </footer>
      )}
      {review && source !== undefined && (
        <ReviewDialog cancel={cancel}>
          <h2 id="review-heading">
            {review.finish ? (host ? 'Finish writing together?' : 'Leave this draft?') : 'Review changes'}
          </h2>
          {waiting && <p role="status">Waiting for all connected writers to confirm the same text…</p>}
          {review.finish &&
            (offlineGuest || (state.connected && !state.synced) || (!host && !state.connected && !state.finished)) && (
              <p role="alert">
                {host
                  ? 'Some guests’ latest edits may be missing. Finishing ends the session for everyone.'
                  : 'The host may be missing some of your edits. Leaving closes your connection.'}
              </p>
            )}
          {review.finish && offlineGuest && (
            <p>A guest is offline. Keep the recovery copy to merge their edits later with a fresh invitation.</p>
          )}
          {review.finish && !state.saved && (
            <p>
              Unsaved edits stay in this browser if recovery is available. Download a copy to keep them independently.
            </p>
          )}
          {state.storageError && <p role="alert">{state.storageError}</p>}
          {host && !waiting && <Changes before={baseline} after={source} />}
          {source !== state.source && (
            <p>More edits have arrived. Saving this version leaves those changes for the next review.</p>
          )}
          {issue && <p role="alert">{issue}</p>}
          {error && <p role="alert">{error}</p>}
          <div className="together-actions">
            {host && source !== baseline && !issue && !waiting && (
              <button className="primary" disabled={busy} onClick={() => void save()}>
                {review.finish && (state.synced || state.finished || !state.connected)
                  ? 'Save and finish'
                  : 'Save reviewed version'}
              </button>
            )}
            {review.finish && (
              <button disabled={busy} onClick={exit}>
                {host ? (state.saved ? 'End session' : 'End without saving') : 'Leave session'}
              </button>
            )}
            <button onClick={download}>Download source</button>
            <button disabled={busy} onClick={cancel}>
              Cancel
            </button>
          </div>
        </ReviewDialog>
      )}
    </main>
  );
}
