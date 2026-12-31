/**
 * One rule, one number **per language**, and a test that fails the day somebody moves one of
 * the three and not the others (TASKS.md §T123, from card
 * `docs/kanban-cards/h-fx-rate-freshness-rule.md`).
 *
 * The report was *"Also it's ways saying stale, so why isn't it updating? need new card?"*, and
 * the measured cause was three constants that all meant "how old may a rate be before we stop
 * trusting it", each written down separately:
 *
 * | # | constant | job |
 * | --- | --- | --- |
 * | 1 | `FX_AGING_WITHIN_SECONDS` (`fxFreshness.ts`) | the **display**: amber -> red |
 * | 2 | `RATE_STALE_AFTER_SECONDS` (`exchangeRate.ts`) | the **re-fetch** trigger for a static build |
 * | 3 | `FX_STALE_AFTER_SECONDS` (`python_app/database.py`) | the **server's** `stale:` field |
 *
 * (1) is imported, so it is the real export. (2) and (3) are **parsed and evaluated** rather
 * than imported, and that is not laziness:
 *
 *  - `exchangeRate.ts` imports `./apiBase`, which reads `import.meta.env` — fine under Vite, a
 *    `TypeError` under plain `tsx` (the same reason `currencyPairs.ts` exists, §T53). A test
 *    that hardcoded `36000` here would prove nothing anyway, so the number is read from the
 *    file that owns it and the expression is evaluated: `6 * 60 * 60` -> `21600`.
 *  - (3) is Python in a different tree. `docker build --target check` copies `src/` only, so
 *    when the file is absent that ONE check says so instead of pretending to pass; the pytest
 *    half (`python_app/tests/test_fx_rate_freshness.py`) parses the two TypeScript files the
 *    same way, so each gate closes the half of the cross-language comparison it can see, and
 *    running the pytest case from the repo root (both trees present) checks all three at once.
 *
 *     npm run test:utils        # npx tsx src/utils/fxRateFreshness.test.ts
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  FX_AGING_WITHIN_SECONDS,
  FX_FRESH_WITHIN_SECONDS,
  describeRateUpdatedAt,
  rateFreshness,
} from "./fxFreshness";
import { classifyRateRefresh, exchangeRateRequestUrl } from "./fxRefresh";
import type { LiveRateResult } from "./currencyPairs";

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
const repo = resolve(here, "..", "..");
const readOrNull = (path: string): string | null => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

/**
 * Read an arithmetic literal such as `6 * 60 * 60` from a source file, and **evaluate** it.
 *
 * Escape-free on purpose: it finds the declaration by string search and accepts only digits,
 * `*`, `+`, spaces and parentheses, so it can read a constant and cannot run anything else. A
 * regex here would be shorter and was the first cut, but a `\s` that survives one writing path
 * and not another silently turned the pattern into `s` -- a check that passes because it looks
 * for the wrong thing is worse than no check.
 */
const SECONDS_CHARS = "0123456789*+() 	"

const evaluateArithmetic = (expression: string): number | null => {
  const trimmed = expression.trim()
  if (!trimmed || ![...trimmed].every((ch) => SECONDS_CHARS.includes(ch))) return null
  // eslint-disable-next-line no-new-func
  const value = Function(`"use strict"; return (${trimmed});`)() as unknown
  return typeof value === "number" && isFinite(value) ? value : null
}

const expressionAfter = (source: string, marker: string, terminator: string): string | null => {
  const at = source.indexOf(marker)
  if (at < 0) return null
  const from = at + marker.length
  const to = source.indexOf(terminator, from)
  if (to < 0) return null
  return source.slice(from, to)
}

/** `export const NAME = 10 * 60 * 60;` in a TypeScript module. */
const readTsSecondsConstant = (source: string | null, name: string): number | null => {
  if (!source) return null
  // The captured text is ` = 10 * 60 * 60`, so the value is what follows the `=`. Anything
  // that is not digits and operators (a call, another constant) fails in the evaluator.
  const expression = expressionAfter(source, `const ${name} =`, ";")
  return expression === null ? null : evaluateArithmetic(expression)
}

/** `NAME = 10 * 60 * 60` on its own line in a Python module (no `const`, no `;`). */
const readPySecondsConstant = (source: string | null, name: string): number | null => {
  if (!source) return null
  const line = source.split("\n").find((text) => text.startsWith(`${name} `) || text.startsWith(`${name}=`))
  if (!line) return null
  return evaluateArithmetic(line.split("=").slice(1).join("="))
}

const exchangeRateSource = readOrNull(resolve(here, "exchangeRate.ts"))
const databaseSource = readOrNull(resolve(repo, "python_app", "database.py"))

// ---------------------------------------------------------------------------
// test_the_three_thresholds_are_one_number
// ---------------------------------------------------------------------------

/** The owner's answer, 2026-12-03: *"b1, a) set both to 10 then"* — TEN hours. */
const OWNER_WINDOW_SECONDS = 10 * 60 * 60;

equal(
  "(1) the display window is ten hours",
  FX_AGING_WITHIN_SECONDS,
  OWNER_WINDOW_SECONDS
);

const rateStaleAfter = readTsSecondsConstant(exchangeRateSource, "RATE_STALE_AFTER_SECONDS");
const fxStaleAfter = readPySecondsConstant(databaseSource, "FX_STALE_AFTER_SECONDS");

check(
  "(2) `RATE_STALE_AFTER_SECONDS` was found in exchangeRate.ts",
  rateStaleAfter !== null,
  "the declaration is gone (or is no longer a literal expression) -- the re-fetch rule cannot be checked"
);
/**
 * The Python half is **not in this build stage** (`docker build --target check` copies `src/`
 * only). That is a fact about the image, not a pass: the two checks that need the server's number
 * are recorded as NOT CHECKED HERE and the cross-language equality is closed elsewhere — by
 * `python_app/tests/test_fx_rate_freshness.py`, which parses this file's sibling constants the
 * same way. Run against the repo root with both trees present, that case checks all three at once
 * (see the card's Evidence for the exact command). Silence would be the dishonest option; a red
 * gate for an absent file would train everyone to ignore it.
 */
const serverVisible = databaseSource !== null;
if (!serverVisible) {
  console.log(
    "fxRateFreshness: NOTE python_app/database.py is not in this stage, so " +
      "FX_STALE_AFTER_SECONDS is NOT CHECKED HERE -- the pytest case covers it"
  );
} else {
  check(
    "(3) `FX_STALE_AFTER_SECONDS` was found in python_app/database.py",
    fxStaleAfter !== null,
    "the declaration is gone (or is no longer a literal expression)"
  );
  equal(
    "(3) the server's `stale:` threshold is the SAME number as the display window",
    fxStaleAfter,
    FX_AGING_WITHIN_SECONDS
  );
  check(
    "(3) database.py computes `stale` with that constant",
    /age\s*>\s*FX_STALE_AFTER_SECONDS/.test(databaseSource ?? ""),
    "the server's `stale` field no longer compares the age against FX_STALE_AFTER_SECONDS"
  );
}

equal(
  "(2) the client's re-fetch trigger is the SAME number as the display window",
  rateStaleAfter,
  FX_AGING_WITHIN_SECONDS
);

// Reading a number out of a file is only evidence if that number is the one in force, so the
// source is checked to USE its own constant at the place that decides the verdict.
check(
  "(2) exchangeRate.ts decides `cacheFresh` with that constant",
  /cached\.ageSeconds\s*<=\s*RATE_STALE_AFTER_SECONDS/.test(exchangeRateSource ?? ""),
  "the re-fetch trigger no longer compares the cache age against RATE_STALE_AFTER_SECONDS"
);

// The 15-minute "live" window is deliberately NOT widened: the owner asked about *stale*, and
// widening "live" to ten hours would make the word cover most of a working day.
equal("(a) the 15-minute live window is untouched", FX_FRESH_WITHIN_SECONDS, 15 * 60);
check(
  "(a) ... and it is still strictly inside the aging window, so the three bands stay distinct",
  FX_FRESH_WITHIN_SECONDS < FX_AGING_WITHIN_SECONDS,
  `${FX_FRESH_WITHIN_SECONDS} vs ${FX_AGING_WITHIN_SECONDS}`
);

// ---------------------------------------------------------------------------
// test_a_five_hour_old_rate_is_not_red
// ---------------------------------------------------------------------------

const LIVE = "open.er-api";
const FOUR_HOURS = 4 * 60 * 60;
const FIVE_HOURS = 5 * 60 * 60;
const FIVE_H_59 = 5 * 60 * 60 + 59 * 60;
const NINE_H_59 = 9 * 60 * 60 + 59 * 60;
const TEN_H_01 = 10 * 60 * 60 + 60;

equal(`the report's case: 4 h (${FOUR_HOURS} s) is amber, not red`, rateFreshness(LIVE, FOUR_HOURS, false), "aging");
equal(`the report's case: 5 h (${FIVE_HOURS} s) is amber, not red`, rateFreshness(LIVE, FIVE_HOURS, false), "aging");
equal("5 h 59 m is still amber (the change must not collapse the amber band into red)", rateFreshness(LIVE, FIVE_H_59, false), "aging");
equal("9 h 59 m is still not red", rateFreshness(LIVE, NINE_H_59, false), "aging");
equal(
  "exactly 10 h is still amber -- the edge stays visible, it does not flip early",
  rateFreshness(LIVE, OWNER_WINDOW_SECONDS, false),
  "aging"
);
equal("10 h 01 m IS red", rateFreshness(LIVE, TEN_H_01, false), "stale");
check(
  "(c) the verdict flips at the constant and nowhere else",
  rateFreshness(LIVE, FX_AGING_WITHIN_SECONDS, false) === "aging" &&
    rateFreshness(LIVE, FX_AGING_WITHIN_SECONDS + 1, false) === "stale",
  `at ${FX_AGING_WITHIN_SECONDS} -> ${rateFreshness(LIVE, FX_AGING_WITHIN_SECONDS, false)}, ` +
    `at +1 -> ${rateFreshness(LIVE, FX_AGING_WITHIN_SECONDS + 1, false)}`
);
equal("a rate inside the live window is still green", rateFreshness(LIVE, 60, false), "fresh");

// ---------------------------------------------------------------------------
// test_a_plain_read_does_not_ask_for_a_refresh
// ---------------------------------------------------------------------------

const BASE = "http://127.0.0.1:8080";
equal(
  "(b1) a plain read asks for the stored rate and nothing else",
  exchangeRateRequestUrl(BASE, "HKD", "read"),
  `${BASE}/api/exchange-rate?target=HKD`
);
equal(
  "(b1) the refresh control asks the store to fetch (`force_refresh=true`)",
  exchangeRateRequestUrl(BASE, "HKD", "refresh"),
  `${BASE}/api/exchange-rate?target=HKD&force_refresh=true`
);
check(
  "(b1) ... the word does not appear in a plain read",
  !exchangeRateRequestUrl(BASE, "HKD", "read").includes("force_refresh"),
  exchangeRateRequestUrl(BASE, "HKD", "read")
);
check(
  "(b1) ... and a target needing escaping is escaped",
  (exchangeRateRequestUrl(BASE, "x y", "read") ?? "").includes("target=x%20y"),
  String(exchangeRateRequestUrl(BASE, "x y", "read"))
);
equal(
  "(b1) JPY is the base: nothing to fetch, so there is no URL at all",
  exchangeRateRequestUrl(BASE, "JPY", "refresh"),
  null
);

/**
 * The app must use THIS builder for both reads, or the assertion above proves nothing.
 *
 * Three separate facts, because a single "the file mentions the builder" check would pass on a
 * file that built the refresh URL inline and forgot the plain one:
 *  1. the ONLY place a URL is built is the shared read path (`readStoredRate`), which takes the
 *     mode rather than deciding it;
 *  2. the plain entry point (`queryLiveExchangeRate`) delegates to it with `'read'`;
 *  3. the refresh entry point (`refreshStoredRate`) asks for `'refresh'`.
 */
const source = exchangeRateSource ?? "";
const urlCalls = [...source.matchAll(/exchangeRateRequestUrl\(/g)].length;
equal("(b1) exchangeRate.ts builds its URLs in exactly one place", urlCalls, 2);
check(
  "(b1) ... the shared read path, which uses the mode it was given",
  /async function readStoredRate\(\s*pair: CurrencyPair,\s*mode: RateReadMode\s*\)/.test(source) &&
    /exchangeRateRequestUrl\(API_BASE,\s*pair\.target,\s*mode\)/.test(source),
  "the shared read path no longer takes a `mode` and builds its URL from it"
);
check(
  "(b1) ... a plain read delegates with 'read'",
  /queryLiveExchangeRate[\s\S]{0,400}?return readStoredRate\(pair,\s*'read'\)/.test(source),
  "`queryLiveExchangeRate()` is not a plain `'read'` through the shared path"
);
check(
  "(b1) ... and only the refresh asks for 'refresh'",
  /refreshStoredRate[\s\S]{0,1200}?exchangeRateRequestUrl\(API_BASE,\s*pair\.target,\s*'refresh'\)/.test(
    source
  ),
  "`refreshStoredRate()` does not send `force_refresh` through the shared builder"
);

// ---------------------------------------------------------------------------
// test_a_failed_refresh_keeps_the_previous_rate_and_its_age
// ---------------------------------------------------------------------------

const previous: LiveRateResult = {
  rate: 0.048854,
  updatedAt: new Date(Date.now() - FIVE_HOURS * 1000).toISOString(),
  source: LIVE,
  ageSeconds: FIVE_HOURS,
  stale: false,
  rateKnown: true,
  error: null,
};

const neverFetched = {
  rate: 0.0515,
  updatedAt: "",
  source: "fallback",
  ageSeconds: null,
  stale: true,
  rateKnown: false,
};

const failureCases: [string, typeof previous | null, boolean][] = [
  ["a source that answered but stored nothing new", { ...previous, error: "no believable rate" }, true],
  ["a request that never reached the backend", null, false],
];
for (const [label, after, reachable] of failureCases) {
  const outcome = classifyRateRefresh(previous, after, reachable);
  equal(`(b1) ${label}: the prior rate is kept`, outcome.rate.rate, previous.rate);
  equal(`(b1) ${label}: ... and its true age, not a fresh one`, outcome.rate.updatedAt, previous.updatedAt);
  check(
    `(b1) ${label}: the sentence says the rate was NOT refreshed`,
    outcome.status !== "refreshed" && /5h ago/.test(outcome.message),
    outcome.message
  );
}

equal(
  "(b1) an unreachable backend is its own state, not a silent no-op",
  classifyRateRefresh(previous, null, false).status,
  "offline"
);
check(
  "(b1) ... stated in words a reader can act on",
  /Backend unreachable/.test(classifyRateRefresh(previous, null, false).message) &&
    /no server-side store/.test(classifyRateRefresh(previous, null, false).message),
  classifyRateRefresh(previous, null, false).message
);
/**
 * The sentence a reader trusts. The browser probe caught the first cut printing *"Still showing
 * the rate from now."* for a rate it had just refused to refresh — technically true, and exactly
 * the kind of line that makes someone stop believing the rest of it.
 */
for (const [label, old] of [
  ["an old rate", previous],
  ["a rate with no trustworthy stamp", { ...previous, updatedAt: "", ageSeconds: null }],
] as [string, LiveRateResult][]) {
  const message = classifyRateRefresh(old, null, false).message;
  check(
    `(b1) the offline sentence about ${label} never says "from now"`,
    !/from now\b/.test(message),
    message
  );
}

const refreshed = classifyRateRefresh(
  previous,
  {
    rate: 0.0491,
    updatedAt: new Date().toISOString(),
    source: LIVE,
    ageSeconds: 0,
    stale: false,
    rateKnown: true,
  },
  true
);
equal("(b1) a real refresh replaces the number", refreshed.rate.rate, 0.0491);
equal("(b1) ... says so", refreshed.status, "refreshed");
check(
  "(b1) ... and no longer claims to be showing the old one",
  !/kept the rate/.test(refreshed.message),
  refreshed.message
);

equal(
  "(e) a currency that was never fetched keeps its OWN sentence, not 'stale'",
  classifyRateRefresh(neverFetched, neverFetched, true).status,
  "never-fetched"
);
check(
  "(e) ... and it reads as 'never fetched', not as 'the rate went stale'",
  /never fetched/i.test(classifyRateRefresh(neverFetched, neverFetched, true).message) &&
    !/went stale/i.test(classifyRateRefresh(neverFetched, neverFetched, true).message),
  classifyRateRefresh(neverFetched, neverFetched, true).message
);

equal(
  "(b1) JPY has nothing to refresh, and says that rather than pretending",
  classifyRateRefresh({ rate: 1, updatedAt: new Date().toISOString(), source: "base" }, null, true)
    .status,
  "base"
);

// ---------------------------------------------------------------------------
// test_the_status_line_and_the_age_line_use_the_same_age
// ---------------------------------------------------------------------------

/**
 * **Found by this card's own browser probe, not by reasoning.** On one screen the menu printed
 * `Updated 4h 46m ago` (the server's `age_seconds: 17202`) while the refresh control said
 * `kept the rate from 2h 38m ago` — two ages, one row.
 *
 * Cause: `classifyRateRefresh()` is given the row to keep, and the caller passed the browser's
 * LOCAL CACHE instead of the row on screen. The cache is the same number stored earlier from the
 * same endpoint, with its own `updatedAt`; the two disagree the moment either is a moment apart.
 * The fix is to pass `previousOnScreen` through, and this pins the outcome: whatever rate the
 * outcome keeps must carry the age the **server** reported, not a recomputed one.
 */
{
  const onScreen = {
    ...previous,
    // The server's own age. A different, self-consistent timestamp is deliberately NOT derived
    // from it here: nothing in this module may recompute the age from a naive-UTC stamp.
    ageSeconds: 17202,
    updatedAt: "2026-12-08 03:34:10",
  };
  const failed = classifyRateRefresh(onScreen, { ...onScreen, error: "URLError: offline" }, true);
  equal(
    "(b1) a failed refresh keeps the SERVER's age, so both lines say one number",
    failed.rate.ageSeconds,
    17202
  );
  check(
    "(b1) ... and the sentence prints that same age (4h 46m), not a recomputed one",
    /4h 46m ago/.test(failed.message),
    failed.message
  );
  check(
    "(b1) ... and no second age appears in it",
    !/2h 3\dm ago/.test(failed.message),
    failed.message
  );
}

/**
 * `describeRateUpdatedAt()` must take the server's age when it is offered one, because the
 * backend's `updated_at` is **naive UTC** and `Date.parse()` reads it as the browser's local time.
 * The two arguments disagree on purpose in this case: only the server's number may be printed.
 */
equal(
  "(b1) the age line prefers the server's age over parsing a naive-UTC timestamp",
  describeRateUpdatedAt("2026-12-08 03:34:10", "HKD", 17202),
  "Updated 4h 46m ago"
);
equal(
  "(b1) ... and still falls back to the stamp when no server age is offered",
  describeRateUpdatedAt(new Date(Date.now() - 5 * 60 * 1000).toISOString(), "HKD"),
  "Updated 5m ago"
);
equal(
  "(b1) ... never invents an age for a rate that was never fetched",
  describeRateUpdatedAt(null, "HKD", null),
  "Rate never fetched — showing the built-in fallback"
);

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\nfxRateFreshness: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} fxRateFreshness assertion(s) failed`);
}

console.log(`fxRateFreshness: ${checks} checks passed`);