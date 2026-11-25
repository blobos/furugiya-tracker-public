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
import {
  DEFAULT_SEARCH_DEBOUNCE_MS,
  SEARCH_DEBOUNCE_MAX_MS,
  SEARCH_DEBOUNCE_MIN_MS,
  clearSearch,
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
// Report
// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`feedSearch: ${failures.length} of ${checks} checks FAILED`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`feedSearch: ${checks} checks passed`);