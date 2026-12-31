/**
 * Navigation *inside* the Brand Links & Pulls page (TASKS.md §T115).
 *
 * The page is one brand card per catalogue row, each card six platform rows (§T100), and the
 * list is the LIVE catalogue — `GET /api/brands` filtered to `is_active` (§T86), refetched on
 * entering the page and after a Brands-page write. Measured 2026-12-03: **51 active brands**,
 * so the page is ~51 cards x 6 rows ~ 306 rows of dense markup and needs no help being long.
 *
 * What it had was no navigation at all:
 *
 *   - the only narrowing control is a free-text filter (`searchTerm`), which is useful when you
 *     know the spelling and useless when you want to **browse** — and it *unmounts* every card it
 *     does not match, so you cannot flick through the list either;
 *   - nothing on the page was `sticky` (`grep -n 'sticky' src/App.tsx` -> **0 hits** before this
 *     card), so once you scroll to the 40th brand there is no control on screen at all.
 *
 * The user's decision, 2026-11-30, verbatim: *"either collapsible brands or a pills that scroll
 * to brand and a button to scroll back to top that's always in frame. I'm leaning towards the
 * latter, of course when new brands are added it'll have to appear here too."* He picked the
 * second. **Collapsible cards are not an option here** — that was considered and rejected, and
 * re-opening it is out of scope.
 *
 * **Why this module exists at all.** There is no DOM test runner in this repo — `package.json`
 * has no jsdom, no vitest, no testing-library, and `docker build --target check .` is
 * `tsc --noEmit` plus a chain of `tsx` suites that assert pure data. So every decision that can
 * be made without a browser is made *here*, as a pure function or a constant, and `App.tsx` only
 * glues: it renders `brandNavEntries(catalogBrands)` and calls `brandAnchorId(brand)` for the
 * card's own `id`. Nothing in this file imports React, the catalogue, or an HTTP client.
 *
 * **The one hard constraint the user attached: "when new brands are added it'll have to appear
 * here too."** That is satisfied by *derivation*, not by bookkeeping: the pills are built from the
 * same array the cards are built from, so a new brand needs no second list, no cache and no
 * co-ordination. A `MASTER_CATALOG` import, a `useState` initialiser or a `localStorage` snapshot
 * here would reproduce §T86's defect on the very page §T86 was written for. The suite asserts
 * this by reading this file's own source for those names.
 */

/* ---------------------------------------------------------------------------
 * 1. The one place an anchor id is spelled
 * -------------------------------------------------------------------------*/

/**
 * The DOM id prefix every brand card carries. One constant, so a pill cannot point at a spelling
 * the card does not use — that drift is the whole reason `brandAnchorId()` exists.
 */
export const BRAND_ANCHOR_PREFIX = "catalog-brand-";

/**
 * The DOM id of the top of the page — shared by the back-to-top control and nothing else.
 *
 * It is a constant rather than an inline string at the call site so the control and the element
 * it scrolls to cannot disagree about it (§T115's "the call site has no branch to get wrong",
 * applied to the one string both ends need).
 */
export const TOP_ANCHOR_ID = "brand-page-top";

/** The id the pill for an anchor carries. Derived, never typed twice. */
export const pillDomId = (anchorId: string): string =>
  anchorId.startsWith(BRAND_ANCHOR_PREFIX)
    ? `pill-${anchorId}`
    : `pill-catalog-brand-${anchorId}`;

/** A `GET /api/brands` row, as much of it as navigation reads. Every key is optional. */
export interface BrandNavRow {
  id?: number | string | null;
  name?: string | null;
  japanese_name?: string | null;
}

/**
 * The card header's fallback, in **one** place.
 *
 * Before this card `App.tsx` wrote `String(brand.name ?? "").trim() || "(unnamed brand)"` inline
 * on the card, and a pill would have had to write it again — two spellings of one placeholder is
 * how a pill ends up saying "Unnamed" while the card it jumps to says "(unnamed brand)".
 */
export const UNNAMED_BRAND_LABEL = "(unnamed brand)";

/**
 * The id a brand's card carries, or `null` when the brand has no usable id.
 *
 * `null` is the important half. A brand with no numeric id used to get a POSITIONAL anchor
 * (`catalog-brand-<brandIndex>`), which changes the moment another brand is added, sorts ahead of
 * it, or is filtered out — i.e. exactly the anchor a saved link or a pill must never hold. So the
 * rule is: **a brand with no stable anchor gets no anchor and no pill**, rather than a pill that
 * points at whatever row happens to be 37th today.
 *
 * `1`/`"12"` are the accepted shapes, because `GET /api/brands` serves an integer and a form field
 * can carry its decimal string. `0`, negative, `""`, `null`, `"x"` and `NaN` are all "no id" —
 * `brands.id` is a SQLite rowid, which starts at 1, so `0` is not a brand either.
 */
export const brandAnchorId = (brand: BrandNavRow | null | undefined): string | null => {
  const raw = brand?.id;
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "string" && raw.trim() === "") return null;
  const id = Number(raw);
  if (!Number.isFinite(id) || !Number.isInteger(id) || id <= 0) return null;
  return `${BRAND_ANCHOR_PREFIX}${id}`;
};

/* ---------------------------------------------------------------------------
 * 2. The pill list
 * -------------------------------------------------------------------------*/

/** One pill: what it says, where it jumps, and the two ids it needs to do that. */
export interface BrandNavEntry {
  /** The brand's numeric id — the only stable identity a pill can carry. */
  id: number;
  /** The card's DOM id (and the scroll target, via `scrollTarget()`). */
  anchorId: string;
  /** The pill's own DOM id. */
  pillId: string;
  /** The words on the pill — the SAME fallback the card header uses (`brandDisplayLabel`). */
  label: string;
  /** The catalogue's Japanese spelling, `""` when it has none. */
  japaneseName: string;
}

/** What a card header and its pill both call, so the two never read differently. */
export const brandDisplayLabel = (brand: BrandNavRow | null | undefined): string =>
  String(brand?.name ?? "").trim() || UNNAMED_BRAND_LABEL;

/**
 * The pills, **in the order the cards are rendered** — never sorted.
 *
 * The cards are not sorted (the page renders `catalogBrands` as the server sent it), and a pill
 * list that alphabetised would jump *somewhere*, which is worse than no pill at all: the user
 * would learn not to trust the row. So the input order is the output order, and the suite pins it
 * with names whose alphabetical order differs from their id order.
 *
 * Brands with no usable id are **skipped**, not given a positional fallback — see
 * `brandAnchorId()`. A skipped brand still renders its card; it just has no pill and (because
 * `App.tsx` reads the same helper for the card's `id`) no anchor either.
 *
 * No caching, no module state: pass a narrowed list and you get a narrowed row (§T115's test 9).
 */
export const brandNavEntries = (brands: readonly BrandNavRow[] | null | undefined): BrandNavEntry[] => {
  const entries: BrandNavEntry[] = [];
  for (const brand of brands ?? []) {
    const anchorId = brandAnchorId(brand);
    if (anchorId === null) continue;
    entries.push({
      id: Number(brand?.id),
      anchorId,
      pillId: pillDomId(anchorId),
      label: brandDisplayLabel(brand),
      japaneseName: String(brand?.japanese_name ?? "").trim(),
    });
  }
  return entries;
};

/* ---------------------------------------------------------------------------
 * 3. Two pills can read the same — so name them apart
 * -------------------------------------------------------------------------*/

/**
 * Whether any two entries share a displayed label.
 *
 * 116 stored spellings over 90 case-folded brands (§T37) means two catalogue rows *can* read the
 * same, and a row of two identical pills is a row where one of them is decoration. This is the
 * pure predicate that decides whether disambiguation is needed at all, so a unique-label list
 * gains no suffix.
 */
export const hasDuplicateLabels = (entries: readonly BrandNavEntry[]): boolean => {
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.label)) return true;
    seen.add(entry.label);
  }
  return false;
};

/**
 * The suffix that tells one same-labelled pill from another: `""` when the label is unique, the
 * Japanese name when it is not, and `#<id>` when there is no Japanese name to use — or when the
 * Japanese name is itself shared, which would leave two pills reading the same again.
 *
 * Always `""` for a unique label, so the common case stays clean: the disambiguator is a fix for a
 * collision, not a decoration every pill wears.
 */
export const pillDisambiguator = (
  entry: BrandNavEntry,
  entries: readonly BrandNavEntry[]
): string => {
  const sameLabel = entries.filter((other) => other.label === entry.label);
  if (sameLabel.length < 2) return "";
  if (entry.japaneseName) {
    const sameJapanese = sameLabel.filter((other) => other.japaneseName === entry.japaneseName);
    if (sameJapanese.length < 2) return entry.japaneseName;
  }
  return `#${entry.id}`;
};

/**
 * The pill's **accessible name** — what a screen reader announces and what the suite asserts is
 * distinct. Built from the label plus `pillDisambiguator()`, so two pills that read the same on
 * screen still announce differently; the visible text is the label alone (a 40px pill has no room
 * for `#17`, and the tooltip carries the Japanese name).
 */
export const pillAccessibleName = (
  entry: BrandNavEntry,
  entries: readonly BrandNavEntry[]
): string => {
  const suffix = pillDisambiguator(entry, entries);
  return suffix ? `Jump to ${entry.label} (${suffix})` : `Jump to ${entry.label}`;
};

/**
 * The sticky row's accessible name, from its size — `Jump to one of 51 brands`.
 *
 * `""` for an empty row means **render nothing**: the page already has a sentence for loading,
 * for a failed read and for an empty/no-match catalogue, and a pill row for zero brands would be a
 * second, contradictory answer to the same question.
 */
export const describePillRow = (count: number): string => {
  const total = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  if (total === 0) return "";
  if (total === 1) return "Jump to the brand";
  return `Jump to one of ${total} brands`;
};

/* ---------------------------------------------------------------------------
 * 4. Scrolling: one target, one behaviour
 * -------------------------------------------------------------------------*/

/**
 * The selector a control scrolls to, or `null` for an empty id.
 *
 * `null` rather than `"#"` so the call site has no branch to get wrong: a control that would have
 * jumped to the top of the document by accident cannot be written without noticing the `null`.
 */
export const scrollTarget = (anchorId: string | null | undefined): string | null => {
  const id = String(anchorId ?? "").trim();
  return id ? `#${id}` : null;
};

/**
 * The scroll behaviour, from whether the user asked for reduced motion.
 *
 * A function because the decision is then testable without a DOM (the repo has none), and because
 * a 300-row smooth scroll is precisely the motion `prefers-reduced-motion: reduce` exists to stop.
 * Measured before this card: `grep -rn 'prefers-reduced-motion' src/` -> **0 hits**, so there is no
 * earlier convention to follow and this is where one starts.
 */
export const scrollBehaviour = (reducedMotion: boolean): ScrollBehavior =>
  reducedMotion ? "auto" : "smooth";

/** The media query `App.tsx` asks the browser. One spelling, so a typo cannot silently disable it. */
export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

/* ---------------------------------------------------------------------------
 * 5. The back-to-top control
 * -------------------------------------------------------------------------*/

/** The control's one DOM id — pinned, so a second copy of the control is visible in a diff. */
export const BACK_TO_TOP_ID = "btn-brand-page-top";

/** What it announces. It names the list, because "Top" alone is ambiguous on a page of cards. */
export const BACK_TO_TOP_LABEL = "Back to the top of the brand list";

/**
 * How far down the page the user has to be before the control appears.
 *
 * It is one control rendered once (§T41's precedent — do not write it twice), and it appears only
 * after the user has scrolled, because a "go up" button at the top of the page is a control that
 * cannot do anything: the same defect §T121 deleted from the toolbar, where a pill offered a
 * refresh that could not refresh. 240px is a little over one card, so the button is there by the
 * time the first brand is behind you.
 */
export const BACK_TO_TOP_THRESHOLD_PX = 240;

/** Whether the control belongs on screen at this scroll offset. */
export const showBackToTop = (scrollY: number): boolean =>
  Number.isFinite(scrollY) && scrollY > BACK_TO_TOP_THRESHOLD_PX;

/* ---------------------------------------------------------------------------
 * 6. The layout constants the JSX uses
 * -------------------------------------------------------------------------*/

/**
 * The sticky row: **the pills WRAP onto as many lines as they need, and there is no scrollbar.**
 *
 * This is the owner's call, taken after seeing the first build: *"can we add have it wrap around
 * instead of horizontal scroll bar, if grid is better then that's also fine too"* (2026-12-03).
 * The first build kept the row to ONE line and let the strip scroll, because wrapping had been
 * measured as unsafe — and **that measurement was right about the symptom and wrong about the
 * cause**. Recorded honestly, because it is why this constant changed shape:
 *
 * | mechanism | row height at 1280x900 | the 40th pill's card | verdict then | verdict now |
 * | --- | --- | --- | --- | --- |
 * | `flex-wrap` + a FIXED `scroll-mt-16` | **206px** (5 lines) | `cardTop 64` vs `barBottom 206` — behind the bar | REFUSED | REFUSED |
 * | `flex-nowrap` + `overflow-x-auto` | 44px (1 line) | `cardTop 64` vs `barBottom 44` — clear | CHOSEN | replaced |
 * | `flex-wrap` + a **measured** scroll offset | **206px** (5 lines) | `cardTop = barBottom + gap` — clear | — | **CHOSEN** |
 *
 * The bug was never wrapping; it was that `scroll-mt-16` is a **compile-time constant** (64px) while
 * the bar's height is a **runtime value** that grows as the viewport narrows and the catalogue
 * grows. Wrapping only exposed it — a fixed offset is wrong for *any* bar that can end up taller
 * than the number somebody guessed. So the offset is now measured from the live bar
 * (`scrollOffsetPx()` below, fed by `App.tsx`), and the jump lands clear at every width.
 *
 * **Why wrap beats a scrollbar, now that both work.** The bar is `sticky`, so it is in frame for the
 * whole page: a horizontal strip is then a *second* scrolling surface inside a page that already
 * scrolls, it hides whichever brands are off to the right until you drag it, and at 51 pills the
 * strip is ~4,800px wide — a 375px viewport sees about **4 of 51** with no hint that 47 more exist.
 * Wrapped, every pill is on screen at once and the row reads as an index of the catalogue, which is
 * what the owner asked for. (`grid` was the owner's alternative: `flex-wrap` gives the same result
 * with no column count to tune, and it degrades to one column at 375px with no media query.)
 *
 * **§T46 is still intact**, and this is the half that matters: with `flex-wrap` and no
 * `overflow-x-auto`, nothing overflows at all, so `document.documentElement.scrollWidth -
 * window.innerWidth` is **0** at 375px *and* `row.scrollWidth === row.clientWidth` — the bar
 * neither scrolls nor widens the document.
 *
 * `sticky top-0` is honest because nothing above it is sticky: measured 2026-12-03,
 * `grep -n 'sticky' src/App.tsx` -> **0 hits**, and the `<header>` is a plain block that scrolls
 * away. So this row is the first sticky element on the page.
 *
 * **The row is ALSO capped in height, and scrolls VERTICALLY when it hits the cap.** This is the
 * second half of the measurement above and it is why wrapping is safe at 375px: a sticky bar that
 * is `sticky` is in frame for the whole page, so an uncapped wrapped bar at 51 pills measured
 * **694px tall on a 700px viewport (21 lines)** — every pill on screen, and no room left to read
 * the card it jumped to. `max-h-[45vh] overflow-y-auto` keeps the owner's wrap (there is still no
 * horizontal scrollbar anywhere) while bounding the bar at ~45% of the screen; the pills past the
 * cap are reached by scrolling the bar itself, which is a normal, vertical, visible scroll.
 * The jump is unaffected either way, because the offset is measured from whatever height the bar
 * ends up (`scrollOffsetPx()`), not assumed.
 */
export const PILL_ROW_CLASSES =
  "sticky top-0 z-30 -mx-1.5 sm:-mx-3 px-1.5 sm:px-3 py-2 " +
  "bg-[#11141b]/95 backdrop-blur-md border-b border-[#1f2430] " +
  "flex flex-wrap items-center gap-1.5 max-h-[45vh] overflow-y-auto";

/** The bar's height cap, as data — `45` is the number of `max-h-[45vh]` above. */
export const PILL_ROW_MAX_VIEWPORT_FRACTION = 45 as const;

/**
 * The row's overflow decision, as data: **wrap**. No scrollbar and no `overflow-x-auto`; the pills
 * take as many lines as they need and every one of them is on screen.
 */
export const PILL_ROW_OVERFLOW_RULE = "wrap" as const;

/**
 * One pill. `shrink-0` keeps flex from squashing it; `max-w-full` and `truncate` keep a single
 * over-long name from widening the row past the viewport — the only way one pill could still break
 * §T46.
 */
export const PILL_CLASSES =
  "shrink-0 max-w-full px-2.5 py-1 rounded-full text-[11px] font-medium border border-[#2b354c] " +
  "bg-[#161b26] hover:bg-[#232b3d] hover:border-slate-500 text-slate-200 hover:text-white " +
  "transition-colors truncate";

/**
 * The gap a jump leaves between the bottom of the sticky bar and the top of the card it lands on,
 * in CSS pixels — one number, so the offset and the assertion that checks it cannot disagree.
 *
 * 12px reads as "the bar ends, the card begins" rather than as a card touching the bar.
 */
export const SCROLL_OFFSET_GAP_PX = 12;

/**
 * The scroll offset a jump must use, from the bar's **measured** height.
 *
 * `null`/`undefined` (or anything not a finite positive number) is **no bar**: a jump with no bar in
 * frame needs no offset, and an unmeasured bar must not become `NaN`, which
 * `scroll-margin-top` silently drops. A zero-height bar is the same case — the caller's
 * measurement already includes the bar's padding, so a zero measurement means it is not rendered.
 *
 * Rounded **up**, because a fractional offset that lands 0.4px early still puts the header under
 * the bar.
 */
export const scrollOffsetPx = (barHeight: number | null | undefined): number => {
  if (typeof barHeight !== "number" || !Number.isFinite(barHeight) || barHeight <= 0) return 0;
  return Math.ceil(barHeight) + SCROLL_OFFSET_GAP_PX;
};

/**
 * The inline style a brand card carries so `scrollIntoView()` clears the bar.
 *
 * **A measured value, not a class**, and that is the fix for the defect the first build hit: a
 * Tailwind `scroll-mt-16` is fixed at build time, and the bar's height is whatever the viewport and
 * the catalogue make it at run time. `scroll-margin-top` is the property that makes a jump land
 * *below* a sticky element, so it is fed the live number. The shape is `CSSProperties`-compatible
 * (`{ scrollMarginTop: string }`), typed as a plain object so this module still imports nothing.
 */
export const scrollOffsetStyle = (
  barHeight: number | null | undefined
): { scrollMarginTop: string } => ({
  scrollMarginTop: `${scrollOffsetPx(barHeight)}px`,
});

/** The back-to-top button's box: fixed, one corner, above the content and below the menu's scrim. */
export const BACK_TO_TOP_CLASSES =
  "fixed z-30 bottom-4 right-4 sm:bottom-6 sm:right-6 inline-flex items-center gap-1.5 " +
  "px-3 py-2 rounded-full text-xs font-semibold border border-[#2b354c] " +
  "bg-[#181e2b]/95 hover:bg-[#232b3d] text-slate-200 shadow-lg shadow-black/40 " +
  "backdrop-blur-md transition-colors";
