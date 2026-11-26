import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
// §T84: a render error anywhere under <App /> used to unmount the whole tree and leave a white
// page (measured 2026-11-20: #root went from 2,221 chars to 0). The boundary is the recovery
// surface; the sanitiser in src/utils/scanRequest.ts is what stops the specific throw.
import {ErrorBoundary} from './components/ErrorBoundary.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary label="The listings app">
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
