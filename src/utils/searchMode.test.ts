/**
 * Offline assertions for the search slot's THREE states (TASKS.md §T174).
 *
 * Same shape as `desktopSearchOverlay.test.ts` / `phoneDensity.test.ts` — a pure state machine plus a
 * read of the JSX file, no DOM, no runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/searchMode.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * ## The owner's words (verbatim, 2026-12-23)
 *
 * > "for both mobile and compact, if there's space, make the search expand and take up the remaining
 * > space between it and all listings. and after clicking away regardless if anything as been
 * > searched, don't have it overlay anymore. only overlay when it is active for typing."
 *
 * ## The three states, and why two booleans could not express them
 *
 * §T171 shipped `searchOpen = searchExpanded || term !== ''` and floated the box **whenever**
 * `searchOpen`. That is two facts (`is it mounted?`, `is it floating?`) derived from one, so the
 * "clicked away with a term" state — mounted AND settled — had no name. This suite pins the third
 * state and the transition into it.
 *
 * ## What this suite can and cannot see
 *
 * The *geometry* of each state (row height, the box's width, the gap to All listings) is a fact about
 * a laid-out page, so it is measured in a browser probe and recorded in the card's Evidence table.
 * What is pinned here is the state machine and the SHAPE the component renders from each state.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  SEARCH_MODES,
  initialSearchMode,
  nextSearchMode,
  normalizeSearchMode,
  searchSlotInFlow,
  searchSlotMounted,
  searchSlotOverlays,
  type SearchMode,
  type SearchSlotEvent,
} from "./searchMode";
import { PHONE_MAX_WIDTH } from "./columns";
import {
  PHONE_SEARCH_OVERLAY_CLASSES,
  PHONE_SEARCH_ROW_CLASSES,
  SEARCH_SLOT_CLASSES,
  TOOLBAR_SEARCH_ROW_CLASSES,
} from "./toolbarLayout";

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

const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = resolve(here, "..");

const blankKeepingNewlines = (text: string): string => text.replace(/[^\n]/g, "");

/** Comments are stripped, never trusted: this file's own header quotes the markup it describes. */
const stripComments = (source: string): string =>
  source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, blankKeepingNewlines)
    .replace(/\/\*[\s\S]*?\*\//g, blankKeepingNewlines)
    .replace(/^[ \t]*\/\/.*$/gm, "");

const filterBar = stripComments(readFileSync(resolve(srcRoot, "components/FilterBar.tsx"), "utf8"));
const filterBarOneLine = filterBar.replace(/\s+/g, " ");
/** §T180: the module's own source, for the one-breakpoint pins — read like the component is. */
const searchModeModule = stripComments(readFileSync(resolve(here, "searchMode.ts"), "utf8"));
const countOccurrences = (source: string, needle: string): number => source.split(needle).length - 1;

/** §T180: the widths the initial state is pinned at — two phones, the boundary, two desktops. */
const WIDTHS = [320, 375, 639, 640, 1280] as const;

check("§T174 components/FilterBar.tsx was read", filterBar.length > 1000, "FilterBar.tsx missing");
check("§T180 utils/searchMode.ts was read", searchModeModule.length > 1000, "searchMode.ts missing");

// ---------------------------------------------------------------------------
// 1. Three states, named — and each one answers the two questions separately
// ---------------------------------------------------------------------------

equal("§T174 the slot has exactly three states, in order", [...SEARCH_MODES], [
  "collapsed",
  "typing",
  "open",
]);
check(
  "§T174 `collapsed` is not mounted; the other two are",
  searchSlotMounted("collapsed") === false &&
    searchSlotMounted("typing") === true &&
    searchSlotMounted("open") === true,
  "a mounted/unmounted state disagrees with the row it renders"
);
check(
  "§T174 ONLY `typing` overlays — `open` and `collapsed` do not",
  searchSlotOverlays("typing") === true &&
    searchSlotOverlays("open") === false &&
    searchSlotOverlays("collapsed") === false,
  "the overlay was chosen by something other than the typing state"
);
check(
  "§T174 ONLY `open` is the in-flow, filled state",
  searchSlotInFlow("open") === true &&
    searchSlotInFlow("typing") === false &&
    searchSlotInFlow("collapsed") === false,
  "an overlay state claims to be in flow, or the reverse"
);

// ---------------------------------------------------------------------------
// 1b. FIRST PAINT — width-dependent since §T180
// ---------------------------------------------------------------------------

/**
 * **§T180, the owner's words (verbatim, 2026-12-26):** *"in mobile mode on my phone the search
 * overlaps with the brand selection. in this case it should just become a button with the same
 * behavior of overlay when active."*
 *
 * §T174 made `open` the first paint at **both** widths (his earlier ask: *"I want to it be expanded
 * even when never clicked to fill up the gap"*), and the phone's row — one ~360 px `flex-row` that
 * already holds the brand select — cannot hold both: a `flex-1` field mounted in flow paints over the
 * select. So the initial value is a **function of the width**, and the boundary is the repo's ONE
 * breakpoint, `PHONE_MAX_WIDTH` from `utils/columns.ts` (§T140/§T143/§T167).
 *
 * What is NOT changed here: the three states, the transition table and the overlay classes. Only the
 * INITIAL value became width-aware.
 */
equal("§T180 375 px (a phone) starts `collapsed` — the magnifier button, not a field in the row", initialSearchMode(375), "collapsed");
equal("§T180 639 px (one under the boundary) is still a phone", initialSearchMode(639), "collapsed");
equal("§T180 640 px — exactly PHONE_MAX_WIDTH — is a desktop, so it starts `open`", initialSearchMode(640), "open");
equal("§T180 1280 px starts `open` — the field in the row, filling the gap, as §T174 built it", initialSearchMode(1280), "open");
equal(
  "§T180 the boundary is PHONE_MAX_WIDTH, not a second breakpoint",
  [initialSearchMode(PHONE_MAX_WIDTH), initialSearchMode(PHONE_MAX_WIDTH - 1)],
  ["open", "collapsed"]
);
/** §T174's rule, kept at EVERY width: a page load must never steal focus. */
check(
  "§T180 the first paint is NEVER `typing` at any width (it would steal focus and float the row)",
  WIDTHS.every((width) => initialSearchMode(width) !== "typing"),
  JSON.stringify(WIDTHS.map((width) => [width, initialSearchMode(width)]))
);
equal(
  "§T180 the phone's first paint IS the magnifier: not mounted, not floating, not in flow",
  [
    searchSlotMounted(initialSearchMode(375)),
    searchSlotOverlays(initialSearchMode(375)),
    searchSlotInFlow(initialSearchMode(375)),
  ],
  [false, false, false]
);
equal(
  "§T180 the desktop's first paint is §T174's: mounted, not floating, in flow",
  [
    searchSlotMounted(initialSearchMode(1280)),
    searchSlotOverlays(initialSearchMode(1280)),
    searchSlotInFlow(initialSearchMode(1280)),
  ],
  [true, false, true]
);
equal(
  "§T180 a desktop's fresh-load state survives the derivation with no term",
  normalizeSearchMode(initialSearchMode(1280), ""),
  "open"
);
equal(
  "§T180 a phone's fresh-load state survives the derivation with no term (the magnifier stays)",
  normalizeSearchMode(initialSearchMode(375), ""),
  "collapsed"
);
equal(
  "§T180 the phone reaches the overlay the owner asked for by one press — expand is `typing`",
  nextSearchMode(initialSearchMode(375), { kind: "expand" }),
  "typing"
);
equal(
  "§T180 the desktop's press path is §T174's — expand is still `typing`",
  nextSearchMode(initialSearchMode(1280), { kind: "expand" }),
  "typing"
);
equal(
  "§T180 the desktop still leaves the row only through ✕ / Escape",
  [initialSearchMode(1280), nextSearchMode(initialSearchMode(1280), { kind: "collapse" })],
  ["open", "collapsed"]
);
/** One breakpoint, imported — the `640` literal is a red suite, exactly as §T143 pinned for pageSize. */
check(
  "§T180 searchMode.ts does not spell the phone width",
  !/\b640\b/.test(searchModeModule),
  "searchMode.ts spells 640 -- import PHONE_MAX_WIDTH from utils/columns"
);
check(
  "§T180 searchMode.ts imports PHONE_MAX_WIDTH from utils/columns",
  /import\s*\{[^}]*PHONE_MAX_WIDTH[^}]*\}\s*from\s*"\.\/columns"/.test(searchModeModule),
  "searchMode.ts does not import PHONE_MAX_WIDTH"
);
/**
 * The component takes the initial FROM the width helper, not from a literal and not from a second
 * `window.innerWidth` read: the viewport prop it already receives (`pageSizeViewportWidth`, `App`'s
 * live `windowWidth`, §T143/§T151) is the one input, so a resize is followed and there is one plumb.
 */
check(
  "§T180 FilterBar computes its initial search mode from the width helper, not from a literal",
  /useState<SearchMode>\(\(\) =>\s*initialSearchMode\(pageSizeViewportWidth\)\s*\)/.test(filterBar) &&
    /import\s*\{[^}]*\binitialSearchMode\b[^}]*\}\s*from\s*'\.\.\/utils\/searchMode'/.test(filterBar),
  "the initial search mode is a literal or does not come from `initialSearchMode(viewportWidth)`"
);
check(
  "§T180 FilterBar passes its EXISTING width prop to the helper (no second plumb, no window read)",
  !/useState<SearchMode>\([^)]*window\.innerWidth/.test(filterBar) &&
    !/initialSearchMode\(\s*\d+\s*\)/.test(filterBar),
  "a hard-coded width or a `window.innerWidth` read decides the initial search mode"
);
/**
 * §T126: a constant with no reader is deleted, not kept beside its replacement. `INITIAL_SEARCH_MODE`
 * had exactly one reader (this component) and it cannot express a width, so it is GONE from the
 * module, the component and this suite.
 */
check(
  "§T180 the bare `INITIAL_SEARCH_MODE` constant is GONE, not left beside the width-aware function",
  !/INITIAL_SEARCH_MODE/.test(searchModeModule) && !/INITIAL_SEARCH_MODE/.test(filterBar),
  "a dead `INITIAL_SEARCH_MODE` still exists -- it cannot be width-dependent"
);

// ---------------------------------------------------------------------------
// 2. The machine — one row per transition, in a table so a missing edge is visible
// ---------------------------------------------------------------------------

const blur = (term: string, insideSlot = false): SearchSlotEvent => ({
  kind: "blur",
  term,
  insideSlot,
});

const TRANSITIONS: ReadonlyArray<[SearchMode, SearchSlotEvent, SearchMode, string]> = [
  ["collapsed", { kind: "expand" }, "typing", "a press on the magnifier opens the field for typing"],
  ["collapsed", { kind: "focus" }, "typing", "focus in the field is typing, however it arrived"],
  ["collapsed", { kind: "collapse" }, "collapsed", "collapsing the collapsed slot is a no-op"],
  ["collapsed", blur("jacket"), "open", "a term can never be left in a collapsed slot (§T81)"],
  // §T174 follow-up — the owner's two sentences. Blur does NOT consult the term, so an empty box
  // clicked away from keeps the space it was given, and `clear` is its own edge (one press).
  ["typing", blur("", false), "open", "an EMPTY box clicked away from KEEPS the row (it was the space complaint)"],
  ["typing", blur("jacket", false), "open", "a term clicked away from is settled, not floating"],
  ["typing", blur("jacket", true), "typing", "a press on Clear/Collapse inside the slot is not a blur"],
  ["typing", blur("", true), "typing", "the same, for an empty box"],
  ["typing", { kind: "clear" }, "open", "CLEAR while active: one press empties AND settles the box"],
  ["typing", { kind: "collapse" }, "collapsed", "the ✕ handle still collapses (the explicit way back)"],
  ["typing", { kind: "expand" }, "typing", "expanding while typing keeps typing"],
  ["open", { kind: "focus" }, "typing", "REFOCUS re-promotes the settled box to typing"],
  ["open", blur("jacket", false), "open", "a settled box stays settled — it never re-overlays itself"],
  ["open", blur("", false), "open", "…and an EMPTY settled box stays settled, keeping its width"],
  ["open", { kind: "clear" }, "open", "CLEAR while NOT active: the box stays settled, one press"],
  ["open", { kind: "collapse" }, "collapsed", "a settled EMPTY box can still be collapsed deliberately"],
  ["open", { kind: "expand" }, "typing", "expand always means typing"],
];

TRANSITIONS.forEach(([from, event, to, why]) => {
  equal(`§T174 ${from} + ${event.kind} -> ${to} (${why})`, nextSearchMode(from, event), to);
});

/** The whole path the owner described, walked once, and asserted at every step. */
const walk = (start: SearchMode, events: SearchSlotEvent[]): SearchMode[] => {
  const seen: SearchMode[] = [start];
  let mode = start;
  for (const event of events) {
    mode = nextSearchMode(mode, event);
    seen.push(mode);
  }
  return seen;
};

equal(
  "§T174 the owner's path: press -> type -> click away leaves the box OPEN and in flow, and it stays there",
  walk("collapsed", [{ kind: "expand" }, blur("jacket"), blur("jacket"), blur("jacket")]),
  ["collapsed", "typing", "open", "open", "open"]
);
equal(
  "§T174 ... and only a REFOCUS puts it back over the row",
  walk("open", [{ kind: "focus" }, blur("jacket")]),
  ["open", "typing", "open"]
);
equal(
  "§T174 follow-up: press, then click away with nothing typed — the box SETTLES and keeps the row",
  walk("collapsed", [{ kind: "expand" }, blur("")]),
  ["collapsed", "typing", "open"]
);
equal(
  "§T174 follow-up: the owner's clear path — click away, press Clear once, and the box is empty AND settled",
  walk("collapsed", [{ kind: "expand" }, blur("jacket"), { kind: "clear" }]),
  ["collapsed", "typing", "open", "open"]
);
equal(
  "§T174 follow-up: Clear while still typing does not leave an overlay behind",
  walk("collapsed", [{ kind: "expand" }, { kind: "clear" }]),
  ["collapsed", "typing", "open"]
);
equal(
  "§T174 only the ✕ handle / Escape gives the row back once the box is settled",
  walk("collapsed", [{ kind: "expand" }, blur(""), { kind: "collapse" }]),
  ["collapsed", "typing", "open", "collapsed"]
);
check(
  "§T174 no sequence of blurs alone can reach `typing` from `open` (the overlay needs focus)",
  ["", "jacket", "  "].every((term) => nextSearchMode("open", blur(term)) !== "typing"),
  "a settled box re-overlays without being focused"
);

// ---------------------------------------------------------------------------
// 3. The term guard (§T81) lives in the derivation, not only in the handlers
// ---------------------------------------------------------------------------

equal(
  "§T174 a term with no focus is `open`, never `collapsed`",
  normalizeSearchMode("collapsed", "jacket"),
  "open"
);
/**
 * **§T174 follow-up: an EMPTY settled box stays `open`.** The first cut collapsed it, which is the
 * owner's second complaint (*"it's not taking up the space when nothing was typed in it"*): the box
 * paid for the row and then gave it back the moment it was empty. `collapsed` is now reached only by
 * the ✕ handle / Escape, never by a state the term happens to be in.
 */
equal("§T174 an empty settled box stays `open` (it keeps the row)", normalizeSearchMode("open", ""), "open");
equal("§T174 whitespace is not a term, so a whitespace-only settled box is still `open`", normalizeSearchMode("open", "   "), "open");
equal("§T174 an empty COLLAPSED slot stays collapsed (only a term re-opens it)", normalizeSearchMode("collapsed", ""), "collapsed");
equal("§T174 whitespace does not re-open a collapsed slot", normalizeSearchMode("collapsed", "   "), "collapsed");
equal(
  "§T174 a box being typed in stays `typing` when it is empty",
  normalizeSearchMode("typing", ""),
  "typing"
);
equal(
  "§T174 a box being typed in stays `typing` when it holds a term",
  normalizeSearchMode("typing", "jacket"),
  "typing"
);
equal(
  "§T174 the derivation is idempotent (it can be applied on every render)",
  [
    normalizeSearchMode(normalizeSearchMode("collapsed", "jacket"), "jacket"),
    normalizeSearchMode(normalizeSearchMode("open", ""), ""),
    normalizeSearchMode(normalizeSearchMode("collapsed", ""), ""),
    normalizeSearchMode(normalizeSearchMode("typing", ""), ""),
  ],
  ["open", "open", "collapsed", "typing"]
);

// ---------------------------------------------------------------------------
// 4. The component renders each state — one overlay, one in-flow slot, never both
// ---------------------------------------------------------------------------

check(
  "§T174 the slot's mode is DERIVED from one state + the term, not from two booleans",
  /const \[searchMode, setSearchMode\] = useState<SearchMode>\(/.test(filterBar) &&
    /const searchState = normalizeSearchMode\(searchMode, searchTerm\)/.test(filterBar),
  "the component keeps its own two-boolean open state"
);
check(
  "§T174 the old `searchExpanded` boolean is GONE (the third state had no name and could not be reached)",
  !/searchExpanded/.test(filterBar),
  "`searchExpanded` still exists, so `open` and `typing` are still the same fact"
);
check(
  "§T174 the box is mounted for BOTH open and typing (a settled term is never hidden — §T81)",
  /const searchOpen = searchSlotMounted\(searchState\)/.test(filterBar),
  "`searchOpen` no longer asks whether the slot is mounted"
);
check(
  "§T174 every transition goes through the one reducer (no direct `setSearchMode(true|false)`)",
  /const applySearchEvent = \(event: SearchSlotEvent\) =>/.test(filterBar) &&
    /setSearchMode\(\(mode\) => nextSearchMode\(normalizeSearchMode\(mode, searchTerm\), event\)\)/.test(
      filterBar
    ) &&
    !/setSearchMode\((true|false)\)/.test(filterBar),
  "a transition bypasses the state machine"
);
check(
  "§T174 the overlay branch is `searchState === 'typing'` and nothing else",
  countOccurrences(filterBarOneLine, "searchState === 'typing' ? (") === 1 &&
    !/searchOpen \? \(\s*<>/.test(filterBarOneLine),
  "the overlay is chosen by the open state, or by a width test"
);
check(
  "§T174 the in-flow branch renders `searchControl` bare — that is the `open` + `collapsed` shape",
  /\) : \(\s*searchControl\s*\)\}/.test(filterBar),
  "the settled box is still wrapped in the overlay"
);
equal(
  "§T174 exactly ONE overlay wrapper in the file (no second copy)",
  countOccurrences(filterBar, "className={PHONE_SEARCH_OVERLAY_CLASSES}"),
  1
);
equal(
  "§T174 exactly ONE in-flow box class in the file (one slot, two wrappers at most)",
  countOccurrences(filterBar, "className={SEARCH_SLOT_CLASSES}"),
  1
);
check(
  "§T174 the box itself is `relative flex-1 min-w-0` — it fills the row and shrinks instead of overflowing",
  SEARCH_SLOT_CLASSES === "relative flex-1 min-w-0",
  `SEARCH_SLOT_CLASSES = ${SEARCH_SLOT_CLASSES}`
);
check(
  "§T174 the in-flow box still flexes and can be squeezed (`flex-1` AND `min-w-0`, not `w-full`)",
  /\bflex-1\b/.test(SEARCH_SLOT_CLASSES) &&
    /\bmin-w-0\b/.test(SEARCH_SLOT_CLASSES) &&
    !/\bw-full\b/.test(SEARCH_SLOT_CLASSES),
  SEARCH_SLOT_CLASSES
);
check(
  "§T174 the overlay wrapper is still the phone's absolute layer (unchanged by this card)",
  PHONE_SEARCH_OVERLAY_CLASSES === "absolute inset-x-0 top-1/2 -translate-y-1/2 z-20 flex",
  PHONE_SEARCH_OVERLAY_CLASSES
);

// ---------------------------------------------------------------------------
// 5. Every contract §T156/§T157/§T171 pinned is still spelled out here
// ---------------------------------------------------------------------------

check(
  "§T174 the collapsed slot is still `#btn-search-expand` and a press dispatches `expand`",
  filterBar.includes("id={PHONE_SEARCH_EXPAND_ID}") &&
    /onClick=\{\(\) => applySearchEvent\(\{ kind: 'expand' \}\)\}/.test(filterBar),
  "no expand trigger, or it no longer enters the machine"
);
check(
  "§T174 expanding focuses the field",
  /searchInputRef\.current\?\.focus\(\)/.test(filterBar) && /ref=\{searchInputRef\}/.test(filterBar),
  "the box opens without focus, so it can never reach `typing`"
);
check(
  "§T174 focus inside the slot dispatches `focus` (the only way back to the overlay)",
  /onFocus=\{\(\) => applySearchEvent\(\{ kind: 'focus' \}\)\}/.test(filterBar),
  "a refocused settled box never goes back to typing"
);
/**
 * **§T174 follow-up: `onFocus` belongs to the FIELD, not to the slot wrapper.** On the wrapper it also
 * fired when `Clear` took focus, promoting a settled box to `typing` between mousedown and mouseup —
 * the box jumped, and the press was lost. The pin is the ORDER: the handler sits inside the `<input>`
 * that carries `id="input-listings-search"`, and no `onFocus` remains on the wrapper that owns `onBlur`.
 */
const focusAt = filterBar.indexOf("onFocus={() => applySearchEvent({ kind: 'focus' })}");
const inputIdAt = filterBar.indexOf('id="input-listings-search"');
const wrapperBlurAt = filterBar.indexOf("onBlur={(event) => {");
check(
  "§T174 follow-up `onFocus` is on the input, so focusing Clear/✕ cannot promote the box",
  focusAt > inputIdAt && inputIdAt > 0 && filterBar.indexOf("onFocus=") === focusAt,
  `focus handler at ${focusAt}, input id at ${inputIdAt}`
);
check(
  "§T174 the slot wrapper answers blur but never focus",
  wrapperBlurAt > 0 && wrapperBlurAt < inputIdAt && focusAt > wrapperBlurAt,
  `wrapper onBlur at ${wrapperBlurAt}, input onFocus at ${focusAt}`
);
check(
  "§T174 follow-up Clear empties AND settles in ONE press (the `clear` edge, beside the value)",
  /onClick=\{\(\) => \{\s*onSearchChange\(''\);\s*applySearchEvent\(\{ kind: 'clear' \}\);\s*\}\}/.test(
    filterBar
  ),
  "Clear only empties the field, so an empty settled box needs a second press"
);
equal(
  "§T174 follow-up the ✕ handle is the only thing that collapses an empty settled box",
  countOccurrences(filterBar, "applySearchEvent({ kind: 'collapse' })"),
  2
);
check(
  "§T174 blur dispatches the term and whether focus stayed inside the slot",
  /onBlur=\{\(event\) => \{[\s\S]{0,400}kind: 'blur'[\s\S]{0,400}event\.currentTarget\.contains\(next\)/.test(
    filterBar
  ),
  "the blur handler no longer asks where focus went"
);
check(
  "§T174 Escape dispatches `collapse` for an EMPTY box only",
  /if \(e\.key === 'Escape' && searchTerm\.trim\(\) === ''\) \{[\s\S]{0,200}kind: 'collapse'/.test(
    filterBar
  ),
  "Escape either does nothing or hides a live term"
);
check(
  "§T174 the collapse handle exists only while the box is empty (a term keeps it mounted)",
  filterBar.includes("id={PHONE_SEARCH_COLLAPSE_ID}") &&
    /kind: 'collapse'/.test(filterBar) &&
    filterBar.indexOf("{searchTerm ? (") < filterBar.indexOf("id={PHONE_SEARCH_COLLAPSE_ID}"),
  "a box holding a term can be collapsed out of sight"
);
equal(
  "§T174 `#input-listings-search` is still a single mount, and it still renders the term",
  [
    countOccurrences(filterBar, 'id="input-listings-search"'),
    countOccurrences(filterBar, "value={searchTerm}"),
  ],
  [1, 1]
);
check(
  "§T174 the `sr-only` label and the placeholder are untouched",
  /htmlFor="input-listings-search"/.test(filterBar) &&
    /className="sr-only"/.test(filterBar) &&
    filterBar.includes('placeholder="Search every page by title or Japanese keyword..."'),
  "the field lost its name or its hint"
);

// ---------------------------------------------------------------------------
// 6. Both widths: the three states serve whichever row the chrome rule chose
// ---------------------------------------------------------------------------

const SEARCH_ROW_OPEN =
  "<div data-chrome-row={chromeRows.search ? undefined : 'search'} className={chromeRows.search ? PHONE_SEARCH_ROW_CLASSES : TOOLBAR_SEARCH_ROW_CLASSES}>";

check(
  "§T174 the row is still chosen by its OWN key, and only the row (§T167/§T172 untouched)",
  filterBar.includes(SEARCH_ROW_OPEN) &&
    /\brelative\b/.test(PHONE_SEARCH_ROW_CLASSES) &&
    /\brelative\b/.test(TOOLBAR_SEARCH_ROW_CLASSES),
  "the three-state slot is width-gated, or a row lost its positioning context"
);
const slotStart = filterBar.indexOf(SEARCH_ROW_OPEN);
const slotEnd =
  slotStart < 0 ? -1 : filterBar.indexOf("data-chrome-row={chromeRows.display", slotStart);
const slotRegion =
  slotStart < 0 || slotEnd < 0
    ? ""
    : filterBar.slice(slotStart + SEARCH_ROW_OPEN.length, slotEnd);
check(
  "§T174 the slot region was located between the row's open tag and the brand group",
  slotRegion.length > 0,
  "the brand group is no longer the row's second child"
);
check(
  "§T174 the three-state slot is not chrome-gated: no row key between the row and the brand group",
  slotRegion.length > 0 && !/chromeRows\.(search|platform|filters|display|showing)/.test(slotRegion),
  "the desktop keeps one shape and the phone another"
);
check(
  "§T174 `searchControl` is still rendered twice — the overlay and the collapsed trigger, nothing else",
  slotRegion.length > 0 && countOccurrences(slotRegion, "searchControl") === 2,
  `found ${slotRegion ? countOccurrences(slotRegion, "searchControl") : "no"} occurrences`
);

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\nsearchMode: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} searchMode assertion(s) failed`);
}

console.log(`searchMode: ${checks} checks passed`);