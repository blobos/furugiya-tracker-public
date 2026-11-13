import type { ListingItem } from "../types";

/**
 * What a listing's availability means in the UI (TASKS.md §T54).
 *
 * The premise of the card was *"mercari is listing sold items even from half a year ago"*
 * and it measured out as two separate facts, only one of which was a defect:
 *
 * 1. **Nothing to purge.** The `listings` table spans 12 days (2026-10-30 .. 2026-11-11) and
 *    `LISTING_RETENTION_DAYS` is 180, so retention has never deleted a row and a *full scan*
 *    does not delete either — `run_scan()` re-reads pages and `upsert_listing()` UPDATEs
 *    (`price`, `last_seen_at`, `is_sold`). `database.apply_retention()` is the only deleter and
 *    it is purely age-based.
 * 2. **`is_sold` was collected and never rendered.** `listings.is_sold` is populated by the
 *    scrapers (`mercari.py` reads `ITEM_STATUS_ON_SALE`, `kindal.py` reads `available`, …),
 *    `get_recent_listings()` returns it through `SELECT l.*`, but `src/App.tsx`'s mapper
 *    dropped it and `ListingItem.isSold` had no reader anywhere in `src/`. 13,498 sold rows
 *    and 20,619 live rows were therefore indistinguishable.
 *
 * Sold rows stay **visible and searchable on purpose** — the user's own words: *"i guess this
 * is fine for user to see past pricing for similar items. so i guess we just need to add a
 * sold/removed listing indicator."* So this module never filters; it only labels, and the one
 * optional narrowing is `matchesSoldFilter()`, driven by the user's toggle.
 *
 * Pure data in / data out, no DOM and no React, so `soldState.test.ts` can pin it with `tsx`
 * inside `docker build --target check .` — the same reason `utils/productCategories.ts` and
 * `utils/columns.ts` live here.
 */

/**
 * How the feed treats sold rows. **`'show'` is the default** and is treated as authoritative:
 * it is what a first-time browser gets, and what "Clear all filters" returns to.
 *
 * Two values, not three: there is no *"only sold"* mode, because the card's job is to make
 * sold rows legible *where they are*, not to turn the feed into a sales archive.
 */
export type SoldFilter = "show" | "hide";

/** The default the filter resets to — sold rows are useful price history (§T54). */
export const DEFAULT_SOLD_FILTER: SoldFilter = "show";

/** The `localStorage` key for the toggle. Same `jdf_*` convention as the other view filters. */
export const SOLD_FILTER_STORAGE_KEY = "jdf_hide_sold";

/**
 * Read a persisted preference without trusting it.
 *
 * Only the exact boolean `true` hides sold rows; anything else (missing key, `"false"`, junk,
 * a value written by a future build) leaves them **shown**, because showing is the default and
 * a corrupt preference must never silently remove 13k rows from the feed.
 */
export const toSoldFilter = (value: unknown): SoldFilter => (value === true ? "hide" : "show");

/** The next state for the FilterBar toggle — one click, two states. */
export const toggleSoldFilter = (current: SoldFilter): SoldFilter =>
  current === "hide" ? "show" : "hide";

/**
 * Is this row unavailable at its source?
 *
 * Deliberately a **strict** read of `isSold === true`. The field is `isSold?: boolean`, and a
 * row from an older cached snapshot or a platform that does not report availability carries
 * `undefined` — that is "unknown", not "sold". Guessing `true` from a missing value would
 * mislabel live stock, which is the expensive direction to be wrong in.
 */
export const isSoldListing = (item: Pick<ListingItem, "isSold">): boolean => item.isSold === true;

/**
 * The row predicate for the *Hide sold* toggle.
 *
 * With `filter === 'show'` **every** row passes, sold or not: the default must not narrow
 * anything. With `'hide'`, only rows positively marked sold are dropped; unknown stays.
 */
export const matchesSoldFilter = (
  item: Pick<ListingItem, "isSold">,
  filter: SoldFilter
): boolean => filter === "show" || !isSoldListing(item);

/** The word the badge renders. Text first, colour second — never colour alone (§T54 b). */
export const SOLD_BADGE_LABEL = "SOLD";

/** One-line what-it-means, used as the badge's `title` on every surface. */
export const SOLD_BADGE_HINT =
  "Sold at the source: the marketplace reports this item as no longer available. " +
  "Kept in the feed so its price stays useful for comparison.";

// ---------------------------------------------------------------------------
// §T61 — the struck price, and where a textual marker is still allowed
// ---------------------------------------------------------------------------
//
// The user's request: *"for sold, just strike out the price, the label is blocking too much of
// the picture."* On the two photograph-led surfaces (grid card, compact card) the SOLD chip /
// ribbon sat **on the product photo**, which is the one thing a listing is judged by. It is gone
// from there; the sold state is carried by the price itself.
//
// A struck price is a **visual** cue only — `line-through` is a CSS decoration, so a screen
// reader still announces the bare number. `soldPriceLabel()` therefore produces the string every
// price element carries as its `aria-label`, and `soldPriceAccessibleText()` is the plain-text
// form the suite asserts on: `"13,000 yen, sold"`.

/** The one class that strikes a sold price through. `line-through` is Tailwind's `text-decoration`. */
export const SOLD_PRICE_CLASSES = "line-through";

/** The word a sold price's accessible name ends with — lower-case, because it is read mid-sentence. */
export const SOLD_PRICE_ANNOUNCEMENT = "sold";

/**
 * The accessible name for a sold price: `<formatted price>, sold`.
 *
 * Takes the already-formatted string (so the module stays free of `formatCurrency` and of the
 * currency pair, §T53), and never doubles a trailing full stop. A live listing gets **no**
 * `aria-label` at all, so it is announced exactly as before this card — that is what keeps a
 * normal listing indistinguishable (§T61 acceptance e).
 */
export const soldPriceLabel = (formattedPrice: string): string => {
  const price = formattedPrice.trim().replace(/[.,\s]+$/, "");
  return `${price}, ${SOLD_PRICE_ANNOUNCEMENT}`;
};

/**
 * The same accessible name in plain words, for a human reading a test or a manual audit.
 *
 * `"13,000 yen, sold"` — the currency is spelled out because `¥13,000` is what a speech
 * synthesiser would otherwise have to guess at. The digits are always the plain-ASCII form so the
 * result is stable in any locale (`ja-JP` formats with `,` here, but a locale with `,` as the
 * decimal mark would not).
 */
export const soldPriceAccessibleText = (amount: number, currencyLabel = "yen"): string => {
  const safe = Number.isFinite(amount) ? Math.round(amount) : 0;
  return soldPriceLabel(`${safe.toLocaleString("en-US")} ${currencyLabel}`);
};

/**
 * The surfaces where a sold item still shows a **visible textual marker**, and those that rely on
 * the struck price alone (§T61 requirement 4 — decided here, once, instead of in prose).
 *
 * - `grid`    — a photograph in a grid of photographs: **struck price only**. Any marker would
 *               sit on the picture, which is what the request was about.
 * - `compact` — a photograph in a tile of photographs: **struck price only**, for the same reason.
 * - `list`    — a text row with no image to block: keeps a small inline marker beside the
 *               platform/brand chips, plus the struck price.
 * - `detail`  — one item on screen at a time, so a badge cannot hide another listing: keeps the
 *               bar on the photo and the `SOLD_DETAIL_NOTE` sentence, plus the struck price.
 *
 * Kept as data (not a comment) so `soldState.test.ts` can assert the decision rather than trust it.
 */
export type SoldSurface = "grid" | "compact" | "list" | "detail";

/** Surfaces that rely on the struck price alone — no marker is painted anywhere on them. */
export const SOLD_STRUCK_PRICE_SURFACES: SoldSurface[] = ["grid", "compact"];

/** Surfaces that keep a visible textual marker, and the reason each may. */
export const SOLD_MARKER_SURFACES: SoldSurface[] = ["list", "detail"];

/**
 * Does this surface show a visible textual marker for a sold item?
 *
 * Requirement 6 of the card: *if a visible text marker is kept anywhere, it must not sit over the
 * image.* `list` and `detail` are the only callers allowed to answer `true`, and neither draws it
 * over a product photo — the list puts it in the chip row, the modal beside a one-item photograph.
 */
export const showsSoldMarker = (surface: SoldSurface): boolean =>
  SOLD_MARKER_SURFACES.includes(surface);

/** Every surface, in one list — so a new surface cannot be added without deciding for it. */
export const SOLD_SURFACES: SoldSurface[] = [...SOLD_STRUCK_PRICE_SURFACES, ...SOLD_MARKER_SURFACES];

/** The detail modal's longer explanation — the same fact, with what to do about it. */
export const SOLD_DETAIL_NOTE =
  "Sold or no longer available at the source. The listing stays here so you can compare " +
  "against it, but the View link may no longer complete a purchase.";

/** The FilterBar toggle's label, per state — the control states which way it is set. */
export const soldFilterLabel = (filter: SoldFilter): string =>
  filter === "hide" ? "Hide sold" : "Sold shown";

/** The toggle's tooltip, per state. Spells out that hiding is the non-default. */
export const soldFilterHint = (filter: SoldFilter): string =>
  filter === "hide"
    ? "Sold items are hidden. Click to show them again — they are useful as price history."
    : "Sold items are shown and marked SOLD. Click to narrow the feed to live stock only.";

/** How many of the given rows the indicator would mark — the `N sold` count on the toggle. */
export const countSoldListings = (items: Array<Pick<ListingItem, "isSold">>): number =>
  items.reduce((total, item) => total + (isSoldListing(item) ? 1 : 0), 0);

/**
 * The opacity/decoration classes a sold row gets on top of its own styling.
 *
 * A *reduced-opacity treatment* is one of the two non-colour signals the card asks for (§T54 b);
 * the other is the word. `grayscale` on the thumbnail is a third, so the marking survives a
 * colour-blind reader, a greyscale screenshot and a high-contrast theme alike.
 */
export const SOLD_SURFACE_CLASSES = "saturate-50 hover:saturate-100 border-dashed";

/**
 * The image treatment: fully desaturated until hover. `grayscale` is the strongest non-colour
 * signal available to a thumbnail, and it is released on hover so the photo is still inspectable.
 */
export const SOLD_IMAGE_CLASSES = "grayscale group-hover:grayscale-0";

/**
 * The dimming a sold surface applies to its *content* (not the card itself).
 *
 * Kept separate from `SOLD_SURFACE_CLASSES` on purpose: the card root already carries the
 * seen-state `opacity-85`, and two `opacity-*` utilities on one element are not additive — the
 * later one in the stylesheet wins, so a sold+seen card would have silently dropped one of the
 * two states. Dimming an inner wrapper instead keeps both visible no matter the order.
 */
export const SOLD_CONTENT_CLASSES = "opacity-70 group-hover:opacity-100";