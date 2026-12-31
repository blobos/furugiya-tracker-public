/**
 * Offline assertions for the feed search wiring (TASKS.md §T83, the frontend half).
 *
 * Same shape as the rest of `src/utils/*.test.ts` — pure data in, pure data out, no DOM,
 * no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/feedSearch.test.ts
 *
 * **What this pins.** The user's report was *"it only searches within the page rather than
 * all the pages, and putting it into 1 page"*. The backend half (`?q=` on `/api/listings`
 * and `/api/listings/count`) makes the *server* the authority on which rows exist; this
 * suite pins the client half:
 *
 * 1. the debounce — typing does not fire a query per keystroke (§T83 constraint 3);
 * 2. the URL — `q` rides the SAME request as `brand` / `platform` / `limit` / `offset`, so
 *    a search inside a platform view searches that platform (§T83 acceptance c);
 * 3. the page reset — a new term restarts at page 1, and clearing it restores page 1 of
 *    the *unsearched* feed and its denominator (acceptance d);
 * 4. the reconciliation — the server answer is authoritative even when empty (§T22), the
 *    client predicate is only a defence, and where they disagree the **server wins**;
 * 5. the pager sentence — `Page 1 of 1` for a narrow search, which is the user's "1 page".
 *
 * **The failing-first proof.** On the parent commit `src/utils/feedSearch.ts` does not
 * exist: the debounce was not there at all (`onSearchChange={setSearchTerm}` in
 * `FilterBar.tsx`), `syncListingsFromBackend()` never sent a `q` parameter, and the only
 * search in the app was the `filteredListings` predicate over the loaded page — so no
 * import below resolves and every check is red.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// §T135: the chip's window is the OTHER question the feed asks the same route, so the table
// below is pinned against the one constant the product uses (24), not against a literal.
import { BANNER_NEW_WINDOW_HOURS } from "./bannerStats";
// §T135: the ROWS' own query string, so the "count == rows" equality is stated against the same
// builder the feed uses rather than a hand-copied string.
import { watchlistQueryParams } from "./watchlist";
import {
  DEFAULT_SEARCH_DEBOUNCE_MS,
  SEARCH_DEBOUNCE_MAX_MS,
  SEARCH_DEBOUNCE_MIN_MS,
  clearSearch,
  feedCountRequests,
  normaliseSearchTerm,
  reconcileSearchRows,
  searchDebounceMs,
  searchPageAfter,
  searchPagerLabel,
  searchQueryParams,
  searchWindowCount,
} from "./feedSearch";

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

// A row shape wide enough for the reconciliation and nothing more: the predicates this
// module composes already live in their own suites (§T53 categories, §T54 sold, §T70 brand).
type Row = { itemKey: string; id: string; title: string; japaneseTitle?: string; platform: string };

const row = (itemKey: string, title: string, over: Partial<Row> = {}): Row => ({
  itemKey,
  id: `be-${itemKey}`,
  title,
  platform: "mercari",
  ...over,
});

// ---------------------------------------------------------------------------
// 1. The debounce — 250-400 ms, then at most 1 s while the user keeps typing
// ---------------------------------------------------------------------------

check(
  "the default debounce is inside the card's 250-400 ms band",
  DEFAULT_SEARCH_DEBOUNCE_MS >= 250 && DEFAULT_SEARCH_DEBOUNCE_MS <= 400,
  `got ${DEFAULT_SEARCH_DEBOUNCE_MS}`
);
check(
  "the band is stated as constants, not scattered magic numbers",
  SEARCH_DEBOUNCE_MIN_MS === 250 && SEARCH_DEBOUNCE_MAX_MS === 400
);

equal("clear is immediate, whatever the band says", searchDebounceMs("", true), 0);
equal("clear is immediate even with a term still arriving", searchDebounceMs("yoh", true), 0);
equal("an absent term is immediate (there is nothing to type)", searchDebounceMs("", false), 0);
equal("a real term waits the default", searchDebounceMs("yohji", false), DEFAULT_SEARCH_DEBOUNCE_MS);
equal("a long paste waits the default too", searchDebounceMs("yohji yamamoto pour homme", false), DEFAULT_SEARCH_DEBOUNCE_MS);
check(
  "no debounce exceeds the 400 ms ceiling",
  ["a", "yohji", "シャツ", "x".repeat(200)].every(t => searchDebounceMs(t, false) <= SEARCH_DEBOUNCE_MAX_MS),
  "typing must not fire a query per keystroke, and must not feel laggy either"
);

// ---------------------------------------------------------------------------
// 2. The URL — the term rides the same request as every other filter
// ---------------------------------------------------------------------------

const typed = searchQueryParams({ q: "  Needle  ", brand: "all", platform: "all", limit: 600, offset: 0, days: "all" });
equal("a term is sent trimmed", typed.get("q"), "Needle");
equal("the term rides the paging parameters", [typed.get("limit"), typed.get("offset"), typed.get("days")], ["600", "0", "all"]);
equal("an unselected brand/platform is not sent", [typed.get("brand"), typed.get("platform")], [null, null]);

const composed = searchQueryParams({ q: "needle", brand: "Yohji", platform: "mercari", limit: 600, offset: 1200, days: "30" });
equal("q composes with brand", composed.get("brand"), "Yohji");
equal("q composes with platform (acceptance c)", composed.get("platform"), "mercari");
equal("q composes with the page walk", composed.get("offset"), "1200");

const cleared = searchQueryParams({ q: "   ", brand: "Yohji", platform: "mercari", limit: 600, offset: 0, days: "30" });
equal("a cleared term sends no q at all", cleared.get("q"), null);
equal("…and still sends the other filters", [cleared.get("brand"), cleared.get("platform")], ["Yohji", "mercari"]);
equal("an absent q sends no q", searchQueryParams({ q: undefined }).get("q"), null);

equal("normalise trims the edges", normaliseSearchTerm("  needle  "), "needle");
equal("normalise keeps an inner space", normaliseSearchTerm(" yohji  yamamoto "), "yohji  yamamoto");
equal("normalise turns whitespace-only into no term", normaliseSearchTerm("   "), null);
equal("normalise turns an absent value into no term", normaliseSearchTerm(undefined), null);

// ---------------------------------------------------------------------------
// 3. Page reset / restore
// ---------------------------------------------------------------------------

equal("a new term restarts at page 1", searchPageAfter("y", "yo"), 0);
equal("typing further stays at page 1", searchPageAfter("yo", "yoh"), 0);
equal("clearing restores the unsearched feed at its first page", searchPageAfter("yohji", ""), 0);
equal("toggling the platform restarts the search from page 1", searchPageAfter("yohji123", "yohji"), 0);
equal("an unchanged term keeps the page", searchPageAfter("yohji", "yohji"), null);
equal("whitespace around the same term is not a new term", searchPageAfter("yohji ", "yohji"), null);

// ---------------------------------------------------------------------------
// 4. The server answer is authoritative — acceptance (e), §T22
// ---------------------------------------------------------------------------

const pageRows = [
  row("a", "Yohji coat"),
  row("b", "Needle jacket"),
  row("c", "Balenciaga hoodie", { platform: "rakuten" }),
];

equal(
  "no search: every row survives, in order",
  reconcileSearchRows({ rows: pageRows, term: "  " }).map(r => r.itemKey),
  ["a", "b", "c"]
);
equal(
  "a search keeps the rows whose title matches",
  reconcileSearchRows({ rows: pageRows, term: "needle" }).map(r => r.itemKey),
  ["b"]
);
equal(
  "the defence is case-insensitive and reads the Japanese title",
  reconcileSearchRows({
    rows: [row("jp", "シャツ", { japaneseTitle: "ヨウジ シャツ" })],
    term: "ヨウジ",
  }).map(r => r.itemKey),
  ["jp"]
);
equal(
  "AN EMPTY SUCCESSFUL ANSWER IS AUTHORITATIVE — no stale row survives",
  reconcileSearchRows({ rows: pageRows, term: "needle", serverAnsweredEmpty: true, previous: pageRows }),
  []
);
equal(
  "and it stays empty when a stale page is handed back too",
  reconcileSearchRows({ rows: [], term: "needle", serverAnsweredEmpty: true, previous: pageRows }),
  []
);

// Where the two disagree, the server wins. The client predicate is a defence against a
// row the server sent that does not carry the term (a scoring change, a language fold the
// client does not do) — but it may never *add* a row the server did not send.
const serverSent = [row("x", "Mihara Yasuhiro shirt"), row("y", "Yohji coat")];
const reconciled = reconcileSearchRows({ rows: serverSent, term: "needle", serverAnsweredEmpty: false });
equal("a server answer with no client match renders nothing, not everything", reconciled, []);
check(
  "…which is the server's answer, stated as such (server wins)",
  reconcileSearchRows({ rows: pageRows, term: "jAcKeT" }).length === 1,
  "the fold is the server's LIKE; the client only refuses rows that cannot match"
);

// ---------------------------------------------------------------------------
// 5. The window count and the pager sentence — "1 page"
// ---------------------------------------------------------------------------

equal("a narrow search reads Page 1 of 1", searchPagerLabel({ total: 1, pageSize: 600 }), "Page 1 of 1");
equal("20 matches in a 600-row page is still 1 page", searchPagerLabel({ total: 20, pageSize: 600 }), "Page 1 of 1");
equal("1,200 matches in 600-row pages is 2 pages", searchPagerLabel({ total: 1200, pageSize: 600 }), "Page 1 of 2");
equal("an unanswered count prints the page alone", searchPagerLabel({ total: null, pageSize: 600 }), "Page 1");
equal("zero matches still reads Page 1 of 1, not Page 1 of 0", searchPagerLabel({ total: 0, pageSize: 600 }), "Page 1 of 1");
equal("a zero page size cannot divide by zero", searchPagerLabel({ total: 10, pageSize: 0 }), "Page 1 of 1");

const window = searchWindowCount({
  total: 0,
  by_platform: {},
  all_total: 0,
  data: { total: 52223, within_30_days: 52223, span_days: 13, source: "listings" },
});
equal("the searched total replaces the window denominator", window.total, 0);
equal("a zero-match search reports an EMPTY pill map, not a missing one", window.by_platform, {});
equal(
  "a count that omits by_platform entirely is not invented",
  searchWindowCount({ total: 3 }).by_platform,
  null
);
equal("the window age is NOT search-scoped (it answers how much history exists, §T59)", window.data?.total, 52223);
equal("a search that matches nothing keeps the age it was given", window.data?.source, "listings");

equal(
  "an unanswered total keeps the previous denominator rather than guessing",
  searchWindowCount({ total: undefined }).total,
  null
);
equal("clearSearch is the one way back to the unsearched feed", clearSearch(), "");
check("clearSearch is a real clear of a real term", clearSearch("yohji") === "");

// ---------------------------------------------------------------------------
// 6. §T135 — ONE REQUEST PER QUESTION: the pager's denominator vs the chip's count
// ---------------------------------------------------------------------------

/**
 * **The regression this block exists for.** §T129 wanted the banner's `New (24h)` chip to print a
 * whole-index number instead of a page number, and it got one by CLONING the pager's params and
 * forcing `new_hours=24` onto the clone:
 *
 *     const chipParams = new URLSearchParams(params);
 *     chipParams.set("new_hours", "24");
 *     const body  = await (await fetch(`/api/listings/count?${chipParams}`)).json();
 *     const data  = searchWindowCount(body);
 *     if (typeof data.total === "number") setFeedTotal(data.total);   // <-- the pager's number
 *     if (typeof data?.new  === "number") setFeedNewLast24h(data.new);
 *
 * `/api/listings/count` applies `new_hours` to `total` as well as to `new` — **and that is
 * correct**: with the `New (24h)` filter on, the rows the feed serves really are the 24-hour rows,
 * so `total` must be their count or the pager would promise pages that come back empty (§T28).
 * What was wrong is that the CHIP's request was also the PAGER's request. Measured 2026-12-10 on
 * the live stack, 600 rows/page:
 *
 *     /api/listings/count?days=30               -> total 51381     <- the pager's question
 *     /api/listings/count?days=30&new_hours=24  -> total  1094     <- the chip's question
 *
 * so `feedTotal` became 1,094 and `searchPagerLabel()` — which is correct — divided it by 600 and
 * printed `Page 1 of 2`. The owner: *"so why is there only onyl 2 pages, when there used to be 86"*.
 *
 * **Why no test caught it.** `searchQueryParams()` and `searchPagerLabel()` are both pure and both
 * right. The defect is *which response is fed to which setter* — a wiring bug between two correct
 * units, in a place no unit test can see. §T129's own note says the same: *"every unit test still
 * passed because none of them can see a network call"*. So this block pins the WIRING:
 *
 * 1. the request builder's table — the pager's params carry `new_hours` **only** when the filter is
 *    on; the chip's carry it **always**;
 * 2. the source: `App.tsx` asks the route three times, once per number, and the response that
 *    supplies `total` cannot be the one that supplies `new`.
 */

/**
 * The three parameter sets, pinned in ONE table so the next edit to the builder has to face the
 * question rather than pick a side. `null` = "this request must not carry the parameter at all" —
 * a predicate that is off sends nothing, never `new_hours=0` (which reads as a claim either way).
 */
const countTable: Array<{
  filter: string;
  newOnly: boolean;
  /** `new_hours` on the PAGER's request: the rows' own predicate. */
  window: string | null;
  /** `new_hours` on the CHIP's request: always the window, filter or no filter. */
  chip: string;
  /** `new_hours` on the `Price Drops` request: the rows that filter would serve. */
  drops: string | null;
  /** `price_drop` on the `Price Drops` request — the one predicate unique to it. */
  dropsFlag: string;
}> = [
  { filter: "New (24h) off", newOnly: false, window: null, chip: String(BANNER_NEW_WINDOW_HOURS), drops: null, dropsFlag: "true" },
  { filter: "New (24h) on", newOnly: true, window: String(BANNER_NEW_WINDOW_HOURS), chip: String(BANNER_NEW_WINDOW_HOURS), drops: String(BANNER_NEW_WINDOW_HOURS), dropsFlag: "true" },
];

for (const row of countTable) {
  const requests = feedCountRequests({
    q: null,
    brand: "all",
    platform: "all",
    days: "30",
    watchlistOnly: false,
    newOnly: row.newOnly,
    newWindowHours: BANNER_NEW_WINDOW_HOURS,
  });

  equal(`§T135 ${row.filter}: the PAGER's request sends new_hours only when the filter is on`, requests.window.get("new_hours"), row.window);
  equal(`§T135 ${row.filter}: the CHIP's request sends the 24h window whatever the filter does`, requests.newChip.get("new_hours"), row.chip);
  equal(`§T135 ${row.filter}: the Price Drops request keeps the filter's own clause`, requests.priceDrops.get("new_hours"), row.drops);
  equal(`§T135 ${row.filter}: Price Drops is the predicate that makes its number true`, requests.priceDrops.get("price_drop"), row.dropsFlag);

  // Each request owns ONE number, so each carries only the predicate that number is true under.
  equal(`§T135 ${row.filter}: the pager's request is not also a price-drop count`, requests.window.get("price_drop"), null);
  equal(`§T135 ${row.filter}: the chip's request is not also a price-drop count`, requests.newChip.get("price_drop"), null);
  equal(`§T135 ${row.filter}: the chip's request is not itself a pager (no paging params)`, [requests.newChip.get("limit"), requests.newChip.get("offset")], [null, null]);
  equal(`§T135 ${row.filter}: the count route takes no sort (§T93)`, [requests.window.get("sort"), requests.newChip.get("sort")], [null, null]);
}

/**
 * The §T28 rule stated as an equality: the pager's denominator is counted with the SAME predicate
 * as the rows it pages. The rows' own query string is built by `searchQueryParams()` (with the
 * paging keys) + `watchlistQueryParams()`; strip the keys `/api/listings/count` does not even
 * accept and the two must be byte-identical. If they ever diverge, `Page X of N` describes a
 * different set from the rows under it — the §T135 defect, whatever the code looks like.
 */
for (const newOnly of [false, true]) {
  const rows = watchlistQueryParams(
    searchQueryParams({
      q: "needle",
      brand: "Yohji",
      platform: "mercari",
      days: "30",
      limit: 600,
      offset: 1200,
      perPlatformLimit: 0,
      sort: "price-asc",
      newHours: newOnly ? BANNER_NEW_WINDOW_HOURS : null,
    }),
    true
  );
  for (const key of ["limit", "offset", "per_platform_limit", "sort"]) rows.delete(key);
  const requests = feedCountRequests({
    q: "needle",
    brand: "Yohji",
    platform: "mercari",
    days: "30",
    watchlistOnly: true,
    newOnly,
    newWindowHours: BANNER_NEW_WINDOW_HOURS,
  });
  equal(
    `§T135 newOnly=${newOnly}: the pager's count is the rows' own predicate (§T28)`,
    requests.window.toString(),
    rows.toString()
  );
  // …and the chip's differs from it by exactly the one thing it is allowed to differ by.
  const chip = new URLSearchParams(requests.newChip);
  const window = new URLSearchParams(requests.window);
  chip.delete("new_hours");
  window.delete("new_hours");
  equal(`§T135 newOnly=${newOnly}: the chip asks the same feed, only the window differs`, chip.toString(), window.toString());
}

/**
 * The owner's own numbers, as expectations. `searchPagerLabel()` was never wrong — it was handed
 * the wrong number — so the suite now carries both figures it should have been handed.
 */
equal("§T135 51,381 rows at 600/page is 86 pages — the count the owner remembers", searchPagerLabel({ total: 51381, pageSize: 600 }), "Page 1 of 86");
equal("§T135 the 24-hour filter's own 1,094 rows at 600/page is 2 pages", searchPagerLabel({ total: 1094, pageSize: 600 }), "Page 1 of 2");
equal("§T135 the same feed at 1,200/page is 43 pages", searchPagerLabel({ total: 51381, pageSize: 1200 }), "Page 1 of 43");

// --- The source: the wiring no unit test can see ------------------------------------------------

const here = dirname(fileURLToPath(import.meta.url));
/** Comments stripped, **newlines preserved** — this card's notes quote the code they replaced. */
const stripComments = (source: string): string => {
  const blankKeepingNewlines = (text: string): string => text.replace(/[^\n]/g, "");
  return source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, blankKeepingNewlines)
    .replace(/\/\*[\s\S]*?\*\//g, blankKeepingNewlines)
    .replace(/^[ \t]*\/\/.*$/gm, "");
};

const appSource = stripComments(readFileSync(resolve(here, "..", "App.tsx"), "utf8"));

check("§T135 App.tsx was read", appSource.length > 50_000, `${appSource.length} bytes`);

/** Every request the feed makes to the count route, as written: `…count?${<something>}`. */
const countReads = appSource.match(/api\/listings\/count\?\$\{[^}]*\}/g) ?? [];
equal(
  "§T135 the feed asks the count route THREE times — one per number it prints",
  countReads.length,
  3
);
check(
  "§T135 the pager's denominator comes from the request that carries the rows' predicate",
  countReads.some(read => /\.window\b/.test(read)),
  `count reads: ${JSON.stringify(countReads)}`
);
check(
  "§T135 the chip's counter comes from its OWN request",
  countReads.some(read => /\.newChip\b/.test(read)),
  `count reads: ${JSON.stringify(countReads)}`
);
check(
  "§T135 the Price Drops counter keeps its own request (the pattern the others follow)",
  countReads.some(read => /\.priceDrops\b/.test(read)),
  `count reads: ${JSON.stringify(countReads)}`
);

/**
 * The clone-and-force that caused the regression, pinned as ABSENT. `new URLSearchParams(params)`
 * is the shape "take the pager's request and change one thing about it"; `.set("new_hours"` is the
 * change. Either one returning re-opens exactly this card, whatever the surrounding comments say.
 */
check(
  "§T135 no request is the pager's params cloned to carry a different predicate",
  !/new URLSearchParams\(params\)/.test(appSource),
  "a cloned params object is how the chip's 24h window got onto the pager's total"
);
check(
  "§T135 App.tsx hard-codes no new_hours — the window belongs to the builder",
  !/\.set\("new_hours"/.test(appSource)
);

/**
 * *"The block that calls `setFeedTotal(` must not sit in the same statement chain as
 * `chipParams.set("new_hours", …)`."* A "block" here is one 2-space-indented handler, closed by a
 * line that is exactly `  };` — coarse, and deliberately so: on `main` both statements live inside
 * `refreshFeedWindowCount`, so this is the coarsest split that still fails on the defect.
 */
const blocks = appSource.split(/\n {2}\};/);
const blockWith = (needle: string): string => blocks.filter(block => block.includes(needle)).join("\n---\n");
equal(
  "§T135 exactly one request writes the pager's denominator",
  blocks.filter(block => block.includes("setFeedTotal(")).length,
  1
);
check(
  "§T135 the block that writes setFeedTotal( cannot carry a 24-hour predicate",
  !blockWith("setFeedTotal(").includes("new_hours"),
  "the pager's denominator is being read from a 24h-scoped request again"
);

/**
 * The chip's response is read for `.new` and nothing else. Walk from the chip's own request to the
 * next request and require that the only thing it can write is the chip's counter — a response that
 * can write one field cannot corrupt the other five.
 */
const chipAt = appSource.indexOf(".newChip");
// A missing request yields an EMPTY chain, so every check below fails rather than passing on a
// slice that happens to start at the top of the file.
const afterChip = chipAt < 0 ? "" : appSource.slice(chipAt);
// §T194: the request is now `await apiFetchUrl(...)` — the ONE 401-noticing wrapper — rather
// than a bare `fetch(...)`. The needle accepts either form, so this run's chain is still the
// slice up to the next request (and a future edit back to a bare fetch still parses).
const REQUEST_CALL = /await (?:api)?[Ff]etch(?:Url)?\(/;
const chipFetch = REQUEST_CALL.exec(afterChip);
const chipFetchAt = chipFetch ? chipFetch.index : -1;
const chipChain = chipFetchAt < 0 ? afterChip : afterChip.slice(0, chipFetchAt);

check("§T135 the chip's own request exists, so its chain can be read", chipAt >= 0);
check(
  "§T135 the chip's response is read for `new`",
  /setFeedNewLast24h\([^)]*\.new\b/.test(chipChain),
  "the chip's counter is not written from `.new` of its own answer"
);
check(
  "§T135 no `setFeedTotal` is reachable from the chip's response",
  !chipChain.includes("setFeedTotal("),
  "the chip's answer is still feeding the pager's denominator"
);
check(
  "§T135 the chip's response cannot write total / by_platform / all_total / data",
  ![".total", "by_platform", "all_total", ".data"].some(needle => chipChain.includes(needle)),
  "the chip's chain reads a field it has no business reading"
);

/**
 * …and the pager's response owns its four numbers and only those. Symmetric to the block above, so
 * neither read can grow into the other again.
 */
const windowAt = appSource.indexOf(".window");
const afterWindow = windowAt < 0 ? "" : appSource.slice(windowAt);
// §T194: same needle as the chip's — the request is the `apiFetchUrl(...)` wrapper now.
const windowFetch = REQUEST_CALL.exec(afterWindow);
const windowFetchAt = windowFetch ? windowFetch.index : -1;
const windowChain = windowFetchAt < 0 ? afterWindow : afterWindow.slice(0, windowFetchAt);
check("§T135 the pager's own request exists, so its chain can be read", windowAt >= 0);
check(
  "§T135 the pager's response writes the denominator, the pills, `all_total` and the window age",
  ["setFeedTotal(", "setFeedPlatformTotals(", "setFeedAllTotal(", "setFeedWindowAge("].every(
    needle => windowChain.includes(needle)
  ),
  "a count that stopped reaching the pills would leave them stale"
);
check(
  "§T135 the pager's response does not write the chip's counter",
  !windowChain.includes("setFeedNewLast24h("),
  "the window answer is still feeding the 24h chip"
);

if (failures.length > 0) {
  console.error(`feedSearch: ${failures.length} of ${checks} checks FAILED`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`feedSearch: ${checks} checks passed`);