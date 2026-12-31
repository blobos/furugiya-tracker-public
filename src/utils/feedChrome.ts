/**
 * Layout rules for the feed chrome (TASKS.md §T157 follow-up).
 *
 * Pure data so `feedChrome.test.ts` can pin the decisions without a DOM, the same shape
 * `toolbarLayout.ts` uses for the toolbar row.
 */

/**
 * §T160: the old sticky-header constant is DELETED. The owner (2026-12-14): "the header
 * frame should not float/be persistent", at every width. The header is a plain block; §T141's
 * floating FAB is NOT resurrected (that ruling rejects a floating trigger too — recorded in §T160).
 */

/**
 * §T157 follow-up: the pager bar is always ONE row. `flex-nowrap` forbids a second line; when
 * the per-platform loaded/available strip cannot fit beside the page controls and Mark-all, the
 * strip is hidden instead (`showPagerPlatformStrip`), never wrapped.
 */
export const PAGER_BAR_CLASSES = "flex flex-nowrap items-center gap-x-4 min-w-0" as const;

/** The per-platform strip itself is one compact row when it is shown. */
export const PAGER_PLATFORM_STRIP_CLASSES = "flex flex-nowrap items-center gap-1 min-w-0" as const;

/**
 * The viewport width at which the top pager can hold the page controls, the per-platform strip
 * AND the Mark-all button on one row. Measured on the built bundle (barely above the widest
 * desktop Chrome, below 1440): below it the strip is hidden rather than wrapped.
 */
export const PAGER_PLATFORM_STRIP_MIN_VIEWPORT_PX = 1360 as const;

/**
 * Whether the top pager's per-platform loaded/available strip belongs on screen: never on a
 * phone (`compactOnly`) and only when the viewport is wide enough for the one-row bar.
 */
export const showPagerPlatformStrip = (
  viewportWidth: number,
  compactOnly: boolean
): boolean =>
  !compactOnly &&
  Number.isFinite(viewportWidth) &&
  viewportWidth >= PAGER_PLATFORM_STRIP_MIN_VIEWPORT_PX;

/**
 * §T157 follow-up: the upper pager's Mark-all is on BOTH widths (the owner: *"the mark all
 * restore needs to be on mobile version too"*).
 */
export const showTopPagerMarkAll = (barId: string): boolean => barId === "feed-pager";

/**
 * §T161: the footer Mark-all renders at EVERY width -- the owner, 2026-12-14:
 * *"put mark as seen in footer (so have one on top (current) and on at footer.)"*. The top copy
 * (`showTopPagerMarkAll`, unchanged) already rendered at both widths, so a phone now has BOTH;
 * the footer's `!compactOnly` term goes because §T161 also moves the rows-per-page select out
 * of `FeedPager` entirely (into the Display sheet, see `FeedPager` in `App.tsx`), which is what
 * was using the footer's right edge before. `compactOnly` stays in the signature (call sites
 * and suites pass it) but no longer decides anything here -- one rule, one reader: the id.
 */
export const showFooterPagerMarkAll = (barId: string, compactOnly: boolean): boolean => {
  void compactOnly;
  return barId === "feed-pager-bottom";
};

/**
 * Desktop chrome renders the rows-per-page `<select>` in both pager bars immediately after
 * `Next › |`; compact chrome keeps the single control inside `FilterBar`'s `Display` sheet.
 *
 * §T172: the argument is the **`display` row's own compact flag** (`chromeRows.display`), not a
 * bar-wide mode — the page-size select is one of the controls that row owns, so it travels with
 * that row and with nothing else.
 */
export const showPagerPageSizeSelect = (pageSizeInSheet: boolean): boolean => !pageSizeInSheet;

// ---------------------------------------------------------------------------
// §T163/§T167 → §T172: when is the feed's chrome COMPACT?
// ---------------------------------------------------------------------------
//
// §T172: **per ROW, not per bar.** §T163/§T167 asked this question once for the whole toolbar:
// `App` scanned every visible flex row above `#feed-results`, returned ONE boolean if ANY row had
// wrapped, and that one boolean then chose the shape of the header, every toolbar row, the search
// row, the chips vs the `Display` sheet, the currency control, the Scan entry and the pager select.
// The owner, 2026-12-23:
//
//   *"collapse each row on its own instead of the whole bar at once - a row that wraps should
//   compact only itself (its platform pills stay pills, only that row's controls shrink), so the
//   platform control stops moving into the filter row just because a different row wrapped"*
//
// So the measured answer is now a **record with one entry per row**, keyed by the stable
// identifier each measured row carries in the DOM (`data-chrome-row`), and the two rules are kept
// apart exactly as §T163/§T167 kept them:
//
//   * `compactOnly` — the 640 px listing restriction (`isCompactOnlyViewport`). It is a RULE, not a
//     measurement, so no latch may ever release it: it makes EVERY row compact and it is ORed in
//     at the last step (`chromeRowCompact`). It still decides `viewMode` availability, page-size
//     defaults and the compact-only listing behaviour — chrome shape is presentation only, and
//     that separation is unchanged;
//   * a **measured wrap of that row**, at any width, latched per row. A measurement needs a latch
//     with a direction: engage as soon as the row wraps, and leave that row only when a WIDER
//     layout than the one that engaged actually fits. Without the direction a measurement taken
//     mid-resize (before React commits the new width) feeds a wrap measured at one width back into
//     a different width, and the same layout releases at two different sizes depending on whether
//     the page loaded there or was resized there (§T167's defect, measured).
//
// **There is no bar-wide path left.** `feedChromeMode`, `nextWrappedChrome`, `WrappedChromeState`
// and `WRAPPED_CHROME_OFF` are DELETED rather than parked, because a second mechanism beside this
// one is how the next reader concludes both are live and re-introduces the drag the owner reported.
//
// The rows, and what each one's compact shape is:
//
// | key        | the row (its desktop shape)                                       | its compact shape                            |
// | ---------- | ----------------------------------------------------------------- | -------------------------------------------- |
// | `search`   | the search / brand / sort row                                     | the phone's single-line row shape            |
// | `platform` | the platform pill row                                             | the platform dropdown trigger                |
// | `filters`  | the filter chips + `Filters` trigger row                          | the row dissolves; the trigger joins Display |
// | `display`  | the right-hand group (currency, sort, view mode, columns, pager size) | those controls move into the `Display` sheet |
// | `showing`  | the `showing` chips group                                         | the chips move into the sheet; counts hide   |
//
// A key marks a row's DESKTOP shape. While that row is drawn compact, its replacement carries no
// key at all, so its reading is "this row cannot wrap" and its latch holds until the window is
// wider than where it engaged — the per-row form of §T167's release, and what stops a row flapping
// at the boundary.

/**
 * §T172: **every measured row, in the order the toolbar renders them.** These five keys are the
 * complete vocabulary of the mechanism: a row that is not in this list is not measured, and a DOM
 * node that carries no `data-chrome-row` key is not measured either (which is exactly what the
 * compact replacements do — see the comment block above).
 */
export const CHROME_ROWS = ["search", "platform", "filters", "display", "showing"] as const;
export type ChromeRowKey = (typeof CHROME_ROWS)[number];

/**
 * The one attribute a measured row carries, whose VALUE is that row's key.
 *
 * A stable attribute, never DOM-node identity: `App` re-measures after React re-renders, when the
 * nodes it measured a moment ago may be new objects, so a `WeakMap` keyed by node would silently
 * forget a row between two renders of the same row.
 */
export const CHROME_ROW_ATTRIBUTE = "data-chrome-row" as const;

/** Is a string one of the five keys? Used only when reading the attribute back off a node. */
export const isChromeRowKey = (value: string | null): value is ChromeRowKey =>
  value !== null && (CHROME_ROWS as readonly string[]).includes(value);

/** What one row's latch remembers: whether it engaged, and the width it engaged at. */
export interface ChromeRowLatch {
  engaged: boolean;
  /** The width at which THIS row's latch engaged; `null` while disengaged. */
  engagedAtWidth: number | null;
}

/** One measurement of one row: did it wrap, and at what live width? */
export interface ChromeRowReading {
  wraps: boolean;
  /** `window.innerWidth` AT THE MOMENT OF THE MEASUREMENT — never a state value. */
  width: number;
}

/** One latch per row — the state `App` holds. */
export type ChromeRowLatches = Record<ChromeRowKey, ChromeRowLatch>;
/** One reading per row — what one measurement pass produces. */
export type ChromeRowReadings = Record<ChromeRowKey, ChromeRowReading>;
/** One answer per row — what every consumer reads (`chromeRows.platform`, …). */
export type ChromeRowFlags = Record<ChromeRowKey, boolean>;

/** The disengaged latch for one row — also the value a released row falls back to. */
export const LATCH_OFF: ChromeRowLatch = { engaged: false, engagedAtWidth: null };

/** A fresh (never shared) disengaged latch, so two rows can never alias one object. */
const latchOff = (): ChromeRowLatch => ({ engaged: false, engagedAtWidth: null });

/** Every row disengaged: the initial state, and what a non-feed destination gets. */
export const CHROME_ROW_LATCHES_OFF: ChromeRowLatches = {
  search: latchOff(),
  platform: latchOff(),
  filters: latchOff(),
  display: latchOff(),
  showing: latchOff(),
};

/** Nothing compact. Also what a caller that passes no readings at all gets (the showcase). */
export const CHROME_ROW_FLAGS_OFF: ChromeRowFlags = {
  search: false,
  platform: false,
  filters: false,
  display: false,
  showing: false,
};

/** A reading set where no row wrapped, every row recorded at the same live width. */
export const emptyChromeRowReadings = (width: number): ChromeRowReadings => ({
  search: { wraps: false, width },
  platform: { wraps: false, width },
  filters: { wraps: false, width },
  display: { wraps: false, width },
  showing: { wraps: false, width },
});

/**
 * The next latch state for **one row**. §T167's three rules, kept word for word in intent:
 *
 * 1. `measure: false` — off the feed, or below `compactOnly` — leaves nothing to latch; `App`
 *    passes it and gets the latch cleared, so a phone leaves clean and widening the window cannot
 *    resurrect a stale measurement;
 * 2. disengaged → engage on the first wrap of THIS row, recording the width it was measured at;
 * 3. engaged → release only on a reading **wider** than the width it engaged at.
 *
 * Rule 3 does not consult `wraps`, and that is deliberate (§T167 measured the deadlock the other
 * way round: a "release only when nothing wraps" rule could never fire, because while compact
 * chrome is drawn its own boxes wrap at every width — mobile held at 1920 px). The direction is
 * what carries the hysteresis, and it is unchanged here; what changed is only its SCOPE. Because
 * the engage width is the MEASURED one (`window.innerWidth` at the measurement, never React's
 * one-step-stale `windowWidth`), the band where the two rules disagree is one pixel.
 */
export const nextWrappedChromeRow = (
  state: ChromeRowLatch,
  reading: ChromeRowReading,
  measure: boolean
): ChromeRowLatch => {
  if (!measure) return state.engaged ? latchOff() : state;

  if (state.engaged) {
    return state.engagedAtWidth !== null && reading.width > state.engagedAtWidth
      ? latchOff()
      : state;
  }

  return reading.wraps ? { engaged: true, engagedAtWidth: reading.width } : state;
};

/**
 * Every row's next latch, in one pass. **Each row is decided by its OWN reading and nothing
 * else** — a wrap in `platform` cannot move `filters`, which is precisely what §T167's bar-wide
 * boolean got wrong and what the owner reported.
 *
 * The state object is returned BY REFERENCE when no row changed, so `App` can skip the state
 * write (and the re-render it would cause) on every resize tick that changes nothing.
 */
export const nextWrappedChromeRows = (
  state: ChromeRowLatches,
  readings: ChromeRowReadings,
  measure: boolean
): ChromeRowLatches => {
  let changed = false;
  const next: ChromeRowLatches = { ...state };
  for (const key of CHROME_ROWS) {
    const latch = nextWrappedChromeRow(state[key], readings[key], measure);
    if (latch !== state[key]) {
      next[key] = latch;
      changed = true;
    }
  }
  return changed ? next : state;
};

/** Do two latch sets agree? `App` uses it to skip a redundant `setState`. */
export const chromeRowLatchesEqual = (a: ChromeRowLatches, b: ChromeRowLatches): boolean =>
  CHROME_ROWS.every(
    (key) => a[key].engaged === b[key].engaged && a[key].engagedAtWidth === b[key].engagedAtWidth
  );

/**
 * Is THIS row compact? `compactOnly` (the 640 px listing rule) is ORed in for every row because a
 * phone cannot hold any of the desktop rows, and a rule can never be released; above it, the
 * row's own latch is the only input.
 */
export const chromeRowCompact = (compactOnly: boolean, latch: ChromeRowLatch): boolean =>
  compactOnly || latch.engaged;

/** The record every consumer reads: `chromeRows.platform`, `chromeRows.showing`, … */
export const chromeRowFlags = (
  compactOnly: boolean,
  latches: ChromeRowLatches
): ChromeRowFlags => ({
  search: chromeRowCompact(compactOnly, latches.search),
  platform: chromeRowCompact(compactOnly, latches.platform),
  filters: chromeRowCompact(compactOnly, latches.filters),
  display: chromeRowCompact(compactOnly, latches.display),
  showing: chromeRowCompact(compactOnly, latches.showing),
});

