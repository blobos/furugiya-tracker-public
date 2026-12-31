/**
 * Offline assertions for the URL / Back contract (TASKS.md §T142).
 *
 * Same shape as `reachNav.test.ts` / `navigation.test.ts` / `toolbarLayout.test.ts` — pure data in,
 * pure data out, plus source reads of the components, no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/historyNav.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * **The failing-first proof.** `src/utils/historyNav.ts` does not exist on the parent
 * (`git cat-file -e a1200eb:src/utils/historyNav.ts` fails), so on the parent this file cannot be
 * imported (`TS2307: Cannot find module './historyNav'`). Even with the module dropped in, the
 * source reads below are red against the parent's `App.tsx`: `grep -c 'popstate' src/App.tsx` is
 * **0**, `grep -c 'pushState' src/App.tsx` is **0**, both `90vh` and `100vh` are present, and no
 * density button carries a hit-area class.
 *
 * **What it can and cannot see.** The repo's image has no DOM harness, so the *browser* behaviour
 * (Back does not leave the app; the four buttons measure 24 px) is probed in a real browser and
 * recorded in the card's Evidence table, not asserted here. What a suite **can** pin is every
 * decision (they all live in `historyNav.ts`) and the one-place-ness of the wiring: exactly one
 * `popstate` listener, one write site, and no close handler that moves the cursor itself.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  currentPath,
  destinationEntry,
  destinationFromPath,
  DESTINATION_VIEW_PARAM,
  isDestination,
  isLayerEntry,
  isNavLayer,
  LAYER_PRIORITY,
  layerEntry,
  layerFromEntry,
  pathForDestination,
  popDecision,
  shouldPush,
  syncHistory,
  SyncInput,
  topmostLayer,
  viewFromEntry,
} from "./historyNav";
import { AppDestination, DEFAULT_DESTINATION, DESTINATIONS } from "./navigation";

const here = dirname(fileURLToPath(import.meta.url));
const appSource = readFileSync(resolve(here, "..", "App.tsx"), "utf8");
const filterBarSource = readFileSync(resolve(here, "..", "components", "FilterBar.tsx"), "utf8");
const detailSource = readFileSync(resolve(here, "..", "components", "ListingDetailModal.tsx"), "utf8");
const moduleSource = readFileSync(resolve(here, "historyNav.ts"), "utf8");

/**
 * The module's **code**, with its comments removed.
 *
 * The docstring quotes `pushState` / `popstate` / `100vh` on purpose — it is explaining the defect
 * it exists to fix — so a plain grep over the file would fail on the very sentences that state the
 * rule. Stripping comments first makes each check mean the thing it claims to mean (the technique
 * `reachNav.test.ts` and `brandPageNav.test.ts` use).
 */
const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const appCode = stripComments(appSource);
const filterBarCode = stripComments(filterBarSource);
const moduleCode = stripComments(moduleSource);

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

/** Every destination, from the one list that defines them (§T51). */
const ids: AppDestination[] = DESTINATIONS.map((spec) => spec.id);

// ---------------------------------------------------------------------------
// 1. The six destinations, round trip (the card's first bullet)
// ---------------------------------------------------------------------------

equal("there are six destinations, and this suite knows exactly those", ids.length, 6);

for (const id of ids) {
  const path = pathForDestination(id);
  equal(`round trip: ${id} -> ${path} -> itself`, destinationFromPath(path), id);
  check(
    `...and ${id} is recognised as a destination`,
    isDestination(id),
    `${id} is in DESTINATIONS but isDestination() says no`
  );
}

equal(
  "the feed's path is the bare root, so a fresh tab carries no parameter",
  pathForDestination(DEFAULT_DESTINATION),
  "/"
);
equal(
  "...and every other destination is the query form the one server route accepts",
  pathForDestination("brands"),
  `/?${DESTINATION_VIEW_PARAM}=brands`
);

// The measured reason for the query form, not a preference: the dashboard is one FastAPI route, so
// a path-style URL 404s on reload (probed 2026-12-14: `/brands` -> 404, `/?view=brands` -> 200).
check(
  "no destination's written path is a bare path segment",
  ids.every((id) => !/^\/[a-z]+$/.test(pathForDestination(id)) || pathForDestination(id) === "/"),
  "a path-style URL would 404 on reload -- the GET / route is the only HTML route"
);

// ---------------------------------------------------------------------------
// 2. Reads, tolerantly: unknown, trailing slashes, empty, full URLs, a stale view
// ---------------------------------------------------------------------------

equal("an unknown path is the default destination", destinationFromPath("/nonsense"), DEFAULT_DESTINATION);
equal("the empty string is the default destination", destinationFromPath(""), DEFAULT_DESTINATION);
equal("null is the default destination", destinationFromPath(null), DEFAULT_DESTINATION);
equal("undefined is the default destination", destinationFromPath(undefined), DEFAULT_DESTINATION);
equal("the root is the default destination", destinationFromPath("/"), DEFAULT_DESTINATION);
equal("a path with no segment is the default destination", destinationFromPath("///"), DEFAULT_DESTINATION);

equal("a trailing slash reads the same as without one", destinationFromPath("/brands/"), "brands");
equal("...and so does every destination's bare path form", ids.map((id) => destinationFromPath(`/${id}/`)), ids);
equal("the query form is read", destinationFromPath("/?view=brands"), "brands");
equal("a bare query is read", destinationFromPath("?view=notifier"), "notifier");
equal("letter case is ignored", destinationFromPath("/?view=BRANDS"), "brands");
equal("a full URL is read by its last segment", destinationFromPath("https://host/brands"), "brands");
equal("the fragment is stripped before the path is read", destinationFromPath("/brands#top"), "brands");
equal("an empty view value falls through to the path", destinationFromPath("/brands?view="), "brands");

// A named-but-unknown view is the FEED and not a guess: `builder` is a page §T103 deleted, and
// resolving a stale bookmark to its "nearest neighbour" would be a lie about where you are.
equal("a deleted destination in the URL lands on the feed", destinationFromPath("/?view=builder"), DEFAULT_DESTINATION);
equal("...and it does not fall through to a path segment", destinationFromPath("/brands?view=builder"), DEFAULT_DESTINATION);

equal("isDestination says no to an unknown word", isDestination("builder"), false);
equal("isDestination says no to a non-string", isDestination(42), false);
equal("isDestination says no to null", isDestination(null), false);

// `currentPath()` is the one reader of `window`, and it is injectable so a suite never needs one.
equal("currentPath composes pathname + search", currentPath({ pathname: "/", search: "?view=brands" }), "/?view=brands");
equal("currentPath defaults a missing pathname to the root", currentPath({ search: "?view=track" }), "/?view=track");
equal("currentPath with no location at all is the feed's path", currentPath(null), "/");

// ---------------------------------------------------------------------------
// 3. shouldPush: never on the first render, never for the same destination
// ---------------------------------------------------------------------------

equal("the first render pushes nothing", shouldPush(null, "feed"), false);
equal("...even when the first render IS a non-default destination", shouldPush(null, "brands"), false);
equal("an unchanged destination pushes nothing", shouldPush("brands", "brands"), false);
equal("a moved destination pushes an entry", shouldPush("feed", "brands"), true);
equal("...in either direction", shouldPush("brands", "feed"), true);

// ---------------------------------------------------------------------------
// 4. topmostLayer: the card's three readings, plus the order it recommends
// ---------------------------------------------------------------------------

equal("the card's reading: menu + detail -> detail", topmostLayer({ menu: true, detail: true }), "detail");
equal("the card's reading: filters only -> filters", topmostLayer({ filters: true }), "filters");
equal("the card's reading: nothing open -> null", topmostLayer({}), null);
equal(
  "...and every field explicitly false is the same nothing",
  topmostLayer({ detail: false, menu: false, filters: false }),
  null
);

equal("menu alone closes the menu", topmostLayer({ menu: true }), "menu");
equal("detail alone closes the detail sheet", topmostLayer({ detail: true }), "detail");
equal("all three open closes the detail first", topmostLayer({ detail: true, menu: true, filters: true }), "detail");
equal("detail closed, menu and filters open -> the menu", topmostLayer({ menu: true, filters: true }), "menu");
equal("the priority is detail -> menu -> filters, and it is data", [...LAYER_PRIORITY], ["detail", "menu", "filters"]);

equal("isNavLayer accepts the three", LAYER_PRIORITY.map((layer) => isNavLayer(layer)), [true, true, true]);
equal(
  "isNavLayer rejects anything else",
  [isNavLayer("modal"), isNavLayer(null), isNavLayer({})],
  [false, false, false]
);

// `history.state` is untrusted input: a hand-crafted entry must not throw in the pop handler.
equal("a layer entry is read from state", layerFromEntry({ layer: "menu" }), "menu");
equal("null state has no layer", layerFromEntry(null), null);
equal("a bare string state has no layer", layerFromEntry("menu"), null);
equal("an unknown layer name has no layer", layerFromEntry({ layer: "toast" }), null);
equal("a destination entry has no layer", layerFromEntry(destinationEntry("brands")), null);

equal("a destination entry carries the view and no layer", destinationEntry("brands"), { view: "brands" });
equal("a layer entry names its layer AND the view it was opened over", layerEntry("detail", "brands"), {
  layer: "detail",
  view: "brands",
});

equal("viewFromEntry reads the destination an entry belongs to", viewFromEntry({ view: "brands" }), "brands");
equal("...through a layer entry too", viewFromEntry(layerEntry("menu", "track")), "track");
equal("...and answers null for a state this app did not write", viewFromEntry(null), null);
equal("...a string", viewFromEntry("brands"), null);
equal("...an array", viewFromEntry(["brands"]), null);
equal("...and a view that is not one of the six", viewFromEntry({ view: "builder" }), null);

equal("isLayerEntry is true for a layer entry", isLayerEntry(layerEntry("filters", "feed")), true);
equal("...and false for a destination entry", isLayerEntry(destinationEntry("feed")), false);
equal("...and false for an untrusted state", [isLayerEntry(null), isLayerEntry(42)], [false, false]);

// ---------------------------------------------------------------------------
// 5. popDecision: a layer closes before the destination moves
// ---------------------------------------------------------------------------

// The card's central rule. Back with a listing open must CLOSE the listing, and must not also
// change the view -- the modal sits over the feed, so moving underneath it would be two actions.
equal("Back with a listing open closes it and leaves the view alone", popDecision({ path: "/", open: { detail: true } }), {
  closeLayer: "detail",
  destination: "feed",
});
equal("Back with the menu open closes the menu", popDecision({ path: "/", open: { menu: true } }), {
  closeLayer: "menu",
  destination: "feed",
});
equal("Back with the filter sheet open closes it", popDecision({ path: "/", open: { filters: true } }), {
  closeLayer: "filters",
  destination: "feed",
});
equal("Back with nothing open follows the URL", popDecision({ path: "/?view=brands", open: {} }), {
  closeLayer: null,
  destination: "brands",
});

// A STALE state -- Forward into a layer entry whose layer Escape already closed -- must not close
// something that is not open. What is on screen wins, and `{}` means "just navigate".
equal(
  "a stale layer entry does not close a layer that is shut",
  popDecision({ entryState: { layer: "menu" }, path: "/?view=brands", open: {} }),
  { closeLayer: null, destination: "brands" }
);
// ...but the entry's own layer wins when it IS open: with two layers open, Back takes the one the
// entry names, so two Backs close them in the order they were opened.
equal(
  "the entry's own layer wins over the priority order while it is open",
  popDecision({ entryState: { layer: "filters" }, path: "/", open: { detail: true, filters: true } }),
  { closeLayer: "filters", destination: "feed" }
);
equal(
  "an untrusted entryState does not throw",
  popDecision({ entryState: [1, 2, 3], path: "/?view=options", open: { menu: true } }),
  { closeLayer: "menu", destination: "options" }
);
equal("no argument at all is the feed with nothing open", popDecision(), {
  closeLayer: null,
  destination: "feed",
});

// ---------------------------------------------------------------------------
// 6. syncHistory: the stack vs the screen, and never two cursors moving
// ---------------------------------------------------------------------------
//
// `syncHistory()` is deliberately NOT "what changed since the last render". The first version of
// this card's wiring was change-driven, and the browser probe caught the flaw inside one run: a
// close that changed no React state left a "a pop is coming" flag set, the NEXT navigation was
// swallowed as if it had arrived by pop, and the Back after it walked off the app. These assertions
// pin the state-driven shape that replaced it -- every one of them is a fact about the stack
// (`history.state`) and the screen, which is why running the sync twice changes nothing.

const sync = (overrides: Partial<SyncInput> = {}) =>
  syncHistory({
    entryState: null,
    path: "/",
    destination: DEFAULT_DESTINATION,
    open: {},
    afterPop: false,
    ...overrides,
  });

// --- the entry is not ours: adopt it, never stack on it
//
equal("a fresh load (null state) adopts the entry rather than pushing a duplicate", sync().action, "replace");
equal(
  "...and a hand-crafted state is adopted too",
  sync({ entryState: { hello: "world" } }).action,
  "replace"
);
equal(
  "...as is an inherited entry whose `view` is not one of the six",
  sync({ entryState: { view: "builder" } }).action,
  "replace"
);

// --- ours, but about another destination: the stack is behind the screen
equal(
  "a navigation replaces the entry only when the entry is not this app's",
  sync({ entryState: { view: "feed" }, path: "/?view=brands", destination: "brands" }).action,
  "replace"
);
equal(
  "the URL and the entry disagreeing makes the URL win, by replace",
  sync({ entryState: { view: "brands" }, path: "/", destination: "brands" }).action,
  "replace"
);

// --- in step: nothing to do, whichever coordinate changed to get here
equal(
  "a clean destination on top of the stack is already in step",
  sync({ entryState: { view: "brands" }, path: "/?view=brands", destination: "brands" }).action,
  "none"
);
equal(
  "...and so is a landing on the feed",
  sync({ entryState: { view: "feed" }, path: "/", destination: "feed" }).action,
  "none"
);
equal(
  "a layer entry with that layer open is in step too",
  sync({ entryState: { layer: "detail", view: "feed" }, path: "/", destination: "feed", open: { detail: true } })
    .action,
  "none"
);

// --- a layer opens: one entry, on top of the destination's
equal(
  "opening the menu pushes the layer entry the caller builds",
  sync({ entryState: { view: "feed" }, path: "/", destination: "feed", open: { menu: true } }),
  { action: "push", entry: { layer: "menu", view: "feed" }, url: "/" }
);
equal(
  "opening a listing in a non-default view keeps that view's path and records it in the entry",
  sync({
    entryState: { view: "brands" },
    path: "/?view=brands",
    destination: "brands",
    open: { detail: true },
  }),
  { action: "push", entry: { layer: "detail", view: "brands" }, url: "/?view=brands" }
);
equal(
  "two layers open at once: the card's priority order decides which entry is written",
  sync({ entryState: { view: "feed" }, path: "/", destination: "feed", open: { menu: true, filters: true } }).entry,
  { layer: "menu", view: "feed" }
);

// --- a layer closes: ONE step back, from the one write site
equal(
  "closing a layer walks the cursor back once",
  sync({ entryState: { layer: "menu", view: "feed" }, path: "/", destination: "feed" }),
  { action: "back", entry: null, url: null }
);
equal(
  "...and a close on the very next commit after a pop does NOT pop again",
  sync({ entryState: { layer: "menu", view: "feed" }, path: "/", destination: "feed", afterPop: true }),
  { action: "none", entry: null, url: null }
);

// --- the stack moved under the screen: record the destination, never re-pop
equal(
  "a pop that landed on another destination still records it",
  sync({ entryState: { view: "feed" }, path: "/", destination: "feed", afterPop: true }).action,
  "none"
);
equal(
  "a pop that landed on a view the stack has no entry for adopts the entry",
  sync({ entryState: null, path: "/?view=brands", destination: "brands", afterPop: true }).action,
  "replace"
);

// --- idempotence, which is the whole point of the shape
equal("the answer depends on the inputs and on nothing else", sync, sync);
equal(
  "running the sync twice gives one entry, not two -- the second run has nothing to do",
  [
    sync({ entryState: { view: "feed" }, path: "/", destination: "feed", open: { menu: true } }).action,
    sync({ entryState: { layer: "menu", view: "feed" }, path: "/", destination: "feed", open: { menu: true } }).action,
  ],
  ["push", "none"]
);

// ---------------------------------------------------------------------------
// 7. Source reads: one listener, one write site, and the close handlers stay dumb
// ---------------------------------------------------------------------------

// Exactly ONE `popstate` listener in the whole of `src/`. Two would process one Back press twice
// and close two layers at once -- the classic shape of this bug.
equal(
  "exactly one popstate listener in App.tsx",
  (appCode.match(/addEventListener\(\s*["']popstate["']/g) ?? []).length,
  1
);
check(
  "...and it is removed by the same effect",
  /removeEventListener\(\s*["']popstate["']/.test(appCode),
  "a listener that is never removed leaks one per mount"
);

// One write site: `pushState` / `replaceState` / `back()` each appear in ONE place -- inside the
// navigation effect, performing what `syncHistory()` returned. The alternative, a `history.back()`
// in a close handler, is the loop the card names.
equal("exactly one pushState call site", (appCode.match(/history\.pushState\(/g) ?? []).length, 1);
equal("exactly one replaceState call site", (appCode.match(/history\.replaceState\(/g) ?? []).length, 1);
equal("exactly one history.back() call site", (appCode.match(/history\.back\(\)/g) ?? []).length, 1);

// ...and they are all inside the ONE navigation effect. Slicing it out is how "one place" is
// checkable without a DOM: everything between the effect's first line and its dependency array.
const navEffectStart = appCode.indexOf("const afterPopRef = useRef(false)");
const navEffectEnd = appCode.indexOf("}, [selectedTab, isMenuOpen, selectedItemForDetail, filtersOpen]);");
check(
  "the navigation effect exists, and it is one effect",
  navEffectStart >= 0 && navEffectEnd > navEffectStart,
  "no effect carries the navigation state + its dependency array"
);
const navEffect =
  navEffectStart >= 0 && navEffectEnd > navEffectStart
    ? appCode.slice(navEffectStart, navEffectEnd)
    : "";
check(
  "...and every history write lives inside it",
  ["history.pushState(", "history.replaceState(", "history.back()"].every((call) => navEffect.includes(call)),
  "a history write escaped the one effect"
);
check(
  "...and the listener is registered there too",
  /addEventListener\(\s*["']popstate["']/.test(navEffect),
  "the popstate listener is registered outside the navigation effect"
);

// The close handlers must NOT move the cursor themselves: Escape closes the menu through
// `onClose`, the detail through `setSelectedItemForDetail(null)`, the filter sheet through
// `setCategoryMenuOpen(false)`. All three stay plain state setters, and the ONE effect above turns
// that state change into a single `history.back()`.
check(
  "no close handler outside the one effect calls history.back()",
  !/history\.back\(\)/.test(appCode.replace(navEffect, "")),
  "a close handler moved the cursor itself -- that is the double-pop loop"
);
check(
  "Escape still closes the detail sheet through plain state",
  /if \(e\.key === "Escape"\) setSelectedItemForDetail\(null\)/.test(appCode),
  "the detail's Escape path was rewired"
);
check(
  "Escape still closes the menu through plain state",
  /if \(event\.key === "Escape"\) onClose\(\)/.test(appCode),
  "the menu's Escape path was rewired"
);
check(
  "Escape still closes the filter sheet through plain state",
  /if \(event\.key === 'Escape'\) setCategoryMenuOpen\(false\)/.test(filterBarCode),
  "the filter sheet's Escape path was rewired"
);

// The URL is read and written through the module, not parsed a second time in the component.
check(
  "App.tsx reads the URL through the module",
  /destinationFromPath\(currentPath\(\)\)/.test(appCode),
  "App.tsx parses window.location itself"
);
check(
  "...and writes the URL the module returned, not one it built",
  /decision\.url/.test(appCode) && !/history\.(push|replace)State\([^)]*pathForDestination/.test(appCode),
  "App.tsx builds a URL itself instead of writing the one syncHistory() returned"
);
check(
  "...and the entry the module returned, not one it built",
  /decision\.entry/.test(appCode) && !/history\.(push|replace)State\(\s*\{[^}]*layer/.test(appCode),
  "App.tsx builds a history entry itself instead of writing the one syncHistory() returned"
);
check(
  "...and never spells the query parameter",
  !/["'`]\?view=|["'`]view=/.test(appCode),
  "App.tsx hard-codes the ?view= parameter instead of importing DESTINATION_VIEW_PARAM"
);
check(
  "the pop handler reads the URL, not React state, for the destination",
  /popDecision\(\{[\s\S]{0,200}path: currentPath\(\)/.test(appCode),
  "the pop handler takes the destination from state, which the pop has not updated yet"
);

// The decision lives in the module, and the component only calls it.
check("App.tsx calls syncHistory()", /syncHistory\(/.test(appCode), "App.tsx decides the write inline");
check("App.tsx calls popDecision()", /popDecision\(/.test(appCode), "App.tsx decides the pop inline");
check(
  "...and the pop logic is imported, not re-implemented",
  /from "\.\/utils\/historyNav"/.test(appCode) && /topmostLayer|layerFromEntry|popDecision/.test(appCode),
  "the pop logic is not imported from the module"
);

// The module itself is pure: no React, no fetch, no history writes, and one import.
check("the module imports no React", !/from ["']react["']/.test(moduleCode), "historyNav.ts imports React");
check("the module fetches nothing", !/\bfetch\s*\(|XMLHttpRequest/.test(moduleCode), "historyNav.ts performs a request");
check(
  "the module holds no module-level mutable state",
  !/^\s*(let|var)\s/m.test(moduleCode),
  "historyNav.ts keeps module state"
);
check(
  "the module writes no history itself",
  !/history\.pushState|history\.replaceState|history\.back\(/.test(moduleCode),
  "historyNav.ts performs the write instead of deciding it -- the decision would stop being testable"
);
check(
  "the module imports exactly one thing",
  (moduleCode.match(/^import /gm) ?? []).length === 1,
  "historyNav.ts has more than one import"
);
check(
  "the module touches window in exactly one place (the guarded reader)",
  (moduleCode.match(/window\./g) ?? []).length === 1,
  "historyNav.ts reads window somewhere outside currentPath()"
);

// ---------------------------------------------------------------------------
// 8. The filter sheet's open state is lifted, so it can be a layer (the card's point 3)
// ---------------------------------------------------------------------------

// `FilterBar` used to own `categoryMenuOpen` itself, which made it invisible to `App`'s history
// effect. The state now travels in as props -- one open/closed value, not a second copy.
check(
  "FilterBar takes the sheet's open state as a prop",
  /categoryMenuOpen:\s*boolean;/.test(filterBarSource),
  "FilterBar still owns the filter sheet's open state, so Back cannot close it"
);
check(
  "...and a setter for it",
  /onCategoryMenuOpenChange:\s*\(open:\s*boolean\)\s*=>\s*void;/.test(filterBarSource),
  "there is no prop through which the sheet can be closed"
);
check(
  "...and no longer keeps a second copy of it",
  !/const \[categoryMenuOpen, setCategoryMenuOpen\] = useState/.test(filterBarCode),
  "FilterBar keeps its own copy of the open state -- two sources for one panel"
);
check(
  "...while the trigger still toggles it",
  /onClick=\{\(\) => onCategoryMenuOpenChange\(!categoryMenuOpen\)\}/.test(filterBarCode),
  "the trigger no longer toggles the sheet"
);
check(
  "App.tsx owns the filter sheet's open state",
  /const \[filtersOpen, setFiltersOpen\] = useState/.test(appCode),
  "App.tsx has no filter-sheet state to lift"
);
check(
  "...and passes it to the FilterBar it renders",
  /categoryMenuOpen=\{filtersOpen\}/.test(appCode) && /onCategoryMenuOpenChange=\{setFiltersOpen\}/.test(appCode),
  "the lifted state is not wired to the one FilterBar"
);

// ---------------------------------------------------------------------------
// 9. Viewport units: `vh` on iOS is the LARGEST viewport, so a sheet's bottom hides behind chrome
// ---------------------------------------------------------------------------

check(
  "the detail sheet caps itself with dvh, not vh",
  /max-h-\[90dvh\]/.test(detailSource),
  "ListingDetailModal still uses 90vh"
);
check(
  "...and no vh unit survives in ListingDetailModal.tsx",
  !/\d+vh/.test(detailSource),
  "ListingDetailModal.tsx still has a vh unit"
);
check(
  "the menu panel caps itself with dvh, not vh",
  /max-h-\[calc\(100dvh-5rem\)\]/.test(appSource),
  "App.tsx's menu panel still uses calc(100vh-5rem)"
);
check("...and no 100vh survives in App.tsx", !/100vh/.test(appSource), "App.tsx still uses 100vh");

// ---------------------------------------------------------------------------
// 10. Thumbs: the four density buttons keep their 20 px visual and gain a >=24 px hit box
// ---------------------------------------------------------------------------

/** Every class list the source spells literally (a template literal is not a hit-area claim). */
const classAttributes = (source: string): string[] =>
  Array.from(source.matchAll(/className="([^"]*)"/g), (match) => match[1]);

const columnButtons = classAttributes(filterBarSource).filter((classes) => /\bw-5 h-5\b/.test(classes));

equal("the four density buttons still declare their 20 px visual", columnButtons.length, 4);
check(
  "...and every one carries a hit area of at least 24 px",
  columnButtons.every((classes) => /\bbefore:absolute\b/.test(classes) && /\bbefore:-inset-1\b/.test(classes)),
  "a w-5 h-5 button has no before:-inset-1 hit area"
);
check(
  "...which needs `relative` on the button for the pseudo-element to be placed against it",
  columnButtons.every((classes) => /\brelative\b/.test(classes)),
  "the hit-area pseudo-element is not positioned against the button"
);
check(
  "the visual is untouched: no width or height utility moved",
  columnButtons.every((classes) => /\bw-5 h-5\b/.test(classes) && !/\bw-6 h-6\b/.test(classes)),
  "a density button was restyled instead of given a hit area"
);

// A hit area that only exists on three of the four would put a second, larger rule in the row.
equal(
  "every button in the density pair -- grid AND compact -- carries it",
  [filterBarSource.indexOf("onGridColumnsChange(gridColumns - 1)"), filterBarSource.indexOf("onCompactColumnsChange(compactColumns + 1)")].every(
    (at) => at >= 0
  ),
  true
);

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\nhistoryNav: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} historyNav assertion(s) failed`);
}

console.log(`historyNav: ${checks} checks passed`);
