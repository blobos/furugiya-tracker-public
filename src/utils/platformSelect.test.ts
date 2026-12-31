/**
 * Offline assertions for the platform dropdown (TASKS.md §T145).
 *
 * Same shape as `toolbarLayout.test.ts` / `aggregateFilter.test.ts` — pure data plus reads of the
 * JSX file, no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/platformSelect.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * ## The failing-first proof
 *
 * `src/utils/platformSelect.ts` does not exist on the parent commit (`9ffaa4d`), so on the parent
 * this file cannot be imported at all (`TS2307: Cannot find module './platformSelect'`) — the red
 * state, measured. Every claim below is also checkable by eye on that tree:
 *
 *   - `FilterBar.tsx:1049` (parent) is `<div className="flex items-center gap-1.5 overflow-x-auto
 *     pb-1 scrollbar-thin">`, so §6's "no `overflow-x-auto` in the platform row" is red;
 *   - there is no `role="listbox"` anywhere and `#select-platform` does not exist, so §7 is red;
 *   - the seven pills print `{count ?? '?'}` inline, so §2's unanswered-count rule is red as a
 *     *surface* (nothing owned it) even though the behaviour was right.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { PlatformScanState } from "../types";
import {
  PLATFORM_ALL_LABEL,
  PLATFORM_COUNT_UNKNOWN,
  PLATFORM_COUNT_UNKNOWN_WORDS,
  PLATFORM_LIST_LABEL,
  PLATFORM_OPTION_ID_PREFIX,
  PLATFORM_SELECT_CLOSE_KEY,
  PLATFORM_SELECT_LABEL,
  PLATFORM_SELECT_PANEL_ID,
  PLATFORM_SELECT_PANEL_POSITION_CLASSES,
  PLATFORM_SELECT_TRIGGER_ID,
  PLATFORM_PILL_ROW_CLASSES,
  platformControlShape,
  platformOptionId,
  platformSelectCloses,
  platformSelectOpens,
  platformSelectOptions,
  platformSelectTrigger,
  type PlatformSelectInput,
} from "./platformSelect";
import { isCompactOnlyViewport } from "./compactOnly";
import { PLATFORM_SCAN_STATE_LABELS, describePlatformScanState } from "./scanStatus";
import { TOOLBAR_PANEL_SHEET_CLASSES } from "./toolbarLayout";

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

/** Reads without comments, so prose that *quotes* a deleted render cannot satisfy a claim. */
const stripComments = (source: string): string =>
  source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^[ \t]*\/\/.*$/gm, "");

const filterBar = stripComments(
  readFileSync(resolve(srcRoot, "components/FilterBar.tsx"), "utf8")
);
check("T145 FilterBar.tsx was read", filterBar.length > 1000, "components/FilterBar.tsx missing");

/** The seven rows `FilterBar.tsx` builds today, copied by value so the expectations are explicit. */
const PLATFORMS = [
  { id: "all", label: "All Platforms" },
  { id: "mercari", label: "Mercari" },
  { id: "rakuten", label: "Rakuten" },
  { id: "kindal", label: "Kindal" },
  { id: "trefac", label: "Trefac Style" },
  { id: "vector_park", label: "Vector Park" },
  { id: "bazzstore", label: "Bazzstore" },
] as const;

const scanState = (
  platform: string,
  kind: PlatformScanState["kind"],
  extra: Partial<PlatformScanState> = {}
): PlatformScanState => ({
  platform,
  kind,
  targets: null,
  targetsScanned: null,
  lastScannedAt: null,
  listings: null,
  blocked: 0,
  ...extra,
});

const answered: PlatformSelectInput = {
  platforms: PLATFORMS,
  selectedPlatform: "all",
  platformTotals: { mercari: 36601, rakuten: 412, kindal: 1667, vector_park: 0, bazzstore: 9 },
  allTotal: 38689,
  scanStates: {},
};

/** Before `/api/listings/count` answers: §T28's `?`, never a `0`. */
const unanswered: PlatformSelectInput = {
  platforms: PLATFORMS,
  selectedPlatform: "all",
  platformTotals: {},
  allTotal: null,
  scanStates: {},
};

// ---------------------------------------------------------------------------
// 1. The trigger's wording — 'all', one platform, and the selected state
// ---------------------------------------------------------------------------

equal(
  "T145 the closed trigger says `All platforms` when nothing is narrowed",
  platformSelectTrigger(answered).label,
  PLATFORM_ALL_LABEL
);
equal("T145 ...and the words are the sentence-case form", PLATFORM_ALL_LABEL, "All platforms");
equal(
  "T162 the trigger's visible count is EMPTY for `all` (owner: 'Do not list All platform item count')",
  platformSelectTrigger(answered).countText,
  ""
);
check(
  "T162 ...while the server total stays on the option data and in its accessible name",
  platformSelectOptions(answered)[0]?.count === 38689 &&
    platformSelectTrigger(answered).ariaLabel.includes("38,689 listings") &&
    (platformSelectOptions(answered)[0]?.ariaLabel ?? "").includes("38,689 listings"),
  platformSelectTrigger(answered).ariaLabel
);

const onePlatform: PlatformSelectInput = { ...answered, selectedPlatform: "mercari" };
equal(
  "T145 selecting one platform puts its own label on the trigger",
  platformSelectTrigger(onePlatform).label,
  "Mercari"
);
equal(
  "T145 ...and its own total, grouped the way the banner groups numbers",
  platformSelectTrigger(onePlatform).countText,
  "36,601"
);
check(
  "T145 ...and that is the value, not a `+2` summary of anything",
  !/[+]\s*\d/.test(platformSelectTrigger(onePlatform).label),
  "the trigger printed a '+N' form, which names no state a single value can reach"
);
equal(
  "T145 the trigger never states a count in its visible words",
  platformSelectTrigger(onePlatform).label.includes("36"),
  false
);
check(
  "T145 the trigger's accessible name carries the count the label does not",
  platformSelectTrigger(onePlatform).ariaLabel.includes("36,601"),
  platformSelectTrigger(onePlatform).ariaLabel
);
check(
  "T145 ...and it names the platform",
  platformSelectTrigger(onePlatform).ariaLabel.startsWith(`${PLATFORM_SELECT_LABEL}: Mercari`),
  platformSelectTrigger(onePlatform).ariaLabel
);

// The selected row is the one the list marks — one source for "what is selected".
const selectedRows = platformSelectOptions(onePlatform).filter((option) => option.selected);
equal("T145 exactly one row is selected", selectedRows.length, 1);
equal("T145 ...and it is the platform the trigger names", selectedRows[0].id, "mercari");
equal(
  "T145 the trigger reuses that row's count rather than re-deriving it",
  platformSelectTrigger(onePlatform).countText,
  selectedRows[0].countText
);

// ---------------------------------------------------------------------------
// 2. §T28's honesty rule, asserted at this new surface: `?`, never `0`
// ---------------------------------------------------------------------------

const unknownTrigger = platformSelectTrigger(unanswered);
equal(
  "T162 an unanswered `all` trigger renders NO visible count (empty, not a fabricated `0` and not `?`)",
  unknownTrigger.countText,
  ""
);
check(
  "T145 ...and is never `0`",
  unknownTrigger.countText !== "0",
  "an unanswered count printed 0, which claims the platform serves nothing"
);
check(
  "T145 the unanswered trigger's title says `not reported yet` rather than a number",
  unknownTrigger.title.includes(PLATFORM_COUNT_UNKNOWN_WORDS) && !/\b0\b/.test(unknownTrigger.title),
  unknownTrigger.title
);
const unknownOptions = platformSelectOptions(unanswered);
check(
  "T162 every unanswered PLATFORM still prints `?`; the `all` row prints nothing visible",
  unknownOptions.filter((o) => o.id !== "all").every((option) => option.countText === PLATFORM_COUNT_UNKNOWN) &&
    unknownOptions.find((o)=>o.id==="all")?.countText === "",
  JSON.stringify(unknownOptions.map((option) => option.countText))
);
check(
  "T162 the `all` option keeps its word (`?`-side count data is not a fabricated 0)",
  unknownOptions.find((o)=>o.id==="all")?.count === null &&
    (unknownOptions.find((o)=>o.id==="all")?.ariaLabel ?? "").includes(PLATFORM_COUNT_UNKNOWN_WORDS),
  unknownOptions.find((o)=>o.id==="all")?.ariaLabel
);
check(
  "T162 per-platform counts are untouched by the `all` rule",
  platformSelectOptions(answered).find((o)=>o.id==="mercari")?.countText === "36,601" &&
    platformSelectOptions(answered).find((o)=>o.id==="vector_park")?.countText === "0",
  JSON.stringify(platformSelectOptions(answered).map((o) => o.countText))
);
check(
  "T145 ...and none prints `0`",
  unknownOptions.every((option) => option.count !== 0 && option.countText !== "0"),
  "a platform with no answered total was rendered as a real zero"
);

const answeredOptions = platformSelectOptions(answered);
const byId = (list: typeof answeredOptions, id: string) =>
  list.find((option) => option.id === id);
equal(
  "T145 once the count answers, a platform missing from the map really is 0",
  byId(answeredOptions, "trefac")?.countText,
  "0"
);
equal(
  "T145 ...and a platform the map reports keeps its number, formatted",
  byId(answeredOptions, "mercari")?.countText,
  "36,601"
);
equal(
  "T145 ...including a reported 0 — the honest number, distinct from `?`",
  byId(answeredOptions, "vector_park")?.count,
  0
);
// §T28's rule restated on the pure function: `allTotal !== null` is what "answered" means.
const partiallyAnswered: PlatformSelectInput = { ...answered, platformTotals: { mercari: 5 } };
equal(
  "T145 a missing platform is 0 only once `all_total` has answered",
  byId(platformSelectOptions(partiallyAnswered), "kindal")?.countText,
  "0"
);
equal(
  "T145 ...and is `?` while it has not",
  byId(platformSelectOptions(unanswered), "kindal")?.countText,
  "?"
);

// ---------------------------------------------------------------------------
// 3. The list: 'all' plus every entry `platforms` builds, in order
// ---------------------------------------------------------------------------

const optionIds = answeredOptions.map((option) => option.id);
equal(
  "T145 the list has one entry for `all` plus one per platform, in order",
  optionIds,
  PLATFORMS.map((platform) => platform.id)
);
equal("T145 the list is seven rows", answeredOptions.length, PLATFORMS.length);
equal("T145 `all` is first, as it was the first pill", optionIds[0], "all");
equal(
  "T145 no row is dropped for having no rows — an empty platform still gets one",
  answeredOptions.some((option) => option.id === "vector_park"),
  true
);
equal(
  "T145 `all` prints the sentence-case words",
  byId(answeredOptions, "all")?.label,
  "All platforms"
);
equal(
  "T145 every other row keeps the platform's own label",
  answeredOptions.slice(1).map((option) => option.label),
  ["Mercari", "Rakuten", "Kindal", "Trefac Style", "Vector Park", "Bazzstore"]
);

// ---------------------------------------------------------------------------
// 4. Every id stays addressable — `#tab-platform-<id>` is reached by probes
// ---------------------------------------------------------------------------

equal(
  "T145 the option id prefix is the historical one",
  PLATFORM_OPTION_ID_PREFIX,
  "tab-platform-"
);
equal("T145 ...used as a function", platformOptionId("vector_park"), "tab-platform-vector_park");
equal(
  "T145 every option carries the historical id",
  answeredOptions.map((option) => option.elementId),
  PLATFORMS.map((platform) => `tab-platform-${platform.id}`)
);
equal(
  "T145 every option's count span has its own id beside it",
  byId(answeredOptions, "mercari")?.countId,
  "tab-platform-mercari-count"
);
/**
 * The ids are rendered **by value** from this module (`id={option.elementId}`), not typed as a
 * template literal in the JSX — §T145's whole point is that one file owns the ids and the other
 * prints them. So the source read asserts the *wiring*, and the value's shape is asserted above.
 */
check(
  "T145 FilterBar.tsx gives each option the id the module resolved",
  filterBar.includes("id={option.elementId}"),
  "FilterBar.tsx does not use the resolved elementId"
);
check(
  "T145 ...and each count span its own id likewise",
  filterBar.includes("id={option.countId}"),
  "the count span is not addressable by the module's id"
);
equal("T145 the trigger has a NEW id of its own", PLATFORM_SELECT_TRIGGER_ID, "select-platform");
check(
  "T145 FilterBar.tsx gives the trigger that id",
  filterBar.includes("id={PLATFORM_SELECT_TRIGGER_ID}"),
  "the trigger does not render the id the constant names"
);
equal("T145 the panel has its own id", PLATFORM_SELECT_PANEL_ID, "select-platform-listbox");

// ---------------------------------------------------------------------------
// 5. The scan-state WORDS survive the move, in both places
// ---------------------------------------------------------------------------

const withStates: PlatformSelectInput = {
  ...answered,
  scanStates: {
    mercari: scanState("mercari", "yielding", { listings: 36601, targets: 40, targetsScanned: 40 }),
    rakuten: scanState("rakuten", "never_scanned", { targets: 12, targetsScanned: 0 }),
    kindal: scanState("kindal", "empty", { targets: 5, targetsScanned: 5 }),
  },
};
const statedOptions = platformSelectOptions(withStates);
equal(
  "T145 `yielding` keeps its EMPTY short tag — the count already means scanned (§T99)",
  byId(statedOptions, "mercari")?.scanShort,
  ""
);
equal(
  "T145 `never scanned` keeps its words, untruncated",
  byId(statedOptions, "rakuten")?.scanShort,
  "never scanned"
);
equal(
  "T145 `scanned · 0 rows` keeps its words — §T29's distinction",
  byId(statedOptions, "kindal")?.scanShort,
  "scanned · 0 rows"
);
equal(
  "T145 the attention flag is `never_scanned` and `empty` only",
  statedOptions.filter((option) => option.needsAttention).map((option) => option.id),
  ["rakuten", "kindal"]
);
check(
  "T145 neither tag overwrote its count",
  byId(statedOptions, "rakuten")?.countText === "412" &&
    byId(statedOptions, "kindal")?.countText === "1,667",
  JSON.stringify([
    byId(statedOptions, "rakuten")?.countText,
    byId(statedOptions, "kindal")?.countText,
  ])
);
check(
  "T145 a state the backend did not report adds no tag — absence is not a claim",
  byId(statedOptions, "trefac")?.scanShort === "" && (byId(statedOptions, "all")?.scanShort ?? "") === "",
  "an unreported platform grew a scan tag"
);
check(
  "T145 the option's title is the state sentence `describePlatformScanState` produces",
  (byId(statedOptions, "rakuten")?.title ?? "").includes(
    describePlatformScanState(withStates.scanStates.rakuten)
  ),
  byId(statedOptions, "rakuten")?.title
);
check(
  "T145 ...and its hint, so the tooltip still explains the word",
  (byId(statedOptions, "rakuten")?.title ?? "").includes(
    PLATFORM_SCAN_STATE_LABELS.never_scanned.hint
  ),
  byId(statedOptions, "rakuten")?.title
);

// The trigger shows the SELECTED platform's words, so a never-scanned selection is not silent.
const neverScannedSelected: PlatformSelectInput = { ...withStates, selectedPlatform: "rakuten" };
equal(
  "T145 a never-scanned platform says so on the closed trigger",
  platformSelectTrigger(neverScannedSelected).scanShort,
  "never scanned"
);
check(
  "T145 ...and its accessible name carries the words too",
  platformSelectTrigger(neverScannedSelected).ariaLabel.includes("never scanned"),
  platformSelectTrigger(neverScannedSelected).ariaLabel
);

// ---------------------------------------------------------------------------
// 6. The PHONE dropdown stops scrolling — T152 scopes §T145 to phone width.
//
// §T145 made the dropdown unconditional. The owner, 2026-12-14: "the platform drop down
// was suppose to be only for mobile not for desktop." So below PHONE_MAX_WIDTH the
// trigger+listbox stays and the one-line row carries no scroller; at/above it the
// pre-§T145 pill row returns (and §T157 made it wrap with `flex-wrap` rather than scroll —
// no `overflow-x-auto` / `scrollbar-thin`). Both branches render the SAME
// `platformOptions` list, so neither width can disagree about a label/count/scan word.
// ---------------------------------------------------------------------------

/* §T172: the shape still takes ONE boolean, but it is now the PLATFORM ROW's own latch
   (`chromeRows.platform` = `compactOnly || that row's wrap`). §T167's bar-wide `mobileChrome`
   is deleted: a wrap in the filters or display row can no longer turn these pills into a
   dropdown, which is exactly what the owner asked for on 2026-12-23. The 640px listing
   restriction keeps `compactOnly` (pinned in `phoneDensity`/`pageSize`). */
const ternaryAt = filterBar.indexOf('{platformControlShape(chromeRows.platform) === "dropdown" ?');
const dropdownSegment =
  ternaryAt < 0 ? "" : filterBar.slice(ternaryAt, ternaryAt + 200);
const dropdownBranch =
  ternaryAt < 0 ? "" : filterBar.slice(ternaryAt, ternaryAt + 5600);
// §T172: the pill row now carries its own chrome key and a conditional `w-full`, so the anchor is
// the key alone and the segment runs past the closing tag either way.
const pillRowAt = filterBar.indexOf('data-chrome-row="platform"');
const pillSegment = pillRowAt < 0 ? "" : filterBar.slice(pillRowAt, pillRowAt + 3400);
check(
  "T152 the platform control branches on the platform row's own chrome key (§T172)",
  ternaryAt >= 0,
  "FilterBar does not choose dropdown vs pills via platformControlShape(chromeRows.platform)"
);
check(
  "T152 ...and the other branch is the pill row",
  dropdownBranch.includes("PLATFORM_PILL_ROW_CLASSES"),
  "no pills branch behind the same seam"
);
check(
  "T152 the phone dropdown segment has no `overflow-x-auto`",
  dropdownSegment.length > 0 && !dropdownSegment.includes("overflow-x-auto"),
  "the phone platform row grew a horizontal scroller"
);
check(
  "T152 ...and no `scrollbar-thin` (the invisible bar §T127 measured)",
  dropdownSegment.length > 0 && !dropdownSegment.includes("scrollbar-thin"),
  "the scrollbar utility is in the phone dropdown segment"
);
check(
  "T152 ...and no `overflow-x-scroll`",
  dropdownSegment.length > 0 && !/overflow-x-scroll/.test(dropdownSegment),
  "a horizontal scroller came back in another spelling"
);
equal(
  "T157 the pill row wraps instead of scrolling (owner: no horizontal scroll bars)",
  PLATFORM_PILL_ROW_CLASSES,
  "flex items-center gap-1.5 flex-wrap pb-1"
);
check(
  "T157 the pill row carries no `overflow-x-auto`",
  !PLATFORM_PILL_ROW_CLASSES.includes("overflow-x-auto"),
  PLATFORM_PILL_ROW_CLASSES
);
check(
  "T157 the pill row carries no `scrollbar-thin`",
  !PLATFORM_PILL_ROW_CLASSES.includes("scrollbar-thin"),
  PLATFORM_PILL_ROW_CLASSES
);
check(
  "T157 the pill row carries no `overflow-x-scroll`",
  !/overflow-x-scroll/.test(PLATFORM_PILL_ROW_CLASSES),
  PLATFORM_PILL_ROW_CLASSES
);
check(
  "T152 the pill branch renders PLATFORM_PILL_ROW_CLASSES",
  /className=\{`\$\{PLATFORM_PILL_ROW_CLASSES\}/.test(pillSegment),
  "the pill row does not use the restored overflow classes"
);
check(
  "T152 FilterBar spells no second breakpoint for the platform shape",
  !/compactOnly[^\\n]{0,40}(?:<|>=|>|===)\\s*\\d/.test(filterBar) &&
    !/windowWidth[^\\n]{0,30}(?:<|>=|>)\\s*\\d/.test(filterBar),
  "FilterBar compares a width to a literal instead of using compactOnly"
);
check(
  "T145 the row still renders every platform (the dropdown replaced pills, it did not vanish)",
  filterBar.includes("platformOptions.map("),
  "no platform options are rendered"
);
check(
  "T145 the trigger is a real control reporting its expanded state",
  /aria-expanded=\{platformMenuOpen\}/.test(filterBar),
  "the trigger does not report its expanded state"
);
check(
  "T145 ...and aria-haspopup says what it opens",
  filterBar.includes('aria-haspopup="listbox"'),
  "the trigger does not declare aria-haspopup"
);

// ---------------------------------------------------------------------------
// 7. Exactly ONE listbox, and it is the platform list
// ---------------------------------------------------------------------------

const listboxes = filterBar.match(/role="listbox"/g) ?? [];
equal("T145 FilterBar.tsx contains exactly one role=\"listbox\"", listboxes.length, 1);
equal(
  "T145 FilterBar.tsx contains exactly one role=\"option\" render site",
  (filterBar.match(/role="option"/g) ?? []).length,
  1
);
check(
  "T145 the listbox is the panel named by `PLATFORM_SELECT_PANEL_ID`",
  filterBar.includes("aria-label={PLATFORM_LIST_LABEL}"),
  "the one listbox is not the platform panel"
);
equal("T145 the listbox's name is its own constant", PLATFORM_LIST_LABEL, "Choose a platform");
check(
  "T145 the trigger points at that panel with aria-controls",
  filterBar.includes("aria-controls={PLATFORM_SELECT_PANEL_ID}"),
  "aria-controls does not name the panel"
);
check(
  "T145 each option reports whether it is the chosen one",
  filterBar.includes("aria-selected={option.selected}"),
  "options do not carry aria-selected"
);

// ---------------------------------------------------------------------------
// 8. The panel reuses the toolbar's own seam — the sheet below `sm`
// ---------------------------------------------------------------------------

check(
  "T145 the panel uses the shared sheet classes",
  filterBar.includes("TOOLBAR_PANEL_SHEET_CLASSES"),
  "the panel invented its own sheet treatment"
);
check(
  "T145 ...which are still the `fixed inset-x-2 bottom-2` ones",
  TOOLBAR_PANEL_SHEET_CLASSES.includes("fixed") &&
    TOOLBAR_PANEL_SHEET_CLASSES.includes("inset-x-2"),
  TOOLBAR_PANEL_SHEET_CLASSES
);
equal(
  "T145 the panel's anchor is `sm:left-0` — this trigger is at the row's LEFT edge",
  PLATFORM_SELECT_PANEL_POSITION_CLASSES,
  "sm:left-0"
);
check(
  "T145 ...and FilterBar uses that anchor, not the right one",
  filterBar.includes("${PLATFORM_SELECT_PANEL_POSITION_CLASSES}"),
  "the panel's anchor constant is not rendered"
);
check(
  "T145 the platform panel does not reuse §T128's right-anchored position",
  !filterBar.slice(
    filterBar.indexOf("PLATFORM_SELECT_PANEL_ID"),
    filterBar.indexOf("PLATFORM_SELECT_PANEL_ID") + 600
  ).includes("DROPDOWN_PANEL_POSITION_CLASSES"),
  "the platform panel reuses the right-anchored position, which would grow off screen"
);

// ---------------------------------------------------------------------------
// 9. The keyboard contract: Escape closes, the open keys open
// ---------------------------------------------------------------------------

equal("T145 the close key is Escape", PLATFORM_SELECT_CLOSE_KEY, "Escape");
check("T145 Escape closes the list", platformSelectCloses("Escape"), "Escape does not close");
check("T145 'a' does not close it", !platformSelectCloses("a"), "'a' closed the list");
for (const key of ["Enter", " ", "ArrowDown"]) {
  check(`T145 ${JSON.stringify(key)} opens the list`, platformSelectOpens(key), `${key} does not open`);
}
check("T145 Escape does not OPEN it", !platformSelectOpens("Escape"), "Escape opened the list");
check(
  "T145 FilterBar.tsx wires the close key to the panel",
  filterBar.includes("platformSelectCloses"),
  "the constant exists but nothing reads it"
);
check(
  "T145 ...and a document-level Escape, so the list closes from anywhere",
  filterBar.includes("document.addEventListener('keydown', onKeyDown)") &&
    /if \(platformSelectCloses\(event\.key\)\) setPlatformMenuOpen\(false\)/.test(filterBar),
  "no global Escape handler"
);
check(
  "T145 ...which is torn down when the list closes, like its siblings",
  filterBar.includes("document.removeEventListener('keydown', onKeyDown)"),
  "the global Escape listener is never removed"
);
check(
  "T145 ...and a click outside closes it, as its siblings do",
  filterBar.includes("platformMenuRef"),
  "no outside-click handler for the platform list"
);

// ---------------------------------------------------------------------------
// 10. The control swap moved no filter
// ---------------------------------------------------------------------------

check(
  "T145 onSelectPlatform is still the handler",
  filterBar.includes("onSelectPlatform(option.id)"),
  "the list does not call the existing handler"
);
check(
  "T145 selectedPlatform is still the state the trigger reads",
  filterBar.includes("selectedPlatform,"),
  "the trigger does not read App's state"
);
check(
  "T145 choosing a row closes the list",
  /onSelectPlatform\(option\.id\);[\s\S]{0,80}setPlatformMenuOpen\(false\)/.test(filterBar),
  "choosing a platform leaves the list open"
);

// ---------------------------------------------------------------------------
// 11. §T152 — ONE list, TWO renderings: the breakpoint seam and shared options
// ---------------------------------------------------------------------------

equal("T152 a phone (375 px) gets the dropdown", platformControlShape(true), "dropdown");
equal("T152 a desktop (1280 px) gets the pills", platformControlShape(false), "pills");
equal(
  "T152 the pure shape agrees with the shared compactOnly rule at 375",
  platformControlShape(isCompactOnlyViewport(375)),
  "dropdown"
);
equal(
  "T152 the pure shape agrees with the shared compactOnly rule at 1280",
  platformControlShape(isCompactOnlyViewport(1280)),
  "pills"
);
equal(
  "T152 ...and at the boundary, 639 is a phone and 640 is a desktop",
  [platformControlShape(isCompactOnlyViewport(639)), platformControlShape(isCompactOnlyViewport(640))],
  ["dropdown", "pills"]
);
// Both widths derive from platformSelectOptions(): the same ids/labels/counts/
// scan words the phone dropdown prints are exactly what the desktop pills print.
const sharedAcrossWidths = platformSelectOptions(withStates);
equal(
  "T152 both paths carry one control per platform plus All, in order",
  sharedAcrossWidths.map((o) => o.id),
  PLATFORMS.map((p) => p.id)
);
equal(
  "T152 both paths carry the same element ids (tab-platform-<id>)",
  sharedAcrossWidths.map((o) => o.elementId),
  PLATFORMS.map((p) => `tab-platform-${p.id}`)
);
equal(
  "T152 both paths carry the same count ids",
  sharedAcrossWidths.map((o) => o.countId),
  PLATFORMS.map((p) => `tab-platform-${p.id}-count`)
);
equal(
  "T152 both paths carry the same labels",
  sharedAcrossWidths.map((o) => o.label),
  ["All platforms", "Mercari", "Rakuten", "Kindal", "Trefac Style", "Vector Park", "Bazzstore"]
);
equal(
  "T162 both paths carry the same DISPLAY counts: `all` empty, platforms incl. the honest 0",
  sharedAcrossWidths.map((o) => o.countText),
  ["", "36,601", "412", "1,667", "0", "0", "9"]
);
equal(
  "T162 ...while the opened dropdown's `all` row still carries its number (dropdownCountText)",
  sharedAcrossWidths.map((o) => o.dropdownCountText),
  ["38,689", "36,601", "412", "1,667", "0", "0", "9"]
);
equal(
  "T152 both paths carry the same scan words",
  sharedAcrossWidths.map((o) => o.scanShort),
  ["", "", "never scanned", "scanned · 0 rows", "", "", ""]
);
check(
  "T152 the desktop pill branch renders the shared options with their kept ids",
  pillSegment.includes("id={option.elementId}") &&
    pillSegment.includes("id={option.countId}") &&
    pillSegment.includes("{option.countText}") &&
    pillSegment.includes("{option.scanShort}") &&
    pillSegment.includes("onClick={() => onSelectPlatform(option.id)}"),
  "the pill row does not render platformSelectOptions() with the kept ids/counts/scan words"
);
check(
  "T162 the desktop pill suppresses the empty `all` display count (no empty pill number)",
  pillSegment.includes("option.countText !== ''") || pillSegment.includes('option.countText !== ""'),
  "the pill still mounts a count span for `all`"
);
check(
  "T162 the opened dropdown still renders the `all` number via dropdownCountText",
  filterBar.includes("{option.dropdownCountText}"),
  "the dropdown option lost its count"
);
check(
  "T162 the closed trigger mounts no visible count span for `all` (guarded by display text)",
  (() => { const s0=filterBar.indexOf("id={PLATFORM_SELECT_TRIGGER_ID}"); const blk=filterBar.slice(s0, s0+2000); return blk.includes("platformTrigger.countText !== ''") || blk.includes('platformTrigger.countText !== ""'); })(),
  "the trigger still prints the `all` count"
);

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\nplatformSelect: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} platformSelect assertion(s) failed`);
}

console.log(`platformSelect: ${checks} checks passed`);