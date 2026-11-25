import { FeedSortKey } from "../types";

/**
 * The feed's sort choices: one row per `FeedSortKey` (TASKS.md §T23, listed-date sort §T20).
 *
 * Pure data, no JSX, so `src/utils/interleave.test.ts` can pin it with `tsx` and no DOM —
 * same reason `utils/columns.ts` and `utils/dedupe.ts` live here.
 *
 * The list has two consumers that used to be able to drift:
 *
 * 1. `FilterBar` renders the `<select>` from it, so a new mode appears in the menu as soon
 *    as it is added here — no second edit, no chance of an option the comparator never sees.
 * 2. `App.storedSortPref()` uses it as the allow-list for `localStorage.jdf_sort_by`, so a
 *    key persisted by an older build cannot render an unselected `<select>`.
 *
 * `hint` is the tooltip (per `<option>` and on the closed control for the active mode). The
 * two "newest" modes need it: they answer different questions, and §T20 acceptance (b) is
 * that a blank `postedAt` must never be silently presented as old or new data.
 */
export type SortOption = {
  key: FeedSortKey;
  label: string;
  hint: string;
};

export const SORT_OPTIONS: SortOption[] = [
  {
    key: "listed-desc",
    label: "Listed: Newest first",
    hint:
      "Order by the marketplace's own listing date (Mercari 出品日). Rows with no published " +
      "date — Rakuten, the consignment stores, and Mercari rows captured before 2026-10-28 — " +
      "fall back to when the scanner first found them, never to a guessed date.",
  },
  {
    key: "date-desc",
    label: "Newest found",
    hint:
      "Order by when the scanner discovered the row, not by the marketplace listing date. " +
      'Use "Listed: Newest first" to sort by the posted date instead.',
  },
  {
    key: "brand-roundrobin",
    label: "Brand Mix (Newest Per Brand)",
    hint:
      "The newest row of every brand, then the next of every brand — spreads one scan batch " +
      "across the page instead of leading with the loudest target.",
  },
  { key: "price-asc", label: "Price: Low to High", hint: "Cheapest listing first." },
  { key: "price-desc", label: "Price: High to Low", hint: "Most expensive listing first." },
  // §T93 removed "Biggest Price Drops" (`discount-desc`) from the list. It is a *percentage*
  // computed from two columns (`original_price` vs `price`), not one of the orders the server
  // can rank by, so it was already dead client-side: the §T93 measurement removed the page
  // comparator and the menu entry went with it. A value persisted by an older build maps to
  // `null` (`toFeedSortKey`) and the feed falls back to its per-view default, so nobody's saved
  // choice renders an unselected `<select>`.
  {
    key: "unseen-first",
    label: "Unseen First",
    hint:
      "Rows you have not opened yet first, newest found inside each group. Applied to the " +
      "listings currently loaded, because 'seen' is remembered by this browser, not by the " +
      "server.",
  },
];

/** Every offered key — the `localStorage.jdf_sort_by` allow-list. */
export const SORT_KEYS: FeedSortKey[] = SORT_OPTIONS.map((option) => option.key);

/**
 * Which of the UI's modes the **server** orders (`?sort=`, §T93 part 3), and which the browser
 * has to finish itself. One list, so the request and the render cannot disagree about who is
 * responsible for a given mode.
 *
 * - `date-desc`, `price-asc`, `price-desc`, `listed-desc` → the server sorts the whole filtered
 *   window before `LIMIT`/`OFFSET`, so the globally cheapest / newest / most expensive row is
 *   first no matter which page it was on. The client sends the key and **does not re-sort**.
 * - `brand-roundrobin` → nothing to send: it is §T23's page *composition* (rank each brand's
 *   newest row first), which `get_recent_listings()` already does and which the server answers
 *   when `sort` is absent or `brand-roundrobin`. It is not an `ORDER BY` and is not sent as one.
 * - `unseen-first` → **client-side, and it has to be**: the seen set is
 *   `localStorage['jdf_seen_items']` keyed by row id, and nothing reads
 *   `GET /api/items/viewed` back into it, so the server has no seen set to rank by (sending
 *   `sort=unseen-first` is a 400 that says so). This mode therefore orders the page the client
 *   holds and nothing more — stated here because it is the one mode the card could not move.
 */
export const SERVER_SORT_KEYS: FeedSortKey[] = ["date-desc", "price-asc", "price-desc", "listed-desc"];

/** The `?sort=` value for a mode: the key itself for a server order, `null` otherwise. */
export const serverSortKey = (key: FeedSortKey): string | null =>
  (SERVER_SORT_KEYS as string[]).includes(key) ? key : null;

/** `true` for the one mode the browser still applies to the page (see above). */
export const isClientSortKey = (key: FeedSortKey): boolean => key === "unseen-first";

/**
 * The `?sort=` value with the per-view default applied, exactly as `App` chooses the mode:
 * `brand-roundrobin` on a single-platform view (a scan burst would otherwise own the page) and
 * `date-desc` on the mixed one, unless the user picked a key.
 *
 * Returns the query value (`null` = send nothing → the server's own composition).
 */
export const requestSortKey = (
  chosen: FeedSortKey | null | undefined,
  selectedPlatform: string
): string | null => {
  const mode: FeedSortKey =
    chosen ?? (selectedPlatform === "all" ? "date-desc" : "brand-roundrobin");
  return serverSortKey(mode);
};

/** The label and tooltip of a key, for whichever mode is currently applied. */
export const sortOption = (key: FeedSortKey): SortOption | undefined =>
  SORT_OPTIONS.find((option) => option.key === key);

/**
 * Narrow a stored/persisted string to a `FeedSortKey`.
 *
 * `null` for anything else, which is what makes `storedSortPref()` fall back to the
 * per-view default instead of leaving the `<select>` unmatched.
 */
export const toFeedSortKey = (value: unknown): FeedSortKey | null =>
  typeof value === "string" && (SORT_KEYS as string[]).includes(value)
    ? (value as FeedSortKey)
    : null;
