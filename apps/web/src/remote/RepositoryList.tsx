import { useEffect, useRef, useState } from 'react';
import { GitFork, Plus, RefreshCw } from 'lucide-react';
import {
  accountProjects,
  createRepository,
  isPaper,
  Provider,
  validRepositoryName,
  type AccountProject,
  type WritingFiles,
} from './provider.js';
import { names, type Remote, type Server } from './server.js';

export interface ConnectedAccount {
  host: Server;
  username: string;
  credential: string;
  restricted?: 'public' | 'read';
  projects: AccountProject[];
  page: number;
  more: boolean;
}
export interface AccountActions {
  busy: boolean;
  selected: Remote | undefined;
  findingBranches: boolean;
  onClearSelection(): void;
  run(task: (signal: AbortSignal) => Promise<void>, lock?: boolean): Promise<void>;
  onAccountChange(account: ConnectedAccount | undefined): void;
  onConnect(token: string, project?: Remote): void;
  onCreated(api: Provider, branch: string, credential: string): Promise<void>;
}

type Scan = WritingFiles | 'unavailable';
function rank(scan?: Scan) {
  if (!scan || scan === 'unavailable' || !scan.matches.length) return 2;
  return isPaper(scan.matches[0]!) ? 0 : 1;
}

function usePaperScan(account: ConnectedAccount, enabled: boolean, revision: number) {
  const cache = useRef(new Map<string, Scan>());
  const [results, setResults] = useState(cache.current);
  useEffect(() => {
    cache.current.clear();
    setResults(new Map());
  }, [revision]);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    const pending = account.projects.filter((item) => !cache.current.has(item.project));
    async function worker() {
      while (!signal.aborted) {
        const project = pending.shift();
        if (!project) return;
        const scan = await new Provider(project, account.credential, signal)
          .writingFiles(project.defaultBranch)
          .catch(() => 'unavailable' as const);
        if (signal.aborted) return;
        cache.current.set(project.project, scan);
        setResults(new Map(cache.current));
      }
    }
    for (let i = 0; i < 3; i++) void worker();
    return () => controller.abort();
  }, [account, enabled, revision]);
  return results;
}

export function RepositoryList({
  account,
  selected,
  findingBranches,
  onClearSelection,
  busy,
  run,
  onConnect,
  onCreated,
  onAccountChange,
}: AccountActions & { account: ConnectedAccount }) {
  const [query, setQuery] = useState('');
  const [order, setOrder] = useState('recent');
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [visibility, setVisibility] = useState<'private' | 'public'>('private');
  const [revision, setRevision] = useState(0);
  const { host, projects, credential, username } = account;
  const papers = order === 'papers';
  const results = usePaperScan(account, papers && !creating && !busy, revision);
  const search = query.trim().toLowerCase();
  const recent = (a: AccountProject, b: AccountProject) => (b.activity ?? 0) - (a.activity ?? 0);
  const visible = projects
    .filter((item) => {
      const scan = results.get(item.project);
      return (
        item.project.toLowerCase().includes(search) ||
        (papers && scan && scan !== 'unavailable' && scan.matches.some((path) => path.toLowerCase().includes(search)))
      );
    })
    .sort((a, b) => {
      if (order === 'name') return a.project.localeCompare(b.project);
      if (papers) return rank(results.get(a.project)) - rank(results.get(b.project)) || recent(a, b);
      return recent(a, b);
    });
  const checked = projects.filter((item) => results.has(item.project)).length;

  function load(page: number) {
    void run(async (signal) => {
      const result = await accountProjects(host, credential, page, signal);
      signal.throwIfAborted();
      if (page === 1) setRevision((v) => v + 1);
      const unique = new Map([...(page === 1 ? [] : projects), ...result.projects].map((item) => [item.project, item]));
      onAccountChange({
        ...account,
        username: result.username ?? username,
        projects: [...unique.values()],
        page,
        more: result.more,
      });
    });
  }

  const restricted = account.restricted === 'read' || (visibility === 'private' && account.restricted === 'public');
  function create() {
    if (restricted) return;
    void run(async (signal) => {
      const { api, branch } = await createRepository(account, name.trim(), visibility, signal, (project) => {
        onAccountChange({
          ...account,
          projects: [project, ...projects.filter((item) => item.project !== project.project)],
        });
        setCreating(false);
        setName('');
        setQuery('');
        setVisibility('private');
      });
      await onCreated(api, branch, credential);
    }, true);
  }

  return (
    <>
      <div className="remote-account-line remote-account-tools">
        <strong>@{username}</strong>
        {!creating && (
          <>
            <button className="remote-text" disabled={busy} onClick={() => load(1)}>
              <RefreshCw size={14} /> Refresh list
            </button>
            <button
              className="remote-text"
              disabled={busy}
              onClick={() => {
                onClearSelection();
                setVisibility('private');
                setCreating(true);
              }}
            >
              <Plus size={16} /> New repository
            </button>
          </>
        )}
        <button className="remote-text" disabled={busy} onClick={() => onAccountChange(undefined)}>
          Disconnect
        </button>
      </div>
      {creating ? (
        <>
          <label className="field">
            <span>Repository name</span>
            <input
              disabled={busy}
              placeholder="my-paper"
              maxLength={100}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          {name && !validRepositoryName(name.trim()) && (
            <p>
              Start with a letter, number or underscore. Use only letters, numbers, underscores, dots and hyphens. Avoid
              a trailing dot or .git.
            </p>
          )}
          <label className="field">
            <span>Visibility</span>
            <select
              disabled={busy}
              value={visibility}
              onChange={(event) => setVisibility(event.target.value === 'public' ? 'public' : 'private')}
            >
              <option value="private">Private</option>
              <option value="public">Public · anyone can read</option>
            </select>
          </label>
          <p>
            Create{' '}
            <strong>
              {username}/{name.trim() || '…'}
            </strong>{' '}
            on {host.base} with a README and <code>paper.qmd</code>, then open a browser copy.{' '}
            {host.provider === 'gitlab'
              ? 'Requires api access.'
              : 'Requires permission to create repositories and write files.'}
          </p>
          {restricted && (
            <p role="status">
              To create a {visibility} repository, disconnect and sign in again with{' '}
              {host.provider === 'gitlab'
                ? 'Allow publishing changes'
                : 'write access to ' + visibility + ' repositories'}
              .
            </p>
          )}
          <div className="remote-account-line">
            <button className="remote-text" disabled={busy} onClick={() => setCreating(false)}>
              Cancel
            </button>
            <button
              className="primary"
              disabled={busy || restricted || !validRepositoryName(name.trim())}
              onClick={create}
            >
              Create {visibility} repository
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="remote-filters">
            <label className="field">
              <span>Your repositories</span>
              <input
                type="search"
                value={query}
                placeholder={papers ? 'Filter by repository or file' : 'Filter loaded repositories'}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <label className="field">
              <span>Sort by</span>
              <select value={order} onChange={(event) => setOrder(event.target.value)}>
                <option value="recent">{host.provider === 'github' ? 'Last push' : 'Last activity'}</option>
                <option value="papers">Papers first</option>
                <option value="name">Name</option>
              </select>
            </label>
          </div>
          {papers && (
            <p role="status">
              Checked filenames on {checked} of {projects.length} {names[host.provider]} default branches.
            </p>
          )}
          <div className="remote-repos">
            {visible.map((project) => {
              const scan = papers ? results.get(project.project) : undefined;
              const path =
                scan && scan !== 'unavailable'
                  ? (scan.matches.find((item) => item.toLowerCase().includes(search)) ?? scan.matches[0])
                  : undefined;
              return (
                <button
                  key={project.project}
                  aria-label={project.project}
                  title={path ? project.project + ' · ' + path : project.project}
                  aria-pressed={selected?.project === project.project}
                  disabled={busy && !findingBranches}
                  onClick={() => onConnect(credential, project)}
                >
                  <GitFork size={13} />
                  <span>
                    {project.project}
                    {path && <small>{path}</small>}
                    {scan === 'unavailable' ? (
                      <small>Scan unavailable</small>
                    ) : (
                      scan?.partial && <small>Partial scan</small>
                    )}
                  </span>
                  {project.activity !== undefined && (
                    <time title={host.provider === 'github' ? 'Last push' : 'Last activity'}>
                      {new Date(project.activity).toLocaleDateString()}
                    </time>
                  )}
                </button>
              );
            })}
            {!visible.length && (
              <p>
                {projects.length
                  ? 'No matches on the loaded pages.'
                  : 'No accessible repositories. Check your account permissions.'}
              </p>
            )}
          </div>
          {account.more && (
            <button className="remote-text" disabled={busy} onClick={() => load(account.page + 1)}>
              Load more repositories
            </button>
          )}
        </>
      )}
    </>
  );
}
