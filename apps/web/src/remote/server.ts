import { RectoError } from '@recto/core';

export const names = { github: 'GitHub', gitlab: 'GitLab' } as const;
export type Service = keyof typeof names;
export interface Server {
  provider: Service;
  base: string;
}
export interface Remote {
  provider: Service;
  project: string;
  /** Absent on the two public services, including browser copies made before self-hosted support. */
  base?: string;
}

export const publicServers = { github: 'https://github.com', gitlab: 'https://gitlab.com' };
const segment = /^[A-Za-z0-9_.][A-Za-z0-9_.-]*$/;

function invalid(message: string): never {
  throw new RectoError('NOT_SUPPORTED', message);
}

function httpsUrl(value: string) {
  const input = value.trim();
  if (!/^https:\/\//i.test(input) || /[\\?#\s%]/.test(input) || /\/{1,2}\.{1,2}(?:\/|$)/.test(input))
    invalid('Use an HTTPS address without a query, fragment or credentials.');
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    invalid('Enter a valid HTTPS address.');
  }
  if (url.username || url.password) invalid('Remove the credentials from the URL.');
  if (url.hostname === 'www.github.com' || url.hostname === 'www.gitlab.com') url.hostname = url.hostname.slice(4);
  return url;
}

/** Never infer the service for a private host. GitLab can be mounted under a URL prefix. */
export function server(provider: Service, value = publicServers[provider]): Server {
  if (provider !== 'github' && provider !== 'gitlab') invalid('Choose GitHub or GitLab.');
  const url = httpsUrl(value);
  const prefix = url.pathname.replace(/\/$/, '');
  if (
    prefix &&
    (provider === 'github' ||
      !prefix
        .slice(1)
        .split('/')
        .every((part) => segment.test(part)))
  )
    invalid('Use the server URL, without a project path.');
  if (
    ['github.com', 'gitlab.com', 'api.github.com'].includes(url.hostname) &&
    url.origin + prefix !== publicServers[provider]
  )
    invalid('Choose the matching provider and use its base HTTPS address.');
  return { provider, base: url.origin + prefix };
}

export function serverFor(remote: Remote): Server {
  return server(remote.provider, remote.base);
}

export function apiRoot({ provider, base }: Server) {
  if (provider === 'gitlab') return base + '/api/v4';
  return base === publicServers.github ? 'https://api.github.com' : base + '/api/v3';
}

export function projectRemote(host: Server, project: string): Remote {
  const { provider, base } = server(host.provider, host.base);
  const parts = project.split('/');
  if (
    (provider === 'github' ? parts.length !== 2 : parts.length < 2) ||
    !parts.every((part) => segment.test(part) && part !== '.' && part !== '..' && !part.endsWith('.git'))
  )
    invalid(`Use a ${names[provider]} repository URL like ${base}/owner/project.`);
  return { provider, project, ...(base === publicServers[provider] ? {} : { base }) };
}

export function parseRemote(value: string, selected?: Server): Remote {
  const url = httpsUrl(value);
  const host = selected
    ? server(selected.provider, selected.base)
    : url.origin === publicServers.github
      ? server('github')
      : url.origin === publicServers.gitlab
        ? server('gitlab')
        : invalid(
            'For a self-hosted HTTPS repository choose GitLab or GitHub Enterprise and enter the server address.',
          );
  if (!url.href.startsWith(host.base + '/')) invalid(`Use a repository on ${host.base}.`);
  return projectRemote(
    host,
    url.href
      .slice(host.base.length + 1)
      .replace(/\/$/, '')
      .replace(/\.git$/, ''),
  );
}

export function remoteUrl(remote: Remote): string {
  const host = serverFor(remote);
  return host.base + '/' + projectRemote(host, remote.project).project + '.git';
}

export function apiBase(remote: Remote) {
  const host = serverFor(remote);
  const { project } = projectRemote(host, remote.project);
  return (
    apiRoot(host) + (host.provider === 'github' ? '/repos/' + project : '/projects/' + encodeURIComponent(project))
  );
}
