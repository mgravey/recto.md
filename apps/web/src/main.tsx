import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { PaneErrorBoundary } from './components/PaneErrorBoundary.js';
import { registerServiceWorker } from './offline.js';
import './editor-styles.js';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PaneErrorBoundary label="Recto">
      <App />
    </PaneErrorBoundary>
  </StrictMode>,
);

if (import.meta.env.PROD) void registerServiceWorker();
