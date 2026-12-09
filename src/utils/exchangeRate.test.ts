/**
 * Offline assertions for the JPY-pair exchange-rate cache (TASKS.md §T53).
 *
 * Same shape as `interleave.test.ts` / `columns.test.ts` — pure data in, pure data out, no
 * DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/exchangeRate.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * The case that matters is the §T53 defect: before this card the cache key was ONE fixed
 * name (`jdf_exchange_rate_jpy_hkd`) and the plausibility guard was ONE HKD-shaped band, so
 * once the target currency became a setting, switching HKD -> USD either read HKD's number
 * as USD's or silently fell back. `test_the_rate_cache_is_keyed_by_currency_pair` below is
 * that regression, stated against the real `localStorage` path.
 */
import {
  CURRENCY_LABELS,
  CURRENCY_OPTIONS,
  CURRENCY_SYMBOLS,
  DEFAULT_PAIR,
  FALLBACK_RATES,
  PLAUSIBLE_RATE_BANDS,
  currencyCycle,
  getCachedExchangeRate,
  nextCurrencyInCycle,
  plausibleRate,
  rateCacheKey,
  rateUpdatedKey,
  readTargetCurrency,
  saveRate,
  saveTargetCurrency,
} from "./currencyPairs";
import { formatCurrency } from "./formatters";
import type { Currency, CurrencyPair } from "../types";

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

/** A localStorage stand-in: the same interface `columns.test.ts` stubs, plus removeItem. */
const withStorage = (body: (store: Record<string, string>) => void) => {
  const g = globalThis as unknown as { localStorage?: unknown };
  const had = Object.prototype.hasOwnProperty.call(g, "localStorage");
  const previous = g.localStorage;
  const store: Record<string, string> = {};
  g.localStorage = {
    getItem: (key: string) => (key in store ? store[key] : null),
    setItem: (key: string, value: string) => { store[key] = String(value); },
    removeItem: (key: string) => { delete store[key]; },
    clear: () => { Object.keys(store).forEach((k) => delete store[k]); },
  };
  try {
    body(store);
  } finally {
    if (had) g.localStorage = previous;
    else delete g.localStorage;
  }
};

const pair = (target: Currency): CurrencyPair => ({ base: "JPY", target });

// ---------------------------------------------------------------------------
// test_the_rate_cache_is_keyed_by_currency_pair
// ---------------------------------------------------------------------------

/**
 * Cache HKD at its real rate, then ask for USD. USD must NOT be served HKD's number — not
 * from the pair key, not from the legacy fixed key, and not through the plausibility guard,
 * which is now per-currency instead of one HKD-shaped band.
 */
withStorage((store) => {
  saveRate(pair("HKD"), 0.0496, "2026-11-11T09:00:00.000Z");

  equal("HK$ 0.0496 is cached for HKD", getCachedExchangeRate(pair("HKD")).rate, 0.0496);
  equal("the HKD read is a cache hit", getCachedExchangeRate(pair("HKD")).source, "cache");

  const usd = getCachedExchangeRate(pair("USD"));
  check("switching HKD -> USD does not return the HKD rate", usd.rate !== 0.0496, `got ${usd.rate}`);
  equal("USD falls back to the USD fallback, not another pair's cache", usd.rate, FALLBACK_RATES.USD);
  equal("... and says so", usd.source, "fallback");

  // And the other way round: a cached USD number is never handed to HKD.
  saveRate(pair("USD"), 0.00655, "2026-11-11T09:05:00.000Z");
  equal("USD now reads its own cached value", getCachedExchangeRate(pair("USD")).rate, 0.00655);
  equal("HKD still reads HKD's value", getCachedExchangeRate(pair("HKD")).rate, 0.0496);
  equal(
    "the two pairs use different keys",
    [rateCacheKey(pair("HKD")), rateCacheKey(pair("USD"))],
    ["jdf_fx_rate_v2:JPY->HKD", "jdf_fx_rate_v2:JPY->USD"]
  );
  equal(
    "... and different timestamp keys",
    [rateUpdatedKey(pair("HKD")), rateUpdatedKey(pair("USD"))],
    ["jdf_fx_rate_v2:JPY->HKD:updated", "jdf_fx_rate_v2:JPY->USD:updated"]
  );
  equal("the keys are not the pre-§T53 name", store["jdf_exchange_rate_jpy_hkd"], undefined);
});

// A pre-§T53 cache (the old fixed key) is never inherited by a pair, and is deleted.
withStorage((store) => {
  store["jdf_exchange_rate_jpy_hkd"] = "0.0515";
  store["jdf_exchange_rate_updated"] = "2026-10-01T00:00:00.000Z";

  equal("the legacy HKD key is not read as the HKD pair", getCachedExchangeRate(pair("HKD")).source, "fallback");
  equal("the legacy key is deleted on read", store["jdf_exchange_rate_jpy_hkd"], undefined);
  equal("the legacy timestamp is deleted too", store["jdf_exchange_rate_updated"], undefined);
});

// ---------------------------------------------------------------------------
// The per-currency plausibility guard (replaces one HKD-shaped band).
// ---------------------------------------------------------------------------

for (const currency of CURRENCY_OPTIONS) {
  check(`a real ${currency} rate is plausible`, plausibleRate(currency, FALLBACK_RATES[currency]));
  equal(`0 ${currency} is rejected`, plausibleRate(currency, 0), false);
  equal(`NaN ${currency} is rejected`, plausibleRate(currency, NaN), false);
  equal(`null ${currency} is rejected`, plausibleRate(currency, null), false);
}
equal("a USD rate is NOT judged against the old HKD band", plausibleRate("USD", 0.0065), true);
equal("a KRW rate is NOT judged against the old HKD band", plausibleRate("KRW", 9.1), true);
equal("the HKD band is unchanged from before §T53", PLAUSIBLE_RATE_BANDS.HKD, { min: 0.01, max: 0.2 });
equal("an absurd HKD number is still rejected", plausibleRate("HKD", 0.0515 * 100), false);
equal("an absurd USD number is still rejected", plausibleRate("USD", 15), false);

// A cached value outside its own pair's band falls back instead of rendering garbage.
withStorage((store) => {
  store[rateCacheKey(pair("HKD"))] = "9.1"; // a KRW-shaped number under the HKD key
  equal("an implausible cached HKD value is ignored", getCachedExchangeRate(pair("HKD")).source, "fallback");
});

// JPY is the base: rate 1, always, and never a cache read.
withStorage((store) => {
  store[rateCacheKey(pair("JPY"))] = "0.0496";
  equal("the JPY pair is the base rate 1", getCachedExchangeRate(pair("JPY")).rate, 1);
  equal("... and says it is the base", getCachedExchangeRate(pair("JPY")).source, "base");
});

// The default pair is still JPY -> HKD, i.e. the behaviour that shipped before §T53.
equal("the default pair is JPY -> HKD", DEFAULT_PAIR, { base: "JPY", target: "HKD" });
withStorage(() => {
  equal("no cache at all reads the HKD fallback", getCachedExchangeRate().rate, FALLBACK_RATES.HKD);
});

// ---------------------------------------------------------------------------
// The target currency is a SETTING (§T53 acceptance d), not a hardcoded HKD.
// ---------------------------------------------------------------------------

equal(
  "the setting offers HKD, USD, EUR, GBP, CNY, KRW and TWD alongside JPY",
  CURRENCY_OPTIONS,
  ["JPY", "HKD", "USD", "EUR", "GBP", "CNY", "KRW", "TWD"]
);
equal("every option has a symbol", CURRENCY_OPTIONS.filter((c) => !CURRENCY_SYMBOLS[c]), []);
equal("every option has a label", CURRENCY_OPTIONS.filter((c) => !CURRENCY_LABELS[c]), []);
equal("every option has a fallback rate", CURRENCY_OPTIONS.filter((c) => !(c in FALLBACK_RATES)), []);

withStorage((store) => {
  equal("unset target defaults to HKD", readTargetCurrency(), "HKD");
  saveTargetCurrency("USD");
  equal("a saved target is read back", readTargetCurrency(), "USD");
  equal("it is stored under the versioned key", store["jdf_fx_target_v2"], "USD");
  saveTargetCurrency("KRW");
  equal("the target is changeable", readTargetCurrency(), "KRW");

  store["jdf_fx_target_v2"] = "XXX";
  equal("an unknown stored target falls back to HKD", readTargetCurrency(), "HKD");
});

// The pre-§T53 `jdf_currency` is migrated once and deleted, never read twice.
withStorage((store) => {
  store["jdf_currency"] = "HKD";
  equal("the legacy view toggle seeds the target", readTargetCurrency(), "HKD");
  equal("... and the legacy key is deleted", store["jdf_currency"], undefined);
});
withStorage((store) => {
  store["jdf_currency"] = "JPY";
  equal("a legacy JPY view means 'not converted'", readTargetCurrency(), "HKD");
  equal("... and the legacy key is deleted", store["jdf_currency"], undefined);
});

// ---------------------------------------------------------------------------
// One click switches currency: the cycle the pair control walks.
// ---------------------------------------------------------------------------

equal("default cycle is the old JPY <-> HKD toggle", currencyCycle("HKD"), ["JPY", "HKD"]);
equal("with a USD target it is JPY <-> USD", currencyCycle("USD"), ["JPY", "USD"]);
equal("JPY alone is a one-element cycle", currencyCycle("JPY"), ["JPY"]);
/**
 * **§T119 re-cut these five lines rather than deleting them.** They used to pin the *opposite*:
 *
 *     equal("an alternative target is folded in, JPY first", currencyCycle("USD", "HKD"),
 *           ["JPY", "USD", "HKD"]);                          // <- the three-way cycle
 *     equal("a three-way cycle advances", nextCurrencyInCycle("USD", "USD", "HKD"), "HKD");
 *     equal("... and wraps", nextCurrencyInCycle("HKD", "USD", "HKD"), "JPY");
 *
 * The pin was accurate and the behaviour was wrong. The owner, after §T113 moved the selector
 * into the menu: *"it only needs to toggle between jpy and the active currency. rightnow it
 * cycles between hkd, jpy, (previously (if back to hkd) active currency."* — because `App` sets
 * `altTarget` to the outgoing target on every change, so after HKD -> USD the toggle walked
 * `JPY -> USD -> HKD -> JPY`.
 *
 * So the assertion is **inverted in place**, on the same three inputs, which is what keeps this
 * honest: the old expectations are still here, now as the documented defect, and the new ones say
 * what must be true instead. `currencyToggle.test.ts` widens this to every target crossed with
 * every possible `altTarget`; this block stays as the §T53-era record of the same rule.
 */
equal(
  "§T119 an alternative target is NOT folded in (was: [\"JPY\",\"USD\",\"HKD\"])",
  currencyCycle("USD", "HKD"),
  ["JPY", "USD"]
);
equal("one click from JPY lands on the target", nextCurrencyInCycle("JPY", "USD"), "USD");
equal("one click from the target returns to JPY", nextCurrencyInCycle("USD", "USD"), "JPY");
equal(
  "§T119 a stale altTarget advances to JPY, not to the previous target (was: \"HKD\")",
  nextCurrencyInCycle("USD", "USD", "HKD"),
  "JPY"
);
equal(
  "§T119 ... so an impossible current value still resolves inside the two-state cycle (was: \"JPY\")",
  nextCurrencyInCycle("HKD", "USD", "HKD"),
  "JPY"
);
equal("an unexpected current value starts the cycle", nextCurrencyInCycle("EUR", "USD"), "JPY");

// ---------------------------------------------------------------------------
// Rendering: the converted price carries the target's symbol (§T53 acceptance d).
// ---------------------------------------------------------------------------

equal("JPY renders the stored amount, untouched", formatCurrency(28000, "JPY"), "¥28,000");
equal("HKD converts and uses HK$", formatCurrency(28000, "HKD", 0.0496), "HK$1,389");
equal("USD converts and uses $", formatCurrency(28000, "USD", 0.0066), "$185");
equal("EUR converts and uses €", formatCurrency(28000, "EUR", 0.0061), "€171");
equal("GBP converts and uses £", formatCurrency(28000, "GBP", 0.0052), "£146");
equal("CNY converts and uses CN¥", formatCurrency(28000, "CNY", 0.047), "CN¥1,316");
equal("KRW converts and uses ₩", formatCurrency(28000, "KRW", 9.1), "₩254,800");
equal("TWD converts and uses NT$", formatCurrency(28000, "TWD", 0.21), "NT$5,880");
equal(
  "a non-JPY currency is never rendered with the yen sign",
  formatCurrency(28000, "USD", 0.0066).startsWith("¥"),
  false
);
equal("a missing rate falls back per currency", formatCurrency(10000, "USD", NaN), `$${Math.round(10000 * FALLBACK_RATES.USD)}`);

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\nexchangeRate: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} exchangeRate assertion(s) failed`);
}

console.log(`exchangeRate: ${checks} checks passed`);
