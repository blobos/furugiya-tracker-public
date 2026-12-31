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
// §T194: every call goes through `apiFetch()` — the ONE place a 401 is noticed. `apiUrl()` still
// builds the URL (`apiFetch(path)` === `fetch(apiUrl(path))` plus the 401 listener), and the
// response is returned untouched, so the panel's own status handling below is unchanged.
import { apiFetch } from './apiFetch';
import { BrandCatalogueRow } from './brandPicker';
// §T86: the feed's brand dropdown reads `GET /api/brands`, so the client's type for that route
// lives with the dropdown's rules rather than being restated here.
import { BrandDropdownRow } from './brandDropdown';
import { BrandPreview, BrandRow, BrandScanStart, BrandUpdate, DeleteImpact } from './brandsPage';
// §T100: the stored-target row the brand page renders, from the module that classifies it.
import { PlatformTargetRow } from './brandPlatformRows';
// §T82: the saved-listings payload type lives with its own rules (`watchlist.ts`), the same
// way the brand dropdown's row type does — this client only moves it.
import type { WatchlistPayload } from './watchlist';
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
    const response = await apiFetch(path, {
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

  /* -------------------------------------------------------------------------
   * The brand catalogue as a table the user owns (§T73's API, §T74's page)
   *
   * These live here rather than in a second module for the reason this file's
   * header gives: `apiUrl()` reads `import.meta.env`, so anything that fetches
   * has to be separable from the pure logic. One `call()` helper, one base URL —
   * a second fetch helper is how two clients end up disagreeing about credentials,
   * error shapes or the dev/Docker base.
   * -----------------------------------------------------------------------*/

  /**
   * `GET /api/brands` (§T73) — the catalogue list, each row with both counts.
   *
   * `active_only=false` on purpose, matching `getBrands()` above: the Brands page
   * is a *management* surface, so a retired brand has to be visible and
   * deletable. Hiding it would make "remove this brand" impossible for exactly
   * the rows a user most wants gone.
   */
  listBrands: (signal?: AbortSignal) =>
    call<BrandRow[]>('/api/brands?active_only=false', { signal }),

  /**
   * `GET /api/brands` — the FEED's brand dropdown (TASKS.md §T86).
   *
   * Deliberately the default (`active_only=true`), unlike `listBrands()` above: the feed
   * offers what can be picked, and a retired brand is not one of them. It is a separate entry
   * rather than a parameter on `listBrands()` because the two have different questions — "what
   * can I manage" versus "what can I filter by" — and a single call with a flag would invite
   * one caller to get the other's answer.
   *
   * The same `call()` helper and the same base URL as everything in this file: a second fetch
   * client is how two clients end up disagreeing about error shapes.
   */
  listActiveBrands: (signal?: AbortSignal) =>
    call<BrandDropdownRow[]>('/api/brands', { signal }),

  /**
   * `GET /api/watchlist` (§T82) — the saved items, server-side and keyed by `item_key`.
   *
   * The one read the feed's star and the "Saved Watchlist" filter share. `ApiAnswer`'s
   * `status`/`networkError` are what let a caller apply §T22 (an empty successful answer is
   * authoritative; a failure is not) without inspecting the payload for truthiness.
   */
  getWatchlist: (signal?: AbortSignal) =>
    call<WatchlistPayload>('/api/watchlist', { signal }),

  /**
   * `POST /api/watchlist/{item_key}/toggle` — save / unsave in one round trip.
   *
   * The key travels in the path: a Mercari key is `mercari:<id>`, whose `:` is a legal path
   * segment, so it needs no encoding beyond `encodeURIComponent`'s (which leaves `:` alone).
   */
  toggleWatchlist: (itemKey: string) =>
    call<{ status: 'saved' | 'removed'; item_key: string; saved: boolean }>(
      `/api/watchlist/${encodeURIComponent(itemKey)}/toggle`,
      { method: 'POST' }
    ),

  /**
   * `POST /api/watchlist/{item_key}` (§T82) — save one item, idempotent.
   *
   * §T183 uses it as the **re-save** write: a removed watch (`is_active = 0`) is re-activated by
   * this route (its `ON CONFLICT` clause sets `is_active = 1` and clears `missed_checks`), which
   * is why the banner's "Save again" needs no new endpoint. It is deliberately NOT the toggle:
   * the toggle's answer depends on what the row currently is, and a re-save must mean "saved",
   * never "flipped".
   */
  addWatchlist: (itemKey: string) =>
    call<{ status: 'saved'; item_key: string; watch: unknown }>(
      `/api/watchlist/${encodeURIComponent(itemKey)}`,
      { method: 'POST' }
    ),

  /**
   * `DELETE /api/watchlist/{item_key}` (§T82) — forget a saved item for good (§T183's other
   * action). A row that was never saved answers 404, which the caller reports rather than hides.
   */
  deleteWatchlist: (itemKey: string) =>
    call<{ status: 'removed'; item_key: string }>(
      `/api/watchlist/${encodeURIComponent(itemKey)}`,
      { method: 'DELETE' }
    ),

  /**
   * `POST /api/watchlist/purge-removed` (§T183) — the burger menu's purge button.
   *
   * Deletes ONLY the removed saves past `WATCHLIST_REMOVED_RETENTION_DAYS` (90 days); an active
   * save is never in the predicate. `dryRun` is the confirm step's count and deletes nothing —
   * the same §T56/§T62 confirm-before-destroy shape the brand delete uses.
   */
  purgeRemovedWatchlist: (dryRun = false) =>
    call<{
      status: 'purged' | 'dry-run';
      removed: number;
      would_remove: number;
      retention_days: number;
    }>(
      `/api/watchlist/purge-removed${dryRun ? '?dry_run=true' : ''}`,
      { method: 'POST' }
    ),

  /**
   * `POST /api/watchlist/migrate` — move the old localStorage row ids to `item_key`s, once.
   *
   * The body is `{ids, mapped}`; the answer's `clear_local_key` is the server's verdict on
   * whether **every** write landed, which is the only condition under which the client
   * deletes the old key (§T22's versioned-cache rule).
   */
  migrateWatchlist: (body: { ids: string[]; mapped: Record<string, string> }) =>
    call<{
      migrated: number;
      migrated_keys: string[];
      already: string[];
      unmapped: string[];
      clear_local_key: boolean;
      error: string;
      server_items: number;
    }>('/api/watchlist/migrate', { method: 'POST', body }),

  /**
   * `POST /api/brands/preview` (§T74) — the per-platform URLs a draft WOULD write.
   *
   * Read-only. This is the route that lets the add form show the derived URL for
   * a brand that does not exist yet without re-implementing the derivation —
   * §T73's acceptance (c) is why that matters.
   */
  previewBrand: (body: Record<string, unknown>, signal?: AbortSignal) =>
    call<BrandPreview>('/api/brands/preview', { method: 'POST', body, signal }),

  /**
   * `POST /api/brands` (§T73) — create, derive and write the platform targets.
   *
   * `force` travels **in the body** and is read exactly as `api_create_brand()`
   * reads it, so the form has one code path for "save anyway" rather than two
   * spellings of the same intent (the route also accepts `?force=true`).
   *
   * A 400 here is not an exception: it carries `keyword_review` and `error`,
   * which is what the form renders inline. So the caller inspects `status`.
   */
  createBrand: (body: Record<string, unknown>) =>
    call<BrandPreview & { error?: string; id?: number }>('/api/brands', {
      method: 'POST',
      body,
    }),

  /**
   * `PATCH /api/brands/{id}` (§T73, driven by §T75's edit form) — edit in place.
   *
   * The answer names what moved: `fields` (old -> new, per text field) and `targets`
   * (`added` / `unchanged` / `removed` / `failed`, plus `rows`, one per platform). That is
   * the whole reason the edit form sends the *form's* fields rather than a diff — the API
   * compares old and new itself and reports the difference, so the summary cannot disagree
   * with what was written.
   *
   * Same body shape `createBrand()` sends, `overrides` included, and the same `call()`
   * helper: one client, one base URL, one error shape.
   */
  updateBrand: (id: number, body: Record<string, unknown>) =>
    call<BrandUpdate & { error?: string }>(
      `/api/brands/${encodeURIComponent(String(id))}`,
      { method: 'PATCH', body }
    ),

  /**
   * `POST /api/brands/{id}/scan` (§T85) — pull exactly this brand's targets, now.
   *
   * The answer is not an exception on any of the interesting statuses, deliberately: a
   * 409 `busy` ("a scan is already running") and a 409 `skipped` (nothing scannable) are
   * outcomes the row must render as words, and a 202 is a start — not a finish. So the
   * caller inspects `status`, exactly as `createBrand()`'s 400 does. The scan's result
   * arrives later on the brand row (`pull_state` / `pull_message`), which is why this
   * returns rather than waits.
   */
  scanBrand: (id: number, signal?: AbortSignal) =>
    call<BrandScanStart & { error?: string; status?: string; message?: string }>(
      `/api/brands/${encodeURIComponent(String(id))}/scan`,
      { method: 'POST', signal }
    ),

  /**
   * `POST /api/brands/{id}/scan?platform=<p>` (§T100) — pull exactly this brand on exactly
   * this platform.
   *
   * The same route and the same status codes as `scanBrand()`: 202 started, 409 `busy`
   * (refused, not queued), 409 `skipped` (parked platform, or no target on it) and 404. The
   * answers are returned rather than thrown so a row can render each as words, which is the
   * whole point — the sentence the server wrote (*"'anchorline' has no target on kindal…"*)
   * already names the platform, and the page shows it verbatim.
   *
   * `platform` is encoded as a query parameter rather than a path segment so the route's
   * shape (and §T85's signature test) is unchanged.
   */
  scanBrandPlatform: (id: number, platform: string, signal?: AbortSignal) =>
    call<BrandScanStart & { error?: string; status?: string; message?: string; platform?: string | null }>(
      `/api/brands/${encodeURIComponent(String(id))}/scan?platform=${encodeURIComponent(platform)}`,
      { method: 'POST', signal }
    ),

  /**
   * `GET /api/brands/{id}/derived-targets?targets=true` (§T100) — one row per platform,
   * each carrying the STORED `target.url` the scan will fetch.
   *
   * `?targets=true` on purpose: without it the route answers the *derivation* (what seeding
   * would write), which for a pasted or hand-curated target is not what the scanner reads.
   * The brand page links `target.url`, so it asks for the stored rows.
   */
  brandTargets: (id: number, signal?: AbortSignal) =>
    call<{ targets?: PlatformTargetRow[] | null; stores_targets?: boolean | null; error?: string }>(
      `/api/brands/${encodeURIComponent(String(id))}/derived-targets?targets=true`,
      { signal }
    ),

  /**
   * `DELETE /api/brands/{id}` (§T73) — with `dry_run` on to *read* the counts.
   *
   * The same route answers both questions, deliberately: `?dry_run=true` returns
   * the numbers `brand_deletion_impact()` computed before any write, so the
   * confirmation dialog and the delete it confirms cannot report different
   * figures. `delete_listings` is always sent explicitly — an omitted query
   * parameter would fall back to the server default, and this page must state the
   * value it means rather than inherit one.
   */
  deleteBrand: (
    id: number,
    opts: { deleteListings?: boolean; dryRun?: boolean } = {}
  ) =>
    call<DeleteImpact & { error?: string }>(
      `/api/brands/${encodeURIComponent(String(id))}` +
        `?delete_targets=true` +
        `&delete_listings=${opts.deleteListings ? 'true' : 'false'}` +
        `${opts.dryRun ? '&dry_run=true' : ''}`,
      { method: 'DELETE' }
    ),
};
