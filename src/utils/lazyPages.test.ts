/**
 * Offline assertions for the **loading seam** — which destinations are deferred, and that the
 * routing table was not forked to do it (`perf/t178-bundle-split`, 2026-12-25).
 *
 * Same shape as `scanRow.test.ts` / `searchMode.test.ts` — pure data plus reads of the JSX files,
 * no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/lazyPages.test.ts
 *
 * ## What this file can and cannot see
 *
 * No DOM, and no bundler. "The initial chunk shrank" is a BUILD fact and it is proved by the two
 * `npm run build` runs recorded in `docs/tasks/T178.md` (574,983 → 471,966 bytes for the initial
 * chunk, four new page chunks). What a suite *can* see is the cause of that measurement, and that
 * is what is pinned here:
 *
 *   1. the feed is imported EAGERLY and the four rare destinations are `lazy()`;
 *   2. every lazy page is rendered inside a `Suspense` whose fallback is the shared panel surface,
 *      not a bare `<div>` and not an invented spinner;
 *   3. `titleFor()` / `DESTINATIONS` are the same table, with the same ids and labels — deferring a
 *      page changed *when its code arrives*, never what the app says about the place (§T178
 *      acceptance 2);
 *   4. the ids a lazy page owns are still in the module that draws it, so they exist once it has
 *      loaded (§T178 acceptance 2, second half).
 *
 * ## The failing-first proof
 *
 * On the parent (`main` @ `f87e65d`) every assertion in blocks (1)–(3) that reads `lazy` or
 * `Suspense` is red: `App.tsx` has no `lazy(` / `Suspense` at all, all six page components are
 * plain `import`s, and the Options markup is inline in `App.tsx` rather than in
 * `components/OptionsPage.tsx`.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  EAGER_DESTINATIONS,
  LAZY_DESTINATIONS,
  PAGE_FALLBACK_ID,
  PAGE_PANEL_CLASSES,
  isLazyDestination,
} from "./lazyPages";
import { DESTINATIONS, titleFor, type AppDestination } from "./navigation";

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

/**
 * A file's source with its comments blanked — or `""` when the file is not there.
 *
 * Tolerant on purpose: a move that deletes `components/OptionsPage.tsx` must produce a readable
 * failure per assertion, not one thrown `ENOENT` that hides the other sixty. That is also what
 * makes the failing-first run on the parent meaningful: the parent has no OptionsPage.tsx, so
 * every pin that reads it reports its own red line.
 */
const readSource = (rel: string): string => {
  try {
    return stripComments(readFileSync(resolve(srcRoot, rel), "utf8"));
  } catch {
    return "";
  }
};

const app = readSource("App.tsx");
const countOccurrences = (source: string, needle: string): number => source.split(needle).length - 1;

check("T178 App.tsx was read", app.length > 1000, "App.tsx missing");
// ---------------------------------------------------------------------------
// (1) THE PARTITION: the feed (and Catalog) eager, the four rare destinations lazy.
//
// The lists are total over `AppDestination` and disjoint — asserted against the list the app
// actually renders, so a destination added to `utils/navigation.ts` later cannot silently land in
// neither list.
// ---------------------------------------------------------------------------
const ALL_DESTINATIONS = DESTINATIONS.map((spec) => spec.id).sort();

equal(
  "T178 (1) the lazy and eager lists together are exactly every destination",
  [...LAZY_DESTINATIONS, ...EAGER_DESTINATIONS].sort(),
  ALL_DESTINATIONS
);
equal(
  "T178 (1) no destination is in both lists",
  LAZY_DESTINATIONS.filter((id) => EAGER_DESTINATIONS.includes(id)),
  []
);
check(
  "T178 (1) THE FEED IS NOT LAZY — it is the default route (§T51)",
  !isLazyDestination("feed") && EAGER_DESTINATIONS.includes("feed"),
  "the feed was deferred: that trades every visit's first paint for four rare pages"
);
check(
  "T178 (1) Catalog is not lazy either — the second menu entry, on the feed's own row data",
  !isLazyDestination("catalog")
);
equal(
  "T178 (1) the four rare destinations are the ones deferred",
  [...LAZY_DESTINATIONS].sort(),
  ["brands", "notifier", "options", "track"]
);
for (const id of LAZY_DESTINATIONS) {
  check(`T178 (1) isLazyDestination(${id}) is true`, isLazyDestination(id));
}

// ---------------------------------------------------------------------------
// (2) THE CAUSE, IN `App.tsx`: an eager import for the feed's own machinery, a `lazy()` for each
// deferred page. The components are named so a later card cannot defer one and leave the other.
// ---------------------------------------------------------------------------
const LAZY_PAGES: Array<{ component: string; module: string }> = [
  { component: "NotifierPanel", module: "./components/NotifierPanel" },
  { component: "BrandsPage", module: "./components/BrandsPage" },
  { component: "OptionsPage", module: "./components/OptionsPage" },
  { component: "TrackItemPage", module: "./components/TrackItemPage" },
];

for (const page of LAZY_PAGES) {
  check(
    `T178 (2) ${page.component} is created with lazy()`,
    new RegExp(`const ${page.component} = lazy\\(`).test(app),
    `${page.component} is not lazy() — it is back in the initial bundle`
  );
  check(
    `T178 (2) ${page.component}'s loader names ${page.module} statically`,
    app.includes(`import("${page.module}")`),
    `the loader for ${page.component} is missing or is not a static specifier (Vite cannot split it)`
  );
  check(
    `T178 (2) ${page.component} has no eager import any more`,
    !new RegExp(`import \\{ ${page.component} \\} from`).test(app),
    `${page.component} still has a top-level import, so both copies would load`
  );
}

// The feed's own components must stay eager. `FilterBar` is the strongest signal — it is the
// toolbar the feed paints on every load — and the three card shapes are the rows themselves.
for (const component of ["FilterBar", "ListingCard", "ListingCompactCard", "ListingRow"]) {
  check(
    `T178 (2) ${component} is still imported EAGERLY (the feed must not be delayed)`,
    new RegExp(`import \\{ ${component} \\} from`).test(app) &&
      !new RegExp(`const ${component} = lazy\\(`).test(app),
    `${component} became lazy — the feed's first paint now waits on a chunk`
  );
}

// ---------------------------------------------------------------------------
// (3) THE SUSPENSE SEAM: one per lazy destination, and every one of them uses the shared panel
// fallback. A `Suspense` with a bare `<div>` fallback, or one that swallowed the whole `<main>`,
// would either flash an unstyled box or blank the feed while a rare page loads.
// ---------------------------------------------------------------------------
equal(
  "T178 (3) App.tsx has one Suspense per lazy destination",
  countOccurrences(app, "<Suspense fallback={<PageFallback"),
  LAZY_DESTINATIONS.length
);
for (const id of LAZY_DESTINATIONS) {
  check(
    `T178 (3) the ${id} page is rendered inside its own Suspense`,
    (() => {
      const at = app.indexOf(`{selectedTab === "${id}" && (`);
      if (at < 0) return false;
      const arm = app.slice(at, app.indexOf(`{selectedTab === "`, at + 10));
      // The arm must open a Suspense and close it before the next guard: one page, one seam.
      return /^\s*<Suspense[^>]*>/.test(arm.slice(arm.indexOf("(") + 1)) &&
        countOccurrences(arm, "<Suspense") === 1 &&
        countOccurrences(arm, "</Suspense>") === 1;
    })(),
    `${id}'s page is mounted outside a Suspense, so React would throw while the chunk loads`
  );
}
check(
  "T178 (3) the feed is NOT inside a Suspense (it is eager, so it has nothing to wait for)",
  (() => {
    const at = app.indexOf('{selectedTab === "feed" && (');
    if (at < 0) return false;
    const nextGuard = app.indexOf('{selectedTab === "catalog" && (', at);
    const feedArm = nextGuard < 0 ? app.slice(at) : app.slice(at, nextGuard);
    return !/<Suspense/.test(feedArm);
  })(),
  "the feed was wrapped in Suspense — an eager page in a Suspense is a fallback that can only flash"
);

// The fallback's own surface: the shared constant, not a literal class string and not a spinner.
check(
  "T178 (3) the fallback is drawn on PAGE_PANEL_CLASSES",
  /className=\{PAGE_PANEL_CLASSES\}/.test(app),
  "the fallback invented its own surface instead of the panel the pages already use"
);
check(
  "T178 (3) the fallback carries PAGE_FALLBACK_ID, so it can be told from the page",
  /id=\{PAGE_FALLBACK_ID\}/.test(app),
  "the fallback has no id — a probe cannot tell the wait apart from the page"
);
check(
  "T178 (3) the fallback announces itself as a status (§T33: a wait is stated, not implied)",
  /role="status"/.test(app),
  "the fallback is a silent box"
);
check(
  "T178 (3) the fallback names the page that is coming",
  /PageFallback label="Options"/.test(app) &&
    /PageFallback label="Notifier"/.test(app) &&
    /PageFallback label="Brands"/.test(app) &&
    /PageFallback label="Track Item URL"/.test(app),
  "a fallback does not say which page is loading, so the reader cannot tell the click worked"
);

// The panel surface must be the one a real card uses — copied, not invented (§T127's rule).
{
  const optionsPage = readSource("components/OptionsPage.tsx");
  check(
    "T178 (3) PAGE_PANEL_CLASSES is the surface Options' own cards use",
    optionsPage.includes(PAGE_PANEL_CLASSES),
    "the fallback's class string is not the panel a real card draws — a spinner invented for one screen"
  );
  check(
    "T178 (3) the surface carries the themed hex tokens, not a new colour",
    /\bbg-\[#141824\]/.test(PAGE_PANEL_CLASSES) && /\bborder-\[#232a3b\]/.test(PAGE_PANEL_CLASSES),
    `the surface is ${PAGE_PANEL_CLASSES}; it must be an existing, theme-overridden pair`
  );
}
// ---------------------------------------------------------------------------
// (4) THE ROUTING TABLE IS NOT FORKED (§T178 acceptance 2).
//
// `titleFor()` and `DESTINATIONS` are `utils/navigation.ts`'s, untouched: the labels, the entry
// point ids, the menu groups and the ORDER are the pre-§T178 values. This block pins them as data
// so a lazy conversion that renamed an id or reordered the menu fails here rather than at a user.
// ---------------------------------------------------------------------------
equal(
  "T178 (4) titleFor() still names all six places, in menu order, unchanged",
  DESTINATIONS.map((spec) => titleFor(spec.id)),
  [
    "Unified Listings Feed",
    "Brand Links & Pulls",
    "Notifier",
    "Brands",
    "Track Item URL",
    "Options",
  ]
);
equal(
  "T178 (4) DESTINATIONS keeps its order, ids, labels and entry-point ids",
  DESTINATIONS.map((spec) => [spec.id, spec.buttonId, spec.label]),
  [
    ["feed", "tab-btn-feed", "Unified Listings Feed"],
    ["catalog", "tab-btn-catalog", "Brand Links & Pulls"],
    ["notifier", "tab-btn-notifier", "Notifier"],
    ["brands", "tab-btn-brands", "Brands"],
    ["track", "tab-btn-track", "Track Item URL"],
    ["options", "menu-btn-options", "Options"],
  ]
);
check(
  "T178 (4) App.tsx still derives the header title from titleFor(selectedTab)",
  /titleFor\(selectedTab\)/.test(app),
  "the header stopped calling titleFor(), so its title can disagree with the menu"
);
check(
  "T178 (4) the menu still receives selectedTab as its current entry",
  /selected=\{selectedTab\}/.test(app),
  "the menu's current tag is no longer driven by selectedTab"
);
check(
  "T178 (4) the lazy conversion added no second routing table",
  !/LAZY_TITLES|LAZY_LABELS|lazyTitleFor|lazyLabelFor/.test(app) &&
    !/LAZY_TITLES|LAZY_LABELS|lazyTitleFor|lazyLabelFor/.test(readSource("utils/lazyPages.ts")),
  "a parallel title/label table was added beside DESTINATIONS — the §T51 defect in a new shape"
);
// `lazyPages.ts` must DELEGATE its type to the routing module rather than restating the union.
{
  const seam = readSource("utils/lazyPages.ts");
  check(
    "T178 (4) lazyPages.ts takes its ids from navigation.ts's union, not a copy",
    /import type \{ AppDestination \} from "\.\/navigation"/.test(seam) &&
      !/"feed"\s*\|\s*"catalog"/.test(seam),
    "the seam re-declared the destination union, so the two can drift"
  );
}
// ---------------------------------------------------------------------------
// (5) THE IDS A LAZY PAGE OWNS ARE IN THE MODULE THAT DRAWS IT.
//
// §T178 acceptance 2's second half: "every `#btn-*` / `#select-*` a lazy page owns must still
// exist once it has loaded". A move that dropped an id would pass every count in the tree — the id
// would simply be gone — so the ids are pinned here, each to the file that renders it.
// ---------------------------------------------------------------------------
const OWNED_IDS: Array<{ file: string; ids: string[] }> = [
  {
    file: "components/OptionsPage.tsx",
    ids: [
      "options-view",
      "options-appearance",
      "options-captcha-policy-statement",
      "btn-options-backend-status",
      "btn-options-check-backend",
      "btn-options-solve-captcha",
      "btn-options-resume-captcha",
    ],
  },
  { file: "components/BrandsPage.tsx", ids: ["brands-view", "input-brand-filter"] },
  { file: "components/NotifierPanel.tsx", ids: ["notifier-view"] },
  { file: "components/TrackItemPage.tsx", ids: ["track-item-view"] },
];
for (const page of OWNED_IDS) {
  const source = readSource(page.file);
  check(`T178 (5) ${page.file} was read`, source.length > 500, `${page.file} missing`);
  for (const id of page.ids) {
    check(
      `T178 (5) ${page.file} still renders #${id}`,
      source.includes(`id="${id}"`),
      `#${id} is gone from ${page.file} — the page loads but a control a reader uses is not there`
    );
  }
}

// The theme radios: the ids come from `THEME_OPTIONS`, so the page must iterate that list rather
// than hand-write three buttons. That is what keeps the palette and the ids in one place.
{
  const optionsPage = readSource("components/OptionsPage.tsx");
  check(
    "T178 (5) Options iterates THEME_OPTIONS for its #btn-theme-* radios",
    optionsPage.includes("THEME_OPTIONS.map") && optionsPage.includes("id={option.buttonId}"),
    "the theme radios were hand-written on the moved page — the ids and the list can now drift"
  );
}

// ---------------------------------------------------------------------------
// (6) THE PAGE DOES NOT FETCH OR HOLD STATE ON ITS OWN, so deferring it cannot defer a poll or a
// request, and mounting it late cannot start a second copy of one.
//
// This is the constraint that makes the split SAFE rather than merely smaller: the app's own state
// (`theme`, `backendStatus`, `scanProgress`, the CAPTCHA fields) stays in `App.tsx` and the page
// receives it as props.
// ---------------------------------------------------------------------------
{
  const optionsPage = readSource("components/OptionsPage.tsx");
  check(
    "T178 (6) OptionsPage takes every value as a prop — no app state or network of its own",
    /export const OptionsPage: React\.FC<OptionsPageProps>/.test(optionsPage) &&
      !/\buseState\b|\bfetch\(|\bnotifierApi\b/.test(optionsPage),
    "the moved page reaches for state or the network itself, so it is not safe to mount late"
  );
  check(
    "T178 (6) App.tsx still owns the CAPTCHA, theme and backend state the page renders",
    /const \[showSolvePanel, setShowSolvePanel\] = useState/.test(app) &&
      /const \[theme, setTheme\] = useState/.test(app) &&
      /const \[backendStatus, setBackendStatus\] = useState/.test(app),
    "the state moved into the chunk with the page, which defers the status poll's writes too"
  );
  check(
    "T178 (6) the auto-open path is still not gated on `selectedTab` (§T112's trap)",
    /autoOpenedCaptchaRef/.test(app) &&
      !/selectedTab === "options"\s*&&[^}]{0,120}setShowSolvePanel/.test(app),
    "a `selectedTab === \"options\"` guard was added to the auto-open path"
  );
}

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`lazyPages: ${failures.length} of ${checks} check(s) FAILED\n`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log(`lazyPages: ${checks} checks passed`);