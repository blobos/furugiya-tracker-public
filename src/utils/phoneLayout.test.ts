/**
 * Offline assertions for the phone layout tighten (TASKS.md §T153).
 *
 * Same shape as `platformSelect.test.ts` / `aggregateFilter.test.ts` — pure data plus reads of
 * the JSX files, no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/phoneLayout.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * ## The owner's words (2026-12-14)
 *
 * > "for mobile view there's too much empty space and it's all over the place. the green stuff
 * > can be hidden in mobile view. move showing all time up to the other stuff like showing all
 * > rows, sold shown etc. the burger menu in mobiel needs to be moved back to the right."
 *
 * ## The failing-first proof
 *
 * On the parent (`61677f1`) every block below is red, and each is checkable by eye on that tree:
 *
 *   - `src/App.tsx` `FeedPager` renders the per-platform `loaded/available` strip
 *     unconditionally, and renders the all-time toggle twice (`${id}-window-toggle`, once per
 *     pager instance) — so §1 (strip guard) and §2 (one toggle in the chip row) are red;
 *   - the header wrapper is `flex-col md:flex-row`, so below `md` the title block wraps to its
 *     own flex line *before* `#btn-app-menu` and the burger measures at the left (62–104px on a
 *     375px probe of the parent bundle) — so §3 is red;
 *   - `aggregateFilter.ts` still records `id: "feed-pager-window-toggle"` for `all_time`, and
 *     `feedLabels.ts` still points its glossary entry at the pager — so §2's id checks are red.
 *
 * ## What the three asks became, pinned here
 *
 * 1. The green strip is hidden below `PHONE_MAX_WIDTH` only, through the one `compactOnly` seam
 *    (§T143), never a bare CSS class. It is the ONLY surface where §T28's loaded-of-available
 *    claim is made (§T99 deleted the banner's copy), so hiding it on the phone is a recorded
 *    information loss — the desktop strip and its `title` survive unchanged.
 * 2. `Showing all time` moves up into the toolbar chip row, beside `Showing all rows` / sold /
 *    `Price Drops` / `New (24h)`, at BOTH widths (the owner's sentence is mobile-scoped, but
 *    `aggregateFilter.ts` already groups the four at every width, and one control rendered at
 *    two widths cannot disagree with itself). Exactly ONE control, stable id
 *    `#btn-window-toggle`, label from `windowToggleLabel`, `aria-pressed` kept, tooltip from
 *    `describeWindowTooltip`. The panel's `all_time` row stays as the second VIEW of the same
 *    boolean (§T144).
 * 3. The burger goes back to the right on the phone. The header's first line is a row at every
 *    width, so `#btn-app-menu` sits at its right edge below `PHONE_MAX_WIDTH` exactly as it
 *    does on desktop. The `#app-menu` panel is already right-anchored at every width
 *    (`right-1 sm:right-3`, since §T51) and stays so — trigger and panel agree on both sides of
 *    the boundary. (There is no §T147 on `main`: no commit, no §2/§3 row, no card file — only a
 *    forward-reference in §T146's prose. The leftward phone position comes from §T130's
 *    `flex-col md:flex-row` wrap, measured below.)
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PHONE_MAX_WIDTH } from "./columns";
import { isCompactOnlyViewport } from "./compactOnly";
import { windowToggleLabel, describeWindowTooltip } from "./feedWindowAge";
import { aggregateFilterFor } from "./aggregateFilter";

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

const blankKeepingNewlines = (text: string): string => text.replace(/[^\n]/g, "");
const stripComments = (source: string): string =>
  source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, blankKeepingNewlines)
    .replace(/\/\*[\s\S]*?\*\//g, blankKeepingNewlines)
    .replace(/^[ \t]*\/\/.*$/gm, "");

const readTsx = (rel: string): string =>
  stripComments(readFileSync(resolve(srcRoot, rel), "utf8"));

const app = readTsx("App.tsx");
const filterBar = readTsx("components/FilterBar.tsx");
check("§T153 App.tsx was read", app.length > 1000, "App.tsx missing");
check("§T153 FilterBar.tsx was read", filterBar.length > 1000, "components/FilterBar.tsx missing");

const countOccurrences = (source: string, needle: string): number =>
  source.split(needle).length - 1;

/** Every `.ts`/`.tsx` under `src/`, comments stripped — for the "exactly one owner" counts. */
const walk = (dir: string, out: string[] = []): string[] => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) out.push(full);
  }
  return out;
};
const allSources = walk(srcRoot).map((full) => ({
  rel: relative(srcRoot, full).replace(/\\/g, "/"),
  source: stripComments(readFileSync(full, "utf8")),
}));
const countInTree = (needle: string): number =>
  allSources.reduce((n, f) => n + countOccurrences(f.source, needle), 0);
// ---------------------------------------------------------------------------
// 1. Ask 1 — the green per-platform strip is phone-hidden, desktop-kept
// ---------------------------------------------------------------------------

const stripAt = app.indexOf("Array.from(new Set([");
/**
 * The guard sits *before* the expression this slice starts at, so the window has to reach
 * backwards as well as forwards. Slicing from `Array.from(` alone made §1's guard assertion
 * fail on a tree where the guard was present and correct -- the check was reading a region
 * that could not contain the thing it looked for.
 */
const stripBlock =
  stripAt < 0 ? "" : app.slice(Math.max(0, stripAt - 700), stripAt + 1800);

check(
  "T153 §1 the per-platform strip still exists (the desktop keeps §T28's claim)",
  stripAt >= 0 && stripBlock.includes("loadedPlatformCounts[platform]") && stripBlock.includes("platformTotals[platform]"),
  "the strip's render was deleted rather than width-guarded"
);
check(
  "T153 §1 ...and still prints loaded/available with its explaining title",
  stripBlock.includes('{platform} {loaded ?? "?"}') &&
    /nothing loaded on this page/.test(stripBlock) &&
    /\$\{loaded\} of \$\{available/.test(stripBlock),
  "the strip lost its `?`-for-none-loaded rule or its title sentence"
);
check(
  "T153/§T157 the strip guard is showPlatformStrip (phone and narrow-desktop hidden; top bar only)",
  /showPlatformStrip && \(/.test(stripBlock) &&
    /const showPlatformStrip =\s*id === "feed-pager" && showPagerPlatformStrip\(pageSizeViewportWidth, compactOnly\)/.test(app),
  "the strip guard does not use the one-row showPlatformStrip decision"
);
check(
  "T153 §1 ...and the guard is not a second breakpoint (no literal width comparison)",
  !/showPlatformStrip[^;\n]*(?:<|>=|>|===)\s*\d/.test(app) &&
    !/pageSizeViewportWidth\s*(?:<|>=|>)\s*\d/.test(app),
  "the strip guard compares a width to a literal instead of the shared seam"
);
check(
  "T153 §1 ...and it is not a bare CSS hide (no `hidden sm:`/`hidden md:` on the strip)",
  !/hidden\s+(sm|md):/.test(stripBlock),
  "the strip is hidden by a CSS breakpoint that can disagree with compactOnly"
);
check(
  "T153 §1 the guard's threshold is the one PHONE_MAX_WIDTH (375 phone, 1280 desktop, 639/640 boundary)",
  isCompactOnlyViewport(375) === true &&
    isCompactOnlyViewport(1280) === false &&
    isCompactOnlyViewport(PHONE_MAX_WIDTH - 1) === true &&
    isCompactOnlyViewport(PHONE_MAX_WIDTH) === false,
  "compactOnly no longer means < PHONE_MAX_WIDTH"
);
check(
  "T153 §1 FeedPager receives the seam as a prop, threaded from App's windowWidth rule",
  /showPlatformStrip|compactOnly/.test(app.slice(app.indexOf("interface FeedPagerProps"), app.indexOf("interface FeedPagerProps") + 1600)) &&
    countOccurrences(app, "isCompactOnlyViewport(windowWidth)") === 1 &&
    /compactOnly=\{compactOnly\}/.test(app),
  "FeedPager does not read the one compactOnly value App already computes"
);
check(
  "T153 §1 ...and no strip span carries a `hidden` class of its own",
  !/className="[^"]*\bhidden\b/.test(stripBlock),
  "a strip span is CSS-hidden — a second hiding mechanism beside the guard"
);


// ---------------------------------------------------------------------------
// 2. Ask 2 — ONE all-time toggle, in the chip row, stable id, both widths
// ---------------------------------------------------------------------------

equal(
  "T153 §2 the toggle's stable id is #btn-window-toggle",
  aggregateFilterFor("all_time")?.id,
  "btn-window-toggle"
);
/**
 * The render count is over JSX `.tsx` files only: the id constant in `aggregateFilter.ts` /
 * `feedLabels.ts` is data, not a render, and counting it would pin the wrong thing (a constant
 * that exists but is never rendered). The `.tsx` count is the render count.
 */
const tsxSources = allSources.filter((f) => f.rel.endsWith(".tsx"));
const countInTsx = (needle: string): number =>
  tsxSources.reduce((n, f) => n + countOccurrences(f.source, needle), 0);
check(
  "T153 §2 exactly one window-toggle render exists in src/ (FilterBar's chip)",
  countInTsx('id="btn-window-toggle"') === 1,
  `found ${countInTsx('id="btn-window-toggle"')} render(s)`
);
check(
  "T153 §2 ...and the pager's derived id is gone from every render",
  /*
   * `"-window-toggle"` is a SUBSTRING of the legitimate `"btn-window-toggle"`, so a bare
   * `countInTsx("-window-toggle") === 0` can never pass once the chip exists -- it was
   * asserting an impossibility and reported the correct tree as broken. What the check
   * actually means is "no DERIVED id survives", i.e. a template literal that builds
   * `${something}-window-toggle`. Match that shape and exclude the stable literal id.
   */
  tsxSources.every((f) => !/\$\{[^}]+\}-window-toggle/.test(f.source)) &&
    countInTsx('id="btn-window-toggle"') === 1,
  "a derived `-window-toggle` render survives — two pagers would still own two toggles"
);
check(
  "T153 §2 the chip carries aria-pressed bound to allTime (a toggle, §T137)",
  /aria-pressed=\{allTime\}/.test(filterBar) && countOccurrences(filterBar, "aria-pressed={allTime}") === 1,
  "the moved toggle lost its aria-pressed, or a second one appeared"
);
check(
  "T153 §2 its face comes from windowToggleLabel(allTime), never a literal",
  /windowToggleLabel\(allTime\)/.test(filterBar),
  "the chip prints its own wording instead of the one pure label"
);
check(
  "T153 §2 its tooltip comes from describeWindowTooltip(allTime, ...)",
  /describeWindowTooltip\(allTime/.test(filterBar),
  "the chip lost the age/collapse/delta tooltip §T137 composed"
);
check(
  "T153 §2 its handler is the existing onToggleAllTime prop (one writer)",
  /onClick=\{onToggleAllTime\}/.test(filterBar),
  "the chip does not call the handler App already passes"
);
check(
  "T153 §2 the chip sits in the chip group, between Hide Seen and the Filters trigger",
  (() => {
    const hideSeenAt = filterBar.indexOf('id="btn-filter-hide-seen"');
    const toggleAt = filterBar.indexOf('id="btn-window-toggle"');
    const filtersAt = filterBar.indexOf('id="btn-dropdown-filters"');
    return hideSeenAt >= 0 && toggleAt > hideSeenAt && toggleAt < filtersAt;
  })(),
  "the toggle is not beside Showing all rows / sold / Price Drops / New (24h)"
);
check(
  "T153 §2 the chip is not width-gated (both widths — one control)",
  !/compactOnly[\s\S]{0,300}btn-window-toggle/.test(filterBar) &&
    !/hidden\s+(sm|md):[\s\S]{0,300}btn-window-toggle/.test(filterBar),
  "the toggle renders at one width only — a width-split copy of one boolean"
);
check(
  "T153 §2 App no longer renders a window toggle (the pager keeps only its paging)",
  !/onClick=\{onToggleAllTime\}/.test(app) && !/windowToggleLabel\(/.test(app),
  "App.tsx still renders the toggle — the control would exist twice"
);
/**
 * §T156 re-cut this one: the panel's `all_time` row was DELETED with the other three switches
 * (*"it's already on the chips … the filter ones need to be removed"*), so the chip is the only
 * render of the boolean again. What must survive is the WIRING — `App` still hands the toolbar
 * `allTime` + the pager's own handler — because the chip reads them.
 */
check(
  "§T156 the all-time chip is the one render and is still wired to feedAllTime",
  /id="btn-window-toggle"/.test(filterBar) && /allTime=\{feedAllTime\}/.test(app),
  "the chip or its wiring to feedAllTime went with the panel row"
);
check(
  "T153 §2 exactly one writer for the window (setFeedAllTime called once, §T144)",
  (app.match(/setFeedAllTime\(/g) ?? []).length === 1,
  "a second all-time writer appeared"
);
equal(
  "T153 §2 the words are still §T137's pair, by value",
  [windowToggleLabel(false), windowToggleLabel(true)],
  ["Showing last 30 days", "Showing all time"]
);
check(
  "T153 §2 the tooltip still composes age + collapse/delta (§T59/§T137)",
  describeWindowTooltip(true, null, null).startsWith("Switch to last 30 days"),
  describeWindowTooltip(true, null, null)
);


// ---------------------------------------------------------------------------
// 3. Ask 3 — the burger is at the header row's RIGHT edge at every width
// ---------------------------------------------------------------------------

const headerOpenAt = app.indexOf("<header");
const headerTag = headerOpenAt < 0 ? "" : app.slice(headerOpenAt, app.indexOf(">", headerOpenAt) + 1);
const headerInnerTag = (() => {
  const at = app.indexOf("<div", headerOpenAt);
  return at < 0 ? "" : app.slice(at, app.indexOf(">", at) + 1);
})();
const burgerAt = app.indexOf('id="btn-app-menu"');
const burgerTag = burgerAt < 0 ? "" : app.slice(Math.max(0, burgerAt - 400), burgerAt + 900);
const menuAt = app.indexOf('id="app-menu"');
const menuTag = menuAt < 0 ? "" : app.slice(menuAt, menuAt + 700);

check(
  "T153 §3 the header is one row at every width (no flex-col below md)",
  /flex-row/.test(headerInnerTag) && !/flex-col/.test(headerInnerTag),
  `header inner is: ${headerInnerTag} — the title block still wraps below the burger`
);
check(
  "T153 §3 ...and the burger is the last item of that row (right edge, justify-between)",
  /justify-between/.test(headerInnerTag) && burgerAt > app.indexOf("#btn-header-home") && !/order-last/.test(burgerTag),
  "the burger is not the row's last item, or carries an order that moves it off the end"
);
check(
  "T153 §3 the burger keeps its id and its ARIA trio, byte-identical",
  burgerTag.includes('id="btn-app-menu"') &&
    burgerTag.includes('aria-haspopup="menu"') &&
    burgerTag.includes("aria-expanded={isMenuOpen}") &&
    burgerTag.includes('aria-controls="app-menu"'),
  "the trigger lost its id or one of aria-haspopup/expanded/controls"
);
equal(
  "T153 §3 exactly one #btn-app-menu render exists (no width-split duplicate)",
  countOccurrences(app, 'id="btn-app-menu"'),
  1
);
check(
  "T153 §3 the menu panel is anchored to the same (right) edge as the trigger",
  /right-1/.test(menuTag) && !/\bleft-/.test(menuTag),
  `panel anchor is: ${menuTag.slice(0, 260)} — trigger and panel disagree about the edge`
);
check("§T160 the floating menu FAB is gone and the header is not sticky", !/MENU_FAB_ID|btn-menu-reach|showMenuFab\(|menuFabClasses\(|FEED_HEADER_STICKY/.test(app) && !/sticky top-0/.test(app));

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`phoneLayout: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} phoneLayout assertion(s) failed`);
}

console.log(`phoneLayout: ${checks} checks passed`);

check("§T153 the source tree was scanned", allSources.length > 10, `${allSources.length} file(s)`);
