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
  {
    key: "discount-desc",
    label: "Biggest Price Drops",
    hint: "Largest drop from the first price seen, biggest drop first.",
  },
  {
    key: "unseen-first",
    label: "Unseen First",
    hint: "Rows you have not opened yet first, newest found inside each group.",
  },
];

/** Every offered key — the `localStorage.jdf_sort_by` allow-list. */
export const SORT_KEYS: FeedSortKey[] = SORT_OPTIONS.map((option) => option.key);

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
