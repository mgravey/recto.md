import { Github, Gitlab, Server } from 'lucide-react';
import type { Service } from '../remote/server.js';

export type RepositoryEntry = Service | 'custom';

export function RepositoryProviders({
  onChoose,
  disabled,
  home = false,
}: {
  onChoose(entry: RepositoryEntry): void;
  disabled?: boolean;
  home?: boolean;
}) {
  const buttonClass = home ? 'try-example' : 'remote-action';
  return (
    <div
      className={home ? 'welcome-providers' : 'remote-services remote-providers'}
      role="group"
      aria-label="Connect to a repository"
    >
      <button className={buttonClass} disabled={disabled} onClick={() => onChoose('github')}>
        <Github size={16} /> GitHub
      </button>
      <button className={buttonClass} disabled={disabled} onClick={() => onChoose('gitlab')}>
        <Gitlab size={16} /> GitLab
      </button>
      <button className={buttonClass} disabled={disabled} onClick={() => onChoose('custom')}>
        <Server size={16} /> Custom server
      </button>
    </div>
  );
}
