import { AgentGuideLink } from './AgentGuideLink.js';
import { BrandMark } from './BrandMark.js';

// Browser support for the File System Access directory picker is tracked in AGENTS.md ("Browser support").
// Re-check it when changing this screen: if Firefox or Safari ship `showDirectoryPicker`, they work without changes here.

export type UnsupportedReason = 'insecure-context' | 'no-directory-picker';

/** The picker's presence is what matters; when it is missing, an insecure context is the likelier explanation. */
export function unsupportedReason(environment: {
  readonly isSecureContext: boolean;
  readonly showDirectoryPicker?: unknown;
}): UnsupportedReason | undefined {
  if ('showDirectoryPicker' in environment) return undefined;
  return environment.isSecureContext ? 'no-directory-picker' : 'insecure-context';
}

export function UnsupportedBrowser({ reason, onExample }: { reason: UnsupportedReason; onExample?(): void }) {
  return (
    <main className="unsupported-browser">
      <BrandMark className="welcome-symbol" motion="intro" />
      {reason === 'insecure-context' ? (
        <>
          <h1>Recto needs a secure connection</h1>
          <p>
            Browsers only allow folder access on pages served over HTTPS or from localhost. Open Recto from its HTTPS
            address instead.
          </p>
        </>
      ) : (
        <>
          <h1>Try Recto without opening a folder</h1>
          <p>
            Edit a sample paper, review suggestions and export a copy here. To work with your own folder, open Recto in
            desktop Google Chrome, Microsoft Edge, Opera, Vivaldi or Arc.
          </p>
          {onExample && (
            <button className="primary" onClick={onExample}>
              Try an example
            </button>
          )}
          <p className="unsupported-detail">
            Firefox and Safari do not offer folder access yet. In Brave it is turned off by default. Enable{' '}
            <code>brave://flags/#file-system-access-api</code> to open a folder.
          </p>
        </>
      )}
      <AgentGuideLink />
    </main>
  );
}
