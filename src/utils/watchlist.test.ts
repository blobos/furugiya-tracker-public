/**
 * Offline assertions for the watchlist's client half (TASKS.md §T82).
 *
 * Same shape as the rest of `src/utils/*.test.ts` — pure data in, pure data out, no DOM, no
 * test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/watchlist.test.ts
 *
 * **What this pins.** The report was *"I've saved a few listings, but clicking saved
 * watchlist filter then back out."* The backend half (`?watchlist=true` on `/api/listings`
 * and `/api/listings/count`, plus the `watchlist` table) makes the **server** the authority
 * on which rows are saved; this suite pins the client's part:
 *
 * 1. the query — `watchlist=true` rides the SAME string as `q` / `brand` / `platform` /
 *    `limit` / `offset`, so the filter composes and clearing it sends no predicate;
 * 2. the key — the star answers off `itemKey`, never `id` (defect 1, as a function);
 * 3. §T22 — an empty successful answer replaces the list, a failed one does not;
 * 4. the migration — old row ids become `item_key`s **once**, unmapped ids are reported not
 *    invented, and the old key is deleted only after the server says every write landed;
 * 5. the words — an unknown count is not rendered as zero, and the removal rule is stated.
 *
 * **The failing-first proof.** On the parent commit `src/utils/watchlist.ts` does not exist
 * (the only watchlist in `src/App.tsx` is the localStorage list and a client-side
 * `watchlist.includes(item.id)` predicate), so no import below resolves and every check is
 * red.
 */
import {
  LEGACY_SEED_IDS,
  WATCHLIST_LOCAL_KEY,
  clearLegacyWatchlist,
  formatHours,
  isWatchlisted,
  migrationSucceeded,
  normaliseKeys,
  planLocalStorageMigration,
  readLegacyWatchlist,
  watchlistEmptyMessage,
  watchlistQueryParams,
  watchlistStatusLine,
  withWatchlist,
} from "./watchlist";
import { searchQueryParams } from "./feedSearch";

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

const storage = (initial: Record<string, string> = {}) => {
  const data = { ...initial };
  return {
    data,
    getItem: (key: string) => (key in data ? data[key] : null),
    setItem: (key: string, value: string) => {
      data[key] = value;
    },
    removeItem: (key: string) => {
      delete data[key];
    },
  };
};

// ---------------------------------------------------------------------------
// 1. The query — one string, composed with the search (§T28)
// ---------------------------------------------------------------------------

{
  const on = watchlistQueryParams(new URLSearchParams(), true);
  equal("the filter is `watchlist=true`", on.get("watchlist"), "true");

  const off = watchlistQueryParams(on, false);
  check("clearing the filter removes the parameter", off.has("watchlist") === false);

  // The real request shape: §T83's builder puts `q` beside brand/platform/limit/offset; the
  // watchlist flag is folded into THAT object, so rows and denominator cannot disagree.
  const params = watchlistQueryParams(
    searchQueryParams({
      q: "yohji",
      brand: "Yohji Yamamoto",
      platform: "mercari",
      limit: 600,
      offset: 600,
      days: "all",
    }),
    true
  );
  equal("the filter composes with a search", params.get("q"), "yohji");
  equal("and with the brand", params.get("brand"), "Yohji Yamamoto");
  equal("and with the platform", params.get("platform"), "mercari");
  equal("and with paging", [params.get("limit"), params.get("offset")], ["600", "600"]);
  equal("and with the watchlist flag", params.get("watchlist"), "true");
  // The count endpoint takes the identical string — that is what makes `Page X of N` the
  // pager of the saved items and not of the 40,000-row window.
  equal(
    "the same string serves /api/listings/count",
    watchlistQueryParams(searchQueryParams({ q: null, brand: "all", platform: "all" }), true).toString(),
    "watchlist=true"
  );
}

// ---------------------------------------------------------------------------
// 2. The key — `itemKey`, never `id`
// ---------------------------------------------------------------------------

{
  const saved = ["mercari:m1", "rakuten:r9"];
  check("a saved row is found by its itemKey", isWatchlisted({ itemKey: "mercari:m1" }, saved));
  check("an unsaved row is not", isWatchlisted({ itemKey: "mercari:m2" }, saved) === false);
  check("a row with no itemKey is never 'saved'", isWatchlisted({}, saved) === false);
  check("a null itemKey is never 'saved'", isWatchlisted({ itemKey: null }, saved) === false);
  check("surrounding whitespace does not unsave a row", isWatchlisted({ itemKey: "  rakuten:r9 " }, saved));
  // Defect 1 in one line: a row whose `id` happens to equal a saved key must NOT count.
  check(
    "the row id is not the identity",
    isWatchlisted({ itemKey: "mercari:other", id: "mercari:m1" } as never, saved) === false
  );
}

// ---------------------------------------------------------------------------
// 3. §T22 — an empty successful answer is the answer; a failure is not
// ---------------------------------------------------------------------------

{
  equal(
    "a successful empty answer clears the list (the user unsaved everything)",
    withWatchlist(["mercari:m1"], { ok: true, payload: { item_keys: [] } }),
    []
  );
  equal(
    "a successful answer replaces the list",
    withWatchlist(["mercari:m1"], {
      ok: true,
      payload: { item_keys: ["mercari:m2", " mercari:m2 ", "rakuten:r1"] },
    }),
    ["mercari:m2", "rakuten:r1"]
  );
  equal(
    "a failed read leaves the previous list alone",
    withWatchlist(["mercari:m1"], { ok: false, payload: null }),
    ["mercari:m1"]
  );
  equal(
    "a 2xx with no item_keys is not an answer",
    withWatchlist(["mercari:m1"], { ok: true, payload: { items: [] } }),
    ["mercari:m1"]
  );
  equal("normaliseKeys trims and de-duplicates", normaliseKeys([" a ", "a", "", "b"]), ["a", "b"]);
}

// ---------------------------------------------------------------------------
// 4. The one-shot migration
// ---------------------------------------------------------------------------

{
  equal("the old key is named once", WATCHLIST_LOCAL_KEY, "jdf_watchlist");
  equal("the placeholder ids are recorded, not used", [...LEGACY_SEED_IDS], ["lst-01", "lst-03"]);

  const store = storage({ [WATCHLIST_LOCAL_KEY]: JSON.stringify(["be-1", "lst-01", "be-9", "be-1"]) });
  equal("the old key is read in the user's order", readLegacyWatchlist(store), ["be-1", "lst-01", "be-9"]);

  equal("junk is an empty list, not a crash", readLegacyWatchlist(storage({ [WATCHLIST_LOCAL_KEY]: "{oops" })), []);
  equal("a non-array is an empty list", readLegacyWatchlist(storage({ [WATCHLIST_LOCAL_KEY]: '{"a":1}' })), []);
  equal("no storage at all is an empty list", readLegacyWatchlist(null), []);

  const plan = planLocalStorageMigration(["be-1", "lst-01", "be-9"], [
    { id: "be-1", itemKey: "mercari:m1" },
    { id: "be-2", itemKey: "mercari:m2" },
  ]);
  equal("a row in hand maps to its item_key", plan.mapped, { "be-1": "mercari:m1" });
  equal("an id nothing can resolve is reported unmapped, never invented", plan.unmapped, ["lst-01", "be-9"]);
  equal("nothing is dropped from the plan's own id list", plan.ids, ["be-1", "lst-01", "be-9"]);

  check("the key is cleared when the server says every write landed", migrationSucceeded({ ok: true, clear: true }));
  check(
    "the key is kept when the server reports a partial failure",
    migrationSucceeded({ ok: true, clear: false }) === false
  );
  check("the key is kept when the request itself failed", migrationSucceeded({ ok: false, clear: true }) === false);

  const toClear = storage({ [WATCHLIST_LOCAL_KEY]: '["be-1"]', other: "keep" });
  clearLegacyWatchlist(toClear);
  equal("clearing removes exactly the old key", Object.keys(toClear.data), ["other"]);
  clearLegacyWatchlist(null); // a browser with no storage must not throw
}

// ---------------------------------------------------------------------------
// 5. The words
// ---------------------------------------------------------------------------

{
  equal("an unknown count says nothing", watchlistStatusLine(null, 48, 2), null);
  equal(
    "zero saved explains how to save one",
    watchlistStatusLine(0, 48, 2),
    "No saved listings yet. Save one with the bookmark button; saved items are re-checked on their own."
  );
  equal(
    "the status states the count, the cadence and the removal rule",
    watchlistStatusLine(3, 48, 2),
    "3 saved · re-checked every 2 days · a listing is reported removed after 2 missed checks in a row."
  );
  equal(
    "a single-miss rule reads as one check, not '1 checks'",
    watchlistStatusLine(1, 48, 1),
    "1 saved · re-checked every 2 days · a listing is reported removed after 1 missed check."
  );
  equal("an unread cadence is omitted rather than guessed", watchlistStatusLine(2, null, null), "2 saved.");
  equal("48 hours is two days", formatHours(48), "2 days");
  equal("24 hours is one day", formatHours(24), "1 day");
  equal("6 hours stays hours", formatHours(6), "6 hours");
  equal("half a day is stated in hours", formatHours(12), "12 hours");
  equal("junk is not echoed", formatHours(Number.NaN), "—");
  equal("the empty filter points at the fix that works", watchlistEmptyMessage().includes("bookmark button"), true);
}

// ---------------------------------------------------------------------------
// Result — the same exit-code contract every suite here follows
// ---------------------------------------------------------------------------

if (failures.length) {
  console.error(`watchlist: ${failures.length} of ${checks} checks FAILED`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`watchlist: ${checks} checks passed`);