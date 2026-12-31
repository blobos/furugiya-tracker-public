/**
 * The Options page's HTTP client (TASKS.md §T66).
 *
 * Split out from `utils/retentionSettings.ts` for the same reason §T19 split
 * `notifierApi.ts` from `notifier.ts`: `apiUrl()` reads `import.meta.env`, which only
 * exists inside a Vite build, while everything in `retentionSettings.ts` has to stay
 * importable by `npx tsx` so `npm run check` can pin it with no bundler.
 *
 * Four calls, the same four the backend serves as a sibling of
 * `/api/notifier/settings`:
 *
 *   GET  /api/settings                      -> every retention field + its env default
 *   POST /api/settings                      -> save; `null` hands the field back to `.env`
 *   POST /api/settings/retention/dry-run    -> counts a prune WOULD remove (no delete)
 *   POST /api/settings/retention/prune      -> counts it DID remove
 */
// §T194: every call goes through `apiFetch()` — the ONE place a 401 is noticed. `apiUrl()` still
// builds the URL (`apiFetch(path)` === `fetch(apiUrl(path))` plus the 401 listener).
import { apiFetch } from './apiFetch';
import type { RetentionPreview, SettingsPayload } from './retentionSettings';
import type { ScanSettings } from './scanSettings';

export interface SettingsAnswer<T> {
  /** Parsed body, or `null` when the response had none / was not JSON. */
  data: T | null;
  /** The status of *our* API call. `null` on a transport failure. */
  status: number | null;
  /** The backend's `error` string when it answered 4xx/5xx, else `''`. */
  error: string;
  /** Backend unreachable (DNS, refused, CORS): the call never got an HTTP answer. */
  networkError: string;
}

const call = async <T>(path: string, init?: { method?: string; body?: unknown }): Promise<SettingsAnswer<T>> => {
  try {
    const response = await apiFetch(path, {
      method: init?.method ?? 'GET',
      headers: init?.body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    });
    let data: T | null = null;
    try {
      data = (await response.json()) as T;
    } catch {
      data = null; // 204 / empty body: the status is the whole answer
    }
    const error =
      !response.ok && data && typeof data === 'object' && 'error' in data
        ? String((data as { error: unknown }).error)
        : response.ok
          ? ''
          : `HTTP ${response.status}`;
    return { data, status: response.status, error, networkError: '' };
  } catch (err) {
    return {
      data: null,
      status: null,
      error: '',
      networkError: err instanceof Error ? err.message : 'request failed',
    };
  }
};

/** Every retention field, with its env default, `overridden` flag and `live` flag. */
export const getSettings = () => call<SettingsPayload>('/api/settings');

/**
 * Save `{field: value}`.
 *
 * Only changed fields go in the body (see `pendingPayload`), and a cleared field is sent
 * as `null` — which is the backend's "revert to `.env`". The answer is the whole `GET`
 * shape, so the page re-renders from the save rather than from a local guess.
 */
export const saveSettings = (values: Record<string, number | boolean | null>) =>
  call<SettingsPayload>('/api/settings', { method: 'POST', body: values });

/** What a prune would delete for `values` — **nothing is deleted**. */
export const previewRetention = (values: Record<string, number | boolean | null> = {}) =>
  call<RetentionPreview>('/api/settings/retention/dry-run', { method: 'POST', body: values });

/** Prune now: `{before, removed}` — what was predicted, and what was taken. */
export const pruneRetention = (values: Record<string, number | boolean | null> = {}) =>
  call<{ before: RetentionPreview; removed: Record<string, number>; dry_run: boolean }>(
    '/api/settings/retention/prune',
    { method: 'POST', body: values }
  );

/**
 * The daemon's cadence (TASKS.md §T78) rides on the same two routes.
 *
 * There is no `/api/settings/scan` on purpose: one `GET /api/settings` answers both
 * namespaces (`fields` for retention, `scan` for the schedule), so the two cards cannot
 * read different answers, and one `POST` writes either because the backend validates the
 * whole body before writing any of it. These two helpers exist only so the Scan card
 * does not have to know that — and so its typing names its own namespace.
 */
export const getScanSettings = () => call<{ scan: ScanSettings }>('/api/settings');

/** Save `{scan_field: value}`; `null` hands the field back to `.env`. */
export const saveScanSettings = (values: Record<string, number | null>) =>
  call<{ scan: ScanSettings }>('/api/settings', { method: 'POST', body: values });