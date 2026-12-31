/**
 * Offline assertions for the five feed chrome fixes (TASKS.md §T157).
 *
 * Same shape as `phoneDensity.test.ts` / `footerPager.test.ts` — pure data plus reads of the
 * JSX files, no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/feedChrome.test.ts
 *
 * ## The owner's words (verbatim, 2026-12-14)
 *
 * > "can we maek the expandable search take the full page width for desktop, (mobile is good)?"
 * > "move the 'mark all' to the rightmost item in the  same pill frame as the page chooser."
 * > "in mobile call it x/y instead of page x of y."
 * > "Remove unified listings feed title, but leave the other page titels alone."
 * > "i don't want any horizontal scroll bars, i'd rather it wrap"
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compactPagerLabel, searchPagerLabel } from "./feedSearch";
import {
  PAGER_BAR_CLASSES,
  PAGER_PLATFORM_STRIP_CLASSES,
  PAGER_PLATFORM_STRIP_MIN_VIEWPORT_PX,
  showFooterPagerMarkAll,
  showPagerPageSizeSelect,
  showPagerPlatformStrip,
  showTopPagerMarkAll,
} from "./feedChrome";
import { DEFAULT_DESTINATION, DESTINATIONS, titleFor } from "./navigation";
import { PLATFORM_PILL_ROW_CLASSES } from "./platformSelect";
import {
  SEARCH_SLOT_CLASSES,
  TOOLBAR_GROUPS,
  TOOLBAR_ROOT_CLASSES,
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
const stripComments = (source: string): string =>
  source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, blankKeepingNewlines)
    .replace(/\/\*[\s\S]*?\*\//g, blankKeepingNewlines)
    .replace(/^[ \t]*\/\/.*$/gm, "");

const readSource = (rel: string): string =>
  stripComments(readFileSync(resolve(srcRoot, rel), "utf8"));

const filterBar = readSource("components/FilterBar.tsx");
const scanBanner = readSource("components/ScanBanner.tsx");
const notifierHealthBanner = readSource("components/NotifierHealthBanner.tsx");
const fxRateFallbackBanner = readSource("components/FxRateFallbackBanner.tsx");
const app = readSource("App.tsx");
const filterBarOneLine = filterBar.replace(/\s+/g, " ");
const appOneLine = app.replace(/\s+/g, " ");
const countOccurrences = (source: string, needle: string): number =>
  source.split(needle).length - 1;

check("§T157 FilterBar.tsx was read", filterBar.length > 1000, "components/FilterBar.tsx missing");
check("§T157 App.tsx was read", app.length > 1000, "App.tsx missing");

// T164: reclaim vertical feed chrome without shrinking interactive controls or changing
// horizontal gutters. Other destinations keep their existing page/header spacing.
check(
  "T164 the feed header keeps hit areas but uses a shorter minimum height",
  /selectedTab === DEFAULT_DESTINATION \? "min-h-14 md:min-h-16" : "min-h-16 md:min-h-20"/.test(app),
  "the feed header still reserves its previous 64/80px minimum"
);
check(
  "T164 the feed main uses less vertical padding while other pages keep theirs",
  /selectedTab === DEFAULT_DESTINATION \? "py-1 sm:py-2" : "py-2 sm:py-4"/.test(app),
  "feed top/bottom padding was not reduced independently"
);
equal(
  "T164 FilterBar uses compact vertical rhythm at both widths",
  TOOLBAR_ROOT_CLASSES,
  "space-y-1 sm:space-y-2 mb-2 sm:mb-3"
);
check(
  "T164 the toolbar platform and filter rows use tighter top margins",
  countOccurrences(filterBar, "mt-1 sm:mt-2") === 2,
  `found ${countOccurrences(filterBar, "mt-1 sm:mt-2")} compact row margins`
);
check(
  "T164 scan status strips and banners use less vertical space",
  scanBanner.includes('<div className="mb-2">') &&
    countOccurrences(scanBanner, "mt-2 pt-2 border-t") === 4,
  "ScanBanner retains its former margins or strip padding"
);
check(
  "T164 status banners keep horizontal gutters but reduce vertical padding and separation",
  notifierHealthBanner.includes("mb-2 px-3 py-1.5") &&
    fxRateFallbackBanner.includes("mb-2 px-3 py-1.5"),
  "a banner kept its larger vertical spacing or changed horizontal padding"
);
check(
  "T164 top pager and window-gap notice are more compact",
  /<FeedPager id="feed-pager" className="mb-2"/.test(app) &&
    /className="mb-2 px-3 py-1.5 rounded-xl bg-amber-950\/40/.test(app),
  "the pager margin or notice padding was not reduced"
);

// 1. §T157 follow-up: desktop search fills its space IN THE SAME ROW (never its own row)
//    and collapses back to the magnifier when focus leaves an empty box.

check(
  "§T157 the search row stays a single desktop row (no `lg:flex-wrap`)",
  !/\blg:flex-wrap\b/.test(TOOLBAR_SEARCH_ROW_CLASSES) &&
    /\bflex-col\b/.test(TOOLBAR_SEARCH_ROW_CLASSES) &&
    /\blg:flex-row\b/.test(TOOLBAR_SEARCH_ROW_CLASSES),
  TOOLBAR_SEARCH_ROW_CLASSES
);
check(
  "§T157 the search row sets no horizontal scroller",
  !/overflow-x|scrollbar-thin/.test(TOOLBAR_SEARCH_ROW_CLASSES),
  TOOLBAR_SEARCH_ROW_CLASSES
);
// §T174 re-cut both needles, properties intact: the open box is still `flex-1` sharing the row and
// still has no own-row width classes (the classes are now one constant, `SEARCH_SLOT_CLASSES`, so the
// assertion reads the constant instead of a literal); and an empty box still collapses on blur while
// a term still keeps it open — the term is now handed to the state machine rather than branched on
// here, which is what lets a term click away from settle IN the row instead of floating (§T174).
check(
  "§T157/§T174 the open search slot is `flex-1` — shares the row, no own-row width classes",
  filterBarOneLine.includes("const searchControl = searchOpen ? ( <div className={SEARCH_SLOT_CLASSES}") &&
    /\bflex-1\b/.test(SEARCH_SLOT_CLASSES) &&
    !/lg:w-full|lg:basis-full/.test(filterBar),
  "the open search div still claims its own desktop row"
);
check(
  "§T157/§T174 the empty search collapses on blur (focus leaves the slot); a term stays open",
  /onBlur=\{\(event\) => \{[\s\S]{0,300}kind: 'blur'[\s\S]{0,300}term: searchTerm/.test(filterBar) &&
    /const searchOpen = searchSlotMounted\(searchState\)/.test(filterBar),
  "the open search box never returns to the magnifier on blur"
);
equal(
  "§T157 #input-listings-search is still a single mount",
  countOccurrences(filterBar, 'id="input-listings-search"'),
  1
);
check(
  "§T157 the collapsed magnifier (#btn-search-expand) is untouched",
  /id=\{PHONE_SEARCH_EXPAND_ID\}/.test(filterBar),
  "the expand button lost its id"
);

// 2. §T157 follow-up: Mark-all sits in the UPPER pager frame (desktop, right of per-platform
//    listings) AND the footer frame; the toolbar copy stays gone; pager frame always one row.

equal(
  "§T157 FilterBar renders no MarkAllSeenButton",
  countOccurrences(filterBar, "<MarkAllSeenButton"),
  0
);
check(
  "§T157 the toolbar no longer renders the historical Mark-all id",
  !/id="btn-mark-all-seen"/.test(filterBar),
  "btn-mark-all-seen is still rendered in FilterBar.tsx"
);
equal(
  "§T157 App renders MarkAllSeenButton in the two pager frames (top + footer)",
  countOccurrences(app, "<MarkAllSeenButton"),
  2
);
check(
  "§T157 both pager ids exist (top historical `btn-mark-all-seen`, footer unchanged)",
  app.includes('id="btn-mark-all-seen"') &&
    app.includes('id="btn-mark-all-seen-footer"'),
  "one of the two pager Mark-all ids is missing"
);
const feedPagerAt = app.indexOf("function FeedPager(");
const topSeenAt = app.indexOf("function TopSeenSlot(");
const footerSeenAt = app.indexOf("function FooterSeenSlot(");
check(
  "§T157 TopSeenSlot and FooterSeenSlot follow FeedPager",
  feedPagerAt > 0 && topSeenAt > feedPagerAt && footerSeenAt > topSeenAt,
  JSON.stringify({ feedPagerAt, topSeenAt, footerSeenAt })
);
check(
  "§T157 TopSeenSlot is top-bar-only on BOTH widths (mobile included)",
  /showTopPagerMarkAll\(barId\)/.test(app),
  "TopSeenSlot lost its top-bar guard"
);
check(
  "§T161 FooterSeenSlot keeps its bottom-bar guard (both widths since T161)",
  /showFooterPagerMarkAll\(barId, compactOnly\)/.test(app),
  "the bottom-bar guard is gone"
);
check(
  "§T157 top pager Mark-all renders on mobile (no compactOnly guard)",
  showTopPagerMarkAll("feed-pager") === true &&
    showTopPagerMarkAll("feed-pager-bottom") === false &&
    !/<TopSeenSlot[^>]*compactOnly/.test(app),
  "TopSeenSlot still hides on compactOnly"
);
check(
  "§T161 footer Mark-all renders at every width (the owner: one on top and one at footer)",
  showFooterPagerMarkAll("feed-pager-bottom", true) === true &&
    showFooterPagerMarkAll("feed-pager-bottom", false) === true &&
    showFooterPagerMarkAll("feed-pager", false) === false &&
    showFooterPagerMarkAll("feed-pager", true) === false,
  "footer Mark-all guard is wrong"
);
check(
  "§T161 the top copy is untouched (one on top, one at footer -- never a second top copy)",
  showTopPagerMarkAll("feed-pager") === true && showTopPagerMarkAll("feed-pager-bottom") === false,
  "top Mark-all guard is wrong"
);
{
  // Desktop places the rows-per-page select immediately after `Next › |` in BOTH pager bars
  // (top claims `id="select-feed-page-size"`, footer omits `id` so the live DOM never holds
  // duplicate ids), while mobile chrome keeps its single select inside FilterBar's `Display` sheet.
  const pagerBody = app.slice(feedPagerAt, topSeenAt > feedPagerAt ? topSeenAt : undefined);
  check(
    "showPagerPageSizeSelect shows in a wide `display` row and hides when that row is compact (§T172)",
    showPagerPageSizeSelect(false) === true && showPagerPageSizeSelect(true) === false,
    "showPagerPageSizeSelect should return !pageSizeInSheet"
  );
  equal(
    "FilterBar and App each carry one select-feed-page-size literal in mutually exclusive width branches",
    [
      countOccurrences(filterBar, 'id="select-feed-page-size"'),
      countOccurrences(app, '"select-feed-page-size"'),
    ],
    [1, 1]
  );
  check(
    "Top desktop FeedPager claims select-feed-page-size while bottom omits id to avoid duplicate DOM ids",
    /id=\{id === "feed-pager" \? "select-feed-page-size" : undefined\}/.test(pagerBody),
    "FeedPager does not scope select-feed-page-size to the top bar"
  );
  const nextBtnAt = pagerBody.indexOf("Next ›");
  const pipeAt = pagerBody.indexOf('<span className="text-slate-500">|</span>', nextBtnAt);
  const pagerSelectAt = pagerBody.indexOf("showPagerPageSizeSelect(pageSizeInSheet)", pipeAt);
  const stripGuardAt = pagerBody.indexOf("showPlatformStrip && (", pipeAt);
  const condensedGuardAt = pagerBody.indexOf('!compactOnly && id === "feed-pager-bottom"', pipeAt);
  check(
    "Desktop FeedPager renders the rows-per-page <select> immediately after `Next › |` and before stats/Mark-all",
    nextBtnAt > 0 &&
      pipeAt > nextBtnAt &&
      pagerSelectAt > pipeAt &&
      /<select\b/.test(pagerBody.slice(pagerSelectAt, stripGuardAt > pagerSelectAt ? stripGuardAt : undefined)) &&
      pagerSelectAt < stripGuardAt &&
      pagerSelectAt < condensedGuardAt,
    JSON.stringify({ nextBtnAt, pipeAt, pagerSelectAt, stripGuardAt, condensedGuardAt })
  );
  check(
    "§T172 the compact `display` row keeps pageSizeControl inside the Display sheet, beside viewModeControl",
    (() => {
      const sheetAt = filterBar.indexOf("{chromeRows.display && viewModeControl}");
      const sheetEnd = filterBar.indexOf("{chromeRows.showing && (", sheetAt);
      return (
        sheetAt > 0 &&
        sheetEnd > sheetAt &&
        filterBar.slice(sheetAt, sheetEnd).includes("{chromeRows.display && pageSizeControl}")
      );
    })(),
    "pageSizeControl is not mounted beside viewModeControl in the Display sheet"
  );
  check(
    "§T172 FilterBar mounts pageSizeControl exactly once, behind the display row's own key",
    !filterBar.includes("{!compactOnly && pageSizeControl}") &&
      countOccurrences(filterBar, "{chromeRows.display && pageSizeControl}") === 1 &&
      countOccurrences(filterBar, "{pageSizeControl}") === 0,
    "FilterBar mounts pageSizeControl twice, or unguarded"
  );
  check(
    "Both width branches call handleFeedPageSizeChange and pageSizeOptions(pageSize, pageSizeViewportWidth)",
    /onChange=\{\(e\) => onPageSizeChange\(Number\(e\.target\.value\)\)\}/.test(filterBar) &&
      /onChange=\{\(e\) => onPageSizeChange\(Number\(e\.target\.value\)\)\}/.test(pagerBody) &&
      /onPageSizeChange=\{handleFeedPageSizeChange\}/.test(app) &&
      /pageSizeOptions\(pageSize, pageSizeViewportWidth\)/.test(filterBar) &&
      /pageSizeOptions\(pageSize, pageSizeViewportWidth\)/.test(pagerBody) &&
      /pageSizeViewportWidth=\{windowWidth\}/.test(app),
    "page-size handler or pageSizeOptions wiring drifted between FilterBar and FeedPager"
  );
  check(
    "Both width branches keep aria-label='Rows per page' and '{size} / page' option wording",
    countOccurrences(filterBar, 'aria-label="Rows per page"') === 1 &&
      countOccurrences(pagerBody, 'aria-label="Rows per page"') === 1 &&
      filterBar.includes("{size.toLocaleString()} / page") &&
      pagerBody.includes("{size.toLocaleString()} / page"),
    "a Rows-per-page select lost its aria-label or option wording"
  );
}
check(
  "§T157 the top slot is in the trailing ml-auto group, AFTER the per-platform strip",
  /className="ml-auto flex flex-nowrap items-center gap-x-2"/.test(app) &&
    app.indexOf("<TopSeenSlot") > app.indexOf('className="ml-auto flex flex-nowrap items-center gap-x-2"') &&
    app.indexOf("showPlatformStrip && (") < app.indexOf("<TopSeenSlot"),
  "the top Mark-all slot is not to the right of the per-platform listings"
);
check(
  "§T157 the pager bar is one row (flex-nowrap, no flex-wrap / gap-y) and the strip is one row",
  /\bflex-nowrap\b/.test(PAGER_BAR_CLASSES) &&
    !/\bflex-wrap\b/.test(PAGER_BAR_CLASSES) &&
    !/gap-y-/.test(PAGER_BAR_CLASSES) &&
    /\bflex-nowrap\b/.test(PAGER_PLATFORM_STRIP_CLASSES),
  JSON.stringify({ PAGER_BAR_CLASSES, PAGER_PLATFORM_STRIP_CLASSES })
);
check(
  "§T157 FeedPager uses PAGER_BAR_CLASSES and the showPlatformStrip guard",
  app.includes("${PAGER_BAR_CLASSES} ${className}") &&
    /showPlatformStrip && \(/.test(app) &&
    /const showPlatformStrip =\s*id === "feed-pager" && showPagerPlatformStrip\(pageSizeViewportWidth, compactOnly\)/.test(app),
  "FeedPager does not use the one-row bar / strip guard"
);
check(
  "§T157 the platform strip is hidden on phones and below the measured threshold",
  showPagerPlatformStrip(375, true) === false &&
    showPagerPlatformStrip(PAGER_PLATFORM_STRIP_MIN_VIEWPORT_PX - 1, false) === false &&
    showPagerPlatformStrip(PAGER_PLATFORM_STRIP_MIN_VIEWPORT_PX, false) === true &&
    showPagerPlatformStrip(PAGER_PLATFORM_STRIP_MIN_VIEWPORT_PX, true) === false &&
    showPagerPlatformStrip(Number.NaN, false) === false &&
    PAGER_PLATFORM_STRIP_MIN_VIEWPORT_PX > 1280 &&
    PAGER_PLATFORM_STRIP_MIN_VIEWPORT_PX <= 1440,
  String(PAGER_PLATFORM_STRIP_MIN_VIEWPORT_PX)
);
equal(
  "§T157 the toolbar's group list no longer includes the action",
  [...TOOLBAR_GROUPS],
  ["chips", "dropdowns"]
);

// 3. The phone's pager label is `x/y`; desktop keeps `Page x of y`

equal(
  "§T157 compact label: 100,578 rows at 600/page is 1/168",
  compactPagerLabel({ total: 100578, pageSize: 600 }, 1),
  "1/168"
);
equal(
  "§T157 compact label: page 2 of 2",
  compactPagerLabel({ total: 1200, pageSize: 600 }, 2),
  "2/2"
);
equal(
  "§T157 compact label: an unanswered count prints the page alone (never `1/`)",
  compactPagerLabel({ total: null, pageSize: 600 }, 1),
  "1"
);
check(
  "§T157 compact label: the unknown-total form has no dangling slash",
  !compactPagerLabel({ total: null, pageSize: 600 }, 1).includes("/"),
  compactPagerLabel({ total: null, pageSize: 600 }, 1)
);
equal(
  "§T157 compact label: zero matches is 1/1, not 1/0",
  compactPagerLabel({ total: 0, pageSize: 600 }, 1),
  "1/1"
);
equal(
  "§T157 compact label: zero page size cannot divide by zero",
  compactPagerLabel({ total: 10, pageSize: 0 }, 1),
  "1/1"
);
equal(
  "§T157 desktop label unchanged: Page 1 of 168",
  searchPagerLabel({ total: 100578, pageSize: 600 }, 1),
  "Page 1 of 168"
);
check(
  "§T157 App uses compactPagerLabel only when compactOnly, else searchPagerLabel",
  appOneLine.includes(
    "compactOnly ? compactPagerLabel({ total: windowTotal, pageSize }, page + 1) : searchPagerLabel({ total: windowTotal, pageSize }, page + 1)"
  ),
  "the pager label is not width-switched through compactOnly"
);
check(
  "§T157 the page label's tooltip still receives the full sentence at both widths",
  /pagerCountTitle\( {0,2}loadedCount, {0,2}windowTotal, {0,2}searchPagerLabel\(\{ total: windowTotal, pageSize \}, page \+ 1\)/.test(
    appOneLine
  ),
  "the tooltip lost its full Page N of M sentence"
);
check(
  "§T157 the pager label id stays (`${id}-page`)",
  app.includes("id={`${id}-page`}"),
  "the pager label id changed"
);

// 4. The feed shows no view title; every other destination keeps its own

equal(
  "§T157 exactly one #header-view-title element exists in the source (guarded)",
  (appOneLine.match(/<span id="header-view-title"/g) ?? []).length,
  1
);
check(
  "§T157 #header-view-title is omitted on the feed destination",
  /selectedTab !== DEFAULT_DESTINATION && \( <span id="header-view-title"/.test(appOneLine),
  "the header title is not guarded by `selectedTab !== DEFAULT_DESTINATION`"
);
check(
  "§T157 the guarded span still renders titleFor(selectedTab)",
  /titleFor\(selectedTab\)/.test(app) &&
    appOneLine.includes(
      'id="header-view-title" className="text-xs font-semibold text-slate-200 truncate shrink-0 md:max-w-none" data-testid="header-view-title" > {titleFor(selectedTab)} </span>'
    ),
  "the non-feed title span lost its label or testid"
);
check(
  "§T157 every non-feed destination still has a non-empty title",
  DESTINATIONS.filter((d) => d.id !== DEFAULT_DESTINATION).every(
    (d) => titleFor(d.id).trim().length > 0
  ),
  "a destination has no title to render"
);
equal(
  "§T157 the navigation label for the feed is unchanged",
  titleFor(DEFAULT_DESTINATION),
  "Unified Listings Feed"
);
equal("§T157 the feed is still the default destination", DEFAULT_DESTINATION, "feed");
check(
  "§T160 the feed header is a plain block (no sticky classes, no destination conditional)",
  !app.includes("FEED_HEADER_STICKY") && app.includes('<header className="border-b border-[#1f2430]'),
  "the feed header is still sticky"
);
check(
  "§T157 the floating bottom-right menu FAB and its scroll listener are gone",
  !/MENU_FAB|btn-menu-reach|showMenuFab|menuFabClasses|feedScrollY/.test(app),
  "the floating menu FAB or its scroll listener is still in App.tsx"
);
equal(
  "§T157 the header's single #btn-app-menu remains the one menu trigger",
  countOccurrences(app, 'id="btn-app-menu"'),
  1
);

// 5. No horizontal scroll bars — the platform row wraps

equal(
  "§T157 the platform pill row is the wrapped constant",
  PLATFORM_PILL_ROW_CLASSES,
  "flex items-center gap-1.5 flex-wrap pb-1"
);
check(
  "§T157 the platform pill row contains flex-wrap",
  /\bflex-wrap\b/.test(PLATFORM_PILL_ROW_CLASSES),
  PLATFORM_PILL_ROW_CLASSES
);
check(
  "§T157 the platform pill row has no overflow-x-auto",
  !PLATFORM_PILL_ROW_CLASSES.includes("overflow-x-auto"),
  PLATFORM_PILL_ROW_CLASSES
);
check(
  "§T157 the platform pill row has no overflow-x-scroll",
  !/overflow-x-scroll/.test(PLATFORM_PILL_ROW_CLASSES),
  PLATFORM_PILL_ROW_CLASSES
);
check(
  "§T157 the platform pill row has no scrollbar-thin",
  !PLATFORM_PILL_ROW_CLASSES.includes("scrollbar-thin"),
  PLATFORM_PILL_ROW_CLASSES
);
check(
  "§T157 the feed toolbar carries no horizontal scroller",
  !/overflow-x-auto|overflow-x-scroll|scrollbar-thin/.test(filterBar),
  "FilterBar still has an overflow-x-auto / scrollbar-thin class"
);
check(
  "§T157 App carries no horizontal scroller on the feed",
  !/overflow-x-auto|overflow-x-scroll|scrollbar-thin/.test(app),
  "App.tsx still has an overflow-x-auto / scrollbar-thin class"
);

// 6. §T157 follow-up — granular checks for each changed rule

check("§T157 search row carries min-w-0", /\bmin-w-0\b/.test(TOOLBAR_SEARCH_ROW_CLASSES), TOOLBAR_SEARCH_ROW_CLASSES);
check("§T157 search row keeps justify-between", /\bjustify-between\b/.test(TOOLBAR_SEARCH_ROW_CLASSES), TOOLBAR_SEARCH_ROW_CLASSES);
check("§T157 search row keeps gap-2 / sm:gap-3", /\bgap-2\b/.test(TOOLBAR_SEARCH_ROW_CLASSES) && /\bsm:gap-3\b/.test(TOOLBAR_SEARCH_ROW_CLASSES), TOOLBAR_SEARCH_ROW_CLASSES);
check("§T157 the open search slot wires onBlur", /onBlur=\{\(event\) => \{/.test(filterBar), "no onBlur on the open search slot");
check("§T157 the blur guard checks focus moving outside the slot", /event\.currentTarget\.contains\(next\)/.test(filterBar), "no relatedTarget containment check");
check("§T157 FilterBar has no lg:w-full search class", !/\blg:w-full\b/.test(filterBar), "lg:w-full remains in FilterBar");
check("§T157 FilterBar has no lg:basis-full search class", !/\blg:basis-full\b/.test(filterBar), "lg:basis-full remains in FilterBar");
check("§T157 App top Mark-all id exists", app.includes('id="btn-mark-all-seen"'), "btn-mark-all-seen missing from App");
check("§T157 App footer Mark-all id exists", app.includes('id="btn-mark-all-seen-footer"'), "btn-mark-all-seen-footer missing from App");
check("§T157 TopSeenSlot guards feed-pager on both widths", /showTopPagerMarkAll\(barId\)/.test(app), "TopSeenSlot guard missing");
check("§T157 TopSeenSlot renders the historical id", /id="btn-mark-all-seen"/.test(app), "TopSeenSlot id missing");
check("§T157 FooterSeenSlot renders the footer id", /id="btn-mark-all-seen-footer"/.test(app), "FooterSeenSlot id missing");
check("§T157 PAGER_BAR_CLASSES is flex-nowrap", /\bflex-nowrap\b/.test(PAGER_BAR_CLASSES), PAGER_BAR_CLASSES);
check("§T157 PAGER_BAR_CLASSES is not flex-wrap", !/\bflex-wrap\b/.test(PAGER_BAR_CLASSES), PAGER_BAR_CLASSES);
check("§T157 PAGER_BAR_CLASSES has no gap-y", !/\bgap-y-/.test(PAGER_BAR_CLASSES), PAGER_BAR_CLASSES);
check("§T157 PAGER_BAR_CLASSES carries min-w-0", /\bmin-w-0\b/.test(PAGER_BAR_CLASSES), PAGER_BAR_CLASSES);
check("§T157 PAGER_BAR_CLASSES has no overflow-x", !/overflow-x/.test(PAGER_BAR_CLASSES), PAGER_BAR_CLASSES);
check("§T157 PAGER_PLATFORM_STRIP_CLASSES is flex-nowrap", /\bflex-nowrap\b/.test(PAGER_PLATFORM_STRIP_CLASSES), PAGER_PLATFORM_STRIP_CLASSES);
check("§T157 PAGER_PLATFORM_STRIP_CLASSES is not flex-wrap", !/\bflex-wrap\b/.test(PAGER_PLATFORM_STRIP_CLASSES), PAGER_PLATFORM_STRIP_CLASSES);
check("§T157 PAGER_PLATFORM_STRIP_CLASSES has gap-1", /\bgap-1\b/.test(PAGER_PLATFORM_STRIP_CLASSES), PAGER_PLATFORM_STRIP_CLASSES);
check("§T157 PAGER_PLATFORM_STRIP_CLASSES carries min-w-0", /\bmin-w-0\b/.test(PAGER_PLATFORM_STRIP_CLASSES), PAGER_PLATFORM_STRIP_CLASSES);
check("§T157 strip hidden on a 375 phone", showPagerPlatformStrip(375, true) === false, "strip shown on phone");
check("§T157 strip hidden at 640 desktop", showPagerPlatformStrip(640, false) === false, "strip shown at 640");
check("§T157 strip hidden just below threshold", showPagerPlatformStrip(PAGER_PLATFORM_STRIP_MIN_VIEWPORT_PX - 1, false) === false, "strip shown below threshold");
check("§T157 strip shown at threshold", showPagerPlatformStrip(PAGER_PLATFORM_STRIP_MIN_VIEWPORT_PX, false) === true, "strip hidden at threshold");
check("§T157 strip shown at 1440 desktop", showPagerPlatformStrip(1440, false) === true, "strip hidden at 1440");
check("§T157 strip hidden by compactOnly even at threshold", showPagerPlatformStrip(PAGER_PLATFORM_STRIP_MIN_VIEWPORT_PX, true) === false, "compactOnly ignored");
check("§T157 strip hidden for NaN", showPagerPlatformStrip(Number.NaN, false) === false, "NaN shown");
check("§T157 strip hidden for Infinity", showPagerPlatformStrip(Number.POSITIVE_INFINITY, false) === false, "Infinity shown");
check("§T157 strip threshold is an integer above 1280", Number.isInteger(PAGER_PLATFORM_STRIP_MIN_VIEWPORT_PX) && PAGER_PLATFORM_STRIP_MIN_VIEWPORT_PX > 1280, String(PAGER_PLATFORM_STRIP_MIN_VIEWPORT_PX));
check("§T157 strip threshold is at most 1440", PAGER_PLATFORM_STRIP_MIN_VIEWPORT_PX <= 1440, String(PAGER_PLATFORM_STRIP_MIN_VIEWPORT_PX));
check("§T157 App applies PAGER_PLATFORM_STRIP_CLASSES", /\{PAGER_PLATFORM_STRIP_CLASSES\}/.test(app), "strip classes missing");
check("§T160 no sticky header constant in feedChrome", !readFileSync(resolve(srcRoot, "utils/feedChrome.ts"), "utf8").includes("sticky top-0 z-30"), "sticky constant remains");
check("§T160 App applies no sticky header", !app.includes("FEED_HEADER_STICKY"), "sticky header remains");
check("§T157 App has no MENU_FAB_ID reference", !/MENU_FAB_ID/.test(app), "MENU_FAB_ID still in App");
check("§T157 App has no showMenuFab reference", !/showMenuFab/.test(app), "showMenuFab still in App");
check("§T157 App has no feedScrollY state", !/feedScrollY/.test(app), "feedScrollY still in App");
check("§T157 App has no btn-menu-reach literal", !/btn-menu-reach/.test(app), "btn-menu-reach still in App");
check("§T157 App has no menuFabClasses reference", !/menuFabClasses/.test(app), "menuFabClasses still in App");
check("§T157 only one menu trigger remains (#btn-app-menu)", countOccurrences(app, 'id="btn-app-menu"') === 1, "menu trigger count changed");

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\nfeedChrome: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} feedChrome assertion(s) failed`);
}

console.log(`feedChrome: ${checks} checks passed`);
