/**
 * The feed toolbar's LAYOUT, as data (TASKS.md §T81).
 *
 * Three user reports, all about the same control row:
 *
 *   1. *"Move 'Mark As Seen' so it's not mixed with the filters."*
 *   2. *"Don't need to toggle hiding active filters (Only Detailed), always show them."*
 *   3. *"Push the drop down menu: categories, conditions, sizes together, right now
 *      conditions and sizes are together."*
 *
 * §T71 had already made the bulk action *look* different (amber outline, a counted label —
 * `SEEN_ACTION_CLASSES`); what it could not fix is that it was still **rendered in the filter
 * chips' row**, so it read as one of them. §T81 moves it into a group of its own, and moves
 * the three dropdown-style filters into one control group.
 *
 * **Nothing here filters anything.** `App.tsx`'s `filteredListings` predicate and every prop
 * that reaches it are untouched by this card: `selectedCategories` stays the §T53 **set**
 * (empty = no constraint, "All Items == all ticked"), and `selectedCondition` / `selectedSize`
 * stay single values where `'all'` is no constraint. This module only decides what the row
 * *says* and how the controls are *arranged*, so `toolbarLayout.test.ts` can pin it with `tsx`
 * inside `docker build --target check .` — the repo has no DOM harness in the image.
 */

// §T156: the four aggregate switches LEFT this panel at BOTH widths. They were §T144's
// top section (`DROPDOWN_ROWS` built from `aggregateFilter.ts`); the owner then said *"it's already
// on the chips, so right now it's duplicated in the filters. the filter ones need to be removed."*
// So this module no longer consumes `aggregateFilter.ts`, and the panel owns the three FIELD rows
// only. The chips (desktop chip row, phone `Display` sheet) are the four switches' one home at
// each width.

export const flexRowWraps = (items: readonly { top: number; bottom: number }[]): boolean => {
  let lineBottom = Number.NEGATIVE_INFINITY;
  let lineCount = 0;
  for (const item of [...items].sort((a, b) => a.top - b.top)) {
    if (item.top >= lineBottom) {
      lineCount += 1;
      lineBottom = item.bottom;
    } else {
      lineBottom = Math.max(lineBottom, item.bottom);
    }
    if (lineCount > 1) return true;
  }
  return false;
};

// ---------------------------------------------------------------------------
// 1. "Mark all seen" — MOVED OUT of the toolbar to the pager bar (§T157)
// ---------------------------------------------------------------------------

/**
 * §T157: **the toolbar no longer renders a bulk action.**
 *
 * §T81 gave `Mark all N in page` its own action group in the toolbar row (§T128 moved that group
 * to the row's left edge and gave it the amber rule and accessible name). The owner then asked for
 * it to be the rightmost item of the *pager* frame — *"move the 'mark all' to the rightmost item
 * in the same pill frame as the page chooser."* The footer pager copy (`FooterSeenSlot`, inside
 * the pager's trailing `ml-auto` group) was already there from §T155, so §T157 removes the
 * toolbar copy rather than adding a second one: one control, one render, one id
 * (`btn-mark-all-seen-footer`), one handler and one Undo offer.
 *
 * With the action gone the toolbar row has two groups — the filter chips and the ONE dropdown
 * group — and the action-group constants (`TOOLBAR_ACTION_HINT`, `TOOLBAR_ACTION_GROUP_CLASSES`)
 * and the three-group width floor (`TOOLBAR_THREE_GROUP_MIN_VIEWPORT_PX`) are deleted rather than
 * left exported as dead values. The button's own treatment still lives in `seenAction.ts`
 * (`SEEN_ACTION_CLASSES`) and is still pinned by `seenAction.test.ts`.
 */

/**
 * The chip group's one §T128-only addition: `mr-auto`.
 *
 * The row keeps `justify-between`. That is what pins the FIRST and LAST children to the edges —
 * but it also means the middle child (the chips) would absorb the free space that
 * `justify-between` distributes, and the space `mr-auto` claims. Measured at **1280x900**: with
 * `mr-auto` the chips start at **180** (16px after the action group's 164px right edge); without
 * it they start at **208.4** — a 28.4px gap the action did not ask for. It is a small number, and
 * it is the whole difference between "the chips belong to the action" and "the chips are a
 * separate block floating in the middle"; §T81's complaint was exactly that the two were neither
 * together nor visibly apart.
 *
 * **What it cannot do is fix 375px.** Below the width where all three groups fit, the chips drop
 * to the line beneath the action and `mr-auto` has no free space left to claim, so the dropdown
 * group — which takes a line of its own there — sits at the row's LEFT edge. That is measured and
 * reported in §T128's card; it is a property of the width, not of this class.
 */
export const TOOLBAR_FILTER_GROUP_TRAILING_CLASSES = "mr-auto";

/**
 * The filter chips' own group. Deliberately carries no rule and no amber: the boundary the
 * user asked for is between *this* and the action group, and the action owns the marking.
 */
export const TOOLBAR_FILTER_GROUP_CLASSES =
  `flex items-center gap-2 flex-wrap min-w-0 ${TOOLBAR_FILTER_GROUP_TRAILING_CLASSES}` as const;

/**
 * Where the combined panel hangs off its trigger (§T128).
 *
 * It was `left-0`: a 288px (`w-72`) panel growing to the right from a trigger that sat at the
 * row's **left** edge. The owner then asked for the trigger on the **right** edge, where a
 * left-anchored 288px panel would open *past* the viewport's right side. `right-0` pins the
 * panel's right edge to the trigger's, so it grows leftwards — into the space the row just freed.
 *
 * **Measured, both widths, with the panel OPEN** (production bundle + stub API):
 *
 * | viewport | trigger `right` | panel `left` … `right` | `innerWidth` | inside? |
 * | --- | --- | --- | --- | --- |
 * | 1280x900 | 1268 | **980 … 1268** | 1280 | yes — hangs 288px to the left of its trigger |
 * | 375x700 | 283.7 | **−4.3 … 283.7** | 375 | **no — 4.3px past the LEFT edge** (§T128) |
 * | 375x700 | 103.6 | **−184.4 … 103.6** | 375 | **no — 184.4px past the LEFT edge** (§T133) |
 *
 * **The 375px row cannot hang a 288px panel off a right-anchored trigger, and §T133 made that
 * worse rather than better — measured, and reported rather than papered over.** §T128's shortfall
 * was 4.3px, because its trigger still sat at `right 283.7`. §T133's trigger is **97.6px** wide,
 * so after wrapping it ends at `right 283.7` at 375px too — but when the *wrap* is what carries
 * the short label the trigger's own box ends at **103.6** in the row it shares, and
 * 103.6 − 288 = **−184.4**. The cause is the same in both cards and is *the trigger's position,
 * not this class*: no anchor is correct while the trigger is not on the right edge.
 *
 * **§T133b fixes it, and is why this class is `sm:`-scoped.** The panel is a **full-width sheet
 * below `sm`** (`TOOLBAR_PANEL_SHEET_CLASSES`: `fixed inset-x-2 bottom-2`, clear of all four edges)
 * and §T128's absolutely-positioned panel at `sm` and up. So the anchor only exists at `sm` and
 * up, and is written as such: a bare `right-0` would fight the sheet's `inset-x-2` for the right
 * edge below `sm`.
 *
 * **Measured, panel OPEN, before and after §T133b** (production bundle + stub API):
 *
 * | viewport | before | after |
 * | --- | --- | --- |
 * | 1280x900 | `980 … 1268`, `absolute` — inside | **`980 … 1268`, `absolute` — inside (unchanged)** |
 * | 375x700 | `−184.4 … 103.6` — 184.4px off screen | **`8 … 367`, `fixed`, `bottom 692` — inside** |
 *
 * The desktop numbers are **identical to §T128's**, which is the point: the sheet cannot leak
 * upward, because every property it sets below `sm` is reset at `sm` (`TOOLBAR_PANEL_SHEET_CLASSES`
 * asserts each reset by name). The 288px itself stays `.w-72` — `DROPDOWN_PANEL_WIDTH_CLASSES`
 * moves it to `sm:w-72`, it does not resize it.
 */
export const DROPDOWN_PANEL_POSITION_CLASSES = "sm:right-0" as const;

/**
 * The panel's **width**, split out for the same reason as its anchor: the sheet owns the width
 * below `sm` (`inset-x-2` = the viewport less 8px each side), and the 288px column only exists at
 * `sm` and up. Before §T133b this was a bare `w-72` inside the panel's own className.
 */
export const DROPDOWN_PANEL_WIDTH_CLASSES = "w-auto sm:w-72" as const;

/**
 * **The panel as a phone sheet** (§T133b) — `fixed`, pinned to both edges and to the bottom.
 *
 * Why this is the right answer and not a workaround: a popover anchored to a trigger can only be
 * *inside the viewport* if the trigger is far enough from the edge for the popover's own width.
 * The categories trigger is **277.7px at `sm`+ and 97.6px below it**, and on a 375px phone it sits
 * wherever the row's wrap puts it — so no anchor keeps a 288px panel on screen at every width
 * (§T128 measured −4.3px, §T133 −184.4px). A sheet does not depend on the trigger's position at
 * all. It is the conventional phone treatment for a filter panel, and it is chosen over "narrow
 * the panel", which would shrink a three-row panel with a category checkbox list inside it on the
 * screen where it is hardest to hit.
 *
 * **Every property is reset at `sm`**, one for one, and that is asserted by name rather than by a
 * single "has an `sm:` class" check — the failure modes are all about ONE missing reset:
 *
 * | below `sm` | at `sm`+ | why the reset is needed |
 * | --- | --- | --- |
 * | `fixed` | `sm:static` | otherwise the desktop panel leaves the trigger's flow |
 * | `inset-x-2` | `sm:inset-auto` | otherwise it stretches the full desktop width |
 * | `bottom-2` | `sm:bottom-auto` | otherwise it is pinned to the bottom of the window |
 * | `top-auto` | `sm:top-auto` | keeps the sheet off the top edge; §T128's `mt-1.5` returns |
 * | `max-h-[calc(100dvh-1rem)]` + `overflow-y-auto` | `sm:max-h-none sm:overflow-visible` | the panel is **387.5px tall** (measured: a 203px category list + two 61.5px rows + a 31.5px footer); at 375x700 it fits in 692, but on a **short** phone it would not, and a sheet pinned to `bottom-2` with no cap would push its own top past the viewport — so the sheet scrolls instead |
 * | (no margin) | `sm:mt-1.5` | the desktop gap under the trigger, unchanged from §T128 |
 *
 * `z-30` stays in the panel's own className (§T128): the sheet must sit above the feed's cards at
 * both widths, and that is a stacking decision, not a responsive one. No colour, border, radius or
 * padding is named here — they stay the panel's own classes, so the sheet cannot restyle the
 * desktop panel by accident.
 */
export const TOOLBAR_PANEL_SHEET_CLASSES =
  "fixed inset-x-2 bottom-2 top-auto max-h-[calc(100dvh-1rem)] overflow-y-auto sm:static sm:inset-auto sm:bottom-auto sm:top-auto sm:max-h-none sm:overflow-visible sm:mt-1.5" as const;

// ---------------------------------------------------------------------------
// 3' (§T133). The trigger's SHORT words, below the `sm` breakpoint
// ---------------------------------------------------------------------------

/**
 * **The breakpoint at which the trigger stops being a summary.** `sm` is Tailwind's **640px**, and
 * it is chosen — not the next round number up — because §T128 measured the trigger at **277.7px**
 * and the row needs **1224px** for all three groups; a short label is only worth having below the
 * width where the full one can fit at all, and 640 is the breakpoint the rest of this file already
 * sits inside (`App.tsx`'s `<main>` is `px-1.5 sm:px-3`, so 640 is also where the page's own
 * gutter stops changing). Stored as a name, not repeated as a literal in three places.
 */
export const TOOLBAR_SHORT_TRIGGER_BREAKPOINT = "sm" as const;

/**
 * The class that hides a label from `sm` **up** — i.e. the short one is the phone's copy and
 * nothing else. Its partner on the full label is `hidden sm:inline`, and both are asserted in
 * `toolbarLayout.test.ts` by reading `FilterBar.tsx`, so a later edit cannot shorten the desktop
 * chip by accident or leave the phone showing two labels.
 */
export const TOOLBAR_TRIGGER_BREAKPOINT_CLASSES = "sm:hidden" as const;

/**
 * How long the short label may be, in characters. `Filters · 9` is 11; the budget is 16 so a
 * two-digit count still fits while a three-row summary (`All categories · …`, 42) never can. A
 * *number*, so the suite can assert the label stays inside it as the count grows.
 */
export const TOOLBAR_SHORT_TRIGGER_MAX_CHARS = 16;

/** The one word the short label always begins with. Never "Categories": the panel is three rows. */
export const SHORT_TRIGGER_LABEL = "Filters";

/**
 * **The trigger's words below `sm`: a count, not a summary** (§T133).
 *
 * §T128 measured that the three groups need a **1224px** viewport, so at a phone width the
 * categories group could not reach the row's right edge at all. The owner picked option 2 of that
 * card's four: shorten the words below `sm` instead of accepting the misalignment.
 *
 * `filters` is the narrowed-row count — the **same** `activeCount` the long label's dot and the
 * panel's own headers report, so there is no second number for the page to disagree with itself
 * about. `0` prints the bare word: a `Filters · 0` would read as "zero filters", and zero
 * *narrowed* is the resting state, not an absence of filters.
 *
 * **What this deliberately is not.** It is not a summary (it never names a value, so it cannot say
 * a row the panel does not show), and it is not the accessible name — the button's `aria-label`
 * keeps `DROPDOWN_PANEL_LABEL` plus the full `dropdownSummary().label`, so a screen reader still
 * hears all three rows. This is a **pixel budget**, which is why the markup gives it
 * `aria-hidden="true"`.
 */
export const dropdownShortLabel = (filters: number): string => {
  const n = Math.max(0, Math.trunc(Number.isFinite(filters) ? filters : 0));
  return n === 0 ? SHORT_TRIGGER_LABEL : `${SHORT_TRIGGER_LABEL} · ${n}`;
};

// ---------------------------------------------------------------------------
// 2. The filter chips are ALWAYS visible — there is no reveal toggle
// ---------------------------------------------------------------------------

/**
 * The reveal control §T81 deletes, by the id it would have had.
 *
 * Measured before the change: `FilterBar.tsx` had **no** "Visible filters"-style toggle at
 * all, so on `main` the chips were already always rendered (see the card's Findings table).
 * This constant answers the brief's *"if the collapse control exists for space reasons,
 * delete it"*: there is nothing to delete, and this records the id a future card must **not**
 * reintroduce. The regression it guards against is the real complaint — *a hidden filter that
 * silently keeps filtering* is the worst of both worlds.
 */
export const FILTER_REVEAL_TOGGLE_ID = "btn-toggle-visible-filters";

/**
 * How the chip row copes when it does not fit: it **wraps**. It is never clipped and never
 * scrolled sideways behind a chevron. A constant because "wrapped beats hidden" is the
 * decision, not an implementation detail: at 375px the chips take two or three lines and every
 * one of them is still on screen and still works.
 */
export const FILTER_ROW_OVERFLOW_RULE = "wrap" as const;
// ---------------------------------------------------------------------------
// 3. Categories, Conditions and Sizes are ONE dropdown group
// ---------------------------------------------------------------------------

/** The labels the three rows show when they constrain nothing. The trigger reuses them. */
export const CATEGORY_ALL_LABEL = "All categories";
export const CONDITION_ALL_LABEL = "All Conditions";
export const SIZE_ALL_LABEL = "All Sizes";

/**
 * What the shared trigger says when nothing is narrowed by any of the three rows:
 * `All categories · All Conditions · All Sizes`. Built from the real option labels rather than
 * invented — a trigger that said something the dropdown does not was a smaller version of the
 * complaint this card fixes.
 */
export const DROPDOWN_NONE_LABEL = [CATEGORY_ALL_LABEL, CONDITION_ALL_LABEL, SIZE_ALL_LABEL].join(" · ");

/**
 * One labelled row of the combined dropdown. `control` names the widget the row renders, so the
 * panel is **rows of the two kinds that already existed** (a checkbox set and a single `<select>`)
 * plus, since §T144, a toggle row:
 *
 *   - `categories` — the §T53 checkbox set, multi-select, `All Items` ticked iff every bucket
 *     is (`isAllCategoriesChecked`);
 *   - `conditions` / `sizes` — a single `<select>` whose first option is the "no constraint"
 *     one. Each is **omitted entirely** when no listing provides the field, because an empty
 *     dropdown is worse than a missing one: it looks like a filter that would work;
 *   - `toggle` — §T144's four aggregate filters (`new`, `price_drop`, `detailed_only`,
 *     `all_time`), each an individually pressable switch, all four **always** offered.
 *
 * **The four toggles come first, and that is the owner's own sentence**: *"the fitlers drop down
 * list now incldues tehse type of filters as well (at the top), and categories/conditions/sizes at
 * the bottom."* Their words live in `utils/aggregateFilter.ts`, not here — this module owns the
 * ORDER, that one owns the LABELS — so the panel cannot end up with two spellings of one filter.
 */
export const DROPDOWN_ROWS = [
  { key: "categories", label: "Categories", control: "checkboxes" as const },
  { key: "conditions", label: "Conditions", control: "select" as const },
  { key: "sizes", label: "Sizes", control: "select" as const },
] as const;

export type DropdownRowKey = (typeof DROPDOWN_ROWS)[number]["key"];

/** Which of the three field rows this feed can actually offer. */
export interface DropdownAvailability {
  /** At least one listing carries a condition. Categories are always offered. */
  conditions: boolean;
  /** At least one listing carries a size. */
  sizes: boolean;
}

/**
 * The rows to render, in order. Categories always; the other two field rows only when the feed has
 * the field — the SAME rule the two `<select>`s already followed
 * (`availableConditions.length > 0`). §T144's four toggles are **not** availability-gated: they
 * read state the client always has (`priceDropOnly`, `newOnly`, `hideNoCondition`, `feedAllTime`),
 * so an absent condition column cannot hide a switch that does not depend on one.
 */
export const dropdownRowsFor = (available: DropdownAvailability) =>
  DROPDOWN_ROWS.filter(
    (row) =>
      row.key === "categories" ||
      (row.key === "conditions" && available.conditions) ||
      (row.key === "sizes" && available.sizes)
  );

/**
 * What the panel is called, for its `aria-label` and the trigger's accessible name.
 *
 * It was `Category, condition and size filters`. §T144 put four switches at the top of the same
 * panel, so that name described three of its seven rows and — worse — was the *only* place a screen
 * reader could learn what the new rows were, because the short trigger below `sm` says just
 * `Filters`. The name therefore leads with the switches and keeps the three field rows it already
 * named, so nothing the old sentence promised was dropped.
 */
export const DROPDOWN_PANEL_LABEL = "Feed filters: categories, condition and size";

export interface DropdownSummaryInput {
  /** §T53: the selected buckets. Empty = no constraint; all = "All Items". */
  categories: readonly string[];
  /** `describeCategorySelection()`'s answer for that set. */
  categorySummary: string;
  /** The two single values. `'all'` is "no constraint". */
  condition: string;
  size: string;
  available: DropdownAvailability;
}

export interface DropdownSummary {
  /** The trigger's visible words. */
  label: string;
  /** How many rows are narrowed — the amber dot's condition, and its count. */
  activeCount: number;
  /** Names the narrowed rows (and only those), for the tooltip. */
  narrowed: string[];
}

/**
 * The collapsed trigger, built only from what is actually selected.
 *
 * With nothing narrowed it states the full set (`All categories · All Conditions · All
 * Sizes`) rather than an empty chip, so the resting state reads as "no constraint" instead of
 * as a filter that failed to load. A narrowed row is described by its value; a row the feed
 * cannot offer is never described at all.
 *
 * **§T144's four toggle rows are skipped, and they are skipped on purpose.** This sentence
 * describes the three *field* rows' VALUES (`All categories · All Conditions · All Sizes`), and a
 * switch has no value to report — its state is its own face, inside the panel. Folding them in
 * would either put six more clauses in a trigger §T133 measured at **277.7px** and then shortened
 * to `Filters · N`, or require the summary to grow a second count that the panel's own rows would
 * have to agree with. They are excluded here and shown only where they live: as the panel's first
 * section, at every width.
 */
export const dropdownSummary = (input: DropdownSummaryInput): DropdownSummary => {
  const parts: string[] = [];
  const narrowed: string[] = [];
  for (const row of dropdownRowsFor(input.available)) {
    if (row.key === "categories") {
      const constrained = input.categories.length > 0;
      if (constrained) narrowed.push(row.label);
      parts.push(constrained ? input.categorySummary : CATEGORY_ALL_LABEL);
    } else if (row.key === "conditions") {
      const constrained = input.condition !== "all";
      if (constrained) narrowed.push(row.label);
      parts.push(constrained ? input.condition : CONDITION_ALL_LABEL);
    } else {
      const constrained = input.size !== "all";
      if (constrained) narrowed.push(row.label);
      parts.push(constrained ? input.size : SIZE_ALL_LABEL);
    }
  }
  return { label: parts.join(" · "), activeCount: narrowed.length, narrowed };
};

// ---------------------------------------------------------------------------
// 4. The "Only Detailed" chip, and what it actually hides (audited, not changed)
// ---------------------------------------------------------------------------

/**
 * The chip §T81 was asked to un-hide. It is the `hideNoCondition` toggle, and the user's
 * parenthetical names it exactly: *"Don't need to toggle hiding active filters (Only
 * Detailed), always show them."*
 */
export const ONLY_DETAILED_CHIP_ID = "btn-filter-hide-no-condition";

/**
 * The platforms `hideNoCondition` exempts: `App.tsx`'s `MARKETPLACE_PLATFORMS` (line 220),
 * whose search cards never expose a condition, so a blank one there is expected (§T22 — the
 * old un-exempted predicate hid 87% of Mercari).
 */
export const platformsExemptFromOnlyDetailed = ["mercari", "rakuten"] as const;

/**
 * The predicate `hideNoCondition` really drives, copied **from `App.tsx`'s `filteredListings`**
 * so the tooltip's words and this test describe the rule the feed applies. A row is HIDDEN
 * when the chip is on, it has no condition, and its platform is not one of the two exempt ones.
 */
export const onlyDetailedHides = (input: {
  platform: string;
  condition: string;
  enabled: boolean;
}): boolean => {
  if (!input.enabled) return false;
  if ((input.condition || "").trim() !== "") return false;
  return !(platformsExemptFromOnlyDetailed as readonly string[]).includes(input.platform);
};

/**
 * The chip's tooltip, kept word for word from `main`: the audit found it honest (it names both
 * exemptions), so §T81 changes nothing about it beyond always rendering the chip.
 */
export const ONLY_DETAILED_HINT =
  "Hide items that have no condition/detail info — Mercari/Rakuten rows are exempt, because " +
  "their search cards never carry a condition (§T22)";

// ---------------------------------------------------------------------------
// 5. The arrangement, so it can be asserted without a DOM
// ---------------------------------------------------------------------------

/**
 * **§T157: the toolbar row has TWO groups — the filter chips then the ONE dropdowns group.**
 * The bulk action left the toolbar for the pager bar (see §1 at the top of this file), so
 * `TOOLBAR_GROUPS` no longer names it; the source-order assertion compares this list against the
 * two children `FilterBar.tsx` renders.
 *
 * The left-to-right order of the groups: the chips on the left and the ONE dropdowns group on the
 * right (§T128's two-ended arrangement, minus the action that §T157 moved).
 *
 * §T81 shipped `["dropdowns", "chips", "action"]`. The owner then asked, in one sentence, for two
 * moves in opposite directions — *"move mark all in page to align left move all caegroies to
 * align right."* — which is exactly this list reversed end to end. The chips keep the middle
 * position they already had, so nothing about the chips' own arrangement changes.
 *
 * A test asserts this list **and** the order of the three `FilterBar.tsx` children, because this
 * constant is only a claim about a file: the card exists so that swapping one without the other
 * fails here rather than on somebody's screen.
 *
 * **Tab and reading order follow DOM order**, so they become action → chips → dropdowns. That is
 * stated rather than \"fixed\": decoupling focus order from what a sighted keyboard user sees is a
 * worse defect than the order being different from last week.
 */
export const TOOLBAR_GROUPS = ["chips", "dropdowns"] as const;
export type ToolbarGroup = (typeof TOOLBAR_GROUPS)[number];

/**
 * §T157: the narrow order matches the wide two-group order (`chips`, `dropdowns`).
 *
 * The §T133 history below describes the three-group row that existed before §T157 removed the
 * toolbar action; the abandoned narrow reorder stays abandoned and the seam stays empty.
 *
 * **A narrow-width order was built, measured, and deliberately NOT shipped** (§T133).
 *
 * The point of the short label is that the trigger drops from **277.7px to 97.6px**, so
 * `action + gutter + trigger` = **265.6px** and *would* fit a 363px row. Under a DOM reorder —
 * `["action", "dropdowns", "chips"]` below `sm` — the ask was measured holding at **320, 360, 375,
 * 414, 500, 600 and 639px** with the chips on **3 lines at 320/375** (the same as before) and
 * **0px** overflow. It was still not shipped, because **that measurement was taken on a hand-injected
 * order and it does not survive being written in declarative CSS**:
 *
 * | what was tried | trigger on the action's line | trigger at the row's right edge | chips |
 * | --- | --- | --- | --- |
 * | `order-last` on the dropdown (no other change) | **no** — it paints last on the CHIPS' line | no | 3 lines ✔ |
 * | `order-last` + `w-full` on the dropdown | yes | **no** — 265.4px short of the right edge | 3 lines ✔ |
 * | … + `basis-0 grow` on the chips | yes | yes | **6 lines — the chips' box collapsed to 195px** |
 * | … + `basis-full` / `w-full` on the chips | yes | **no**, or the chips overflow the row | – |
 *
 * **Why there is no CSS answer in this row.** With three siblings on one wrapping line the chips'
 * box can only be sized two ways, and the row needs both: (a) grow from a zero basis, which takes a
 * line of its own but hands it whatever is left — **195px at 375** — so the chips wrap 6 ways; or
 * (b) claim the whole row's width, which fixes the chips and leaves the trigger able to reach the
 * right edge only if the chips take the trigger's DOM slot. On §T128's row the chips *must* come
 * after the action, because `justify-between` only pins the first and last children — so the slot
 * after the action is the trigger's, and both needs cannot be met at once.
 *
 * Shipping a variant that trades **6 chip lines where the row had 3** for the alignment would pay
 * with exactly what the card is forbidden to touch (§T46/§T115b's wrap rule, "seen and still
 * working"). So the layout is left as §T128 measured it and the residue is reported: **the chips are
 * untouched, the row still wraps, nothing scrolls, and only the right-alignment of the trigger below
 * 1224px remains undelivered.** Nothing in this module is a class string any more, which is why the
 * two constants below are empty — they are the seam the delivered half is wired through, kept so the
 * next card that finds a real answer has somewhere to put it without re-editing the component.
 */
export const TOOLBAR_GROUPS_NARROW = ["chips", "dropdowns"] as const;
export type ToolbarGroupNarrow = (typeof TOOLBAR_GROUPS_NARROW)[number];

/** Empty by design — see `TOOLBAR_GROUPS_NARROW`: the measured reorder is not shipped. */
export const TOOLBAR_DROPDOWN_WRAP_NARROW_CLASSES = "" as const;
/** Empty by design — and it MUST stay empty while `flex-wrap` is what keeps the chips usable. */
export const TOOLBAR_FILTER_GROUP_NARROW_CLASSES = "" as const;

/**
 * The row itself. `justify-between` pins the first and last groups; the chips carry `mr-auto`.
 *
 * §T156 (Option C): the row's vertical padding and gap are the PHONE's numbers at the base
 * breakpoint and the pre-§T156 literals come back at `sm:` — the one convention this repo
 * already uses for a phone-first value (`px-1.5 sm:px-3`). `gap-x-4` is horizontal and stays; what
 * shrinks is the 8px `gap-y-2` between wrapped lines and the 4px `pt-1` above the row.
 */
export const TOOLBAR_ROW_CLASSES =
  "flex items-start justify-between gap-x-4 gap-y-1 sm:gap-y-2 flex-wrap pt-0 sm:pt-1";

/**
 * §T164: compact vertical rhythm at both widths; horizontal spacing and control padding stay
 * unchanged.
 */
export const TOOLBAR_ROOT_CLASSES = "space-y-1 sm:space-y-2 mb-2 sm:mb-3";

/**
 * §T156 (Option C): the search row's own gap — phone `gap-2`, `sm:` restores `gap-3`.
 *
 * §T157 (follow-up): the owner corrected the first attempt — desktop search must fill its space
 * **in the same row** as All listings / Newest first / currency etc., never drop to its own row.
 * So this stays a `lg:flex-row` with no `lg:flex-wrap`; the open slot is `relative flex-1` and
 * shares the row again (the first T157 attempt's `lg:flex-wrap` + `lg:w-full` is reverted).
 *
 * §T171: `relative` joins the list because the desktop row is now the **positioning context** of
 * the same floating overlay the phone uses (`PHONE_SEARCH_OVERLAY_CLASSES`, `absolute
 * inset-x-0`). It changes nothing about the row's own box — `relative` is in flow, adds no height
 * and no width — and it is what lets the open box paint over its neighbours instead of growing
 * the row. Without it the overlay would anchor to the nearest positioned ancestor, which is the
 * panel, and would no longer start at this row's top edge. `lg:flex-row` and the absence of
 * `lg:flex-wrap` are unchanged and pinned: one line at `lg`, no own-row width classes.
 */
export const TOOLBAR_SEARCH_ROW_CLASSES =
  "relative flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-2 sm:gap-3 min-w-0";

/** The phone's platform, Filters, and Display controls stay in one ordered row. */
export const PHONE_CONTROLS_ROW_CLASSES =
  "flex flex-nowrap items-center gap-1 min-w-0" as const;

/**
 * §T165: on mobile (`compactOnly`), the search trigger shares one row with the brand/listings
 * and sort selects, and serves as the positioning context for the floating search overlay.
 */
export const PHONE_SEARCH_ROW_CLASSES =
  "relative flex flex-row items-center gap-2 min-w-0" as const;

/**
 * §T174: **the box's own classes, at both widths** — the settled (`open`) and typing (`typing`)
 * states render this same field, so there is still exactly one search control and one set of
 * classes.
 *
 * `relative` anchors the leading magnifier glyph, the `Clear` / collapse handles and the
 * `searching…` note; `flex-1` is the owner's *"take up the remaining space between it and all
 * listings"* on a row, and `min-w-0` is what makes it **shrink** instead of pushing the brand/sort
 * group off the row when the row is tight (§T46/§T115b: wrap, don't scroll — and here the cheap
 * answer is that the field gives way first, because it is the one control whose content can be
 * scrolled by its own caret).
 *
 * It does NOT carry `w-full`: a `w-full` box in flow is as wide as the ROW, which pushes the
 * brand/sort group off it below ~1,300 px. `flex-1` + `min-w-0` is the same "as wide as it can be"
 * with the row's neighbours respected, and `searchMode.test.ts` asserts `w-full` is absent.
 */
export const SEARCH_SLOT_CLASSES = "relative flex-1 min-w-0" as const;

/**
 * §T165 gave the phone this floating layer; §T171 made it the **one** search slot at both widths,
 * so the desktop's open box paints over its neighbours instead of growing the row and pushing them.
 *
 * The wrapper floats over the row that carries the trigger, above neighbouring controls (`z-20`,
 * below the `z-30` dropdown panels) and without disturbing layout: it is `absolute`, so it adds no
 * height and no width to the row, and the inert spacer beside it holds the trigger's own slot so
 * the neighbours cannot move. The row is the positioning context — `PHONE_SEARCH_ROW_CLASSES` has
 * always been `relative`, and `TOOLBAR_SEARCH_ROW_CLASSES` joined it in §T171 for exactly this
 * reason.
 */
export const PHONE_SEARCH_OVERLAY_CLASSES =
  "absolute inset-x-0 top-1/2 -translate-y-1/2 z-20 flex" as const;

/**
 * The bulk action's own treatment (§T71) — re-exported so a competing constant can never grow in
 * this module. §T157 removed the toolbar group that carried it (`TOOLBAR_ACTION_HINT` /
 * `TOOLBAR_ACTION_GROUP_CLASSES` and the three-group `1224px` floor are deleted with it); the
 * button itself now renders in the pager bar (top and footer pill frames).
 */
export { SEEN_ACTION_CLASSES } from "./seenAction";

/**
 * §T156: **the phone's `Display` sheet** — Option B, and the owner's own name for it
 * (*"mvoe the showing filtesr to the display new drop down from B"*).
 *
 * Below `PHONE_MAX_WIDTH` the view-mode buttons, the column stepper and the six "showing" chips
 * leave rows 3 and 4 and live inside this ONE sheet, so the rows above the first listing card drop
 * from five to three. The ids are constants because every probe that reaches a moved control has to
 * reach the same id it reached before (`#btn-view-compact`, `#btn-window-toggle`, …) and the
 * trigger itself needs one stable handle.
 */
export const PHONE_DISPLAY_TRIGGER_ID = "btn-phone-display";
export const PHONE_DISPLAY_PANEL_ID = "dropdown-display-menu";
export const PHONE_DISPLAY_LABEL = "Display";

/**
 * §T156: the search box's collapse/expand pair, at BOTH widths (`"search expands on click"`).
 *
 * Collapsed by default the slot is `#btn-search-expand`; a press mounts the real
 * `#input-listings-search` (same id, same label, same placeholder) and focuses it, so the input a
 * probe looks for is one press away at every viewport. `#btn-search-collapse` only exists while the
 * field is empty — a box holding a term cannot be collapsed, because that would hide a term the
 * feed is still filtered by (the §T81 *"hidden filter that still filters"* rule).
 */
export const PHONE_SEARCH_EXPAND_ID = "btn-search-expand";
export const PHONE_SEARCH_COLLAPSE_ID = "btn-search-collapse";
