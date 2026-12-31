/**
 * Offline assertions for the two numbers a browser decides at first load (TASKS.md §T143).
 *
 * Same shape as `columns.test.ts` / `reachNav.test.ts` — pure data in, pure data out, no DOM,
 * no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/pageSize.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * **The failing-first proof.** Neither `src/utils/pageSize.ts` nor `src/utils/compactOnly.ts`
 * exists on the parent (`git cat-file -e 2e7503f:src/utils/pageSize.ts` fails), so on the parent
 * this file cannot be imported at all — the red state. Mounting the new files onto the parent
 * image leaves the pure half green and the source-read half red, because the parent's `App.tsx`
 * still spells `[600, 1200, 2000]` and `DEFAULT_FEED_PAGE_SIZE = 600`, and the parent's
 * `FilterBar.tsx` carries no `disabled` path on the grid/list buttons.
 *
 * **What it can and cannot see.** The image has no DOM harness, so "the grid button is not
 * pressable at 375 px" is asserted as (a) the pure rule (`isCompactOnlyViewport`,
 * `effectiveViewMode`) and (b) source reads of the two components that apply it — the technique
 * `columns.test.ts` and `navigation.test.ts` already use. The measured button state and the
 * `limit=` on the wire are probed in a real browser and recorded in the card's Evidence table;
 * a suite that claimed to prove them would be lying about its own reach.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PHONE_MAX_WIDTH } from "./columns";
import {
  COMPACT_ONLY_TITLE,
  effectiveViewMode,
  isCompactOnlyViewport,
} from "./compactOnly";
import {
  DESKTOP_DEFAULT_PAGE_SIZE,
  FEED_PAGE_SIZES,
  MAX_FEED_PAGE_SIZE,
  PHONE_DEFAULT_PAGE_SIZE,
  defaultPageSize,
  isLegalPageSize,
  pageSizeOptions,
  readStoredPageSize,
} from "./pageSize";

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
// 1. The phone/desktop default — the brief's four readings, and both edges
// ---------------------------------------------------------------------------

equal("a 375 px phone starts at 200 rows", defaultPageSize(375), 200);
equal("639 px is still a phone", defaultPageSize(639), 200);
equal("640 px is a desktop -- exactly the boundary", defaultPageSize(640), 600);
equal("1280 px starts at 600 rows", defaultPageSize(1280), 600);
equal("the phone default is the exported constant", defaultPageSize(375), PHONE_DEFAULT_PAGE_SIZE);
equal("the desktop default is the exported constant", defaultPageSize(1280), DESKTOP_DEFAULT_PAGE_SIZE);
equal(
  "200 is not 600 -- the two branches really differ",
  // Widened on purpose: the two constants are literal types (`200` / `600`), so a direct `===`
  // is a `TS2367` "no overlap" error rather than a runtime check.
  (PHONE_DEFAULT_PAGE_SIZE as number) === (DESKTOP_DEFAULT_PAGE_SIZE as number),
  false
);

// One seam, one breakpoint: the phone width is the one `columns.ts` already owns (§T140),
// never a second 640 written out here.
equal(
  "the boundary is PHONE_MAX_WIDTH, not a second breakpoint",
  defaultPageSize(PHONE_MAX_WIDTH),
  DESKTOP_DEFAULT_PAGE_SIZE
);
equal(
  "one pixel below it is still a phone",
  defaultPageSize(PHONE_MAX_WIDTH - 1),
  PHONE_DEFAULT_PAGE_SIZE
);

// A `useState` initialiser relies on it giving the same answer twice.
equal("defaultPageSize is pure -- same input, same answer", defaultPageSize(375), defaultPageSize(375));

// ---------------------------------------------------------------------------
// 2. The offered sizes — T143 ADDED 100 / 200 / 400; T151 restores 1200 / 2000 on desktop
// ---------------------------------------------------------------------------

equal("all six sizes are offered", Array.from(FEED_PAGE_SIZES), [100, 200, 400, 600, 1200, 2000]);
equal(
  "every size the brief names is present",
  [100, 200, 400, 600, 1200, 2000].every((size) => (FEED_PAGE_SIZES as readonly number[]).includes(size)),
  true
);
equal(
  "the desktop default is still one of the options",
  (FEED_PAGE_SIZES as readonly number[]).includes(DESKTOP_DEFAULT_PAGE_SIZE),
  true
);
equal(
  "the phone default is one of the options",
  (FEED_PAGE_SIZES as readonly number[]).includes(PHONE_DEFAULT_PAGE_SIZE),
  true
);
equal(
  "the list is strictly ascending",
  FEED_PAGE_SIZES.every((size, index) => index === 0 || size > FEED_PAGE_SIZES[index - 1]),
  true
);
equal(
  "every offered size is inside the API's own limit",
  FEED_PAGE_SIZES.every((size) => size >= 1 && size <= MAX_FEED_PAGE_SIZE),
  true
);
// The backend clamps rather than rejects -- `python_app/app.py` does
// `limit=max(1, min(int(limit), MAX_FEED_LIMIT))` -- so nothing in this card needs an API
// change, and the mirror of that constant is 2000.
equal("MAX_FEED_PAGE_SIZE mirrors the server's MAX_FEED_LIMIT", MAX_FEED_PAGE_SIZE, 2000);

equal("1 is legal (the API serves it)", isLegalPageSize(1), true);
equal("2000 is legal (the API's maximum)", isLegalPageSize(2000), true);
equal("2001 is not legal", isLegalPageSize(2001), false);
equal("0 is not legal -- it cannot be divided by", isLegalPageSize(0), false);
equal("NaN is not legal", isLegalPageSize(Number.NaN), false);
equal("a fraction is not legal", isLegalPageSize(200.5), false);

/**
 * The `<select>` must never hold a value it has no option for: a legacy stored `1200` has to be
 * rendered as `1200 / page`, or the browser shows the first option while the state says 1200 —
 * the §T129 defect class, a control that looks like it says something it does not.
 */
equal("the options are the four sizes when the current one is one of them", pageSizeOptions(600, 375), [100, 200, 400, 600]);
equal("a legacy stored 1200 keeps its own option, in order", pageSizeOptions(1200, 375), [100, 200, 400, 600, 1200]);
equal("a legacy stored 2000 keeps its own option, in order", pageSizeOptions(2000, 375), [100, 200, 400, 600, 2000]);
equal("an option is never listed twice", pageSizeOptions(200, 375), [100, 200, 400, 600]);
equal("an odd legal value stays selectable, not silently rewritten", pageSizeOptions(350, 375), [100, 200, 350, 400, 600]);

// §T151: the desktop set is all six; the phone set stays the T143 short list. A held legal
// value is never dropped at either width -- pageSizeOptions(2000) contains 2000 below 640 too.
equal("T151 desktop offers 1200 and 2000", pageSizeOptions(600, 1280), [100, 200, 400, 600, 1200, 2000]);
equal("T151 phone offers neither 1200 nor 2000", pageSizeOptions(600, 375), [100, 200, 400, 600]);
equal("T151 held 2000 is selectable at both widths", [pageSizeOptions(2000, 375).includes(2000), pageSizeOptions(2000, 1280).includes(2000)], [true, true]);
equal("T151 exactly PHONE_MAX_WIDTH is a desktop for the options too", pageSizeOptions(600, PHONE_MAX_WIDTH).includes(2000), true);
equal("T151 one pixel below PHONE_MAX_WIDTH is a phone for the options too", pageSizeOptions(600, PHONE_MAX_WIDTH - 1).includes(2000), false);

// ---------------------------------------------------------------------------
// 3. §T46's guarantee, at the PHONE width specifically: a stored value always wins
// ---------------------------------------------------------------------------

/**
 * This is the half that must NOT change. §T46 removed the viewport clamp because it made `+`
 * look dead; a card that fixes a *default* is one edit away from reintroducing it as a clamp, so
 * `readStoredPageSize()` is asserted here with values the phone default would never have chosen
 * — a stored `1200` on a 375 px viewport must still ask the server for 1,200 rows.
 */
{
  const g = globalThis as { localStorage?: unknown };
  const previous = g.localStorage;
  const store: Record<string, string> = {};
  g.localStorage = {
    getItem: (k: string) => (k in store ? store[k] : null),
    setItem: (k: string, v: string) => { store[k] = v; },
  };

  store["fi_feed_page_size"] = "1200";
  equal(
    "a stored 1200 at 375 px still returns 1200 -- the default is not a clamp",
    readStoredPageSize("fi_feed_page_size", 375),
    1200
  );
  equal(
    "and the phone default is what a stored-less phone gets",
    readStoredPageSize("fi_feed_page_size_absent", 375),
    PHONE_DEFAULT_PAGE_SIZE
  );

  store["fi_feed_page_size"] = "200";
  equal(
    "a stored 200 at 1280 px is honoured too -- the choice survives both directions",
    readStoredPageSize("fi_feed_page_size", 1280),
    200
  );

  store["fi_feed_page_size"] = "2000";
  equal("a stored 2000 (a pre-T143 option) still wins on a phone", readStoredPageSize("fi_feed_page_size", 375), 2000);

  // An unusable stored value falls back to the *viewport's* number, never to a hardcoded 600.
  for (const junk of ["", "0", "-5", "abc", "600.5", "NaN"]) {
    store["fi_feed_page_size"] = junk;
    equal(
      `"${junk}" stored at 375 px falls back to the phone default`,
      readStoredPageSize("fi_feed_page_size", 375),
      PHONE_DEFAULT_PAGE_SIZE
    );
    equal(
      `"${junk}" stored at 1280 px falls back to the desktop default`,
      readStoredPageSize("fi_feed_page_size", 1280),
      DESKTOP_DEFAULT_PAGE_SIZE
    );
  }

  delete store["fi_feed_page_size"];
  equal("no stored key at 375 px reads 200", readStoredPageSize("fi_feed_page_size", 375), 200);
  equal("no stored key at 1280 px reads 600", readStoredPageSize("fi_feed_page_size", 1280), 600);

  g.localStorage = previous;
}

// A private-mode browser throws on localStorage; the reader must not take the feed down with it.
{
  const g = globalThis as { localStorage?: unknown };
  const previous = g.localStorage;
  g.localStorage = {
    getItem: () => { throw new Error("SecurityError"); },
    setItem: () => { throw new Error("SecurityError"); },
  };
  equal(
    "a throwing localStorage at 375 px reads the phone default",
    readStoredPageSize("fi_feed_page_size", 375),
    PHONE_DEFAULT_PAGE_SIZE
  );
  equal(
    "a throwing localStorage at 1280 px reads the desktop default",
    readStoredPageSize("fi_feed_page_size", 1280),
    DESKTOP_DEFAULT_PAGE_SIZE
  );
  g.localStorage = previous;
}

// ---------------------------------------------------------------------------
// 4. The other ask: below PHONE_MAX_WIDTH the only view is compact
// ---------------------------------------------------------------------------

equal("375 px is compact-only", isCompactOnlyViewport(375), true);
equal("639 px is compact-only", isCompactOnlyViewport(639), true);
equal("640 px is not -- the same boundary as the page size", isCompactOnlyViewport(640), false);
equal("1280 px is not", isCompactOnlyViewport(1280), false);
equal("the boundary is PHONE_MAX_WIDTH, not a second breakpoint", isCompactOnlyViewport(PHONE_MAX_WIDTH), false);

// The pin, stated as data: a `grid` or `list` choice cannot reach the screen on a phone...
equal("a grid choice renders compact on a phone", effectiveViewMode("grid", 375), "compact");
equal("a list choice renders compact on a phone", effectiveViewMode("list", 375), "compact");
equal("compact stays compact on a phone", effectiveViewMode("compact", 375), "compact");
// ...and is untouched at and above the boundary, so the same state is honoured on a desktop.
equal("a grid choice renders grid on a desktop", effectiveViewMode("grid", 1280), "grid");
equal("a list choice renders list on a desktop", effectiveViewMode("list", 1280), "list");
equal("compact stays compact on a desktop", effectiveViewMode("compact", 1280), "compact");
equal("exactly 640 px is a desktop for the view too", effectiveViewMode("list", 640), "list");
equal("effectiveViewMode is pure", effectiveViewMode("grid", 375), effectiveViewMode("grid", 375));

// The disabled buttons' sentence: it has to say WHY, and name the width the rule uses.
check("the disabled title is a sentence, not a glyph", COMPACT_ONLY_TITLE.length > 40, `got "${COMPACT_ONLY_TITLE}"`);
check(
  "the disabled title names the threshold the code actually uses",
  COMPACT_ONLY_TITLE.includes(String(PHONE_MAX_WIDTH)),
  `"${COMPACT_ONLY_TITLE}" does not name ${PHONE_MAX_WIDTH}`
);
check(
  "the disabled title says compact is the only view, not that the button is broken",
  /compact is the only view/i.test(COMPACT_ONLY_TITLE),
  `got "${COMPACT_ONLY_TITLE}"`
);

// ---------------------------------------------------------------------------
// 5. THE SOURCE READS (§T128's technique: the check image has no DOM)
// ---------------------------------------------------------------------------

const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = resolve(here, "..");

/**
 * Comments are stripped before every source assertion, as `columns.test.ts` does: both the card
 * and the code's own notes quote the literal this card deleted (`DEFAULT_FEED_PAGE_SIZE = 600`),
 * so a raw substring search would fail on the explanation rather than on the code. Newlines are
 * preserved so a reported line still points at the real one.
 */
const stripComments = (source: string): string => {
  const blank = (text: string): string => text.replace(/[^\n]/g, "");
  return source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, blank)
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/^[ \t]*\/\/.*$/gm, "");
};

const app = stripComments(readFileSync(resolve(srcRoot, "App.tsx"), "utf8"));
const filterBar = stripComments(readFileSync(resolve(srcRoot, "components", "FilterBar.tsx"), "utf8"));
const pageSizeModule = stripComments(readFileSync(resolve(here, "pageSize.ts"), "utf8"));
const compactOnlyModule = stripComments(readFileSync(resolve(here, "compactOnly.ts"), "utf8"));

check("T143 App.tsx was read", app.length > 1000, "App.tsx missing");
check("T143 FilterBar.tsx was read", filterBar.length > 1000, "FilterBar.tsx missing");

// The constant and the fallback both come from the module: no literal survives in App.tsx.
check(
  "T143 App.tsx no longer declares the page sizes",
  !/const\s+FEED_PAGE_SIZES\s*=/.test(app),
  "App.tsx still declares FEED_PAGE_SIZES -- import it from utils/pageSize instead"
);
check(
  "T143 App.tsx no longer declares a default page size",
  !/DEFAULT_FEED_PAGE_SIZE/.test(app),
  "App.tsx still spells DEFAULT_FEED_PAGE_SIZE -- the default comes from defaultPageSize(viewport)"
);
check(
  "T143 App.tsx no longer declares the stored-value reader",
  !/const\s+storedFeedPageSize\s*=/.test(app),
  "App.tsx still declares storedFeedPageSize -- it is readStoredPageSize(key, viewportWidth) now"
);
check(
  "T143 the page-size initialiser reads the stored value against the viewport",
  app.includes('readStoredPageSize("fi_feed_page_size", currentViewportWidth())'),
  "the initialiser does not pass currentViewportWidth() to readStoredPageSize()"
);
check(
  "T143 no bare numeric fallback survives in the page-size initialiser",
  !/readStoredPageSize\(\s*"fi_feed_page_size"\s*,\s*\d/.test(app),
  "the initialiser still hands readStoredPageSize() a literal width"
);
check(
  "T143 the size-change handler validates with the same rule the reader uses",
  /const size = isLegalPageSize\(next\)/.test(app),
  "handleFeedPageSizeChange no longer validates with isLegalPageSize()"
);
// "Both initialisers pass a defaultPageSize( call": the stored reader is the one seam, and both
// of its fallback paths (an unusable value, and a throwing localStorage) resolve through
// defaultPageSize( -- never through a constant.
equal(
  "T143 one declaration plus two fallback call sites use defaultPageSize()",
  (pageSizeModule.match(/defaultPageSize\s*[(=]/g) ?? []).length,
  3
);
check(
  "T143 the reader returns the stored value before it considers a default",
  pageSizeModule.indexOf("isLegalPageSize(saved) ? saved") >= 0,
  "readStoredPageSize() does not return the stored value first"
);

// One breakpoint: neither new module may spell 640 itself.
check(
  "T143 pageSize.ts does not spell the phone width",
  !/\b640\b/.test(pageSizeModule),
  "pageSize.ts spells 640 -- import PHONE_MAX_WIDTH from utils/columns"
);
check(
  "T143 compactOnly.ts does not spell the phone width",
  !/\b640\b/.test(compactOnlyModule),
  "compactOnly.ts spells 640 -- import PHONE_MAX_WIDTH from utils/columns"
);
check(
  "T143 pageSize.ts imports PHONE_MAX_WIDTH from utils/columns",
  /import\s*\{[^}]*PHONE_MAX_WIDTH[^}]*\}\s*from\s*"\.\/columns"/.test(pageSizeModule),
  "pageSize.ts does not import PHONE_MAX_WIDTH"
);
check(
  "T143 compactOnly.ts imports PHONE_MAX_WIDTH from utils/columns",
  /import\s*\{[^}]*PHONE_MAX_WIDTH[^}]*\}\s*from\s*"\.\/columns"/.test(compactOnlyModule),
  "compactOnly.ts does not import PHONE_MAX_WIDTH"
);

// The view is pinned in App.tsx, and the three render branches read the pinned value.
check(
  "T143 App.tsx derives the rendered view from the viewport",
  /activeViewMode\s*=\s*effectiveViewMode\(\s*viewMode\s*,\s*windowWidth\s*\)/.test(app),
  "App.tsx does not derive the rendered view with effectiveViewMode(viewMode, windowWidth)"
);
equal(
  "T143 the three view branches read the derived view, not the raw state",
  ["compact", "grid", "list"].map((mode) => new RegExp(`activeViewMode\\s*===\\s*"${mode}"`).test(app)),
  [true, true, true]
);
equal(
  "T143 no render branch reads the raw viewMode any more",
  /viewMode\s*===\s*"(compact|grid|list)"/.test(app),
  false
);
check(
  "T143 the toolbar is told which view is actually on screen",
  /viewMode=\{activeViewMode\}/.test(app),
  "FilterBar is not receiving the pinned view"
);
check(
  "T143 the toolbar is told when the viewport is compact-only",
  /compactOnly=\{(compactOnly|isCompactOnlyViewport\(windowWidth\))\}/.test(app),
  "FilterBar is not receiving compactOnly"
);
check(
  "T143 a view mode is still never persisted",
  !/fi_view_mode/.test(app),
  "App.tsx persists a view mode -- a stored `grid` would then have to be refused on a phone"
);
check(
  'T143 the view mode initialiser is still a plain "compact"',
  /useState<ViewMode>\("compact"\)/.test(app),
  'the viewMode initialiser is no longer useState<ViewMode>("compact")'
);

// The two buttons: a disabled path WITH a reason, and the compact button left alone.
check(
  "T143 the grid button carries a disabled path",
  /id="btn-view-grid"[\s\S]{0,500}?disabled=\{compactOnly\}/.test(filterBar),
  "btn-view-grid has no disabled={compactOnly}"
);
check(
  "T143 the list button carries a disabled path",
  /id="btn-view-list"[\s\S]{0,500}?disabled=\{compactOnly\}/.test(filterBar),
  "btn-view-list has no disabled={compactOnly}"
);
check(
  "T143 the compact button is never disabled",
  !/id="btn-view-compact"[\s\S]{0,500}?disabled=/.test(filterBar),
  "btn-view-compact has a disabled path -- compact is the one view a phone keeps"
);
check(
  "T143 both disabled buttons explain themselves in their title",
  (filterBar.match(/COMPACT_ONLY_TITLE/g) ?? []).length >= 2,
  "a disabled button carries no title explaining why"
);
check(
  "T143 the disabled buttons keep their pointer events, so the title can be read",
  !/btn-view-(grid|list)[\s\S]{0,600}?disabled:pointer-events-none/.test(filterBar),
  "disabled:pointer-events-none is back -- a disabled button that cannot show its title is a silent refusal"
);
check(
  "T143 the disabled state is visually distinguishable",
  /btn-view-grid[\s\S]{0,600}?disabled:opacity-/.test(filterBar),
  "the grid button has no disabled opacity class"
);
check(
  "T143 the toolbar receives the flag as a prop, not by reading window",
  /compactOnly\?:\s*boolean/.test(filterBar),
  "FilterBarProps has no compactOnly boolean"
);

// §T151: one breakpoint seam for BOTH restorations. The pager gets the live width (so the
// option set follows a resize), the FilterBar gets the existing compactOnly flag, and the
// App that passes them computes the three counts FeedPager/FilterBar render on desktop.
// §T161: the select left `FeedPager` for `FilterBar` (the Display sheet on a phone, beside
// the view controls on desktop — one control, both widths). `App` still passes the live
// width, now to `FilterBar`; the options call moved with the element.
check(
  "T151/§T161 App.tsx passes the live viewport width to the page-size options in both FilterBar and FeedPager",
  /pageSizeViewportWidth=\{windowWidth\}/.test(app) &&
    /<FilterBar[\s\S]{0,4000}?pageSizeViewportWidth=\{windowWidth\}/.test(app) &&
    /<FeedPager id="feed-pager"[^>]*pageSizeViewportWidth=\{windowWidth\}/.test(app) &&
    /<FeedPager id="feed-pager-bottom"[^>]*pageSizeViewportWidth=\{windowWidth\}/.test(app),
  "FilterBar or FeedPager is not receiving pageSizeViewportWidth={windowWidth} from App"
);
check(
  "T151/§T161 both mobile (FilterBar) and desktop (FeedPager) page-size selects render pageSizeOptions(pageSize, pageSizeViewportWidth)",
  /pageSizeOptions\(pageSize\s*,\s*pageSizeViewportWidth\)/.test(filterBar) &&
    /pageSizeOptions\(pageSize\s*,\s*pageSizeViewportWidth\)/.test(app),
  "a page-size <select> does not pass the viewport width to pageSizeOptions()"
);
check(
  "T151 pageSize.ts spells no second breakpoint for the wide set",
  !/viewportWidth\s*<\s*\d/.test(pageSizeModule) && !/viewportWidth\s*>=\s*\d/.test(pageSizeModule),
  "pageSize.ts compares the viewport width to a literal -- use PHONE_MAX_WIDTH"
);
check(
  "T151 App.tsx computes soldCount through countSoldListings",
  /const soldCount = useMemo\(\(\) => countSoldListings\(dedupedListings\)/.test(app),
  "App.tsx does not restore the soldCount memo"
);
check(
  "T151 App.tsx threads the three counts to FilterBar",
  /soldCount=\{soldCount\}/.test(app) &&
    /unseenCount=\{listings\.filter/.test(app) &&
    /seenCount=\{seenIds\.length\}/.test(app),
  "one of soldCount/unseenCount/seenCount is not threaded to FilterBar"
);
check(
  "T151 FilterBar declares the three restored count props",
  /soldCount:\s*number/.test(filterBar) && /unseenCount:\s*number/.test(filterBar) && /seenCount:\s*number/.test(filterBar),
  "FilterBarProps lacks a restored count prop"
);
/* §T172: the guard is the `showing` ROW's own key (`!chromeRows.showing`), not the 640px
   listing flag and not a bar-wide mode — the counts
   belong to desktop chrome, which the wrap-driven mode can also leave at a wide width. The
   listing behaviour keeps `compactOnly` (asserted above), so the two are still separate seams. */
check(
  "T151 the seen count span is inside the desktop-chrome-guarded branch",
  /!chromeRows\.showing\s*&&[\s\S]{0,900}?unseenCount\} unseen/.test(filterBar) &&
    /!chromeRows\.showing\s*&&[\s\S]{0,900}?seenCount\} seen/.test(filterBar),
  "the unseen/seen span is not guarded by !chromeRows.showing"
);
check(
  "T151 the sold count span is inside the desktop-chrome-guarded branch",
  /!chromeRows\.showing\s*&&[\s\S]{0,900}?soldCount\} sold/.test(filterBar),
  "the sold span is not guarded by !chromeRows.showing"
);
for (const wording of [`unseenCount} unseen`, `seenCount} seen`, `soldCount} sold`]) {
  const at = filterBar.indexOf(wording);
  check(
    "T151 no CSS-only hidden-count spelling competes with the JS guard",
    at < 0 || !filterBar.slice(Math.max(0, at - 400), at).includes("hidden sm:"),
    `the "${wording}" span hides behind a Tailwind sm: class instead of the compactOnly guard`
  );
}
check(
  "T151 the footer Active filters: block is still absent",
  !/Active filters:/.test(app),
  "the footer Active filters: row has been resurrected"
);

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\npageSize: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} pageSize assertion(s) failed`);
}

console.log(`pageSize: ${checks} checks passed`);