import './instrument';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import * as Sentry from '@sentry/react';
import './index.css';
import App from './App.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';

const hasSentry = Boolean(import.meta.env.VITE_SENTRY_DSN);

if (import.meta.env.PROD && typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  const hadController = Boolean(navigator.serviceWorker.controller);
  let shownReload = false;
  const showUpdateToast = () => {
    if (shownReload || !document.body) return;
    shownReload = true;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = 'UPDATE READY \u2022 RELOAD';
    btn.style.cssText = 'position:fixed;bottom:16px;right:16px;z-index:9999;background:#0f172a;color:#facc15;border:3px solid #facc15;padding:10px 14px;font-family:var(--font-pixel,monospace);font-size:10px;cursor:pointer;box-shadow:0 4px 0 #000';
    btn.onclick = () => window.location.reload();
    document.body.appendChild(btn);
  };
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController) showUpdateToast();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      navigator.serviceWorker.getRegistration().then((reg) => reg?.update()).catch(() => {});
    }
  });
}

createRoot(
  document.getElementById('root'),
  hasSentry
    ? {
        onUncaughtError: Sentry.reactErrorHandler(),
        onCaughtError: Sentry.reactErrorHandler(),
        onRecoverableError: Sentry.reactErrorHandler(),
      }
    : undefined
).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>
);