/**
 * The four **aggregate filters** — new, price drop, detailed only, showing all time — as data
 * (TASKS.md §T144).
 *
 * The owner, 2026-12-14, in four sentences:
 *
 *   1. *"new aggregate filter add to fitlers new, price drop, detailed only, showing all time."*
 *   2. *"by aggregate not one button with multiple filters, the fitlers drop down list now incldues
 *      tehse type of filters as well (at the top), and categories/conditions/sizes at the bottom."*
 *   3. *"No we don't need the filters at the bottom as well. Only at the top. (this also goes for
 *      the Desktop version)"*
 *   4. *"Yes, it goes into the filter drop down now."*
 *
 * So the four live **inside** the filter panel, above Categories, at every width — and nowhere at
 * the bottom of the page (§T144 deleted the `Active filters:` row rather than moving it).
 *
 * **§T156 deleted the panel rows, at both widths.** The owner, 2026-12-21: *"it's already on the
 * chips, so right now it's duplicated in the filters. the filter ones need to be removed."* The four
 * booleans are rendered by their CHIPS — the desktop chip row, or the phone's `Display` sheet — so
 * what this module still supplies is `aggregateFilterHint()` for those chips' `title`s, plus the
 * descriptors' record of each filter's name, its two faces and its chip id. The panel-only render
 * helpers (`panelFilterId`, `aggregateFilterLabel`, `aggregateFilterGlyph`) and the panel-only
 * constants (`AGGREGATE_FILTERS_LABEL`, `AGGREGATE_FILTER_GLYPHS`) were deleted WITH the rows rather
 * than left as dead exports (§T112/§T126: a dead export is how a later card mistakes a removed
 * thing for a live one). The chips never used them: each chip already had its own owner for its
 * face (`conditionFilterLabel`, `windowToggleLabel`).
 *
 * ## Why the labels are a PAIR and not one word
 *
 * This module exists for the §T139 lesson, stated once and then paid for three times: **a control
 * must name its STATE, not its action.** `Only Detailed` sat unpressed on a feed that was hiding
 * nothing (§T139), `All time` sat on a feed showing 30 days (§T137), and the sold chip's
 * `Hide sold` named a press rather than a state (§T54 fixed that one the other way). A single
 * label cannot be honest in two states, so every descriptor here carries both faces and `FilterBar`
 * renders the face its own owner provides (`conditionFilterLabel`, `windowToggleLabel`, or the
 * chip's own words) — never a literal. §T156 deleted the panel rows, and the label helper they
 * used went with them.
 *
 * | filter | at rest (off) | pressed (on) | where it came from |
 * | --- | --- | --- | --- |
 * | `new` | `Showing any date` | `Added in last 24h` | new — `New (24h)` named a set the feed was not using |
 * | `price_drop` | `Showing all prices` | `Price drops only` | new — the same defect class |
 * | `detailed_only` | `Showing all rows` | `Detailed only` | §T139, the owner's option **A**, reused by value |
 * | `all_time` | `Showing last 30 days` | `Showing all time` | §T137, the owner's phrase verbatim |
 *
 * **`all_time` has inverted polarity, and that is why the state is named rather than "pressed means
 * narrowed".** For the first three, "on" is the narrower feed. For `all_time`, "on" (`days=all`) is
 * the *wider* one: `false` is the 30-day window. A row that read `All time` in both states cannot
 * say which of its two states you are in.
 *
 * ## What this module is NOT
 *
 * It decides **words, ids and glyphs**. No predicate moves: `priceDropOnly`, `newOnly`,
 * `hideNoCondition` and `feedAllTime` stay `App.tsx`'s state, applied by `App.tsx`'s
 * `filteredListings` and its two request builders, and `onlyDetailedHides()`, `matchesSoldFilter()`
 * and `feedDaysParam()` are untouched. The four stay **independent booleans**, composable in any
 * combination — `new` + `price drop` together is legal, and is exactly the pair the counts §T146
 * moves describe. Pure data in, data out — no DOM, no React, no fetch — so
 * `aggregateFilter.test.ts` pins every branch inside `docker build --target check .`.
 */

import { BANNER_NEW_WINDOW_HOURS } from "./bannerStats";
// §T139's two faces, its tooltip and its glyph pair, reused rather than re-typed: one boolean, one
// name, one sentence, one `○`/`⊘`.
import {
  CONDITION_FILTER_CHIP_ID,
  CONDITION_FILTER_GLYPH,
  conditionFilterHint,
  conditionFilterLabel,
} from "./conditionFilter";
// §T137's two faces and its action sentence, for the same reason.
import { windowToggleLabel, windowToggleTitle } from "./feedWindowAge";

/**
 * The four keys, in the owner's order. `DROPDOWN_ROWS` in `toolbarLayout.ts` is built from
 * `AGGREGATE_FILTERS`, so the four chips' order and this order cannot drift apart.
 */
export type AggregateFilterKey = "new" | "price_drop" | "detailed_only" | "all_time";

export interface AggregateFilterDescriptor {
  /** The stable key. Also the row key `DROPDOWN_ROWS` carries. */
  key: AggregateFilterKey;
  /**
   * The filter's **name** — what the switch is *about*, never a claim about the feed. It names the
   * row in `DROPDOWN_ROWS` and in this module's prose; it is **not** the control's face.
   */
  name: string;
  /** The face while the filter is **off**: the set the feed is showing. Never an action. */
  atRestLabel: string;
  /** The face while the filter is **on**. */
  pressedLabel: string;
  /**
   * The DOM id the **existing** control keeps, so every probe written before this card still finds
   * it: the toolbar chip for the first three (`btn-filter-new-only`, `btn-filter-price-drop`,
   * `btn-filter-hide-no-condition` = §T139's `CONDITION_FILTER_CHIP_ID`) and the toolbar's
   * window chip (`btn-window-toggle`, §T153 — it lived in the pager as
   * `${pagerId}-window-toggle` until §T153 moved it up beside the other three).
   *
   * It is single because an id must be unique and the row this card adds is a **second** control
   * for one boolean — the shape §T71/§T93 already ship (`MarkAllSeenButton` takes its id as a prop
   * for exactly that reason). §T156 deleted the panel's copy, so the CHIP is the only render site
   * of each id again and this field is the id that chip carries.
   */
  id: string;
}

/**
 * The four descriptors. **Two of the four call the function that already owns their pair**, so a
 * later edit to either sentence fails this module's suite instead of shipping two answers:
 *
 *   - `detailed_only` → `conditionFilterLabel()` (§T139);
 *   - `all_time` → `windowToggleLabel()` (§T137).
 *
 * `new` and `price_drop` have no such owner — that is the gap this card fills — so their pairs are
 * literals here and are pinned by value.
 */
export const AGGREGATE_FILTERS: readonly AggregateFilterDescriptor[] = [
  {
    key: "new",
    name: "New",
    atRestLabel: "Showing any date",
    pressedLabel: `Added in last ${BANNER_NEW_WINDOW_HOURS}h`,
    id: "btn-filter-new-only",
  },
  {
    key: "price_drop",
    name: "Price drop",
    atRestLabel: "Showing all prices",
    pressedLabel: "Price drops only",
    id: "btn-filter-price-drop",
  },
  {
    key: "detailed_only",
    name: "Detailed only",
    atRestLabel: conditionFilterLabel(false),
    pressedLabel: conditionFilterLabel(true),
    id: CONDITION_FILTER_CHIP_ID,
  },
  {
    key: "all_time",
    name: "Showing all time",
    atRestLabel: windowToggleLabel(false),
    pressedLabel: windowToggleLabel(true),
    id: "btn-window-toggle",
  },
];

/** Every key, in the order above — what `DROPDOWN_ROWS` is built from. */
export const AGGREGATE_FILTER_KEYS: readonly AggregateFilterKey[] = AGGREGATE_FILTERS.map(
  (filter) => filter.key
);

/** One descriptor by key, or `undefined` for a key this module does not own. */
export const aggregateFilterFor = (key: string): AggregateFilterDescriptor | undefined =>
  AGGREGATE_FILTERS.find((filter) => filter.key === key);

/**
 * The tooltip: **what a press will do**, per state. Long on purpose — a tooltip is not visible
 * clutter, so it is where the scope belongs now that the face states the state (§T137's split of
 * labour).
 *
 * Two of the four reuse the sentence that already owns the rule. `detailed_only` calls §T139's
 * `conditionFilterHint()`, which carries the §T22 exemption sentence and is the only explanation of
 * it in the UI; `all_time` calls §T137's `windowToggleTitle()`. Re-typing either here would be a
 * second copy of a sentence a card already pins.
 */
export const aggregateFilterHint = (key: AggregateFilterKey, pressed: boolean): string => {
  switch (key) {
    case "new":
      return pressed
        ? "Show listings of every age again — the 24-hour window is off."
        : `Show only listings first seen in the last ${BANNER_NEW_WINDOW_HOURS} hours.`;
    case "price_drop":
      return pressed
        ? "Show every listing again, including the ones that have not dropped in price."
        : "Show only listings priced below their original price.";
    case "detailed_only":
      return conditionFilterHint(pressed);
    case "all_time":
      return windowToggleTitle(pressed);
    default:
      return "";
  }
};
