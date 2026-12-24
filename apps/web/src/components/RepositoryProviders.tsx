import { FolderOpen, Github, Gitlab, Server } from 'lucide-react';
import type { Service } from '../remote/server.js';

export type RepositoryEntry = Service | 'custom' | 'saved';

const entries = [
  { id: 'github', label: 'GitHub', icon: Github },
  { id: 'gitlab', label: 'GitLab', icon: Gitlab },
  { id: 'custom', label: 'Custom server', icon: Server },
  { id: 'saved', label: 'Saved copies', icon: FolderOpen },
] as const;

export function RepositoryProviders({
  onChoose,
  selected,
  disabled,
  home = false,
  hasCopies = false,
}: {
  onChoose(entry: RepositoryEntry): void;
  selected?: RepositoryEntry | undefined;
  disabled?: boolean;
  home?: boolean;
  hasCopies?: boolean;
}) {
  return (
    <div
      className={home ? 'welcome-providers' : 'remote-services remote-providers'}
      role="group"
      aria-label="Connect to a repository"
    >
      {entries.map(({ id, icon: Icon, label }) => {
        if (id === 'saved' && !hasCopies) return null;
        const logo = id === 'github' || id === 'gitlab';
        return (
          <button
            key={id}
            className={home ? 'try-example' : 'remote-action'}
            disabled={disabled}
            aria-label={label}
            title={logo ? label : undefined}
            aria-pressed={home ? undefined : selected === id}
            onClick={() => onChoose(id)}
          >
            <Icon size={logo ? 21 : 16} aria-hidden="true" />
            {!logo && label}
          </button>
        );
      })}
    </div>
  );
}
