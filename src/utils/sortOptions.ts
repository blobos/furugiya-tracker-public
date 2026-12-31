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
 * 2. `App.storedSortPref()` uses it as the allow-list for `localStorage.fi_sort_by`, so a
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
    label: "Newest first",
    hint:
      "Order by the marketplace's own listing date (Mercari 出品日). Rows with no published " +
      "date — Rakuten, the consignment stores, and Mercari rows captured before 2026-10-28 — " +
      "fall back to when the scanner first found them, never to a guessed date.",
  },
  {
    key: "listed-asc",
    label: "Oldest first",
    hint:
      "Oldest listing date first (Mercari 出品日). Rows with no published date — Rakuten, " +
      "the consignment stores, and Mercari rows captured before 2026-10-28 — fall back to " +
      "when the scanner first found them, never to a guessed date.",
  },
  {
    key: "brand-roundrobin",
    label: "Newest per brand",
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
      "Rows you have not opened yet first, newest found inside each group. Ordered by the " +
      "server across every listing the filters match — your seen flags live on the server " +
      "(§T96), so an unseen row on page 5 moves to page 1 instead of only being sorted " +
      "within the page you happen to be on (§T124).",
  },
];

/** Every offered key — the `localStorage.fi_sort_by` allow-list. */
export const SORT_KEYS: FeedSortKey[] = SORT_OPTIONS.map((option) => option.key);

/**
 * Which of the UI's modes the **server** orders (`?sort=`, §T93 part 3). One list, so the
 * request and the render cannot disagree about who is responsible for a given mode.
 *
 * - `price-asc`, `price-desc`, `listed-desc` → the server sorts the whole filtered
 *   window before `LIMIT`/`OFFSET`, so the globally cheapest / newest / most expensive row is
 *   first no matter which page it was on. The client sends the key and **does not re-sort**.
 * - `unseen-first` → **the server's too, since §T124.** §T93 shipped this one as a *client*
 *   comparator because the seen set was browser-local (`localStorage['fi_seen_items']`); §T96
 *   moved the set onto the server (`viewed_items`, keyed by `item_key`) and §T124 joined it into
 *   the feed query, so the order applies over the whole filtered window and an unseen row on a
 *   later page reaches page 1. The key is sent and the client **does not re-order**, exactly as
 *   for the four above — and `App`'s comparator is gone, which is what makes that true.
 * - `brand-roundrobin` → nothing to send: it is §T23's page *composition* (rank each brand's
 *   newest row first), which `get_recent_listings()` already does and which the server answers
 *   when `sort` is absent or `brand-roundrobin`. It is not an `ORDER BY` and is not sent as one.
 *
 * **There is no client-side sort key left**, which is why the old `isClientSortKey()` predicate
 * is deleted rather than exported as `() => false`: a helper that always answers "no" is a trap
 * for the next reader looking for the browser's half of the work.
 */
export const SERVER_SORT_KEYS: FeedSortKey[] = [
  "price-asc",
  "price-desc",
  "listed-desc",
  "listed-asc",
  "unseen-first",
];

/** The `?sort=` value for a mode: the key itself for a server order, `null` otherwise. */
export const serverSortKey = (key: FeedSortKey): string | null =>
  (SERVER_SORT_KEYS as string[]).includes(key) ? key : null;

/**
 * The `?sort=` value with the per-view default applied, exactly as `App` chooses the mode:
 * `brand-roundrobin` on a single-platform view (a scan burst would otherwise own the page) and
 * `listed-desc` on the mixed one, unless the user picked a key.
 *
 * Returns the query value (`null` = send nothing → the server's own composition).
 */
export const requestSortKey = (
  chosen: FeedSortKey | null | undefined,
  selectedPlatform: string
): string | null => {
  const mode: FeedSortKey =
    chosen ?? (selectedPlatform === "all" ? "listed-desc" : "brand-roundrobin");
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
