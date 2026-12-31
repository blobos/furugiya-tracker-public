/**
 * Offline assertions for the feed orderings and sort options
 * (TASKS.md §T23 brand round-robin, §T20 listed-date sort).
 *
 * Pure data in, pure data out -- no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/interleave.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 */
import {
  interleaveByBrand,
  distinctBrandCount,
  topBrandCount,
  isPageBalanced,
  compareListedDesc,
  postedAtMs,
  hasPostedDate,
  countListedDates,
  type BrandInterleavable,
  type ListedSortable,
} from "./interleave";
import {
  SERVER_SORT_KEYS,
  SORT_OPTIONS,
  SORT_KEYS,
  requestSortKey,
  serverSortKey,
  sortOption,
  toFeedSortKey,
} from "./sortOptions";

type Row = BrandInterleavable & { key: string };

/** `row("Yohji Yamamoto", 5)` -> first seen 5 seconds before a fixed epoch. */
const row = (brandName: string, secondsAgo: number): Row => ({
  key: `${brandName}#${secondsAgo}`,
  brandName,
  firstSeenAt: new Date(Date.UTC(2026, 9, 20, 5, 44, 30) - secondsAgo * 1000).toISOString(),
});

const keys = (items: Row[]): string[] => items.map(item => item.key);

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
// Shape
// ---------------------------------------------------------------------------

equal("empty input stays empty", interleaveByBrand([] as Row[]), []);
equal("one row is returned as-is", keys(interleaveByBrand([row("Anchorline", 10)])), ["Anchorline#10"]);

{
  const input = [row("A", 3), row("B", 2)];
  const out = interleaveByBrand(input);
  check("a new array is returned", out !== input);
  equal("the input order is not mutated", keys(input), ["A#3", "B#2"]);
}

// ---------------------------------------------------------------------------
// The round-robin itself
// ---------------------------------------------------------------------------

{
  // 3 rows of A, 2 of B, 2 of C -> one row per brand per pass.
  // NB `row(brand, n)` is *n seconds ago*, so a smaller n is newer.
  const input = [row("A", 7), row("A", 5), row("A", 3), row("B", 6), row("B", 4), row("C", 2), row("C", 1)];
  equal("newest row of each brand, then the next of each", keys(interleaveByBrand(input)), [
    "C#1", "A#3", "B#4",
    "C#2", "A#5", "B#6",
    "A#7",
  ]);
}

{
  // A owns 5 rows and B owns 1: B still appears second, not last.
  const input = [row("A", 50), row("A", 40), row("A", 30), row("A", 20), row("A", 10), row("B", 15)];
  equal("a small brand is never buried", keys(interleaveByBrand(input)), [
    "A#10", "B#15", "A#20", "A#30", "A#40", "A#50",
  ]);
}

{
  // Brand order follows the *freshest* row, not the row count or the brand name.
  const input = [row("Quiet", 1), row("Loud", 90), row("Loud", 80), row("Loud", 70), row("Loud", 60)];
  equal("the freshest brand leads", keys(interleaveByBrand(input)), [
    "Quiet#1", "Loud#60", "Loud#70", "Loud#80", "Loud#90",
  ]);
}

{
  // Rows inside one brand stay newest-first even when the input is shuffled.
  const input = [row("A", 20), row("B", 30), row("A", 60), row("B", 10), row("A", 40)];
  equal("per-brand order is newest first", keys(interleaveByBrand(input)), [
    "B#10", "A#20", "B#30", "A#40", "A#60",
  ]);
}

{
  // Two brands that share one scan-batch timestamp keep a stable relative order.
  const a = { key: "same#1", brandName: "A", firstSeenAt: "2026-10-20T05:44:30.000Z" };
  const b = { key: "same#2", brandName: "A", firstSeenAt: "2026-10-20T05:44:30.000Z" };
  const c = { key: "same#3", brandName: "B", firstSeenAt: "2026-10-20T05:44:30.000Z" };
  const out = interleaveByBrand([a, b, c]);
  equal("ties keep their input order", keys(out), ["same#1", "same#3", "same#2"]);
  equal("interleaving twice is stable", keys(interleaveByBrand(out)), keys(out));
}

{
  // Case/whitespace variants and a missing brand are two buckets, not four.
  const input = [
    { key: "1", brandName: "Anchorline", firstSeenAt: "2026-10-20T05:00:00.000Z" },
    { key: "2", brandName: " anchorline ", firstSeenAt: "2026-10-20T04:00:00.000Z" },
    { key: "3", brandName: "", firstSeenAt: "2026-10-20T03:00:00.000Z" },
    { key: "4", brandName: undefined, firstSeenAt: "2026-10-20T02:00:00.000Z" },
  ];
  equal("brands group case- and whitespace-insensitively", keys(interleaveByBrand(input)), ["1", "3", "2", "4"]);
  equal("distinct brands counts the buckets", distinctBrandCount(input), 2);
}

{
  // An unparseable date must not corrupt the order (it sinks instead of throwing).
  const input = [
    { key: "bad", brandName: "A", firstSeenAt: "not-a-date" },
    { key: "good", brandName: "B", firstSeenAt: "2026-10-20T05:00:00.000Z" },
  ];
  equal("an invalid date sorts last, not first", keys(interleaveByBrand(input)), ["good", "bad"]);
}

// ---------------------------------------------------------------------------
// The §T23 acceptance metric
// ---------------------------------------------------------------------------

{
  // The shape that produced the report: Yohji 100 rows, VW MAN 20, one scan batch.
  // Yohji's rows are the most recent (100-199 s ago), VW MAN's follow (900+ s ago).
  const input: Row[] = [];
  for (let i = 0; i < 100; i++) input.push(row("Yohji Yamamoto", 100 + i));
  for (let i = 0; i < 20; i++) input.push(row("Vivienne Westwood MAN", 900 + i));
  const out = interleaveByBrand(input);

  equal("every row is kept (a reordering is never a filter)", out.length, input.length);
  equal("reordering cannot change who is on the page", topBrandCount(out), topBrandCount(input));
  equal(
    "the first 40 rows alternate between the two brands",
    out.slice(0, 40).filter(item => item.brandName === "Yohji Yamamoto").length,
    20
  );
  equal("the top row stays the newest brand's newest row", out[0].brandName, "Yohji Yamamoto");
}

{
  // A page composed the way `get_recent_listings()` now returns it: 51 brands,
  // ~12 rows each, 600 served (measured on the live DB 2026-10-29).
  const input: Row[] = [];
  for (let b = 0; b < 51; b++) {
    for (let i = 0; i < 12; i++) input.push(row(`Brand ${b}`, 5000 - b * 12 - i));
  }
  const page = interleaveByBrand(input).slice(0, 600);

  equal("all 51 brands are on the page", distinctBrandCount(page), 51);
  equal("the most-represented brand holds 12 rows", topBrandCount(page), 12);
  check("top brand <= ceil(rows / brands)", isPageBalanced(page));
}

// ---------------------------------------------------------------------------
// §T20 listed-date sort: postedAt, with a firstSeenAt fallback
// ---------------------------------------------------------------------------

/** `listed(key, postedAt, secondsAgo)` -> a row whose discovery time is fixed-epoch - n s. */
const listed = (key: string, postedAt: string | undefined, secondsAgo: number): Row & ListedSortable => ({
  key,
  postedAt,
  firstSeenAt: new Date(Date.UTC(2026, 9, 20, 5, 44, 30) - secondsAgo * 1000).toISOString(),
});

const listedKeys = (items: (Row & ListedSortable)[]): string[] => items.map(item => item.key);

{
  // `YYYY/MM/DD` is the shape `_posted_at_from_epoch()` and the 出品日 reader both write.
  equal("a JST calendar day parses to UTC midnight", postedAtMs({ postedAt: "2024/10/24" }), Date.UTC(2024, 9, 24));
  equal("single-digit month/day are accepted", postedAtMs({ postedAt: "2024/1/5" }), Date.UTC(2024, 0, 5));
  equal("an ISO timestamp is accepted too", postedAtMs({ postedAt: "2024-10-24T07:00:00Z" }), Date.parse("2024-10-24T07:00:00Z"));
  // The detail reader keeps the tail of the line ("出品日: 2024/10/24 更新") — ignore it.
  equal("a trailing label does not break the day", postedAtMs({ postedAt: "2024/10/24 更新" }), Date.UTC(2024, 9, 24));
}

{
  // Blank never becomes a date. This is acceptance (b): no silent "old" or "new".
  equal("a blank postedAt is null", postedAtMs({ postedAt: "" }), null);
  equal("a missing postedAt is null", postedAtMs({}), null);
  equal("whitespace is null", postedAtMs({ postedAt: "   " }), null);
  equal("junk is null, not epoch", postedAtMs({ postedAt: "not-a-date" }), null);
  check("hasPostedDate agrees with postedAtMs", !hasPostedDate({ postedAt: "" }) && hasPostedDate({ postedAt: "2024/10/24" }));
}

{
  // Posted dates lead, newest first — including a date that is newer than every
  // discovery time (a row can be found long after it was listed).
  const input = [
    listed("old-listing", "2024/01/02", 10),
    listed("new-listing", "2024/10/24", 900),
    listed("mid-listing", "2024/06/01", 500),
  ];
  equal(
    "posted dates sort newest first, regardless of discovery time",
    listedKeys([...input].sort(compareListedDesc)),
    ["new-listing", "mid-listing", "old-listing"]
  );
}

{
  // THE fallback rule: a blank `postedAt` ranks by `firstSeenAt`, so its position is neither
  // the head nor the tail of the feed. `at(key, postedAt, firstSeenAt)` makes the discovery
  // time explicit here, because that is the value being tested.
  const at = (key: string, postedAt: string | undefined, firstSeenAt: string) => ({
    key,
    postedAt,
    firstSeenAt,
  });

  // One dated row, two blanks found at different times: the blanks interleave by discovery.
  const input = [
    at("blank-found-newer", "", "2025-06-01T00:00:00.000Z"),
    at("blank-found-older", undefined, "2023-06-01T00:00:00.000Z"),
    at("dated-mid", "2024/06/01", "2026-10-20T00:00:00.000Z"),
  ];
  equal(
    "a blank postedAt sorts by firstSeenAt (newest found first)",
    listedKeys([...input].sort(compareListedDesc)),
    ["blank-found-newer", "dated-mid", "blank-found-older"]
  );

  // Rules out "a blank date is the epoch": this blank (found 2025) must beat a 2024 listing.
  check(
    "a blank row is not pinned to the epoch",
    compareListedDesc(
      at("blank-2025", "", "2025-01-01T00:00:00.000Z"),
      at("dated-2024-06", "2024/06/01", "2026-10-20T00:00:00.000Z")
    ) < 0
  );
  // Rules out "a blank date is now": this blank (found 2023) must lose to a 2024 listing.
  check(
    "a blank row is not pinned to now",
    compareListedDesc(
      at("blank-2023", "", "2023-01-01T00:00:00.000Z"),
      at("dated-2024-06", "2024/06/01", "2026-10-20T00:00:00.000Z")
    ) > 0
  );
}

{
  // Ties are broken by discovery time so a same-day Mercari batch does not flicker.
  const input = [
    listed("same-day-older", "2024/10/24", 500),
    listed("same-day-newer", "2024/10/24", 100),
  ];
  equal(
    "one posted day breaks ties on firstSeenAt",
    listedKeys([...input].sort(compareListedDesc)),
    ["same-day-newer", "same-day-older"]
  );
  const sorted = [...input].sort(compareListedDesc);
  equal("sorting twice is stable", listedKeys([...sorted].sort(compareListedDesc)), listedKeys(sorted));
}

{
  // Junk dates must not throw and must not corrupt the order (they fall back, like a blank).
  const input = [
    listed("junk", "not-a-date", 100),
    listed("good", "2024/10/24", 400),
  ];
  equal(
    "an unparseable postedAt falls back instead of throwing",
    listedKeys([...input].sort(compareListedDesc)),
    ["junk", "good"]
  );
}

{
  // Acceptance (b), second half: the fallback must be *visible*, so the toolbar can print
  // how much of the page has a real date. A wrong count would misreport real recency.
  equal("an empty page reports 0/0", countListedDates([]), { dated: 0, total: 0 });
  equal(
    "an all-blank page reports 0 dated",
    countListedDates([{ postedAt: "" }, { postedAt: undefined }]),
    { dated: 0, total: 2 }
  );
  equal(
    "a fully dated page reports every row dated",
    countListedDates([{ postedAt: "2024/10/24" }, { postedAt: "2024-10-23" }]),
    { dated: 2, total: 2 }
  );
  equal(
    "a mixed page counts only the rows with a real date",
    countListedDates([{ postedAt: "2024/10/24" }, { postedAt: "" }, { postedAt: "junk" }, {}]),
    { dated: 1, total: 4 }
  );
}

{
  // The real feed shape, with explicit discovery times: dated mercari rows, blank mercari
  // rows, and a blank rakuten row. A blank row's position comes from `firstSeenAt`.
  const feed = (key: string, postedAt: string | undefined, found: string) => ({ key, postedAt, firstSeenAt: found });
  const input = [
    feed("mercari-2024-10-24", "2024/10/24", "2026-10-20T05:44:30.000Z"),
    feed("mercari-2024-10-23", "2024/10/23", "2026-10-20T05:44:00.000Z"),
    // Found before either dated row was listed -- so it sinks below both.
    feed("mercari-blank-old", "", "2023-01-01T00:00:00.000Z"),
    // Found last of all -- so it leads, even without a posted date.
    feed("rakuten-blank-new", "", "2026-11-01T00:00:00.000Z"),
  ];
  const out = [...input].sort(compareListedDesc);
  equal("every row is kept (a sort is never a filter)", out.length, input.length);
  equal(
    "each blank row lands where it was found, between the dated rows",
    listedKeys(out),
    ["rakuten-blank-new", "mercari-2024-10-24", "mercari-2024-10-23", "mercari-blank-old"]
  );
}

// ---------------------------------------------------------------------------
// §T20 sort options: the menu and the persisted allow-list are the same list
// ---------------------------------------------------------------------------

{
  // Acceptance (a): the mode exists, is selectable, and is what gets persisted.
  const keys = SORT_OPTIONS.map(option => option.key);
  check("listed-desc is offered", keys.includes("listed-desc"));
  check("listed-desc leads the menu", keys[0] === "listed-desc");
  equal("no duplicate keys", new Set(keys).size, keys.length);
  equal("SORT_KEYS mirrors the menu", SORT_KEYS, keys);

  // The stored value round-trips, so a reload restores the same sort.
  equal("listed-desc round-trips through the allow-list", toFeedSortKey("listed-desc"), "listed-desc");
  equal("a stale key is rejected", toFeedSortKey("listed-desc-old"), null);
  equal("an empty value is rejected", toFeedSortKey(""), null);
  equal("null is rejected", toFeedSortKey(null), null);
  check("every offered key is accepted", keys.every(key => toFeedSortKey(key) === key));
}

{
  // Acceptance (b): the two newest modes are labelled differently and the tooltip says
  // where the fallback goes, so a blank postedAt can never masquerade as real recency.
  const listedOption = sortOption("listed-desc");
  const foundOption = sortOption("date-desc");
  check("both newest modes have an option", !!listedOption && !!foundOption);
  check("their labels are distinct", listedOption?.label !== foundOption?.label);
  equal("date-desc is labelled 'Newest found'", foundOption?.label, "Newest found");
  check("the listed sort says 'Listed'", (listedOption?.label || "").toLowerCase().includes("listed"));
  check(
    "the listed tooltip documents the first-found fallback",
    /fall back/i.test(listedOption?.hint || "") && /first found/i.test(listedOption?.hint || "")
  );
  check(
    "the listed tooltip names the dateless stores",
    /Rakuten/.test(listedOption?.hint || "") && /consignment/i.test(listedOption?.hint || "")
  );
  check("the newest-found tooltip points at the listed sort", /listed/i.test(foundOption?.hint || ""));
  equal("an unknown key has no option", sortOption("nope" as never), undefined);
}

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// §T70: one brand house is one queue, however the stores spelled it
// ---------------------------------------------------------------------------
{
  // Four rows, one house, three stored spellings — the spellings measured on 2026-11-17.
  // Keyed by raw spelling these were three queues ranked against Anchorline's one, so a single
  // house took three slots of every round and filled the page with itself.
  const rows = [
    { id: 'a', brandName: 'commedesgarcons', firstSeenAt: '2026-11-17T10:00:00Z' },
    { id: 'b', brandName: 'コムデギャルソン', firstSeenAt: '2026-11-17T09:00:00Z' },
    { id: 'c', brandName: 'Anchorline', firstSeenAt: '2026-11-17T08:00:00Z' },
    { id: 'd', brandName: 'Comme des Garçons (Multi)', firstSeenAt: '2026-11-17T07:00:00Z' },
  ];
  const asHouse = (item: { id: string; brandName?: string }) =>
    item.brandName === 'Anchorline' ? 'Anchorline' : 'Comme des Garçons (Multi)';

  // Keyed by house: Anchorline's only row sits beside the house's newest row, and the house's
  // older rows follow as one queue.
  equal(
    'a house is one queue, so another brand reaches round 1',
    interleaveByBrand(rows, asHouse).map((row) => row.id),
    ['a', 'c', 'b', 'd']
  );
  // The pre-§T70 behaviour, kept as the *contrast* rather than a wish.
  equal(
    'without the key, three spellings of one house are three queues',
    interleaveByBrand(rows).map((row) => row.id),
    ['a', 'b', 'c', 'd']
  );
  equal(
    'the key is therefore not a no-op',
    interleaveByBrand(rows, asHouse).map((row) => row.id).join() !==
      interleaveByBrand(rows).map((row) => row.id).join(),
    true
  );
  equal(
    'every row is kept exactly once, either way',
    [
      interleaveByBrand(rows, asHouse).map((row) => row.id).sort(),
      interleaveByBrand(rows).map((row) => row.id).sort(),
    ],
    [
      ['a', 'b', 'c', 'd'],
      ['a', 'b', 'c', 'd'],
    ]
  );
  equal(
    'a key that returns blank still groups instead of dropping rows',
    interleaveByBrand(
      [
        { id: 'x', brandName: 'x' },
        { id: 'y', brandName: 'y' },
      ],
      () => '  '
    ).length,
    2
  );
}
// ---------------------------------------------------------------------------
// §T93 part 3 / §T124: every sort mode is the SERVER's — there is no client-side key left
// ---------------------------------------------------------------------------

equal("the five global orders are the server's", SERVER_SORT_KEYS, [
  "date-desc",
  "price-asc",
  "price-desc",
  "listed-desc",
  "unseen-first",
]);
equal("a server mode sends its own key", serverSortKey("price-asc"), "price-asc");
equal("brand-roundrobin sends nothing (it is the server's composition)", serverSortKey("brand-roundrobin"), null);
// §T124: **INVERTED, not deleted.** §T93 shipped this assertion as "unseen-first sends
// nothing (the server has no seen set)", which pinned the client-side fallback by name. §T96
// moved the seen set onto the server and §T124 joined `viewed_items` into the feed query, so
// the reason and the fallback are both gone: the key IS sent, and the server orders the whole
// filtered window by it. Keeping the assertion (rather than removing it) is what makes the new
// behaviour pinned by name instead of merely permitted.
equal(
  "unseen-first sends its key (the server orders by the seen set, §T124)",
  serverSortKey("unseen-first"),
  "unseen-first"
);
// The browser-local half is gone entirely, and the predicate with it: every offered mode is
// answered by the server's ORDER BY or by its own page composition — nothing is left for this
// client to re-sort. A resurrected client comparator would need a new predicate, and this
// assertion is what would notice.
check(
  "every offered mode is answered by the server or by its own composition",
  SORT_KEYS.every((key) => serverSortKey(key) !== null || key === "brand-roundrobin"),
  SORT_KEYS.join(",")
);
check(
  "no offered mode is left for the browser to sort",
  SORT_KEYS.every((key) => key === "brand-roundrobin" || serverSortKey(key) !== null),
  SORT_KEYS.join(",")
);
check("the dead discount mode is gone from the menu", !SORT_KEYS.includes("discount-desc" as never));

// The per-view default App applies: a platform view is the round-robin, the mixed feed date-desc.
equal("no choice, mixed view -> date-desc is requested", requestSortKey(null, "all"), "date-desc");
equal("no choice, platform view -> nothing requested (round-robin)", requestSortKey(null, "mercari"), null);
equal("an explicit price order is requested on any view", requestSortKey("price-asc", "mercari"), "price-asc");
equal("an explicit round-robin still requests nothing", requestSortKey("brand-roundrobin", "all"), null);
// §T124: the inverse of §T93's assertion here. Asking for "Unseen First" must REQUEST the order
// — the old `null` meant the client was going to apply it to the page it held, which is the
// report ("per page only"). It is requested on a platform view too: the server applies it there
// as well, so the same key must travel whatever view the user is in.
equal(
  "an explicit unseen-first requests the server order",
  requestSortKey("unseen-first", "all"),
  "unseen-first"
);
equal(
  "…and on a platform view too (the server orders that window)",
  requestSortKey("unseen-first", "mercari"),
  "unseen-first"
);

if (failures.length > 0) {
  console.error(`\ninterleave: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach(failure => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} interleave assertion(s) failed`);
}

console.log(`interleave: ${checks} checks passed`);
