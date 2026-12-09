/**
 * Offline assertions for the app's navigation map (TASKS.md §T51).
 *
 * Same shape as `columns.test.ts` / `interleave.test.ts` — pure data in, pure data
 * out, no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/navigation.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * What this pins is §T51 acceptance (b): *every destination that existed as a tab
 * before the card is reachable from the menu, and each still has its own view.*
 * The menu itself is JSX, which these assertions cannot render — so they assert the
 * two facts the JSX is built from: the list contains every destination exactly
 * once with a unique entry-point id, and `App.tsx` still has one panel per
 * destination. The JSX reads the array, so a destination cannot be in the list
 * and missing from the menu without a failing assertion here.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AppDestination,
  DEFAULT_DESTINATION,
  DESTINATIONS,
  MENU_GROUPS,
  destinationFor,
  destinationsInGroup,
  selectedMenuEntry,
  titleFor,
} from "./navigation";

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
// (b) Every pre-§T51 tab is a destination, and nothing was quietly dropped.
// ---------------------------------------------------------------------------

/**
 * The tab buttons `App.tsx` rendered before §T51, taken from the `<nav>` this
 * card replaced. Written from the *old* markup, not from `DESTINATIONS`, so a
 * destination deleted from the array fails here instead of agreeing with itself.
 *
 * **§T102 removed TWO of the six: `targets` and `python`.** This is the one place
 * that removal is *written down* rather than silently mirrored, which is exactly
 * what the paragraph above is for: the rows went red the moment the destinations
 * were deleted, the red was read, and the rows came out in the same commit. The
 * loop below is untouched — no `continue` was widened and no `check` was dropped —
 * so a destination deleted without this edit still fails here.
 *
 * **§T103 removed a third: `builder`.** The Query Builder page is collapsed into
 * Brands, so `"builder"` is gone from `AppDestination`, from `DESTINATIONS` and from
 * `App.tsx`'s `DESTINATION_ICONS`. Its row went red here first (three checks: the
 * destination, the entry-point id, the label), and the row came out in the same
 * commit — again with the loop untouched. A destination deleted without this edit
 * still fails here, which is the whole point of the pin.
 */
const PRE_TAB_BAR_TABS: { id: AppDestination; buttonId: string; label: string }[] = [
  { id: "feed", buttonId: "tab-btn-feed", label: "Unified Listings Feed" },
  // §T106: the text below is the page's OLD name and stays here on purpose. The array is
  // written from the old markup, so its job is to name what used to exist — deleting the old
  // text once the label moved would make this pin agree with whatever `DESTINATIONS` says,
  // which is the one thing it exists to prevent. The rename is recorded as a NAMED
  // exception in `RENAMED_SINCE_PRE_TAB_BAR` below, not as a silent edit.
  { id: "catalog", buttonId: "tab-btn-catalog", label: "Brand Direct Links" },
  { id: "notifier", buttonId: "tab-btn-notifier", label: "Notifier" },
];

/**
 * The one documented rename, and the reason it is an exception rather than a changed row.
 *
 * **§T100 rebuilt the page; §T106 renamed it.** "Brand Direct Links" named the page's old
 * life as a grid of TWO hand-built links per brand. After §T100 it is six platform rows per
 * brand, a PULL on every row, and a brand list read live from `GET /api/brands` — so the old
 * label named a subset and said nothing about the pulls. §T100 left the label alone *because
 * this file pinned it*, which is why the rename is its own card and why the pin is recut here
 * rather than removed.
 *
 * For a renamed tab the label is not allowed to "still start with" the old text — it must be
 * **exactly** the new name, so changing the label to anything else (including back to the old
 * text) still fails. `id` and `buttonId` are untouched and continue to be pinned by the
 * destination/entry-point checks above and by the `EVERY_DESTINATION` mirror below: §T51's
 * rule is that a rename touches the LABEL only, because `catalog` is the `selectedTab` value
 * and `tab-btn-catalog` is the DOM id a bookmarklet uses.
 */
const RENAMED_SINCE_PRE_TAB_BAR: Partial<Record<AppDestination, string>> = {
  catalog: "Brand Links & Pulls", // was "Brand Direct Links" — the user's choice, 2026-11-27
};

for (const tab of PRE_TAB_BAR_TABS) {
  const spec = DESTINATIONS.find((candidate) => candidate.id === tab.id);
  check(`(b) the ${tab.id} tab is still a destination`, spec !== undefined);
  if (!spec) continue;
  equal(`(b) ${tab.id} keeps its pre-§T51 entry-point id`, spec.buttonId, tab.buttonId);
  const renamedTo = RENAMED_SINCE_PRE_TAB_BAR[tab.id];
  if (renamedTo !== undefined) {
    // The named exception: exact equality in both directions, so this pin still bites — a
    // label that drifted to something else fails, and so does a revert to `tab.label`.
    equal(`(b) ${tab.id}'s label is the §T106 name (was "${tab.label}")`, spec.label, renamedTo);
  } else {
    check(
      `(b) ${tab.id}'s label still starts with its old tab text`,
      spec.label.startsWith(tab.label),
      `label is "${spec.label}", tab text was "${tab.label}"`
    );
  }
}

// ---------------------------------------------------------------------------
// Every destination is named exactly once, with a unique, non-empty id.
// ---------------------------------------------------------------------------

const ids = DESTINATIONS.map((spec) => spec.id);
/**
 * §T74 added the Brands page and §T99 added the Track Item URL page, so the count is
 * now the pre-§T51 tabs, plus Options (§T51), plus Brands (§T74), plus Track Item URL
 * (§T99). Written out rather than `ids.length + 1` so a card that adds a destination
 * has to come here and say so — which is the whole assertion.
 *
 * **§T99 changed `+2` to `+3`** (and its label), the one count assertion that card
 * touched. `track` is an **addition**: nothing was removed from the menu.
 *
 * **§T102 is the mirror case, and the arithmetic did not move.** It removed two
 * destinations (`targets`, `python`), and both sides of this `equal` fell by two —
 * `PRE_TAB_BAR_TABS` above lost the same two rows — so `+3` is still right and the
 * menu is now **7** destinations, not 9. That is why this file still pins a
 * *relationship* rather than a bare `9`: a constant here would have had to be
 * edited blind, and the relation is what catches a one-sided deletion.
 *
 * **§T103 is the next removal, and again the arithmetic does not move.** It deleted
 * `builder`, and both sides of this `equal` fell by one — `PRE_TAB_BAR_TABS` above lost
 * the same row — so `+3` is still correct and the menu is now **6** destinations. (The
 * `+3` is a constant because the three *additions* — Options, Brands, Track Item URL —
 * are not in `PRE_TAB_BAR_TABS`; a removal is absorbed by that list shrinking.)
 */
equal(
  `all ${PRE_TAB_BAR_TABS.length} tabs plus Options, Brands and Track Item URL are listed`,
  ids.length,
  PRE_TAB_BAR_TABS.length + 3
);
equal("the id list has no duplicates", ids.length, new Set(ids).size);
for (const spec of DESTINATIONS) {
  check(`${spec.id} has a non-empty label`, spec.label.trim().length > 0);
  check(`${spec.id} has a non-empty entry-point id`, spec.buttonId.trim().length > 0);
}
const buttonIds = DESTINATIONS.map((spec) => spec.buttonId);
equal("entry-point ids are unique", buttonIds.length, new Set(buttonIds).size);

// The whole `AppDestination` union, written out: `destinationFor()` is total only
// if every member has a row, and this is the list of members.
const EVERY_DESTINATION: AppDestination[] = [
  "feed",
  "catalog",
  // §T103: `"builder"` removed. The Query Builder is gone (collapsed into Brands), so
  // this hand-written mirror loses the same member the union did — which is what this
  // list is for: a union member with no row still fails the `equal` below.
  "notifier",
  // §T74: the Brands page. Added here as well as in the array above, because this
  // list is the hand-written mirror that catches a union member with no row.
  "brands",
  // §T99: the Track Item URL page (the add-a-listing form, moved off the header).
  "track",
  "options",
];
equal("DESTINATIONS covers every AppDestination", [...ids].sort(), [...EVERY_DESTINATION].sort());
for (const id of EVERY_DESTINATION) {
  equal(`destinationFor("${id}") returns the ${id} row`, destinationFor(id).id, id);
  equal(`titleFor("${id}") is the ${id} label`, titleFor(id), destinationFor(id).label);
}

// ---------------------------------------------------------------------------
// The menu structure: Views + System, feed as the default, options reachable.
// ---------------------------------------------------------------------------

equal("the feed is still the default landing view", DEFAULT_DESTINATION, "feed");
equal("the feed is not an entry in the menu body", selectedMenuEntry("feed"), null);
for (const id of EVERY_DESTINATION.filter((candidate) => candidate !== "feed")) {
  equal(`"${id}" is marked current when it is the selected tab`, selectedMenuEntry(id), id);
}

const inGroups = MENU_GROUPS.flatMap((group) =>
  destinationsInGroup(group.group).map((spec) => spec.id)
);
equal(
  "every non-default destination appears in exactly one menu section",
  [...inGroups].sort(),
  EVERY_DESTINATION.filter((id) => id !== "feed").sort()
);
equal("there is no duplicate inside the menu sections", inGroups.length, new Set(inGroups).size);
equal(
  "(f) Views holds the working views in order, with Brands (§T74) and Track Item URL (§T99) appended",
  destinationsInGroup("work").map((spec) => spec.id),
  // §T102 removed "targets"; §T103 removed "builder". What is left is four working
  // views in declaration order — the order `§T51`/`§T74`/`§T99` pinned, minus the two
  // removals. Written out (not derived) so a card that reorders or re-adds has to come
  // here and say so.
  ["catalog", "notifier", "brands", "track"]
);
check(
  "(c) Options is in the menu, in the System section",
  destinationsInGroup("admin").some((spec) => spec.id === "options")
);
// §T102: the second assertion that used to sit here pinned `python` as "Playwright
// Crawler Suite (Local Venv Setup's destination) is still menu-reachable". Both the
// destination and the page are gone, so it is **removed**, not inverted: unlike §T99's
// header button there is no surviving feature behind it to guard, and asserting the
// absence of a menu id would restate the array it is derived from. The count assertion
// above already proves nothing was quietly dropped, and the panel scan below proves
// no orphaned view is still rendered.
equal(
  "(c) the System section holds Options alone (§T102 removed the crawler suite)",
  destinationsInGroup("admin").map((spec) => spec.id),
  ["options"]
);

// ---------------------------------------------------------------------------
// (b) static half: App.tsx still renders one panel per destination.
// ---------------------------------------------------------------------------

/**
 * The panel count is read out of `App.tsx` rather than from the array, because the
 * failure this guards against is a destination with a menu row and no view. A menu
 * entry that opens nothing is worse than a missing tab: it looks reachable.
 *
 * `import.meta.url` resolves under `tsx` from the repo root (the `test:utils`
 * script runs `tsx src/utils/navigation.test.ts`), and the relative walk is from
 * `src/utils/` to `src/`, mirroring the bundler's own resolution.
 */
{
  const here = dirname(fileURLToPath(import.meta.url));
  const appSource = readFileSync(resolve(here, "..", "App.tsx"), "utf8");
  const selectedTabs = new Set(
    Array.from(appSource.matchAll(/selectedTab === "([a-z]+)"/g), (match) => match[1])
  );
  for (const spec of DESTINATIONS) {
    check(
      `(b) App.tsx renders a view for "${spec.id}"`,
      selectedTabs.has(spec.id),
      `no \`selectedTab === "${spec.id}"\` panel in App.tsx`
    );
  }
  equal(
    "App.tsx renders a panel for exactly the listed destinations",
    [...selectedTabs].sort(),
    [...ids].sort()
  );

  // The `selectedTab` union must *be* the `AppDestination` union: a value added to
  // one and not the other compiles, and then the header title lies.
  check(
    "(b) App.tsx types selectedTab with AppDestination",
    /useState<\s*AppDestination\s*>/.test(appSource),
    "expected `useState<AppDestination>(DEFAULT_DESTINATION)`"
  );
  check(
    "(b) App.tsx starts on DEFAULT_DESTINATION",
    /useState<\s*AppDestination\s*>\(\s*DEFAULT_DESTINATION\s*\)/.test(appSource)
  );

  // (a): the hero copy is gone from the feed's above-the-fold banner.
  const bannerSource = readFileSync(resolve(here, "..", "components", "ScanBanner.tsx"), "utf8");
  /** Strip block comments (`{/* … *\/}`) and whole-line `//` comments. */
  const stripComments = (source: string): string =>
    source
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
      .replace(/^\s*\/\/.*$/gm, "");

  /**
   * The rendered JSX, comments removed. The removal of the hero is *explained* in
   * the code next to it, and that explanation necessarily quotes the removed text —
   * so a plain substring search over the file would fail on the card's own note.
   * What §T51 is about is what reaches the screen, so the comment is not evidence.
   * A `//` inside a string literal or a URL survives (only line-leading comments go).
   */
  const bannerJsx = stripComments(bannerSource);
  check(
    "(a) the scan banner no longer renders the hero heading",
    !/Unified Multi-Marketplace Ingestion Feed/i.test(bannerJsx),
    "the banner still renders the §T51 red-box heading"
  );
  check(
    "(a) the scan banner no longer renders the Live Ingestion badge",
    !/Live Ingestion/i.test(bannerJsx),
    "the banner still renders the §T51 red-box badge"
  );
  check(
    "(a) the scan banner no longer renders the marketplace blurb",
    !/Real-time feed aggregating/i.test(bannerJsx)
  );
  check(
    "(a) the scan banner still offers the scan action",
    /id="btn-scan-marketplaces"/.test(bannerSource),
    "the banner's behaviour must be untouched by §T51"
  );
  // §T99 removed the banner's "Scan coverage by platform" strip: the per-pill scan
  // state in `FilterBar.tsx` already says the same thing, next to the count it
  // describes. The banner keeps its progress line and its CAPTCHA state.
  check(
    "(a) the scan banner no longer renders the coverage strip (§T99)",
    !/ScanCoverageStrip/.test(bannerJsx) && !/Scan coverage by platform/i.test(bannerJsx),
    "the §T30 coverage strip is still rendered inside the banner"
  );

  // -------------------------------------------------------------------------
  // §T112 — three removals/moves, each of which must not take a neighbour with it.
  //
  // The user asked for the "pill frame surrounding scan/pull listings" to come off,
  // the CAPTCHA panel to move to Options, and the exchange rate to be dropped from the
  // banner. Every one of those is a *removal*, and a removal is exactly the change a
  // future edit re-adds by accident — so the absence is pinned here, not just the
  // presence of what replaced it.
  //
  // **Comments are stripped before every assertion below**, and that is the §T51
  // lesson applied again: each removal is *explained* in the code next to it, and the
  // explanation has to quote the thing that was removed (`exchangeRate`,
  // `border-[#1e2536] rounded-xl px-3.5`, `<CaptchaPanel`). A plain substring search
  // over the raw file would fail on the card's own note. `stripComments` above handles
  // `{/* … *\/}` and line-leading `//`; this adds the JSDoc forms, because §T112's notes
  // in `ScanBanner.tsx` are docstrings rather than JSX comments.
  // -------------------------------------------------------------------------
  const renderOnly = (source: string): string =>
    stripComments(source).replace(/\/\*[\s\S]*?\*\//g, "");
  const bannerRender = renderOnly(bannerSource);
  const appRender = renderOnly(appSource);

  // (1) The INNER frame is gone; the OUTER card is not.
  //     The frame was one class string (`bg-[#0c0f17] border border-[#1e2536]
  //     rounded-xl px-3.5 py-2`). Asserting the absence of that exact triple is what
  //     separates "the box came off" from "the banner was deleted", so the next checks
  //     hold the *other* end: the card and the chips both survive.
  check(
    "(1) §T112 the inner pill frame is gone from the banner",
    !/border-\[#1e2536\]\s+rounded-xl\s+px-3\.5/.test(bannerRender),
    "the chip-row frame (border[#1e2536]/rounded-xl/px-3.5) is still rendered"
  );
  check(
    "(1) §T112 the telemetry chips themselves are still rendered",
    /id="scan-banner-telemetry"/.test(bannerRender) &&
      /Indexed/.test(bannerRender) &&
      /New Today/.test(bannerRender) &&
      /Price Drops/.test(bannerRender) &&
      /Last pull/.test(bannerRender),
    "removing the frame must not remove the chips it framed"
  );
  // §T46's no-overflow rule has to survive the removal: the chips row keeps `flex-wrap`
  // AND `min-w-0`, the two halves that stopped the 391px intrinsic width from making the
  // page 418px wide. Losing either re-opens the bug the frame's padding used to absorb.
  {
    const telemetryRow = bannerRender.match(/id="scan-banner-telemetry"[^>]*/)?.[0] ?? "";
    check(
      "(1) §T112 the chips row kept flex-wrap + min-w-0 (§T46's no-overflow rule)",
      /flex-wrap/.test(telemetryRow) && /min-w-0/.test(telemetryRow),
      `the row that must wrap is: ${telemetryRow || "(not found)"}`
    );
  }
  check(
    "(1) §T112 the OUTER banner card is retained",
    /rounded-2xl p-5/.test(bannerRender),
    "the banner card itself was removed -- only the inner frame was meant to go"
  );

  // (2) The exchange rate is not printed here any more. `FilterBar` is now the one place.
  check(
    "(2) §T112 the banner no longer mentions the exchange rate at all",
    !/exchangeRate/.test(bannerRender) && !/HKD\/JPY/.test(bannerRender),
    "an `exchangeRate` reference (prop or chip) is still rendered by ScanBanner.tsx"
  );
  /**
   * **§T121 re-cut this assertion; it did not delete it.** §T112 pinned the §T57 freshness badge
   * (`#fx-rate-freshness`) as *the* place the rate is shown, because deleting the banner's copy had
   * left it as the one reader. §T119 then put the rate's age in the burger menu
   * (`#fx-rate-updated-at`), and the owner answered with *"if last refresh in burger, then no need
   * pill next to active currency/yen swap/toggle"* — so the badge is gone and the menu line is what
   * must now exist.
   *
   * The property being pinned is unchanged and is the reason this is a re-cut rather than a removal:
   * **the rate must be stated somewhere.** Moving the assertion to the new id keeps that guarantee
   * while following the element; asserting only the *absence* of the old id would let a future card
   * delete both readers and still pass.
   */
  const appForRate = readFileSync(resolve(here, "..", "App.tsx"), "utf8");
  check(
    "(2) §T121 the rate's age is stated in the menu, where the picker is",
    /id="fx-rate-updated-at"/.test(appForRate),
    "no `#fx-rate-updated-at` in App.tsx -- the rate's age is stated nowhere"
  );
  check(
    "(2) §T121 the toolbar no longer restates the rate's verdict",
    !/id="fx-rate-freshness"/.test(
      readFileSync(resolve(here, "..", "components", "FilterBar.tsx"), "utf8")
    ),
    "the delegated `#fx-rate-freshness` badge is back in FilterBar beside the number"
  );

  // (3) The solve panel moved to the Options view; the feed must not render it, and the
  //     banner must still offer a way to reach it (a challenge with no route to the panel
  //     is the failure this card was told to avoid).
  {
    // Slice each view out of the JSX by its own `selectedTab === "…"` guard, so the
    // assertion is about *which view* mounts the panel rather than where in the file it
    // happens to sit.
    const viewSlice = (id: string, nextMarker: string): string => {
      const start = appSource.indexOf(`{selectedTab === "${id}" && (`);
      if (start < 0) return "";
      const end = appSource.indexOf(nextMarker, start);
      return end < 0 ? appSource.slice(start) : appSource.slice(start, end);
    };
    const feedView = viewSlice("feed", `{selectedTab === "catalog" && (`);
    const optionsView = viewSlice("options", `</main>`);
    check(
      "(3) §T112 the feed view no longer mounts CaptchaPanel",
      feedView.length > 0 && !/<CaptchaPanel/.test(feedView),
      "the solve panel is still mounted in the feed view"
    );
    check(
      "(3) §T112 the Options view mounts CaptchaPanel",
      optionsView.length > 0 && /<CaptchaPanel/.test(optionsView),
      `Options slice was ${optionsView.length} chars and did not contain <CaptchaPanel`
    );
    check(
      "(3) §T112 the feed's banner navigates to Options AND opens the panel",
      // Both halves are load-bearing, and the browser probe measured both failure
      // modes: navigating alone left the panel shut on Options (a second click needed),
      // opening alone left it unrendered because the feed no longer mounts it.
      /onOpenSolve=\{\(\) => \{[\s\S]{0,200}goToDestination\("options"\)[\s\S]{0,120}setShowSolvePanel\(true\)[\s\S]{0,20}\}\}/.test(
        feedView
      ) && /id="btn-open-solve-panel"/.test(bannerRender),
      "the banner must both navigate to Options and open the panel, or a challenge is announced with no working route"
    );
    // The trap this card names: the auto-open path must NOT be switched to Options-only,
    // and — because the panel now lives in Options — it must *navigate* there, or it
    // sets a flag nothing renders while the feed is on screen. Read the code around the
    // one line that opens the panel on a new challenge and require both halves.
    const anchor = "autoOpenedCaptchaRef.current !== pending.token";
    const autoOpenAt = appRender.indexOf(anchor);
    const autoOpenBlock =
      autoOpenAt < 0 ? "" : appRender.slice(autoOpenAt, autoOpenAt + 600);
    check(
      "(3) §T112 auto-open still fires and reaches the Options panel",
      autoOpenAt >= 0 &&
        /setShowSolvePanel\(true\)/.test(autoOpenBlock) &&
        /goToDestination\("options"\)/.test(autoOpenBlock) &&
        !/selectedTab/.test(autoOpenBlock),
      autoOpenAt < 0
        ? "the auto-open anchor (autoOpenedCaptchaRef vs pending.token) is gone from App.tsx"
        : "auto-open either stopped opening the panel, stopped navigating to Options (so nothing renders it while the feed is on screen), or was gated on selectedTab"
    );
  }

  // -------------------------------------------------------------------------
  // §T120 — CAPTCHA help is OFF and **nothing in the UI can turn it on**.
  //
  // The owner, 2026-12-03: *"the captcha toggle should be moved to options page and left
  // as off for now since the function is backlogged indefinitely"* and *"yes, it should be
  // off at the moment without option to turn on since it is not implemented."*
  //
  // Two separate properties, and the difference between them is the whole card:
  //   (i)  **nothing can SET it** — no control at all, and specifically no *disabled*
  //        control either, because a greyed-out toggle still claims the feature exists;
  //   (ii) **the state is stated in WORDS**, because an absent control with no explanation
  //        is indistinguishable from a control somebody lost (§T33).
  //
  // Comments are stripped before every assertion, exactly as §T112's block above does:
  // this card's own notes necessarily *quote* the removed id, the removed prop and the
  // removed endpoint, so a plain substring search over the raw file would fail on the
  // explanation rather than on the code. `renderOnly` (above) strips `{/* … *\/}`,
  // line-leading `//` and `/** … *\/` docblocks.
  // -------------------------------------------------------------------------
  {
    const bannerForPolicy = renderOnly(
      readFileSync(resolve(here, "..", "components", "ScanBanner.tsx"), "utf8")
    );

    // (i-a) The control is gone from the banner, and it was not merely greyed out.
    //       Asserting the ABSENCE of the id is what catches a re-introduction in either
    //       state, because `disabled` and `onClick` live on the same element as the id.
    check(
      "(i) §T120 the banner renders no `#btn-captcha-policy` control",
      !/btn-captcha-policy/.test(bannerForPolicy),
      "the CAPTCHA-help toggle is back in ScanBanner.tsx"
    );
    // A disabled control is the specific mis-fix the owner ruled out, so it is named
    // rather than implied: a `disabled` attribute near the word CAPTCHA is the shape a
    // "hide it without deleting it" change would take.
    check(
      "(i) §T120 there is no DISABLED CAPTCHA-help control either",
      !/<button[^>]*disabled[^>]*>[\s\S]{0,400}CAPTCHA help/i.test(bannerForPolicy) &&
        !/CAPTCHA help[\s\S]{0,400}<button[^>]*disabled/i.test(bannerForPolicy),
      "a greyed-out CAPTCHA-help button is still a claim that the feature exists"
    );
    // The props existed only to paint and drive that button; a prop with no reader is the
    // dead input §T112 removed (`exchangeRate`). `captchaPolicy` survives in App.tsx as
    // SERVER state, so this rejects a *pass*, not the identifier.
    check(
      "(i) §T120 the banner is not passed the policy, and cannot set it",
      !/captchaPolicy\s*[=:]/.test(bannerForPolicy) &&
        !/onToggleCaptchaPolicy/.test(bannerForPolicy),
      "ScanBanner.tsx still declares or destructures captchaPolicy/onToggleCaptchaPolicy"
    );

    // (i-b) The app never asks the backend for a headed, human-solvable browser. Both query
    //       parameters are asserted because they were set together: `allow_captcha` alone
    //       would still let the backend pause for a challenge the UI cannot show.
    check(
      "(i) §T120 the scan request sends no `allow_captcha` parameter",
      !/allow_captcha/.test(appRender),
      "App.tsx still puts `allow_captcha` on the scan request"
    );
    check(
      "(i) §T120 the scan request sends no `headed` parameter",
      !/scanParams\.set\(\s*["']headed["']/.test(appRender),
      "App.tsx still asks for a headed browser"
    );
    check(
      "(i) §T120 the app has no `POST /api/captcha/policy` call",
      !/\/api\/captcha\/policy/.test(appRender),
      "App.tsx still writes the CAPTCHA policy endpoint"
    );

    // (ii) The statement, in words, in the Options card beside the untouched solve panel.
    //      Sliced by the `selectedTab === "options"` guard so the assertion is about *which
    //      view* says it, not about where the string happens to sit in the file.
    const optionsStartForPolicy = appRender.indexOf('{selectedTab === "options" && (');
    const optionsForPolicy = optionsStartForPolicy < 0 ? "" : appRender.slice(optionsStartForPolicy);
    check(
      "(ii) §T120 the Options card says CAPTCHA help is not implemented, in words",
      /not implemented yet/i.test(optionsForPolicy),
      `the Options slice was ${optionsForPolicy.length} chars and never says "not implemented"`
    );
    check(
      "(ii) §T120 the statement says a challenge is skipped automatically",
      /skipped automatically/i.test(optionsForPolicy),
      "the Options card does not say what happens to a challenge instead"
    );
    check(
      "(ii) §T120 the statement says the control returns when the hand-off is built",
      /when the\s+hand[- ]off is built/i.test(optionsForPolicy),
      "the card does not say the control is a deferral rather than a deletion"
    );
    // The solve panel §T112 moved here is untouched: the statement must be ADDED beside it,
    // not swapped for it.
    check(
      "(ii) §T120 the solve panel and its button are untouched",
      /id="btn-options-solve-captcha"/.test(optionsForPolicy) &&
        /<CaptchaPanel/.test(optionsForPolicy),
      "the §T112 solve surface was changed by a card that was told not to touch it"
    );
    // The statement is TEXT, not a control: the block that carries the words must not
    // contain a button/input/select. This is what separates "stated in words" (§T33) from
    // "a disabled switch with a caption", which the owner rejected.
    {
      const statement = optionsForPolicy.match(
        /id="options-captcha-policy-statement"[^>]*>([\s\S]{0,700}?)<\/p>/
      )?.[1] ?? "";
      check(
        "(ii) §T120 the statement is words, not a (possibly disabled) control",
        statement.length > 0 && !/<(button|input|select|textarea)[\s>]/.test(statement),
        statement.length === 0
          ? "no `#options-captcha-policy-statement` paragraph in the Options view"
          : "the CAPTCHA-help statement contains an interactive element -- that is a control wearing a caption"
      );
    }

    // (ii-b) The honest-reporting half, and why it is pinned rather than assumed: the
    //        backend's `_CAPTCHA_ALLOWED` is a per-process global, so it CAN be ON while
    //        this UI never asked. Deleting the poll's adoption line would make the UI say
    //        "OFF" while the backend is ON — the §T68/§T93/§T107 defect class. What must
    //        NOT exist is a second writer; the poll is allowed to be the only one.
    check(
      "(ii) §T120 the status poll still adopts the server's policy (honest reporting)",
      /setCaptchaPolicy\(\s*st\.captcha_policy\s*\)/.test(appRender),
      "the poll stopped adopting `st.captcha_policy`, so the UI can claim OFF while the backend is ON"
    );
    const captchaPolicyWriters = Array.from(
      appRender.matchAll(/setCaptchaPolicy\(([\s\S]{0,40}?)\)/g),
      (match) => match[1].trim()
    );
    check(
      "(ii) §T120 the ONLY writer of captchaPolicy is the server's answer",
      captchaPolicyWriters.length === 1 && captchaPolicyWriters[0] === "st.captcha_policy",
      `writers found: ${JSON.stringify(captchaPolicyWriters)} -- a second writer is a turn-on control`
    );
  }

  // (c) + (d): the header keeps no add-a-listing control of its own.
  //
  // §T99: the "Track Item URL" header button and the dialog it opened are gone — the
  // feature is the `track` menu destination. The old assertion is **inverted** rather
  // than deleted, so the arrangement cannot come back by accident; the reachability
  // half (a menu entry, a rendered page, the one shared form) is asserted below.
  check(
    "(d) the header no longer has a Track Item URL button (§T99)",
    !/id="btn-add-custom-listing"/.test(appSource) && !/setIsAddModalOpen/.test(appSource),
    "the old add-listing header button (or its modal flag) is still in App.tsx"
  );
  check(
    "(d) Track Item URL is reachable as a menu destination (§T99)",
    DESTINATIONS.some((spec) => spec.id === "track") &&
      /selectedTab === "track"/.test(appSource) &&
      /<TrackItemPage/.test(appSource),
    "no menu entry, view or page component for the add-a-listing form"
  );
  {
    // The form itself: **one** definition, rendered by the page, submitting to the
    // handler `App.tsx` already owned. A page with no form would be a menu entry that
    // opens nothing — the exact failure §T51's panel assertions guard against.
    const formSource = readFileSync(
      resolve(here, "..", "components", "TrackItemForm.tsx"),
      "utf8"
    );
    const pageSource = readFileSync(
      resolve(here, "..", "components", "TrackItemPage.tsx"),
      "utf8"
    );
    check(
      "(d) the page renders the one shared form, and the form has the URL field",
      /<TrackItemForm/.test(pageSource) && /type="url"/.test(formSource),
      "the page does not render TrackItemForm, or the form lost its URL input"
    );
    // `App.tsx` **passes** the handler to the page — that is the wiring, not a copy.
    // What must not come back is a second `<form>` of its own: the fields, their ids
    // and their labels live in `TrackItemForm.tsx` and nowhere else.
    check(
      "(d) the form is not duplicated: App.tsx renders no add-listing <form>",
      !/<form onSubmit=\{handleAddCustomListing\}/.test(appSource) &&
        !/Listing URL<\/label>/.test(appSource),
      "App.tsx still holds its own copy of the add-listing fields"
    );
  }
  check(
    "(c) the backend status chip is no longer the header's own control",
    !/id="btn-header-backend-status"/.test(appSource),
    'id="btn-header-backend-status" is still in App.tsx'
  );
  // §T102: the header half of the old assertion is kept verbatim — Local Venv Setup
  // must never be a header button again — and the Options half is **inverted**: that
  // page used to offer the jump (`#btn-options-local-setup` → `setSelectedTab("python")`)
  // and its destination no longer exists, so the control and its prose panel are gone.
  // The pinned fact is the removal, not the old arrangement, because the old
  // arrangement is now unbuildable: `"python"` is not in `AppDestination`.
  check(
    "(c) Local Venv Setup is not a header button and not an Options control (§T102)",
    !/<span>Local Venv Setup<\/span>/.test(appSource) &&
      !/id="btn-options-local-setup"/.test(appSource),
    "a Local Venv Setup control is still rendered, and the page behind it is gone"
  );
  check(
    "(c) the Options page carries the backend status chip",
    /id="btn-options-backend-status"/.test(appSource)
  );
  check(
    "(c) nothing links to the deleted local-setup walkthrough (§T102)",
    !/setSelectedTab\("python"\)/.test(appSource) &&
      !/local setup walkthrough/i.test(appSource),
    "App.tsx still points at the Playwright crawler suite page"
  );
  check(
    "(d) neither deleted page still renders (§T102)",
    !/selectedTab === "targets"/.test(appSource) &&
      !/selectedTab === "python"/.test(appSource),
    "a panel for a deleted destination is still in App.tsx"
  );

  // -------------------------------------------------------------------------
  // §T79: the header title block is the way home.
  //
  // The block used to be plain markup, so from a non-feed view the burger menu was
  // the only route back. These assertions pin the five things that make it a real
  // control rather than a `<div onClick>`: it is a `<button type="button">`, the
  // tile + name + badge are all inside it, it is named for its destination, it
  // selects the feed through the *same* handler the menu entries call, and it holds
  // no second interactive element. `App.tsx` is stripped of comments first — this
  // card's own note beside the markup quotes the tag it wrote, so the note is not
  // evidence of what renders (the same rule §T51 applied to the banner).
  // -------------------------------------------------------------------------

  const appJsx = stripComments(appSource);
  /** The title block as rendered: `<button id="btn-header-home">` through its `</button>`. */
  const homeButton = appJsx.match(/<button[^>]*id="btn-header-home"[\s\S]*?<\/button>/);
  check(
    "(c) the header title block is a button (#btn-header-home)",
    homeButton !== null,
    "no `<button … id=\"btn-header-home\">` in App.tsx's rendered markup"
  );
  const homeMarkup = homeButton ? homeButton[0] : "";
  /** What the button renders, minus its own tags. */
  const homeInner = homeMarkup.replace(/^<button[^>]*>/, "").replace(/<\/button>$/, "");

  check(
    '(c) it is a real <button type="button">, not a div with an onClick',
    /^<button[^>]*type="button"/.test(homeMarkup),
    "the title block must be a native button so Enter/Space work without a key handler"
  );
  /**
   * §T111 **re-cut** this assertion rather than deleting it. It used to require all three of
   * `JDF`, `Furugiya Index` and `Unified Multi-Platform` inside the button (§T99's rename of
   * `JAPANESE DESIGNER TRACKER` to `Furugiya Index` is still in the second of them).
   *
   * The user's ask — *"The title of the page along with the pill count can be removed"* — removed
   * the painted wordmark and the `Unified Multi-Platform` badge from the header. What the pin
   * asserts now is the part the removal was NOT allowed to take:
   *
   * - the **tile** still leads the button, so `#btn-header-home` still has a visible hit target;
   * - the **name** is still inside it, because it is carried as `sr-only` text and as the `<h1>`'s
   *   `aria-label` — the page's title survives the declutter (§T111 acceptance (d));
   * - the **badge** is *inverted*: it must NOT be back in the header. It is still rendered in
   *   Options' "About this build" panel, where it describes the build rather than the page, and
   *   that copy is deliberately kept.
   */
  check(
    "(a) the tile and the (unpainted) name are inside the button",
    homeInner.includes("JDF") && homeInner.includes("Furugiya Index"),
    "the tile or the page name renders outside #btn-header-home"
  );
  check(
    "(a) the header no longer paints the Unified Multi-Platform badge (§T111)",
    !homeInner.includes("Unified Multi-Platform"),
    "the removed header badge is back inside the home button"
  );
  check(
    "(a) the kept copy of the badge is the one in Options' About-this-build panel (§T111)",
    /About this build[\s\S]{0,1200}Unified Multi-Platform/.test(appJsx),
    "the badge was removed from BOTH places, but only the header's was in scope"
  );
  check(
    "(d) the title block button names its destination",
    /aria-label="Go to the listings feed"/.test(homeMarkup),
    "the button has no aria-label, so a screen reader announces the title as a link-less blob"
  );
  check(
    "(a)+(b) it selects the feed through the same handler the menu entries call",
    /onClick=\{\(\) => goToDestination\(DEFAULT_DESTINATION\)\}/.test(homeMarkup),
    "the title block must call `goToDestination(DEFAULT_DESTINATION)`, not set state its own way"
  );
  check(
    "(b) the menu renders from the same `selectedTab` the title block sets",
    /<AppMenu[\s\S]*?selected=\{selectedTab\}/.test(appJsx) &&
      /onSelect=\{goToDestination\}/.test(appJsx),
    "the menu's current-entry tag would not follow a title-block click"
  );
  check(
    "(c) the title block holds no second interactive element",
    !/<(button|a|input|select|textarea)[\s>]/.test(homeInner),
    "a nested control is both invalid HTML and a second, competing hit target"
  );
  check(
    "(c) the title block holds phrasing content only (no <p> inside the button)",
    !/<p[\s>]/.test(homeInner),
    "a <p> inside a <button> is invalid and reflows the header"
  );
  check(
    "(c) the title block is still the page's <h1>",
    /<h1[^>]*>\s*<button[^>]*id="btn-header-home"/.test(appJsx),
    "the app name must stay the one heading of the page"
  );
  check(
    "(e) the title block hints at clickability: pointer cursor, hover and focus-visible ring",
    /cursor-pointer/.test(homeMarkup) &&
      /hover:bg-/.test(homeMarkup) &&
      /focus-visible:ring-/.test(homeMarkup),
    "a control with no pointer/hover/focus affordance reads as a dead label"
  );

  // (e): nothing else in the header moved — the title block is still left of the
  // actions, and the actions keep their order and their ids.
  //
  // §T99: the middle action is gone (the add-a-listing button became the `track`
  // page), so the order is now **title block, then the burger**. The assertion is
  // re-cut rather than dropped: it still pins that the title block leads the row and
  // that the burger is the header's right-hand action.
  const homeAt = appJsx.indexOf('id="btn-header-home"');
  const menuAt = appJsx.indexOf('id="btn-app-menu"');
  check(
    "(e) the header keeps its order: title block, then the burger §T99",
    homeAt > 0 && menuAt > homeAt,
    `positions were home=${homeAt}, menu=${menuAt}`
  );
  check(
    "(e) the header has exactly one action button left: the burger §T99",
    appJsx.indexOf('id="btn-add-custom-listing"') === -1 &&
      appJsx.indexOf('id="btn-header-backend-status"') === -1,
    "a removed header control is still rendered"
  );

  // -------------------------------------------------------------------------
  // §T111b: the where-am-I bar states the view's NAME and no number.
  //
  // The pill the user pointed at — *"the pill next to the Unified Listings Feed"*, a
  // `1955` in a `rounded-full bg-blue-500/20` capsule — is gone, and so is its
  // catalogue twin, because both were counts the page already states in a sentence
  // that says what it counts (the pager's "Page 1 of N" / "Loaded X of Y", and the
  // Brand Links summary from `GET /api/brands`). This is §T74's own rule — *no
  // second, differently-sourced number in the chrome* — applied to the other views.
  //
  // Pinned on the rendered JSX (comments stripped), so the note that explains the
  // removal cannot satisfy it: a marker for the two capsule classes next to the two
  // counts is what would have to come back.
  // -------------------------------------------------------------------------

  /** The where-am-I bar: from its container `div` to the closing tag of its inner row. */
  const barStart = appJsx.indexOf("where-am-i");
  const barFromMenu = appJsx.indexOf('id="btn-app-menu"');
  const barSlice = barStart >= 0 ? appJsx.slice(barStart) : appJsx.slice(barFromMenu);
  /** A `rounded-full` capsule anywhere in the bar is the shape the user called a pill. */
  check(
    "(f) the where-am-I bar renders no count pill (§T111b)",
    !/rounded-full/.test(barSlice.slice(0, 2000)),
    "a rounded-full count capsule is back in the where-am-I bar"
  );
  check(
    "(f) the bar still names the current view, so removing the pill did not remove the label (§T111b)",
    /titleFor\(selectedTab\)/.test(barSlice.slice(0, 2000)),
    "the bar no longer renders the view's name — the pill was removed along with the label"
  );
  check(
    "(f) the feed's count is still stated by the pager, not by the chrome (§T111b)",
    /Loaded\{\s*\" \"\s*\}/.test(appJsx) && /searchPagerLabel\(/.test(appJsx),
    "the number the pill carried is now stated nowhere"
  );
}

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\nnavigation: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} navigation assertion(s) failed`);
}

console.log(`navigation: ${checks} checks passed`);