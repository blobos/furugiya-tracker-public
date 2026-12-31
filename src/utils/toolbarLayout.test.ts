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
  DROPDOWN_PANEL_POSITION_CLASSES,
  DROPDOWN_PANEL_WIDTH_CLASSES,
  DROPDOWN_ROWS,
  FILTER_REVEAL_TOGGLE_ID,
  FILTER_ROW_OVERFLOW_RULE,
  ONLY_DETAILED_CHIP_ID,
  ONLY_DETAILED_HINT,
  SEEN_ACTION_CLASSES,
  TOOLBAR_FILTER_GROUP_CLASSES,
  TOOLBAR_FILTER_GROUP_TRAILING_CLASSES,
  TOOLBAR_GROUPS,
  TOOLBAR_ROW_CLASSES,
  TOOLBAR_SHORT_TRIGGER_BREAKPOINT,
  TOOLBAR_SHORT_TRIGGER_MAX_CHARS,
  TOOLBAR_TRIGGER_BREAKPOINT_CLASSES,
  TOOLBAR_DROPDOWN_WRAP_NARROW_CLASSES,
  TOOLBAR_FILTER_GROUP_NARROW_CLASSES,
  TOOLBAR_GROUPS_NARROW,
  TOOLBAR_PANEL_SHEET_CLASSES,
  dropdownRowsFor,
  dropdownShortLabel,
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
// (a) §T157 — the bulk action left the toolbar for the pager frame
// ---------------------------------------------------------------------------

/**
 * §T157: the toolbar row has TWO groups now — the filter chips and the ONE dropdowns group.
 * §T128's three-group order (action | chips | dropdowns) is kept as history in `toolbarLayout.ts`;
 * the action that used to be first is no longer rendered here because the owner asked for
 * `Mark all` to be the rightmost item of the pager frame (the footer `FooterSeenSlot` renders the
 * single copy).
 */
equal("the groups are ordered: chips then the dropdowns (§T157)", [...TOOLBAR_GROUPS], [
  "chips",
  "dropdowns",
]);
equal(
  "§T128/§T157 the chips are the LEFTMOST group and the dropdowns the RIGHTMOST",
  [TOOLBAR_GROUPS[0], TOOLBAR_GROUPS[TOOLBAR_GROUPS.length - 1]],
  ["chips", "dropdowns"]
);
check(
  "§T157 the action is no longer a toolbar group",
  !(TOOLBAR_GROUPS as readonly string[]).includes("action"),
  JSON.stringify(TOOLBAR_GROUPS)
);
check(
  "one dropdowns group, not one per control",
  TOOLBAR_GROUPS.filter((group) => group === "dropdowns").length === 1,
  JSON.stringify(TOOLBAR_GROUPS)
);
/**
 * §T111 removed the VISIBLE heading; §T157 removed the whole toolbar action group. What remains
 * to pin here is that the heading never comes back, that the toolbar no longer renders a
 * Mark-all-seen button (the single render is the pager's `FooterSeenSlot`), and that §T71's
 * button treatment is unchanged wherever it is rendered.
 */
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
  "§T157 FilterBar no longer renders a MarkAllSeenButton",
  !filterBarSource.includes("<MarkAllSeenButton") &&
    !filterBarSource.includes('id="btn-mark-all-seen"'),
  "the toolbar action group still renders a Mark-all-seen button"
);
check(
  "the chip group has no rule and no amber",
  !/border-l/.test(TOOLBAR_FILTER_GROUP_CLASSES) && !/amber/.test(TOOLBAR_FILTER_GROUP_CLASSES),
  TOOLBAR_FILTER_GROUP_CLASSES
);
/**
 * §T71's treatment is what the user's "look different than the other buttons" produced. §T157
 * did not touch the button, only where it renders, so the treatment stays pinned here too.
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
check(
  "§T128: §T71's button treatment carries no spacing and no side border",
  !/(^|\s)(p|m)[lr]-|border-[lr](-|$)/.test(SEEN_ACTION_CLASSES) &&
    !/\bamber-600\/40\b/.test(SEEN_ACTION_CLASSES),
  SEEN_ACTION_CLASSES
);

// ---------------------------------------------------------------------------
// (a') §T128/§T157 — the chips on the LEFT edge, the dropdowns on the RIGHT
// ---------------------------------------------------------------------------

/**
 * **The §T128 source assertions, and why each is a claim no constant can make.**
 *
 * `TOOLBAR_GROUPS` is a list in a module. After §T157 removed the action group the row is TWO
 * `<div>`s in `FilterBar.tsx`. Swapping one without the other is exactly the drift the constant
 * exists to catch — so the component is read as TEXT and its indices compared, the same way
 * `currencySetting.test.ts` and `legibility.test.ts` pin markup the image has no DOM to query.
 *
 * The index of a render site is the index of the `id=` string that produces it, so a comment that
 * merely *mentions* an id cannot satisfy any assertion below.
 */
const dropdownAt = filterBarSource.indexOf('id="btn-dropdown-filters"');
/**
 * §T156: the chips' literal id now lives in the `showingChips` element, defined BEFORE the
 * `return` — so its file offset says nothing about where the chips MOUNT. The row's own render
 * site is the branch that places them, so that is the index the order claims are made against.
 */
const toolbarRowAt = filterBarSource.indexOf('className={compactOnly ? "contents" :');
const chipsAt = filterBarSource.indexOf("{showingChips}", toolbarRowAt);
const panelAt = filterBarSource.indexOf('id="dropdown-filters-menu"');

check(
  "§T128/§T157: the three render sites are found in FilterBar.tsx (a moved id must not silently skip the check)",
  [dropdownAt, chipsAt, panelAt].every((at) => at >= 0),
  JSON.stringify({ dropdownAt, chipsAt, panelAt })
);
check(
  "§T128/§T157: the chips are rendered BEFORE the dropdown trigger (left-to-right, and tab order)",
  chipsAt >= 0 && chipsAt < dropdownAt,
  `chips @${chipsAt} must precede #btn-dropdown-filters @${dropdownAt}`
);
check(
  "§T157: the removed toolbar action id is absent from FilterBar.tsx",
  !filterBarSource.includes('id="btn-mark-all-seen"'),
  "btn-mark-all-seen is still in FilterBar.tsx"
);
/**
 * **One assertion, because "the DOM order matches `TOOLBAR_GROUPS`" is one fact.** A pair of lists
 * is the shape `currencySetting.test.ts` uses for its own order claims, and it fails for EITHER
 * half drifting — not just for the markup moving.
 */
const renderedGroupOrder = [
  { group: "chips", at: chipsAt },
  { group: "dropdowns", at: dropdownAt },
]
  .sort((a, b) => a.at - b.at)
  .map((site) => site.group);
equal(
  "§T128/§T157: FilterBar.tsx renders its groups in exactly TOOLBAR_GROUPS' order — the constant and the markup cannot drift apart",
  renderedGroupOrder,
  [...TOOLBAR_GROUPS]
);

/**
 * **The panel hangs the right way.** A `w-72` (288px) panel anchored `left-0` to a trigger that
 * now sits at the row's RIGHT edge opens *past* the viewport's right side at 375px. This is the
 * one place a pure alignment change can create a real usability defect, so it is pinned as text:
 * `right-0` must be there and `left-0` must not. Both directions, because a stale `left-0`
 * surviving next to a new `right-0` would pass a one-sided assertion and still open the wrong way.
 */
// The panel's opening element, up to the `>` that closes the tag — NOT the first `>`, which the
// `${DROPDOWN_PANEL_POSITION_CLASSES}` template puts inside `className` first. The comment that
// documents the anchor mentions both `left-0` and `right-0`, so it is stripped: only the code
// that reaches `className` may satisfy these two assertions.
const panelOpenTagStart = panelAt - 0;
const panelOpenTagEnd = filterBarSource.indexOf('w-72 rounded-xl', panelAt);
const panelOpenTag = filterBarSource
  .slice(panelOpenTagStart, panelOpenTagEnd)
  .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .split("\n")
  .filter((line) => !line.trim().startsWith("//"))
  .join("\n");
check(
  "§T128: the dropdown panel's anchor is the RIGHT-edge constant (the value itself is asserted next)",
  panelAt >= 0 && panelOpenTag.includes("${DROPDOWN_PANEL_POSITION_CLASSES}"),
  panelOpenTag
);
check(
  "§T128: the dropdown panel no longer anchors left — that overflows the viewport's right side",
  panelAt >= 0 && !/\bleft-0\b/.test(panelOpenTag),
  panelOpenTag
);
/**
 * **§T133b inverted this assertion rather than deleting it.** §T128 pinned the anchor as the bare
 * literal `right-0`; below `sm` the panel is now a full-width sheet, so the anchor is
 * `sm:`-scoped and the bare literal would fight the sheet's `inset-x-2`. The claim is *stronger*
 * than it was: at `sm` and up the value is exactly §T128's, and below `sm` it does not apply at
 * all — both halves are asserted.
 */
equal(
  "§T128 turned §T133b: the panel's anchor is `sm:right-0` — the right edge, and only at `sm`+",
  DROPDOWN_PANEL_POSITION_CLASSES,
  "sm:right-0"
);
check(
  "§T133b: the anchor carries NO bare `right-0` (the sheet's `inset-x-2` owns that edge on a phone)",
  DROPDOWN_PANEL_POSITION_CLASSES.split(/\s+/).every((cls) => cls !== "right-0"),
  DROPDOWN_PANEL_POSITION_CLASSES
);

/**
 * **The row's justification, chosen deliberately.** §T128 keeps the row's `justify-between` — the
 * first and last groups pinned to the edges — and gives the CHIPS `mr-auto`, so they stay hard
 * left and the dropdowns hard right. §T157 removed the action group; the two-group row keeps the
 * same justification and the same wrap rule.
 */
check(
  "§T128: the row is still justify-between (first and last groups pinned to the edges)",
  /\bjustify-between\b/.test(TOOLBAR_ROW_CLASSES),
  TOOLBAR_ROW_CLASSES
);
check(
  "§T128: the chips carry mr-auto so they stay on the left instead of floating to the middle",
  /\bmr-auto\b/.test(TOOLBAR_FILTER_GROUP_TRAILING_CLASSES) &&
    /\bmr-auto\b/.test(TOOLBAR_FILTER_GROUP_CLASSES),
  TOOLBAR_FILTER_GROUP_CLASSES
);
check(
  "§T157: the toolbar row wraps and sets no horizontal scroller",
  /\bflex-wrap\b/.test(TOOLBAR_ROW_CLASSES) && !/overflow-x/.test(TOOLBAR_ROW_CLASSES),
  TOOLBAR_ROW_CLASSES
);
/**
 * §T157: the §T128 three-group measurement (`TOOLBAR_THREE_GROUP_MIN_VIEWPORT_PX = 1224`) and its
 * `TOOLBAR_ACTION_HINT`/`TOOLBAR_ACTION_GROUP_CLASSES` constants were **deleted with the toolbar
 * action group**. The row now holds two groups (chips + dropdowns), so the old three-group floor
 * no longer describes it; the remaining group-order, wrap and no-scroller rules are pinned above
 * and in the `feedChrome` suite.
 */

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

/**
 * **§T144 re-cut these seven pins; it changed none of what they were protecting.** §T81's claim was
 * "the three field rows, in the user's order, each with the widget it already had" — that claim is
 * still asserted, on the same three rows, at the same tail of the list. What moved is that four
 * toggle rows now **precede** them, which the owner asked for in as many words: *"the fitlers drop
 * down list now incldues tehse type of filters as well (at the top), and categories/conditions/sizes
 * at the bottom"*.
 *
 * The re-cut is written as `before + [field rows]` rather than as one seven-element literal, so a
 * future card that adds a row to the PANEL cannot make the field rows' assertions pass by being
 * re-typed here: the tail is compared separately and the head is the four switches by key.
 */
/**
 * §T156: **the four switches are gone from this panel at both widths.** §T144 made them its
 * first section; the owner then said *"it's already on the chips, so right now it's duplicated in
 * the filters. the filter ones need to be removed."* — so the panel holds the three FIELD rows
 * only, and the three assertions §T81 wrote for them are back to being the whole list.
 */
equal(
  "§T156 the panel's three field rows, in the order the user named them",
  DROPDOWN_ROWS.map((row) => row.label),
  ["Categories", "Conditions", "Sizes"]
);
equal(
  "§T156 categories stays a checkbox SET, the other two stay single selects",
  DROPDOWN_ROWS.map((row) => row.control),
  ["checkboxes", "select", "select"]
);
equal(
  "§T156 all three offered when the feed has the fields — and no switch among them",
  dropdownRowsFor(BOTH).map((row) => row.key),
  ["categories", "conditions", "sizes"]
);
/**
 * The §T22-era rule, kept exactly: a field no listing provides is not offered at all. An
 * empty `<select>` reads as a filter that would work and does nothing.
 */
equal(
  "§T156 categories alone when the feed carries neither field",
  dropdownRowsFor(NEITHER).map((row) => row.key),
  ["categories"]
);
equal(
  "§T156 no Sizes row when nothing has a size",
  dropdownRowsFor({ conditions: true, sizes: false }).map((row) => row.key),
  ["categories", "conditions"]
);
equal(
  "§T156 no Conditions row when nothing has a condition",
  dropdownRowsFor({ conditions: false, sizes: true }).map((row) => row.key),
  ["categories", "sizes"]
);
/**
 * The panel's name used to promise seven rows. It now promises three again, and an assertion on the
 * four deleted words keeps a later edit from re-adding a promise the panel does not keep.
 */
for (const word of ["categor", "condition", "size"]) {
  check(
    `§T156 the panel's name names "${word}"`,
    DROPDOWN_PANEL_LABEL.toLowerCase().includes(word),
    DROPDOWN_PANEL_LABEL
  );
}
for (const word of ["new", "price drop", "detailed only", "all time"]) {
  check(
    `§T156 the panel's name no longer promises "${word}"`,
    !DROPDOWN_PANEL_LABEL.toLowerCase().includes(word),
    DROPDOWN_PANEL_LABEL
  );
}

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
// (d'') §T133 — the trigger's SHORT words, below the `sm` breakpoint
// ---------------------------------------------------------------------------

/**
 * **The short label, and the three things it must not become.** §T128 measured that the three
 * groups need a 1224px viewport, and the owner chose (option 2 of that card) to shorten the
 * trigger's words below `sm` rather than accept a left-aligned dropdown on a phone. The words
 * below `sm` are therefore `Filters` / `Filters · N`, and from `sm` up the full
 * `All categories · All Conditions · All Sizes` is unchanged.
 *
 * `N` is **`activeCount`** — how many rows are narrowed — so a reader who can see the chip still
 * learns the one thing the label is for. What is *not* done: inventing a second count, dropping
 * the number entirely, or wording the short form differently from the long one about what "all"
 * means.
 */
equal("nothing narrowed -> just the word, no count", dropdownShortLabel(0), "Filters");
equal("one row narrowed -> the count", dropdownShortLabel(1), "Filters · 1");
equal("three rows narrowed -> the count", dropdownShortLabel(3), "Filters · 3");
equal(
  "the count is the SAME number the panel's header and the long label use",
  dropdownShortLabel(allNarrowed.activeCount),
  "Filters · 3"
);
check(
  "the short label never exceeds the budget it exists to save",
  dropdownShortLabel(999).length <= TOOLBAR_SHORT_TRIGGER_MAX_CHARS,
  `${dropdownShortLabel(999).length} > ${TOOLBAR_SHORT_TRIGGER_MAX_CHARS}`
);
check(
  "an impossible count cannot print '-3' or 'NaN'",
  !/NaN|-/.test(dropdownShortLabel(-3)) && !/NaN/.test(dropdownShortLabel(Number.NaN)),
  dropdownShortLabel(-3) + " / " + dropdownShortLabel(Number.NaN)
);
check(
  "the short label names no row and no value — it is a count, not a summary",
  !/categor|condition|size/i.test(dropdownShortLabel(2)),
  dropdownShortLabel(2)
);
check(
  "the long label is still the full set, unchanged by this card",
  summary().label === DROPDOWN_NONE_LABEL &&
    DROPDOWN_NONE_LABEL === "All categories · All Conditions · All Sizes",
  summary().label
);
equal("the short label's breakpoint is `sm`", TOOLBAR_SHORT_TRIGGER_BREAKPOINT, "sm");
equal(
  "the trigger's breakpoint class shortens below `sm` and restores the full words at `sm`",
  TOOLBAR_TRIGGER_BREAKPOINT_CLASSES,
  "sm:hidden"
);

/**
 * **The component renders BOTH labels, and only the CSS chooses between them.** Read as text,
 * the same technique §T128 used for the row's order, because the check image has no DOM.
 *
 * The failure this guards is not "the words changed" — it is the **classic responsive defect**:
 * a short label added ABOVE the full one, so a screen reader and the DOM order say the full
 * sentence first and the phone's chip is the second. The ids are asserted in source order for
 * exactly that reason, and the short one must carry `aria-hidden` (it is a *pixel* budget, not a
 * second name — the full words are already inside the button's `aria-label`).
 */
const shortLabelAt = filterBarSource.indexOf('id="dropdown-filters-short-label"');
const longLabelAt = filterBarSource.indexOf('id="dropdown-filters-label"');
check(
  "§T133: the trigger renders BOTH a short and a full label (a hidden row must not disappear)",
  shortLabelAt >= 0 && longLabelAt >= 0,
  JSON.stringify({ shortLabelAt, longLabelAt })
);
check(
  "§T133: the SHORT label comes first in the DOM, so a phone reads the short words first",
  shortLabelAt >= 0 && shortLabelAt < longLabelAt,
  `short @${shortLabelAt} must precede full @${longLabelAt}`
);
/**
 * The element's opening tag, from its `id=` to the `>` that ends it. NOT `indexOf(">")`: these
 * tags span four lines and put a `>` inside `className={\`…\`}` before the tag's own end, which is
 * the same slicing trap §T128 hit on the dropdown panel. Anchoring on the closing `>` at the
 * start of its own line (the JSX formatting in this file) is what makes the slice the tag.
 */
const tagFrom = (at: number) => {
  const rest = filterBarSource.slice(at);
  const end = rest.search(/\n\s*>/);
  return end < 0 ? rest : rest.slice(0, end);
};
const shortLabelTag = tagFrom(shortLabelAt);
check(
  "§T133: the short label is `aria-hidden` — a pixel budget, not a second accessible name",
  /aria-hidden="true"/.test(shortLabelTag),
  shortLabelTag
);
check(
  "§T133: the short label is hidden from `sm` up, where the full words return",
  // The class is applied through the constant, and the constant's VALUE is `sm:hidden` — asserted
  // by `TOOLBAR_TRIGGER_BREAKPOINT_CLASSES === "sm:hidden"` above. Read it that way round so the
  // breakpoint lives in exactly one place and a change to it is a change in one file.
  shortLabelTag.includes("${TOOLBAR_TRIGGER_BREAKPOINT_CLASSES}"),
  shortLabelTag
);
const longLabelTag = filterBarSource.slice(longLabelAt, filterBarSource.indexOf("</span>", longLabelAt));
check(
  "§T133: the full label keeps the truncation budget it had, and is hidden BELOW `sm`",
  /max-w-\[16rem\]/.test(longLabelTag) && /\bhidden\b/.test(longLabelTag) && /sm:inline/.test(longLabelTag),
  longLabelTag
);
check(
  "§T133: both labels come from the tested functions, not from a literal typed into the JSX",
  /\{dropdownShortLabel\(filteredDropdowns\.activeCount\)\}/.test(filterBarSource) &&
    /\{filteredDropdowns\.label\}/.test(filterBarSource),
  "the trigger's words must come from `dropdownShortLabel()` / `dropdownSummary()`"
);
/**
 * **The accessible name keeps all three rows' words.** The visible chip is allowed to shrink; the
 * name a screen reader reads is not, or "which filter am I in?" is answered by a word — `Filters`
 * — that is on every filter on the page. The panel's own `aria-label` and the title stay full.
 */
const triggerAt = filterBarSource.indexOf('id="btn-dropdown-filters"');
const triggerOpenTag = tagFrom(triggerAt);
check(
  "§T133: the trigger's aria-label still names all three rows, short chip or not",
  /aria-label=\{`\$\{DROPDOWN_PANEL_LABEL\}: \$\{filteredDropdowns\.label\}`\}/.test(triggerOpenTag),
  triggerOpenTag.slice(0, 200)
);

// ---------------------------------------------------------------------------
// (d''') §T133 — a narrow reorder was measured, then NOT shipped
// ---------------------------------------------------------------------------

/**
 * **An assertion that the layout was NOT traded away.** §T133's short label is delivered; a
 * narrow-width reorder that would have put the trigger on the action's line with the chips below
 * was built and measured (`docs/tasks/T133.md` has the table) and **abandoned**, because written in
 * declarative CSS it always cost the chips their wrap — `basis-0 grow` left the chips' box **195px
 * wide at 375**, so every chip took its own line: **6** lines where the row had **3**.
 *
 * These assertions are what stop the abandoned variant being re-shipped as a "fix": the narrow
 * classes must stay EMPTY while `flex-wrap` is what makes the chips usable, and the narrow order
 * must stay §T128's. The constants remain exported so a future card with a real answer has a seam.
 */
equal(
  "§T133/§T157: the narrow order is the wide two-group order — the measured reorder was not shipped",
  [...TOOLBAR_GROUPS_NARROW],
  ["chips", "dropdowns"]
);
equal("§T133/§T157: and the wide order is the two-group order", [...TOOLBAR_GROUPS], [
  "chips",
  "dropdowns",
]);
check(
  "§T133/§T157: both orders keep the chips first",
  TOOLBAR_GROUPS[0] === "chips" && TOOLBAR_GROUPS_NARROW[0] === "chips",
  `${TOOLBAR_GROUPS[0]} / ${TOOLBAR_GROUPS_NARROW[0]}`
);
check(
  "§T133/§T157: both orders are orderings of the same two groups",
  [...TOOLBAR_GROUPS_NARROW].sort().join() === [...TOOLBAR_GROUPS].sort().join(),
  JSON.stringify({ wide: [...TOOLBAR_GROUPS], narrow: [...TOOLBAR_GROUPS_NARROW] })
);
equal(
  "§T133: no narrow classes are applied to the dropdown wrap (the reorder is abandoned)",
  TOOLBAR_DROPDOWN_WRAP_NARROW_CLASSES,
  ""
);
check(
  "§T133: no narrow classes are applied to the chips — `basis-0 grow` cost them 3 lines, measured",
  TOOLBAR_FILTER_GROUP_NARROW_CLASSES === "" &&
    !/basis-0|\bgrow\b|\bbasis-full\b/.test(TOOLBAR_FILTER_GROUP_NARROW_CLASSES),
  TOOLBAR_FILTER_GROUP_NARROW_CLASSES
);
check(
  "§T133: the wrap rule is still the chip group's own (never scrolls sideways, §T46/§T115b)",
  /\bflex-wrap\b/.test(TOOLBAR_FILTER_GROUP_CLASSES) &&
    !/overflow-x|overflow-hidden/.test(TOOLBAR_FILTER_GROUP_CLASSES),
  TOOLBAR_FILTER_GROUP_CLASSES
);
// ---------------------------------------------------------------------------
// (d'''') §T133b — the panel is a full-width SHEET below `sm`
// ---------------------------------------------------------------------------

/**
 * **The panel defect §T128 left, and the one §T133 made bigger.** A 288px panel anchored
 * `right-0` to a right-edge trigger is fine on a desktop; on a 375px phone the trigger is nowhere
 * near the right edge, so the panel hangs off the LEFT — measured **−4.3px** after §T128 and
 * **−184.4px** after §T133's narrower trigger. The owner answered option (b): ship the short
 * label **with** a phone-only panel.
 *
 * The contract (measured in a real browser at both widths — see `TOOLBAR_PANEL_SHEET_CLASSES`):
 *
 *   - **below `sm`**: `fixed`, `inset-x-2`, `bottom-2` — a full-width sheet clear of all four edges;
 *   - **`sm` and up**: `static`, `inset-auto`, `sm:mt-1.5`, `sm:w-72`, `sm:right-0` — §T128's
 *     desktop panel, exactly as it shipped.
 *
 * The **resets are the load-bearing part**, so they are asserted one property at a time: a single
 * missing reset (`sm:bottom-auto`, say) turns the desktop panel into a viewport-wide sheet pinned
 * to the bottom of the screen, and a "contains an `sm:` class" check would pass anyway.
 */
equal(
  "§T133b: below `sm` the panel is a fixed full-screen SHEET that scrolls if it has to",
  TOOLBAR_PANEL_SHEET_CLASSES,
  "fixed inset-x-2 bottom-2 top-auto max-h-[calc(100dvh-1rem)] overflow-y-auto " +
    "sm:static sm:inset-auto sm:bottom-auto sm:top-auto sm:max-h-none sm:overflow-visible sm:mt-1.5"
);
const sheetClasses = TOOLBAR_PANEL_SHEET_CLASSES.split(/\s+/);
const sheetResets = [
  "sm:static",
  "sm:inset-auto",
  "sm:bottom-auto",
  "sm:top-auto",
  "sm:max-h-none",
  "sm:overflow-visible",
  "sm:mt-1.5",
];
check(
  "§T133b: EVERY sheet property is undone at `sm` — position, both axes, both offsets, the gap",
  sheetResets.every((cls) => sheetClasses.includes(cls)),
  `${TOOLBAR_PANEL_SHEET_CLASSES} -- missing: ${sheetResets
    .filter((cls) => !sheetClasses.includes(cls))
    .join(", ")}`
);
check(
  "§T133b: the sheet names no colour, border or radius — those stay the panel's own classes",
  !/bg-|border-|rounded-|shadow-|p-\d|space-y/.test(TOOLBAR_PANEL_SHEET_CLASSES),
  TOOLBAR_PANEL_SHEET_CLASSES
);
/**
 * **`right-0` and `w-72` must now be `sm:`-only.** Below `sm` the sheet's width is the viewport
 * (`inset-x-2`), so a bare `w-72` would hold it at 288px and a bare `right-0` would fight
 * `inset-x-2` for the right edge. Above `sm` both are §T128's exact values, unchanged.
 */
equal(
  "§T133b: the panel's anchor is `sm:right-0` — §T128's desktop value, and nothing below `sm`",
  DROPDOWN_PANEL_POSITION_CLASSES,
  "sm:right-0"
);
equal(
  "§T133b: the panel's width is `sm:w-72` — the sheet owns the width below `sm`",
  DROPDOWN_PANEL_WIDTH_CLASSES,
  "w-auto sm:w-72"
);
const menuTag = tagFrom(filterBarSource.indexOf('id="dropdown-filters-menu"'));
check(
  "§T133b: the panel element composes the sheet AND both `sm:`-only constants",
  ["TOOLBAR_PANEL_SHEET_CLASSES", "DROPDOWN_PANEL_POSITION_CLASSES", "DROPDOWN_PANEL_WIDTH_CLASSES"]
    .map((name) => `\${${name}}`)
    .every((token) => menuTag.includes(token)),
  menuTag.slice(0, 240)
);
check(
  "§T133b: no BARE `w-72` / `right-0` survives in the panel's className to fight the sheet",
  !/(^|\s)w-72(\s|$)/.test(menuTag) && !/(^|\s)right-0(\s|$)/.test(menuTag),
  menuTag.slice(0, 240)
);

/**
 * The component composes both narrow seams, and the dropdown's is on the element that owns
 * `.relative` — the one the panel is anchored to. Composing an empty constant is a no-op today; it
 * is wired so a future card changes ONE constant instead of editing the JSX again.
 */
// From the `<div` that opens the wrapper, not from `ref=`: `className` is the line ABOVE the ref
// in this element, so slicing from the ref would read a tag that never had a class.
const dropdownWrapTag = tagFrom(
  filterBarSource.lastIndexOf("<div", filterBarSource.indexOf("ref={categoryMenuRef}"))
);
check(
  "§T133: the dropdown's WRAP composes the narrow seam (so the panel's anchor can never be left out)",
  dropdownWrapTag.includes("${TOOLBAR_DROPDOWN_WRAP_NARROW_CLASSES}"),
  dropdownWrapTag
);
check(
  "§T133: the chips group composes the narrow seam AND still carries the tested chip classes",
  /className=\{`\$\{TOOLBAR_FILTER_GROUP_CLASSES\} \$\{TOOLBAR_FILTER_GROUP_NARROW_CLASSES\}`\}/.test(
    filterBarSource
  ),
  "the chips group must compose BOTH constants"
);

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
