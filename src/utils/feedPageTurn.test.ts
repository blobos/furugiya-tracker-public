/**
 * Offline assertions for the page-turn scroll and the un-stuck header (TASKS.md §T160).
 * Same shape as `compactSaveButton.test.ts` — pure data plus reads of the JSX, no DOM:
 *     npm run test:utils        # npx tsx src/utils/feedPageTurn.test.ts
 * Owner (verbatim, 2026-12-14): "2 After moving to Next page, scroll to top of listings."
 * and "4 the header frame should not float/be persistent". Both apply at every width.
 * Failing-first: on the parent (main @ fc51f94) `gotoFeedPage` was one line, no scroll,
 * and the header carried `FEED_HEADER_STICKY_CLASSES = "sticky top-0 z-30"`.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { scrollBehaviour, scrollTarget } from "./brandPageNav";
import { FEED_RESULTS_ID, FEED_VIEW_ID, shouldRevealFailedTurn } from "./feedPageTurn";
import { PAGER_BAR_CLASSES } from "./feedChrome";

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
const countOccurrences = (s: string, n: string): number => s.split(n).length - 1;
const blank = (t: string): string => t.replace(/[^\n]/g, "");
const strip = (s: string): string =>
  s.replace(/\{\/\*[\s\S]*?\*\/\}/g, blank).replace(/\/\*[\s\S]*?\*\//g, blank)
   .replace(/^[ \t]*\/\/.*$/gm, "");

const app = strip(readFileSync(resolve(srcRoot, "App.tsx"), "utf8"));
const appOneLine = app.replace(/\s+/g, " ");
const feedChrome = readFileSync(resolve(srcRoot, "utils/feedChrome.ts"), "utf8");
const brandPageNav = readFileSync(resolve(srcRoot, "utils/brandPageNav.ts"), "utf8");
check("T160 both sources were read", app.length > 1000 && feedChrome.length > 200, "a source is missing");

// 1. The turn scrolls to the top of the listings, via the one scroll helper.
equal("T160 the scroll target is the §T132 #feed-results wrapper", FEED_RESULTS_ID, "feed-results");
equal("T160 the target resolves through the shared scrollTarget()", scrollTarget(FEED_RESULTS_ID), "#feed-results");
equal("T160 #feed-results is rendered once, on every feed state", countOccurrences(app, 'id="feed-results"'), 1);
check("T160 the wrapper keeps its §T132 shape (tabIndex -1, no ring)",
  /id="feed-results" tabIndex=\{-1\} className="focus:outline-none"/.test(app), "wrapper shape changed");
/**
 * §T191 RE-CUTS THIS §T160 PIN. Owner, 2026-12-30: *"is it possible to scroll up first and load.
 * instead of waiting for next page to load before scrolling?"* — so the order inside the handler
 * is now **scroll, then await the sync**, which is the property this pin states. §T160's second
 * rule (a failed sync is still reported) is kept as `shouldRevealFailedTurn`, asserted below.
 */
check("T191 the turn scrolls FIRST, then awaits the sync",
  /scrollToBrandAnchor\(FEED_RESULTS_ID\);\s*const landed = await syncListingsFromBackend\(selectedBrand, \{ page: Math\.max\(0, next\), append: false \}\)/.test(app),
  "gotoFeedPage does not scroll before it awaits the sync");
check("T191 the scroll is not behind the sync's verdict any more",
  !/const landed = await syncListingsFromBackend[^;]*;[\s\S]{0,80}scrollToBrandAnchor\(FEED_RESULTS_ID\)/.test(appOneLine),
  "the scroll still waits on the sync's verdict");
check("T160 the scroll goes through scrollToBrandAnchor (the one scroll call site)",
  /scrollToBrandAnchor\(FEED_RESULTS_ID\)/.test(appOneLine), "no scrollToBrandAnchor(FEED_RESULTS_ID)");

// 2. The gate: success scrolls, failure does not.
equal("T191 a landed turn does not trigger the failure reveal", shouldRevealFailedTurn(true), false);
equal("T191 a failed turn triggers the failure reveal", shouldRevealFailedTurn(false), true);
check("T160 the sync reports landing with a rows array (return true)",
  /if \(Array\.isArray\(data\)\) \{/.test(appOneLine) && countOccurrences(app, "return true;") >= 1,
  "the sync never reports success");
/**
 * §T179 re-cut this pin, keeping its property: the failure path still **returns false** (which is
 * what §T160 gates the scroll on), but it now *reports* the failure first — `recordFeedFailure()`
 * between the `catch` and the `return`. The old 80-character window only fitted a catch that did
 * nothing else, so the window is widened and the property is unchanged.
 */
check("T160 the sync returns false on the failure path",
  /catch \(err\) \{[\s\S]{0,400}return false;/.test(appOneLine), "failure path does not return false");
check("T160 a non-array answer does not report landing",
  !/if \(!Array\.isArray\(data\)\)[^}]*return true/.test(appOneLine), "landing without rows");

// 3. Not on first paint, not on a filter change: handler only, never page state.
equal("T160 exactly one turn-scroll call site", countOccurrences(app, "scrollToBrandAnchor(FEED_RESULTS_ID)"), 1);
check("T160 no effect scrolls on feedPage state",
  !/useEffect\(\(\) => \{[\s\S]{0,120}scrollToBrandAnchor\(FEED_RESULTS_ID\)/.test(appOneLine),
  "an effect scrolls (a filter reset to page 0 would fire it)");
const handlerBody = appOneLine.slice(appOneLine.indexOf("const gotoFeedPage"),
  appOneLine.indexOf("const handleFeedPageSizeChange"));
check("T160 the scroll is wired in gotoFeedPage and nowhere else",
  handlerBody.includes("scrollToBrandAnchor(FEED_RESULTS_ID)"), "gotoFeedPage body has no scroll");
check("T160 page-size / all-time handlers do not scroll to the listings",
  !/const handleFeedPageSizeChange[\s\S]{0,900}scrollToBrandAnchor\(FEED_RESULTS_ID\)/.test(appOneLine) &&
  !/const toggleFeedAllTime[\s\S]{0,900}scrollToBrandAnchor\(FEED_RESULTS_ID\)/.test(appOneLine),
  "a non-turn handler scrolls");

// 4. Reduced motion: the shared helper, no second query.
equal("T160 reduced motion scrolls instantly (auto)", scrollBehaviour(true), "auto");
equal("T160 no preference scrolls smooth", scrollBehaviour(false), "smooth");
check("T160 App spells no second reduced-motion query",
  countOccurrences(app, "(prefers-reduced-motion") === 0 && app.includes("REDUCED_MOTION_QUERY"),
  "App.tsx spells its own media query");
check("T160 the one query spelling lives in brandPageNav",
  countOccurrences(brandPageNav, "(prefers-reduced-motion: reduce)") === 1, "query spelled twice");

// 5. The header must not float / be persistent — at any destination.
check("T160 FEED_HEADER_STICKY_CLASSES is gone from feedChrome",
  !feedChrome.includes("FEED_HEADER_STICKY_CLASSES"), "the sticky constant still exists");
check("T160 App applies no sticky header constant",
  !app.includes("FEED_HEADER_STICKY_CLASSES"), "App still applies sticky classes");
check("T160 the header class is not conditional on the destination",
  !/<header\s+className=\{`[^`]*\$\{/.test(appOneLine), "header still conditional");
const headerTag = app.slice(app.indexOf("<header"), app.indexOf("<header") + 400);
check("T160 the header is a plain block (border/backdrop only, no sticky/fixed)",
  headerTag.includes("border-b border-[#1f2430] bg-[#11141b]/90 backdrop-blur-md") && !/sticky|fixed/.test(headerTag),
  `header tag: ${headerTag.replace(/\s+/g, " ").slice(0, 200)}`);
check("T160 the stale 'Sticky App Header' comment is gone", !app.includes("Sticky App Header"), "comment claims stickiness");
check("T160 no FAB is resurrected (no reachNav / floating menu control)",
  !/reachNav|MENU_FAB|btn-menu-reach|showMenuFab|menuFabClasses|feedScrollY/.test(app), "a floating control came back");
equal("T160 #btn-app-menu remains the one menu trigger", countOccurrences(app, 'id="btn-app-menu"'), 1);
check("T160 feedChrome still owns the pager bar (the module survives its constant)",
  PAGER_BAR_CLASSES.includes("flex-nowrap"), "feedChrome lost its pager rules");

// 6. The two skip links still land once nothing is sticky.
check("T160 both skip links are present and feed-scoped",
  app.includes('href="#input-listings-search"') && app.includes('href="#feed-results"') &&
  /selectedTab === DEFAULT_DESTINATION/.test(app), "a skip link is missing or unscoped");

/**
 * §T190 — the page turn stops waiting on the COUNT before it scrolls, and §T160's two rules
 * survive the change. Owner, 2026-12-30: *"after clicking next, it takes time to load. it loads
 * the listings then goes back up to the top."*
 *
 * Measured on `main` @ 453a950 (built bundle, stub API with a 120 ms `/api/listings` and a 700 ms
 * × 3 `/api/listings/count`): rows on screen at **142 ms** at 375 px and the scroll only asked for
 * at **2,408 ms** — 2,266 ms of the `await refreshFeedWindowCount(...)` inside
 * `syncListingsFromBackend`'s success branch, which is why the page went back up *after* it had
 * already loaded. It is `void` now: the rows are the page, the counts are the pager's tail.
 *
 * **§T160's two rules, restated as tests rather than as a comment:**
 *  - *still never before the rows* — the gate is still `landed`, which is still `false` until the
 *    `setListings(mapped)` branch ran, so the scroll is still AFTER the rows;
 *  - *still never on a failed sync* — the failure paths still `return false`, asserted both here
 *    (the `catch`) and above (the `bad-status` `else`).
 */
check("T190 the window count is fired, not awaited (the scroll no longer waits on it)",
  /void refreshFeedWindowCount\(brand, allTime, platform, q, newOnly\)/.test(appOneLine) &&
    !/await refreshFeedWindowCount/.test(appOneLine), "the count request still holds the sync");
/**
 * The structural half of the same rule: **inside `gotoFeedPage` the only `await` is the
 * sync call itself** — no second await on the count can hold the scroll back, whatever order
 * it is written in. On the parent this is red twice over: the sync awaited the count, so the
 * scroll it gates could not run until that promise settled.
 */
const gotoAt = app.indexOf("const gotoFeedPage");
const gotoBody = gotoAt < 0 ? "" : app.slice(gotoAt, app.indexOf("const retryFeed", gotoAt));
check("T190 gotoFeedPage was found, so its awaits can be counted", gotoBody.length > 0);
check("T190 gotoFeedPage awaits the sync and nothing else",
  (gotoBody.match(/\bawait\b/g) || []).length === 1 &&
    /const landed = await syncListingsFromBackend\(selectedBrand, \{ page: Math\.max\(0, next\), append: false \}\)/.test(gotoBody),
  "gotoFeedPage awaits something besides the sync, so the scroll can be held back");
check("T190 gotoFeedPage does not mention the count request at all",
  !/refreshFeedWindowCount/.test(gotoBody), "the page turn names the count request");
check("T190 the rows are set, then the count is fired, in that order",
  /setListings\(prev => \{[\s\S]{0,400}setFeedPage\(page\);[\s\S]{0,400}landed = true;[\s\S]{0,900}void refreshFeedWindowCount\(/.test(app),
  "landed is not reported before the count request is issued");
check("T191 §T160 rule 1 is reversed deliberately: the scroll is issued on the press",
  /const gotoFeedPage = async \(next: number\) => \{[\s\S]{0,2000}scrollToBrandAnchor\(FEED_RESULTS_ID\);\s*const landed = await syncListingsFromBackend/.test(app) &&
    /let landed = false;/.test(appOneLine),
  "gotoFeedPage no longer scrolls before the sync, or the landing flag moved");
check("T191 §T160 rule 2 is kept as a verdict: a failed turn reveals where the reader is",
  /if \(shouldRevealFailedTurn\(landed\)\) revealTurnFailure\(\);/.test(appOneLine) &&
    /const revealTurnFailure = useCallback\(\(\) => \{[\s\S]{0,200}scrollToBrandAnchor\(FEED_VIEW_ID\);/.test(app) &&
    /cause: "bad-status", status: res\.status \}\)\);[\s\S]{0,80}return false;/.test(appOneLine) &&
    shouldRevealFailedTurn(false) === true,
  "a failed turn now says nothing, or the reveal names the wrong anchor");
check("T191 the reveal target is the feed panel, not the listings wrapper",
  FEED_VIEW_ID === "unified-feed-view" && /id="unified-feed-view"/.test(app) &&
    String(FEED_VIEW_ID) !== String(FEED_RESULTS_ID),
  "the failure reveal does not point at the panel the strip mounts in");

/**
 * §T190 — the three cards are memoised, which is only worth anything because `App` now hands them
 * ONE identity per handler (`handleToggleSeen` / `handleToggleWatchlist` / `handleOpenDetail` are
 * `useCallback`s reading current state through `latestStateRef`). Measured on `main` @ 453a950:
 * no `React.memo` anywhere in `src/`, and three inline `onOpenDetail={(it) => …}` closures built
 * per card per render.
 */
const cardSources = [
  ["ListingCard", "components/ListingCard.tsx"],
  ["ListingCompactCard", "components/ListingCompactCard.tsx"],
  ["ListingRow", "components/ListingRow.tsx"],
] as const;
for (const [name, rel] of cardSources) {
  const src = readFileSync(resolve(srcRoot, rel), "utf8");
  check(`T190 ${name} is wrapped in React.memo`,
    new RegExp(`export const ${name}: React\\.FC<[^>]+> = React\\.memo\\(`).test(src) && src.includes("});"),
    `${rel} is not memoised`);
}
check("T190 the three card sections carry no per-card inline onOpenDetail closure",
  countOccurrences(app, "onOpenDetail={(it) =>") === 0 &&
    countOccurrences(app, "onOpenDetail={handleOpenDetail}") === 3,
  "an inline onOpenDetail closure would defeat the memo on every render");
check("T190 the three card handlers keep one identity across renders",
  /const handleOpenDetail = useCallback\(\(it: ListingItem\) => \{[\s\S]{0,300}\}, \[\]\);/.test(app) &&
    /const handleToggleSeen = useCallback\(\(id: string, e\?: React\.MouseEvent\) => \{[^]{0,4000}\}, \[\]\);/.test(app) &&
    /const handleToggleWatchlist = useCallback\(\(id: string\) => \{[\s\S]{0,2000}\}, \[\]\);/.test(app),
  "a card handler still changes identity on every render");
check("T190 the stable handlers read current state through one ref, never a stale closure",
  countOccurrences(app, "latestStateRef.current") >= 3 && /latestStateRef\.current = \{/.test(app),
  "the memoised callbacks capture a stale list or seen set");

if (failures.length > 0) {
  console.error(`\nfeedPageTurn: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((f) => console.error(`  - ${f}`));
  throw new Error(`${failures.length} feedPageTurn assertion(s) failed`);
}
console.log(`feedPageTurn: ${checks} checks passed`);

