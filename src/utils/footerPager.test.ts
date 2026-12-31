/**
 * Offline assertions for the footer pager space fix (TASKS.md §T155).
 *
 * Same shape as `phoneLayout.test.ts` — pure data plus reads of the JSX files, no DOM:
 *
 *     npm run test:utils        # npx tsx src/utils/footerPager.test.ts
 *
 * ## The owner's words (verbatim, 2026-12-14)
 *
 * > "hde thes stats at the footer, taking up too much space. ... mark all page at foor on the right?"
 *
 * ## The failing-first proof
 *
 * On the parent (`main` @ `0e29744`) the new-behaviour blocks below are red: `FeedPager`
 * renders the per-platform `loaded/available` chips under `{!compactOnly && (` alone, so the
 * bottom bar (`#feed-pager-bottom`, §T41) prints the same chips as the top bar, and no
 * condensed line exists. The chips' `title` wording is present on the parent (it is the
 * wording that must *survive*), so those checks are green there by design.
 *
 * ## What the card became, pinned here
 *
 * 1. The per-platform chips render in the TOP bar only, decided by the id check
 *    (`id === "feed-pager"`), because the id already distinguishes the two instances (§T41)
 *    and a second `isFooter` flag would be a second thing to keep in agreement — the same
 *    argument `FooterSeenSlot` makes. The top bar keeps every chip and `title`.
 * 2. The bottom bar gets ONE condensed line (`<loadedCount> of <windowTotal> rows this page`)
 *    from the SAME `loadedCount` / `windowTotal` — never re-derived. Its `title` carries the
 *    per-platform breakdown in the chips' own wording, so nothing becomes unreachable.
 * 3. `Mark all N in page` stays ONE `MarkAllSeenButton` render, bottom bar only
 *    (`btn-mark-all-seen-footer` unchanged), in the trailing `ml-auto` group.
 *
 * ## Recorded trade
 *
 * On the phone the chips are already hidden (§T153's `!compactOnly`). This card means a
 * **desktop** user loses the per-platform breakdown *at the bottom*; it survives at the top
 * and in the condensed line's `title`. §T28's loaded-of-available claim therefore still has
 * a visible home: the top bar's chips at desktop width.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = resolve(here, "..");

let checks = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail = "") => {
  checks += 1;
  if (!condition) failures.push(`${label}${detail ? ` -- ${detail}` : ""}`);
};

const blankKeepingNewlines = (text: string): string => text.replace(/[^\n]/g, "");
const stripComments = (source: string): string =>
  source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, blankKeepingNewlines)
    .replace(/\/\*[\s\S]*?\*\//g, blankKeepingNewlines)
    .replace(/^[ \t]*\/\/.*$/gm, "");

const app = stripComments(readFileSync(resolve(srcRoot, "App.tsx"), "utf8"));
check("T155 App.tsx was read", app.length > 1000, "App.tsx missing");

const countOccurrences = (source: string, needle: string): number =>
  source.split(needle).length - 1;

/** The `FeedPager` body: from its `function` line to the first slot function after it. */
const feedPagerAt = app.indexOf("function FeedPager(");
const feedPagerEnd = app.indexOf("function TopSeenSlot(", feedPagerAt);
check(
  "T155 the FeedPager body was located",
  feedPagerAt > 0 && feedPagerEnd > feedPagerAt,
  "FeedPager .. TopSeenSlot slice missing"
);
const pager = app.slice(feedPagerAt, feedPagerEnd > feedPagerAt ? feedPagerEnd : undefined);

check(
  "T155 both pager ids stay (#feed-pager / #feed-pager-bottom)",
  /<FeedPager id="feed-pager"/.test(app) && /<FeedPager id="feed-pager-bottom"/.test(app),
  "a pager id changed or vanished"
);
// ---------------------------------------------------------------------------
// 1. The per-platform chips render in the TOP bar only (id check, no new flag)
// ---------------------------------------------------------------------------

const stripAt = pager.indexOf("Array.from(new Set([");
const stripBlock = stripAt < 0 ? "" : pager.slice(Math.max(0, stripAt - 900), stripAt + 1800);

check(
  "T155 \u00a71 the per-platform chips still exist (the top bar keeps \u00a7T28's claim)",
  stripAt >= 0 &&
    stripBlock.includes("loadedPlatformCounts[platform]") &&
    stripBlock.includes("platformTotals[platform]"),
  "the chip render was deleted rather than scoped to the top bar"
);
check(
  "T155 \u00a71 ...and still print loaded/available with the ?-for-none rule",
  stripBlock.includes('{platform} {loaded ?? "?"}'),
  "the chip face lost its loaded/available or ? shape"
);
check(
  "T155/§T157 the chips are inside the one-row top-bar guard (showPlatformStrip)",
  /showPlatformStrip && \(/.test(stripBlock) &&
    !/id\s*!==\s*"feed-pager-bottom"/.test(stripBlock),
  "the chip guard does not use the top-bar-only showPlatformStrip decision"
);
check(
  "T155/§T157 ...and the guard reads the shared helper with the shared compactOnly seam",
  /const showPlatformStrip =\s*id === "feed-pager" && showPagerPlatformStrip\(pageSizeViewportWidth, compactOnly\)/.test(app),
  "the chips' guard is not the shared showPlatformStrip helper"
);
check(
  "T155 \u00a71 no second isFooter-style flag was invented to tell the bars apart",
  !/\bisFooter\b/.test(pager) && !/\bfooterPager\b/.test(pager),
  "a second flag beside the id now has to agree with it"
);
check(
  "T155 \u00a71 the chips render exactly once in source (one map, two instances)",
  countOccurrences(pager, "loadedPlatformCounts[platform]") === 2,
  `found ${countOccurrences(pager, "loadedPlatformCounts[platform]")} chip-map reads (chip + condensed title)`
);

// ---------------------------------------------------------------------------
// 2. The bottom bar's ONE condensed line, from the same loadedCount/windowTotal
// ---------------------------------------------------------------------------

const condensedAt = pager.indexOf("rows this page");
const condensedBlock =
  condensedAt < 0 ? "" : pager.slice(Math.max(0, condensedAt - 1400), condensedAt + 1600);

check(
  "T155 \u00a72 the condensed line exists (`\u2026 rows this page`)",
  condensedAt >= 0 && /rows this page/.test(condensedBlock),
  "no condensed line reads `<loaded> of <total> rows this page`"
);
check(
  "T155 \u00a72 ...and it prints the SAME loadedCount / windowTotal pair, never re-derived",
  /\$\{loadedCount\}/.test(condensedBlock) &&
    /\$\{windowTotal/.test(condensedBlock) &&
    !/Object\.values\(loadedPlatformCounts\)\.reduce/.test(condensedBlock) &&
    !/Object\.values\(platformTotals\)\.reduce/.test(condensedBlock),
  "the condensed line re-counts or sums instead of reading loadedCount/windowTotal"
);
check(
  "T155 \u00a72 ...and it is bottom-bar-only (the id check names feed-pager-bottom)",
  /id\s*===\s*"feed-pager-bottom"/.test(condensedBlock) &&
    /!compactOnly\s*&&\s*id\s*===\s*"feed-pager-bottom"/.test(condensedBlock),
  "the condensed line is not gated to the (desktop) bottom bar"
);
check(
  "T155 \u00a72 the condensed line renders exactly once (one print site)",
  countOccurrences(pager, "rows this page") === 1,
  `found ${countOccurrences(pager, "rows this page")} condensed-line renders`
);

// ---------------------------------------------------------------------------
// 3. The chips' title wording survives on the condensed line
// ---------------------------------------------------------------------------

check(
  "T155 \u00a73 the chip titles keep their wording (nothing loaded \u2026 / N of M \u2026 rows loaded)",
  /nothing loaded on this page/.test(pager) && /\$\{loaded\} of \$\{available/.test(pager),
  "a chip title lost its sentence"
);
check(
  "T155 \u00a73 the condensed line's title carries the breakdown in the chips' words",
  condensedBlock.includes("rows loaded") &&
    (condensedBlock.includes("nothing loaded on this page") ||
      condensedBlock.includes("nothing loaded")),
  "the condensed title does not repeat the chips' sentences"
);
check(
  "T155 \u00a73 the condensed title is built from the same two maps the chips read",
  condensedBlock.includes("loadedPlatformCounts") && condensedBlock.includes("platformTotals"),
  "the condensed title invents its own breakdown instead of the chips' two maps"
);

// ---------------------------------------------------------------------------
// 4. Mark all seen: exactly one render, bottom bar only, trailing ml-auto group
// ---------------------------------------------------------------------------

check(
  "T155/§T157 MarkAllSeenButton renders in the two pager frames (top + footer), not inside FeedPager's body",
  countOccurrences(app, "<MarkAllSeenButton") === 2 &&
    countOccurrences(pager, "<MarkAllSeenButton") === 0,
  "the two pager Mark-all slots are not the two renders they should be"
);
const slotAt = app.indexOf("function FooterSeenSlot(");
const slotBlock = slotAt < 0 ? "" : app.slice(slotAt, slotAt + 900);
check(
  "T155 \u00a74 FooterSeenSlot still decides by the id and keeps its id",
  slotBlock.includes("showFooterPagerMarkAll(barId, compactOnly)") &&
    slotBlock.includes('id="btn-mark-all-seen-footer"') &&
    countOccurrences(slotBlock, "<MarkAllSeenButton") === 1,
  "FooterSeenSlot lost its id check, its id, or gained a second render"
);
check(
  "T155 \u00a74 the footer slot sits in the trailing ml-auto group (the footer's right edge)",
  /className="ml-auto flex flex-nowrap items-center gap-x-2"/.test(pager) &&
    pager.indexOf("<FooterSeenSlot") > pager.indexOf("ml-auto") &&
    pager.indexOf("<FooterSeenSlot") < pager.indexOf("ml-auto") + 1600,
  "FooterSeenSlot is no longer inside the ml-auto trailing group"
);

// ---------------------------------------------------------------------------
// 5. Scope lock: no window toggle returns to the pager, ids unchanged
// ---------------------------------------------------------------------------

check(
  "T155 \u00a75 the pager gains no window toggle (\u00a7T153 moved it to #btn-window-toggle)",
  !/\$\{id\}-window-toggle/.test(pager) && !/windowToggleLabel\(/.test(pager),
  "a derived window-toggle render came back into FeedPager"
);
check(
  "T155 \u00a75 the pager renders the one Rows-per-page select after `Next › |` while a compact `display` row keeps it in Display (§T172)",
  countOccurrences(pager, 'aria-label="Rows per page"') === 1 &&
    /showPagerPageSizeSelect\(pageSizeInSheet\)/.test(pager) &&
    pager.indexOf('<span className="text-slate-500">|</span>') <
      pager.indexOf("showPagerPageSizeSelect(pageSizeInSheet)"),
  "the Rows-per-page select is missing or not placed after `Next › |` in FeedPager"
);

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`footerPager: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} footerPager assertion(s) failed`);
}

console.log(`footerPager: ${checks} checks passed`);
