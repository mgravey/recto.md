import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Check, Copy, Download, LockKeyhole, UsersRound } from 'lucide-react';
import { BrandMark } from '../components/BrandMark.js';
import { SharedDraft, validateSource, writerName } from './draft.js';
import { deleteDraft, listDrafts, type DraftRecord } from './journal.js';
import { PairTransport, isManualInvite, type PairState } from './transport.js';
import { DraftSession, downloadSource } from './DraftSession.js';
import { RelayCheck } from './RelayCheck.js';
import './collaboration.css';

export interface HostDocument {
  readonly path: string;
  readonly workspaceId: string;
  readonly source: string;
  save(source: string): Promise<void>;
}

interface Props {
  host?: HostDocument;
  invitation?: string;
  onPaired?(): void;
  conflict?: boolean;
  onClose?(): void;
}

interface Room {
  draft: SharedDraft;
  transport: PairTransport;
  alias: string;
}

function Card({ children }: { children: ReactNode }) {
  return (
    <main className="together together-landing">
      <section className="together-card">
        <header>
          <BrandMark className="brand-mark" title="Recto" motion="still" /> <span> / </span> Write together
        </header>
        {children}
      </section>
    </main>
  );
}

function CopyBox({ label, text }: { label: string; text: string }) {
  const [message, setMessage] = useState('');
  const field = useRef<HTMLTextAreaElement>(null);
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
    <div className="together-field">
      <label>
        {label}
        <textarea
          aria-label={label}
          readOnly
          rows={2}
          ref={field}
          spellCheck={false}
          value={text}
          onFocus={(e) => e.currentTarget.select()}
        />
      </label>
      <div className="together-actions">
        <button className="primary" onClick={() => void copy()}>
          <Copy />
          Copy {label.toLowerCase()}
        </button>
        <span role="status">{message}</span>
      </div>
    </div>
  );
}

function Pairing({ pair, transport, active }: { pair: PairState; transport: PairTransport; active: boolean }) {
  const [answer, setAnswer] = useState('');
  return (
    <>
      {pair.invite && (
        <>
          <h2>Invite one writer</h2>
          <p>
            Send this link privately. It expires ten minutes after creation. Anyone with the link can request access.
          </p>
          <CopyBox key={pair.invite} label="Invitation" text={pair.invite} />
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
            <p role="status">Waiting for your guest…</p>
          )}
        </>
      )}
      {pair.answer && (
        <>
          <h2>Reply to the host</h2>
          <p>Send this response back privately, then keep the tab open to compare codes.</p>
          <CopyBox label="Response" text={pair.answer} />
        </>
      )}
      {pair.phase === 'approve' && (
        <>
          <h2>
            Let <bdi>{pair.peer}</bdi> join?
          </h2>
          <p>
            This is a display name. Check who is asking before you connect. You will both verify a code before any text
            is shared.
          </p>
          <button className="primary" onClick={() => transport.approve()}>
            <UsersRound />
            Approve
          </button>
        </>
      )}
      {pair.phase === 'verify' && (
        <>
          <h2>
            Compare codes with <bdi>{pair.peer}</bdi>
          </h2>
          <p>Call the other writer or use a separate trusted channel. Cancel if the codes differ.</p>
          <strong className="together-code">{pair.code}</strong>
          {pair.verified ? (
            <p role="status">Waiting for the other writer to confirm…</p>
          ) : (
            <button className="primary" onClick={() => transport.verify()}>
              <Check />
              Codes match
            </button>
          )}
        </>
      )}
      {pair.error && <p role="alert">{pair.error}</p>}
      {pair.relayAvailable && (
        <>
          <p>
            Both writers must agree to a Cloudflare browser check. Its script can access this page and Recto’s browser
            storage during verification. The relay sees network addresses, timing and traffic volume. Your edits stay
            encrypted between browsers.
          </p>
          <button className="primary" onClick={() => transport.relay()}>
            <LockKeyhole />
            {pair.phase === 'connected' ? 'Renew encrypted relay' : 'Use encrypted relay'}
          </button>
        </>
      )}
      {pair.phase === 'failed' && (pair.relayAvailable || (active && !pair.manual)) && (
        <button onClick={() => transport.retry()}>Retry direct</button>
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
        <p role="status">Reconnecting… Your edits stay on this device until both writers reconnect.</p>
      )}
    </>
  );
}

function Setup({
  host,
  invitation = '',
  conflict,
  onClose,
  start,
}: Props & { start(alias: string, manual: boolean, record?: DraftRecord): void }) {
  const [alias, setAlias] = useState(host ? 'Host' : 'Guest');
  const [records, setRecords] = useState<DraftRecord[]>([]);
  const [key, setKey] = useState('');
  const [warning, setWarning] = useState('');
  const recovered = records.find((r) => r.key === key);
  const mismatch = host && recovered && host.source !== recovered.savedSource;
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
      <h1>{host ? 'Share one document' : invitation ? 'Join a shared draft' : 'Shared drafts'}</h1>
      {host ? (
        <>
          <p>
            Share the full source of <strong>{host.path}</strong>, including YAML, comments in the text and code cells.
            Your guest can keep a copy. Only you can save to this project.
          </p>
          <details>
            <summary>Inspect the source</summary>
            <pre>{recovered?.source ?? host.source}</pre>
          </details>
        </>
      ) : (
        <p>
          {invitation
            ? 'Edit one document with its host. No folder or account is required. You can download the source.'
            : 'Ask the host for a new invitation to connect. You can still download local copies here.'}
        </p>
      )}
      {(host || invitation) && (
        <>
          <label>
            Display name
            <input value={alias} maxLength={40} autoComplete="off" onChange={(e) => setAlias(e.target.value)} />
          </label>
          <p className="together-note">
            A direct connection can reveal your IP address to the other writer and uses Cloudflare STUN. Both browsers
            keep local recovery copies until you finish a saved draft or delete them.
          </p>
          {host && (
            <p className="together-note">
              Manual pairing skips the pairing service. Anyone with the longer link can read your connection details,
              including exposed IP addresses. No relay or automatic reconnect.
            </p>
          )}
          {!host && isManualInvite(invitation) && (
            <p>This is a manual invitation. Send your response back to the host to connect directly.</p>
          )}
        </>
      )}
      {records.length > 0 && (
        <fieldset>
          <legend>Recovery copies on this device</legend>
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
              </label>
              <button onClick={() => downloadSource(r.source, r.extension)}>
                <Download />
                Download
              </button>
              <button onClick={() => void remove(r)}>Delete</button>
            </div>
          ))}
          {recovered && <p>Both writers must choose the copy with ID {recovered.id.slice(0, 8)}.</p>}
        </fieldset>
      )}
      {warning && <p role="alert">{warning}</p>}
      {(mismatch || conflict) && (
        <p role="alert">The project file has changed. Download and compare the copies before sharing.</p>
      )}
      <div className="together-actions">
        {host ? (
          <>
            <button
              className="primary"
              disabled={Boolean(mismatch || conflict)}
              onClick={() => start(alias, false, recovered)}
            >
              <UsersRound />
              Create invitation
            </button>
            <button disabled={Boolean(mismatch || conflict)} onClick={() => start(alias, true, recovered)}>
              Pair manually
            </button>
          </>
        ) : (
          invitation && (
            <button className="primary" onClick={() => start(alias, false, recovered)}>
              Join
            </button>
          )
        )}
        {host && onClose && <button onClick={onClose}>Cancel</button>}
      </div>
    </>
  );
}

function RoomView({
  room,
  pair,
  active,
  cancel,
  leave,
  ...props
}: Props & {
  room: Room;
  pair: PairState;
  active: boolean;
  cancel(): void;
  leave(): void;
}) {
  const { draft, transport, alias } = room;
  const state = useSyncExternalStore(draft.subscribe, draft.getSnapshot);
  useEffect(() => {
    if (state.error || state.finished) transport.close();
  }, [state.error, state.finished, transport]);
  const pairing = <Pairing pair={pair} transport={transport} active={active} />;
  if (!active || !state.ready)
    return (
      <Card>
        {state.error || state.finished ? (
          <p role="alert">{state.error ?? 'The writer left.'}</p>
        ) : pair.phase === 'connected' ? (
          <p role="status">Receiving the draft…</p>
        ) : (
          pairing
        )}
        <div className="together-actions">
          <button onClick={cancel}>Cancel</button>
        </div>
      </Card>
    );
  return (
    <DraftSession {...props} alias={alias} draft={draft} state={state} route={pair.route} leave={leave}>
      {!state.error && !state.finished && (pair.phase !== 'connected' || pair.relayAvailable) && pairing}
    </DraftSession>
  );
}

export default function Collaboration(props: Props) {
  const [room, setRoom] = useState<Room>();
  const [pair, setPair] = useState<PairState>({ phase: 'connecting', manual: false });
  const [active, setActive] = useState(false);
  const [error, setError] = useState('');
  const [closed, setClosed] = useState(false);
  const current = useRef<Room | undefined>(undefined);
  useEffect(
    () => () => {
      current.current?.transport.close();
      current.current?.draft.dispose();
    },
    [],
  );
  const start = (input: string, manual: boolean, recovered?: DraftRecord) => {
    try {
      const { host, invitation } = props;
      if (host) validateSource(host.source);
      const alias = writerName(input);
      const draft = new SharedDraft({ alias, host, recovered });
      const transport = new PairTransport({
        name: alias,
        onState: (state) => {
          if (current.current?.draft !== draft) return;
          if (state.phase === 'reconnecting' || state.phase === 'failed') draft.disconnect();
          setPair(state);
        },
        onChannel: (channel) => {
          if (current.current?.draft !== draft) {
            channel.close();
            return;
          }
          draft.connect(channel);
          setActive(true);
          props.onPaired?.();
        },
      });
      current.current = { transport, draft, alias };
      setRoom(current.current);
      setError('');
      if (host) transport.host(manual);
      else transport.join(invitation ?? '');
    } catch (e) {
      cancel();
      setError(e instanceof Error ? e.message : 'Could not start a shared draft.');
    }
  };
  const cancel = () => {
    const previous = current.current;
    current.current = undefined;
    previous?.transport.close();
    previous?.draft.dispose();
    setRoom(undefined);
    setPair({ phase: 'connecting', manual: false });
    setActive(false);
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
      <Card>
        <Setup {...props} start={start} />
        {error && <p role="alert">{error}</p>}
      </Card>
    );
  return (
    <RoomView
      {...props}
      room={room}
      pair={pair}
      active={active}
      cancel={() => {
        cancel();
        if (!props.host) props.onClose?.();
      }}
      leave={() => {
        cancel();
        setClosed(true);
        props.onClose?.();
      }}
    />
  );
}
