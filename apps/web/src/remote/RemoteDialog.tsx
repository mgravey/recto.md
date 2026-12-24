import { useEffect, useRef, useState } from 'react';
import { Cloud, Download, FolderOpen, Github, Gitlab, Link2, Server, Trash2, X } from 'lucide-react';
import { isAbortError } from '@recto/core';
import type { DocumentSnapshot } from '@recto/document';
import { RepositoryProviders, type RepositoryEntry } from '../components/RepositoryProviders.js';
import { suggestBranch, newBranchError } from '../branch-name.js';
import { download } from '../hooks/useExport.js';
import { parseRemote, remoteUrl, Provider } from './provider.js';
import { importBranch, listCopies, type RemoteLink } from './storage.js';
import { inspectCopy, syncCopy, type BrowserRepository } from './sync.js';
import { AccountPanel } from './AccountPanel.js';
import { names, publicServers, serverFor, server, type Service, type Remote } from './server.js';
import type { ConnectedAccount } from './RepositoryList.js';
import './remote.css';

interface Props {
  startAt?: RepositoryEntry | undefined;
  account?: ConnectedAccount | undefined;
  onAccountChange?(account: ConnectedAccount | undefined): void;
  onRemoveCopy?(handle: FileSystemDirectoryHandle): Promise<boolean>;
  copy?: (BrowserRepository & { token: string; snapshot: DocumentSnapshot | undefined; canPull: boolean }) | undefined;
  onClose(): void;
  onOpen(handle: FileSystemDirectoryHandle, token: string): Promise<void>;
  onUpdate(link: RemoteLink, token: string): void;
  onRefresh(pulled: boolean): Promise<void>;
}

function describe(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function RemoteDialog({
  startAt,
  copy,
  onClose,
  onOpen,
  onUpdate,
  onRefresh,
  account: initialAccount,
  onAccountChange,
  onRemoveCopy,
}: Props) {
  const [account, setAccount] = useState(initialAccount);
  function changeAccount(next: ConnectedAccount | undefined) {
    resetChoice();
    setAccount(next);
    onAccountChange?.(next);
  }
  const dialog = useRef<HTMLDialogElement>(null);
  const controller = useRef<AbortController | undefined>(undefined);
  const [url, setUrl] = useState(copy?.link.url ?? '');
  const savedHost = account && account.host.base !== publicServers[account.host.provider] ? account.host : undefined;
  const [view, setView] = useState<RepositoryEntry | 'server' | undefined>(
    startAt && startAt !== 'custom' ? startAt : savedHost ? 'server' : (startAt ?? account?.host.provider),
  );
  const [serverType, setServerType] = useState<Service>(savedHost?.provider ?? 'gitlab');
  const [authenticating, setAuthenticating] = useState(false);
  const fixed = copy ? serverFor(parseRemote(copy.link.url, copy.link.server)) : undefined;
  const entry = view === 'server' ? 'custom' : view;
  const byUrl = view === 'custom';
  const custom = view === 'server';
  const provider = custom ? serverType : view === 'github' || view === 'gitlab' ? view : undefined;
  const service = fixed ? (authenticating ? fixed.provider : undefined) : provider;
  const [findingBranches, setFindingBranches] = useState(false);
  const [selected, setSelected] = useState<Remote>();
  const [customProvider, setCustomProvider] = useState<Service>();
  const [customBase, setCustomBase] = useState<string>();
  const [connected, setConnected] = useState(Boolean(copy?.token));
  const [token, setToken] = useState(copy?.token ?? '');
  const [branches, setBranches] = useState<string[]>([]);
  const [branch, setBranch] = useState(copy?.link.branch ?? '');
  const [copies, setCopies] = useState<Awaited<ReturnType<typeof listCopies>>>([]);
  const [inspection, setInspection] = useState<Awaited<ReturnType<typeof inspectCopy>>>();
  const [message, setMessage] = useState('');
  const [newBranch, setNewBranch] = useState<string>();
  const branchError = copy && newBranch !== undefined ? newBranchError(newBranch.trim(), copy.link.branch) : '';
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState('');
  const [locked, setLocked] = useState(false);
  const busy = Boolean(progress);
  const plan = inspection?.plan;
  const { workspace, git, link } = copy ?? {};

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    element.querySelector<HTMLInputElement>('input[type=search],input[type=url]')?.focus();
    return () => {
      controller.current?.abort();
      element.close();
    };
  }, []);

  useEffect(() => {
    let active = true;
    if (workspace && git && link) {
      void inspectCopy({ workspace, git, link })
        .then((value) => {
          if (!active) return;
          setInspection(value);
          setNewBranch(undefined);
          setMessage(value.head.message);
        })
        .catch((cause: unknown) => {
          if (active) setError(describe(cause));
        });
    } else {
      void listCopies()
        .then((value) => {
          if (active) setCopies(value);
        })
        .catch((cause: unknown) => {
          if (active) setError(describe(cause));
        });
    }
    return () => {
      active = false;
    };
  }, [workspace, git, link]);

  function close() {
    if (locked) return;
    controller.current?.abort();
    onClose();
  }

  async function run(operation: (signal: AbortSignal) => Promise<void>, lock = false) {
    if (controller.current) return;
    const task = new AbortController();
    controller.current = task;
    setProgress('Working…');
    setLocked(lock);
    setError('');
    setResult('');
    try {
      await operation(task.signal);
    } catch (cause) {
      if (!task.signal.aborted && !isAbortError(cause)) setError(describe(cause));
    } finally {
      if (controller.current === task) {
        controller.current = undefined;
        setFindingBranches(false);
        setProgress('');
        setLocked(false);
      }
    }
  }

  async function open(handle: FileSystemDirectoryHandle, credential: string) {
    setLocked(true);
    await onOpen(handle, credential);
    onClose();
  }

  function resetChoice() {
    setBranches([]);
    setBranch('');
    setSelected(undefined);
    setToken('');
    setConnected(false);
    setError('');
    setResult('');
    setCustomBase(undefined);
    setCustomProvider(undefined);
  }

  // Ignore late completions when another provider or project replaces a pending read.
  function cancelRead() {
    controller.current?.abort();
    controller.current = undefined;
    setProgress('');
    setFindingBranches(false);
  }

  function switchView(next: RepositoryEntry | 'server') {
    if (locked || view === next) return;
    cancelRead();
    resetChoice();
    setUrl('');
    setView(next);
    setServerType(savedHost?.provider ?? 'gitlab');
  }

  function chooseRepository(credential: string, remote?: Remote) {
    setToken(credential);
    if (copy) {
      setConnected(true);
      setAuthenticating(false);
      onUpdate(copy.link, credential);
    } else if (remote) {
      if (findingBranches) cancelRead();
      setSelected(remote);
      setUrl(remoteUrl(remote));
      setBranches([]);
      setBranch('');
      load(remote, credential);
    }
  }

  function load(project?: Remote, credential = token) {
    void run(async (signal) => {
      const target =
        project ?? selected ?? parseRemote(url, customProvider ? server(customProvider, customBase) : undefined);
      const api = new Provider(target, credential, signal);
      if (project || !branch) {
        setFindingBranches(true);
        setProgress('Finding branches…');
        const choices = await api.branches();
        signal.throwIfAborted();
        if (!choices.branches.length) throw new Error('This repository has no branches.');
        setBranches(choices.branches);
        setBranch(choices.branches.includes(choices.defaultBranch) ? choices.defaultBranch : choices.branches[0]!);
        return;
      }
      const saved = copies.find((item) => item.link.url === remoteUrl(api.remote) && item.link.branch === branch);
      if (
        saved &&
        !window.confirm(
          'A browser copy already exists. Download another independent copy? Cancel to reopen the saved copy from the list.',
        )
      )
        return;
      const handle = await importBranch(api, branch, (text) => {
        if (!signal.aborted) setProgress(text);
      });
      signal.throwIfAborted();
      await open(handle, credential);
    });
  }

  function sync(action: 'fetch' | 'pull' | 'push') {
    if (!copy) return;
    void run(async (signal) => {
      const api = new Provider(parseRemote(copy.link.url, copy.link.server), token, signal);
      const change =
        action === 'push'
          ? {
              plan: plan!,
              message: message.trim(),
              ...(newBranch !== undefined ? { newBranch: newBranch.trim() } : {}),
            }
          : action;
      let latest = copy.link;
      let pulled = false;
      try {
        const outcome = await syncCopy(copy, api, change, setProgress, (next) => {
          latest = next;
        });
        pulled = outcome.pulled;
        setResult(outcome.message);
      } finally {
        if (latest !== copy.link || pulled) setInspection(undefined);
        // Recompute the review after applying a previously fetched commit, too.
        onUpdate(pulled ? { ...latest } : latest, token);
        await onRefresh(pulled);
      }
    }, true);
  }

  const showDestination = !copy && (selected !== undefined || branches.length > 0);
  const feedback = error ? (
    <p className="remote-error" role="alert">
      {error}
    </p>
  ) : progress || result ? (
    <p role="status">{progress || result}</p>
  ) : null;
  return (
    <dialog
      ref={dialog}
      className="commit-dialog remote-dialog"
      aria-labelledby="remote-heading"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header>
        <span className="commit-dialog-icon">
          <Cloud size={18} />
        </span>
        <div>
          <h2 id="remote-heading">{copy ? 'Sync browser copy' : 'Open remote repository'}</h2>
          <p>
            {copy
              ? `${copy.link.url} · ${copy.link.branch}`
              : entry === 'saved'
                ? 'Open a browser copy offline'
                : entry === 'custom'
                  ? 'Open a repository by URL or browse a self-hosted server'
                  : service
                    ? publicServers[service]
                    : 'Choose a provider or use Custom server for a repository URL'}
          </p>
        </div>
        <button className="dialog-close" disabled={locked} onClick={close} aria-label="Close repository dialog">
          <X size={17} />
        </button>
      </header>
      {!copy && (
        <div className="remote-navigation">
          <RepositoryProviders
            selected={entry}
            hasCopies={copies.length > 0}
            disabled={locked}
            onChoose={(next) => {
              if (next !== entry) switchView(next === 'custom' && savedHost ? 'server' : next);
            }}
          />
          {entry === 'custom' && (
            <div className="remote-services remote-methods" role="group" aria-label="Custom server connection">
              <button
                className="remote-action"
                aria-pressed={byUrl}
                disabled={locked}
                onClick={() => switchView('custom')}
              >
                <Link2 size={15} /> Repository URL
              </button>
              <button
                className="remote-action"
                aria-pressed={custom}
                disabled={locked}
                onClick={() => switchView('server')}
              >
                <Server size={15} /> Browse server
              </button>
            </div>
          )}
        </div>
      )}
      <div className="remote-content" key={view}>
        {service && (
          <AccountPanel
            key={service}
            service={service}
            custom={custom}
            onServiceChange={(next) => {
              resetChoice();
              setServerType(next);
            }}
            selected={selected}
            findingBranches={findingBranches}
            onClearSelection={resetChoice}
            account={account}
            onAccountChange={changeAccount}
            onCreated={async (api, branch, credential) => {
              try {
                await open(await importBranch(api, branch, setProgress), credential);
              } catch (cause) {
                throw new Error('Repository created. Reopen it from your list. ' + describe(cause), { cause });
              }
            }}
            fixed={fixed}
            busy={busy}
            run={run}
            onSettingsChange={resetChoice}
            onConnect={chooseRepository}
          />
        )}
        {fixed && !connected && !authenticating && (
          <>
            <button
              className="remote-action"
              disabled={busy}
              onClick={() => {
                resetChoice();
                setAuthenticating(true);
              }}
            >
              {fixed.provider === 'github' ? <Github size={17} /> : <Gitlab size={17} />} Connect{' '}
              {names[fixed.provider]}
            </button>
            <div className="remote-separator">or use a token</div>
          </>
        )}
        {byUrl && (
          <label className="field">
            <span>Repository URL</span>
            <input
              type="url"
              disabled={busy}
              placeholder="https://github.com/owner/project"
              value={url}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                setUrl(event.target.value);
                resetChoice();
                try {
                  const parsed = new URL(event.target.value);
                  if (parsed.protocol === 'https:' && !/^(www\.)?(github|gitlab)\.com$/.test(parsed.hostname))
                    setCustomBase(parsed.origin);
                } catch {
                  /* Incomplete URL. */
                }
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && url.trim() && !branch) load();
              }}
            />
          </label>
        )}
        {byUrl && customBase !== undefined && (
          <>
            <label className="field">
              <span>Self-hosted provider</span>
              <select
                value={customProvider ?? ''}
                disabled={busy}
                onChange={(event) => {
                  setCustomProvider((event.target.value as Service) || undefined);
                  setBranches([]);
                  setBranch('');
                  setToken('');
                  setError('');
                }}
              >
                <option value="">Choose provider</option>
                <option value="gitlab">GitLab</option>
                <option value="github">GitHub Enterprise</option>
              </select>
            </label>
            {customProvider && (
              <label className="field">
                <span>Server base URL</span>
                <input
                  type="url"
                  disabled={busy}
                  value={customBase}
                  onChange={(event) => {
                    setCustomBase(event.target.value);
                    setBranches([]);
                    setBranch('');
                    setToken('');
                    setError('');
                  }}
                />
              </label>
            )}
          </>
        )}
        {copy && connected && (
          <p>
            Connected in this tab.{' '}
            <button
              className="remote-text"
              disabled={busy}
              onClick={() => {
                setToken('');
                setConnected(false);
                if (account?.credential === token) changeAccount(undefined);
                onUpdate(copy.link, '');
              }}
            >
              Forget token
            </button>
          </p>
        )}
        {(byUrl || (copy && !connected && !authenticating)) && (
          <>
            <label className="field">
              <span>Access token {copy ? '· required to push' : '· optional for public projects'}</span>
              <input
                type="password"
                autoComplete="off"
                disabled={busy}
                value={token}
                onChange={(event) => {
                  setToken(event.target.value);
                  if (byUrl) {
                    setBranch('');
                    setBranches([]);
                    setError('');
                  }
                }}
              />
            </label>
            <p>
              Sent directly to the provider and kept in this tab until you close the project or reload.{' '}
              {copy && (token || copy.token) && (
                <button
                  className="remote-text"
                  disabled={busy}
                  onClick={() => {
                    setToken('');
                    onUpdate(copy.link, '');
                  }}
                >
                  Forget token
                </button>
              )}
            </p>
            <details>
              <summary>Which token permissions do I need?</summary>
              <p>
                Use a short-lived token scoped to this project. For GitHub, choose Contents read access, or read and
                write to push. For GitLab, use <code>read_api</code> to read or <code>api</code> to push.
              </p>
            </details>
          </>
        )}
        {copy && (
          <>
            <p>
              Last known remote commit <code>{copy.link.remote.slice(0, 8)}</code>. Fetch checks for changes. Pull also
              applies them to local main.
            </p>
            {inspection?.incoming && <strong>Incoming changes ready to pull.</strong>}
            {plan &&
              (plan.changes.length ? (
                <>
                  <label className="field">
                    <span>Push to</span>
                    <select
                      disabled={busy}
                      value={newBranch === undefined ? 'current' : 'new'}
                      onChange={(event) =>
                        setNewBranch(
                          event.target.value === 'new'
                            ? suggestBranch(message, plan.head, [copy.link.branch])
                            : undefined,
                        )
                      }
                    >
                      <option value="current">Current branch · {copy.link.branch}</option>
                      <option value="new">
                        New branch
                        {newBranch === undefined ? ' · ' + suggestBranch(message, plan.head, [copy.link.branch]) : ''}
                      </option>
                    </select>
                  </label>
                  {newBranch !== undefined && (
                    <>
                      <label className="field">
                        <span>New remote branch name</span>
                        <input
                          disabled={busy}
                          spellCheck={false}
                          autoComplete="off"
                          maxLength={200}
                          value={newBranch}
                          onChange={(event) => setNewBranch(event.target.value)}
                        />
                      </label>
                      {branchError ? (
                        <p className="remote-error" role="alert">
                          {branchError}
                        </p>
                      ) : (
                        <p>
                          The original branch stays unchanged. After this push, this copy will sync with{' '}
                          <strong>{newBranch.trim()}</strong>.
                        </p>
                      )}
                    </>
                  )}
                  <strong>
                    Push {plan.changes.length} committed file {plan.changes.length === 1 ? 'change' : 'changes'} as one
                    new commit
                  </strong>
                  <ul>
                    {plan.changes.map(({ path, before, after }) => (
                      <li key={path}>
                        <code>{!after ? 'D' : !before ? 'A' : 'M'}</code> {path}
                      </li>
                    ))}
                  </ul>
                  <label className="field">
                    <span>Remote commit message</span>
                    <textarea
                      disabled={busy}
                      rows={2}
                      value={message}
                      onChange={(event) => setMessage(event.target.value)}
                    />
                  </label>
                </>
              ) : (
                <p>No committed file changes to push.</p>
              ))}
            {!copy.canPull && <p>Save and commit changes and finish any review before pulling.</p>}
            <button
              className="remote-text"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const { projectArchive } = await import('../project-archive.js');
                  download(await projectArchive(copy.workspace, copy.snapshot), 'recto-project.zip');
                }, true)
              }
            >
              <Download size={14} /> Download working files (.zip)
            </button>
          </>
        )}
        {!copy && (!entry || entry === 'saved') && copies.length > 0 && (
          <section>
            <strong>Saved copies</strong>
            {copies.map(({ handle, link: stored }, i) => (
              <div className="remote-saved-row" key={i}>
                <button className="remote-saved" disabled={busy} onClick={() => void run(() => open(handle, ''), true)}>
                  <FolderOpen size={15} />
                  <span>
                    {stored.url.slice(8, -4)} · {stored.branch} · {stored.remote.slice(0, 7)}
                  </span>
                </button>
                {onRemoveCopy && (
                  <button
                    className="remote-text remote-delete"
                    disabled={busy}
                    title="Delete browser copy"
                    aria-label={'Delete browser copy of ' + handle.name}
                    onClick={() =>
                      void run(async () => {
                        if (await onRemoveCopy(handle)) onClose();
                      }, true)
                    }
                  >
                    <Trash2 size={15} />
                  </button>
                )}
              </div>
            ))}
          </section>
        )}
        {!copy && entry === 'saved' && copies.length === 0 && (
          <p>No saved copies yet. Open a repository to keep a copy in this browser.</p>
        )}
        {!showDestination && feedback}
      </div>
      {showDestination && (
        <div className="remote-destination">
          <div>
            <strong title={selected?.project ?? url}>{selected?.project ?? url}</strong>
            {feedback ?? <p>Opens an offline copy. Clearing site data removes unpublished work.</p>}
          </div>
          {branches.length > 0 && (
            <label className="field">
              <span>Branch</span>
              <select disabled={busy} value={branch} onChange={(event) => setBranch(event.target.value)}>
                {branches.map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      <footer>
        <button disabled={locked} onClick={close}>
          {busy && !locked ? 'Cancel' : 'Close'}
        </button>
        {copy ? (
          <>
            <button disabled={busy} onClick={() => sync('fetch')}>
              Fetch
            </button>
            <button disabled={busy || !copy.canPull} onClick={() => sync('pull')}>
              Pull
            </button>
            <button
              className="primary"
              disabled={busy || !!branchError || !plan?.changes.length || !token.trim() || !message.trim()}
              onClick={() => sync('push')}
            >
              {newBranch === undefined ? 'Push' : 'Create branch and push'}
            </button>
          </>
        ) : (
          (byUrl || selected) && (
            <button className="primary" disabled={!url.trim() || busy} onClick={() => load()}>
              {branch ? 'Open browser copy' : 'Load branches'}
            </button>
          )
        )}
      </footer>
    </dialog>
  );
}
