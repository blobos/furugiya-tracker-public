/**
 * Offline assertions for the banner's two counted chips (TASKS.md §T129).
 *
 * Same shape as `feedWindowAge.test.ts` / `navigation.test.ts` — pure data in, pure data out,
 * no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/bannerStats.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * ## The defect this file exists for
 *
 * The banner used to count **the rows loaded in the browser** and label the result as if it
 * described the library: `Indexed` read `listings.length` (the fetch's page size — 600 in the
 * screenshot), and `New Today` read a `filter(...)` over that same page (506). The owner's
 * report: *"I don't think we need to list items indexed in page … Also the new today shuold be
 * in whole index not just per page"* — one root cause seen twice.
 *
 * So the property the first block pins is the one a page-counting implementation cannot have:
 * **the answer is not a function of the page array.** Two different page slices with the same
 * server count must produce the same sentence, the same number and the same tooltip.
 *
 * The one thing that *is* page-derived is the honesty clause in the tooltip — "all N of them
 * are on this page" / "of 600 loaded". It can only ever be attached to a number the page
 * agrees with, so a stale or wrong count cannot be dressed up as "all of them are here".
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BANNER_NEW_WINDOW_HOURS,
  filterCountBadge,
  filterCounts,
  filterCountTitle,
  newTodayChip,
  priceDropsChip,
  type BannerEvidence,
} from "./bannerStats";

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
// (1) THE REGRESSION GUARD — not a function of the page array.
//
// Two page slices of the same feed: page 1 (the newest rows, so all of them are inside the 24h
// window) and page 3 (older rows, none of them inside it). Both are fed the SAME server count.
// A per-page implementation answers 300 and 0 for these two inputs; the whole-feed
// implementation answers 506 for each, because 506 is the server's number and the page is not
// an argument to the conclusion.
//
// This is the assertion that fails on the pre-§T129 code by construction: the old chip had no
// server count to read at all, and its number came from exactly this array.
// ---------------------------------------------------------------------------
{
  // Page 1 happens to hold all 506 of them; page 3 holds none. That is the ONLY difference the
  // page is allowed to make, and it appears in the tooltip's last clause — never in the number.
  const pageOne = newTodayChip(506, 506);
  const pageThree = newTodayChip(506, 0);
  const serverCount = 506;

  equal("(1) §T129 New Today is the server count", pageOne.value, serverCount);
  equal("(1) §T129 New Today does not change with the page", pageThree.value, pageOne.value);
  equal("(1) §T129 the chip reads the same on page 1 and page 3", pageThree.chip, pageOne.chip);
  equal(
    "(1) §T129 and so does its scope sentence (the visible half of the chip)",
    pageThree.scope,
    pageOne.scope
  );
  // The page may only appear in the HONESTY clause, and only when the counted rows really are
  // on screen: page 1 holds all 506, page 3 holds none.
  equal(
    "(1) §T129 page 1 may say its rows are all here",
    pageOne.tooltip.includes("all 506 of them are on this page"),
    true
  );
  equal("(1) §T129 page 3 may not", pageThree.tooltip.includes("all 506 of them"), false);
  equal(
    "(1) §T129 page 3 says so instead",
    pageThree.tooltip.includes("none of them are on this page"),
    true
  );

  // Nor is it a function of the window toggle or the platform: those are server-side filters
  // the count already answers for, and re-deriving them here would be a second opinion.
  const otherPlatform = newTodayChip(serverCount, 0);
  equal(
    "(1) §T129 switching platform (a server filter) cannot move the chip",
    otherPlatform.value,
    pageOne.value
  );
  // The signature is the argument: the old implementation's inputs (`listings.length`,
  // `dedupedListings`) cannot be passed, so it cannot be rebuilt by accident.
  check(
    "(1) §T129 the page is not even a parameter",
    newTodayChip.length === 2 && priceDropsChip.length === 2,
    `newTodayChip takes ${newTodayChip.length} arguments, priceDropsChip ${priceDropsChip.length}`
  );
}

// ---------------------------------------------------------------------------
// (2) The window is stated in words (§T33), and the label is stable.
// ---------------------------------------------------------------------------
{
  const chip = newTodayChip(506, 0);
  equal("(2) §T129 the value is the raw count", chip.value, 506);
  equal("(2) §T129 the visible label names the window", chip.label, "New (24h)");
  equal("(2) §T129 the scope says which set is counted", chip.scope, "in the index");
  check(
    "(2) §T129 the tooltip names the 24-hour window and the whole index",
    /24 hours/.test(chip.tooltip) && /whole index/.test(chip.tooltip),
    chip.tooltip
  );
  check(
    "(2) §T129 the tooltip says where the number comes from when it does",
    /server/.test(chip.tooltip),
    chip.tooltip
  );
  equal("(2) §T129 the window constant is 24h", BANNER_NEW_WINDOW_HOURS, 24);
}

// ---------------------------------------------------------------------------
// (3) The uncovered case is answered in words, never with a page number.
//
// On a backend that does not send `new_last_24h`, the chip goes BLANK — it must not fall back
// to the loaded page, which is the defect. The tooltip then says why it is blank.
// ---------------------------------------------------------------------------
{
  const uncovered = newTodayChip(null, 300);
  equal("(3) §T129 an uncovered count renders blank", uncovered.value, null);
  equal("(3) §T129 and the chip slot is empty", uncovered.chip, "");
  equal(
    "(3) §T129 the label stays, so the reader knows what is missing",
    uncovered.label,
    "New (24h)"
  );
  check(
    "(3) §T129 the tooltip names the reason, not a guess",
    /did not report/.test(uncovered.tooltip),
    uncovered.tooltip
  );
  check(
    "(3) §T129 the tooltip says it is deliberately not the page's count",
    /page's count/.test(uncovered.tooltip),
    uncovered.tooltip
  );
  // Out-of-range answers are treated as no answer rather than printed.
  equal("(3) §T129 a negative count is no answer", newTodayChip(-1, 0).value, null);
  equal("(3) §T129 NaN is no answer", newTodayChip(Number.NaN, 0).value, null);
  equal("(3) §T129 a blank price-drop count is blank too", priceDropsChip(null, 0).chip, "");
}

// ---------------------------------------------------------------------------
// (4) Singular/plural, and the honesty clause's three states.
// ---------------------------------------------------------------------------
{
  check(
    "(4) §T129 one row is not '1 listings'",
    !newTodayChip(1, 1).tooltip.includes("1 listings"),
    newTodayChip(1, 1).tooltip
  );
  check(
    "(4) §T129 a plural count reads as a sentence",
    /2 listings/.test(newTodayChip(2, 2).tooltip),
    newTodayChip(2, 2).tooltip
  );
  equal(
    "(4) §T129 an EMPTY page says zero rather than staying silent",
    newTodayChip(5, 0).tooltip.includes("none of them are on this page"),
    true
  );
  equal(
    "(4) §T129 a count larger than the page never claims 'all of them are here'",
    newTodayChip(5, 3).tooltip.includes("are on this page"),
    false
  );
  equal(
    "(4) §T129 the honesty clause never invents 'all'",
    newTodayChip(506, 300).tooltip.includes("all 506 of them are on this page"),
    false
  );
}

// ---------------------------------------------------------------------------
// (5) Price Drops: the same argument, the same function shape.
// ---------------------------------------------------------------------------
{
  const a = priceDropsChip(118, 60);
  const b = priceDropsChip(118, 0);
  equal("(5) §T129 Price Drops is the server count", a.value, 118);
  equal("(5) §T129 Price Drops does not change with the page", b.value, a.value);
  equal("(5) §T129 Price Drops reads the same on every page", b.chip, a.chip);
  equal("(5) §T129 its scope sentence is stable", b.scope, a.scope);
  equal("(5) §T129 the price-drop scope names the whole index", a.scope, "in the index");
  check(
    "(5) §T129 its tooltip names what it is not — the current page",
    /current page/.test(a.tooltip),
    a.tooltip
  );
  check(
    "(5) §T129 and names the filter it agrees with",
    /"Price Drops" filter serves/.test(a.tooltip),
    a.tooltip
  );
}

// ---------------------------------------------------------------------------
// (6) The evidence object `App.tsx` builds still produces the same two honest chips.
//
// `ScanProgress.newCount` / `.priceDropCount` are still carried (they paint the scan stage
// text and the in-flight progress line), but nothing may paint a chip from them. This pins the
// mapping, so a future reader can see both numbers come from the SERVER's window counts and
// that the page-shaped fields are only the honesty clause.
// ---------------------------------------------------------------------------
{
  const evidence: BannerEvidence = {
    newLast24h: 506,
    pageNewRows: 0,
    priceDrops: 118,
    pagePriceDropRows: 0,
  };
  equal(
    "(6) §T129 evidence → New Today",
    newTodayChip(evidence.newLast24h, evidence.pageNewRows).value,
    506
  );
  equal(
    "(6) §T129 evidence → Price Drops",
    priceDropsChip(evidence.priceDrops, evidence.pagePriceDropRows).value,
    118
  );
}

// ---------------------------------------------------------------------------
// (7) SOURCE ASSERTIONS — what `ScanBanner.tsx` renders, and what it no longer does.
//
// The check stage has no DOM, so the banner is asserted where it lives. Comments are stripped
// first (the §T51/§T112 rule): this card's own note *quotes* the word `Indexed` while
// explaining why the group went, and the raw file would then fail on its own explanation.
// ---------------------------------------------------------------------------
{
  const bannerSource = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "..", "components", "ScanBanner.tsx"),
    "utf8"
  );
  const blankKeepingNewlines = (text: string): string => text.replace(/[^\n]/g, "");
  const bannerRender = bannerSource
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, blankKeepingNewlines)
    .replace(/\/\*[\s\S]*?\*\//g, blankKeepingNewlines)
    .replace(/^[ \t]*\/\/.*$/gm, "");

  check(
    "(7) §T129 the banner no longer renders an `Indexed` group",
    !/Indexed/.test(bannerRender),
    "the loaded-page count is back in ScanBanner.tsx's telemetry row"
  );
  /**
   * **§T146 re-cut this assertion; it narrowed the row, it did not delete the guard.**
   *
   * §T129 pinned three chips in the telemetry row. The owner, 2026-12-14: *"The header is too
   * cramped, add the count of new and price drop to the filter price drops."* … *"3. just move it,
   * not copy/duplicte."* — so two of the three are gone from here and `Last pull` is what is left.
   *
   * What is still pinned, and why it is not weaker: the row exists, `Last pull` is still rendered
   * in it, and neither counted chip may come back — asserted as an ABSENCE now, with the presence
   * half moved to the panel (`(9)` below). Deleting the check instead would let a later card
   * re-mount the counts here without a failure.
   */
  // §T173 moved `Last pull` from the header chip row to the age line under the menu's Scan button
  // (`#scan-last-pull`). The property is unchanged — **the words survive, and neither counted chip
  // may come back** — only the element carrying it moved; `scanRow.test.ts` pins the new home.
  check(
    "(7) §T129/§T146/§T173 the surviving label is rendered and the counted ones are gone",
    /id="scan-last-pull"/.test(bannerRender) &&
      /Last pull: \$\{lastPullSentence\.chip\}/.test(bannerRender) &&
      !/newChip/.test(bannerRender) &&
      !/dropsChip/.test(bannerRender),
    "the last-pull age line is gone, or one of the two §T146 moved counts came back"
  );
  check(
    "(7) §T129/§T173 the Scan row still can shrink inside the menu panel",
    (() => {
      const row = bannerRender.match(/className="flex flex-wrap items-center[^"]*"/)?.[0] ?? "";
      return /min-w-0/.test(row) && /max-w-full/.test(row);
    })(),
    "§T46's no-overflow rule: the Scan row is gone or lost a class"
  );
  /**
   * **§T154 re-cut this assertion; it pinned the tooltip on BOTH faces of a chip that no longer
   * exists.** §T146 rendered the chip twice (a `<button>` face and a `<span>` face), so the
   * `title` appeared twice and the check demanded two. §T154 made Scan+Last pull ONE control,
   * one `<button>`, one `title` — the exact time rides the unified button's tooltip and both
   * halves stay reachable at every width (§T33). What is still pinned is the property, not the
   * count of faces: the component asks `lastPullChipTitle` for the sentence, puts it on the
   * button's `title`, and the button's accessible name is the full `scanButtonLabel`.
   */
  check(
    "(7/T162) the Scan button carries NO timestamp in label, title or aria-label (owner: remove last scan time from the title too); its tooltip states only why it may be disabled",
    !/lastPullChipTitle/.test(bannerRender) && !/scanButtonLabel/.test(bannerRender) &&
      /title=\{disabledTitle\}/.test(bannerRender) && /Scan listings/.test(bannerRender) &&
      /awaitingCaptcha/.test(bannerRender),
    "the last-scan time came back into the button label/title"
  );
  check(
    "(7) §T129/§T146 no counted chip is painted in ScanBanner, and none comes from a prop",
    // §T146 moved both counted chips to the filter panel. This is the half that must be TRUE on the
    // parent (`newTodayChip(` / `priceDropsChip(` were called here) so the card has a failing-first
    // assertion for the *move*, not only for the age wording.
    !/newTodayChip\(/.test(bannerRender) &&
      !/priceDropsChip\(/.test(bannerRender) &&
      !/\bnewCount\b/.test(bannerRender) &&
      !/\bpriceDropCount\b/.test(bannerRender) &&
      !/\btotalListings\b/.test(bannerRender),
    "ScanBanner still paints a count; §T146 moved both of them to the filter panel"
  );

  // `App.tsx` is the producer: no chip count may be derived from `listings.length`, which is the
  // page's size and not a fact about the library.
  const appRender = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "..", "App.tsx"), "utf8")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, blankKeepingNewlines)
    .replace(/\/\*[\s\S]*?\*\//g, blankKeepingNewlines)
    .replace(/^[ \t]*\/\/.*$/gm, "");
  check(
    "(7) §T129 no banner count is derived from `listings.length`",
    !/totalListings=\{listings\.length\}/.test(appRender) &&
      !/newCount=\{newTodayCount\}/.test(appRender) &&
      !/priceDropCount=\{priceDropsCount\}/.test(appRender),
    "App.tsx still hands the banner a number computed from the loaded page"
  );
  check(
    "(7) §T129/§T146 the panel is handed the tested evidence object, built once",
    // ONE object, built from `/api/listings/count` (see `refreshFeedWindowCount`) — never from
    // `listings`, `dedupedListings` or `filteredListings`. §T146 re-cut this line: the object is
    // still the one `bannerEvidence`, but it now reaches the UI through `filterCounts()` on the
    // `FilterBar` call rather than through the header's chip prop.
    /filterCounts=\{filterCounts\(bannerEvidence\)\}/.test(appRender) &&
      /newLast24h: feedNewLast24h/.test(appRender) &&
      /priceDrops: feedPriceDrops/.test(appRender),
    "App.tsx does not pass the server window counts the panel's badges need"
  );
  check(
    "(7) §T129 the `New (24h)` chip and the `New (24h)` filter are the same predicate",
    /newHours: newOnly \? BANNER_NEW_WINDOW_HOURS : null/.test(appRender) &&
      /new_hours=\$\{\s*BANNER_NEW_WINDOW_HOURS|BANNER_NEW_WINDOW_HOURS = 24/.test(
        readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "bannerStats.ts"), "utf8")
      ),
    "App.tsx does not ask the server for the 24h-scoped count when the filter is on"
  );
  /**
   * §T129 regression guard, written after the browser probe caught it: the producer read
   * `if (data?.new !== null)`, which is **true** when the key is absent (`undefined !== null`), so
   * it stored `null` on every old-shaped answer — and in the browser the chip then showed the
   * window total instead of its count. The rule every other count on that route follows is
   * `typeof x === "number"`; a key the server did not send leaves the previous value alone.
   */
  check(
    "(7) §T129/§T135 `new` is stored only when the server actually sent a number",
    // The RULE is what this pins, and it is unchanged: `typeof … === "number"`, never `!== null`
    // (`undefined !== null` is true, so that guard stores `null` for a key the server never sent).
    // §T135 moved the chip's read onto its own request, so the parsed body it guards is `chipBody`
    // now — a rename, not a relaxation: a `!== null` anywhere in the file still fails here.
    /typeof chipBody\.new === "number"/.test(appRender) && !/\.new !== null/.test(appRender),
    "App.tsx accepts a missing `new` as an answer (`undefined !== null` is true, so it stores null)"
  );
  /**
   * ---------------------------------------------------------------------------------------------
   * (8) §T130 — the chips move into the header, and the scope is a TOOLTIP, not words.
   *
   * The owner, 2026-12-10, answering §T129's two questions: *"I just don't want the border/frame
   * around it taking up more space than we need. Maybe we can move it and the page title to the
   * header?"* and, to the phone-height question, **"tooltip"**.
   *
   * So `in the index` stops being printed beside each number and lives only in the `title`, which is
   * what returns the row to one line at 375 px (§T129 measured 64 px with the words, 40 without).
   * The scope is not lost — it is one of the three things §T33 requires a reader be able to find,
   * and it is still in the tooltip's words, pinned above by blocks (2) and (5).
   * --------------------------------------------------------------------------------------------- */
  check(
    "(8) §T130/§T146 the scope is not printed beside the number any more (the owner chose the tooltip)",
    // §T146 moved the two counted chips to the panel, where `filterCountTitle()` is the `title` —
    // so the sentence "not printed, carried in the tooltip" is now asserted in block (9), against
    // the file the count moved to. What stays true here is the chip that remains.
    !/\.scope\}/.test(bannerRender),
    "the scope words are back in the row; §T130's answer was `tooltip`"
  );
  const appForHeader = appRender;
  const headerStart = appForHeader.indexOf("<header");
  const headerEnd = headerStart < 0 ? -1 : appForHeader.indexOf("</header>", headerStart);
  const headerSlice = headerStart < 0 || headerEnd < 0 ? "" : appForHeader.slice(headerStart, headerEnd);
  /**
   * **§T173 inverted this pair, on purpose, and the inversion is the card.** §T130 pinned
   * `TelemetryChips` as *the header's* telemetry and §T170 pinned it rendering there exactly once.
   * §T173 deleted the header's Scan trigger (so desktop does not end up with two
   * `#btn-scan-marketplaces`), which emptied that wrapper — and §T126 says an emptied component is
   * deleted, not parked. So the two assertions now read: **no telemetry in the header**, and **the
   * wrapper is declared nowhere**. The positive half — the age line exists, is described by the
   * button and says `never`/`unknown` honestly — lives in `scanRow.test.ts`.
   */
  check(
    "(8) §T130/§T173 the header renders NO telemetry any more (the row moved into the menu)",
    headerSlice.length > 0 && !/<TelemetryChips/.test(headerSlice) && !/scan-last-pull/.test(headerSlice),
    "a telemetry control is back in the header — with the menu's Scan row that is a duplicate"
  );
  check(
    "(8) §T130/§T126 `TelemetryChips` is gone from both files, not left declared",
    !/TelemetryChips/.test(bannerRender) && !/TelemetryChips/.test(appRender),
    "the emptied wrapper is still declared or imported somewhere"
  );
  check(
    "(8) §T130 the scan status parts are still mounted somewhere (they left the frame, not the page)",
    /id="btn-scan-marketplaces"/.test(bannerRender) &&
      /id="btn-open-solve-panel"/.test(bannerRender),
    "the Scan button or the CAPTCHA route went with the card"
  );

  // ---------------------------------------------------------------------------
  // (8b) §T154 — Scan and Last pull are ONE control. §T152 moved the Scan button beside
  // the `Last pull` chip as its sibling; the owner (2026-12-14) then asked to *combine*
  // them: one button whose label says when it last ran, with the wording (age vs exact)
  // a stored preference in Options, at BOTH widths, on the header title row's right side.
  // Pinned here: exactly one `#btn-scan-marketplaces` render (inside `ScanButton` (rendered by `TelemetryChips` on desktop),
  // never a second button anywhere), still fed `isScanning || awaitingCaptcha`, still
  // `max-w-full`, still saying `Pulling Marketplaces...` while it runs; the banner keeps
  // progress/CAPTCHA/blocked/stale and loses the button row it no longer owns. The old
  // §T152 pins that named `ScanButton` / `{children}` siblings are re-cut onto the
  // property they protected — one control, one row, not width-gated — not deleted.
  // ---------------------------------------------------------------------------
  {
    // §T173: the row this pinned is the Scan control's own box. The owner's second instruction was
    // *"show last pulled time in same row to the right of the scan button"*, so the two children
    // (button, age) sit in one `flex flex-wrap items-center` row — wrap is allowed, a fixed
    // breakpoint is not — and the row keeps `min-w-0` / `max-w-full` so a long age cannot widen the
    // 22rem menu panel (§T46's rule, one container deeper).
    const rowTag = bannerRender.match(/<div className="flex flex-wrap items-center[^"]*"/)?.[0] ?? "";
    check(
      "(8b) §T154/§T173 the unified control's row is one wrapping row that cannot overflow",
      /flex-wrap/.test(rowTag) && /min-w-0/.test(rowTag) && /max-w-full/.test(rowTag),
      `the Scan row lost its row shape or its no-overflow guard: ${rowTag || "(not found)"}`
    );
    const unifiedDef = bannerRender.slice(
      bannerRender.indexOf("export const ScanButton"),
      bannerRender.indexOf("export const ScanButton") + 4200
    );
    check(
      "(8b) §T154 the unified button carries its id exactly once, with max-w-full (§T112)",
      (bannerRender.match(/id="btn-scan-marketplaces"/g) ?? []).length === 1 &&
        /id="btn-scan-marketplaces"/.test(unifiedDef) &&
        /max-w-full/.test(unifiedDef),
      "the unified button id was renamed/duplicated or lost its max-w-full guard"
    );
    check(
      "(8b) §T154 ...and keeps its disabled rule and its running label",
      /disabled=\{isScanning \|\| awaitingCaptcha\}/.test(unifiedDef) &&
        unifiedDef.includes("Pulling Marketplaces...") && unifiedDef.includes("'Scan listings'") && !/buttonLabel/.test(unifiedDef) &&
        /isScanning \? 'Pulling Marketplaces\.\.\.' : 'Scan listings'/.test(unifiedDef),
      "the unified button changed its disabled rule or its labels"
    );
    check(
      "(8b) §T154 the old separate chip and its toggle are gone (one control, not two)",
      !/id="last-pull-chip"/.test(bannerRender) &&
        !/aria-pressed/.test(bannerRender) &&
        !/Last pull<\/span>/.test(bannerRender),
      "the §T146 chip toggle (or its trailing 'Last pull' words) is back beside the button"
    );
    const scanBannerAt = bannerRender.indexOf("export const ScanBanner");
    const scanBannerBody = scanBannerAt < 0 ? "" : bannerRender.slice(scanBannerAt);
    check(
      "(8b) §T154 the banner keeps progress/CAPTCHA/blocked/stale and owns no scan trigger",
      !/<ScanButton\b/.test(scanBannerBody) &&
        scanBannerBody.includes("progress.isScanning") &&
        scanBannerBody.includes("awaitingCaptcha") &&
        scanBannerBody.includes("blockedTargets.length > 0") &&
        scanBannerBody.includes("lastPullSentence.stale") &&
        scanBannerBody.includes("btn-open-solve-panel"),
      "the banner lost a strip it still owns, or kept a second scan trigger"
    );
    check(
      "(8b) §T154/§T173 App mounts the ONE Scan control once, in the menu, with the pull payload",
      (appRender.match(/<ScanButton\b/g) ?? []).length === 1 &&
        /<ScanButton[\s\S]{0,400}isScanning=\{scanProgress\.isScanning\}/.test(appRender) &&
        /<ScanButton[\s\S]{0,700}lastPull=\{lastPull\}/.test(appRender) &&
        /<ScanButton[\s\S]{0,1000}onTriggerScan=/.test(appRender) &&
        !/<TelemetryChips/.test(appRender) &&
        !/<ScanBanner[\s\S]{0,600}onTriggerScan/.test(appRender),
      "App does not mount the single Scan control with its props, or still renders a second one"
    );
    check(
      // §T173 replaces §T162's width split with the opposite rule, stated once: the menu's row is
      // NOT gated by any chrome flag, so it renders at BOTH widths. `headerCompact` is still in the
      // file (it shapes the header, §T172), which is why this asserts the gate's ABSENCE from the
      // Scan row rather than the flag's absence from the file.
      "(8b/T173) the menu's Scan row is NOT width-gated (one trigger at both widths)",
      !/chromeDisplayCompact\s*&&\s*scanButton/.test(appRender) &&
        !/headerCompact\s*&&\s*scanButton/.test(appRender) &&
        /\{scanButton\s*&&\s*\(/.test(appRender),
      "the menu Scan row is gated by a chrome flag again, so one width loses the trigger"
    );
  }

  check(
    "(7) §T129 the page-shaped new count is gone from App.tsx",
    !/const newTodayCount = useMemo/.test(appRender) && !/const priceDropsCount = useMemo/.test(appRender),
    "the per-page memos are still computing a chip number"
  );

  // -------------------------------------------------------------------------
  // (9) §T146 — ONE COUNT, ONE PLACE.
  //
  // The owner's revision the same day: *"3. just move it, not copy/dupilcate."* The counts left the
  // header and landed on the filters, so what has to be true is not "the number exists" but "the
  // number is DERIVED once and RENDERED once".
  //
  // Failing-first on the parent (`def6e23`): `filterCounts()` / `filterCountBadge()` /
  // `filterCountTitle()` do not exist (the import above fails to resolve), `FilterBar.tsx` renders no
  // count on either panel row, and `ScanBanner.tsx` still calls both chip helpers — so every check in
  // this block is red for a different reason, which is the point.
  // -------------------------------------------------------------------------
  {
    const filterBarRender = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), "..", "components", "FilterBar.tsx"),
      "utf8"
    )
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, blankKeepingNewlines)
      .replace(/\/\*[\s\S]*?\*\//g, blankKeepingNewlines)
      .replace(/^[ \t]*\/\/.*$/gm, "");
    const bannerSource = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), "..", "components", "ScanBanner.tsx"),
      "utf8"
    );

    // A representative evidence object: both counts reported, and one page slice.
    const evidence: BannerEvidence = {
      newLast24h: 506,
      pageNewRows: 506,
      priceDrops: 118,
      pagePriceDropRows: 60,
    };
    const counts = filterCounts(evidence);

    equal(
      "(9) §T146 the panel's new count IS the tested helper's number",
      counts.new.value,
      newTodayChip(evidence.newLast24h, evidence.pageNewRows).value
    );
    equal(
      "(9) §T146 the panel's price-drop count IS the tested helper's number",
      counts.priceDrops.value,
      priceDropsChip(evidence.priceDrops, evidence.pagePriceDropRows).value
    );
    equal("(9) §T146 the badge prints that number as text", filterCountBadge(counts.new), "506");
    equal("(9) §T146 and the drop badge", filterCountBadge(counts.priceDrops), "118");

    // `null` prints NOTHING — never a `0` (which would claim the filter serves no rows) and never a
    // page count (which is §T129's defect wearing a different hat).
    const uncovered = filterCounts({ ...evidence, newLast24h: null, priceDrops: null });
    equal("(9) §T146 a null count renders no badge at all", filterCountBadge(uncovered.new), "");
    equal("(9) §T146 -- for price drops too", filterCountBadge(uncovered.priceDrops), "");
    check(
      "(9) §T146 ...and the row still says why nothing is claimed",
      /did not report/.test(filterCountTitle(uncovered.new, "hint")),
      filterCountTitle(uncovered.new, "hint")
    );
    check(
      "(9) §T146 a covered count's title carries the filter's own hint AND the count's tooltip",
      /^hint /.test(filterCountTitle(counts.new, "hint")) &&
        /whole index/.test(filterCountTitle(counts.new, "hint")),
      filterCountTitle(counts.new, "hint")
    );

    // -- the render sites ------------------------------------------------
    check(
      "(9) §T146 the filter panel renders the count through the one helper",
      /filterCountBadge\(/.test(filterBarRender),
      "FilterBar.tsx prints no count beside the two switches"
    );
    check(
      "(9) §T146 the panel row's title carries the count's sentence, not a literal",
      /filterCountTitle\(/.test(filterBarRender),
      "the switch that now carries a number says nothing about what it counts"
    );
    check(
      "(9) §T146 FilterBar does not call the chip helpers itself",
      // One producer: the panel receives `FilterCounts`, it does not rebuild it. A second
      // `newTodayChip(` in this file would be the duplication the owner said not to create.
      !/newTodayChip\(/.test(filterBarRender) && !/priceDropsChip\(/.test(filterBarRender),
      "FilterBar.tsx derives a count a second time"
    );

    // -- exactly one render path per count ------------------------------
    equal(
      "(9) §T146 `FilterBar` is mounted exactly once in App.tsx",
      (appRender.match(/<FilterBar\b/g) ?? []).length,
      1
    );

    /**
     * **The header's two counted groups are GONE**, and this is the assertion the owner's revision
     * is about. The old render was three `<div>`s separated by two rules; §T146 leaves one, which
     * needs no rule beside it. Counting the separators is the cheapest way to pin "two groups left"
     * without a DOM: the parent has two (`w-px h-3.5 bg-slate-800`, New|Drops|Last pull), this tree
     * has none.
     */
    equal(
      "(9) §T146 the telemetry row no longer separates counted groups",
      (bannerRender.match(/w-px h-3\.5/g) ?? []).length,
      0
    );
    check(
      "(9) §T146 exactly one render path prints each count — the panel's",
      // The banner file must not format either number, and `App.tsx` must not pass `evidence` to
      // the header any more: it goes to `FilterBar`, which is the one place that renders it.
      !/newTodayChip\(/.test(bannerRender) &&
        !/priceDropsChip\(/.test(bannerRender) &&
        !/<TelemetryChips[^>]*evidence=/.test(appRender) &&
        /filterCounts=\{/.test(appRender),
      "a count is printed outside the filter panel, or the panel receives no counts at all"
    );
    check(
      "(9) §T146 the banner file keeps no dead import for the moved counts",
      // §T126's rule: an import with no reader is the defect class.
      !/from ['"]\.\.\/utils\/bannerStats['"]/.test(bannerSource),
      "ScanBanner.tsx still imports the chip helpers it no longer renders"
    );
    check(
      "(9) §T146 `newTodayChip(` has one call site in src/ — inside `filterCounts()`",
      // Two hits in `bannerStats.ts` once its comments are stripped (the definition and the one
      // call — this module's own docstring *names* the helper, which is why the raw file would read
      // three, the §T51/§T112 rule), and none anywhere a component could have painted it. A third
      // real call would be a second producer.
      (readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "bannerStats.ts"), "utf8")
        .replace(/\{\/\*[\s\S]*?\*\/\}/g, blankKeepingNewlines)
        .replace(/\/\*[\s\S]*?\*\//g, blankKeepingNewlines)
        .replace(/^[ \t]*\/\/.*$/gm, "")
        .match(/newTodayChip\(/g) ?? []).length === 2 &&
        !/newTodayChip\(/.test(appRender) &&
        !/newTodayChip\(/.test(filterBarRender) &&
        !/newTodayChip\(/.test(bannerRender),
      "a second producer of the `New (24h)` count exists"
    );
  }
}


  // ---------------------------------------------------------------------------
  // (8c) §T162 — Scan joins the burger menu on a phone; Last pull stays alone.
  // ---------------------------------------------------------------------------
  {
    const bannerRenderT162 = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "..", "components", "ScanBanner.tsx"), "utf8").replace(/\{\/\*[\s\S]*?\*\/\}/g, " ").replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^[ \t]*\/\/.*$/gm, "");
    const bannerRender = bannerRenderT162;
    const appJsxT162 = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "..", "App.tsx"), "utf8")
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, " ")
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(/^[ \t]*\/\/.*$/gm, "");
    check(
      "(8c) §T162 exactly one #btn-scan-marketplaces literal in ScanBanner.tsx (the shared button)",
      (bannerRender.match(/id="btn-scan-marketplaces"/g) ?? []).length === 1,
      "a second Scan copy was added in the banner"
    );
    check(
      "(8c/T162) ScanBanner exports ScanButton and NO LastPullChip (last-scan time removed, incl. mobile title)",
      /export const ScanButton/.test(bannerRender) && !/LastPullChip/.test(bannerRender),
      "LastPullChip (the removed time display) is back, or ScanButton is missing"
    );
    check(
      // §T173 reverses §T162's half of this check: the menu row is NOT conditioned on a chrome
      // flag (it renders at both widths), and the click still closes the menu before scanning
      // (§T142: a state change, never a handler-side history write).
      "(8c) §T162/§T173 AppMenu renders the Scan row ungated and closes the menu on activation",
      (() => {
        const menuAt = appJsxT162.indexOf('id="app-menu"');
        const blk = menuAt >= 0 ? appJsxT162.slice(menuAt) : "";
        return (
          blk.includes("scanButton") &&
          !/chromeDisplayCompact\s*&&\s*scanButton/.test(blk) &&
          appJsxT162.includes("<ScanButton") &&
          appJsxT162.includes("setIsMenuOpen(false)")
        );
      })(),
      "the menu Scan row is missing, gated by width again, or does not close first"
    );
    check(
      "(8c) §T162/§T173 no header Scan control, and no lastPullDisplay restored",
      !/<TelemetryChips/.test(appJsxT162) &&
        !/LastPullChip/.test(appJsxT162) &&
        !/lastPullDisplay|fi_last_pull_display/.test(appJsxT162),
      "a header control or §T154's stored preference came back with the time (§T173 does not restore it)"
    );
    check(
      "(8c) §T162 menu Scan onClick closes before invoking trigger (same onClose the scrim uses)",
      (() => { const at = appJsxT162.indexOf("<ScanButton"); const blk = at>=0 ? appJsxT162.slice(at, at+800) : ""; const h = blk.indexOf("=>"); const body = h>=0?blk.slice(h):blk; return (/onClose\(\)/.test(body) || body.includes("setIsMenuOpen(false)")) && /handleTriggerScan\(\)/.test(body) && (body.indexOf("setIsMenuOpen(false)") >=0 ? body.indexOf("setIsMenuOpen(false)") < body.indexOf("handleTriggerScan()") : body.indexOf("onClose()") < body.indexOf("onTriggerScan()")); })(),
      "menu Scan order wrong"
    );
    check(
      "(8c) §T162 your banner keeps CAPTCHA/progress/blocked/stale strips (none moved)",
      bannerRender.includes("btn-open-solve-panel") && bannerRender.includes("progress.isScanning") && bannerRender.includes("blockedTargets.length > 0"),
      "a banner strip moved with the button"
    );
  }

  // ---------------------------------------------------------------------------
  // (8d) §T170 — the header row's ITEM COUNT does not change at a breakpoint.
  //
  // The owner, 2026-12-23: *"the divider seperating monogram and scan listings moves the next
  // row when compacted, it shouldbe removed."* The defect was one element, measured at
  // `App.tsx:4356` on `main` @ `209e0a3`:
  //
  //     <span aria-hidden="true"
  //           className="hidden sm:block w-px h-4 bg-[#2b354c] shrink-0" />
  //
  // It was a **flex item of the header's telemetry row** carrying `hidden sm:block`, i.e. it
  // existed above 640 px and disappeared below it. A `display: none` child is not laid out and
  // does not receive a gap, so the row's item count -- and therefore every x-offset after the
  // span -- was a function of the viewport width. That is exactly "it moves the next row when
  // compacted".
  //
  // What is pinned here is the PROPERTY, not the missing line: no element in the header may be
  // breakpoint-visible-and-hidden while it sits in a flex row. Three assertions, each of which
  // is RED on the parent `209e0a3` because of that one span:
  //
  //   (a) no `hidden sm:block` element in the header (a display toggle on a flex item);
  //   (b) no 1-px-wide rule anywhere in the header (`w-px`, by element, not by mention);
  //   (c) no `bg-[#2b354c]` paint in the header -- the divider's own colour, which nothing else
  //       in this file uses as a fill (the burger button's *border* is a different utility).
  //
  // `hidden sm:inline` survives deliberately: it is the burger's word "Menu" inside a `<button>`,
  // so it changes a label's pixels and never the row's item count.
  //
  // The second half is the "and nothing else moved" half §7 asks for: `TelemetryChips` still
  // renders from the same feed-only fragment, exactly once in the header, and no separator was
  // invented to "compensate" for the deleted one.
  // ---------------------------------------------------------------------------
  {
    const appJsxT170 = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "..", "App.tsx"), "utf8")
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, " ")
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(/^[ \t]*\/\/.*$/gm, "");
    const headerAt = appJsxT170.indexOf("<header");
    const headerEndAt = headerAt < 0 ? -1 : appJsxT170.indexOf("</header>", headerAt);
    const header = headerAt < 0 || headerEndAt < 0 ? "" : appJsxT170.slice(headerAt, headerEndAt);
    check("(8d) §T170 App.tsx's header was read", header.length > 1000, "no <header>…</header> region");

    check(
      "(8d) §T170 no `hidden sm:block` item in the header (the row's item count must not follow the width)",
      !/\bhidden sm:block\b/.test(header),
      "a breakpoint-toggled flex item is back in the header; a row that gains and loses a child at 640 px moves everything after it when it compacts"
    );
    check(
      "(8d) §T170 no 1-px rule (`w-px`) in the header",
      !/[^a-z-]w-px[^a-z-]/.test(header),
      "a vertical rule is drawn in the header again -- §T170 removed the only one, because it was decoration"
    );
    check(
      "(8d) §T170 the divider's fill (`bg-[#2b354c]`) is not painted anywhere in the header",
      !/bg-\[#2b354c\]/.test(header),
      "the deleted divider's background is back in the header (as a fill, which is what it was)"
    );

    check(
      // §T173: the control this pinned is no longer in the header at all — it is the menu's Scan
      // row, at both widths. What §T170 was protecting is the *property* that a row's item count
      // must not follow the viewport; with no telemetry in this header there is nothing left here
      // for a breakpoint to toggle, and the property is re-checked below on what remains.
      "(8d) §T170/§T173 the header carries no telemetry item at all (so no item can follow the width)",
      !/<TelemetryChips/.test(header) && !/scan-last-pull/.test(header),
      "a telemetry item is back in the header; §T170's shift returns with it"
    );
    check(
      "(8d) §T170 nothing was added to 'compensate' for the deleted rule",
      // The row already carries its own gap; a spacer/margin/border/divide invented here would be
      // the rule re-added by a different name, and it would re-introduce exactly the shift. The
      // `w-px` / `bg-[#2b354c]` halves are asserted above; these are the structural ones.
      !/divide-/.test(header) && !/<TelemetryChips/.test(header),
      "a margin, spacer or divider was added to the header to replace the removed rule"
    );
    check(
      "(8d) §T170 the header's own controls are untouched (lockup, home button, menu)",
      /id="btn-header-home"/.test(header) &&
        /id="btn-app-menu"/.test(header) &&
        // §T169 RE-CUT: the wordmark is painted now, so the marker is the lockup's wordmark
        // span rather than §T111's `sr-only` copy. The property §T170 asserts is unchanged —
        // a header control would have gone with the divider — and it is this card's job to
        // keep the marker pointing at the control that still exists.
        /<span className=\{BRAND_LOCKUP\.wordmarkClasses\}>FuruIndex<\/span>/.test(header),
      "§T170 removed more than the divider: a header control went with it"
    );
  }

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} checks FAILED:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log(`bannerStats: ${checks} checks passed`);