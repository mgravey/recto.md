import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PaneErrorBoundary } from '../components/PaneErrorBoundary.js';
import { registerServiceWorker } from '../offline.js';
import '../editor-styles.js';
import Collaboration from './Collaboration.js';

function takeInvitation() {
  const fragment = location.hash;
  history.replaceState(null, '', location.pathname);
  return fragment;
}

// Pasting a new link into an existing guest tab may navigate only the fragment.
// Never replace a live draft with an incoming invitation.
function Guest() {
  const [invitation, setInvitation] = useState(takeInvitation);
  const [generation, setGeneration] = useState(0);
  const active = useRef(false);
  useEffect(() => {
    const accept = () => {
      const next = takeInvitation();
      if (!next || active.current) return;
      setInvitation(next);
      setGeneration((n) => n + 1);
    };
    window.addEventListener('hashchange', accept);
    return () => window.removeEventListener('hashchange', accept);
  }, []);
  return (
    <Collaboration
      key={generation}
      invitation={invitation}
      onPaired={() => {
        active.current = true;
        setInvitation('');
      }}
      onClose={() => {
        active.current = false;
      }}
    />
  );
}

// A dedicated entry keeps guest sessions independent of folder restore, Git accounts and agent tools.
createRoot(document.getElementById('root')!).render(
  <PaneErrorBoundary label="Shared document">
    <Guest />
  </PaneErrorBoundary>,
);

// Guests may never have opened the main editor. Cache the same local export
// assets on first use and make their recovery screen available offline.
if (import.meta.env.PROD) void registerServiceWorker();
