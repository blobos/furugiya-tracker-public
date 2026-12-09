/**
 * Offline assertions for the rate's AGE and PROVENANCE (TASKS.md §T57).
 *
 * Same shape as `interleave.test.ts` / `navigation.test.ts` — pure data in, pure data out, no
 * DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/fxFreshness.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as the `check` gate.
 *
 * The defect these pin: the FilterBar printed `HK$ HKD @ 0.0496` and nothing else. A number
 * fetched at boot and a number fetched four days ago rendered identically, and a hardcoded
 * fallback constant rendered exactly like a market rate with a green "live" dot beside it.
 * Every check below is that gap stated as an assertion:
 *
 *   * `test_the_rate_age_is_shown_in_words` — the age has a label, and an *unknown* age says
 *     so instead of defaulting to "now";
 *   * `test_a_fallback_rate_is_never_presented_as_live` — the fallback is labelled, and the
 *     `stale` bucket wins over any timestamp;
 *   * `test_an_ageing_rate_is_distinguishable_from_a_fresh_one` — the three buckets.
 */
import {
  FX_AGING_WITHIN_SECONDS,
  FX_FRESH_WITHIN_SECONDS,
  describeRateFreshness,
  formatRateAge,
  isRateLive,
  rateFreshness,
  rateFreshnessBadge,
} from "./fxFreshness";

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
// test_the_rate_age_is_shown_in_words
// ---------------------------------------------------------------------------

equal("under a minute is 'now'", formatRateAge(0), "now");
equal("59s is still 'now'", formatRateAge(59), "now");
equal("a minute is '1m ago'", formatRateAge(60), "1m ago");
equal("4 minutes", formatRateAge(4 * 60), "4m ago");
equal("59 minutes stays in minutes", formatRateAge(59 * 60), "59m ago");
equal("an hour", formatRateAge(60 * 60), "1h ago");
equal("2h 10m keeps the minutes", formatRateAge(2 * 60 * 60 + 10 * 60), "2h 10m ago");
equal("a day", formatRateAge(24 * 60 * 60), "1d ago");
equal("3d 4h", formatRateAge(3 * 24 * 60 * 60 + 4 * 60 * 60), "3d 4h ago");
equal("fractional seconds are floored", formatRateAge(90.9), "1m ago");

// An unknown age must NEVER read as fresh — that is the "stale rate looks identical to a
// fresh one" defect, and it is the one input a broken timestamp actually produces.
equal("a null age says 'age unknown'", formatRateAge(null), "age unknown");
equal("an undefined age says 'age unknown'", formatRateAge(undefined), "age unknown");
equal("a NaN age says 'age unknown'", formatRateAge(NaN), "age unknown");
equal("a negative age says 'age unknown'", formatRateAge(-5), "age unknown");
check(
  "an unknown age is not 'now'",
  formatRateAge(null) !== "now" && formatRateAge(NaN) !== "now"
);

// ---------------------------------------------------------------------------
// test_a_fallback_rate_is_never_presented_as_live
// ---------------------------------------------------------------------------

equal("the live source is live", isRateLive("open.er-api"), true);
equal("the backend is live", isRateLive("local_backend"), true);
equal("the pre-read cache is live (it was stored from a fetch)", isRateLive("cache"), true);
equal("JPY itself is not the fallback", isRateLive("base"), true);
equal("the fallback constant is NOT live", isRateLive("fallback"), false);
equal("an unknown provenance is not live", isRateLive("unknown"), false);
equal("a missing source is not live", isRateLive(null), false);
equal("an empty source is not live", isRateLive(""), false);

equal(
  "a fallback is labelled as a fallback, not as a rate",
  describeRateFreshness("fallback", 12, false),
  "no live rate yet — showing the built-in fallback, not a market rate"
);
check(
  "the fallback is in the stale bucket whatever the timestamp says",
  rateFreshness("fallback", 0, false) === "stale"
);
equal("the fallback badge reads 'fallback'", rateFreshnessBadge("fallback", 0, false), "fallback");
equal("a missing source badges as 'fallback'", rateFreshnessBadge(undefined, 0, false), "fallback");

equal(
  "the JPY base says no conversion is needed",
  describeRateFreshness("base", 0, false),
  "JPY is the stored base (no conversion rate needed)"
);

// A live rate reads as live + how old + where it came from + which pull refreshed it.
equal(
  "a live, fresh rate names its source, its age and the pull",
  describeRateFreshness("open.er-api", 12 * 60, false),
  "live open.er-api · updated 12m ago (last scan)"
);
check(
  "the pull can be named (the worker's sweep, not this browser)",
  describeRateFreshness("open.er-api", 60, false, "updated on every scan").includes(
    "(updated on every scan)"
  )
);
check(
  "a stale live rate says STALE",
  describeRateFreshness("open.er-api", 3 * 24 * 60 * 60, true).includes("STALE")
);
check(
  "a fresh live rate does not say STALE",
  !describeRateFreshness("open.er-api", 60, false).includes("STALE")
);
check(
  "an unknown age is shown as unknown, not as 'now'",
  describeRateFreshness("open.er-api", null, true).includes("age unknown")
);

// ---------------------------------------------------------------------------
// test_an_ageing_rate_is_distinguishable_from_a_fresh_one
// ---------------------------------------------------------------------------

equal("just fetched is fresh", rateFreshness("open.er-api", 0, false), "fresh");
equal(
  "the fresh window's edge is fresh",
  rateFreshness("open.er-api", FX_FRESH_WITHIN_SECONDS, false),
  "fresh"
);
equal(
  "a second past it is aging",
  rateFreshness("open.er-api", FX_FRESH_WITHIN_SECONDS + 1, false),
  "aging"
);
equal(
  "the aging window's edge is still aging",
  rateFreshness("open.er-api", FX_AGING_WITHIN_SECONDS, false),
  "aging"
);
equal(
  "a second past the aging window is stale",
  rateFreshness("open.er-api", FX_AGING_WITHIN_SECONDS + 1, false),
  "stale"
);
equal("the server's stale verdict wins", rateFreshness("open.er-api", 5, true), "stale");
equal("an unknown age is stale, never fresh", rateFreshness("open.er-api", null, false), "stale");

equal("a fresh live rate badges 'live'", rateFreshnessBadge("open.er-api", 0, false), "live");
equal(
  "an aging rate badges 'aging'",
  rateFreshnessBadge("open.er-api", FX_FRESH_WITHIN_SECONDS + 30, false),
  "aging"
);
equal(
  "a stale rate badges 'stale'",
  rateFreshnessBadge("open.er-api", FX_AGING_WITHIN_SECONDS + 30, false),
  "stale"
);
equal(
  "a live rate the server already called stale badges 'stale'",
  rateFreshnessBadge("open.er-api", 5, true),
  "stale"
);
// The store's verdict is the merged one, but the age alone can also be past the threshold
// while `stale` was not set by the reader -- the badge follows the BUCKET, so the word and
// the colour cannot disagree. (This pair caught a real bug in this module.)
equal(
  "an old rate badges 'stale' even when only the age says so",
  rateFreshnessBadge("open.er-api", FX_AGING_WITHIN_SECONDS + 30, false),
  "stale"
);
equal(
  "an unknown age badges 'stale', not 'aging'",
  rateFreshnessBadge("open.er-api", null, false),
  "stale"
);
const badgeAndBucketAgree = [0, FX_FRESH_WITHIN_SECONDS + 1, FX_AGING_WITHIN_SECONDS + 1, null].every(
  (age) => {
    const bucket = rateFreshness("open.er-api", age, false);
    const badge = rateFreshnessBadge("open.er-api", age, false);
    return bucket === "fresh" ? badge === "live" : badge === bucket;
  }
);
check("the badge and the colour bucket never disagree", badgeAndBucketAgree);

// The three buckets are mutually exclusive and cover every input.
const buckets = new Set(
  [0, 15 * 60, 6 * 60 * 60, 7 * 24 * 60 * 60, null].map((age) =>
    rateFreshness("open.er-api", age, false)
  )
);
equal(
  "the buckets used across the range are exactly fresh/aging/stale",
  [...buckets].sort(),
  ["aging", "fresh", "stale"]
);

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\nfxFreshness: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} fxFreshness assertion(s) failed`);
}

console.log(`fxFreshness: ${checks} checks passed`);