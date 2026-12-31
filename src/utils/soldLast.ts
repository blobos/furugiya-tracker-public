/**
 * The **`Sold last` display option**: the chip's words, its `fi_` key and the one query flag
 * (TASKS.md §T189).
 *
 * The owner, 2026-12-30, verbatim:
 *
 * > "is it possible to add a display option move sold listings under the non solds listings? I
 * > know it's an sorting option, but I'm not talking about adding sorting to the osrting list"
 *
 * So this is a **display option** beside `Sold shown` / `Hide Seen` / `Showing all rows` — NOT a
 * seventh entry in the `sort` dropdown (`SORT_OPTIONS` is untouched, and `soldLast.test.ts` pins
 * that). The switch itself is only half the card: the ORDER is the server's.
 *
 * ## Why the order is the server's and not a comparator here (§T93 part 3, §T124)
 *
 * `src/App.tsx`'s `filteredListings` memo carried two client-side comparators once, and both were
 * deleted for the same reason: the browser holds **one page** of an already-globally-ordered feed,
 * so re-sorting here re-orders *the page* rather than the feed. The two owner reports that
 * deleted them:
 *
 * - *"it seems to sort within in shown listings page and not overall"* (§T93);
 * - *"the unseen items are per page only rather than pushed all froward to the 1st pages"* (§T124).
 *
 * Putting sold rows last is the same class of order, so it rides the same path: `?sold_last=true`
 * on `/api/listings`, one leading `ORDER BY` term in `database.get_recent_listings()` over the
 * whole filtered window, before `LIMIT`/`OFFSET`. A sold row on page 4 moves below the live rows
 * of page 1; a client comparator could only sort the rows it happened to hold. There is
 * deliberately **no** `.sort()` added anywhere in `App.tsx` for this option.
 *
 * ## The two rules stay apart
 *
 * `Hide Sold` (`matchesSoldFilter()` in `utils/soldState.ts`) **hides** sold rows client-side;
 * this option **orders** them last. They compose and never touch each other: with `Sold shown`
 * and this on, sold rows sit at the bottom of every page; with `Hide Sold` on there is nothing to
 * sink. Neither `matchesSoldFilter`, the `Sold shown` label, the sold badge nor `is_sold`'s meaning
 * changes here.
 *
 * Pure data in, data out — no DOM, no React, no fetch — so `soldLast.test.ts` pins every branch
 * with `tsx` inside `docker build --target check .`, the same reason `utils/conditionFilter.ts`
 * lives here.
 */
import { readStorageValue } from "./storageMigration";

/**
 * The chip's DOM id. One render site (the "showing" chips row / the phone's `Display` sheet, the
 * same two places §T156 put every other chip), so one stable id.
 */
export const SOLD_LAST_CHIP_ID = "btn-filter-sold-last";

/** The `localStorage` key for the switch - the `fi_*` convention every other preference uses. */
export const SOLD_LAST_STORAGE_KEY = "fi_sold_last";

/**
 * The default: **off**, so nothing changes for a user who never touches the switch - the same
 * "a new option must not move an existing reader's feed" rule the server flag's no-op satisfies.
 */
export const DEFAULT_SOLD_LAST = false;

/**
 * The chip's face, **state-stating** (§T139's lesson: a control must name its STATE, not its
 * action - the defect that read `Only Detailed` on a feed that was hiding nothing).
 *
 * Both strings describe where the sold rows are, not what a press would do:
 *
 * - off -> **`Sold in place`**: sold rows keep their own place in the chosen order (the default,
 *   and what a browser that never touched the switch sees);
 * - on -> **`Sold last`**: every sold row is below the live ones, on every page.
 *
 * Pinned by value in `soldLast.test.ts`, including that the two differ - a later "simplification"
 * into one constant is the exact defect §T139 exists to fail.
 */
export const soldLastLabel = (enabled: boolean): string =>
  enabled ? "Sold last" : "Sold in place";

/**
 * The second, non-colour signal (§T33), taken from §T54/§T139's existing pair rather than
 * invented: `○` at rest, `⊘` when the option is on - the same grammar the sold and condition
 * chips on the same row use.
 */
export const SOLD_LAST_GLYPH = { off: "○", on: "⊘" } as const;

export const soldLastGlyph = (enabled: boolean): string =>
  enabled ? SOLD_LAST_GLYPH.on : SOLD_LAST_GLYPH.off;

/**
 * The chip's tooltip, per state. It says the one thing a reader cannot guess from the label -
 * that this order is applied by the **server** across the whole feed rather than by the page -
 * and that this is an order, not a hide (the neighbouring `Hide sold` chip does the hiding).
 */
export const soldLastHint = (enabled: boolean): string =>
  enabled
    ? "Sold rows are listed after the live ones, on every page. The server orders the whole feed " +
      "by this option, so a sold row moves below every live row rather than only within this " +
      "page. Click to put them back in their own sort place."
    : "Sold rows keep their own place in the chosen sort. Click to list every sold row after the " +
      "live ones - the server orders the whole feed, so it holds across pages.";

/**
 * Read a persisted preference without trusting it.
 *
 * Only the exact boolean `true` turns the option on; anything else (missing key, `"false"`,
 * junk, a value written by a future build) leaves it **off**, because off is the default and a
 * corrupt preference must never re-order a feed the user never asked to re-order.
 */
export const readSoldLastPreference = (raw: string | null | undefined): boolean => {
  if (raw === null || raw === undefined) return DEFAULT_SOLD_LAST;
  const value = raw.trim().toLowerCase();
  return value === "true" || value === "1" || value === '"true"';
};

/**
 * The same rule behind the `localStorage` read that may throw *(a throw inside a `useState`
 * initialiser unmounts the tree - §T84)*. A failed read is a missing preference: off.
 */
export const soldLastPreferenceOrDefault = (
  read: () => string | null | undefined = () =>
    readStorageValue(typeof window === "undefined" ? null : window.localStorage, SOLD_LAST_STORAGE_KEY)
): boolean => {
  try {
    return readSoldLastPreference(read());
  } catch {
    return DEFAULT_SOLD_LAST;
  }
};

/** One click, two states. */
export const toggleSoldLast = (current: boolean): boolean => !current;

/**
 * The query flag: `true` only when the option is on, so the **default sends nothing at all** and
 * every existing request's query string is byte-identical to the parent's.
 */
export const soldLastQuery = (enabled: boolean): true | undefined => (enabled ? true : undefined);
