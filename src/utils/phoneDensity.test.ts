/**
 * Offline assertions for the phone density + Display pass (TASKS.md §T156).
 *
 * Same shape as `phoneLayout.test.ts` / `toolbarLayout.test.ts` — pure data plus reads of the JSX
 * files, no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/phoneDensity.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * ## The owner's words (2026-12-21)
 *
 * > "C+B, for mobile: mvoe the showing filtesr to the display new drop down from B. burger menu
 * > to the right. remove the currency. don't call it convert jpy, just select currency and add jpy
 * > to the list. for both: search expands on click. For desktop: filter dropdown shuold not have
 * > the showing filters dupllicated" · "about the columns: allow floor to be 1 for all, set default
 * > 3 for phone."
 *
 * ## The failing-first proof (the parent is `ed5467c`)
 *
 * Every block below is red on that tree and checkable by eye:
 *
 *   - §1 `COMPACT_COLUMN_MIN` is 3 and `GRID_COLUMN_MIN` is 2 (`columns.ts:11,14`);
 *   - §2 the toolbar's root is the literal `"space-y-4 mb-6"` in `FilterBar.tsx` and the row is
 *     `gap-y-2 … pt-1`, so no `sm:`-scoped phone value exists at all;
 *   - §3 the header wrapper is `flex items-center justify-between … md:contents` with NO
 *     `flex-wrap`, which is why the burger still painted between the logo and the title block;
 *   - §4 there is no `btn-phone-display`, no `dropdown-display-menu`, and the chips are rendered
 *     inline in row 4 at every width;
 *   - §5 `#btn-toggle-currency` has no width guard and the menu's select is hard-wired to
 *     `TARGET_CURRENCY_OPTIONS` / `Value = currencyTarget` / the literal `Convert JPY to`;
 *   - §6 there is no `btn-search-expand`: `#input-listings-search` is mounted unconditionally;
 *   - §7 `#dropdown-filters-menu` still renders `panelFilterId(filter.key)` rows for the four
 *     aggregate switches;
 *   - §8 the two §T146 counts print on those rows, not on the chips.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  COMPACT_COLUMN_MIN,
  GRID_COLUMN_MIN,
  defaultColumns,
} from "./columns";
import {
  CHROME_ROWS,
  CHROME_ROW_ATTRIBUTE,
  CHROME_ROW_FLAGS_OFF,
  CHROME_ROW_LATCHES_OFF,
  ChromeRowKey,
  LATCH_OFF,
  chromeRowCompact,
  chromeRowFlags,
  emptyChromeRowReadings,
  isChromeRowKey,
  nextWrappedChromeRow,
  nextWrappedChromeRows,
} from "./feedChrome";
import { SOLD_LAST_CHIP_ID } from "./soldLast";
import {
  PHONE_DISPLAY_LABEL,
  PHONE_DISPLAY_PANEL_ID,
  PHONE_DISPLAY_TRIGGER_ID,
  PHONE_SEARCH_COLLAPSE_ID,
  PHONE_SEARCH_EXPAND_ID,
  PHONE_SEARCH_OVERLAY_CLASSES,
  PHONE_SEARCH_ROW_CLASSES,
  TOOLBAR_ROOT_CLASSES,
  TOOLBAR_ROW_CLASSES,
  TOOLBAR_SEARCH_ROW_CLASSES,
  flexRowWraps,
} from "./toolbarLayout";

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

check("a single flex line is not a wrap", !flexRowWraps([{ top: 0, bottom: 32 }, { top: 4, bottom: 28 }]));
check("separate flex lines are a wrap", flexRowWraps([{ top: 0, bottom: 32 }, { top: 36, bottom: 68 }]));
check("touching flex lines are a wrap", flexRowWraps([{ top: 0, bottom: 32 }, { top: 32, bottom: 64 }]));
check("an empty flex row is not a wrap", !flexRowWraps([]));

// ---------------------------------------------------------------------------
// 0b. §T172 — the wrap latch is PER ROW: engage on that row's wrap, release only when WIDER
//
// §T167 asked the question once for the whole bar and returned ONE boolean, so any row wrapping
// dragged every other row into compact mode (the owner's report, 2026-12-23). Its release rule is
// kept word for word in intent — engage at the measured width, leave only on a reading WIDER than
// that, never on `wraps` alone — but the state is now one latch per row, keyed by
// `data-chrome-row`. These pins state that rule, and the independence the owner asked for.
// ---------------------------------------------------------------------------

const latchStep = (
  state: { engaged: boolean; engagedAtWidth: number | null },
  wraps: boolean,
  width: number,
  measure = true
) => nextWrappedChromeRow(state, { wraps, width }, measure);

equal("T172 a fitting row leaves its latch off", latchStep(LATCH_OFF, false, 1440), LATCH_OFF);
equal(
  "T172 a wrapped row engages at the width it was measured at",
  latchStep(LATCH_OFF, true, 1366),
  { engaged: true, engagedAtWidth: 1366 }
);
equal(
  "T172 a narrower reading does not release it (no flap)",
  latchStep({ engaged: true, engagedAtWidth: 1366 }, false, 1280),
  { engaged: true, engagedAtWidth: 1366 }
);
equal(
  "T172 ...nor does the exact engage width",
  latchStep({ engaged: true, engagedAtWidth: 1366 }, false, 1366),
  { engaged: true, engagedAtWidth: 1366 }
);
equal(
  "T172 a wider reading releases it, and forgets the width",
  latchStep({ engaged: true, engagedAtWidth: 1366 }, false, 1440),
  LATCH_OFF
);
/* The §T167 deadlock, kept as a pin on the per-row function: while a row is drawn compact its
   replacement cannot report a wrap, and even a still-wrapping reading must not hold a latch once
   the window is wider than where it engaged. */
equal(
  "T172 a still-wrapping reading WIDER than the engage width still releases (the 1920 deadlock)",
  latchStep({ engaged: true, engagedAtWidth: 1366 }, true, 1920),
  LATCH_OFF
);
equal(
  "T172 off the feed clears the latch, so widening cannot resurrect a stale measurement",
  latchStep({ engaged: true, engagedAtWidth: 1366 }, true, 1366, false),
  LATCH_OFF
);
equal("T172 clearing a latch that is already off is a no-op", latchStep(LATCH_OFF, true, 900, false), LATCH_OFF);
// The stale-width regression §T167 fixed, re-stated per row: the reading's width is the one the
// measurement took, so a wrap recorded at 1366 leaves at the first wider fitting layout (1440),
// whereas the stale-width bug (recorded 1440) held the row through 1440 and only left at 1600.
equal(
  "T172 a wrap recorded at its measured width (1366) releases at the first wider reading (1440)",
  latchStep({ engaged: true, engagedAtWidth: 1366 }, false, 1440),
  LATCH_OFF
);
equal(
  "T172 ...whereas the stale-width bug (recorded 1440) held that row through 1440 and only left at 1600",
  [
    latchStep({ engaged: true, engagedAtWidth: 1440 }, false, 1440),
    latchStep({ engaged: true, engagedAtWidth: 1440 }, false, 1600),
  ],
  [{ engaged: true, engagedAtWidth: 1440 }, LATCH_OFF]
);

// ---- the independence the owner asked for: a table where ONE row wraps ----------------------
//
// "a row that wraps should compact only itself (its platform pills stay pills, only that row's
// controls shrink), so the platform control stops moving into the filter row just because a
// different row wrapped." Each case names the ONE row that wrapped at 1280 and states every row's
// answer; if any other row moved, this table goes red.
const flagsAt1280 = (wrapped: ChromeRowKey[]) => {
  const readings = emptyChromeRowReadings(1280);
  for (const key of wrapped) readings[key] = { wraps: true, width: 1280 };
  return chromeRowFlags(false, nextWrappedChromeRows(CHROME_ROW_LATCHES_OFF, readings, true));
};

for (const key of CHROME_ROWS) {
  equal(
    `T172 only the ${key} row wraps -> only the ${key} row is compact`,
    flagsAt1280([key]),
    { ...CHROME_ROW_FLAGS_OFF, [key]: true }
  );
}
equal(
  "T172 the owner's case: only the FILTER row wraps -> the platform pills stay pills",
  flagsAt1280(["filters"]).platform,
  false
);
equal(
  "T172 ...and the inverse: only the PLATFORM row wraps -> the filters row is untouched",
  flagsAt1280(["platform"]).filters,
  false
);
equal(
  "T172 two wrapping rows compact exactly those two",
  flagsAt1280(["filters", "showing"]),
  { ...CHROME_ROW_FLAGS_OFF, filters: true, showing: true }
);
equal(
  "T172 nothing wrapped at 1280 -> nothing is compact",
  flagsAt1280([]),
  CHROME_ROW_FLAGS_OFF
);

// ---- per-row RELEASE: a row that engaged at N stays engaged until the window is wider --------
{
  const engagedAt1280 = nextWrappedChromeRows(
    CHROME_ROW_LATCHES_OFF,
    { ...emptyChromeRowReadings(1280), platform: { wraps: true, width: 1280 } },
    true
  );
  equal(
    "T172 only the platform latch engaged at 1280",
    chromeRowFlags(false, engagedAt1280),
    { ...CHROME_ROW_FLAGS_OFF, platform: true }
  );
  const at1280 = nextWrappedChromeRows(engagedAt1280, emptyChromeRowReadings(1280), true);
  equal(
    "T172 the platform row stays compact at the width it engaged (1280)",
    chromeRowFlags(false, at1280).platform,
    true
  );
  const at1279 = nextWrappedChromeRows(engagedAt1280, emptyChromeRowReadings(1279), true);
  equal(
    "T172 one pixel NARROWER (1279) still holds it — only a wider reading releases a latch",
    chromeRowFlags(false, at1279).platform,
    true
  );
  const at1281 = nextWrappedChromeRows(engagedAt1280, emptyChromeRowReadings(1281), true);
  equal(
    "T172 a row that engaged at 1280 is released at 1281 — per row, not per bar",
    chromeRowFlags(false, at1281),
    CHROME_ROW_FLAGS_OFF
  );
  // and one row's release cannot release another's
  const bothEngaged = nextWrappedChromeRows(
    engagedAt1280,
    { ...emptyChromeRowReadings(1280), showing: { wraps: true, width: 1280 } },
    true
  );
  const onlyShowingReleasedFirst = nextWrappedChromeRows(
    { ...bothEngaged, platform: { engaged: true, engagedAtWidth: 1600 } },
    emptyChromeRowReadings(1400),
    true
  );
  equal(
    "T172 a 1400 reading releases the row that engaged at 1280 and keeps the one that engaged at 1600",
    chromeRowFlags(false, onlyShowingReleasedFirst),
    { ...CHROME_ROW_FLAGS_OFF, platform: true }
  );
}

// ---- the inputs themselves ------------------------------------------------------------------
equal(
  "T172 five measured rows, in the toolbar's render order",
  [...CHROME_ROWS],
  ["search", "platform", "filters", "display", "showing"]
);
equal("T172 the row attribute is `data-chrome-row`", CHROME_ROW_ATTRIBUTE, "data-chrome-row");
equal(
  "T172 only the five keys are recognised, and nothing else is",
  ["platform", "filters", "display", "search", "showing", "header", "", null].map((v) => isChromeRowKey(v)),
  [true, true, true, true, true, false, false, false]
);
check(
  "T172 `compactOnly` (the 640 px rule) ORs into EVERY row and cannot be released",
  CHROME_ROWS.every((key) => chromeRowCompact(true, CHROME_ROW_LATCHES_OFF[key]) === true) &&
    CHROME_ROWS.every((key) => chromeRowCompact(false, CHROME_ROW_LATCHES_OFF[key]) === false) &&
    chromeRowCompact(true, { engaged: false, engagedAtWidth: null }) === true,
  "the 640 px rule is not ORed into every row"
);
equal(
  "T172 a latch set that changes nothing is returned BY REFERENCE (no re-render on a no-op tick)",
  nextWrappedChromeRows(CHROME_ROW_LATCHES_OFF, emptyChromeRowReadings(1440), true) ===
    CHROME_ROW_LATCHES_OFF,
  true
);

const stripComments = (source: string): string =>
  source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^[ 	]*\/\/.*$/gm, "");

const readTsx = (rel: string): string =>
  stripComments(readFileSync(resolve(srcRoot, rel), "utf8"));

const app = readTsx("App.tsx");
const filterBar = readTsx("components/FilterBar.tsx");
const toolbarLayout = readTsx("utils/toolbarLayout.ts");
const feedChromeSource = readTsx("utils/feedChrome.ts");
check("§T156 App.tsx was read", app.length > 1000, "App.tsx missing");
check("§T156 FilterBar.tsx was read", filterBar.length > 1000, "FilterBar.tsx missing");
check(
  "§T172 no whole-bar path is left behind: the bar-wide API is DELETED, not parked",
  !/feedChromeMode|nextWrappedChrome|WrappedChromeState|WRAPPED_CHROME_OFF/.test(feedChromeSource) &&
    !/mobileChrome/.test(app) &&
    !/mobileChrome/.test(filterBar) &&
    !/wrappedChrome/.test(app),
  "a bar-wide chrome symbol still exists (feedChrome.ts, App.tsx or FilterBar.tsx)"
);
check(
  "§T172 App reads ONE width per measurement pass and feeds the per-row decision",
  /const width = typeof window !== "undefined" \? window\.innerWidth : windowWidth/.test(app) &&
    /readChromeRows\(width\)/.test(app) &&
    /nextWrappedChromeRows\(/.test(app) &&
    /const chromeRows = chromeRowFlags\(compactOnly, chromeLatches\)/.test(app),
  "App does not take one live width and hand it to nextWrappedChromeRows"
);
check(
  "§T172 the measurement is keyed by the row's own attribute, never by node identity",
  /getAttribute\(CHROME_ROW_ATTRIBUTE\)/.test(app) && /isChromeRowKey\(key\)/.test(app),
  "App does not read the row key off the DOM"
);
check(
  "§T172 every measured row carries its own data-chrome-row key in FilterBar",
  // `platform` and `showing` are plain literals on their rows; `display` is a conditional pair
  // because its compact replacement (the `Display` sheet trigger) must NOT be measured.
  filterBar.includes('data-chrome-row="platform"') &&
    filterBar.includes('data-chrome-row="showing"') &&
    /data-chrome-row=\{chromeRows\.display \? undefined : 'display'\}/.test(filterBar) &&
    // the ROW keys are written inline (a literal on the pill row and on the chips group, and a
    // `chromeRows.<key> ? undefined : '<key>'` pair on the two rows whose compact replacement must
    // not be measured); the CHIPS group inside the filters row carries the third literal.
    /data-chrome-row=\{chromeRows\.search \? undefined : 'search'\}/.test(filterBar) &&
    /data-chrome-row=\{chromeRows\.filters \? undefined : 'filters'\}/.test(filterBar),
  "a measured row is missing its data-chrome-row key"
);
check(
  "§T172 the platform row's shape reads ITS OWN key (the owner's case)",
  /platformControlShape\(chromeRows\.platform\)/.test(filterBar) &&
    !/platformControlShape\(compactOnly\)/.test(filterBar),
  "the platform control is not driven by chromeRows.platform"
);
check(
  "§T172 the display row's controls read `display`, and the chips read `showing`",
  /\{!chromeRows\.display && sortSelect\}/.test(filterBar) &&
    /\{!chromeRows\.display && viewModeControl\}/.test(filterBar) &&
    /\{!chromeRows\.display && columnControl\}/.test(filterBar) &&
    /\{!chromeRows\.display && \(/.test(filterBar) &&
    /data-chrome-row="showing"/.test(filterBar),
  "a display-row control or the chips row reads the wrong key"
);
check(
  "§T172 no consumer of the platform row reads another row's key",
  !/platformControlShape\(chromeRows\.(filters|display|showing|search)\)/.test(filterBar),
  "the platform shape reads a foreign key"
);
check(
  "§T172 `compactOnly` still governs view-mode availability and page-size defaults",
  /const activeViewMode = effectiveViewMode\(viewMode, windowWidth\)/.test(app) &&
    /const compactOnly = isCompactOnlyViewport\(windowWidth\)/.test(app) &&
    /disabled=\{compactOnly\}/.test(filterBar),
  "the 640 px listing rule stopped feeding effectiveViewMode / the disabled view buttons"
);
check(
  "§T172 the two every-row guards that must stay every-row still OR compactOnly in",
  /chromeRowFlags\(compactOnly, chromeLatches\)/.test(app) &&
    /const chromeRowCompact = \(compactOnly: boolean, latch: ChromeRowLatch\): boolean =>\s*compactOnly \|\| latch\.engaged;/.test(feedChromeSource),
  "chromeRowFlags no longer ORs the 640 px rule into every row"
);
check(
  "§T172 the header follows ONE row's key — `search` — and the reason is written down",
  // The reason lives in a docblock, so it is read from the RAW file: a stripped source could
  // never carry it, and the point of the pin is that the choice is argued where it is made.
  /const headerCompact = chromeRows\.search;/.test(app) &&
    /Why `search`: the header's compact shape/.test(readFileSync(resolve(srcRoot, "App.tsx"), "utf8")),
  "the header's key is not named, or the reason is missing"
);
check(
  "§T172 the measurement still re-evaluates on row and container size changes",
  /flexRowWraps\(/.test(app) &&
    /document\.querySelector<HTMLElement>\("header"\)/.test(app) &&
    /child\.id === FEED_RESULTS_ID\) break/.test(app) &&
    /style\.flexDirection === "row"/.test(app) &&
    /new ResizeObserver\(evaluateChromeRows\)/.test(app),
  "wrap detection must still re-evaluate actual rows"
);

const countOccurrences = (source: string, needle: string): number =>
  source.split(needle).length - 1;

// ---------------------------------------------------------------------------
// 0. T163 — the phone's three primary toolbar controls share one row
// ---------------------------------------------------------------------------

/**
 * **§T188 RE-CUT this pin, it did not delete it.** The owner, 2026-12-30: *"move display drop
 * down to leftmost"*. §T163 pinned the opposite order — Platforms → Filters → Display — and
 * that order was the DOM order of the three triggers inside the ONE shared row wrapper
 * (`chromeRows.platform || chromeRows.filters || chromeRows.display`), so moving Display to
 * the left is moving its whole JSX block above the platform block in `FilterBar.tsx`.
 *
 * The claim this protects is unchanged — *the three compact controls render in one fixed,
 * pinned left-to-right order* — only its value changed. The "every index >= 0" guard is kept
 * so a deleted control still fails rather than silently comparing -1 < -1, and the three
 * indices are still compared in one expression. Nothing was loosened.
 */
const displayTriggerAt = filterBar.indexOf("id={PHONE_DISPLAY_TRIGGER_ID}");
const platformTriggerAt = filterBar.indexOf("id={PLATFORM_SELECT_TRIGGER_ID}");
const filtersTriggerAt = filterBar.indexOf('id="btn-dropdown-filters"');
const phoneControlOrder = [displayTriggerAt, platformTriggerAt, filtersTriggerAt];
const filterShortLabelAt = filterBar.indexOf('id="dropdown-filters-short-label"');
const filterShortLabelEnd = filterBar.indexOf("</span>", filterShortLabelAt);
const filterShortLabel = filterBar.slice(filterShortLabelAt, filterShortLabelEnd);
const displayTriggerStart = filterBar.lastIndexOf("<button", displayTriggerAt);
const displayTriggerEnd = filterBar.indexOf(">\n", displayTriggerAt);
const displayTriggerTag = filterBar.slice(displayTriggerStart, displayTriggerEnd);
check(
  "T163/§T188 the compact controls render in Display → Platforms → Filters order",
  phoneControlOrder.every((at) => at >= 0) &&
    phoneControlOrder[0] < phoneControlOrder[1] &&
    phoneControlOrder[1] < phoneControlOrder[2],
  JSON.stringify(phoneControlOrder)
);
/**
 * **§T188: the Display PANEL travels with its trigger — the move is the whole block.**
 *
 * The owner asked for the dropdown, not a lone button: `dropdown-display-menu` must sit in the
 * same place in the file as `#btn-phone-display` (before the platform block), because the panel
 * is anchored to the trigger's wrapper (`ref={displayMenuRef}`, `relative shrink-0`) — a trigger
 * moved without its panel would open a menu from a box that is no longer its own.
 *
 * This is NEW with §T188 and is why the gate count moves: the §T163 order check was a re-cut of
 * an existing value, so on its own it could not tell a reader that a behaviour changed.
 */
const displayPanelAt = filterBar.indexOf("id={PHONE_DISPLAY_PANEL_ID}");
check(
  "§T188 the Display panel moves WITH its trigger — the whole block sits before the platform block",
  displayPanelAt >= 0 &&
    displayPanelAt > displayTriggerAt &&
    displayPanelAt < platformTriggerAt,
  JSON.stringify({ displayTriggerAt, displayPanelAt, platformTriggerAt })
);
check(
  "T163 the compact controls share a single non-wrapping row",
  /export const PHONE_CONTROLS_ROW_CLASSES\s*=\s*"flex flex-nowrap items-center gap-1 min-w-0" as const;/.test(
    toolbarLayout
  ) &&
    // §T172: that row is the one box the three compact controls share, and it is chosen by the
    // union of THEIR keys (a `contents` wrapper cannot be measured). `PHONE_CONTROLS_ROW_CLASSES`
    // is still the one spelling of the row, and the `flex-wrap` the wide-platform case adds never
    // reaches a compact row — `PHONE_CONTROLS_ROW_CLASSES` itself still carries `flex-nowrap`.
    /chromeRows\.platform \|\| chromeRows\.filters \|\| chromeRows\.display/.test(filterBar) &&
    /\$\{PHONE_CONTROLS_ROW_CLASSES\}/.test(filterBar) &&
    /\$\{chromeRows\.platform \? "" : "flex-wrap"\}/.test(filterBar),
  "the shared phone row class is missing or can wrap"
);
check(
  "T163 Filters is the first visible label compacted at very narrow widths",
  /max-\[420px\]:hidden/.test(filterShortLabel) &&
    /\{dropdownShortLabel\(filteredDropdowns\.activeCount\)\}/.test(filterShortLabel),
  "the Filters label does not compact to its icon first"
);
check(
  "T163 icon-only Filters and Display triggers keep accessible names",
  /aria-label=\{`\$\{DROPDOWN_PANEL_LABEL\}: \$\{filteredDropdowns\.label\}`\}/.test(filterBar) &&
    /aria-label=\{PHONE_DISPLAY_LABEL\}/.test(displayTriggerTag),
  "an icon-only control has no accessible name"
);

// ---------------------------------------------------------------------------
// 1. Columns: floor 1 for both views, phone default still 3
// ---------------------------------------------------------------------------

equal(
  "§T156 the grid floor is 1",
  GRID_COLUMN_MIN,
  1
);
equal(
  "§T156 the compact floor is 1",
  COMPACT_COLUMN_MIN,
  1
);
equal(
  "§T156 the phone still opens at 3 compact tiles and the desktop at 6",
  [defaultColumns("compact", 375), defaultColumns("compact", 640)],
  [3, 6]
);
check(
  "§T156 the stepper's disabled rule and min both read the constants (no literal 2 or 3 for the floor)",
  /disabled=\{gridColumns <= GRID_COLUMN_MIN\}/.test(filterBar) &&
    /disabled=\{compactColumns <= COMPACT_COLUMN_MIN\}/.test(filterBar) &&
    /min=\{GRID_COLUMN_MIN\}/.test(filterBar) &&
    /min=\{COMPACT_COLUMN_MIN\}/.test(filterBar),
  "a floor was hard-coded in the toolbar"
);

// ---------------------------------------------------------------------------
// 2. Vertical density — the feed toolbar is compact on phones and desktop
// ---------------------------------------------------------------------------

/** T164 intentionally tightens the vertical rhythm at both widths. */
check(
  "T164 the toolbar root uses less vertical spacing at both widths",
  /\bspace-y-1\b/.test(TOOLBAR_ROOT_CLASSES) &&
    /\bsm:space-y-2\b/.test(TOOLBAR_ROOT_CLASSES) &&
    /\bmb-2\b/.test(TOOLBAR_ROOT_CLASSES) &&
    /\bsm:mb-3\b/.test(TOOLBAR_ROOT_CLASSES),
  TOOLBAR_ROOT_CLASSES
);
check(
  "§T156 the search row's gap is `gap-2 sm:gap-3`",
  /\bgap-2\b/.test(TOOLBAR_SEARCH_ROW_CLASSES) &&
    /\bsm:gap-3\b/.test(TOOLBAR_SEARCH_ROW_CLASSES) &&
    !/\bgap-3\b/.test(TOOLBAR_SEARCH_ROW_CLASSES.replace(/\bsm:gap-3\b/, "")),
  TOOLBAR_SEARCH_ROW_CLASSES
);
check(
  "§T156 the chip row keeps gap-x-4 and justify-between and restores pt-1 at `sm`",
  /\bjustify-between\b/.test(TOOLBAR_ROW_CLASSES) &&
    /\bgap-x-4\b/.test(TOOLBAR_ROW_CLASSES) &&
    /\bpt-0\b/.test(TOOLBAR_ROW_CLASSES) &&
    /\bsm:pt-1\b/.test(TOOLBAR_ROW_CLASSES) &&
    /\bgap-y-1\b/.test(TOOLBAR_ROW_CLASSES) &&
    /\bsm:gap-y-2\b/.test(TOOLBAR_ROW_CLASSES),
  TOOLBAR_ROW_CLASSES
);
check(
  "§T156 the search input and both selects take py-2 on a phone and py-2.5 at `sm`",
  countOccurrences(filterBar, "py-2 sm:py-2.5") >= 3,
  `found ${countOccurrences(filterBar, "py-2 sm:py-2.5")} `
);

// ---------------------------------------------------------------------------
// 3. The burger is at the header's right edge at every width
// ---------------------------------------------------------------------------

/**
 * **Why the T153 pin could not see this and these can.** T153 made the row a row and pinned
 * `justify-between`, but the title block carries `order-last`, and `order-last` only means "on the
 * next line" when the row can WRAP. Without `flex-wrap` it instead paints the title *after* the
 * burger, so line 1 read `古I | Menu | Unified Listings Feed` — the owner's report verbatim. The
 * wrapper's own class list is therefore what this asserts, and the title block's `order-last` is
 * asserted to still be there (it is the other half of the two-line header).
 */
const wrapperAt = app.indexOf('className={`flex flex-wrap items-center justify-between gap-2 min-w-0 flex-1 ${headerCompact ? "" : "md:contents"}`}');
check(
  "§T156 the header wrapper wraps, pinning and dissolving only in desktop chrome",
  wrapperAt >= 0,
  "no wrapper carries `flex-wrap … justify-between … md:contents`"
);
const burgerAt = app.indexOf('id="btn-app-menu"');
const homeAt = app.indexOf('id="btn-header-home"');
const titleAt = app.indexOf('id="header-view-title"');
/**
 * DOM order is logo → title block → burger (the burger is the wrapper's LAST child, which is what
 * lets `justify-between` pin it to the right edge); the title block's `order-last` is what moves it
 * to line 2. Asserting the source order pins the last-child fact, and the wrapper's `flex-wrap`
 * above is the other half of the two-line header.
 */
check(
  "§T156 the burger is the wrapper's last child, after the logo and the title block",
  wrapperAt >= 0 && homeAt > wrapperAt && titleAt > homeAt && burgerAt > titleAt,
  JSON.stringify({ wrapperAt, homeAt, titleAt, burgerAt })
);
check(
  "§T156 the title block stays on line 2 in mobile chrome",
  /className=\{`order-last w-full[\s\S]{0,300}headerCompact \? "" : "md:order-none/.test(app),
  "the title block lost `order-last`, so it can no longer wrap under line 1"
);
equal(
  "§T156 exactly one burger and one logo remain (no width-split copy)",
  [countOccurrences(app, 'id="btn-app-menu"'), countOccurrences(app, 'id="btn-header-home"')],
  [1, 1]
);
check(
  "Grid and List availability remains tied to compactOnly, not chrome wrapping",
  /disabled=\{compactOnly\}/.test(filterBar) &&
    /effectiveViewMode\(viewMode, windowWidth\)/.test(app),
  "changing chrome layout must not disable desktop listing views"
);
check(
  "the page-size select moves with the `display` row while its options still use viewport width",
  /showPagerPageSizeSelect\(pageSizeInSheet\)/.test(app) &&
    /pageSizeOptions\(pageSize, pageSizeViewportWidth\)/.test(app) &&
    /pageSizeOptions\(pageSize, pageSizeViewportWidth\)/.test(filterBar),
  "chrome placement and page-size behavior have been coupled"
);

// ---------------------------------------------------------------------------
// 4. Option B — the phone's `Display` sheet
// ---------------------------------------------------------------------------

equal("§T156 the Display sheet's ids and label are the constants the tests read", [PHONE_DISPLAY_TRIGGER_ID, PHONE_DISPLAY_PANEL_ID, PHONE_DISPLAY_LABEL], ["btn-phone-display", "dropdown-display-menu", "Display"]);
check(
  "§T156 the Display trigger renders from the constant when a row it holds is compact",
  /id=\{PHONE_DISPLAY_TRIGGER_ID\}/.test(filterBar) &&
    /\(chromeRows\.display \|\| chromeRows\.showing \|\| chromeRows\.filters\) && \(/.test(filterBar),
  "the Display trigger is missing or has no mobile-chrome guard"
);
check(
  "§T156 the Display panel renders from the constant inside the same branch",
  /id=\{PHONE_DISPLAY_PANEL_ID\}/.test(filterBar) &&
    /aria-controls=\{PHONE_DISPLAY_PANEL_ID\}/.test(filterBar),
  "the Display panel or its aria-controls is missing"
);
check(
  "§T156/§T172 the view-mode buttons and the column stepper leave their row for a compact `display` row",
  /\{!chromeRows\.display && viewModeControl\}/.test(filterBar) &&
    /\{!chromeRows\.display && columnControl\}/.test(filterBar),
  "row 3 still renders them at every width"
);
check(
  "§T156/§T172 the Sold last chip is inside the shared `showingChips` element (one render, both rows)",
  (() => {
    const chipsAt = filterBar.indexOf("const showingChips = (");
    const endAt = filterBar.indexOf("const sortSelect = (", chipsAt);
    const chipAt = filterBar.indexOf('id={SOLD_LAST_CHIP_ID}');
    return chipsAt >= 0 && endAt > chipsAt && chipAt > chipsAt && chipAt < endAt;
  })(),
  "the chip is not in `showingChips`, so the phone's Display sheet would not carry it"
);
check(
  "§T156/§T172 the showing chips leave their row for a compact `showing` row",
  /\{!chromeRows\.showing && \(\s*<div data-chrome-row="showing" className=\{`\$\{TOOLBAR_FILTER_GROUP_CLASSES\}/.test(
    filterBar
  ),
  "row 4 still renders the chips at every width"
);
check(
  "§T156/§T172 the Display sheet is what carries both when their rows are compact",
  /\{showingChips\}/.test(filterBar) &&
    /\{chromeRows\.display && viewModeControl\}/.test(filterBar) &&
    /\{chromeRows\.display && columnControl\}/.test(filterBar),
  "the Display sheet does not render the moved controls"
);

/**
 * **No moved control lost its id, and none is rendered twice.** Every id that existed in this file
 * before §T156 is still in it exactly once (a hoisted element keeps one literal), plus the two new
 * phone controls.
 */
const FILTERBAR_IDS = [
  "input-listings-search",
  "btn-clear-search",
  "search-status",
  "select-brand-filter",
  "brand-source-status",
  "select-sort-filter",
  "btn-toggle-currency",
  "btn-view-grid",
  "btn-view-compact",
  "btn-view-list",
  "input-grid-columns",
  "input-compact-columns",
  // §T157: `btn-mark-all-seen` left the toolbar (the single render is the pager's
  // `btn-mark-all-seen-footer` in App.tsx), so the FilterBar id sweep no longer lists it.
  "btn-filter-hide-seen",
  "btn-filter-hide-no-condition",
  "btn-filter-hide-sold",
  "btn-filter-price-drop",
  "btn-filter-new-only",
  "btn-filter-watchlist",
  "btn-window-toggle",
  "btn-dropdown-filters",
  "dropdown-filters-short-label",
  "dropdown-filters-label",
  "dropdown-filters-menu",
  "dropdown-row-categories",
  "btn-category-clear",
  "btn-category-close",
];
for (const id of FILTERBAR_IDS) {
  equal(`§T156 #${id} still occurs exactly once in FilterBar.tsx`, countOccurrences(filterBar, `id="${id}"`), 1);
}
// §T189: the `Sold last` display option's id is a CONSTANT (`SOLD_LAST_CHIP_ID`) the way §T145/§T156
// made the two phone triggers, so it is not in the literal sweep above; it is asserted here instead,
// with the same "exactly once" the sweep means.
equal(
  "§T189 the Sold last chip id is the constant the tests read",
  SOLD_LAST_CHIP_ID,
  "btn-filter-sold-last"
);
for (const id of ["btn-filter-new-only-count", "btn-filter-price-drop-count"]) {
  equal(`§T156 the moved count #${id} occurs exactly once`, countOccurrences(filterBar, `id="${id}"`), 1);
}
equal(
  "§T156 the search expand/collapse ids are the constants",
  [PHONE_SEARCH_EXPAND_ID, PHONE_SEARCH_COLLAPSE_ID],
  ["btn-search-expand", "btn-search-collapse"]
);

// ---------------------------------------------------------------------------
// 5. Currency: the toggle leaves the PHONE only, the menu select gains JPY there
// ---------------------------------------------------------------------------

check(
  "§T156/§T172 `#btn-toggle-currency` is inside a `!chromeRows.display` branch (the menu takes over)",
  /!chromeRows\.display && \(\s*<div className="flex items-center gap-1\.5">\s*<button\s*type="button"\s*id="btn-toggle-currency"/.test(
    filterBar.replace(/\s+/g, " ")
  ) ||
    (/!chromeRows\.display && \([\s\S]{0,600}?id="btn-toggle-currency"/.test(filterBar) &&
      /\{\/\* §T156: \*\*hidden when the `display` row is compact\.\*\*/.test(readFileSync(resolve(srcRoot, "components/FilterBar.tsx"), "utf8"))),
  "the toggle is rendered at every width"
);
check(
  "§T156/§T172 AppMenu's label comes from `currencySelectLabel(chromeDisplayCompact)`",
  /currencySelectLabel\(chromeDisplayCompact\)/.test(app),
  "the menu label is still the hard-coded `Convert JPY to`"
);
check(
  "§T156/§T172 AppMenu's options come from `currencySelectOptions(chromeDisplayCompact)`",
  /currencySelectOptions\(chromeDisplayCompact\)\.map/.test(app),
  "the menu still maps `TARGET_CURRENCY_OPTIONS` directly"
);
check(
  "§T156/§T172 AppMenu's value comes from `currencySelectValue(chromeDisplayCompact, currency, currencyTarget)`",
  /value=\{currencySelectValue\(chromeDisplayCompact, currency, currencyTarget\)\}/.test(app),
  "the select's value is not width-aware"
);
check(
  "§T156/§T172 App passes the `display` row's key and `currency` to AppMenu",
  /chromeDisplayCompact=\{chromeRows\.display\}/.test(app) && /currency=\{currency\}/.test(app),
  "AppMenu cannot know the row's shape or the viewed currency"
);
check(
  "§T156/§T172 the compact display row's handler sets the VIEW (`setCurrency(target)`) before the shared writer",
  /if \(chromeRows\.display\) \{\s*setCurrency\(target\);/.test(app),
  "picking JPY in a compact display row would not switch the view"
);
check(
  "§T156 mobile chrome's JPY pick does not persist a target (isTargetCurrency still refuses it)",
  /if \(target === "JPY"\) \{\s*const yenPair/.test(app),
  "mobile chrome's JPY pick reaches the stored target"
);

// ---------------------------------------------------------------------------
// 6. Search expands on click, at BOTH widths
// ---------------------------------------------------------------------------

check(
  "§T156 the collapsed slot is `#btn-search-expand` and it expands the box",
  /id=\{PHONE_SEARCH_EXPAND_ID\}/.test(filterBar) &&
    // §T174: the press still expands the box; it now enters the three-state machine instead of
    // setting a boolean, which is what makes the typing state reachable at all.
    /onClick=\{\(\) => applySearchEvent\(\{ kind: 'expand' \}\)\}/.test(filterBar),
  "there is no expand trigger, or it does not expand"
);
check(
  "§T156 the open box is the same `#input-listings-search`, focused on expand",
  countOccurrences(filterBar, 'id="input-listings-search"') === 1 &&
    /ref=\{searchInputRef\}/.test(filterBar) &&
    /searchInputRef\.current\?\.focus\(\)/.test(filterBar),
  "the input lost its id or never receives focus"
);
// §T174 re-cut the expression, not the rule: a term still keeps the box mounted (§T81). The open
// state is now the three-state machine's `searchSlotMounted(searchState)`, and `searchState` re-applies
// the term on every render — so the rule survives even a handler that forgets to set a boolean.
check(
  "§T156/§T174 a term keeps the box OPEN \u2014 a hidden filter that still filters is not allowed (§T81)",
  /const searchOpen = searchSlotMounted\(searchState\)/.test(filterBar) &&
    /const searchState = normalizeSearchMode\(searchMode, searchTerm\)/.test(filterBar),
  "an active search can be collapsed out of sight"
);
check(
  "§T156 the collapse handle exists only on an empty box (it is the Clear button's else branch)",
  /id=\{PHONE_SEARCH_COLLAPSE_ID\}/.test(filterBar) && /\{searchTerm \? \(/.test(filterBar),
  "a box holding a term can be collapsed"
);
check(
  "§T165 on mobile the search button shares a row with brands/sort and uses relative positioning",
  /\brelative\b/.test(PHONE_SEARCH_ROW_CLASSES) &&
    /\bflex-row\b/.test(PHONE_SEARCH_ROW_CLASSES) &&
    /\bitems-center\b/.test(PHONE_SEARCH_ROW_CLASSES) &&
    filterBar.includes("chromeRows.search ? PHONE_SEARCH_ROW_CLASSES : TOOLBAR_SEARCH_ROW_CLASSES"),
  PHONE_SEARCH_ROW_CLASSES
);
check(
  "§T165 when expanded on mobile the search input floats over the row above neighbours without shifting layout",
  /\babsolute\b/.test(PHONE_SEARCH_OVERLAY_CLASSES) &&
    /\binset-x-0\b/.test(PHONE_SEARCH_OVERLAY_CLASSES) &&
    /\bz-20\b/.test(PHONE_SEARCH_OVERLAY_CLASSES) &&
    filterBar.includes("className={PHONE_SEARCH_OVERLAY_CLASSES}>{searchControl}</div>") &&
    filterBar.includes('<div aria-hidden="true" className="shrink-0 w-10 h-10" />'),
  PHONE_SEARCH_OVERLAY_CLASSES
);

// ---------------------------------------------------------------------------
// 7. The Filters panel no longer duplicates the four switches
// ---------------------------------------------------------------------------

check(
  "§T156 the filter panel renders no aggregate switch at either width",
  !/panelFilterId/.test(filterBar) && !/AGGREGATE_FILTERS/.test(filterBar.replace(/`AGGREGATE_FILTERS`/g, "")),
  "a panel switch is still rendered"
);
check(
  "§T156 the panel itself survives with its three field rows",
  /id="dropdown-filters-menu"/.test(filterBar) &&
    /dropdown-row-categories/.test(filterBar) &&
    /dropdownRows\s*\.filter\(\(row\) => row\.key !== 'categories'\)/.test(filterBar),
  "the categories/conditions/sizes rows went with the switches"
);
check(
  "§T156 the two §T146 counts print on their chips, not on panel rows",
  /id="btn-filter-new-only-count"/.test(filterBar) &&
    /id="btn-filter-price-drop-count"/.test(filterBar) &&
    /filterCountBadge\(filterCounts\.new\)/.test(filterBar) &&
    /filterCountBadge\(filterCounts\.priceDrops\)/.test(filterBar),
  "a moved count has no chip to print on"
);
check(
  "§T156 the desktop-only Hide Seen / Sold counts are untouched (§T151)",
  /!chromeRows\.showing[\s\S]{0,900}?unseenCount\} unseen/.test(filterBar) &&
  /!chromeRows\.showing[\s\S]{0,900}?soldCount\} sold/.test(filterBar),
  "§T151's desktop counts went with the panel rows"
);

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\nphoneDensity: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} phoneDensity assertion(s) failed`);
}

console.log(`phoneDensity: ${checks} checks passed`);
