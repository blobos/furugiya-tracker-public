/**
 * Offline assertions for the four aggregate filters (TASKS.md §T144).
 *
 * Same shape as `toolbarLayout.test.ts` / `conditionFilter.test.ts` / `reachNav.test.ts` — pure
 * data plus a read of the JSX files, no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/aggregateFilter.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * ## The failing-first proof
 *
 * `src/utils/aggregateFilter.ts` does not exist on the parent commit (`2e7503f`), so on the parent
 * this file cannot even be imported (`TS2307: Cannot find module './aggregateFilter'`). Each claim
 * below is also checkable by eye on that tree:
 *
 *   - `DROPDOWN_ROWS` is `[categories, conditions, sizes]` — three field rows, no switch
 *     (`src/utils/toolbarLayout.ts:293-297`), so §4 is red;
 *   - `DROPDOWN_PANEL_LABEL` reads `Category, condition and size filters` — it names three of the
 *     seven rows the owner asked for (`toolbarLayout.ts:324`), so §5 is red;
 *   - `FilterBar.tsx:1111` renders `` `${unseenCount} unseen` `` / `` `${seenCount} seen` `` and
 *     `:1176-1180` renders `` {soldCount} sold ``, so §8 is red;
 *   - `App.tsx:4305-4345` renders the `Active filters:` block, so §8 is red.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AGGREGATE_FILTERS,
  AGGREGATE_FILTER_KEYS,
  aggregateFilterFor,
  aggregateFilterHint,
  type AggregateFilterKey,
} from "./aggregateFilter";
import { BANNER_NEW_WINDOW_HOURS } from "./bannerStats";
import { CONDITION_FILTER_CHIP_ID, conditionFilterLabel } from "./conditionFilter";
import { windowToggleLabel } from "./feedWindowAge";
import { DROPDOWN_PANEL_LABEL, DROPDOWN_ROWS, dropdownRowsFor } from "./toolbarLayout";

const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = resolve(here, "..");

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

/**
 * §T156: the panel rows are deleted, so the descriptors' own two faces are what the test reads.
 * This is the same selection `face()` made (deleted with the rows), kept here so the
 * face assertions below still test the DATA rather than a renderer nobody mounts.
 */
const face = (key: AggregateFilterKey, pressed: boolean): string => {
  const filter = aggregateFilterFor(key);
  return filter ? (pressed ? filter.pressedLabel : filter.atRestLabel) : "";
};

/** Reads without comments, so prose that *quotes* a deleted render cannot satisfy a claim. */
const stripComments = (source: string): string =>
  source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^[ \t]*\/\/.*$/gm, "");

const filterBar = stripComments(readFileSync(resolve(srcRoot, "components/FilterBar.tsx"), "utf8"));
const app = stripComments(readFileSync(resolve(srcRoot, "App.tsx"), "utf8"));

// ---------------------------------------------------------------------------
// 1. Four descriptors, in the owner's order, one per key
// ---------------------------------------------------------------------------

equal(
  "four filters, in the order the owner named them",
  AGGREGATE_FILTER_KEYS,
  ["new", "price_drop", "detailed_only", "all_time"]
);
equal(
  "...and one descriptor per key, no duplicates",
  AGGREGATE_FILTERS.map((filter) => filter.key),
  [...AGGREGATE_FILTER_KEYS]
);
check(
  "every descriptor resolves through the lookup the panel uses",
  AGGREGATE_FILTERS.every((filter) => aggregateFilterFor(filter.key) === filter),
  "aggregateFilterFor() cannot find a descriptor it owns"
);
equal("an unknown key is not invented", aggregateFilterFor("sold"), undefined);

// ---------------------------------------------------------------------------
// 2. Every face NAMES ITS STATE — the §T139 lesson, for all four
// ---------------------------------------------------------------------------

for (const filter of AGGREGATE_FILTERS) {
  equal(`${filter.key}: the off face`, face(filter.key, false), filter.atRestLabel);
  equal(`${filter.key}: the on face`, face(filter.key, true), filter.pressedLabel);
  check(
    `${filter.key}: the two faces differ — one label cannot be honest in two states`,
    face(filter.key, false) !== face(filter.key, true),
    `both states read ${JSON.stringify(face(filter.key, false))}`
  );
  /**
   * The at-rest face must not open with an imperative — that is the §T139 defect (`Only Detailed`
   * on a feed hiding nothing) and the §T137 one (`All time` on a feed showing 30 days). `Showing …`
   * is the grammar both fixes settled on. The on face may name a narrowed set (`Price drops only`)
   * because that *is* the state; what is banned is the same word in both, which the assertion
   * above already fails on.
   */
  check(
    `${filter.key}: the at-rest face is a state, not an instruction`,
    !/^(hide|show|only|add|filter)\b/i.test(filter.atRestLabel),
    filter.atRestLabel
  );
  check(
    `${filter.key}: neither face is empty`,
    filter.atRestLabel.length > 0 && filter.pressedLabel.length > 0,
    JSON.stringify({ off: filter.atRestLabel, on: filter.pressedLabel })
  );
}

equal(
  "new: the 24-hour face is built from the one definition of 24",
  face("new", true),
  `Added in last ${BANNER_NEW_WINDOW_HOURS}h`
);
equal(
  "new: at rest it says the feed is showing every date",
  face("new", false),
  "Showing any date"
);
equal(
  "price_drop: at rest it says the feed is showing every price",
  face("price_drop", false),
  "Showing all prices"
);
equal(
  "price_drop: pressed, the narrowed set is named",
  face("price_drop", true),
  "Price drops only"
);

/**
 * **The two pairs §T137 and §T139 already own are reused by value, not re-typed.** If either
 * module's words move, this fails here rather than shipping two answers to one question.
 */
equal(
  "detailed_only: the pair is §T139's, unchanged",
  [face("detailed_only", false), face("detailed_only", true)],
  [conditionFilterLabel(false), conditionFilterLabel(true)]
);
equal(
  "detailed_only: the id is the chip's own, so every old probe still finds it",
  aggregateFilterFor("detailed_only")?.id,
  CONDITION_FILTER_CHIP_ID
);
equal(
  "all_time: the pair is §T137's, unchanged",
  [face("all_time", false), face("all_time", true)],
  [windowToggleLabel(false), windowToggleLabel(true)]
);
equal(
  "all_time: it has INVERTED polarity — on is the WIDER window",
  face("all_time", true),
  "Showing all time"
);
check(
  "all_time: the off face says which window you are in, not 'All time'",
  face("all_time", false).includes("30 days"),
  face("all_time", false)
);

// ---------------------------------------------------------------------------
// 3. Composable: four independent booleans, so every pair is legal
// ---------------------------------------------------------------------------

/**
 * The owner's sentence (2) asks for *"by aggregate not one button with multiple filters"* — four
 * switches, not one. `new` + `price drop` at once is the pair §T146's moved counts describe, so it
 * must be representable. There is no combination logic in this module for it to get wrong: four
 * separate descriptors, four separate booleans in `App`.
 */
equal("four independent keys — no grouping key exists", AGGREGATE_FILTER_KEYS.length, 4);
equal(
  "...and no key encodes a combination",
  AGGREGATE_FILTER_KEYS.filter((key) => key.includes("+") || key.includes("_and_")),
  []
);
check(
  "new + price drop: both faces exist independently, so the pair is renderable",
  face("new", false) !== face("price_drop", false) &&
    face("new", true) !== face("price_drop", true),
  "two switches share a face"
);

// ---------------------------------------------------------------------------
// 4. The row order: the four precede categories, and the three field rows are untouched
// ---------------------------------------------------------------------------

/**
 * §T156: **the four switches are no longer rows of this panel.** They were §T144's top section;
 * the owner then said *"it's already on the chips, so right now it's duplicated in the filters. the
 * filter ones need to be removed."* So `DROPDOWN_ROWS` holds the three FIELD rows only, and the four
 * keys are absent from it at every width — there is no `sm:`/`md:` gate that puts them back.
 */
equal(
  "§T156 DROPDOWN_ROWS is the three field rows only — no aggregate switch is a row",
  DROPDOWN_ROWS.map((row) => row.key),
  ["categories", "conditions", "sizes"]
);
equal(
  "§T156 ...and they are the three widgets those rows always rendered",
  DROPDOWN_ROWS.map((row) => row.control),
  ["checkboxes", "select", "select"]
);
check(
  "§T156 no aggregate key appears as a row at any width",
  // compared as strings: the row key union and the aggregate key union do not overlap any more,
  // which is the point — tsc would reject the direct comparison as impossible.
  AGGREGATE_FILTER_KEYS.every((key) => !DROPDOWN_ROWS.some((row) => (row.key as string) === key)),
  JSON.stringify(DROPDOWN_ROWS.map((row) => row.key))
);

const BOTH = { conditions: true, sizes: true };
const NEITHER = { conditions: false, sizes: false };
equal(
  "§T156 the three field rows when the feed has both fields",
  dropdownRowsFor(BOTH).map((row) => row.key),
  ["categories", "conditions", "sizes"]
);
/**
 * The §T22-era availability rule, unchanged and now the ONLY rule in this list: a field no listing
 * provides is not offered at all, and categories are always offered.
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

// ---------------------------------------------------------------------------
// 5. The panel's NAME says what the panel now holds
// ---------------------------------------------------------------------------

check(
  "§T156 the panel's name names the three rows it still holds",
  ["categor", "condition", "size"].every((word) => DROPDOWN_PANEL_LABEL.toLowerCase().includes(word)),
  DROPDOWN_PANEL_LABEL
);
for (const word of ["new", "price drop", "detailed only", "all time"]) {
  check(
    `§T156 the panel's name no longer promises "${word}" — that row is deleted`,
    !DROPDOWN_PANEL_LABEL.toLowerCase().includes(word),
    DROPDOWN_PANEL_LABEL
  );
}
check(
  "§T156 the panel's name is not the pre-§T144 spelling either",
  !/^Category, condition and size filters$/.test(DROPDOWN_PANEL_LABEL),
  DROPDOWN_PANEL_LABEL
);

// ---------------------------------------------------------------------------
// 7. Hints and glyphs
// ---------------------------------------------------------------------------

for (const filter of AGGREGATE_FILTERS) {
  check(
    `${filter.key}: the hint says what a press will DO, in both states`,
    aggregateFilterHint(filter.key, false).length > 10 &&
      aggregateFilterHint(filter.key, true).length > 10,
    JSON.stringify({
      off: aggregateFilterHint(filter.key, false),
      on: aggregateFilterHint(filter.key, true),
    })
  );
  check(
    `${filter.key}: the two hints differ — a tooltip that cannot say which way a press goes is not one`,
    aggregateFilterHint(filter.key, false) !== aggregateFilterHint(filter.key, true),
    aggregateFilterHint(filter.key, false)
  );
}
check(
  "detailed_only's hint is §T139's sentence, including the §T22 exemption clause",
  aggregateFilterHint("detailed_only", false).includes("Mercari/Rakuten"),
  aggregateFilterHint("detailed_only", false)
);
check(
  "an unknown key cannot throw inside a render (§T84)",
  face("nope" as never, true) === "" && aggregateFilterHint("nope" as never, true) === "",
  "an unknown key returned something"
);

// ---------------------------------------------------------------------------
// 8. Source reads — the renders that had to go, and the ones that had to stay
// ---------------------------------------------------------------------------

/**
 * **§T151 re-cut: the counts are back on DESKTOP only.** §T144 removed them at every width;
 * the owner, 2026-12-14: *"hide seen, sold shown in desktop should still show stats."* So the
 * three props and their `${n}` spans are restored, each inside a `!chromeRows.showing` branch
 * (§T172: the `showing` row's own key) -- the
 * same chrome-layout seam used by the toolbar -- and mobile chrome renders no count. The exact
 * wording (`${n} unseen` / `${n} seen` / `${n} sold`) is unchanged: this is a restore, not a
 * redesign. `pageSize.test.ts` §T151 asserts the guard; these checks pin that the spans exist
 * again and that no count is rendered unguarded.
 */
check(
  "T151 FilterBar renders the unseen count in a wide `showing` row (!chromeRows.showing)",
  /!chromeRows\.showing\s*&&[\s\S]{0,900}?unseenCount\} unseen/.test(filterBar),
  "the seen chip prints no desktop count"
);
check(
  "T151 FilterBar renders the seen count in a wide `showing` row (!chromeRows.showing)",
  /!chromeRows\.showing\s*&&[\s\S]{0,900}?seenCount\} seen/.test(filterBar),
  "the seen chip prints no desktop count"
);
check(
  "T151 FilterBar renders the sold count in a wide `showing` row (!chromeRows.showing)",
  /!chromeRows\.showing\s*&&[\s\S]{0,900}?soldCount\} sold/.test(filterBar),
  "the sold chip prints no desktop count"
);
check(
  "T151 the three count props are back in FilterBar, each with its reader (§T126)",
  /\bsoldCount\b/.test(filterBar) && /\bunseenCount\b/.test(filterBar) && /\bseenCount\b/.test(filterBar),
  "a restored count prop has no reader"
);
check(
  "`Hide Seen` survives — the owner removed the count, not the control",
  /Hide Seen/.test(filterBar) && /id="btn-filter-hide-seen"/.test(filterBar),
  "the Hide Seen control is gone"
);
check(
  "the sold button survives, with its pressed state",
  /id="btn-filter-hide-sold"/.test(filterBar) &&
    /aria-pressed=\{soldFilter === "hide"\}/.test(filterBar),
  "the sold button or its aria-pressed is gone"
);

/**
 * **The footer block is deleted at every width, not moved.** The owner said the bottom is not
 * wanted *"this also goes for the Desktop version"*, so a moved copy would put the same row back
 * one card later. `Active filters:` is the block's own words; the three pill labels are the three
 * renders it carried.
 */
check(
  "App.tsx contains no `Active filters:`",
  !/Active filters:/.test(app),
  "the footer row is still rendered"
);
for (const gone of ["Hiding Seen", "Hidden: no condition info", "Hiding Sold"]) {
  check(
    `App.tsx no longer renders the \`${gone}\` pill`,
    !app.includes(gone),
    `${gone} is still rendered`
  );
}

/**
 * **§T111's Undo survives the deletion.** The `x` pills went with the block; the Undo offer is the
 * `MarkAllSeenButton`'s, in the toolbar and in the pager, and it must not have gone with them.
 */
check(
  "the Undo offer is still wired — deleting the x pills must not take it",
  // §T157 removed the toolbar render; the single pager instance carries the offer through
  // `feedPagerProps` (`undo: seenUndo`, `onUndoMarkAllSeen: handleUndoMarkAllSeen`).
  /undo\s*:\s*seenUndo/.test(app) && /onUndoMarkAllSeen\s*:\s*handleUndoMarkAllSeen/.test(app),
  "the Undo offer left with the footer block"
);
check(
  "…and the footer pager still renders its own Mark-all-seen instance (§T71/§T111)",
  /feed-pager-bottom/.test(app) && /FooterSeenSlot/.test(app),
  "the footer instance went with the footer pills"
);

/**
 * §T156: **the panel renders NONE of the four switches any more — at either width.** The
 * render helpers went with the rows (`panelFilterId`, `aggregateFilterLabel`, `aggregateFilterGlyph`,
 * `AGGREGATE_FILTERS_LABEL` are deleted from the module, so this half is a compile-time fact); what
 * these checks pin is that the component did not reinvent a literal copy of a switch row, and that
 * the two §T146 counts the rows carried now print on their chips.
 */
check(
  "§T156 FilterBar renders no `dropdown-filter-*` panel switch",
  !/dropdown-filter-/.test(filterBar) && !/panelFilterId/.test(filterBar),
  "a panel switch is still rendered"
);
check(
  "§T156 FilterBar maps no aggregate switch inside the filter panel",
  !/AGGREGATE_FILTERS/.test(filterBar) && !/aggregateSwitches/.test(filterBar),
  "the panel's switch block is still in the component"
);
check(
  "§T156 the two §T146 counts print on the two chips instead",
  /id="btn-filter-new-only-count"/.test(filterBar) &&
    /id="btn-filter-price-drop-count"/.test(filterBar),
  "a moved count has no chip to print on"
);
check(
  "§T156 ...and each chip's number comes from the one formatter and has a sentence",
  /filterCountBadge\(filterCounts\.new\)/.test(filterBar) &&
    /filterCountTitle\(/.test(filterBar) &&
    /aggregateFilterHint\(/.test(filterBar),
  "a chip prints a number with no formatter or no tooltip"
);

/**
 * **`all_time` is wired to the pager's own handler**, not to a second toggle. §T137's control and
 * this row are two views of one boolean, so the panel receives `allTime` + `onToggleAllTime` from
 * `App` — the same pair §T137's pager bar is given through `feedPagerProps`.
 */
check(
  "App passes `allTime` and the pager's own handler to the toolbar",
  /allTime=\{feedAllTime\}/.test(app) && /onToggleAllTime=\{toggleFeedAllTime\}/.test(app),
  "the panel's all-time switch is not wired to the existing toggle"
);
check(
  "…so no second all-time state was introduced",
  (app.match(/setFeedAllTime\(/g) ?? []).length === 1,
  "App has more than one writer for the window"
);

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\naggregateFilter: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} aggregateFilter assertion(s) failed`);
}

console.log(`aggregateFilter: ${checks} checks passed`);