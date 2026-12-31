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

/** The `localStorage` key for the toggle. Same `fi_*` convention as the other view filters. */
export const SOLD_FILTER_STORAGE_KEY = "fi_hide_sold";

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

/**
 * The classes a sold price takes: **struck through _and_ red** (§T168).
 *
 * The strike is §T61's (`line-through` is Tailwind's `text-decoration`); the red is the owner's
 * second request — *"for the thumbnail of the listing in the listings page, possible to just
 * desaturate it by 50% and make the price red."* Red is **added to** the strike, not swapped for
 * it: the card asked for both, and the strike is what survives a greyscale screenshot.
 *
 * **`text-rose-300!` — the important modifier is load-bearing, measured, not decoration.** Every
 * call site already carries its own colour (`text-slate-100` on the grid card, row and modal;
 * `text-white` / `text-emerald-400` on the compact card), and in the built stylesheet those rules
 * come **after** `.text-rose-300` in the utilities layer, so on equal specificity the *live* colour
 * wins and a plain `text-rose-300` here would render grey-white on three of the four surfaces and
 * never paint red at all. The trailing `!` is Tailwind v4's important form (the repo's Tailwind
 * 4.3.3 emits `.text-rose-300\!{color:var(--color-rose-300)!important}`), so the sold colour wins
 * wherever it is applied, in this constant's one place.
 *
 * `rose-300` is the app's established danger token (`App.tsx`, `BrandForm.tsx`, `NotifierPanel.tsx`,
 * … all use it for an error or a destructive control), and it is a **theme token, not a hex**:
 * `src/index.css` re-points `--color-rose-300` to `#be123c` under `html[data-theme="light"]`, so the
 * same class clears contrast on the light surface — §T127's rule (move the class, never a hex).
 */
export const SOLD_PRICE_CLASSES = "line-through text-rose-300!";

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

/**
 * Surfaces that rely on the struck price alone — **now: none** (§T168, owner 2026-12-24).
 *
 * §T61 put `grid` and `compact` here because a label on the photograph hid the thing being
 * scanned past. The owner has since reversed that for both, in his own words: *"just put the word
 * SOLD in the middle of the picture, don't outline it, thin red font SOLD is enough"* — and the
 * reason he gives is the opposite of hiding: *"just need to recognize from distance without
 * delay."* A word over the photo is exactly what §T61 removed and exactly what this ask wants
 * back, so the decision is a **reversal, recorded** rather than a constant quietly emptied. The
 * array stays (empty) because four surfaces are still enumerated and a future surface must still
 * choose a side.
 */
export const SOLD_STRUCK_PRICE_SURFACES: SoldSurface[] = [];

/** Surfaces that keep a visible textual marker — now all four (§T168's reversal of §T61). */
export const SOLD_MARKER_SURFACES: SoldSurface[] = ["grid", "compact", "list", "detail"];

/**
 * Does this surface show a visible textual marker for a sold item?
 *
 * **All four now do.** §T61's requirement 6 (*if a visible text marker is kept anywhere, it must
 * not sit over the image*) is the clause §T168's latest round reverses — see
 * `SOLD_MARKER_SURFACES` above and `SOLD_ON_PHOTO_CLASSES` below, which is the marker the owner
 * asked to have **on** the photograph. On `grid` and `compact` it is the whole word; on `list` and
 * `detail` it is the chip and the badge those surfaces already had.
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
 * The decoration classes a sold row gets on top of its own styling — **the border, and nothing
 * that touches the pixels inside the card.**
 *
 * §T168 shipped this as `"saturate-50 hover:saturate-100 border-dashed"`, and `saturate-50` on the
 * card **root** desaturated the card's *text* as well as its picture: a CSS `filter` applies to the
 * element and every descendant, so the price, the brand, the title and the chips were all pulled
 * 50% toward grey (measured in Chromium: `getComputedStyle(price).filter` walked up to the card root
 * and found `saturate(0.5)`; the listing row, which never carried this constant, was the only
 * surface whose text was unaffected). The owner, 2026-12-24: *"can we change the css desaturate over
 * teh picture only and not the text."*
 *
 * So the desaturation now lives **only** on the `<img>` (`SOLD_IMAGE_CLASSES`), which is where the
 * picture is and the only element whose children are nothing but pixels. This constant keeps the
 * dashed border, which is the surface's non-colour marker (§T54 b) and costs the text nothing.
 */
export const SOLD_SURFACE_CLASSES = "border-dashed";

/**
 * The **red line across the row**, in addition to the strike-through (§T168 follow-up).
 *
 * The owner, 2026-12-24: *"add a red line spanning the whole row? on top of the strike through."*
 * So the strike stays on the price (`SOLD_PRICE_CLASSES`) and this draws a second, separate rule
 * that spans the row that holds the price.
 *
 * It is an **absolutely positioned 2px bar pinned to the row's top edge** — `inset-x-0` spans the
 * container's full width, `top-0` sits just above the digits, and because it is out of flow it
 * shifts no layout by a pixel. It is a **background**, not a text decoration, so it never competes
 * in the cascade with a price element's own `text-*` colour (unlike `SOLD_PRICE_CLASSES`, which
 * needs its `!`), and `bg-rose-300` resolves through the same theme token as the red price —
 * `#be123c` under `html[data-theme="light"]` — so the line is legible on the light surface too.
 *
 * The host element must be `relative`; each surface adds that to the container the rule spans
 * (the card's price footer, the compact card's price row, the modal's price panel, and the listing
 * row itself — where "the row" is literally the whole row).
 */
export const SOLD_PRICE_RULE_CLASSES =
  "pointer-events-none absolute inset-x-0 top-0 z-10 h-0.5 bg-rose-300";

/**
 * The image treatment: **a quarter desaturated**, released on hover (§T168).
 *
 * §T54 shipped `grayscale` (100%), §T168's first pass made it 50%, and on 2026-12-24 the owner
 * asked for **25%** — *"desaturate it to 25%"* — so the photograph keeps most of its colour and
 * the sold state is carried by the price, the rule and the wash below rather than by the picture
 * going grey.
 *
 * `grayscale-25` is Tailwind v4's **static** partial utility; the repo's own Tailwind (4.3.3)
 * emits it as `.grayscale-25{--tw-grayscale:grayscale(25%);filter:…}` — verified in the compiler
 * again at this step, not carried over from memory, and the arbitrary forms `grayscale-[25%]` /
 * `grayscale-[.25]` are **still not emitted**, so they remain rejected.
 *
 * `group-hover:grayscale-0` is **kept**: the release has been in every version of this treatment
 * (100% → 50% → 25%) and removing it is a behaviour change nobody asked for.
 *
 * **This constant is the single source for the three thumbnail surfaces** (grid, compact, list).
 * They read it through one ternary each; the expanded/detail modal deliberately does **not** — see
 * `SOLD_DETAIL_IMAGE_CLASSES` below.
 */
export const SOLD_IMAGE_CLASSES = "grayscale-25 group-hover:grayscale-0";

/**
 * The **`SOLD` word printed across the middle of the photograph** (§T168, owner 2026-12-24).
 *
 * Verbatim: *"just put the word SOLD in the middle of the picture, don't outline it, thin red font
 * SOLD is enough, readability not big issue, just need to recognize from distance without delay."*
 *
 * So this is deliberately **not** the §T54 chip: no `bg-*`, no `border`, no `backdrop-blur`, no
 * solid plate behind it — a plate is what the owner means by "outline" and it is what §T61 removed
 * for hiding the product. It is a thin (`font-light`), red word sitting on the photo.
 *
 * **It is sized to fill the row, and it scales with the tile — both by container query.**
 *
 * The size: the owner, 2026-12-24 (later still) — *"scale up SOLD so it take up the width of the
 * line."* So the value is not chosen by eye, it is **measured to the line**. A sweep of the glyph
 * width against the red rule's width, on the real rendered element, found the crossing at
 * **`27cqw`**: SOLD measures **302.4 px against a 305 px line** on the grid card (99.2%) and
 * **201 px against a 200 px line** on the compact tile (100.5%). At that size it does not wrap and
 * does not clip — the word is ~90 px tall in a 337 px box, and ~60 px in a 226 px box. (24cqw
 * leaves a visible 34 px gutter, 28cqw starts to overrun; 27cqw is the last value that fits.)
 *
 * The axis: a `sm:`/`md:` pair scales with the *viewport*, which is the wrong one — the same
 * viewport renders a 337 px grid card, a 226 px compact tile and (at 18 columns) a 58 px tile. So
 * the picture's box carries `@container` (`container-type: inline-size`) and the word is sized in
 * **`cqw`**, a percentage of *that box's* width. Verified in this repo's Tailwind (4.3.3):
 * `@container` emits `container-type: inline-size` and `text-[27cqw]` emits `font-size: 27cqw`; a
 * `cqw` length with no container ancestor silently falls back to the *viewport*, which is why the
 * host is asserted, not just described.
 *
 * **Proportional, not absolute:** because both the glyphs and the line are fractions of the same
 * box, "fills the line" holds at every tile size — the ratio is what is pinned, not a pixel value.
 *
 * **The tracking is tighter and the word is optically centred.** `tracking-[0.15em]` (was 0.3em —
 * the owner called the spacing too wide) and `-mr-[0.15em]`, because `letter-spacing` adds its gap
 * *after* the last letter too, so a centred tracked word sits half a gap left of true centre; the
 * negative end-margin cancels exactly that. `leading-none` keeps the single line's box tight.
 *
 * **The colour is the owner's `#FF337F`**, given literally on 2026-12-24 (*"make the color
 * FF337F"*), so it is a hex and not the `rose-300` token the price and the rule still use. That is
 * a deliberate exception to §T127's *move the class, never a hex*: §T127's rule protects a shade
 * that was *chosen by accident* from drifting; this one was chosen by the owner and must not drift
 * with the palette. The trailing `!` is the same load-bearing important modifier the price carries,
 * because the surrounding card sets its own colours. Contrast on the light theme (white behind the
 * photo's own pixels) is **3.48:1**, under the 4.5:1 body-text floor and above the 3:1 large-text
 * floor — acceptable here on the owner's own stated terms (*"readability not big issue"*) and at
 * 27cqw, which is always large text; it is recorded rather than hidden. (Earlier revisions of this
 * comment said 3.73:1; that was an arithmetic slip, and 3.48:1 is the WCAG 2.x relative-luminance
 * figure for `#FF337F` on `#ffffff` — 3.22:1 on the `#f4f6f9` canvas. The conclusion does not move:
 * it is still above 3:1 and still below 4.5:1.)
 *
 * The host must be `relative` + `@container` and the word `absolute inset-0` + flex-centred, so it
 * sits over the picture without entering the layout. `pointer-events-none` because the tile and the
 * card are themselves click targets.
 */
export const SOLD_ON_PHOTO_CLASSES =
  "pointer-events-none absolute inset-0 z-10 flex items-center justify-center " +
  "-mr-[0.15em] text-[27cqw] leading-none font-light tracking-[0.15em] uppercase text-[#FF337F]!";

/**
 * The word itself, for the on-photo marker. Same string as `SOLD_BADGE_LABEL` on purpose — one
 * word, one spelling, so a reader never sees two different words for one state.
 */
export const SOLD_ON_PHOTO_LABEL = SOLD_BADGE_LABEL;

/**
 * The image treatment for the **expanded detail modal**: none (§T168, the owner's first ask).
 *
 * Verbatim, 2026-12-23: *"for sold items, when expanded, don't make it grayscale, have the sold
 * overlay panel is good enough."* The modal already carries two textual markers on a one-item
 * screen — the `SOLD` bar over the photo (`#badge-sold-modal-<id>`, `role="status"`) and the dashed
 * `SOLD_DETAIL_NOTE` panel below it — so the photograph itself renders in full colour.
 *
 * Exported as an **explicit empty string** rather than left as nothing at the call site: the
 * surface decision stays in this module (where `SOLD_MARKER_SURFACES` and `showsSoldMarker()` live)
 * instead of becoming a fact only a component's source can tell you, and a future card that wants a
 * treatment here has one obvious place to add it. `soldState.test.ts` asserts the modal applies
 * exactly this.
 */
export const SOLD_DETAIL_IMAGE_CLASSES = "";

/**
 * The dimming a sold surface applies to its *content* (not the card itself).
 *
 * Kept separate from `SOLD_SURFACE_CLASSES` on purpose: the card root already carries the
 * seen-state `opacity-85`, and two `opacity-*` utilities on one element are not additive — the
 * later one in the stylesheet wins, so a sold+seen card would have silently dropped one of the
 * two states. Dimming an inner wrapper instead keeps both visible no matter the order.
 */
export const SOLD_CONTENT_CLASSES = "opacity-70 group-hover:opacity-100";