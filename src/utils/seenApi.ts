/**
 * The seen set's HTTP client (TASKS.md §T96).
 *
 * Split out from `utils/seenState.ts` for the same reason §T19 split `notifierApi.ts` from
 * `notifier.ts`: `apiUrl()` reads `import.meta.env`, which only exists inside a Vite build, while
 * `seenState.ts` has to stay importable by `npx tsx` so the `check` gate can pin its rules with
 * no bundler and no DOM.
 *
 * Six calls, all on the routes `python_app/app.py` serves:
 *
 *   GET    /api/items/viewed              -> {viewed_keys}      the whole seen set
 *   POST   /api/items/{item_key}/view     -> mark one            (idempotent)
 *   POST   /api/items/{item_key}/unview   -> unmark one          (idempotent)
 *   POST   /api/items/viewed              -> mark many           one request for Mark-all-seen
 *   DELETE /api/items/viewed              -> forget everything   "Clear Seen"
 *   POST   /api/items/viewed/migrate      -> the one-shot browser migration
 *
 * `toggle-view` is deliberately **not** wrapped: §T96 replaced it with the explicit pair, because
 * a toggle is a request whose meaning depends on what the server last heard and the client's
 * optimistic state can disagree with that. The route is left in place for any older client.
 *
 * Every helper answers the `ApiAnswer` shape rather than throwing: a failed read and an empty
 * read are different facts, and `withSeenSet()` (§T22) needs to tell them apart.
 */
// §T194: every call goes through `apiFetch()` — the ONE place a 401 is noticed and turned into
// "go back to the sign-in screen". `apiUrl()` is still the URL choke point; `apiFetch()` wraps it
// (`apiFetch(path)` === `fetch(apiUrl(path))` plus the 401 listener). No other behaviour changes:
// the response is passed back untouched, so the existing status/body handling below is unchanged.
import { apiFetch } from './apiFetch';
import type { ViewedPayload } from './seenState';

export interface SeenAnswer<T> {
  /** Parsed body, or `null` when the response had none / was not JSON. */
  data: T | null;
  /** The status of *our* API call. `null` on a transport failure. */
  status: number | null;
  /** Backend unreachable (DNS, refused, CORS): the call never got an HTTP answer. */
  networkError: string;
}

const call = async <T>(
  path: string,
  init?: { method?: string; body?: unknown }
): Promise<SeenAnswer<T>> => {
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
    return { data, status: response.status, networkError: '' };
  } catch (err) {
    return {
      data: null,
      status: null,
      networkError: err instanceof Error ? err.message : 'request failed',
    };
  }
};

/** The whole seen set — the read that makes a second browser show the same flags. */
export const getViewedItems = () => call<ViewedPayload>('/api/items/viewed');

/**
 * Mark one item seen. **Idempotent** on the server (`INSERT OR IGNORE`, and `item_key` is
 * UNIQUE), so a retry after a timeout cannot double-write.
 *
 * The key travels in the path. A Mercari key is `mercari:<id>` and `:` is a legal path segment,
 * so `encodeURIComponent` (which leaves `:` alone) is all that is needed — §T82's watchlist rule.
 */
export const markItemViewed = (itemKey: string) =>
  call<{ status: string; item_key: string; viewed: boolean }>(
    `/api/items/${encodeURIComponent(itemKey)}/view`,
    { method: 'POST' }
  );

/** Forget one item's flag — the explicit counterpart of `markItemViewed()`. */
export const unmarkItemViewed = (itemKey: string) =>
  call<{ status: string; item_key: string; viewed: boolean; removed: boolean }>(
    `/api/items/${encodeURIComponent(itemKey)}/unview`,
    { method: 'POST' }
  );

/**
 * Mark many items seen in **one** request — Mark-all-seen's write.
 *
 * The answer carries `viewed_keys` (the whole set afterwards), so the caller renders the
 * server's answer rather than its own optimistic guess: 600 individual requests would have been
 * 600 chances to disagree with the truth.
 */
export const markItemsViewed = (itemKeys: string[]) =>
  call<{
    status: string;
    marked: number;
    already: number;
    marked_keys: string[];
    already_keys: string[];
    viewed_keys: string[];
  }>('/api/items/viewed', { method: 'POST', body: { item_keys: itemKeys } });

/** Forget the whole seen history — the server half of the "Clear Seen" wording (§T93). */
export const clearViewedItems = () =>
  call<{ status: string; removed: number; viewed_keys: string[] }>('/api/items/viewed', {
    method: 'DELETE',
  });

/**
 * The one-shot migration of `localStorage['fi_seen_items']`.
 *
 * `clear_local_key` in the answer is the server's verdict on whether **every** write landed, and
 * it is the only condition under which the client deletes the old key (§T22's versioned-cache
 * rule, §T82's precedent). A failure keeps the key and the next load retries.
 */
export const migrateViewedItems = (body: { ids: string[]; mapped: Record<string, string> }) =>
  call<{
    migrated: number;
    migrated_keys: string[];
    already: string[];
    unmapped: string[];
    clear_local_key: boolean;
    error: string;
    server_items: number;
  }>('/api/items/viewed/migrate', { method: 'POST', body });