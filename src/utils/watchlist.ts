/**
 * The saved-listings watchlist, client-side (TASKS.md §T82).
 *
 * Two user reports, one module:
 *
 *   A. *"I've saved a few listings, but clicking saved watchlist filter then back out."*
 *   B. *"I also want saved listings to be scanned regularly (2 days) and have
 *       notifications for price changes and removal."*
 *
 * **(A) was two defects.** The list lived in `localStorage['jdf_watchlist']` as **row ids**
 * (`be-12` — `syncListingsFromBackend()` maps `d.id` → `be-${d.id}`), seeded with
 * `["lst-01", "lst-03"]`, two placeholder ids no table ever held. And `filteredListings`
 * applied it over `dedupedListings`, the rows of the **current page** — so a saved item on
 * page 2 could not match, the grid came back empty, and toggling the filter off was the only
 * way out. Nothing reached the server, so the list also died with the browser profile.
 *
 * **The fix is a server identity, not a better local one.** The watchlist is a table keyed
 * by `item_key` (stable across rescans; a row id is not) and the filter is a **server
 * query** — `?watchlist=true` on `/api/listings` and `/api/listings/count` — so it can match
 * an item the current page has never loaded, and toggling it off serves the ordinary window
 * again because it was never a client-side predicate in the first place.
 *
 * This module is the part of that which must be testable **without a DOM**, so
 * `watchlist.test.ts` can pin it under `tsx` inside `docker build --target check .`:
 *
 * - `watchlistQueryParams()` — `watchlist=true` rides the SAME query string as `q` /
 *   `brand` / `platform` / `limit` / `offset`, so the saved filter composes with a search
 *   and a platform view, and the count endpoint takes the identical shape (the §T28 rule).
 * - `withWatchlist()` — the server's answer is authoritative (§T22); a failed read leaves
 *   the previous list alone rather than emptying it.
 * - `planLocalStorageMigration()` / `migrationSucceeded()` — the **one** read of the old
 *   key, translated from row ids to `item_key`s using the rows in hand, and deleted on
 *   success only. §T22's versioned-cache precedent, applied to the watchlist.
 * - `isWatchlisted()` — the star's state, keyed by `item_key`, never by `id` (defect 1
 *   stated as a function).
 * - `watchlistStatusLine()` — the honest sentence under the filter: how many are saved, how
 *   often they are re-checked, and the removal rule in words (§T33: words, not silence).
 */

/** The old, browser-local key. Read once, migrated, then deleted. */
export const WATCHLIST_LOCAL_KEY = "jdf_watchlist";

/** The placeholder ids the pre-§T82 seed carried. `lst-01` matches no row, ever. */
export const LEGACY_SEED_IDS = ["lst-01", "lst-03"] as const;

/** `GET /api/watchlist` — the saved rows, each with the listing row it names. */
export interface WatchlistEntry {
  item_key: string;
  platform?: string;
  added_at?: string;
  last_checked_at?: string | null;
  last_price?: number | null;
  last_seen_at?: string | null;
  missed_checks?: number;
  is_active?: boolean | number;
  /** The listing itself, or `null` when it has aged out of retention. */
  listing?: Record<string, unknown> | null;
}

export interface WatchlistPayload {
  item_keys?: string[];
  items?: WatchlistEntry[];
  rescan_hours?: number;
  removal_rule?: { consecutive_misses?: number; note?: string };
}

/**
 * `watchlist=true` (or nothing at all) for `/api/listings` and `/api/listings/count`.
 *
 * Folded into the existing params object rather than built separately: §T83's
 * `searchQueryParams()` already guarantees the rows and the pager's denominator describe one
 * filter, and a second builder is exactly how they would drift. `false` **removes** the
 * parameter — a filter that is off must send no predicate, not `watchlist=false` (which
 * reads as a claim either way).
 */
export function watchlistQueryParams(params: URLSearchParams, only: boolean): URLSearchParams {
  if (only) params.set("watchlist", "true");
  else params.delete("watchlist");
  return params;
}

/**
 * Whether a row is saved — keyed by `itemKey`, never by `id`.
 *
 * Defect 1 as a function: the old code asked `watchlist.includes(item.id)`, comparing a
 * `be-<row id>` to a list of ids that had no relation to the server at all.
 */
export function isWatchlisted(row: { itemKey?: string | null }, savedKeys: Iterable<string>): boolean {
  const key = (row.itemKey ?? "").trim();
  if (!key) return false;
  for (const saved of savedKeys) {
    if (saved === key) return true;
  }
  return false;
}

/**
 * The saved list after a server read. §T22: an **empty successful answer is the answer**
 * (the user unsaved everything, or the server has none), so it replaces the previous list
 * rather than being ignored — and a read that never succeeded (a network failure, a non-2xx)
 * leaves the previous list alone rather than tousling it into "nothing saved".
 */
export function withWatchlist(
  previous: string[],
  answer: { ok: boolean; payload: WatchlistPayload | null }
): string[] {
  if (!answer.ok) return previous;
  const keys = answer.payload?.item_keys;
  if (!Array.isArray(keys)) return previous; // 2xx without the field: not an answer we can trust
  return normaliseKeys(keys);
}

/** Trimmed, de-duplicated, order-preserving — one spelling of the same list everywhere. */
export function normaliseKeys(values: Iterable<unknown>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const key = typeof value === "string" ? value.trim() : "";
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

/* ---------------------------------------------------------------------------
 * The one-shot localStorage migration
 * -------------------------------------------------------------------------*/

export interface LegacyList {
  /** The raw ids the old key held, in the user's order. */
  ids: string[];
  /** `{old id -> item_key}` for the ids that could be resolved from the rows in hand. */
  mapped: Record<string, string>;
  /** Ids nothing could resolve — reported, never silently dropped or invented. */
  unmapped: string[];
}

/** Read the old key. Junk (a non-array, unparseable text) is an **empty** list, not a crash. */
export function readLegacyWatchlist(
  storage: { getItem(key: string): string | null } | null | undefined
): string[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(WATCHLIST_LOCAL_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return normaliseKeys(parsed);
  } catch {
    return [];
  }
}

/**
 * Translate the old row ids into `item_key`s using the rows this client has in hand.
 *
 * This is the only place the mapping can be built: the old key stored `be-<listings.id>`
 * ids because `syncListingsFromBackend()` maps `d.id` → `be-${d.id}`, and only the rows it
 * fetched know which `item_key` each id was. A row that is not in hand (a page since
 * changed, a purge) is reported **unmapped** — not guessed, and not dropped silently.
 */
export function planLocalStorageMigration(
  ids: Iterable<string>,
  rows: Array<{ id: string; itemKey: string }>
): LegacyList {
  const byId = new Map<string, string>();
  for (const row of rows) {
    const id = (row.id ?? "").trim();
    const key = (row.itemKey ?? "").trim();
    if (id && key) byId.set(id, key);
  }
  const mapped: Record<string, string> = {};
  const unmapped: string[] = [];
  const wanted = normaliseKeys(ids);
  for (const id of wanted) {
    const key = byId.get(id);
    if (key) mapped[id] = key;
    else unmapped.push(id);
  }
  return { ids: wanted, mapped, unmapped };
}

/**
 * Should the old key be deleted now? Only when the server said **every** write succeeded.
 *
 * `clear_local_key` is the server's own verdict (`/api/watchlist/migrate` answers `False`
 * on any failure), so a migration that half-worked leaves the key in place and the next load
 * retries — losing a user's saved list to a transient 500 is not acceptable.
 */
export function migrationSucceeded(answer: { ok: boolean; clear?: boolean }): boolean {
  return Boolean(answer.ok && answer.clear);
}

/** The old key is deleted only after `migrationSucceeded()` said yes — never before. */
export function clearLegacyWatchlist(storage: { removeItem(key: string): void } | null | undefined): void {
  if (!storage) return;
  try {
    storage.removeItem(WATCHLIST_LOCAL_KEY);
  } catch {
    // Private mode / quota: the key stays, and the next load re-reads an already-migrated
    // list, which `planLocalStorageMigration()` reports as `already` on the server side.
  }
}

/* ---------------------------------------------------------------------------
 * Words
 * -------------------------------------------------------------------------*/

/**
 * The status line under the filter chip. Returns `null` when there is nothing true to say.
 *
 * An **unknown** count (the read has not answered, or failed) is not rendered as `0` —
 * "0 saved" when the truth is "I could not ask" is the kind of confident-but-wrong number
 * §T59 and §T68 exist to remove.
 */
export function watchlistStatusLine(
  savedCount: number | null,
  rescanHours: number | null,
  removalMisses: number | null
): string | null {
  if (savedCount === null) return null;
  if (savedCount === 0) {
    return "No saved listings yet. Save one with the bookmark button; saved items are re-checked on their own.";
  }
  const parts: string[] = [`${savedCount} saved`];
  if (rescanHours !== null && Number.isFinite(rescanHours) && rescanHours > 0) {
    parts.push(`re-checked every ${formatHours(rescanHours)}`);
  }
  if (removalMisses !== null && removalMisses > 0) {
    parts.push(
      removalMisses === 1
        ? "a listing is reported removed after 1 missed check"
        : `a listing is reported removed after ${removalMisses} missed checks in a row`
    );
  }
  return parts.join(" · ") + ".";
}

/** `48` → `2 days`, `24` → `1 day`, `6` → `6 hours`, `2.5` → `2.5 hours`. */
export function formatHours(hours: number): string {
  const value = Number(hours);
  if (!Number.isFinite(value) || value <= 0) return "—";
  if (value % 24 === 0) {
    const days = value / 24;
    return days === 1 ? "1 day" : `${days} days`;
  }
  return value === 1 ? "1 hour" : `${value} hours`;
}

/**
 * The empty **filter** state's sentence: the user clicked Saved and has nothing saved.
 *
 * Distinct from "no rows loaded": the fix is to save something, not to clear a filter, and
 * the ordinary empty-grid copy ("try adjusting your search") would point at the wrong fix.
 */
export function watchlistEmptyMessage(): string {
  return (
    "You have not saved any listings yet. Save one with the bookmark button on a card, " +
    "then it appears here — from any page."
  );
}