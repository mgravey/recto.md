// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from 'react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { MemoryWorkspace } from '@recto/workspace';
import { IsomorphicGitRepository } from '@recto/git';
import { button, changeValue, field, mountUi } from '../../test/ui-test-utils.js';
import * as offline from '../offline.js';
import { Provider } from './provider.js';
import * as storage from './storage.js';
import * as sync from './sync.js';
import { RemoteDialog } from './RemoteDialog.js';

vi.mock('./oauth-apps.json', () => ({ default: { site: 'https://recto.md/', github: {}, gitlab: {} } }));
beforeEach(() => {
  vi.stubEnv('VITE_GITHUB_CLIENT_ID', '');
  vi.stubEnv('VITE_GITLAB_CLIENT_ID', '');
});
beforeAll(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
const link = {
  url: 'https://github.com/example/paper.git',
  branch: 'draft',
  local: 'a'.repeat(40),
  remote: 'b'.repeat(40),
};
const handle = { name: 'paper' } as FileSystemDirectoryHandle;
async function setup(copy?: ComponentProps<typeof RemoteDialog>['copy'], saved = true) {
  const props = {
    copy,
    onClose: vi.fn(),
    onOpen: vi.fn().mockResolvedValue(undefined),
    onUpdate: vi.fn(),
    onRefresh: vi.fn().mockResolvedValue(undefined),
  };
  vi.spyOn(storage, 'listCopies').mockResolvedValue(saved ? [{ link, handle }] : []);
  const { host } = mountUi(createElement(RemoteDialog, props));
  await act(async () => {});
  return { host, props, click: async (name: string) => act(async () => button(host, name).click()) };
}

it('opens an offline copy without contacting a remote or forwarding a typed token', async () => {
  const send = vi.spyOn(globalThis, 'fetch');
  const { host, props, click } = await setup();
  await click('Custom server');
  changeValue(field(host, 'Access token'), 'private');
  await click('Saved copies');
  await click('github.com/example/paper · draft · bbbbbbb');
  expect(props.onOpen).toHaveBeenCalledWith(handle, '');
  expect(send).not.toHaveBeenCalled();
});

it('clears credentials on URL change and opens only the selected branch', async () => {
  const choices = vi
    .spyOn(Provider.prototype, 'branches')
    .mockResolvedValue({ branches: ['main', 'draft'], defaultBranch: 'draft' });
  const load = vi.spyOn(storage, 'importBranch').mockResolvedValue(handle);
  const { host, props, click } = await setup();
  expect(host.querySelector('input[type=url]')).toBeNull();
  expect(host.querySelector('input[type=password]')).toBeNull();
  await click('Custom server');
  expect(button(host, 'Repository URL').getAttribute('aria-pressed')).toBe('true');
  changeValue(field(host, 'Repository URL'), 'https://example.net/repo');
  await click('Load branches');
  expect(host.querySelector('[role=alert]')?.textContent).toContain('HTTPS');
  changeValue(field(host, 'Access token'), 'secret');
  changeValue(field(host, 'Repository URL'), 'https://gitlab.com/group/repo');
  expect(field(host, 'Access token').value).toBe('');
  changeValue(field(host, 'Access token'), 'gitlab');
  await click('Load branches');
  expect(choices).toHaveBeenCalledOnce();
  expect(field(host, 'Branch').value).toBe('draft');
  changeValue(field(host, 'Branch'), 'main');
  await click('Open browser copy');
  expect(load.mock.calls[0]?.[1]).toBe('main');
  expect(props.onOpen).toHaveBeenCalledWith(handle, 'gitlab');
});

it('requires a token and a reviewed push plan, and blocks dirty pulls', async () => {
  const workspace = new MemoryWorkspace();
  const git = new IsomorphicGitRepository(workspace);
  const plan = {
    head: 'abc',
    tree: 'new',
    baseTree: 'old',
    changes: [{ path: 'paper.md', before: undefined, after: { oid: '123', executable: false } }],
  };
  vi.spyOn(sync, 'inspectCopy').mockResolvedValue({
    incoming: false,
    head: {
      oid: 'abc',
      message: 'Edit paper',
      author: { displayName: 'Test', actorId: 'test' },
      timestamp: 0,
      parents: [],
    },
    plan,
  });
  const run = vi.spyOn(sync, 'syncCopy').mockResolvedValue({ message: 'Published', pulled: false });
  const { host, props, click } = await setup({ workspace, git, link, token: '', canPull: false, snapshot: undefined });
  expect(host.textContent).toContain('paper.md');
  expect(button(host, 'Pull').disabled).toBe(true);
  expect(button(host, 'Push').disabled).toBe(true);
  changeValue(field(host, 'Access token'), 'secret');
  await click('Push');
  expect(run.mock.calls[0]?.[2]).toEqual({ plan, message: 'Edit paper' });
  expect(props.onUpdate).toHaveBeenCalledWith(link, 'secret');
  expect(field(host, 'Push to').value).toBe('current');
  changeValue(field(host, 'Push to'), 'new');
  expect(field(host, 'New remote branch name').value).toBe('recto-edit-paper-abc');
  changeValue(field(host, 'New remote branch name'), 'draft');
  expect(button(host, 'Create branch and push').disabled).toBe(true);
  changeValue(field(host, 'New remote branch name'), 'edits/figures');
  await click('Create branch and push');
  expect(run.mock.calls.at(-1)?.[2]).toEqual({ plan, message: 'Edit paper', newBranch: 'edits/figures' });
  changeValue(field(host, 'Push to'), 'current');
  await click('Forget token');
  expect(props.onUpdate).toHaveBeenLastCalledWith(link, '');
  expect(button(host, 'Push').disabled).toBe(true);
});

it('lets the user switch between default and custom servers and resets credentials', async () => {
  const { host, click } = await setup();
  await click('GitHub');
  expect(host.textContent).toContain('https://github.com');
  expect(host.querySelector('a')?.href).toContain('https://github.com/settings/personal-access-tokens/');
  changeValue(field(host, 'Access token'), 'private');
  await click('Custom server');
  await click('Browse server');
  expect(field(host, 'Server type').value).toBe('gitlab');
  changeValue(field(host, 'Server type'), 'github');
  expect(host.querySelector('input[type=password]')).toBeNull();
  changeValue(field(host, 'GitHub server URL'), 'https://enterprise.example.org');
  expect(field(host, 'Access token').value).toBe('');
  await click('GitHub sign-in');
  expect(host.querySelector('a')?.href).toBe('https://enterprise.example.org/settings/applications/new');
  expect(host.textContent).toContain('isn’t configured');
  expect(host.textContent).toContain('github-callback.html?server=');
  expect(host.textContent).not.toContain('extension');
  await click('GitHub');
  expect(field(host, 'Access token').value).toBe('');
});

it.each(['GitHub', 'GitLab'])(
  'offers shared %s login directly without asking users for an application ID',
  async (provider) => {
    vi.stubEnv('VITE_' + provider.toUpperCase() + '_CLIENT_ID', 'public-id');
    const { host, click } = await setup();
    await click(provider);
    expect(button(host, 'Sign in with ' + provider).disabled).toBe(false);
    expect(host.querySelector('input[type=password]')).toBeNull();
    expect(host.textContent).not.toMatch(/Application ID|Client ID|extension/);
    if (provider === 'GitHub') {
      expect(field(host, 'Requested access').value).toBe('repo');
      changeValue(field(host, 'Requested access'), '');
      await click('Access token');
      await click('GitHub sign-in');
      expect(field(host, 'Requested access').value).toBe('');
    } else {
      const opt = field<HTMLInputElement>(host, 'Allow publishing changes');
      expect(opt.checked).toBe(true);
      await act(async () => opt.click());
      expect(host.textContent).toContain('Read-only access');
      await click('Access token');
      expect(host.querySelector('a')?.href).toContain('scopes=read_api');
      await click('GitLab sign-in');
      expect(field<HTMLInputElement>(host, 'Allow publishing changes').checked).toBe(false);
    }
    await click('Custom server');
    await click('Browse server');
    if (provider === 'GitHub') changeValue(field(host, 'Server type'), 'github');
    changeValue(field(host, provider + ' server URL'), 'https://enterprise.example.test');
    expect(field(host, 'Access token').value).toBe('');
    await click(provider);
    if (provider === 'GitHub') expect(field(host, 'Requested access').value).toBe('repo');
    await click('Access token');
    expect(field(host, 'Access token').value).toBe('');
  },
);

it.each([true, false])('offers an update before opening an outdated popup (controlled: %s)', async (controlled) => {
  vi.stubEnv('VITE_GITHUB_CLIENT_ID', 'public-id');
  vi.stubGlobal('navigator', { serviceWorker: { controller: controlled ? {} : null } });
  vi.spyOn(offline, 'useOfflineState').mockReturnValue({ phase: 'update-ready' });
  const load = vi.spyOn(offline, 'loadOfflineManifest').mockResolvedValue({
    version: 'legacy',
    shell: ['index.html'],
    engines: [],
  });
  const update = vi.spyOn(offline, 'applyUpdate').mockImplementation(() => {});
  const { host, click } = await setup();
  await click('GitHub');
  expect(host.textContent).not.toContain('Sign in with GitHub');
  expect(load).toHaveBeenCalledTimes(controlled ? 1 : 0);
  expect(update).not.toHaveBeenCalled();
  await click('Update and reload');
  expect(update).toHaveBeenCalledOnce();
  await click('Access token');
  expect(field(host, 'Access token').value).toBe('');
});

it('allows sign-in during an unrelated update if the active shell has the callback', async () => {
  vi.stubEnv('VITE_GITHUB_CLIENT_ID', 'public-id');
  vi.stubGlobal('navigator', { serviceWorker: { controller: {} } });
  vi.spyOn(offline, 'useOfflineState').mockReturnValue({ phase: 'update-ready' });
  vi.spyOn(offline, 'loadOfflineManifest').mockResolvedValue({
    version: 'current',
    shell: ['index.html', 'github-callback.html', 'oauth-callback.js'],
    engines: [],
  });
  const { host, click } = await setup();
  await click('GitHub');
  expect(button(host, 'Sign in with GitHub').disabled).toBe(false);
  expect(host.textContent).not.toContain('Update and reload');
});

it('lists a GitLab account, filters the results and switches branches without signing in twice', async () => {
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ username: 'user' }))
    .mockResolvedValueOnce(
      Response.json([{ path_with_namespace: 'group/paper' }, { path_with_namespace: 'group/notes' }]),
    );
  const branches = vi
    .spyOn(Provider.prototype, 'branches')
    .mockResolvedValue({ branches: ['draft', 'main'], defaultBranch: 'main' });
  const load = vi.spyOn(storage, 'importBranch').mockResolvedValue(handle);
  const { host, props, click } = await setup();
  await click('Custom server');
  await click('Browse server');
  changeValue(field(host, 'GitLab server URL'), 'https://example.org/gitlab');
  expect(host.querySelector('a')?.href).toContain(
    'https://example.org/gitlab/-/user_settings/personal_access_tokens?name=Recto&scopes=api',
  );
  await click('GitLab sign-in');
  expect(host.textContent).toContain('oauth-callback.html?server=https%3A%2F%2Fexample.org%2Fgitlab');
  expect(field<HTMLInputElement>(host, 'Allow publishing changes').checked).toBe(true);
  await click('Access token');
  changeValue(field(host, 'Access token'), 'token');
  await click('Browse repositories');
  expect(host.textContent).toContain('@user');
  changeValue(field(host, 'Your repositories'), 'paper');
  expect(host.textContent).not.toContain('group/notes');
  await click('group/paper');
  expect(field(host, 'Branch').value).toBe('main');
  changeValue(field(host, 'Branch'), 'draft');
  expect(button(host, 'group/paper').getAttribute('aria-pressed')).toBe('true');
  expect(field(host, 'Your repositories').value).toBe('paper');
  expect(host.textContent).not.toContain('Change repository');
  expect(host.textContent).not.toContain('Back');
  changeValue(field(host, 'Your repositories'), 'notes');
  await click('group/notes');
  expect(button(host, 'group/notes').getAttribute('aria-pressed')).toBe('true');
  expect(branches).toHaveBeenCalledTimes(2);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(field(host, 'Branch').value).toBe('main');
  await click('Open browser copy');
  expect(load.mock.calls[0]?.[0].remote).toEqual({
    provider: 'gitlab',
    project: 'group/notes',
    base: 'https://example.org/gitlab',
  });
  expect(props.onOpen).toHaveBeenCalledWith(handle, 'token');
});

it('locks reauthentication to the original server and clears the grant on request', async () => {
  const workspace = new MemoryWorkspace();
  const git = new IsomorphicGitRepository(workspace);
  vi.spyOn(sync, 'inspectCopy').mockRejectedValue(new Error('No commits'));
  const server = { provider: 'gitlab' as const, base: 'https://git.example.org/gitlab' };
  const custom = { ...link, url: server.base + '/team/paper.git', server };
  const { host, props, click } = await setup({
    workspace,
    git,
    link: custom,
    token: '',
    canPull: true,
    snapshot: undefined,
  });
  await click('Connect GitLab');
  expect(host.querySelector('select')).toBeNull();
  await click('GitLab sign-in');
  expect(host.querySelector('a')?.href).toBe(server.base + '/-/user_settings/applications');
  expect(host.textContent).toContain('/oauth-callback.html');
  await click('Access token');
  changeValue(field(host, 'Access token'), 'temporary');
  await click('Use token');
  expect(props.onUpdate).toHaveBeenCalledWith(custom, 'temporary');
  await click('Forget token');
  expect(props.onUpdate).toHaveBeenLastCalledWith(custom, '');
});

it('resumes the connected server, scans only on request, and forgets the account on disconnect', async () => {
  const send = vi.spyOn(globalThis, 'fetch');
  vi.spyOn(storage, 'listCopies').mockResolvedValue([]);
  const onAccountChange = vi.fn();
  const base = 'https://git.example.test/prefix';
  const account = {
    host: { provider: 'gitlab' as const, base },
    credential: 'grant',
    username: 'test',
    page: 1,
    more: false,
    projects: ['a', 'b', 'c', 'd'].map((project, i) => ({
      provider: 'gitlab' as const,
      project: 'user/' + project,
      base,
      activity: i + 1,
    })),
  };
  const scan = vi.spyOn(Provider.prototype, 'writingFiles').mockImplementation(async function (this: Provider) {
    if (this.remote.project === 'user/c') throw new Error('inaccessible');
    return {
      matches:
        this.remote.project === 'user/a' ? ['docs/paper.md'] : this.remote.project === 'user/b' ? ['chapter.qmd'] : [],
      partial: false,
    };
  });
  const { host } = mountUi(
    createElement(RemoteDialog, {
      account,
      onAccountChange,
      onOpen: vi.fn(),
      onUpdate: vi.fn(),
      onClose: vi.fn(),
      onRefresh: vi.fn(),
    }),
  );
  await act(async () => {});
  const names = () =>
    [...host.querySelectorAll('.remote-repos button')].map((button) => button.getAttribute('aria-label'));
  expect(field(host, 'GitLab server URL').value).toBe(base);
  expect(names()).toEqual(['user/d', 'user/c', 'user/b', 'user/a']);
  expect(scan).not.toHaveBeenCalled();
  changeValue(field(host, 'Sort by'), 'papers');
  await act(async () => {});
  expect(scan).toHaveBeenCalledTimes(4);
  expect(names()).toEqual(['user/a', 'user/b', 'user/d', 'user/c']);
  expect(host.textContent).toContain('Scan unavailable');
  changeValue(field(host, 'Your repositories'), 'paper.md');
  expect(names()).toEqual(['user/a']);
  await act(async () => button(host, 'GitLab').click());
  expect(host.textContent).not.toContain('@test');
  await act(async () => button(host, 'Custom server').click());
  await act(async () => button(host, 'Disconnect').click());
  expect(onAccountChange).toHaveBeenLastCalledWith(undefined);
  expect(host.textContent).not.toContain('@test');
  expect(send).not.toHaveBeenCalled();
});

it.each(['GitHub', 'GitLab'])(
  'creates a personal %s repository on its default branch and opens it',
  async (provider) => {
    const hub = provider === 'GitHub';
    const root = hub ? 'https://api.github.com' : 'https://git.example.test/code/api/v4';
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ login: 'user', username: 'user' }))
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(
        Response.json(
          { full_name: 'user/example', path_with_namespace: 'user/example', default_branch: 'trunk' },
          { status: 201 },
        ),
      )
      .mockResolvedValueOnce(Response.json({}, { status: 201 }));
    const load = vi.spyOn(storage, 'importBranch').mockResolvedValue(handle);
    const { host, props, click } = await setup();
    await click(hub ? 'GitHub' : 'Custom server');
    if (!hub) {
      await click('Browse server');
      changeValue(field(host, 'GitLab server URL'), 'https://git.example.test/code');
    }
    changeValue(field(host, 'Access token'), 'grant');
    await click('Browse repositories');
    await click('New repository');
    expect(field(host, 'Visibility').value).toBe('private');
    changeValue(field(host, 'Repository name'), '../repo');
    expect(button(host, 'Create private repository').disabled).toBe(true);
    changeValue(field(host, 'Repository name'), 'example');
    if (!hub) changeValue(field(host, 'Visibility'), 'public');
    expect(fetch).toHaveBeenCalledTimes(2);
    await click(hub ? 'Create private repository' : 'Create public repository');
    const [create, starter] = fetch.mock.calls.slice(2);
    expect(String(create![0])).toBe(root + (hub ? '/user/repos' : '/projects'));
    expect(create![1]?.method).toBe('POST');
    expect(JSON.parse(String(create![1]?.body))).toEqual(
      hub
        ? { name: 'example', private: true, auto_init: true }
        : { name: 'example', path: 'example', visibility: 'public', initialize_with_readme: true },
    );
    expect(String(starter![0])).toBe(
      root + (hub ? '/repos/user/example/contents/paper.qmd' : '/projects/user%2Fexample/repository/files/paper.qmd'),
    );
    expect(starter![1]?.method).toBe(hub ? 'PUT' : 'POST');
    const body = JSON.parse(String(starter![1]?.body));
    expect(body.branch).toBe('trunk');
    expect(hub ? atob(body.content) : body.content).toContain('## Introduction');
    expect(load.mock.calls[0]?.[1]).toBe('trunk');
    expect(props.onOpen).toHaveBeenCalledWith(handle, 'grant');
  },
);

it('keeps the created repository in the list after a failed starter commit and never retries the write', async () => {
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ login: 'user' }))
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(Response.json({ full_name: 'user/example', default_branch: 'main' }))
    .mockResolvedValueOnce(Response.json({ message: 'denied' }, { status: 403 }));
  const { host, props, click } = await setup();
  await click('GitHub');
  changeValue(field(host, 'Access token'), 'grant');
  await click('Browse repositories');
  await click('New repository');
  changeValue(field(host, 'Repository name'), 'example');
  await click('Create private repository');
  expect(host.querySelector('[role=alert]')?.textContent).toContain('repository was created');
  expect(button(host, 'user/example')).toBeTruthy();
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(props.onOpen).not.toHaveBeenCalled();
});

it('keeps the logo buttons available and isolates the direct URL from account tokens', async () => {
  const { host, click } = await setup();
  for (const name of ['GitHub', 'GitLab']) {
    const logo = button(host, name);
    expect(logo.title).toBe(name);
    expect(logo.textContent).toBe('');
    expect(logo.querySelector('svg')).toBeTruthy();
    await click(name);
    expect(logo.getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('input[type=url]')).toBeNull();
    expect(field(host, 'Access token').value).toBe('');
    changeValue(field(host, 'Access token'), 'account-only');
  }
  await click('Custom server');
  expect(field(host, 'Access token').value).toBe('');
  changeValue(field(host, 'Repository URL'), 'https://gitlab.example.edu/git/research/paper');
  changeValue(field(host, 'Self-hosted provider'), 'gitlab');
  changeValue(field(host, 'Server base URL'), 'https://gitlab.example.edu/git');
  changeValue(field(host, 'Access token'), 'url-only');
  await click('Browse server');
  changeValue(field(host, 'GitLab server URL'), 'https://gitlab.example.edu/git');
  expect(field(host, 'Access token').value).toBe('');
  await click('Repository URL');
  expect(field(host, 'Access token').value).toBe('');
  expect(host.textContent).not.toContain('Back');
});

it('cancels stale branch lookups when switching repositories or providers', async () => {
  vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ login: 'example' }))
    .mockResolvedValueOnce(Response.json([{ full_name: 'example/one' }, { full_name: 'example/two' }]));
  const pending: Array<{ signal: AbortSignal; finish(): void }> = [];
  vi.spyOn(Provider.prototype, 'branches').mockImplementation(function (this: Provider) {
    return new Promise((resolve) => {
      pending.push({
        signal: this.signal,
        finish: () => resolve({ branches: [this.remote.project], defaultBranch: this.remote.project }),
      });
    });
  });
  const { host, click } = await setup();
  await click('GitHub');
  changeValue(field(host, 'Access token'), 'first-account');
  await click('Browse repositories');
  await click('example/one');
  await click('example/two');
  expect(pending[0]!.signal.aborted).toBe(true);
  await act(async () => pending[0]!.finish());
  expect(host.textContent).toContain('Finding branches');
  await act(async () => pending[1]!.finish());
  expect(field(host, 'Branch').value).toBe('example/two');
  await click('example/one');
  await click('GitLab');
  expect(pending[2]!.signal.aborted).toBe(true);
  await act(async () => pending[2]!.finish());
  expect(host.textContent).not.toContain('example/one');
  expect(host.textContent).not.toContain('Open browser copy');
  expect(field(host, 'Access token').value).toBe('');
  await click('GitHub');
  expect(button(host, 'example/one').getAttribute('aria-pressed')).toBe('false');
});

it('keeps the custom server form separate from an already selected repository', async () => {
  vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ username: 'example' }))
    .mockResolvedValueOnce(Response.json([{ path_with_namespace: 'example/one' }]));
  vi.spyOn(Provider.prototype, 'branches').mockResolvedValue({ branches: ['main'], defaultBranch: 'main' });
  const { host, click } = await setup();
  await click('Custom server');
  await click('Browse server');
  changeValue(field(host, 'GitLab server URL'), 'https://research.example.org');
  changeValue(field(host, 'Access token'), 'research-only');
  await click('Browse repositories');
  await click('example/one');
  expect(field(host, 'Branch').value).toBe('main');
  changeValue(field(host, 'GitLab server URL'), 'https://other.example.org');
  expect(host.textContent).not.toContain('Open browser copy');
  expect(field(host, 'Access token').value).toBe('');
  await click('Saved copies');
  await click('Custom server');
  expect(field(host, 'GitLab server URL').value).toBe('https://research.example.org');
  expect(host.textContent).toContain('@example');
  await click('Repository URL');
  expect(field(host, 'Access token').value).toBe('');
});

it('only offers Saved copies when a browser repository exists', async () => {
  const { host, click } = await setup(undefined, false);
  await click('GitHub');
  expect(host.querySelector('[aria-label="Saved copies"]')).toBeNull();
  await click('Custom server');
  expect(host.querySelector('[aria-label="Saved copies"]')).toBeNull();
});
