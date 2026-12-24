import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PaneErrorBoundary } from '../components/PaneErrorBoundary.js';
import '@fontsource/manrope/400.css';
import '@fontsource/manrope/600.css';
import '@fontsource/source-serif-4/400.css';
import '@fontsource/source-serif-4/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import '../styles.css';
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
