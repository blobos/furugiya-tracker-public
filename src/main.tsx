import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
// §T84: a render error anywhere under <App /> used to unmount the whole tree and leave a white
// page (measured 2026-11-20: #root went from 2,221 chars to 0). The boundary is the recovery
// surface; the sanitiser in src/utils/scanRequest.ts is what stops the specific throw.
import {ErrorBoundary} from './components/ErrorBoundary.tsx';
import {migrateStorageKeys} from './utils/storageMigration.ts';
import {applyTheme, readTheme} from './utils/theme.ts';
import './index.css';

// §T148: move every stored preference from the old storage prefix to the new one — **above**
// `createRoot`, so no component can read an empty key while the copy is in flight (a `useEffect`
// would render the app with defaults first). The copy itself is copy-verify-delete inside
// `utils/storageMigration.ts`; this wrapper is belt and braces: a migration that throws on boot
// must not white-screen the app, so on any failure every key is left as-is and the app runs with
// the old keys still present (the read-both fallback then serves them).
try {
  if (typeof window !== 'undefined' && window.localStorage) {
    migrateStorageKeys(window.localStorage);
    applyTheme(readTheme(window.localStorage));
  }
} catch {
  // §T148: leave every key exactly as it was; the app boots on the old prefix still present.
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary label="The listings app">
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
