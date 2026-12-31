/**
 * Offline assertions for the ONE search slot, at BOTH widths (TASKS.md §T171).
 *
 * Same shape as `phoneDensity.test.ts` / `feedChrome.test.ts` — pure data plus a read of the JSX
 * file, no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/desktopSearchOverlay.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * ## The owner's words (verbatim, 2026-12-23)
 *
 * > "Make the desktop search behavior like the mobile one, overlays rather than exanding."
 *
 * ## What this suite can and cannot see
 *
 * The overlay's *geometry* — 44 px closed, 44 px open, neighbours at the same x — is a fact about a
 * laid-out page, so it is measured in a browser probe and recorded in the card's Evidence table.
 * What is pinned here is the SHAPE the component renders from: that there is **one** spacer +
 * overlay pair in the file, that the desktop row is its positioning context and stays one line,
 * and that every open/close guard the phone path already had is still spelled out.
 *
 * ## The failing-first proof (the parent is `209e0a3`)
 *
 * On that tree the row renders
 * `{mobileChrome ? (searchOpen ? (<spacer/><overlay>{searchControl}</overlay>) : searchControl) : searchControl}`
 * — so the spacer and the overlay each occur **once** but sit behind a `mobileChrome` test the
 * desktop branch never enters, `{searchControl}` occurs **three** times, and
 * `TOOLBAR_SEARCH_ROW_CLASSES` has no `relative` for the overlay to be positioned against. Every
 * pin in §1 and §2 below is red there and checkable by eye; §3–§5 are the behaviour and boundary
 * pins that must be green across the change.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PHONE_SEARCH_COLLAPSE_ID,
  PHONE_SEARCH_EXPAND_ID,
  PHONE_SEARCH_OVERLAY_CLASSES,
  PHONE_SEARCH_ROW_CLASSES,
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

/** Blank a comment but keep its newlines, so a `file:line` in a failure still points at code. */
const blankKeepingNewlines = (text: string): string => text.replace(/[^\n]/g, "");

/**
 * Comments are stripped, never trusted: the prose in this repo quotes the markup it describes
 * (this file's header does), and a pin that matched a docstring would pass on a broken tree.
 */
const stripComments = (source: string): string =>
  source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, blankKeepingNewlines)
    .replace(/\/\*[\s\S]*?\*\//g, blankKeepingNewlines)
    .replace(/^[ \t]*\/\/.*$/gm, "");

const filterBar = stripComments(readFileSync(resolve(srcRoot, "components/FilterBar.tsx"), "utf8"));
const toolbarLayout = stripComments(readFileSync(resolve(srcRoot, "utils/toolbarLayout.ts"), "utf8"));
const feedChrome = stripComments(readFileSync(resolve(srcRoot, "utils/feedChrome.ts"), "utf8"));
const app = stripComments(readFileSync(resolve(srcRoot, "App.tsx"), "utf8"));
const filterBarOneLine = filterBar.replace(/\s+/g, " ");
const countOccurrences = (source: string, needle: string): number =>
  source.split(needle).length - 1;

check("§T171 components/FilterBar.tsx was read", filterBar.length > 1000, "FilterBar.tsx missing");

/**
 * The search slot as the component renders it, whitespace flattened. The row's own `className`
 * expression is part of the needle on purpose: the assertion is not "a spacer exists somewhere",
 * it is "the spacer and the overlay are the FIRST children of the row that is desktop-shaped when
 * `chromeRows.search` is false".
 */
// §T172 re-cut the ROW expression only: the row is now chosen by its own key
// (`chromeRows.search`), which is the per-row form of §T167's chrome rule. The slot itself — the
// thing this card is about — is byte-identical.
const SEARCH_ROW_OPEN =
  "<div data-chrome-row={chromeRows.search ? undefined : 'search'} className={chromeRows.search ? PHONE_SEARCH_ROW_CLASSES : TOOLBAR_SEARCH_ROW_CLASSES}>";
// §T174 re-cut the SLOT expression only, and not its property: §T171's claim is that the spacer and
// the overlay are ONE expression serving both widths (no second copy, no width test) — that is still
// exactly what this needle asserts. What moved is the CONDITION: §T174 replaced `searchOpen` with
// `searchState === 'typing'`, because a settled box (a term, clicked away from) now returns to the
// row instead of floating. The rest of §T171's decision is untouched, and `searchMode.test.ts` owns
// the three states themselves.
const SHARED_SLOT =
  "{searchState === 'typing' ? ( <> <div aria-hidden=\"true\" className=\"shrink-0 w-10 h-10\" /> <div className={PHONE_SEARCH_OVERLAY_CLASSES}>{searchControl}</div> </> ) : ( searchControl )}";

// ---------------------------------------------------------------------------
// 1. ONE shared slot serves both widths — not two copies, not a width test
// ---------------------------------------------------------------------------

equal(
  "§T171/§T172 the row selects one of two shapes by its OWN key (chromeRows.search)",
  countOccurrences(filterBar, SEARCH_ROW_OPEN),
  1
);
check(
  "§T171 the desktop branch renders the SAME spacer + overlay wrapper as the mobile one",
  filterBarOneLine.includes(`${SEARCH_ROW_OPEN} ${SHARED_SLOT}`),
  "the row's first child is not the shared spacer + `PHONE_SEARCH_OVERLAY_CLASSES` pair"
);
equal(
  "§T171 the spacer slot exists exactly once (one pair, not a third copy)",
  countOccurrences(filterBar, '<div aria-hidden="true" className="shrink-0 w-10 h-10" />'),
  1
);
equal(
  "§T171 the overlay wrapper exists exactly once and renders `searchControl`",
  countOccurrences(filterBar, "className={PHONE_SEARCH_OVERLAY_CLASSES}>{searchControl}</div>"),
  1
);
/**
 * The slot itself: everything between the row's open tag and the **brand group**, which is the
 * row's second child. The boundary is the group's own class list, not the `<select>`'s id,
 * because that group legitimately reads `chromeRows.search` for its own `flex-1` — and the claim
 * here is about the SEARCH slot only.
 */
const searchSlotRegion = (() => {
  const start = filterBar.indexOf(SEARCH_ROW_OPEN);
  if (start < 0) return "";
  // §T172 re-cut the END boundary: the slot now ends where the display GROUP's key attribute
  // begins, rather than at its class list. Why: the wrapper's opening tag gained
  // `data-chrome-row={chromeRows.display …}` (a line that mentions the `display` key and is not
  // about the search slot at all), and the class list follows it on the next line. Ending on the
  // attribute keeps the whole wrapper tag — class list included — outside the region, so the
  // claim below is still exactly "the SEARCH slot is not chrome-gated".
  const end = filterBar.indexOf("data-chrome-row={chromeRows.display", start);
  return end < 0 ? "" : filterBar.slice(start + SEARCH_ROW_OPEN.length, end);
})();
check(
  "§T171 the slot region was located between the row's open tag and the brand group",
  searchSlotRegion.length > 0,
  "the brand group is no longer the row's second child"
);
equal(
  "§T171 `searchControl` is rendered twice in the slot — the overlay and the collapsed trigger, nothing else",
  countOccurrences(searchSlotRegion, "searchControl"),
  2
);

/**
 * **The width test must be gone, and this is the pin that says so.** The parent's shape was
 * `{mobileChrome ? ( searchOpen ? ( …overlay… ) : searchControl ) : ( searchControl )}` (now
 * `{chromeRows.search ? …}` after §T172). A
 * version that kept the mobile branch and added a copy for the desktop one would still pass the
 * three counts above only by accident; it cannot pass this one, because the search slot is
 * asserted to contain no chrome key at all — the row key chooses the ROW and nothing else.
 */
check(
  "§T171/§T172 the search slot is not chrome-gated: no row key between the row and the brand group",
  searchSlotRegion.length > 0 &&
    !/chromeRows\.(search|platform|filters|display|showing)/.test(searchSlotRegion),
  "the overlay is still chosen by the chrome mode, so desktop keeps the bare in-flow control"
);
check(
  "§T171 the region renders the shared pair, not a branch of two",
  searchSlotRegion.replace(/\s+/g, " ").includes(SHARED_SLOT),
  "the slot region does not hold the shared spacer + overlay expression"
);

// ---------------------------------------------------------------------------
// 2. The overlay floats: out of flow, `z-20`, below the `z-30` dropdown panels
// ---------------------------------------------------------------------------

const overlayZ = Number((PHONE_SEARCH_OVERLAY_CLASSES.match(/\bz-(\d+)\b/) ?? [])[1] ?? NaN);
const panelZ = Number(
  (filterBarOneLine.match(/absolute z-(\d+) \$\{TOOLBAR_PANEL_SHEET_CLASSES\}/) ?? [])[1] ?? NaN
);

equal(
  "§T171 the overlay is `absolute inset-x-0 top-1/2 -translate-y-1/2 flex`",
  PHONE_SEARCH_OVERLAY_CLASSES,
  "absolute inset-x-0 top-1/2 -translate-y-1/2 z-20 flex"
);
check(
  "§T171 the overlay is out of flow (`absolute`, never `relative`/`static`)",
  /(^|\s)absolute(\s|$)/.test(PHONE_SEARCH_OVERLAY_CLASSES) &&
    !/(^|\s)(relative|static)(\s|$)/.test(PHONE_SEARCH_OVERLAY_CLASSES),
  PHONE_SEARCH_OVERLAY_CLASSES
);
equal("§T171 the overlay stacks at z-20", overlayZ, 20);
check(
  "§T171 the dropdown panels still stack at z-30",
  panelZ === 30,
  `the toolbar panels read z-${panelZ}`
);
check(
  "§T171 the overlay stays BELOW the dropdown panels (z-20 < z-30)",
  Number.isFinite(overlayZ) && Number.isFinite(panelZ) && overlayZ < panelZ,
  `overlay z-${overlayZ} vs panel z-${panelZ}`
);
check(
  "§T171 the overlay never out-stacks a panel",
  !/\bz-(?:3\d|4\d|50)\b/.test(PHONE_SEARCH_OVERLAY_CLASSES),
  PHONE_SEARCH_OVERLAY_CLASSES
);

// ---------------------------------------------------------------------------
// 3. The desktop row holds the line and is what the overlay is anchored to
// ---------------------------------------------------------------------------

check(
  "§T171 the desktop search row is the overlay's positioning context (`relative`)",
  /(^|\s)relative(\s|$)/.test(TOOLBAR_SEARCH_ROW_CLASSES),
  `TOOLBAR_SEARCH_ROW_CLASSES = ${TOOLBAR_SEARCH_ROW_CLASSES}`
);
check(
  "§T171 the desktop search row keeps ONE line at `lg` (no `lg:flex-wrap`)",
  /(^|\s)lg:flex-row(\s|$)/.test(TOOLBAR_SEARCH_ROW_CLASSES) &&
    !/lg:flex-wrap/.test(TOOLBAR_SEARCH_ROW_CLASSES),
  TOOLBAR_SEARCH_ROW_CLASSES
);
check(
  "§T171 the desktop search row still cannot paint past the panel (`min-w-0`)",
  /(^|\s)min-w-0(\s|$)/.test(TOOLBAR_SEARCH_ROW_CLASSES),
  TOOLBAR_SEARCH_ROW_CLASSES
);
check(
  "§T171 the open slot claims no own-row width on desktop",
  !/lg:w-full|lg:basis-full/.test(TOOLBAR_SEARCH_ROW_CLASSES) &&
    !/lg:w-full|lg:basis-full/.test(filterBar),
  "a `lg:w-full`/`lg:basis-full` puts the search back on a row of its own (§T157)"
);
check(
  "§T171 the phone row is untouched (§T165 keeps its own `relative` row)",
  /(^|\s)relative(\s|$)/.test(PHONE_SEARCH_ROW_CLASSES) &&
    /(^|\s)flex-row(\s|$)/.test(PHONE_SEARCH_ROW_CLASSES),
  PHONE_SEARCH_ROW_CLASSES
);
/**
 * **The spacer is what keeps the neighbours still.** It is the collapsed trigger's own box
 * (`w-10 h-10`, `shrink-0`), so the open state occupies exactly the slot the closed state did and
 * the overlay — being `absolute` — adds nothing to the row's height.
 */
check(
  "§T171 the spacer is the trigger's own box and cannot shrink (the slot is held in flow)",
  filterBar.includes('<div aria-hidden="true" className="shrink-0 w-10 h-10" />') &&
    /shrink-0 inline-flex items-center justify-center w-10 h-10/.test(filterBarOneLine),
  "the spacer and the collapsed trigger no longer share one box size"
);

// ---------------------------------------------------------------------------
// 4. Every behaviour is kept: open on press, focus, blur, Escape, the term guard
// ---------------------------------------------------------------------------

// §T174 re-cut this pin, property intact: §T171's claim is *the box is mounted whenever it holds a
// term* (§T81). The expression that says so is now `searchSlotMounted(searchState)`, where
// `searchState` re-applies the term on every render — a stronger version of the same rule, because
// it cannot be lost by a handler that forgets to set a boolean. `searchMode.test.ts` walks it.
check(
  "§T171/§T174 the box is mounted whenever it holds a term (a term is never hidden — §T81)",
  /const searchOpen = searchSlotMounted\(searchState\)/.test(filterBar) &&
    /const searchState = normalizeSearchMode\(searchMode, searchTerm\)/.test(filterBar),
  "an active search can be hidden behind a collapsed button (§T81)"
);
check(
  "§T171 the collapsed slot is `#btn-search-expand` and a press expands the box",
  filterBar.includes("id={PHONE_SEARCH_EXPAND_ID}") &&
    /onClick=\{\(\) => applySearchEvent\(\{ kind: 'expand' \}\)\}/.test(filterBar),
  "no expand trigger, or it does not expand"
);
check(
  "§T171 expanding focuses the field",
  /searchInputRef\.current\?\.focus\(\)/.test(filterBar) && /ref=\{searchInputRef\}/.test(filterBar),
  "the box opens without focus"
);
// §T174 **REVERSED §T157's empty-box rule**, and the reason is the owner's own follow-up: *"it's not
// taking up the space when nothing was typed in it"* (2026-12-25). A blur no longer consults the term
// at all — the box SETTLES into the row whether it is empty or not, which is what keeps the space it
// was given. What this pin still protects is the part that did not move: the handler reports WHERE
// focus went, so a press on Clear / the ✕ handle is not mistaken for the user leaving the search, and
// the one explicit way back to the magnifier is the ✕ handle / Escape (`collapse`).
check(
  "§T171/§T174 a blur no longer collapses an empty box — it settles it, and reports where focus went",
  /onBlur=\{\(event\) => \{[\s\S]{0,300}kind: 'blur'[\s\S]{0,300}term: searchTerm[\s\S]{0,120}insideSlot/.test(
    filterBar
  ) &&
    /case "blur":[\s\S]{0,400}if \(event\.insideSlot\) return mode;[\s\S]{0,400}return "open";/.test(
      readFileSync(resolve(srcRoot, "utils/searchMode.ts"), "utf8")
    ),
  "the settled box still collapses on blur, so an empty one gives the row back"
);
check(
  "§T171 a press on a control INSIDE the slot does not collapse it",
  /const next = event\.relatedTarget as Node \| null;[\s\S]{0,200}event\.currentTarget\.contains\(next\)/.test(
    filterBar
  ),
  "Clear / Collapse close the box before they can act"
);
check(
  "§T171 Escape collapses an EMPTY box only",
  /if \(e\.key === 'Escape' && searchTerm\.trim\(\) === ''\) \{[\s\S]{0,200}kind: 'collapse'/.test(
    filterBar
  ),
  "Escape either does nothing or hides a live term"
);
check(
  "§T171 the collapse handle exists only while the box is empty (a term keeps it open)",
  filterBar.includes("id={PHONE_SEARCH_COLLAPSE_ID}") &&
    /\{searchTerm \? \(/.test(filterBar) &&
    filterBar.indexOf("{searchTerm ? (") < filterBar.indexOf("id={PHONE_SEARCH_COLLAPSE_ID}"),
  "a box holding a term can be collapsed out of sight"
);
equal(
  "§T171 the two search ids are unchanged",
  [PHONE_SEARCH_EXPAND_ID, PHONE_SEARCH_COLLAPSE_ID],
  ["btn-search-expand", "btn-search-collapse"]
);
equal(
  "§T171 `#input-listings-search` is still a single mount",
  countOccurrences(filterBar, 'id="input-listings-search"'),
  1
);

// ---------------------------------------------------------------------------
// 5. The chrome rule is not this card's. §T172 SUPERSEDED §T167's bar-wide mode with one latch per
//    row, and the two pins below are re-cut to that mechanism rather than deleted: what they
//    protect is unchanged — the chrome selection is ONE pure decision, and `App` derives it once.
// ---------------------------------------------------------------------------

check(
  "§T171/§T172 `chromeRowCompact` still ORs `compactOnly` with that row's latch (one rule, one place)",
  /export const chromeRowCompact = \(compactOnly: boolean, latch: ChromeRowLatch\): boolean =>\s*compactOnly \|\| latch\.engaged;/.test(
    feedChrome
  ),
  "the chrome-selection rule moved"
);
check(
  "§T171/§T172 `App` still derives the chrome record from that one function",
  /const chromeRows = chromeRowFlags\(compactOnly, chromeLatches\);/.test(app),
  "App derives the chrome mode some other way"
);
equal(
  "§T171 the overlay constant is exported exactly once, from `toolbarLayout.ts`",
  countOccurrences(toolbarLayout, "export const PHONE_SEARCH_OVERLAY_CLASSES"),
  1
);

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\ndesktopSearchOverlay: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} desktopSearchOverlay assertion(s) failed`);
}

console.log(`desktopSearchOverlay: ${checks} checks passed`);