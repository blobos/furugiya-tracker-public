/**
 * Offline assertions for the Brand Links & Pulls page's navigation (TASKS.md §T115).
 *
 * Same shape as `brandPlatformRows.test.ts` / `toolbarLayout.test.ts` — pure data in, pure data
 * out, no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/brandPageNav.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * **The failing-first proof.** `src/utils/brandPageNav.ts` does not exist on the parent
 * (`git cat-file -e main:src/utils/brandPageNav.ts` fails), so on `main` this file cannot be
 * imported (`TS2307: Cannot find module './brandPageNav'`) — the red state, exactly as §T103's
 * `brandsPage` block and §T84's `scanRequest` suite were. The claims it pins are checkable by eye
 * on the parent's `src/App.tsx` at the time this card was cut: `grep -n 'sticky' src/App.tsx` ->
 * **0 hits**, `grep -n 'prefers-reduced-motion' src/` -> **0 hits**, and the only spelling of a
 * card anchor was the inline `catalog-brand-${brand.id ?? brandIndex}` at `:3836-3837`.
 *
 * **What it can and cannot see.** The repo's image has no DOM harness, so the *scrolling* is
 * asserted as the data the component renders from (`scrollTarget`, `scrollBehaviour`,
 * `showBackToTop`, `pillAccessibleName`) plus source reads of `App.tsx` — the technique
 * `navigation.test.ts` already uses. Whether a click actually moves the viewport was probed in a
 * real browser and is recorded in the card's evidence, not asserted here; a suite that claimed to
 * prove it would be lying about its own reach.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BACK_TO_TOP_ID,
  BACK_TO_TOP_LABEL,
  BACK_TO_TOP_THRESHOLD_PX,
  BRAND_ANCHOR_PREFIX,
  PILL_CLASSES,
  PILL_ROW_CLASSES,
  PILL_ROW_MAX_VIEWPORT_FRACTION,
  PILL_ROW_OVERFLOW_RULE,
  REDUCED_MOTION_QUERY,
  TOP_ANCHOR_ID,
  UNNAMED_BRAND_LABEL,
  brandAnchorId,
  brandDisplayLabel,
  brandNavEntries,
  describePillRow,
  hasDuplicateLabels,
  pillAccessibleName,
  pillDisambiguator,
  SCROLL_OFFSET_GAP_PX,
  scrollBehaviour,
  scrollOffsetPx,
  scrollOffsetStyle,
  scrollTarget,
  showBackToTop,
} from "./brandPageNav";

/** `src/utils`, so the `App.tsx` assertions can read the file the page is rendered by. */
const here = dirname(fileURLToPath(import.meta.url));
const appSource = readFileSync(resolve(here, "..", "App.tsx"), "utf8");
const moduleSource = readFileSync(resolve(here, "brandPageNav.ts"), "utf8");

/**
 * The module's **code**, with its comments removed.
 *
 * The `MASTER_CATALOG` / `fetch` assertions below ask what the module *does*, not what it *says*:
 * the docstring names `MASTER_CATALOG` on purpose (it is the compiled array a pill list must never
 * be built from), so a plain grep over the file would fail on the very sentence that forbids it.
 * Stripping comments first makes the check mean the thing it claims to mean.
 */
const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const moduleCode = stripComments(moduleSource);
/**
 * The page's code, comments removed, for the same reason: `App.tsx` explains *why* the anchor is
 * not spelled inline, so a grep for `catalog-brand-` over the whole file would match the note that
 * forbids it. Counting code is what "spells it inline" means.
 */
const appCode = stripComments(appSource);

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

// ---------------------------------------------------------------------------
// 1. A brand with a usable id yields its anchor; a brand without one is SKIPPED
// ---------------------------------------------------------------------------

equal("a numeric id yields the card anchor", brandAnchorId({ id: 12 }), `${BRAND_ANCHOR_PREFIX}12`);
equal("a decimal string id yields the same anchor", brandAnchorId({ id: "12" }), `${BRAND_ANCHOR_PREFIX}12`);
equal("no id at all yields null", brandAnchorId({}), null);
equal("an explicit null id yields null", brandAnchorId({ id: null }), null);
equal("an empty-string id yields null", brandAnchorId({ id: "" }), null);
equal("a blank-string id yields null", brandAnchorId({ id: "   " }), null);
equal("a non-numeric id yields null", brandAnchorId({ id: "x" }), null);
equal("zero is not a brand (rowids start at 1)", brandAnchorId({ id: 0 }), null);
equal("a negative id yields null", brandAnchorId({ id: -3 }), null);
equal("a fractional id yields null", brandAnchorId({ id: 1.5 }), null);
equal("NaN yields null", brandAnchorId({ id: Number.NaN }), null);
equal("an absent row yields null", brandAnchorId(null), null);

const MIXED = [
  { id: 12, name: "Alpha" },
  { id: null, name: "No Id At All" },
  { name: "Absent Id" },
  { id: "x", name: "Junk Id" },
  { id: 13, name: "Beta" },
];
const mixedEntries = brandNavEntries(MIXED);
equal("the list renders 5 cards but only 2 pills", [MIXED.length, mixedEntries.length], [5, 2]);
equal(
  "the pills are the brands that have an anchor, in order",
  mixedEntries.map((entry) => entry.label),
  ["Alpha", "Beta"]
);
check(
  "...every anchor is the brand's own id, never a position",
  mixedEntries.every((entry) => entry.anchorId === brandAnchorId({ id: entry.id })),
  mixedEntries.map((entry) => entry.anchorId).join(",")
);
equal(
  "...and no pill points at a card that has no anchor",
  brandNavEntries([{ name: "Only One, No Id" }]),
  []
);

// ---------------------------------------------------------------------------
// 2. The anchor is STABLE — same brand, same id, every call
// ---------------------------------------------------------------------------

const again = brandNavEntries(MIXED);
equal("a second call yields identical entries", again, mixedEntries);
equal(
  "brandAnchorId is stable across calls",
  brandAnchorId({ id: 12 }),
  brandAnchorId({ id: 12 })
);
// The same brand reached through a differently-shaped row (a form field's string id) is the same
// anchor — the id is the identity, not the spelling.
equal(
  "id 12 as a number and as a string are one anchor",
  brandAnchorId({ id: 12 }),
  brandAnchorId({ id: "12" })
);
// ...and the positional fallback the parent used WOULD have moved. Pinned as the defect:
const before = brandNavEntries([{ id: 12, name: "Alpha" }]);
const after = brandNavEntries([{ id: 900, name: "Brand Added First" }, { id: 12, name: "Alpha" }]);
equal(
  "adding a brand ABOVE does not move the existing brand's anchor",
  [before[0].anchorId, after[1].anchorId],
  [`${BRAND_ANCHOR_PREFIX}12`, `${BRAND_ANCHOR_PREFIX}12`]
);
// ...and the SAME position (index 0 → 1) DID change, which is why the old positional fallback was
// removed: `catalog-brand-0` became `catalog-brand-1` and any link to it broke.
equal(
  "the new brand took the anchor position the old brand used to hold",
  after[0].anchorId,
  `${BRAND_ANCHOR_PREFIX}900`
);

// ---------------------------------------------------------------------------
// 3. Order is the RENDER order, never alphabetical
// ---------------------------------------------------------------------------

const OUT_OF_ORDER = [
  { id: 4, name: "Zebra" },
  { id: 1, name: "Apple" },
  { id: 9, name: "Mango" },
];
equal(
  "entries follow the input order, not the names",
  brandNavEntries(OUT_OF_ORDER).map((entry) => entry.label),
  ["Zebra", "Apple", "Mango"]
);
equal(
  "...and not the ids",
  brandNavEntries(OUT_OF_ORDER).map((entry) => entry.id),
  [4, 1, 9]
);
equal(
  "a REVERSED input reverses the output (no sort inside)",
  brandNavEntries([...OUT_OF_ORDER].reverse()).map((entry) => entry.label),
  ["Mango", "Apple", "Zebra"]
);

// ---------------------------------------------------------------------------
// 4. `brandAnchorId` and the CARD's own id cannot drift (a source read of App.tsx)
// ---------------------------------------------------------------------------

/**
 * §T51's technique: the JSX cannot be rendered here, so the property is asserted on the source.
 * The parent spelled the anchor inline twice —
 * `key={`catalog-brand-${brand.id ?? brandIndex}`}` and
 * `id={`catalog-brand-${brand.id ?? brandIndex}`}` — which is the positional fallback this card
 * removes. If the card starts spelling its anchor inline again, the first two assertions fail.
 */
check(
  "the card's `key` comes from the helper, not an inline `catalog-brand-` template",
  !/key=\{`catalog-brand-/.test(appSource),
  "App.tsx still spells the card key inline"
);
check(
  "the card's `id` comes from the helper, not an inline `catalog-brand-` template",
  !/id=\{`catalog-brand-/.test(appSource),
  "App.tsx still spells the card id inline"
);
check(
  "the card calls `brandAnchorId()`",
  /brandAnchorId\(/.test(appSource),
  "App.tsx never calls brandAnchorId"
);
/**
 * The anchor's scroll offset. §T115b replaced the `scroll-mt-*` class with a **measured**
 * `scroll-margin-top` (see the §T115b block below for the numbers); this row only pins that the
 * card takes its offset from the module and that the module produces a `scroll-margin-top`.
 */
check(
  "the card's scroll offset comes from the module's helper",
  /scrollOffsetStyle\(/.test(appSource),
  "the anchor offset is not the module's helper"
);
check(
  "...and the module really produces a `scroll-margin-top`",
  /scrollMarginTop/.test(moduleSource),
  "brandPageNav.ts does not produce a scroll-margin-top"
);
equal(
  "the module spells the anchor prefix EXACTLY once",
  (moduleSource.match(/"catalog-brand-"/g) ?? []).length,
  1
);

// ---------------------------------------------------------------------------
// 5. Duplicate labels get a disambiguator; unique ones do NOT
// ---------------------------------------------------------------------------

const TWINS = brandNavEntries([
  { id: 7, name: "Same Name", japanese_name: "サメ" },
  { id: 8, name: "Same Name", japanese_name: "ベツ" },
  { id: 9, name: "Unique Name", japanese_name: "ユニ" },
]);
equal("a colliding label is detected", hasDuplicateLabels(TWINS), true);
equal(
  "the two same-named pills announce DIFFERENTLY",
  [pillAccessibleName(TWINS[0], TWINS), pillAccessibleName(TWINS[1], TWINS)],
  ["Jump to Same Name (サメ)", "Jump to Same Name (ベツ)"]
);
check(
  "...and the names really differ",
  pillAccessibleName(TWINS[0], TWINS) !== pillAccessibleName(TWINS[1], TWINS)
);
equal("a unique label gains NO suffix", pillDisambiguator(TWINS[2], TWINS), "");
equal("a unique label announces plainly", pillAccessibleName(TWINS[2], TWINS), "Jump to Unique Name");
equal("a list with no collision says so", hasDuplicateLabels(TWINS.slice(2)), false);
equal("an empty list has no collision", hasDuplicateLabels([]), false);

// No Japanese name to lean on: fall back to the id, which is always distinct.
const TWINS_NO_JA = brandNavEntries([
  { id: 7, name: "Same Name" },
  { id: 8, name: "Same Name" },
]);
equal(
  "with no Japanese name the id disambiguates",
  [pillDisambiguator(TWINS_NO_JA[0], TWINS_NO_JA), pillDisambiguator(TWINS_NO_JA[1], TWINS_NO_JA)],
  ["#7", "#8"]
);
// A SHARED Japanese name is no disambiguator at all — two pills would read the same again.
const TWINS_SAME_JA = brandNavEntries([
  { id: 7, name: "Same Name", japanese_name: "オナジ" },
  { id: 8, name: "Same Name", japanese_name: "オナジ" },
]);
equal(
  "a Japanese name two rows share falls back to the id",
  [pillDisambiguator(TWINS_SAME_JA[0], TWINS_SAME_JA), pillDisambiguator(TWINS_SAME_JA[1], TWINS_SAME_JA)],
  ["#7", "#8"]
);

// ---------------------------------------------------------------------------
// 6. `scrollTarget('')` is null — the call site has no branch
// ---------------------------------------------------------------------------

equal("a real anchor yields a selector", scrollTarget(`${BRAND_ANCHOR_PREFIX}12`), `#${BRAND_ANCHOR_PREFIX}12`);
equal("an empty id yields null", scrollTarget(""), null);
equal("a blank id yields null", scrollTarget("   "), null);
equal("null yields null", scrollTarget(null), null);
equal("undefined yields null", scrollTarget(undefined), null);
equal("the top anchor is a real target", scrollTarget(TOP_ANCHOR_ID), `#${TOP_ANCHOR_ID}`);
check(
  "the top anchor is not the card prefix (a pill cannot collide with a card)",
  !TOP_ANCHOR_ID.startsWith(BRAND_ANCHOR_PREFIX),
  TOP_ANCHOR_ID
);

// ---------------------------------------------------------------------------
// 7. Reduced motion turns smooth scrolling off
// ---------------------------------------------------------------------------

equal("reduced motion -> auto", scrollBehaviour(true), "auto");
equal("no preference -> smooth", scrollBehaviour(false), "smooth");
equal(
  "the query names the setting it honours",
  REDUCED_MOTION_QUERY,
  "(prefers-reduced-motion: reduce)"
);
check(
  "App.tsx asks the browser for that setting",
  /prefers-reduced-motion/.test(appSource),
  "the page never reads prefers-reduced-motion"
);
check(
  "...through the module's constant, not a second spelling",
  /REDUCED_MOTION_QUERY/.test(appSource),
  "App.tsx hard-codes the media query"
);

// ---------------------------------------------------------------------------
// 8. The pill row is NAMED for its size, and an empty one renders nothing
// ---------------------------------------------------------------------------

check("51 brands names the number", describePillRow(51).includes("51"), describePillRow(51));
equal("51 brands reads as a sentence", describePillRow(51), "Jump to one of 51 brands");
equal("one brand is not `one of 1 brands`", describePillRow(1), "Jump to the brand");
equal("zero brands says render nothing", describePillRow(0), "");
equal("a negative count is zero", describePillRow(-4), "");
equal("NaN is zero", describePillRow(Number.NaN), "");
check(
  "App.tsx renders the row's name from describePillRow()",
  /describePillRow\(/.test(appSource),
  "the pill row has no accessible name"
);

// ---------------------------------------------------------------------------
// 9. A narrowed list yields fewer pills, and never a stale one
// ---------------------------------------------------------------------------

/** 51 brands, the live catalogue as measured 2026-12-03. */
const FIFTY_ONE = Array.from({ length: 51 }, (_, index) => ({
  id: index + 1,
  name: `Brand ${String(index + 1).padStart(2, "0")}`,
}));
const fiftyOne = brandNavEntries(FIFTY_ONE);
equal("51 rows yield 51 pills", fiftyOne.length, 51);
equal("the last pill is the last row", fiftyOne[50].label, "Brand 51");
equal(
  "...and carries the last row's anchor",
  fiftyOne[50].anchorId,
  `${BRAND_ANCHOR_PREFIX}51`
);

// THE USER'S OWN CONSTRAINT, pinned as an assertion rather than a promise:
// *"of course when new brands are added it'll have to appear here too."*
const FIFTY_TWO = [...FIFTY_ONE, { id: 52, name: "Brand 52" }];
const fiftyTwo = brandNavEntries(FIFTY_TWO);
equal(
  "a brand added to the list is a pill, with no extra input",
  [fiftyTwo.length, fiftyTwo[51].label, fiftyTwo[51].anchorId],
  [52, "Brand 52", `${BRAND_ANCHOR_PREFIX}52`]
);
check(
  "...and it appears at the END, where the card is rendered",
  fiftyTwo[51].anchorId !== fiftyOne[50].anchorId,
  `${fiftyTwo[51].anchorId} vs ${fiftyOne[50].anchorId}`
);

// The filter box narrows the CARDS; the pills narrow WITH them, so a pill never points at a card
// the filter unmounted.
const filtered = brandNavEntries(FIFTY_ONE.filter((brand) => brand.name.includes("1")));
check("a narrowed list yields fewer pills", filtered.length < fiftyOne.length, `${filtered.length}`);
check(
  "...every one of which is in the full list",
  filtered.every((entry) => fiftyTwo.some((entry52) => entry52.anchorId === entry.anchorId)),
  filtered.map((entry) => entry.label).join(",")
);
check(
  "no pill is stale: running it again on the same input gives the same row",
  JSON.stringify(brandNavEntries(FIFTY_ONE)) === JSON.stringify(fiftyOne)
);
equal("an empty list yields no pills", brandNavEntries([]), []);
equal("a null list yields no pills", brandNavEntries(null), []);
equal("an undefined list yields no pills", brandNavEntries(undefined), []);

// ---------------------------------------------------------------------------
// The label fallback is the CARD HEADER's, not a second spelling of it
// ---------------------------------------------------------------------------

equal("the placeholder is the card header's", UNNAMED_BRAND_LABEL, "(unnamed brand)");
equal("an absent name falls back", brandDisplayLabel({ id: 1 }), UNNAMED_BRAND_LABEL);
equal("a blank name falls back", brandDisplayLabel({ id: 1, name: "   " }), UNNAMED_BRAND_LABEL);
equal("a name is trimmed", brandDisplayLabel({ id: 1, name: "  Alpha  " }), "Alpha");
equal(
  "the pill reads what the header reads",
  brandNavEntries([{ id: 1, name: "" }])[0].label,
  brandDisplayLabel({ id: 1, name: "" })
);
check(
  "App.tsx reads the label from the module (no second `(unnamed brand)` literal)",
  !/\(unnamed brand\)/.test(appSource),
  "App.tsx still hard-codes the placeholder"
);
check(
  "...and it calls brandDisplayLabel for the header",
  /brandDisplayLabel\(/.test(appSource),
  "the card header spells its own label"
);
equal(
  "two brands differing ONLY by Japanese name get different anchors",
  brandNavEntries([
    { id: 21, name: "Twin", japanese_name: "サメ" },
    { id: 22, name: "Twin", japanese_name: "ベツ" },
  ]).map((entry) => entry.anchorId),
  [`${BRAND_ANCHOR_PREFIX}21`, `${BRAND_ANCHOR_PREFIX}22`]
);

// ---------------------------------------------------------------------------
// The row's SHAPE — measured at 51 pills, and the control appears only after a scroll
// ---------------------------------------------------------------------------

/**
 * The row **wraps**: no scrollbar, no `overflow-x-auto`, and every pill is on screen.
 *
 * The owner rejected the horizontal scrollbar on seeing it (*"can we add have it wrap around
 * instead of horizontal scroll bar"*, 2026-12-03). The reason the first build avoided wrapping was
 * measured and real — the bar became 206px tall and a jump landed the card *behind* it — but the
 * cause was the **fixed** `scroll-mt-16` (64px) offset, not the wrapping. §T115b replaced that with
 * a measured `scroll-margin-top`, so wrapping is safe; the offset assertions below pin the fix.
 */
equal("the row's overflow decision is WRAP", PILL_ROW_OVERFLOW_RULE, "wrap");
check(
  "the row wraps",
  /\bflex-wrap\b/.test(PILL_ROW_CLASSES) && !/\bflex-nowrap\b/.test(PILL_ROW_CLASSES),
  PILL_ROW_CLASSES
);
check(
  "...and has NO horizontal scrollbar",
  !/overflow-x-auto|scrollbar-thin|overflow-x-scroll/.test(PILL_ROW_CLASSES),
  PILL_ROW_CLASSES
);
/**
 * A `sticky` bar is in frame for the whole page, so an UNCAPPED wrapped bar is the whole screen:
 * measured at 51 pills and 375x700, the uncapped row was **694px** and there was no room left to
 * read the card it jumped to. The cap keeps the wrap and bounds the bar; the pills past the cap
 * are reached by scrolling the bar *vertically*, which is not the horizontal scrollbar the owner
 * rejected.
 */
check(
  "the bar is capped in height (an uncapped 51-pill bar is 694px of a 700px screen)",
  /max-h-\[45vh\]/.test(PILL_ROW_CLASSES),
  PILL_ROW_CLASSES
);
check(
  "...and scrolls VERTICALLY inside that cap",
  /\boverflow-y-auto\b/.test(PILL_ROW_CLASSES),
  PILL_ROW_CLASSES
);
equal("the cap is 45vh, as data", PILL_ROW_MAX_VIEWPORT_FRACTION, 45);
check("...and it is sticky", /\bsticky\b/.test(PILL_ROW_CLASSES), PILL_ROW_CLASSES);
check("...at the top", /\btop-0\b/.test(PILL_ROW_CLASSES), PILL_ROW_CLASSES);
check(
  "every pill refuses to shrink (a name must not be squashed into a sliver)",
  /\bshrink-0\b/.test(PILL_CLASSES),
  PILL_CLASSES
);
check(
  "...and cannot itself widen the row past the viewport (§T46)",
  /\bmax-w-full\b/.test(PILL_CLASSES),
  PILL_CLASSES
);

// ---------------------------------------------------------------------------
// §T115b: the scroll offset is MEASURED, not a fixed class
// ---------------------------------------------------------------------------

/**
 * The defect this pins: `scroll-mt-16` is a build-time 64px guess, and the wrapped bar is 206px at
 * 1280px — so the card jumped to lands under the bar. `scrollOffsetPx()` takes the bar's measured
 * height, so the offset cannot be smaller than the bar.
 */
equal("a 206px bar needs more than 206px of offset", scrollOffsetPx(206) > 206, true);
equal("...exactly the bar plus the gap", scrollOffsetPx(206), 206 + SCROLL_OFFSET_GAP_PX);
equal("a 44px bar needs 44 + the gap", scrollOffsetPx(44), 44 + SCROLL_OFFSET_GAP_PX);
equal("a fractional height rounds UP (0.4px early is still behind the bar)", scrollOffsetPx(206.2), 207 + SCROLL_OFFSET_GAP_PX);
equal("no bar -> no offset", scrollOffsetPx(0), 0);
equal("an unmeasured bar -> no offset, never NaN", scrollOffsetPx(Number.NaN), 0);
equal("undefined -> no offset", scrollOffsetPx(undefined), 0);
equal("null -> no offset", scrollOffsetPx(null), 0);
equal("a negative height is treated as no bar", scrollOffsetPx(-5), 0);
equal(
  "the style is `scroll-margin-top` in px",
  scrollOffsetStyle(206),
  { scrollMarginTop: `${206 + SCROLL_OFFSET_GAP_PX}px` }
);
check(
  "the page applies the measured offset to the card",
  /style=\{cardScrollOffset\}/.test(appCode),
  "App.tsx does not mount the measured offset"
);
check(
  "...from the module's helper",
  /scrollOffsetStyle\(pillRowHeight\)/.test(appCode),
  "App.tsx does not feed the measured bar height to scrollOffsetStyle"
);
check(
  "...and measures the live bar (a fixed class cannot know the wrapped height)",
  /pillRowRef/.test(appCode) && /ResizeObserver/.test(appCode),
  "App.tsx does not measure the pill row"
);
check(
  "the fixed `scroll-mt` class is GONE (it was the defect)",
  !/CARD_ANCHOR_CLASSES|scroll-mt-/.test(appCode),
  "App.tsx still carries a fixed scroll-mt offset"
);
equal(
  "the page renders exactly ONE sticky pill row",
  (appCode.match(/className=\{PILL_ROW_CLASSES\}/g) ?? []).length,
  1
);
equal(
  "the pill classes come from the module",
  (appCode.match(/className=\{PILL_CLASSES\}/g) ?? []).length,
  1
);
equal(
  "the row is sticky in App.tsx too — the first `sticky` this page ever had",
  /sticky/.test(appSource),
  true
);
equal("at the top of the page the button is hidden", showBackToTop(0), false);
equal("just under the threshold it is still hidden", showBackToTop(BACK_TO_TOP_THRESHOLD_PX), false);
equal("just past the threshold it appears", showBackToTop(BACK_TO_TOP_THRESHOLD_PX + 1), true);
equal("far down it is visible", showBackToTop(4000), true);
equal("a NaN offset does not show it", showBackToTop(Number.NaN), false);
check("the control has a stable id", BACK_TO_TOP_ID.length > 0, BACK_TO_TOP_ID);
check(
  "the control is named for what it does",
  /brand list/i.test(BACK_TO_TOP_LABEL),
  BACK_TO_TOP_LABEL
);
/** ONE control, rendered once — §T41's precedent, and the §T99/§T102 duplicate-affordance defect. */
equal(
  "there is exactly ONE back-to-top control in the page",
  (appCode.match(/id=\{BACK_TO_TOP_ID\}/g) ?? []).length,
  1
);
check(
  "App.tsx asks the module whether to show it",
  /showBackToTop\(/.test(appSource),
  "the page decides the threshold itself"
);
check(
  "App.tsx scrolls with the module's behaviour function",
  /scrollBehaviour\(/.test(appSource),
  "the page picks a scroll behaviour itself"
);

// ---------------------------------------------------------------------------
// No new data read, and no second notion of a brand (§T73/§T86 rule)
// ---------------------------------------------------------------------------

check(
  "the module imports no catalogue (a compiled brand list is never a pill source)",
  !/from\s+["'].*data\/catalog/.test(moduleCode),
  "brandPageNav.ts imports the catalogue"
);
check(
  "...and its CODE names no compiled list (the docstring naming it is the prohibition, not the use)",
  !/MASTER_CATALOG/.test(moduleCode),
  "brandPageNav.ts uses MASTER_CATALOG"
);
check(
  "...and fetches nothing",
  !/\bfetch\s*\(|notifierApi|XMLHttpRequest/.test(moduleCode),
  "brandPageNav.ts performs a request"
);
check(
  "...and holds no module-level mutable state",
  !/^\s*(let|var)\s/m.test(moduleCode),
  "brandPageNav.ts keeps mutable module state"
);
check(
  "App.tsx builds the pills from the list the page ALREADY has",
  /brandNavEntries\(catalogBrands\)/.test(appSource),
  "the pills are not built from catalogBrands"
);
equal(
  "there is exactly one pill-list construction in the page",
  (appCode.match(/brandNavEntries\(/g) ?? []).length,
  1
);
check(
  "the page still holds ONE read of GET /api/brands (no second endpoint was added)",
  /listActiveBrands|fetchBrandSource/.test(appSource) &&
    !/brandPageNav.*fetch/.test(appSource),
  "the pills introduced a second brand read"
);

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\nbrandPageNav: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} brandPageNav assertion(s) failed`);
}

console.log(`brandPageNav: ${checks} checks passed`);
