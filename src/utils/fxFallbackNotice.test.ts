/**
 * The feed says, in words, that a price is a built-in fallback — and says it for the right reason
 * (TASKS.md §T126).
 *
 * Same shape as `fxRateFreshness.test.ts` / `currencySetting.test.ts` — pure functions plus a read
 * of the JSX, no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/fxFallbackNotice.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * **The defect this pins.** Card I's headline was *"six of the seven convertible currencies have
 * never been fetched, so the feed prices them in a hardcoded constant and says nothing"*. Measured
 * again on 2026-12-08 the count was **four** of seven (USD and KRW had been written by §T123's
 * per-currency refresh, i.e. by a human clicking, so the set was a side effect and would drift) —
 * and the *"says nothing"* half was still exactly true. `formatCurrency()` fell back silently: a
 * ¥28,000 listing rendered **$185** on the constant where the live rate makes it **$175**, and in
 * CNY the constant is **~13 % high**, with no warning on the feed.
 *
 * **The trap this file is built around, because the card says so twice.** *"Never fetched"* and
 * *"the rate is old"* are different facts about different numbers, and fixing one hides the other.
 * So the banner keys on `rateKnown === false` (or a recorded error), and a `stale: true` rate whose
 * number IS known must NOT trigger it — otherwise a successful fetch covers for the next failure
 * and a months-old number renders as a market price again.
 *
 * **Never fetched is not stale, either**, and that is already `classifyRateRefresh()`'s rule
 * (`status: 'never-fetched'`, pinned by §T123's suite). This file adds the *feed-side* rendering and
 * deliberately reuses that module rather than writing a second rule — §T57 went wrong the first time
 * by having two.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { FALLBACK_RATES, TARGET_CURRENCY_OPTIONS, getCachedExchangeRate } from "./currencyPairs";
import type { LiveRateResult } from "./currencyPairs";
import { FX_FALLBACK_MARKER, formatCurrency } from "./formatters";
import {
  classifyRateRefresh,
  fxFallbackBannerVisible,
  fxFallbackLegend,
  fxFallbackNotice,
} from "./fxRefresh";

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

/* ---------------------------------------------------------------------------
 * The three rate shapes this card distinguishes, written out once
 * ------------------------------------------------------------------------- */

/** A currency the store has never fetched: the server's own fallback answer, measured 2026-12-08. */
const NEVER_FETCHED: LiveRateResult = {
  rate: FALLBACK_RATES.CNY,
  updatedAt: "",
  source: "fallback",
  ageSeconds: null,
  stale: true,
  rateKnown: false,
  error: "no rate has been stored yet",
};

/** A **live** rate that happens to be old. `stale: true` with `rateKnown: true` — acceptance (d). */
const OLD_BUT_KNOWN: LiveRateResult = {
  rate: 0.048854,
  updatedAt: "2026-12-01 03:34:10",
  source: "open.er-api",
  ageSeconds: 8 * 24 * 60 * 60,
  stale: true,
  rateKnown: true,
  error: null,
};

/** A known rate whose last refresh attempt failed: the number is the last good one. */
const FAILED_REFRESH: LiveRateResult = {
  ...OLD_BUT_KNOWN,
  ageSeconds: 4 * 60 * 60,
  stale: false,
  error: "URLError: Name or service not known",
};

/** A healthy market rate. */
const HEALTHY: LiveRateResult = {
  rate: 0.048854,
  updatedAt: "2026-12-08 06:05:36",
  source: "open.er-api",
  ageSeconds: 600,
  stale: false,
  rateKnown: true,
  error: null,
};

/* ---------------------------------------------------------------------------
 * 1. (c) the report's own fact: an unknown rate is stated, a known one is not
 * ------------------------------------------------------------------------- */

const neverFetchedNotice = fxFallbackNotice(NEVER_FETCHED, "CNY");
check(
  "T126 (c) a never-fetched currency produces a sentence on the feed",
  typeof neverFetchedNotice === "string" && neverFetchedNotice.length > 0,
  String(neverFetchedNotice)
);
check(
  "T126 (c) ... naming the CURRENCY, so the reader knows which prices are the estimate",
  /CNY/.test(neverFetchedNotice ?? ""),
  String(neverFetchedNotice)
);
check(
  "T126 (c) ... saying it is a built-in fallback, not a market rate",
  /built-in fallback/i.test(neverFetchedNotice ?? "") &&
    /not a market rate/i.test(neverFetchedNotice ?? ""),
  String(neverFetchedNotice)
);
check(
  "T126 (c) ... and saying WHY (no rate has ever been fetched)",
  /never .*been fetched|has ever been fetched/i.test(neverFetchedNotice ?? ""),
  String(neverFetchedNotice)
);

equal(
  "T126 (c) a KNOWN, healthy rate produces NO banner",
  fxFallbackNotice(HEALTHY, "HKD"),
  null
);

/* ---------------------------------------------------------------------------
 * 2. (d) an OLD rate is a different sentence and must NOT trigger this banner
 * ------------------------------------------------------------------------- */

equal(
  "T126 (d) `stale: true` with `rateKnown: true` does NOT trigger the fallback banner",
  fxFallbackNotice(OLD_BUT_KNOWN, "HKD"),
  null
);
equal(
  "T126 (d) ... and the banner is not visible for it either",
  fxFallbackBannerVisible(OLD_BUT_KNOWN, "HKD", false),
  false
);
check(
  "T126 (d) ... while the never-fetched case IS visible, so the two states stay distinguishable",
  fxFallbackBannerVisible(NEVER_FETCHED, "CNY", false) === true
);

/* ---------------------------------------------------------------------------
 * 3. A recorded error on a KNOWN rate is its own sentence — not "never fetched"
 * ------------------------------------------------------------------------- */

const failedNotice = fxFallbackNotice(FAILED_REFRESH, "HKD");
check(
  "T126 a failed refresh on a known rate is stated (the number is the last good one)",
  typeof failedNotice === "string" && /could not be refreshed/i.test(failedNotice),
  String(failedNotice)
);
check(
  "T126 ... quoting the recorded reason, because that is what the reader can act on",
  /URLError/.test(failedNotice ?? ""),
  String(failedNotice)
);
check(
  "T126 ... and NOT claiming the currency was never fetched",
  !/never/i.test(failedNotice ?? ""),
  String(failedNotice)
);

/* ---------------------------------------------------------------------------
 * 4. The trap, stated as a case: the banner must not key on "today's fetch worked"
 * ------------------------------------------------------------------------- */

/**
 * The card's first trap, in one assertion. A successful fetch produces `source: "open.er-api"`, so
 * a rule keyed on `source` would go quiet — and then the first sweep that fails would let a
 * months-old number render as a market price with nothing said. `rateKnown` is the store's statement
 * that no live number has *ever* been stored, and it does not move when a fetch succeeds.
 */
{
  const sameButSource = { ...NEVER_FETCHED, source: "open.er-api" };
  check(
    "T126 the banner keys on `rateKnown`, not on `source`",
    fxFallbackNotice(sameButSource, "CNY") !== null,
    "a fallback with source=open.er-api went silent -- the rule reads `source`"
  );
  const knownButStale = { ...HEALTHY, stale: true };
  equal(
    "T126 ... and not on `stale` either (that is the other trap)",
    fxFallbackNotice(knownButStale, "HKD"),
    null
  );
}

/* ---------------------------------------------------------------------------
 * 5. JPY is the base: nothing to caveat, and no banner on stored yen
 * ------------------------------------------------------------------------- */

equal("T126 JPY prices are stored yen — no caveat", fxFallbackNotice(NEVER_FETCHED, "JPY"), null);
equal(
  "T126 ... and the `base` source never produces one either",
  fxFallbackNotice({ rate: 1, updatedAt: "", source: "base", rateKnown: true }, "HKD"),
  null
);

/* ---------------------------------------------------------------------------
 * 6. (c) the MARKER: the amount stays, the caveat sits beside it
 * ------------------------------------------------------------------------- */

equal(
  "T126 (c) an unknown rate marks the converted price with the fallback glyph",
  formatCurrency(28000, "CNY", FALLBACK_RATES.CNY, false),
  `CN¥1,316${FX_FALLBACK_MARKER}`
);
equal(
  "T126 (c) a known rate leaves the price unmarked, character for character",
  formatCurrency(28000, "CNY", FALLBACK_RATES.CNY, true),
  "CN¥1,316"
);
equal(
  "T126 (c) an absent verdict renders exactly the pre-§T126 string",
  formatCurrency(28000, "CNY", FALLBACK_RATES.CNY),
  "CN¥1,316"
);
equal(
  "T126 (c) the JPY branch is never marked (there is no conversion to caveat)",
  formatCurrency(28000, "JPY", 1, false),
  "¥28,000"
);

/**
 * **The deciding number from the card.** The constant is 0.047 and the live rate measured
 * 2026-12-08 is 0.041607, so the unmarked constant price for ¥28,000 is **CN¥1,316** where the
 * market rate makes it **CN¥1,165** — **+12.96 %**. The fix does not remove the number (decision
 * (c) keeps it); it makes the number say what it is.
 */
{
  const liveCny = 0.041607;
  const constant = formatCurrency(28000, "CNY", FALLBACK_RATES.CNY, false);
  const live = formatCurrency(28000, "CNY", liveCny, true);
  equal("T126 the constant price for ¥28,000 in CNY is CN¥1,316 (marked)", constant, "CN¥1,316†");
  equal("T126 ... and the live conversion is CN¥1,165 (unmarked)", live, "CN¥1,165");
  const overstated = ((FALLBACK_RATES.CNY - liveCny) / liveCny) * 100;
  check(
    "T126 ... so the constant is ~13% high, which is why the marker is not cosmetic",
    overstated > 12 && overstated < 14,
    `${overstated.toFixed(2)}%`
  );
}

/* ---------------------------------------------------------------------------
 * 7. The legend explains the glyph in words (§T33: not colour, not a bare symbol)
 * ------------------------------------------------------------------------- */

check(
  "T126 the legend names the marker and says 'not a market rate'",
  fxFallbackLegend("CNY").includes(FX_FALLBACK_MARKER) &&
    /not a market rate/.test(fxFallbackLegend("CNY")) &&
    /CNY/.test(fxFallbackLegend("CNY")),
  fxFallbackLegend("CNY")
);

/* ---------------------------------------------------------------------------
 * 8. Every offered target is a currency the backend must be able to fetch
 * ------------------------------------------------------------------------- */

/**
 * The card's backend half is *"one request, seven writes"*. The seven are `TARGET_CURRENCY_OPTIONS`
 * — the list the menu offers — so every one of them must have a sentence available. This is the
 * client-side half of the equality `python_app/tests/test_fx_rate_all_targets.py` checks from the
 * other side; the two together are the only way this repo can compare two languages.
 */
for (const target of TARGET_CURRENCY_OPTIONS) {
  check(
    `T126 ${target} has a fallback sentence available (it is an offered target)`,
    fxFallbackNotice(NEVER_FETCHED, target) !== null,
    "no sentence — a currency the menu offers would be silent on the feed"
  );
}
equal("T126 the offered target list is the seven the card measured", TARGET_CURRENCY_OPTIONS.length, 7);

/* ---------------------------------------------------------------------------
 * 9. Never-fetched is NOT stale: §T123's status is reused, not re-derived
 * ------------------------------------------------------------------------- */

{
  const outcome = classifyRateRefresh(NEVER_FETCHED, NEVER_FETCHED, true);
  equal(
    "T126 the never-fetched status is §T123's, not a second rule",
    outcome.status,
    "never-fetched"
  );
  const kept = classifyRateRefresh(OLD_BUT_KNOWN, FAILED_REFRESH, true);
  equal(
    "T126 a failed refresh is `kept`, a different status from `never-fetched`",
    kept.status,
    "kept"
  );
  const offline = classifyRateRefresh(OLD_BUT_KNOWN, null, false);
  equal("T126 an unreachable backend is `offline`, its own third status", offline.status, "offline");
}
check(
  "T126 `getCachedExchangeRate()` is still the ONE substitution that carries `rateKnown`",
  getCachedExchangeRate({ base: "JPY", target: "CNY" }).rateKnown === false
);

/* ---------------------------------------------------------------------------
 * 10. The browser half: the banner is rendered, reads the pure rule, and is not persisted
 * ------------------------------------------------------------------------- */

const here = dirname(fileURLToPath(import.meta.url));
const read = (...parts: string[]): string => readFileSync(resolve(here, "..", ...parts), "utf8");

/** Comments are stripped before every assertion — the §T51/§T112 rule. */
const stripComments = (source: string): string =>
  source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/^[ \t]*\/\/.*$/gm, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");

const appSource = read("App.tsx");
const appRender = stripComments(appSource);
const bannerSource = read("components", "FxRateFallbackBanner.tsx");
const bannerRender = stripComments(bannerSource);
const filterBarSource = read("components", "FilterBar.tsx");
const filterBarRender = stripComments(filterBarSource);

check(
  "T126 the banner component exists and is non-trivial",
  bannerRender.length > 500,
  `${bannerRender.length} chars`
);
check(
  "T126 the feed renders it",
  /<FxRateFallbackBanner\b/.test(appRender),
  "App.tsx does not render FxRateFallbackBanner -- the sentence would exist and be unreachable"
);
check(
  "T126 ... above the feed's listing grid",
  appRender.indexOf("<FxRateFallbackBanner") < appRender.indexOf('<FeedPager id="feed-pager"'),
  "the banner is rendered below the pager, i.e. under the prices it is about"
);
check(
  "T126 it takes the whole rate, so the rule and the component cannot disagree",
  /rate=\{rateInfo\}/.test(appRender),
  "the banner is not given `rateInfo`"
);
check(
  "T126 the banner's sentence comes from the pure module, not a second wording",
  /fxFallbackNotice/.test(bannerRender),
  "the component re-words the rule instead of importing it"
);
check(
  "T126 dismissing it is component state, never storage",
  /fxFallbackDismissed/.test(appRender) &&
    !/localStorage\.setItem\([^)]*fx[_-]?fallback/i.test(appRender),
  "the dismissal is persisted, so one click would silence the warning forever"
);
check(
  "T126 the banner says the state in words, not colour alone (§T33)",
  /<p\b/.test(bannerRender) && /role="status"/.test(bannerRender),
  "no textual sentence / no live status region"
);

/* ---------------------------------------------------------------------------
 * 11. (e) no dead rate prop: FilterBar either renders each rate prop or does not declare it
 * ------------------------------------------------------------------------- */

/**
 * The card's fourth defect. `rateSource`, `rateStale` and `rateError` were **declared and
 * destructured and rendered by nothing** — §T121 deleted the badge that read them and left the
 * props behind (the §T112 defect class), and `App.tsx` kept passing all three. That is why the feed
 * was silent: the data needed to say *"this is not a market rate"* was already in the component.
 *
 * **How this asserts it.** A source-level check, the shape `currencySetting.test.ts` uses: for each
 * rate prop, if it is DECLARED it must appear in the render body — so a live prop has at least three
 * occurrences (interface declaration, destructuring, render). Two is a dead one.
 */
{
  const RATE_PROPS = [
    "rateSource",
    "rateStale",
    "rateError",
    "rateAgeSeconds",
    "rateKnown",
    "exchangeRate",
  ];
  const occurrences = (source: string, name: string): number =>
    (source.match(new RegExp(`\\b${name}\\b`, "g")) ?? []).length;

  for (const prop of RATE_PROPS) {
    const declared = occurrences(filterBarRender, prop);
    check(
      `T126 (e) FilterBar's \`${prop}\` is not declared-and-unrendered`,
      declared === 0 || declared >= 3,
      `\`${prop}\` appears ${declared} time(s) in FilterBar.tsx -- declared and destructured but ` +
        `rendered by nothing (the §T112 dead-prop shape)`
    );
  }
  for (const gone of ["rateSource", "rateStale", "rateError"]) {
    equal(`T126 (e) FilterBar no longer declares \`${gone}\``, occurrences(filterBarRender, gone), 0);
    equal(`T126 (e) ... and App.tsx no longer passes \`${gone}\``, occurrences(appRender, gone), 0);
  }
}

/* ---------------------------------------------------------------------------
 * 12. (f) FALLBACK_RATES still exists, and is still the last resort
 * ------------------------------------------------------------------------- */

/**
 * §T22's rule: a failed fetch is not an answer, and a **labelled constant is what a static build
 * has**. The card's requirement is that its *use* becomes visible, not that it stops happening —
 * so the constant must still be here, still per-currency, and still the thing
 * `getCachedExchangeRate()` falls back to.
 */
check(
  "T126 (f) FALLBACK_RATES still exists with a rate for every currency",
  Object.keys(FALLBACK_RATES).length === 8 &&
    Object.values(FALLBACK_RATES).every((value) => typeof value === "number" && value > 0),
  JSON.stringify(FALLBACK_RATES)
);
check(
  "T126 (f) ... and is still what an empty cache falls back to",
  getCachedExchangeRate({ base: "JPY", target: "EUR" }).rate === FALLBACK_RATES.EUR,
  String(getCachedExchangeRate({ base: "JPY", target: "EUR" }).rate)
);
check(
  "T126 (f) ... and `formatCurrency()` still uses it for a missing rate (unchanged behaviour)",
  formatCurrency(10000, "USD", NaN) === `$${Math.round(10000 * FALLBACK_RATES.USD)}`,
  formatCurrency(10000, "USD", NaN)
);

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\nfxFallbackNotice: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} fxFallbackNotice assertion(s) failed`);
}

console.log(`fxFallbackNotice: ${checks} checks passed`);