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
 * The six tab buttons `App.tsx` rendered before §T51, taken from the `<nav>` this
 * card replaced. Written from the *old* markup, not from `DESTINATIONS`, so a
 * destination deleted from the array fails here instead of agreeing with itself.
 */
const PRE_TAB_BAR_TABS: { id: AppDestination; buttonId: string; label: string }[] = [
  { id: "feed", buttonId: "tab-btn-feed", label: "Unified Listings Feed" },
  { id: "catalog", buttonId: "tab-btn-catalog", label: "Brand Direct Links" },
  { id: "builder", buttonId: "tab-btn-builder", label: "Query Builder" },
  { id: "targets", buttonId: "tab-btn-targets", label: "Target Bookmarks" },
  { id: "notifier", buttonId: "tab-btn-notifier", label: "Notifier" },
  { id: "python", buttonId: "tab-btn-python", label: "Playwright Crawler Suite" },
];

for (const tab of PRE_TAB_BAR_TABS) {
  const spec = DESTINATIONS.find((candidate) => candidate.id === tab.id);
  check(`(b) the ${tab.id} tab is still a destination`, spec !== undefined);
  if (!spec) continue;
  equal(`(b) ${tab.id} keeps its pre-§T51 entry-point id`, spec.buttonId, tab.buttonId);
  check(
    `(b) ${tab.id}'s label still starts with its old tab text`,
    spec.label.startsWith(tab.label),
    `label is "${spec.label}", tab text was "${tab.label}"`
  );
}

// ---------------------------------------------------------------------------
// Every destination is named exactly once, with a unique, non-empty id.
// ---------------------------------------------------------------------------

const ids = DESTINATIONS.map((spec) => spec.id);
equal(
  `all ${PRE_TAB_BAR_TABS.length} tabs plus Options are listed`,
  ids.length,
  PRE_TAB_BAR_TABS.length + 1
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
  "builder",
  "targets",
  "notifier",
  "python",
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
  "Views holds the four working views in their pre-§T51 order",
  destinationsInGroup("work").map((spec) => spec.id),
  ["catalog", "builder", "targets", "notifier"]
);
check(
  "(c) Options is in the menu, in the System section",
  destinationsInGroup("admin").some((spec) => spec.id === "options")
);
check(
  "(c) the Playwright Crawler Suite (Local Venv Setup's destination) is still menu-reachable",
  destinationsInGroup("admin").some((spec) => spec.id === "python")
);
equal(
  "the System section is crawler suite then options",
  destinationsInGroup("admin").map((spec) => spec.id),
  ["python", "options"]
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
    "(a) the scan banner still offers the scan action and the coverage strip",
    /id="btn-scan-marketplaces"/.test(bannerSource) &&
      /<ScanCoverageStrip/.test(bannerSource),
    "the banner's behaviour must be untouched by §T51"
  );

  // (c) + (d): the header keeps one real action; the diagnostics moved out.
  check(
    '(d) the header still has the Track Item URL action',
    /id="btn-add-custom-listing"/.test(appSource) &&
      /onClick=\{\(\) => setIsAddModalOpen\(true\)\}/.test(appSource),
    "the add-listing modal trigger is missing from the header"
  );
  check(
    "(c) the backend status chip is no longer the header's own control",
    !/id="btn-header-backend-status"/.test(appSource),
    'id="btn-header-backend-status" is still in App.tsx'
  );
  check(
    "(c) Local Venv Setup is no longer a header button",
    !/<span>Local Venv Setup<\/span>/.test(appSource)
  );
  check(
    "(c) the Options page carries the backend status chip",
    /id="btn-options-backend-status"/.test(appSource)
  );
  check(
    "(c) the Options page links to the local setup walkthrough",
    appSource.includes('onClick={() => setSelectedTab("python")}')
  );
}

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\nnavigation: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} navigation assertion(s) failed`);
}

console.log(`navigation: ${checks} checks passed`);