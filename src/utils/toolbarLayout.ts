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

// ---------------------------------------------------------------------------
// 1. "Mark all seen" is an ACTION group, separate from the filter chips
// ---------------------------------------------------------------------------

/**
 * The action group's **accessible name** — no longer a visible heading (§T111).
 *
 * §T81 put the words `Bulk action` above the group so a sighted reader could see where the chips
 * end. The user then pointed at the obvious consequence: *"bulk action does not need to shown
 * since there's only 1 bulk action"*. A heading that says "bulk action" over the only bulk action
 * on the page is a label describing itself, and it was the widest thing in a row the card is
 * trying to quieten. **The visible label is deleted.**
 *
 * What is deliberately KEPT is a name for the group, for the §T33 reason §T81 cited when it added
 * the heading: *a border is a cue only for a reader who can see it.* The left rule
 * (`TOOLBAR_ACTION_GROUP_CLASSES`) still separates the action visually; a screen reader cannot
 * see a border, so it needs the group's purpose as text. `FilterBar.tsx` therefore renders the
 * group as `role="group" aria-label={TOOLBAR_ACTION_HINT}`: the words are gone from the pixels
 * and present in the accessibility tree. Deleting BOTH would leave an unlabelled region — the
 * §T33 defect rebuilt in the exact place §T33 fixed it.
 */
export const TOOLBAR_ACTION_HINT =
  "Changes the rows' seen state. It does not narrow the feed, so it is kept out of the filter row.";

/**
 * The action group's box: a left rule and a wider gap, so the group is detached from the
 * chips beside it at any width, even before the chip row wraps.
 *
 * `SEEN_ACTION_CLASSES` (§T71) already makes the **button** distinct — outlined amber, never
 * the neutral `bg-[#141824]` chip. This is the group around it, and the test asserts the two
 * differ so a later edit cannot quietly give the action the chips' box.
 */
export const TOOLBAR_ACTION_GROUP_CLASSES =
  "flex items-center gap-2 pl-3 border-l-2 border-amber-600/40";

/**
 * The filter chips' own group. Deliberately carries no rule and no amber: the boundary the
 * user asked for is between *this* and the action group, and the action owns the marking.
 */
export const TOOLBAR_FILTER_GROUP_CLASSES = "flex items-center gap-2 flex-wrap min-w-0";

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
 * One labelled row of the combined dropdown. `control` names the widget the row renders, so
 * the panel is **three rows of the two kinds that already existed** (a checkbox set and a
 * single `<select>`), not a fourth kind of filter:
 *
 *   - `categories` — the §T53 checkbox set, multi-select, `All Items` ticked iff every bucket
 *     is (`isAllCategoriesChecked`);
 *   - `conditions` / `sizes` — a single `<select>` whose first option is the "no constraint"
 *     one. Each is **omitted entirely** when no listing provides the field, because an empty
 *     dropdown is worse than a missing one: it looks like a filter that would work.
 */
export const DROPDOWN_ROWS = [
  { key: "categories", label: "Categories", control: "checkboxes" },
  { key: "conditions", label: "Conditions", control: "select" },
  { key: "sizes", label: "Sizes", control: "select" },
] as const;

export type DropdownRowKey = (typeof DROPDOWN_ROWS)[number]["key"];

/** Which of the three rows this feed can actually offer. */
export interface DropdownAvailability {
  /** At least one listing carries a condition. Categories are always offered. */
  conditions: boolean;
  /** At least one listing carries a size. */
  sizes: boolean;
}

/**
 * The rows to render, in order. Categories always; the other two only when the feed has the
 * field — the SAME rule the two `<select>`s already followed
 * (`availableConditions.length > 0`). The card groups the controls; it does not change when
 * they appear.
 */
export const dropdownRowsFor = (available: DropdownAvailability) =>
  DROPDOWN_ROWS.filter(
    (row) =>
      row.key === "categories" ||
      (row.key === "conditions" && available.conditions) ||
      (row.key === "sizes" && available.sizes)
  );

/** What the panel is called, for its `aria-label` and the trigger's accessible name. */
export const DROPDOWN_PANEL_LABEL = "Category, condition and size filters";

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
 * The left-to-right order of the groups: ONE dropdowns group, then the chips, then the action.
 * A test asserts this list, so moving the action back among the chips fails here.
 */
export const TOOLBAR_GROUPS = ["dropdowns", "chips", "action"] as const;
export type ToolbarGroup = (typeof TOOLBAR_GROUPS)[number];

/**
 * The one thing this card must not undo: the action's own treatment (§T71). Re-exported
 * rather than re-decided, so a competing constant can never grow in this module.
 */
export { SEEN_ACTION_CLASSES, SEEN_ACTION_ID } from "./seenAction";
