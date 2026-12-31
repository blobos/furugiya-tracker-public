/**
 * The saved-listings watchlist, client-side (TASKS.md §T82).
 *
 * Two user reports, one module:
 *
 *   A. *"I've saved a few listings, but clicking saved watchlist filter then back out."*
 *   B. *"I also want saved listings to be scanned regularly (2 days) and have
 *       notifications for price changes and removal."*
 *
 * **(A) was two defects.** The list lived in `localStorage['fi_watchlist']` as **row ids**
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
import { formatCurrency } from "./formatters";
import { readStorageValue, removeStorageValue } from "./storageMigration";

export const WATCHLIST_LOCAL_KEY = "fi_watchlist";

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
  /**
   * §T183: the saved rows the rescan marked removed (`is_active = 0`), joined to their listing
   * rows exactly like `items`. Always present on a §T183 server; absent from a §T82-only one,
   * which is why every reader here tolerates `undefined`.
   */
  removed?: WatchlistEntry[];
  removed_item_keys?: string[];
  counts?: { saved?: number; removed?: number };
  only_active?: boolean;
  rescan_hours?: number;
  removal_rule?: {
    consecutive_misses?: number;
    /** §T183: how long a removed save is KEPT before it becomes purgeable (90 days). */
    removed_retention_days?: number;
    /** §T183: how many removed saves are eligible for the purge right now. */
    purgeable?: number;
    note?: string;
  };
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
    const raw = readStorageValue(storage, WATCHLIST_LOCAL_KEY);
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
    removeStorageValue(storage, WATCHLIST_LOCAL_KEY);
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

/* ---------------------------------------------------------------------------
 * §T183 — the removed-but-still-saved items: the state, and the words for it
 * -------------------------------------------------------------------------*/

/**
 * The saved rows the rescan marked removed, normalised for display.
 *
 * **Why this exists (the owner's report, 2026-12-26):** *"My saved lists keeps disappearing,
 * I'm not sure if it's cuz rebuild or if it's cuz it's in device cache. It should be in server
 * so accessible/synced."* The watchlist was already on the server (§T82) — a rebuild keeps the
 * named `tracker_data` volume — and what actually made a save disappear was the **auto-removal
 * rule**: a saved listing absent from `WATCHLIST_REMOVAL_MISSES` consecutive passes (default 2,
 * `python_app/watchlist.py`) is marked `is_active = 0`. `GET /api/watchlist` only served active
 * rows before §T183, so the row silently vanished from the star list, from the saved filter and
 * from the screen, with nothing saying it had ever existed.
 *
 * This is the reader for the `removed` array §T183 added to that payload. It is deliberately
 * total: a missing/non-array field (a pre-§T183 backend) is an **empty** list, and each entry's
 * title and last known price fall back to the joined listing when the watch row's own columns
 * are null, so a removed item is always something a reader can recognise.
 */
export function removedWatchlistItems(payload: WatchlistPayload | null | undefined): RemovedWatchlistItem[] {
  const rows = Array.isArray(payload?.removed) ? payload!.removed! : [];
  const out: RemovedWatchlistItem[] = [];
  for (const row of rows) {
    if (!row || typeof row.item_key !== "string" || !row.item_key.trim()) continue;
    const key = row.item_key.trim();
    const listing = row.listing || {};
    const title = textOf(listing.title) || textOf(listing.japanese_title);
    const price = numberOrNull(row.last_price) ?? numberOrNull(listing.price);
    out.push({
      itemKey: key,
      title: title || key,
      lastPrice: price,
      missedChecks: numberOrNull(row.missed_checks) ?? 0,
      lastSeenAt: typeof row.last_seen_at === "string" ? row.last_seen_at : null,
    });
  }
  return out;
}

/** One removed save, reduced to what a reader needs to recognise and act on it. */
export interface RemovedWatchlistItem {
  /** `mercari:m123` — the identity the server stores, and what the two write routes take. */
  itemKey: string;
  /** The listing's title, or the key when the listing has aged out of retention. */
  title: string;
  /** The last price the rescan saw, in JPY, or `null` when it never had one. */
  lastPrice: number | null;
  /** How many consecutive re-checks could not see it (the removal rule's evidence). */
  missedChecks: number;
  /** When the rescan last saw it, as stored, or `null`. */
  lastSeenAt: string | null;
}

const textOf = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const numberOrNull = (value: unknown): number | null => {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** The ids the banner's action buttons take, in the payload's own order. */
export function removedWatchlistKeys(payload: WatchlistPayload | null | undefined): string[] {
  const listed = Array.isArray(payload?.removed_item_keys) ? payload!.removed_item_keys! : [];
  const fromKeys = normaliseKeys(listed);
  if (fromKeys.length) return fromKeys;
  return removedWatchlistItems(payload).map((entry) => entry.itemKey);
}

/**
 * The banner's sentences, as data — the §T126 split, applied to this banner.
 *
 * One function, four facts, and a state stated in words (§T33: a state is stated in words,
 * never by colour alone, and a count is never printed without saying what it counts):
 *
 * - `visible` — false when there is nothing to say (no removed items, or the server did not
 *   report the field at all). The component renders nothing then.
 * - `headline` — names the count and says **still saved** (the user's own words: *"it should
 *   be in server so accessible/synced"* — this is the sentence that answers them).
 * - `detail` — says *why* they disappeared (not found on the last N checks — the rule's own
 *   number, never a hardcoded 2) and that they were **not deleted**.
 * - `tone` — always `"caution"`, i.e. amber and never rose: nothing is broken, two things are
 *   being said at once (they went, and you can get them back).
 */
export type WatchlistRemovedTone = "caution";

export interface WatchlistRemovedNotice {
  visible: boolean;
  tone: WatchlistRemovedTone;
  /** `null` when there is nothing to say. */
  count: number | null;
  headline: string;
  detail: string;
  removed: RemovedWatchlistItem[];
}

export const WATCHLIST_REMOVED_HEADLINE_ONE = "1 saved listing is no longer on the store";
export const WATCHLIST_REMOVED_HEADLINE_MANY = (n: number): string =>
  `${n} saved listings are no longer on the store`;

/** The per-item action labels, owned here so the component holds no wording of its own. */
export const WATCHLIST_REMOVED_RESAVE_LABEL = (n: number): string =>
  n === 1 ? "Save it again" : `Save all ${n} again`;
export const WATCHLIST_REMOVED_RESAVE_HINT =
  "Re-activates the saved row and clears its miss count, so the next re-check looks for it again";
export const WATCHLIST_REMOVED_FORGET_LABEL = "Forget them";
export const WATCHLIST_REMOVED_FORGET_HINT =
  "Deletes the saved row for good — the same as unsaving it";

/**
 * §T183 (owner, 2026-12-26): *"lets just keep it for 3 months and a button in burger for purge
 * removed listings from saved"*.
 *
 * The purge is the ONE control that deletes a saved row without the user unsaving it, so its
 * wording has to say exactly what it removes, from where, and — this is the owner's own point
 * (*"only for non saved items"*, 2026-12-27) — that it **cannot touch an active save**. The words
 * live here (§T126 split) and the button only places them.
 */
/** What the confirmation's own button says (it deletes only removed saves — see the detail). */
export const WATCHLIST_PURGE_CONFIRM_LABEL = "Purge the removed saves";
export const WATCHLIST_PURGE_LABEL = "Purge removed saved listings";
export const WATCHLIST_PURGE_ID = "btn-purge-removed-watchlist";
export const WATCHLIST_PURGE_CONFIRM_ID = "btn-confirm-purge-removed-watchlist";
export const WATCHLIST_PURGE_GROUP_ID = "menu-purge-removed-watchlist";

/* ---------------------------------------------------------------------------
 * §T183 — the card OVERLAY for a saved item the rescan could not find
 * -------------------------------------------------------------------------*/

/**
 * The words on a card whose save was marked removed, and the treatment that paints it.
 *
 * The owner, 2026-12-27: *"can we add an overlay on which of these saved listings are no longer
 * there, desaturate it fully."* So this is a **separate** state from `SOLD` (§T54/§T168):
 *
 *   - SOLD is the **store** telling us the item is gone — 25% desaturation, the word SOLD;
 *   - REMOVED is **our rescan** failing to find the saved item twice — **fully** desaturated
 *     (the owner's word: *"desaturate it fully"*, so `saturate-0`, not `grayscale-25`), and the
 *     word REMOVED, so the two states can never be confused on one card.
 *
 * Like §T168, the desaturation lives on the **image only**, never on the card root: a CSS
 * `filter` applies to every descendant, and desaturating the price/title is exactly what the
 * owner asked §T168 to undo.
 *
 * The word is inert (`pointer-events-none`) so the card stays one big click target.
 */
export const REMOVED_BADGE_LABEL = "REMOVED";
export const REMOVED_BADGE_HINT =
  "The re-check could not find this saved listing on the store. Click it to see it, or re-save it.";

/** The image treatment: **fully** desaturated (the owner's *"desaturate it fully"*). */
export const REMOVED_IMAGE_CLASSES = "saturate-0";

/**
 * The word on the picture: the same on-photo shape as `SOLD_ON_PHOTO_CLASSES` (§T168) —
 * `absolute inset-0` + flex-centred inside a `relative @container`, `cqw`-sized so it scales
 * with the tile, and **amber** rather than SOLD's rose, so one card cannot read as two states.
 */
export const REMOVED_ON_PHOTO_CLASSES =
  "pointer-events-none absolute inset-0 z-10 flex items-center justify-center " +
  "-mr-[0.15em] text-[24cqw] leading-none font-light tracking-[0.15em] uppercase text-amber-300!";

/** The id its `role="status"` element carries, so a test can find it without a DOM. */
export const REMOVED_ON_PHOTO_ID = (id: string): string => `badge-removed-photo-${id}`;

/**
 * Is this row **saved AND removed** — the one state the overlay exists for?
 *
 * `removedKeys` is the payload's `removed_item_keys`. A row in neither list is simply not
 * saved; a row in the active list is fine and gets no overlay.
 */
export function isRemovedWatchlisted(
  row: { itemKey?: string | null },
  removedKeys: Iterable<string>
): boolean {
  const key = (row.itemKey ?? "").trim();
  if (!key) return false;
  for (const gone of removedKeys) {
    if (gone === key) return true;
  }
  return false;
}

/** The `removed_item_keys` of a payload as a plain list; `[]` on a pre-§T183 answer. */
export function removedWatchlistKeySet(payload: WatchlistPayload | null | undefined): string[] {
  const listed = Array.isArray(payload?.removed_item_keys) ? payload!.removed_item_keys! : [];
  const keys = normaliseKeys(listed);
  if (keys.length) return keys;
  return removedWatchlistItems(payload).map((entry) => entry.itemKey);
}

/**
 * The purge row's sentence, in words, from the server's own two numbers.
 *
 * `purgeable === 0` is an honest "nothing to purge" (the button is disabled and says so); an
 * unknown count (`null`) says the count could not be read rather than printing `0` (§T59/§T68).
 */
export function describePurgeRemoved(
  purgeable: number | null,
  retentionDays: number | null
): string {
  const keptFor =
    retentionDays !== null && retentionDays > 0
      ? ` Removed saves are kept for ${formatDays(retentionDays)}, then can be purged here.`
      : "";
  if (purgeable === null) {
    return `Could not read how many removed saves are purgeable.${keptFor}`;
  }
  if (purgeable === 0) {
    return `Nothing to purge — no removed save is past its retention window yet.${keptFor}`;
  }
  return (
    `${purgeable} removed ${purgeable === 1 ? "save is" : "saves are"} past the retention ` +
    `window and can be purged. Only removed saves are purged — an active save is never touched.` +
    keptFor
  );
}

/** The confirmation line, once the user has pressed the button and must decide (§T56/§T62). */
export function describePurgeConfirm(purgeable: number | null): string {
  if (purgeable === null || purgeable <= 0) return "Nothing to purge.";
  return (
    `Delete ${purgeable} removed saved ${purgeable === 1 ? "listing" : "listings"} for good? ` +
    "This cannot be undone, and it does not touch any listing that is still saved."
  );
}

/** `90` → `90 days`, `30` → `30 days`, `1` → `1 day`. */
export function formatDays(days: number): string {
  const value = Number(days);
  if (!Number.isFinite(value) || value <= 0) return "—";
  return value === 1 ? "1 day" : `${value} days`;
}

export const WATCHLIST_REMOVED_BANNER_ID = "watchlist-removed-banner";
export const WATCHLIST_REMOVED_DETAIL_ID = "watchlist-removed-banner-detail";
export const WATCHLIST_REMOVED_RESAVE_ID = "btn-watchlist-removed-resave";
export const WATCHLIST_REMOVED_FORGET_ID = "btn-watchlist-removed-forget";

/**
 * What the banner says, from the server's own answer.
 *
 * `removalMisses` is the rule's threshold as the SAME payload reports it
 * (`removal_rule.consecutive_misses`) — so a deployment that raises the threshold cannot get a
 * sentence claiming 2. `null`/missing omits the number rather than guessing one (§T57).
 */
export function describeRemovedWatchlist(
  payload: WatchlistPayload | null | undefined,
  removalMisses?: number | null
): WatchlistRemovedNotice {
  const removed = removedWatchlistItems(payload);
  const reported = payload?.counts?.removed;
  const count = removed.length || (typeof reported === "number" && reported > 0 ? reported : 0);
  if (!count) {
    return { visible: false, tone: "caution", count: null, headline: "", detail: "", removed: [] };
  }
  const misses = numberOrNull(removalMisses ?? payload?.removal_rule?.consecutive_misses);
  const headline = count === 1 ? WATCHLIST_REMOVED_HEADLINE_ONE : WATCHLIST_REMOVED_HEADLINE_MANY(count);
  const plural = count === 1 ? "it" : "them";
  const why =
    misses && misses > 0
      ? `They are still saved, but the last ${misses} ${misses === 1 ? "check" : "checks"} could not find ${plural} on the store`
      : `They are still saved, but the last re-checks could not find ${plural} on the store`;
  return {
    visible: true,
    tone: "caution",
    count,
    headline,
    detail: `${why}. Nothing was deleted — save ${plural} again to re-check, or forget to remove the saved row.`,
    removed,
  };
}

/**
 * One removed item, in one line: title, and the last known price when there was one.
 *
 * The price goes through the app's ONE formatter (`formatCurrency`) in JPY — the currency the
 * price is **stored** in — rather than a hand-built `¥` string: §T126's rule is that every
 * price on every surface shares one formatter, and a second `toLocaleString` here is exactly
 * the drift that card removed.
 */
export function describeRemovedItem(entry: RemovedWatchlistItem): string {
  if (entry.lastPrice === null) return `${entry.title} · last price unknown`;
  return `${entry.title} · last seen at ${formatCurrency(entry.lastPrice, "JPY")}`;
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