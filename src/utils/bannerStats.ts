/**
 * The banner's two counted chips, worded in one place (TASKS.md §T129).
 *
 * ## The defect
 *
 * The banner counted **the rows loaded in the browser** and printed the result as if it described
 * the library. `Indexed` read `App.tsx`'s `listings.length` — the fetch's page size, which the
 * screenshot showed as **600** — and `New Today` ran
 * `dedupedListings.filter(firstSeenAt within 24h)` over that same page, so it read **506** on
 * page 1 and a different number on page 3. `Price Drops` had the identical defect.
 *
 * The owner, 2026-12-10, with the screenshot:
 *
 * > "I don't think we need to list items indexed in page in the pill header part (see pic). Can
 * > also remove the pill frame around it, it's just take up more space. Also the new today shuold
 * > be in whole index not just per page"
 *
 * Asks (1) and (3) are one root cause seen twice, so this module removes the page from the
 * argument entirely:
 *
 * - **`Indexed` is gone.** The pager already states the window honestly (`N in window`, from
 *   `GET /api/listings/count`), and two numbers describing the same window on one screen is the
 *   duplication §T121 deleted for the FX pill.
 * - **`New (24h)` and `Price Drops` are counts the server publishes**, over the whole filtered
 *   feed: `new` from `/api/listings/count` (with `?new_hours=24`, the same predicate the
 *   `New (24h)` filter applies to `/api/listings`) and the window's `total` with
 *   `?price_drop=true` (the same predicate the `Price Drops` filter applies). The chip's number
 *   and the rows its filter serves are therefore the same count by construction — the card's
 *   acceptance test.
 *
 * Nothing here fetches or reads a row array: the inputs are the server's numbers. That is the
 * property `bannerStats.test.ts` pins first, because a page-counting implementation cannot have it.
 */

/** The window the `New (24h)` chip and the `New (24h)` filter both use, in hours. */
export const BANNER_NEW_WINDOW_HOURS = 24;

/**
 * What `App.tsx` hands `ScanBanner` (§T129). Both counted numbers are the **server's**, and both
 * were measured over the whole filtered feed; the page-shaped fields exist only so the tooltip can
 * be honest about what is on screen, and can only ever *confirm* the server's number.
 */
export interface BannerEvidence {
  /** `new` from `/api/listings/count?new_hours=24` — rows first seen in the last 24 h. */
  newLast24h: number | null;
  /** How many of those rows this page actually holds (the honesty clause in the tooltip). */
  pageNewRows: number;
  /** `total` from `/api/listings/count?price_drop=true` — rows whose price fell. */
  priceDrops: number | null;
  /** How many of those rows this page holds. */
  pagePriceDropRows: number;
}

/** One rendered chip: the number, the label, the scope in words, and the defensible tooltip. */
export interface BannerChip {
  /** The number to print, or `null` for "the server did not report it" — never a page count. */
  value: number | null;
  /** What the number is (`New (24h)`), always present so a blank number is still explained. */
  label: string;
  /** The scope, in words (§T33): `in the index` — the whole filtered feed, not the page. */
  scope: string;
  /** The chip's `title`. States what is counted, over which set, and from where. */
  tooltip: string;
  /** `value` as text, or `""` when there is no honest number to print. */
  chip: string;
}

/** `1 listing` / `506 listings`. */
function listingWord(n: number): string {
  return n === 1 ? "listing" : "listings";
}

/** A server count as a number, or `null` for anything that is not a usable count. */
function honestCount(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.trunc(value);
}

/**
 * The clause that tells the reader how much of the chip's number is on screen — or `""` when the
 * page cannot support any claim about it.
 *
 * It is deliberately one-directional: `pageRows >= value` may say "all of them are here" and
 * `pageRows === 0` may say "none of them are here", because both are *confirmations* of the
 * server's number. Anything else is left unsaid rather than guessed — the honesty clause must
 * never be the place a page count sneaks back in.
 */
function pageClause(value: number | null, pageRows: number): string {
  if (value === null || value === 0) return "";
  const rows = Number.isFinite(pageRows) ? Math.trunc(pageRows) : 0;
  if (rows >= value) return ` all ${value} of them are on this page.`;
  if (rows === 0) return " none of them are on this page.";
  return "";
}

/**
 * The `New (24h)` chip.
 *
 * `newLast24h` is `new` from `GET /api/listings/count?new_hours=24` — the count of rows, over the
 * **whole** filtered feed, that were first seen inside the last 24 hours. `pageNewRows` is how many
 * of those the current page holds, and it can only ever add the honesty clause above.
 *
 * With no count (a backend older than §T129) the chip goes **blank** and says why. It does not fall
 * back to the page: that fallback is the defect, and a silent one is the version nobody notices.
 */
export function newTodayChip(newLast24h: number | null | undefined, pageNewRows: number): BannerChip {
  const value = honestCount(newLast24h);
  const tooltip =
    value === null
      ? `New (${BANNER_NEW_WINDOW_HOURS}h): the backend did not report how many listings were first ` +
        `seen in the last ${BANNER_NEW_WINDOW_HOURS} hours, so nothing is claimed here. It is ` +
        `deliberately not the page's count — a page figure was the defect.`
      : `${value} ${listingWord(value)} — first seen in the last ${BANNER_NEW_WINDOW_HOURS} hours, ` +
        `counted by the server over the whole index (not the current page). It is the same ` +
        `${BANNER_NEW_WINDOW_HOURS}-hour window the "New (${BANNER_NEW_WINDOW_HOURS}h)" filter ` +
        `applies, so that filter serves exactly these rows.${pageClause(value, pageNewRows)}`;
  return {
    value,
    label: `New (${BANNER_NEW_WINDOW_HOURS}h)`,
    scope: "in the index",
    chip: value === null ? "" : String(value),
    tooltip,
  };
}

/**
 * The `Price Drops` chip.
 *
 * `priceDrops` is `total` from `GET /api/listings/count?price_drop=true` — the number of rows, over
 * the whole filtered feed, whose price is below its original price, which is exactly the predicate
 * the `Price Drops` filter applies to `/api/listings`. The old number was
 * `dedupedListings.filter(originalPrice > price).length`: the same predicate over the loaded page,
 * which is why it was as wrong as `New Today` and is fixed the same way rather than left beside it.
 */
export function priceDropsChip(priceDrops: number | null | undefined, pagePriceDropRows: number): BannerChip {
  const value = honestCount(priceDrops);
  const tooltip =
    value === null
      ? "Price drops: the backend did not report how many listings in this view are cheaper than " +
        "when they were first seen, so nothing is claimed here rather than printing the current page."
      : `${value} ${listingWord(value)} in this view are cheaper than their original price, counted ` +
        `by the server over the whole index (not the current page) — the same rows the ` +
        `"Price Drops" filter serves.${pageClause(value, pagePriceDropRows)}`;
  return {
    value,
    label: "Price Drops",
    scope: "in the index",
    chip: value === null ? "" : String(value),
    tooltip,
  };
}

/**
 * The two counted chips, produced **once** from one `BannerEvidence` (§T146).
 *
 * The owner, 2026-12-14: *"The header is too cramped, add the count of new and price drop to the
 * filter price drops."* … *"3. just move it, not copy/duplicate."*
 *
 * So the two numbers have exactly **one** producer. `FilterBar`'s panel rows call this, the header
 * no longer renders them at all, and because both sides go through `newTodayChip()` /
 * `priceDropsChip()` the number beside a switch is the number that switch's filter serves — the
 * §T129 property, extended to its second surface.
 *
 * **The unreached half is deleted, not left for later.** A function that formatted the counts for a
 * *header* would be the copy this card exists to remove, so there is no second producer anywhere:
 * the helper below is the only call site outside its own definition, and `App.tsx` never formats
 * either number (`bannerStats.test.ts` block (9) counts the call sites).
 */
export interface FilterCounts {
  /** The `New (24h)` count, for the `new` switch. `null` when the server did not report it. */
  new: BannerChip;
  /** The `Price Drops` count, for the `price_drop` switch. */
  priceDrops: BannerChip;
}

export function filterCounts(evidence: BannerEvidence): FilterCounts {
  return {
    new: newTodayChip(evidence.newLast24h, evidence.pageNewRows),
    priceDrops: priceDropsChip(evidence.priceDrops, evidence.pagePriceDropRows),
  };
}

/**
 * What the count beside a filter row says, or `""` when there is no honest number (§T146).
 *
 * `null` prints **nothing** — not a `0`, which would claim the filter serves no rows, and not a
 * page count, which is the §T129 defect. The chip helper already decides that (`chip: ""`), so this
 * only decides the punctuation, and the words stay in one place.
 */
export function filterCountBadge(count: BannerChip): string {
  return count.value === null ? "" : count.chip;
}

/**
 * The row's `title`: the filter's own hint **plus** the chip's tooltip, so a switch that now carries
 * a number still says what the number counts, over which set, and from where (§T33). With no count
 * to print the tooltip is still the chip's own "nothing is claimed here" sentence.
 */
export function filterCountTitle(count: BannerChip, hint: string): string {
  return count.tooltip ? `${hint} ${count.tooltip}` : hint;
}