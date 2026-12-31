/**
 * Offline assertions for the `Sold last` display option (TASKS.md §T189).
 *
 * Same shape as `conditionFilter.test.ts` / `soldState.test.ts` — pure data in, pure data out, no
 * DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/soldLast.test.ts
 *
 * **The failing-first proof.** On the parent commit `src/utils/soldLast.ts` does not exist, so no
 * import below resolves and every check is red. The switch is also absent from `FilterBar.tsx` and
 * `?sold_last=` is absent from `src/utils/feedSearch.ts`, so the source assertions are red too.
 *
 * What this pins:
 *
 * 1. the chip's words are **state-stating** (§T139) and its default is OFF;
 * 2. the flag reaches `/api/listings` **and** the predicate's dep list, and the ORDER is the
 *    server's — there is no `.sort()` comparator in `App.tsx` for it (§T93/§T124);
 * 3. the flag never reaches `/api/listings/count` (a count is order-independent, §T93);
 * 4. **`SORT_OPTIONS` is untouched** — the owner excluded the sort menu;
 * 5. `Hide Sold` (`matchesSoldFilter`) and the sold badge are untouched — the two rules stay apart.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { SORT_KEYS, SORT_OPTIONS } from "./sortOptions";
import { DEFAULT_SOLD_FILTER, matchesSoldFilter } from "./soldState";
import { searchQueryParams, feedCountRequests } from "./feedSearch";
import {
  DEFAULT_SOLD_LAST,
  SOLD_LAST_CHIP_ID,
  SOLD_LAST_GLYPH,
  SOLD_LAST_STORAGE_KEY,
  readSoldLastPreference,
  soldLastGlyph,
  soldLastHint,
  soldLastLabel,
  soldLastPreferenceOrDefault,
  soldLastQuery,
  toggleSoldLast,
} from "./soldLast";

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

/** Strip comments so a source assertion cannot be satisfied by a sentence about the code. */
const stripComments = (text: string): string =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");

const readSource = (rel: string): string =>
  stripComments(readFileSync(resolve(srcRoot, rel), "utf8"));

const app = readSource("App.tsx");
const filterBar = readSource("components/FilterBar.tsx");
const feedSearch = readSource("utils/feedSearch.ts");

check("T189 App.tsx was read", app.length > 1000, "App.tsx missing");
check("T189 FilterBar.tsx was read", filterBar.length > 1000, "FilterBar.tsx missing");
check("T189 feedSearch.ts was read", feedSearch.length > 1000, "feedSearch.ts missing");
// ---------------------------------------------------------------------------
// 1. the words: state, not action (§T139), and OFF by default
// ---------------------------------------------------------------------------

equal("T189 the default is OFF", DEFAULT_SOLD_LAST, false);

equal("T189 the resting face names the state (sold keep their place)", soldLastLabel(false), "Sold in place");
equal("T189 the pressed face names the state (sold last)", soldLastLabel(true), "Sold last");
check(
  "T189 the two faces differ (a one-constant label is the §T139 defect)",
  soldLastLabel(false) !== soldLastLabel(true),
  `both read ${JSON.stringify(soldLastLabel(true))}`
);
check(
  "T189 the label states a state, not an action (no imperative verb)",
  !/^(Hide|Show|Move|Sort)\b/i.test(soldLastLabel(false)) && !/^(Hide|Show|Move|Sort)\b/i.test(soldLastLabel(true)),
  `${soldLastLabel(false)} / ${soldLastLabel(true)}`
);

equal("T189 the glyph pair is the row's own", SOLD_LAST_GLYPH, { off: "○", on: "⊘" });
equal("T189 the glyph follows the state", [soldLastGlyph(false), soldLastGlyph(true)], ["○", "⊘"]);
check(
  "T189 the tooltip says the order is the server's, in both states",
  /server/i.test(soldLastHint(true)) && /server/i.test(soldLastHint(false)),
  "the tooltip does not say where the order comes from"
);
check(
  "T189 the tooltip states the whole-feed scope, not the page",
  /whole feed/i.test(soldLastHint(true)) && /across pages|every page/i.test(soldLastHint(true)),
  soldLastHint(true)
);

// ---------------------------------------------------------------------------
// 2. persistence: fi_ key, strict reader, off on junk
// ---------------------------------------------------------------------------

equal("T189 the key follows the fi_ convention", SOLD_LAST_STORAGE_KEY, "fi_sold_last");
equal("T189 a missing key is off", readSoldLastPreference(null), false);
equal("T189 an absent value is off", readSoldLastPreference(undefined), false);
equal("T189 an explicit JSON true is on", readSoldLastPreference("true"), true);
equal("T189 an explicit JSON false is off", readSoldLastPreference("false"), false);
equal("T189 a corrupt value is off", readSoldLastPreference("{"), false);
equal("T189 an empty string is off", readSoldLastPreference(""), false);
equal("T189 junk is off", readSoldLastPreference("banana"), false);

equal("T189 a working reader reports a stored true", soldLastPreferenceOrDefault(() => "true"), true);
equal("T189 a working reader reports a missing key as off", soldLastPreferenceOrDefault(() => null), false);
equal(
  "T189 a throwing reader falls back to off (a throw in useState unmounts the tree, §T84)",
  soldLastPreferenceOrDefault(() => {
    throw new Error("private mode");
  }),
  false
);

equal("T189 one click flips the switch", [toggleSoldLast(false), toggleSoldLast(true)], [true, false]);

// ---------------------------------------------------------------------------
// 3. the query flag: rows only, absent when off, never on the count route
// ---------------------------------------------------------------------------

equal("T189 the flag is undefined when the switch is off", soldLastQuery(false), undefined);
equal("T189 the flag is true when the switch is on", soldLastQuery(true), true);

equal(
  "T189 off: the rows' query string is byte-identical to the parent's",
  searchQueryParams({ q: "needle", brand: "Yohji", platform: "mercari", limit: 600, offset: 0, days: "all" }).toString(),
  "days=all&limit=600&offset=0&brand=Yohji&platform=mercari&q=needle"
);
check(
  "T189 on: `?sold_last=true` rides the rows' query",
  searchQueryParams({ q: "needle", days: "all", soldLast: true }).get("sold_last") === "true",
  "the flag did not reach the query string"
);
equal(
  "T189 off: the flag key is absent (not `sold_last=false`)",
  searchQueryParams({ q: null, days: "all", soldLast: false }).get("sold_last"),
  null
);

// The count route is ORDER-INDEPENDENT (§T93), so the flag must never reach it: the three requests
// `feedCountRequests()` builds are byte-identical whether the switch is on or off, and none carries
// a `sold_last` key at all.
const counts = feedCountRequests({ q: "needle", brand: "Yohji", days: "all", watchlistOnly: false, newOnly: false, newWindowHours: 24 });

for (const [name, request] of [[
  "window",
  counts.window,
], [
  "newChip",
  counts.newChip,
], [
  "priceDrops",
  counts.priceDrops,
]] as const) {
  equal(`T189 the ${name} count request carries no sold_last key`, request.get("sold_last"), null);
}

// An ORDER never changes the row set, so no count can depend on it: the flag is not even a field
// of `FeedCountRequestInput` (the type is the row predicate only, §T93).
check(
  "T189 the feed count request input has no soldLast field",
  !/soldLast/.test(readSource("utils/feedSearch.ts").split("feedCountRequests(")[1] ?? ""),
  "a count request was given the order flag"
);

// ---------------------------------------------------------------------------
// 4. the wiring: the switch exists, has aria-pressed, and reaches the query + the dep list
// ---------------------------------------------------------------------------

check(
  "T189 the switch is rendered in FilterBar's showing chips with an id and aria-pressed",
  filterBar.includes("id={SOLD_LAST_CHIP_ID}") &&
    filterBar.includes("aria-pressed={soldLast}") &&
    filterBar.includes("onClick={onToggleSoldLast}"),
  "the chip, its aria-pressed or its handler is missing"
);
equal("T189 the chip id is the one this suite names", SOLD_LAST_CHIP_ID, "btn-filter-sold-last");
check(
  "T189 the chip's face comes from soldLastLabel, never a literal",
  /\{soldLastLabel\(soldLast\)\}/.test(filterBar),
  "the chip prints its own wording instead of the one pure label"
);
check(
  "T189 the chip's tooltip comes from soldLastHint(soldLast)",
  /title=\{soldLastHint\(soldLast\)\}/.test(filterBar),
  "the chip lost its tooltip"
);
check(
  "T189 the chip's glyph comes from soldLastGlyph(soldLast)",
  /\{soldLastGlyph\(soldLast\)\}/.test(filterBar),
  "the chip's non-colour signal is missing"
);
// It sits BESIDE the sold chip (the owner's 'display option' placement), not in the sort menu.
{
  const soldAt = filterBar.indexOf('id="btn-filter-hide-sold"');
  const chipAt = filterBar.indexOf('id={SOLD_LAST_CHIP_ID}');
  const priceDropAt = filterBar.indexOf('id="btn-filter-price-drop"');
  check(
    "T189 the Sold last chip sits between the sold chip and Price Drops in the showing row",
    soldAt >= 0 && chipAt > soldAt && chipAt < priceDropAt,
    JSON.stringify({ soldAt, chipAt, priceDropAt })
  );
}

check(
  "T189 App holds the switch state, persisted under its own fi_ key",
  /const \[soldLast, setSoldLast\] = useState<boolean>\(\(\) => soldLastPreferenceOrDefault\(\)\)/.test(app) &&
    app.includes("SOLD_LAST_STORAGE_KEY"),
  "App does not hold or persist the switch"
);
check(
  "T189 App passes soldLast + onToggleSoldLast to FilterBar",
  /soldLast=\{soldLast\}/.test(app) && /onToggleSoldLast=\{toggleSoldLastPref\}/.test(app),
  "the toolbar is not wired to the switch"
);
check(
  "T189 the switch value reaches the /api/listings query builder",
  /soldLast: soldLastQuery\(soldLast\),/.test(app) && /soldLast\?: boolean;/.test(feedSearch),
  "soldLast is not in the query builder's input at the rows' request"
);
check(
  "T189 the flag rides the ROWS' request only (not the count), and off sends nothing",
  feedSearch.includes("if (input.soldLast) params.set") &&
    // The count route's three requests never carry the key. The grep is bounded to the
    // `feedCountRequests` body, so a comment above it cannot satisfy it.
    !/soldLast/.test(feedSearch.slice(feedSearch.indexOf("export function feedCountRequests"))) &&
    !/soldLast/.test(feedSearch.slice(feedSearch.indexOf("export interface FeedCountRequestInput"),
      feedSearch.indexOf("export interface FeedCountRequests"))),
  "the count route was given the order flag, or the rows lose it"
);
check(
  "T189 the predicate's useMemo dep list includes soldLast (flipping it re-runs the predicate)",
  /soldFilter, soldLast, seenIds/.test(app),
  "soldLast is missing from filteredListings' dep list"
);
check(
  "T189 flipping the switch re-asks the server (soldLast is on the feed effect's dep list)",
  /searchCommitted, newOnly, soldLast\]\);/.test(app),
  "nothing re-runs the feed request when the switch is pressed"
);
// **The trap.** No comparator was added: the client holds one page of a globally-ordered feed,
// and a `.sort()` here would re-order that page alone — the defect §T93 and §T124 each deleted.
check(
  "T189 there is no client-side sold comparator in App.tsx",
  !/isSold.*\.sort\(|\.sort\(.*isSold|soldLast.*\.sort\(/.test(app),
  "a client comparator re-orders one page, not the feed — the §T93/§T124 defect"
);


// ---------------------------------------------------------------------------
// 5. the owner's exclusions: SORT_OPTIONS untouched, and Hide Sold still a HIDE
// ---------------------------------------------------------------------------

equal(
  "T189 the sort menu is the same six keys - no seventh sold entry",
  SORT_KEYS,
  ["listed-desc", "listed-asc", "brand-roundrobin", "price-asc", "price-desc", "unseen-first"]
);
check(
  "T189 no SORT_OPTIONS label or key mentions sold",
  !SORT_OPTIONS.some((o) => /sold/i.test(o.key) || /sold/i.test(o.label)),
  SORT_OPTIONS.map((o) => o.key).join(",")
);
check(
  "T189 the option is a display switch, not a sort key",
  !SORT_KEYS.includes("sold-last" as never) && !SORT_KEYS.includes("sold_last" as never),
  SORT_KEYS.join(",")
);

// `Hide Sold` is untouched: it still HIDES a positively-sold row and keeps the unknown one.
equal("T189 Hide Sold still drops a sold row", matchesSoldFilter({ isSold: true }, "hide"), false);
equal("T189 Hide Sold still keeps a live row", matchesSoldFilter({ isSold: false }, "hide"), true);
equal(
  "T189 Hide Sold still keeps an UNKNOWN row (the rule this card must not change)",
  matchesSoldFilter({ isSold: undefined }, "hide"),
  true
);
equal("T189 Sold shown (the default) still keeps every row", matchesSoldFilter({ isSold: true }, DEFAULT_SOLD_FILTER), true);
check(
  "T189 the soldState module is untouched by this card - no soldLast there",
  !readSource("utils/soldState.ts").includes("soldLast") &&
    !/sold_last/.test(readSource("utils/soldState.ts")),
  "the sold-state module was edited by an ordering card"
);

if (failures.length > 0) {
  console.error(`\nsoldLast: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} soldLast assertion(s) failed`);
}

console.log(`soldLast: ${checks} checks passed`);
