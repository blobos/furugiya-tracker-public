/**
 * Offline assertions for the feed toolbar's layout (TASKS.md §T81).
 *
 * Same shape as `seenAction.test.ts` / `productCategories.test.ts` — pure data in, pure data
 * out, no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/toolbarLayout.test.ts
 *
 * **What it can and cannot see.** The repo's image has no DOM harness, so the *arrangement* is
 * asserted as the data the component renders from (`TOOLBAR_GROUPS`, the group classes,
 * `dropdownRowsFor`, `dropdownSummary`) rather than by querying built markup. Each of these is
 * what `FilterBar.tsx` literally passes to `className` / `aria-*`, so a test that passes here
 * and a screen that disagrees would be a wiring bug in one file, not a claim this suite
 * silently skipped.
 *
 * **The failing-first proof.** `src/utils/toolbarLayout.ts` does not exist on the parent
 * (`git cat-file -e main:src/utils/toolbarLayout.ts` fails), so on `main` this file cannot be
 * imported (`TS2307: Cannot find module './toolbarLayout'`) — the red state. The three claims
 * it pins are checkable by eye on the parent's `FilterBar.tsx`: `MarkAllSeenButton` was
 * rendered inside the chips `<div>` (the words `Bulk action` appear 0 times in `src/`), there
 * was no combined panel (`btn-dropdown-filters` appears 0 times in `src/`), and the chip row
 * had no group boundary at all.
 */
// §T111 needs to read `FilterBar.tsx` itself: the removal of the visible heading and the survival
// of the group's `aria-label` are facts about the markup, and no constant can pin them. Same
// technique `navigation.test.ts` uses to pin `App.tsx` — the repo has no DOM harness.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DROPDOWN_NONE_LABEL,
  DROPDOWN_PANEL_LABEL,
  DROPDOWN_ROWS,
  FILTER_REVEAL_TOGGLE_ID,
  FILTER_ROW_OVERFLOW_RULE,
  ONLY_DETAILED_CHIP_ID,
  ONLY_DETAILED_HINT,
  SEEN_ACTION_CLASSES,
  SEEN_ACTION_ID,
  TOOLBAR_ACTION_GROUP_CLASSES,
  TOOLBAR_ACTION_HINT,
  TOOLBAR_FILTER_GROUP_CLASSES,
  TOOLBAR_GROUPS,
  dropdownRowsFor,
  dropdownSummary,
  onlyDetailedHides,
  platformsExemptFromOnlyDetailed,
} from "./toolbarLayout";
// The real §T53 set algebra, so the trigger's words are pinned against the functions the
// checkboxes actually call — and "All Items == all ticked" is re-proved through this module.
import {
  PRODUCT_CATEGORIES,
  describeCategorySelection,
  isAllCategoriesChecked,
  toggleAllCategories,
  toggleCategory,
} from "./productCategories";

/** `src/utils`, so the two §T111 markup assertions can read the sibling component. */
const here = dirname(fileURLToPath(import.meta.url));

let checks = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail = "") => {
  checks += 1;
  if (!condition) failures.push(`${label}${detail ? ` -- ${detail}` : ""}`);
};

const equal = (label: string, actual: unknown, expected: unknown) => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  check(label, a === e, `expected ${e}, got ${a}`);
};

const BOTH = { conditions: true, sizes: true } as const;
const NEITHER = { conditions: false, sizes: false } as const;

const summary = (over: Partial<Parameters<typeof dropdownSummary>[0]> = {}) =>
  dropdownSummary({
    categories: [],
    categorySummary: describeCategorySelection([]),
    condition: "all",
    size: "all",
    available: BOTH,
    ...over,
  });
// ---------------------------------------------------------------------------
// (a) The action is its own group, not a chip among the filters
// ---------------------------------------------------------------------------

equal(
  "the groups are ordered: dropdowns, chips, then the action",
  [...TOOLBAR_GROUPS],
  ["dropdowns", "chips", "action"]
);
check(
  "the action is NOT inside the chips group",
  TOOLBAR_GROUPS.indexOf("action") !== TOOLBAR_GROUPS.indexOf("chips"),
  JSON.stringify(TOOLBAR_GROUPS)
);
check(
  "one dropdowns group, not one per control",
  TOOLBAR_GROUPS.filter((group) => group === "dropdowns").length === 1,
  JSON.stringify(TOOLBAR_GROUPS)
);
/**
 * §T111 removed the VISIBLE heading and kept the group's NAME.
 *
 * §T81 rendered `Bulk action` above the group; the user answered *"bulk action does not need to
 * shown since there's only 1 bulk action"*. This block is the removal, asserted as three facts so
 * it cannot be undone by half:
 *
 * 1. there is no longer a label constant to render (`TOOLBAR_ACTION_LABEL` is gone from the
 *    module — the import at the top of this file no longer names it, so its return would be a
 *    `TS2305` here, which is the same red-first shape §T81 used for `toolbarLayout.ts` itself);
 * 2. the HINT survives and still says what the group is for;
 * 3. the hint is what `FilterBar.tsx` passes to the group's `aria-label` — the §T33 rule §T81
 *    cited: *a border is a cue only for a reader who can see it*, so the region keeps a name a
 *    screen reader can read even though the pixels lost the heading.
 */
check(
  "the group's accessible name says what the action is",
  /seen state/i.test(TOOLBAR_ACTION_HINT),
  TOOLBAR_ACTION_HINT
);
check(
  "the label says it does not narrow the feed",
  /does not narrow/i.test(TOOLBAR_ACTION_HINT),
  TOOLBAR_ACTION_HINT
);
const filterBarSource = readFileSync(
  resolve(here, "..", "components", "FilterBar.tsx"),
  "utf8"
);
check(
  "(a) the visible 'Bulk action' heading is gone from the toolbar (§T111)",
  !/<span[^>]*id="toolbar-action-label"/.test(filterBarSource) &&
    !/>\s*Bulk action\s*</.test(filterBarSource),
  "the removed heading is still rendered in FilterBar.tsx"
);
check(
  "(a) the group still carries an accessible name (§T33, not a bare border)",
  /role="group"/.test(filterBarSource) && /aria-label=\{TOOLBAR_ACTION_HINT\}/.test(filterBarSource),
  "the action group would become an unlabelled region for a screen reader"
);
check(
  "the action group carries a rule (a left border)",
  /border-l-2/.test(TOOLBAR_ACTION_GROUP_CLASSES),
  TOOLBAR_ACTION_GROUP_CLASSES
);
// Widened to `string` so the comparison is a real one: two literal types with no overlap would
// be rejected by `tsc` as a provably-false comparison rather than passing as evidence.
const actionBox: string = TOOLBAR_ACTION_GROUP_CLASSES;
const chipBox: string = TOOLBAR_FILTER_GROUP_CLASSES;
check("the action group and the chip group are different boxes", actionBox !== chipBox, actionBox);
check(
  "the chip group has no rule and no amber",
  !/border-l/.test(TOOLBAR_FILTER_GROUP_CLASSES) && !/amber/.test(TOOLBAR_FILTER_GROUP_CLASSES),
  TOOLBAR_FILTER_GROUP_CLASSES
);
/**
 * §T71's treatment is what the user's "look different than the other buttons" produced, and
 * §T81 re-homes the button without re-deciding it. Re-stated here so a future edit that
 * "simplifies" the action back into a neutral chip fails in this suite too.
 */
equal(
  "the action's own classes are §T71's, unchanged",
  SEEN_ACTION_CLASSES,
  "px-2 py-1 rounded-md text-xs font-medium border border-amber-600/60 bg-transparent " +
    "text-amber-300 hover:bg-amber-500/10 hover:border-amber-500 hover:text-amber-200 " +
    "disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent " +
    "disabled:hover:border-amber-600/60 disabled:hover:text-amber-300 " +
    "flex items-center gap-1 transition-colors"
);
equal("the action keeps its historical id", SEEN_ACTION_ID, "btn-mark-all-seen");
check(
  "the group's amber is a rule, never the chip's fill",
  !/bg-\[#141824\]/.test(TOOLBAR_ACTION_GROUP_CLASSES),
  TOOLBAR_ACTION_GROUP_CLASSES
);

// ---------------------------------------------------------------------------
// (b) The chips are always visible: no reveal toggle, and the row wraps
// ---------------------------------------------------------------------------

equal("the chip row wraps rather than hiding", FILTER_ROW_OVERFLOW_RULE, "wrap");
check(
  "the chip group wraps",
  /\bflex-wrap\b/.test(TOOLBAR_FILTER_GROUP_CLASSES),
  TOOLBAR_FILTER_GROUP_CLASSES
);
check(
  "the chip group cannot be clipped sideways",
  !/overflow-hidden|overflow-x/.test(TOOLBAR_FILTER_GROUP_CLASSES),
  TOOLBAR_FILTER_GROUP_CLASSES
);
/**
 * The control §T81 deletes. It never existed (measured on `main`), and this is the id a
 * future "save space" change must not introduce: a chip whose predicate still runs while it
 * is collapsed away is the silent-filter failure the card is about.
 */
equal("the deleted reveal toggle is recorded by id", FILTER_REVEAL_TOGGLE_ID, "btn-toggle-visible-filters");
equal("Only Detailed is a chip with a stable id", ONLY_DETAILED_CHIP_ID, "btn-filter-hide-no-condition");
check(
  "the Only Detailed tooltip is unchanged from main (it names both exemptions)",
  ONLY_DETAILED_HINT ===
    "Hide items that have no condition/detail info — Mercari/Rakuten rows are exempt, because " +
      "their search cards never carry a condition (§T22)",
  ONLY_DETAILED_HINT
);

// ---------------------------------------------------------------------------
// (c) One dropdown group: categories + conditions + sizes, three labelled rows
// ---------------------------------------------------------------------------

equal(
  "the three rows, in the order the user named them",
  DROPDOWN_ROWS.map((row) => row.label),
  ["Categories", "Conditions", "Sizes"]
);
equal(
  "categories stays a checkbox SET, the other two stay single selects",
  DROPDOWN_ROWS.map((row) => row.control),
  ["checkboxes", "select", "select"]
);
equal(
  "all three offered when the feed has the fields",
  dropdownRowsFor(BOTH).map((row) => row.key),
  ["categories", "conditions", "sizes"]
);
/**
 * The §T22-era rule, kept exactly: a field no listing provides is not offered at all. An
 * empty `<select>` reads as a filter that would work and does nothing.
 */
equal(
  "categories alone when the feed carries neither field",
  dropdownRowsFor(NEITHER).map((row) => row.key),
  ["categories"]
);
equal(
  "no Sizes row when nothing has a size",
  dropdownRowsFor({ conditions: true, sizes: false }).map((row) => row.key),
  ["categories", "conditions"]
);
equal(
  "no Conditions row when nothing has a condition",
  dropdownRowsFor({ conditions: false, sizes: true }).map((row) => row.key),
  ["categories", "sizes"]
);
equal("the panel is named for all three", DROPDOWN_PANEL_LABEL, "Category, condition and size filters");

// ---------------------------------------------------------------------------
// (d) The trigger's words: only what is narrowed, never a hidden row's value
// ---------------------------------------------------------------------------

equal(
  "nothing narrowed -> the full set is named, not an empty chip",
  summary().label,
  DROPDOWN_NONE_LABEL
);
equal("the resting label names all three", DROPDOWN_NONE_LABEL, "All categories · All Conditions · All Sizes");
equal("nothing narrowed -> no dot", summary().activeCount, 0);
equal("nothing narrowed -> nothing listed as narrowed", summary().narrowed, []);
equal("a hidden field is not mentioned at all", summary({ available: NEITHER }).label, "All categories");

const oneCategory = summary({
  categories: ["outerwear"],
  categorySummary: describeCategorySelection(["outerwear"]),
});
equal(
  "a category set is described by the §T53 summary",
  oneCategory.label,
  `${describeCategorySelection(["outerwear"])} · All Conditions · All Sizes`
);
equal("one narrowed row -> one dot", oneCategory.activeCount, 1);
equal("the dot's tooltip names the row", oneCategory.narrowed, ["Categories"]);

const allNarrowed = summary({
  categories: ["outerwear", "tops"],
  categorySummary: describeCategorySelection(["outerwear", "tops"]),
  condition: "New with tags",
  size: "M",
});
equal(
  "each narrowed row is described by its own value",
  allNarrowed.label,
  `${describeCategorySelection(["outerwear", "tops"])} · New with tags · M`
);
equal("three narrowed rows -> three", allNarrowed.activeCount, 3);
equal("the tooltip names all three, in row order", allNarrowed.narrowed, ["Categories", "Conditions", "Sizes"]);

const sizeOnly = summary({ size: "M" });
equal("a size alone reads as one row narrowed", sizeOnly.label, "All categories · All Conditions · M");
equal("a size alone -> one dot", sizeOnly.activeCount, 1);

// ---------------------------------------------------------------------------
// (d') The category SET semantics are untouched: this module only READS the set
// ---------------------------------------------------------------------------

/**
 * §T53's contract, re-proved through the trigger: an empty set is "no constraint", and
 * "every bucket ticked" is the same fact as `All Items` ticked. `toggleAllCategories` is the
 * function the *All Items* checkbox calls, so this drives the real algebra, not a copy.
 */
equal(
  "an empty set reads as no category constraint",
  summary({ categories: [] }).label.split(" · ")[0],
  "All categories"
);
const allToggled = toggleAllCategories(true) as string[];
check(
  "ticking All Items fills the set",
  allToggled.length === PRODUCT_CATEGORIES.length,
  JSON.stringify(allToggled)
);
equal("All Items ticked == every bucket ticked", isAllCategoriesChecked(allToggled as never), true);
equal(
  "the full set is described as 'All Items' by §T53's own function",
  describeCategorySelection(allToggled as never),
  "All Items"
);
const allTicked = summary({
  categories: allToggled,
  categorySummary: describeCategorySelection(allToggled as never),
});
check(
  "a full set is still a CONSTRAINT, so the trigger names it",
  allTicked.activeCount === 1 && allTicked.label.split(" · ")[0] === "All Items",
  allTicked.label
);
const twoOf = toggleCategory(toggleCategory([], "outerwear"), "tops") as string[];
equal(
  "two buckets read as two values, not one",
  summary({ categories: twoOf, categorySummary: describeCategorySelection(twoOf as never) }).label.split(" · ")[0],
  describeCategorySelection(twoOf as never)
);
equal(
  "clearing the set returns the trigger to 'All categories'",
  summary({ categories: [], categorySummary: describeCategorySelection([]) }).label.split(" · ")[0],
  "All categories"
);

// ---------------------------------------------------------------------------
// (audit) The Only Detailed chip's real predicate, pinned as the feed applies it
// ---------------------------------------------------------------------------

equal("the exempt platforms are the marketplace ones", [...platformsExemptFromOnlyDetailed], ["mercari", "rakuten"]);
equal(
  "off -> nothing is hidden, whatever the row",
  onlyDetailedHides({ platform: "kindal", condition: "", enabled: false }),
  false
);
equal(
  "on + a condition -> kept",
  onlyDetailedHides({ platform: "kindal", condition: "A", enabled: true }),
  false
);
equal(
  "on + no condition on a consignment store -> hidden",
  onlyDetailedHides({ platform: "kindal", condition: "", enabled: true }),
  true
);
equal(
  "on + no condition on Mercari -> exempt (never hidden)",
  onlyDetailedHides({ platform: "mercari", condition: "", enabled: true }),
  false
);
equal(
  "on + no condition on Rakuten -> exempt (never hidden)",
  onlyDetailedHides({ platform: "rakuten", condition: "", enabled: true }),
  false
);
equal(
  "whitespace is not a condition",
  onlyDetailedHides({ platform: "trefac", condition: "   ", enabled: true }),
  true
);

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\ntoolbarLayout: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} toolbarLayout assertion(s) failed`);
}

console.log(`toolbarLayout: ${checks} checks passed`);
