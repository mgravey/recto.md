import { useEffect, useState } from 'react';
import { ArrowLeft, ExternalLink, GitFork } from 'lucide-react';
import { applyUpdate, loadOfflineManifest, useOfflineState } from '../offline.js';
import { SIGN_IN_CALLBACKS } from '../offline-protocol.js';
import { accountProjects } from './provider.js';
import { callbackUrl, githubLogin, gitlabLogin, sharedClient, type GitHubScope } from './oauth.js';
import { names, publicServers, server, type Remote, type Server, type Service } from './server.js';

interface Props {
  service: Service;
  fixed?: Server | undefined;
  busy: boolean;
  onBack(): void;
  onSettingsChange(): void;
  run(task: (signal: AbortSignal) => Promise<void>): Promise<void>;
  onConnect(token: string, project?: Remote): void;
}

export function AccountPanel(props: Props) {
  const { fixed, service, busy, onBack, onSettingsChange } = props;
  const [custom, setCustom] = useState(false);
  const [address, setAddress] = useState('');
  const base = fixed?.base ?? (custom ? address : publicServers[service]);
  let host: Server | undefined;
  try {
    host = server(service, base);
  } catch {
    /* Let the user finish typing. */
  }
  return (
    <>
      <button className="remote-text" disabled={busy} onClick={onBack}>
        <ArrowLeft size={14} /> Back
      </button>
      {!fixed && (
        <label className="field">
          <span>Server</span>
          <select
            disabled={busy}
            value={custom ? 'custom' : 'default'}
            onChange={(event) => {
              setCustom(event.target.value === 'custom');
              onSettingsChange();
            }}
          >
            <option value="default">{new URL(publicServers[service]).host} (default)</option>
            <option value="custom">
              Custom · {service === 'gitlab' ? 'self-hosted GitLab' : 'GitHub Enterprise Server'}
            </option>
          </select>
        </label>
      )}
      {!fixed && custom && (
        <label className="field">
          <span>{names[service]} server URL</span>
          <input
            type="url"
            disabled={busy}
            spellCheck={false}
            autoComplete="off"
            placeholder={service === 'gitlab' ? 'https://code.example.org/gitlab' : 'https://github.example.org'}
            value={base}
            onChange={(event) => {
              setAddress(event.target.value);
              onSettingsChange();
            }}
          />
        </label>
      )}
      {!fixed && custom && <p>Use a trusted HTTPS server that allows browser requests from {location.origin}.</p>}
      {host ? (
        <SignIn key={String(custom) + base} {...props} host={host} />
      ) : (
        base && <p className="remote-error">Enter the HTTPS base URL for this provider.</p>
      )}
    </>
  );
}

function savedGitlabId(host: Server) {
  try {
    return localStorage.getItem(clientKey(host)) ?? '';
  } catch {
    return '';
  }
}

function clientKey(host: Server) {
  return 'recto:oauth-client:' + host.provider + ':' + host.base;
}

// A pre-sign-in service worker serves its editor for unfamiliar navigations. Check the
// active shell before the click so window.open still runs during the user's gesture.
function SignInButton({
  host,
  busy,
  onSignIn,
  disabled,
  fixed,
}: {
  host: Server;
  busy: boolean;
  onSignIn(): void;
  disabled: boolean;
  fixed: boolean;
}) {
  const { phase } = useOfflineState();
  const controlled = Boolean(navigator.serviceWorker?.controller);
  const [available, setAvailable] = useState<boolean>();
  useEffect(() => {
    if (!controlled) return;
    let active = true;
    void loadOfflineManifest().then((manifest) => {
      if (active) setAvailable(!manifest || manifest.shell.includes(SIGN_IN_CALLBACKS[host.provider]));
    });
    return () => {
      active = false;
    };
  }, [controlled, host.provider, phase]);
  // A hard reload can bypass the older worker here while it still handles the popup.
  const update = phase === 'update-ready';
  if (!busy && (controlled ? available === false : update)) {
    return (
      <>
        <p role="status">
          Your offline copy of Recto needs an update to finish sign-in. Save your work, then{' '}
          {update ? 'reload and sign in again.' : 'close all Recto tabs and app windows and reopen Recto.'}
        </p>
        {update && (
          <button className="primary" onClick={() => applyUpdate()}>
            Update and reload
          </button>
        )}
      </>
    );
  }
  const name = names[host.provider];
  return (
    <>
      <p>
        Approve access on {new URL(host.base).host}.{!fixed && ' Your repositories will appear here.'}
      </p>
      <button
        className="primary"
        disabled={busy || disabled || (controlled && available === undefined)}
        onClick={onSignIn}
      >
        {busy ? 'Waiting for ' + name + '…' : 'Sign in with ' + name}
      </button>
    </>
  );
}

function SignIn({ host, run, onConnect, onSettingsChange, fixed, busy }: Props & { host: Server }) {
  const github = host.provider === 'github';
  const name = names[host.provider];
  const shared = sharedClient(host);
  const [client, setClient] = useState(() => shared || (github ? '' : savedGitlabId(host)));
  const [token, setToken] = useState('');
  const [permission, setPermission] = useState(false);
  const [githubScope, setGithubScope] = useState<GitHubScope>('');
  const [account, setAccount] = useState<{
    username: string;
    credential: string;
    projects: Remote[];
    page: number;
    more: boolean;
  }>();
  const [query, setQuery] = useState('');
  const [oauth, setOauth] = useState(Boolean(client));
  const [setup, setSetup] = useState(!client);
  const clientId = client.trim();
  const tokenPage = github
    ? host.base +
      '/settings/personal-access-tokens/new?name=Recto&expires_in=30&contents=' +
      (permission ? 'write' : 'read')
    : host.base + '/-/user_settings/personal_access_tokens?name=Recto&scopes=' + (permission ? 'api' : 'read_api');
  const registration = host.base + (github ? '/settings/applications/new' : '/-/user_settings/applications');

  async function connect(credential: string, signal: AbortSignal) {
    signal.throwIfAborted();
    if (fixed) {
      onConnect(credential);
      return;
    }
    const result = await accountProjects(host, credential, 1, signal);
    signal.throwIfAborted();
    setAccount({ username: result.username!, credential, page: 1, projects: result.projects, more: result.more });
    setToken('');
  }

  function signIn() {
    void run(async (signal) => {
      const credential = github
        ? await githubLogin(host, clientId, githubScope, signal)
        : await gitlabLogin(host, clientId, permission, signal);
      signal.throwIfAborted();
      if (!github && !shared) {
        try {
          localStorage.setItem(clientKey(host), clientId);
        } catch {
          // Private storage may be disabled. The grant remains usable in this tab.
        }
      }
      await connect(credential, signal);
    });
  }

  if (account) {
    const visible = account.projects.filter((item) => item.project.toLowerCase().includes(query.trim().toLowerCase()));
    return (
      <>
        <div className="remote-account-line">
          <strong>@{account.username}</strong>
          <button
            className="remote-text"
            disabled={busy}
            onClick={() => {
              setAccount(undefined);
              setQuery('');
            }}
          >
            Disconnect
          </button>
        </div>
        <label className="field">
          <span>Your repositories</span>
          <input
            type="search"
            value={query}
            placeholder="Filter loaded repositories"
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <div className="remote-repos">
          {visible.map((project) => (
            <button key={project.project} disabled={busy} onClick={() => onConnect(account.credential, project)}>
              <GitFork size={15} />
              <span>{project.project}</span>
            </button>
          ))}
          {!visible.length && (
            <p>
              {account.projects.length
                ? 'No matches on the loaded pages.'
                : 'No accessible repositories. Check your account permissions.'}
            </p>
          )}
        </div>
        {account.more && (
          <button
            className="remote-text"
            disabled={busy}
            onClick={() =>
              void run(async (signal) => {
                const page = account.page + 1;
                const result = await accountProjects(host, account.credential, page, signal);
                signal.throwIfAborted();
                const unique = new Map([...account.projects, ...result.projects].map((item) => [item.project, item]));
                setAccount({ ...account, projects: [...unique.values()], page, more: result.more });
              })
            }
          >
            Load more repositories
          </button>
        )}
      </>
    );
  }
  return (
    <>
      <div className="remote-services" role="group" aria-label="Connection method">
        <button
          className="remote-action"
          disabled={busy}
          aria-pressed={oauth}
          onClick={() => {
            if (oauth) return;
            onSettingsChange();
            setToken('');
            setPermission(false);
            setOauth(true);
          }}
        >
          {name} sign-in
        </button>
        <button
          className="remote-action"
          disabled={busy}
          aria-pressed={!oauth}
          onClick={() => {
            if (!oauth) return;
            onSettingsChange();
            setGithubScope('');
            setPermission(false);
            setOauth(false);
          }}
        >
          Access token
        </button>
      </div>
      {oauth ? (
        <>
          {github ? (
            clientId &&
            (clientId.startsWith('Iv') ? (
              <p>Your GitHub App installation controls repository permissions.</p>
            ) : (
              <label className="field">
                <span>Requested access</span>
                <select
                  disabled={busy}
                  value={githubScope}
                  onChange={(event) => setGithubScope(event.target.value as GitHubScope)}
                >
                  <option value="">Read public repositories</option>
                  <option value="public_repo">Read and write public repositories</option>
                  <option value="repo">Full access to public and private repositories</option>
                </select>
              </label>
            ))
          ) : (
            <label className="remote-permission">
              <input
                disabled={busy}
                type="checkbox"
                checked={permission}
                onChange={(event) => setPermission(event.target.checked)}
              />
              Allow publishing changes (api access)
            </label>
          )}
          {!shared &&
            (github ? (
              <div className="remote-setup">
                <strong>GitHub sign-in isn’t configured for this server.</strong>
                <p>
                  Use an access token to browse repositories now. A site administrator can enable sign-in for everyone.
                </p>
                <details>
                  <summary>Administrator setup</summary>
                  <p>
                    <a href={registration} rel="noreferrer noopener" target="_blank">
                      Register an OAuth app on {new URL(host.base).host} <ExternalLink size={12} />
                    </a>{' '}
                    with this callback URL.
                  </p>
                  <code className="remote-callback">{callbackUrl(host)}</code>
                  <p>
                    Set the public Client ID in Recto and configure the GitHub sign-in Worker. Keep the secret in the
                    Worker.
                  </p>
                </details>
              </div>
            ) : (
              <details open={setup} onToggle={(event) => setSetup(event.currentTarget.open)}>
                <summary>{clientId ? 'Sign-in settings' : 'Set up GitLab sign-in'}</summary>
                <div className="remote-setup">
                  <p>
                    Use the Application ID from your administrator or{' '}
                    <a href={registration} rel="noreferrer noopener" target="_blank">
                      register an OAuth application on GitLab <ExternalLink size={12} />
                    </a>
                    . Never enter a client secret.
                  </p>
                  <p>
                    Turn off Confidential, select <code>read_api</code> and optionally <code>api</code>, and register
                    this exact redirect URI.
                  </p>
                  <code className="remote-callback">{callbackUrl(host)}</code>
                  <label className="field">
                    <span>Application ID</span>
                    <input
                      disabled={busy}
                      value={client}
                      autoComplete="off"
                      spellCheck={false}
                      onChange={(event) => setClient(event.target.value)}
                    />
                  </label>
                </div>
              </details>
            ))}
          {(!github || clientId) && (
            <SignInButton host={host} busy={busy} disabled={!clientId} fixed={Boolean(fixed)} onSignIn={signIn} />
          )}
        </>
      ) : (
        <>
          <p>
            Connect without registering an application. Choose a short-lived token with only the permissions you need.
          </p>
          <label className="remote-permission">
            <input
              disabled={busy}
              type="checkbox"
              checked={permission}
              onChange={(event) => setPermission(event.target.checked)}
            />
            Request write access for publishing
          </label>
          <p>
            <a href={tokenPage} target="_blank" rel="noreferrer noopener">
              Create a token on {new URL(host.base).host} <ExternalLink size={12} />
            </a>{' '}
            and paste it here.{' '}
            {github
              ? 'Choose the repositories and Contents access you need.'
              : 'Choose read_api for reading or api for publishing.'}
          </p>
          <label className="field">
            <span>Access token</span>
            <input
              type="password"
              autoComplete="off"
              disabled={busy}
              value={token}
              onChange={(event) => setToken(event.target.value)}
            />
          </label>
          <button
            disabled={busy || !token.trim()}
            className="remote-action"
            onClick={() => void run((signal) => connect(token.trim(), signal))}
          >
            {fixed ? 'Use token' : 'Browse repositories'}
          </button>
        </>
      )}
      <p>
        Recto keeps the access token in this tab’s memory.
        {oauth &&
          github &&
          clientId &&
          ' This site’s sign-in service exchanges the code with GitHub. Repository requests go directly to GitHub.'}
        {oauth && !github && !shared && ' The public Application ID is remembered for ' + host.base + '.'}
      </p>
    </>
  );
}
