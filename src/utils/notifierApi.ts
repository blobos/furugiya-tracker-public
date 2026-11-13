/**
 * The Notifier panel's HTTP client (TASKS.md §T19).
 *
 * Split out from `utils/notifier.ts` for one concrete reason: `apiUrl()` reads
 * `import.meta.env` (see `utils/apiBase.ts`), which only exists inside a Vite build, while
 * everything in `utils/notifier.ts` has to stay importable by `npx tsx` so `npm run
 * test:utils` can pin it with no bundler. Keeping the fetch calls here is what lets the
 * rest of the notifier logic be tested offline.
 */
import { NotifierRule, NotifierSettingsPayload, NotifierTestResult } from '../types';
import { apiUrl } from './apiBase';
import { BrandCatalogueRow } from './brandPicker';
import {
  NotifierDraft,
  TestRequest,
  rulesPayloadFromRules,
  settingsPayloadFromDraft,
} from './notifier';

/* ---------------------------------------------------------------------------
 * HTTP — the one place the panel talks to the backend
 *
 * `apiUrl()` is reused, not re-implemented: it is what makes a relative call work in the
 * Docker build (same origin) and an absolute one work under `npm run dev` (§T11).
 * -------------------------------------------------------------------------*/

export interface ApiAnswer<T> {
  /** Parsed body, or `null` when the response had none / was not JSON. */
  data: T | null;
  /** The status of *our* API call (not the provider's). `null` on a transport failure. */
  status: number | null;
  /** Backend unreachable (DNS, refused, CORS): the call never got an HTTP answer. */
  networkError: string;
}

const call = async <T>(
  path: string,
  init?: { method?: string; body?: unknown; signal?: AbortSignal }
): Promise<ApiAnswer<T>> => {
  try {
    const response = await fetch(apiUrl(path), {
      method: init?.method ?? 'GET',
      headers: init?.body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: init?.body === undefined ? undefined : JSON.stringify(init.body),
      signal: init?.signal,
    });
    let data: T | null = null;
    try {
      data = (await response.json()) as T;
    } catch {
      data = null; // 204 / empty body: the status is the whole answer
    }
    return { data, status: response.status, networkError: '' };
  } catch (err) {
    return {
      data: null,
      status: null,
      networkError: err instanceof Error ? err.message : 'request failed',
    };
  }
};

export const notifierApi = {
  /** `GET /api/notifier/settings` — masked credentials only, never a secret. */
  getSettings: (signal?: AbortSignal) =>
    call<NotifierSettingsPayload>('/api/notifier/settings', { signal }),

  /** `POST /api/notifier/settings` — typed secrets only; the mask is never sent back. */
  saveSettings: (draft: NotifierDraft) =>
    call<NotifierSettingsPayload>('/api/notifier/settings', {
      method: 'POST',
      body: settingsPayloadFromDraft(draft),
    }),

  /** `POST /api/notifier/test` — a real message to a real (possibly unsaved) target. */
  testChannel: (body: TestRequest) =>
    call<NotifierTestResult>('/api/notifier/test', { method: 'POST', body }),

  /**
   * `GET /api/brands` (§T55) — the brand picker's source.
   *
   * `active_only=false` on purpose: the catalogue's inactive brands are still brands a rule
   * may legitimately reference, and hiding one would make its checkbox (and the tick on it)
   * disappear between refresh cycles. The picker keeps every row and sorts them itself.
   */
  getBrands: (signal?: AbortSignal) =>
    call<BrandCatalogueRow[]>('/api/brands?active_only=false', { signal }),

  /** `GET /api/notifier/rules` (§T18; 404 while that card is unmerged). */
  getRules: (signal?: AbortSignal) => call<unknown>('/api/notifier/rules', { signal }),

  /**
   * `POST /api/notifier/rules` — the whole matrix as one document.
   *
   * §T48: an **empty** document clears every rule, so the API answers 409 unless the body
   * carries `confirm_clear: true`. `confirmClear` is that flag: the panel only passes it
   * after asking the user, so an accidental Save on an empty matrix is a refusal to render
   * rather than a wipe. A non-empty document is unaffected.
   */
  saveRules: (rules: NotifierRule[], confirmClear = false) =>
    call<unknown>('/api/notifier/rules', {
      method: 'POST',
      body: rulesPayloadFromRules(rules, confirmClear),
    }),

  /** `GET /api/notifier/log?limit=…` (§T18). */
  getLog: (limit = 50, signal?: AbortSignal) =>
    call<unknown>(`/api/notifier/log?limit=${encodeURIComponent(String(limit))}`, { signal }),
};
