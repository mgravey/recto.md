import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Cable, Copy, Download, LockKeyhole, Share, Trash2, UserPlus, UsersRound, X } from 'lucide-react';
import { isAbortError } from '@recto/core';
import type { CommentThread } from '@recto/comments';
import type { GuardedWorkspace, WorkspaceEntry } from '@recto/workspace';
import type { CitationRecord } from '@recto/citations';
import type { GitFileStatus, GitCommitSummary } from '@recto/git';
import type { UndoTree } from '@recto/history';
import type { RenderDependency } from '@recto/rendering';
import { loadPreviewResources, PreviewResourceCache, PreviewUrlCache } from '../document-resources.js';
import type { RectoSettings } from '@recto/settings';
import {
  formatBytes,
  RELAY_APPROVAL_BYTES,
  MAX_IMAGES,
  sharedImageReferences,
  prepareSharedImages,
} from './draft-images.js';
import { BrandMark } from '../components/BrandMark.js';
import { requestPersistentStorage } from '../browser-persistence.js';
import { MAX_WRITERS, validateSource, writerName, type DraftSnapshot } from './draft.js';
import { deleteDraft, listDrafts, type DraftRecord } from './journal.js';
import { isManualInvite, type PairState, type PairTransport } from './transport.js';
import { DraftSession, downloadSource } from './DraftSession.js';
import { TrustedDevices } from './TrustedDevices.js';
import { RelayCheck } from './RelayCheck.js';
import { WritingRoom, type WriterLink } from './writing-room.js';
import { PresentationButton } from './Presentation.js';
import './collaboration.css';

export interface HostDocument {
  readonly path: string;
  readonly workspaceId: string;
  readonly source: string;
  readonly privateImages?: readonly RenderDependency[];
  readonly project?: {
    readonly name: string;
    readonly entries: readonly WorkspaceEntry[];
    readonly gitHistory?: readonly GitCommitSummary[];
    readonly gitStatus: readonly GitFileStatus[];
    readonly branch: string | undefined;
    readonly history?: UndoTree | undefined;
    readonly threads?: readonly CommentThread[];
    readonly workspace: GuardedWorkspace;
    readonly citations: readonly CitationRecord[];
    readonly settings: RectoSettings;
    readonly updateSettings?: (settings: RectoSettings) => void;
    readonly rightMode?: 'preview' | 'visual';
    readonly setRightMode?: (mode: 'preview' | 'visual') => void;
  };
  save(source: string): Promise<void>;
  saveComments?(source: string, threads: readonly CommentThread[]): Promise<void>;
}

interface Props {
  host?: HostDocument;
  invitation?: string;
  onPaired?(): void;
  conflict?: boolean;
  onClose?(): void;
}

function Card({ children, setup }: { children: ReactNode; setup?: boolean }) {
  return (
    <main className="together together-landing">
      <section className="together-card">
        <header>
          <BrandMark className="brand-mark" title="Recto" motion="still" /> <span> / </span> Write together
          {setup && <TrustedDevices />}
        </header>
        {children}
      </section>
    </main>
  );
}

function IconAction({
  label,
  children,
  primary,
  disabled,
  onClick,
}: {
  label: string;
  children: ReactNode;
  primary?: boolean;
  disabled?: boolean;
  onClick(): void;
}) {
  return (
    <button
      className={primary ? 'icon-action primary' : 'icon-action'}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function ShareBox({ label, text }: { label: 'Invitation' | 'Response'; text: string }) {
  const [message, setMessage] = useState('');
  const [sharing, setSharing] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const payload = useMemo(() => {
    if (typeof navigator.share !== 'function') return;
    // Keep the private fragment intact. Manual answers are opaque text.
    const data: ShareData = label === 'Invitation' ? { url: text } : { text };
    try {
      if (!navigator.canShare || navigator.canShare(data)) return data;
    } catch {
      // Some platforms reject long manual offers. Copy remains available.
    }
  }, [label, text]);
  const share = async () => {
    if (!payload || sharing) return;
    setMessage('');
    setSharing(true);
    try {
      await navigator.share(payload);
    } catch (error) {
      if (!isAbortError(error)) setMessage('Sharing failed. Try copying instead.');
    } finally {
      setSharing(false);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setMessage('Copied');
    } catch {
      field.current?.select();
      setMessage('Copy the selected text');
    }
  };
  return (
    <>
      <div className="together-field">
        <textarea
          aria-label={label}
          readOnly
          rows={1}
          wrap="off"
          ref={field}
          spellCheck={false}
          value={text}
          onFocus={(e) => e.currentTarget.select()}
        />
        {payload && (
          <IconAction label={'Share ' + label.toLowerCase()} primary disabled={sharing} onClick={() => void share()}>
            <Share />
          </IconAction>
        )}
        <IconAction label={'Copy ' + label.toLowerCase()} primary={!payload} onClick={() => void copy()}>
          <Copy />
        </IconAction>
      </div>
      <span role="status">{message}</span>
    </>
  );
}

interface PairingProps {
  pair: PairState;
  transport: PairTransport;
  hosting: boolean;
}

function ConfirmDevice({ pair, transport, hosting }: PairingProps) {
  const [remember, setRemember] = useState(false);
  return (
    <>
      {pair.trustedName ? (
        <>
          <h2>
            Trusted device · <bdi>{pair.trustedName}</bdi>
          </h2>
          {pair.peer !== pair.trustedName && (
            <p>
              Now using the name <bdi>{pair.peer}</bdi>.
            </p>
          )}
        </>
      ) : (
        <>
          <h2>
            Compare codes with <bdi>{pair.peer}</bdi>
          </h2>
          <p>Anyone can use this name. Check the code by phone or in a trusted chat. Cancel if it differs.</p>
          <strong className="together-code">{pair.code}</strong>
          {pair.supportsTrust && !pair.verified && (
            <div className="together-trust">
              <label>
                <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
                Trust this device
              </label>
              <p className="together-note">If both agree, skip codes across projects. Use only on private devices.</p>
            </div>
          )}
        </>
      )}
      {pair.verified ? (
        <p role="status">Waiting for the other writer to confirm…</p>
      ) : (
        <button className="primary" onClick={() => transport.verify(remember)}>
          {pair.trustedName ? (hosting ? 'Share draft' : 'Join draft') : 'Codes match'}
        </button>
      )}
    </>
  );
}

function Pairing({ pair, transport, active, hosting, compact }: PairingProps & { active: boolean; compact: boolean }) {
  const [answer, setAnswer] = useState('');
  return (
    <>
      {pair.invite && (
        <>
          {pair.manual && <p>This link includes connection details and may reveal your IP address.</p>}
          <ShareBox key={pair.invite} label="Invitation" text={pair.invite} />
          {pair.manual ? (
            <>
              <label>
                Paste their response
                <textarea
                  value={answer}
                  onChange={(event) => setAnswer(event.target.value)}
                  rows={2}
                  spellCheck={false}
                />
              </label>
              <button className="primary" disabled={!answer.trim()} onClick={() => transport.answer(answer)}>
                Connect
              </button>
            </>
          ) : (
            !compact && <p role="status">Waiting for your guest…</p>
          )}
        </>
      )}
      {pair.answer && (
        <>
          <h2>Reply to the host</h2>
          <p>Send this privately and keep the tab open.</p>
          <ShareBox label="Response" text={pair.answer} />
        </>
      )}
      {pair.phase === 'approve' && (
        <>
          <h2>
            Let <bdi>{pair.peer}</bdi> join?
          </h2>
          <p>You’ll verify their device before sharing any text.</p>
          <button className="primary" onClick={() => transport.approve()}>
            Approve
          </button>
        </>
      )}
      {pair.phase === 'verify' && <ConfirmDevice key={pair.code} pair={pair} transport={transport} hosting={hosting} />}
      {pair.error && <p role="alert">{pair.error}</p>}
      {pair.relayAvailable && (
        <>
          <p>
            Both writers must agree to a Cloudflare browser check. Its script can access this page and Recto’s browser
            storage during verification. The relay sees network addresses, timing and traffic volume. Your edits stay
            encrypted between browsers.
          </p>
          <button className="primary" onClick={() => transport.relay()}>
            {pair.phase === 'connected' ? 'Renew encrypted relay' : 'Use encrypted relay'}
          </button>
        </>
      )}
      {pair.phase === 'failed' && (pair.retry || pair.relayAvailable || (active && !pair.manual)) && (
        <button
          onClick={() => {
            setAnswer('');
            transport.retry();
          }}
        >
          {pair.retry === 'replace' ? 'New invitation' : pair.retry === 'pair' && !active ? 'Retry' : 'Retry direct'}
        </button>
      )}
      {pair.phase === 'failed' && active && pair.manual && (
        <p>Keep both recovery copies, then use a new invitation and select the same draft ID on both devices.</p>
      )}
      {pair.relayChallenge && (
        <RelayCheck key={pair.relayChallenge} challenge={pair.relayChallenge} transport={transport} />
      )}
      {pair.phase === 'connecting' && !pair.relayChallenge && (
        <p role="status">
          {pair.relayPending
            ? 'Waiting for both writers to allow relay access…'
            : pair.relaySubmitted
              ? 'Waiting for both relay checks to finish…'
              : 'Connecting to the other writer…'}
        </p>
      )}
      {pair.phase === 'reconnecting' && (
        <p role="status">Reconnecting… Edits will sync when this connection returns.</p>
      )}
    </>
  );
}

// The editor and join page share this preference independently of the Git author.
const nameKey = 'recto:collaboration:display-name';

function savedName() {
  try {
    return writerName(localStorage.getItem(nameKey) ?? '', '');
  } catch {
    return '';
  }
}

function rememberName(name: string) {
  try {
    if (name) localStorage.setItem(nameKey, name);
    else localStorage.removeItem(nameKey);
  } catch {
    // Sharing still works if browser storage is blocked or full.
  }
}

function initialImages(host: HostDocument) {
  const paths = host.project?.entries.filter((e) => e.kind === 'file').map((e) => e.path);
  return sharedImageReferences(host.path, host.source, paths);
}

function ImagePicker({
  references,
  images,
  setImages,
}: {
  references: ReturnType<typeof sharedImageReferences>;
  images: readonly string[];
  setImages(next: readonly string[]): void;
}) {
  if (!references.length) return null;
  return (
    <div className="shared-image-picker">
      <details>
        <summary>
          Image previews{' '}
          <span>
            {images.length} / {references.length}
          </span>
        </summary>
        <div>
          {references.map(({ reference, path }) => (
            <label key={reference}>
              <input
                type="checkbox"
                checked={images.includes(reference)}
                onChange={(event) =>
                  setImages(event.target.checked ? [...images, reference] : images.filter((item) => item !== reference))
                }
              />
              <bdi>{path}</bdi>
            </label>
          ))}
        </div>
        <small>Up to {MAX_IMAGES} previews, 128 MiB total. Relay approval above 20 MB per original or transfer.</small>
      </details>
      <label className="all-images">
        <input
          type="checkbox"
          aria-label={`All referenced images (${references.length})`}
          ref={(checkbox) => {
            if (checkbox) checkbox.indeterminate = images.length > 0 && images.length < references.length;
          }}
          checked={images.length === references.length}
          onChange={(event) => setImages(event.target.checked ? references.map((item) => item.reference) : [])}
        />
        All
      </label>
    </div>
  );
}

function Setup({
  host,
  invitation = '',
  conflict,
  onClose,
  start,
}: Props & { start(alias: string, manual: boolean, record?: DraftRecord, images?: readonly string[]): void }) {
  const references = useMemo(() => (host?.project ? initialImages(host) : []), [host]);
  const [images, setImages] = useState<readonly string[]>(() => references.map((item) => item.reference));
  const defaultName = host ? 'Host' : 'Guest';
  const [initialName] = useState(savedName);
  const [alias, setAlias] = useState(initialName);
  const [records, setRecords] = useState<DraftRecord[]>([]);
  const [key, setKey] = useState('');
  const [warning, setWarning] = useState('');
  const recovered = records.find((r) => r.key === key);
  const mismatch = host && recovered && host.source !== recovered.savedSource;
  const submit = (manual: boolean) => {
    const name = writerName(alias, '');
    if (name !== initialName) rememberName(name);
    start(name || defaultName, manual, recovered, images);
  };
  useEffect(() => {
    let current = true;
    void listDrafts()
      .then((all) => {
        if (current)
          setRecords(
            all.filter((r) => (host ? r.host?.workspaceId === host.workspaceId && r.host.path === host.path : !r.host)),
          );
      })
      .catch(() => {
        if (current) setWarning('Cannot read recovery copies. Download your text before leaving.');
      });
    return () => {
      current = false;
    };
  }, [host]);
  const remove = async (record: DraftRecord) => {
    if (!window.confirm('Delete this recovery copy from this browser?')) return;
    try {
      await deleteDraft(record.key, record.version);
      setRecords((old) => old.filter((r) => r.key !== record.key));
      if (key === record.key) setKey('');
    } catch {
      setWarning('Could not delete the copy. It may have changed in another tab.');
    }
  };
  return (
    <>
      <h1>{host ? <bdi>{host.path}</bdi> : invitation ? 'Join a shared draft' : 'Shared drafts'}</h1>
      {host ? (
        <>
          <p>
            Guests can keep the <strong>full source</strong> (including hidden text)
            {references.length ? ' and selected previews' : ''}.
          </p>
          <details className="share-source">
            <summary>Inspect the source</summary>
            <p className="together-note">Includes YAML, comments in the text and code cells.</p>
            <pre>{recovered?.source ?? host.source}</pre>
          </details>
          <ImagePicker references={references} images={images} setImages={setImages} />
        </>
      ) : (
        <p>
          {invitation
            ? 'You can edit and keep a copy. Only the host can save to the project.'
            : 'Ask the host for a new invitation or download a local copy below.'}
        </p>
      )}
      {(host || invitation) && (
        <>
          <label className="writer-name">
            Display name
            <input
              value={alias}
              placeholder={defaultName}
              maxLength={40}
              autoComplete="off"
              onChange={(e) => setAlias(e.target.value)}
            />
          </label>
          <details className="share-privacy">
            <summary>
              Privacy <span>Others may see your IP address.</span>
            </summary>
            <p className="together-note">
              Up to eight writers see names, edits, selections, pointers and new comments. Other project files and
              earlier discussions stay private. The host must stay connected. Only the host can save to the project.
            </p>
            <p className="together-note">
              Guests see cited DOI details. If lookups are on, the host sends DOI and arXiv identifiers to citation
              services, including identifiers added by guests.
            </p>
            <p className="together-note">
              This browser remembers your name. Saved sessions clear their recovery copies when closed. Hosts keep
              recovered drafts and drafts with offline guests until they delete them.
            </p>
            <p className="together-note">
              Direct connections use Cloudflare STUN. The host and each guest may see each other’s IP address. Manual
              pairing skips the pairing service, relay and automatic reconnect. Anyone with a manual link can read the
              sender’s connection details.
            </p>
          </details>
          {!host && isManualInvite(invitation) && <p>Manual pairing requires sending a response back to the host.</p>}
        </>
      )}
      {records.length > 0 && (
        <details className="share-recovery" open={!host && !invitation}>
          <summary>
            {recovered ? 'Using draft ' + recovered.id.slice(0, 8) : 'Recovery copies (' + records.length + ')'}
          </summary>
          {(host || invitation) && (
            <label>
              <input type="radio" name="draft" checked={!key} onChange={() => setKey('')} />
              Start fresh
            </label>
          )}
          {records.map((r) => (
            <div key={r.key} className="together-actions">
              <label>
                {(host || invitation) && (
                  <input type="radio" name="draft" checked={key === r.key} onChange={() => setKey(r.key)} />
                )}{' '}
                {new Date(r.updatedAt).toLocaleString()} · {r.id.slice(0, 8)}
                {typeof r.alias === 'string' && (
                  <>
                    {' '}
                    · <bdi>{writerName(r.alias)}</bdi>
                  </>
                )}
              </label>
              <IconAction label="Download" onClick={() => downloadSource(r.source, r.extension)}>
                <Download />
              </IconAction>
              <IconAction label="Delete" onClick={() => void remove(r)}>
                <Trash2 />
              </IconAction>
            </div>
          ))}
          {recovered && <p>To merge local edits, choose a copy with the same draft ID ({recovered.id.slice(0, 8)}).</p>}
        </details>
      )}
      {warning && <p role="alert">{warning}</p>}
      {(mismatch || conflict) && (
        <p role="alert">The project file has changed. Download and compare the copies before sharing.</p>
      )}
      <div className="together-actions share-actions">
        {host && onClose && <button onClick={onClose}>Cancel</button>}
        {host ? (
          <>
            <IconAction label="Pair manually" disabled={Boolean(mismatch || conflict)} onClick={() => submit(true)}>
              <Cable />
            </IconAction>
            <button className="primary" disabled={Boolean(mismatch || conflict)} onClick={() => submit(false)}>
              Create invitation
            </button>
          </>
        ) : (
          invitation && (
            <button className="primary" onClick={() => submit(false)}>
              Join
            </button>
          )
        )}
      </div>
    </>
  );
}

function InviteControls({ room, count }: { room: WritingRoom; count: number }) {
  return (
    <div className="together-actions together-invites">
      {count < MAX_WRITERS - 1 ? (
        <>
          <IconAction label="Invite writer" onClick={() => room.invite(false)}>
            <UserPlus />
          </IconAction>
          <IconAction label="Pair manually" onClick={() => room.invite(true)}>
            <Cable />
          </IconAction>
        </>
      ) : (
        <span role="status">All {MAX_WRITERS} places are taken or reserved.</span>
      )}
    </div>
  );
}

function removeGuest(room: WritingRoom, link: WriterLink, name: string) {
  if (!link.joined || window.confirm('Remove ' + name + ' from this draft? They can keep their copy.'))
    room.remove(link);
}

function Writers({ room, state, links }: { room: WritingRoom; state: DraftSnapshot; links: readonly WriterLink[] }) {
  const hosting = state.self === 0;
  return (
    <>
      <span className="together-count">
        <UsersRound />
        {state.writers.length} / {MAX_WRITERS}
      </span>
      <ul aria-label="Writers">
        {state.writers.map((writer) => {
          const link = links.find((l) => l.slot === writer.id);
          const self = writer.id === state.self;
          const label = 'Remove ' + writer.name;
          return (
            <li key={writer.id}>
              <i style={{ backgroundColor: writer.color }} />
              <bdi title={writer.name}>{writer.name}</bdi>
              {self && <span>(you)</span>}
              {writer.id === 0 && <span>Host</span>}
              {link?.pair.route === 'Direct' ? (
                <span role="img" aria-label="Direct connection" title="Direct connection">
                  <LockKeyhole />
                </span>
              ) : (
                link && (
                  <span>
                    <LockKeyhole />
                    {link.pair.route ?? 'Checking connection'}
                  </span>
                )
              )}
              {state.connected && !state.paused && !state.finished && (
                <PresentationButton draft={room.draft} writer={writer} />
              )}
              {hosting && link && !state.finished && (
                <button
                  aria-label={label}
                  title={label}
                  disabled={state.paused}
                  onClick={() => removeGuest(room, link, writer.name)}
                >
                  <X />
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {hosting && !state.finished && !state.paused && !state.error && state.writers.length < MAX_WRITERS && (
        <InviteControls room={room} count={links.length} />
      )}
    </>
  );
}

function RoomView({
  room,
  cancel,
  leave,
  imagesNotice,
  ...props
}: Props & {
  imagesNotice: string;
  room: WritingRoom;
  cancel(): void;
  leave(): void;
}) {
  const { draft } = room;
  const { links, active, notice } = useSyncExternalStore(room.subscribe, room.getSnapshot);
  const state = useSyncExternalStore(draft.subscribe, draft.getSnapshot);
  useEffect(() => {
    if (state.error || state.finished) room.closeLinks();
  }, [state.error, state.finished, room]);

  // An authenticated channel may still be waiting for its first draft messages.
  // Keep the seat removable even if the other browser stalls at that point.
  const pending = links.filter(
    ({ pair, slot, imageOffer }) =>
      imageOffer ||
      pair.phase !== 'connected' ||
      pair.relayAvailable ||
      (props.host && !state.writers.some((w) => w.id === slot)),
  );
  const compact = active || links.length > 1;
  const pairing =
    !state.error && !state.finished && (imagesNotice || notice || pending.length > 0) ? (
      <>
        {imagesNotice && <p role="status">{imagesNotice}</p>}
        {notice && (
          <div className="together-actions">
            <p role="status">{notice}</p>
            <button onClick={() => room.dismiss()}>Dismiss</button>
          </div>
        )}
        {pending.some((link) => link.pair.invite) && (
          <>
            {!compact && <h2>Invite a writer</h2>}
            <p className="together-note">Send each link privately to one guest. Links expire in 10 minutes.</p>
          </>
        )}
        {pending.map((link) => (
          <section key={link.serial} className="together-pair" aria-label={'Connection ' + link.slot}>
            {props.host && compact && (
              <div className="together-pair-title">
                <strong>
                  Guest {link.slot}
                  {(link.pair.peer || link.joined) && (
                    <>
                      {' '}
                      · <bdi>{link.name}</bdi>
                    </>
                  )}
                </strong>
                {!state.writers.some((w) => w.id === link.slot) && (
                  <IconAction
                    label={link.joined ? 'Remove guest' : 'Cancel invitation'}
                    onClick={() => removeGuest(room, link, link.name)}
                  >
                    <X />
                  </IconAction>
                )}
              </div>
            )}
            {link.imageOffer && (
              <div className="together-actions">
                {link.imageOffer.send ? (
                  <>
                    <span>
                      {link.pair.route === 'Relayed' ? 'Relay' : 'Route unconfirmed'} ·{' '}
                      {formatBytes(link.imageOffer.bytes)} of previews
                      {link.imageOffer.largestSource > RELAY_APPROVAL_BYTES
                        ? ' · largest original ' + formatBytes(link.imageOffer.largestSource)
                        : ''}
                    </span>
                    <button onClick={() => room.decideImages(link, true)}>Send previews</button>
                  </>
                ) : (
                  <span>Guest needs to update Recto for these previews.</span>
                )}
                <button onClick={() => room.decideImages(link, false)}>
                  {link.imageOffer.send ? 'Skip' : 'Dismiss'}
                </button>
              </div>
            )}
            {link.pair.phase === 'connected' && !link.pair.relayAvailable && !link.imageOffer && (
              <p role="status">Waiting for the guest to sync…</p>
            )}
            <Pairing
              pair={link.pair}
              transport={link.transport}
              active={link.joined}
              hosting={Boolean(props.host)}
              compact={compact}
            />
          </section>
        ))}
      </>
    ) : null;
  const landing =
    !active || !state.ready ? (
      <>
        {active && !pending.length && !state.error && !state.finished && <p role="status">Receiving the draft…</p>}
        {props.host && !state.error && <InviteControls room={room} count={links.length} />}
        <div className="together-actions">
          <button onClick={cancel}>Cancel</button>
        </div>
      </>
    ) : null;
  return (
    <DraftSession
      {...props}
      draft={draft}
      state={state}
      leave={leave}
      landing={landing}
      hasOfflineGuest={room.hasOfflineGuest}
      writers={<Writers room={room} state={state} links={links} />}
    >
      {pairing}
    </DraftSession>
  );
}

// The host can still view unshared figures from the original manuscript. Keep
// these leases outside the draft, its journal, exports and every data channel.
function usePrivateImages(host: HostDocument | undefined, shared: readonly string[], active: boolean) {
  const [images, setImages] = useState<readonly RenderDependency[]>([]);
  useEffect(() => {
    if (!active || !host?.project) return;
    const refs = initialImages(host).filter((item) => !shared.includes(item.reference));
    if (!refs.length) return;
    const controller = new AbortController();
    let release: (() => void) | undefined;
    void loadPreviewResources(host.project.workspace, refs, new PreviewResourceCache(), controller.signal)
      .then((resources) => {
        if (controller.signal.aborted) return;
        const lease = new PreviewUrlCache().acquire(resources);
        release = lease.release;
        setImages(lease.dependencies);
      })
      .catch(() => {
        /* The source reference remains visible if a local preview fails. */
      });
    return () => {
      controller.abort();
      release?.();
      setImages([]);
    };
  }, [host, shared, active]);
  return images;
}

export default function Collaboration(props: Props) {
  const [room, setRoom] = useState<WritingRoom>();
  const [error, setError] = useState('');
  const [closed, setClosed] = useState(false);
  useEffect(() => () => room?.dispose(), [room]);
  const [approved, setApproved] = useState<readonly string[]>([]);
  const [imagesNotice, setImagesNotice] = useState('');
  // Exclude selected images while preparing them. Restore skipped ones only
  // in the host's local preview, without adding them to the shared bundle.
  const [shared, setShared] = useState<readonly string[]>([]);
  const privateImages = usePrivateImages(props.host, shared, Boolean(room));
  useEffect(() => {
    const host = props.host;
    if (!room || !host?.project || !approved.length) return;
    const controller = new AbortController();
    const references = initialImages(host).filter((item) => approved.includes(item.reference));
    setImagesNotice('Preparing image previews…');
    void prepareSharedImages(host.project.workspace, references, controller.signal)
      .then((images) => {
        if (controller.signal.aborted) return;
        room.draft.images.share(images);
        if (images.length < references.length) setShared(images.map((image) => image.reference));
        setImagesNotice(
          images.length === references.length
            ? ''
            : 'Shared ' +
                images.length +
                ' of ' +
                references.length +
                ' image previews. Some were unavailable or too large.',
        );
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setShared([]);
          setImagesNotice('Image previews could not be shared.');
        }
      });
    return () => controller.abort();
  }, [room, props.host, approved]);
  const start = (alias: string, manual: boolean, recovered?: DraftRecord, images: readonly string[] = []) => {
    let next: WritingRoom | undefined;
    try {
      const { host, invitation } = props;
      if (host) validateSource(host.source);
      next = new WritingRoom(
        { alias, host: host && { source: host.source, path: host.path, workspaceId: host.workspaceId }, recovered },
        props.onPaired,
      );
      setImagesNotice('');
      setApproved(images);
      setShared(images);
      if (host) next.invite(manual);
      else next.join(invitation ?? '');
      requestPersistentStorage();
      setRoom(next);
      setError('');
    } catch (e) {
      next?.dispose();
      setError(e instanceof Error ? e.message : 'Could not start a shared draft.');
    }
  };
  if (closed)
    return (
      <Card>
        <h1>Session closed</h1>
        <p>You can close this tab. Open a new invitation to write together again.</p>
      </Card>
    );
  if (!room)
    return (
      <Card setup>
        <Setup {...props} start={start} />
        {error && <p role="alert">{error}</p>}
      </Card>
    );
  return (
    <RoomView
      {...props}
      {...(props.host && { host: { ...props.host, privateImages } })}
      room={room}
      imagesNotice={imagesNotice}
      cancel={() => {
        setRoom(undefined);
        if (!props.host) props.onClose?.();
      }}
      leave={() => {
        setRoom(undefined);
        setClosed(true);
        props.onClose?.();
      }}
    />
  );
}
