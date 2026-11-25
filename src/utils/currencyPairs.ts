/**
 * The pure half of the currency-pair machinery (TASKS.md §T53): the per-currency metadata,
 * the **pair-keyed** rate cache, the plausibility guard, the configured target, and the one
 * click that switches currency.
 *
 * Split out of `exchangeRate.ts` on purpose: this file imports **nothing but types**, so
 * `npm run test:utils` (`npx tsx`) can exercise the cache without a bundler. `exchangeRate.ts`
 * imports `./apiBase`, which reads `import.meta.env` — fine under Vite, a `TypeError` under
 * plain Node, and the §T53 regression (`test_the_rate_cache_is_keyed_by_currency_pair`) has
 * to run in the gate, so the cache cannot live behind that import.
 */

import { Currency, CurrencyPair } from "../types";

/**
 * One rate, with everything the UI needs to render it HONESTLY (§T57).
 *
 * `source` and `updatedAt` were computed before this card and then thrown away; the
 * age/provenance fields below are what let the pair control say `live open.er-api ·
 * updated 12m ago` or `no live rate yet — showing the built-in fallback` instead of
 * printing an old number that looks exactly like a fresh one.
 */
export interface LiveRateResult {
  rate: number;
  /** When the number was **fetched** (never when it was read). */
  updatedAt: string;
  /** `open.er-api` / `local_backend` / `cache` / `fallback` / `base`. */
  source: string;
  /** Age of `updatedAt` in seconds; `null` when there is no timestamp to trust. */
  ageSeconds?: number | null;
  /** The server's own verdict (`app_settings` row older than its threshold). */
  stale?: boolean;
  /** False when the number is the labelled fallback constant, not a fetched rate. */
  rateKnown?: boolean;
  /** Why the last refresh failed, when the source did not answer. */
  error?: string | null;
}

/** `2026-11-11T09:00:00Z` -> seconds since then; `null` for anything unparseable. */
export function secondsSince(stamp: string | null | undefined, now: number = Date.now()): number | null {
  if (!stamp) return null;
  const parsed = Date.parse(stamp);
  if (!isFinite(parsed)) return null;
  return Math.max(0, Math.floor((now - parsed) / 1000));
}

/**
 * The default target (§T53): the pair the app has always shown. JPY stays the base — it is
 * where prices are stored — so "switch currency" only ever moves this side.
 */
export const DEFAULT_TARGET_CURRENCY: Currency = 'HKD';

/** Every target the currency pair control offers, JPY first (it is the base). */
export const CURRENCY_OPTIONS: Currency[] = ['JPY', 'HKD', 'USD', 'EUR', 'GBP', 'CNY', 'KRW', 'TWD'];

/** The pair the app starts with. */
export const DEFAULT_PAIR: CurrencyPair = { base: 'JPY', target: DEFAULT_TARGET_CURRENCY };

/** Prefix symbols. */
export const CURRENCY_SYMBOLS: Record<Currency, string> = {
  JPY: '¥',
  HKD: 'HK$',
  USD: '$',
  EUR: '€',
  GBP: '£',
  CNY: 'CN¥',
  KRW: '₩',
  TWD: 'NT$',
};

/** Human labels for the pair control and the Options currency setting. */
export const CURRENCY_LABELS: Record<Currency, string> = {
  JPY: 'Japanese Yen (¥)',
  HKD: 'Hong Kong Dollar (HK$)',
  USD: 'US Dollar ($)',
  EUR: 'Euro (€)',
  GBP: 'Pound Sterling (£)',
  CNY: 'Chinese Yuan (CN¥)',
  KRW: 'Korean Won (₩)',
  TWD: 'New Taiwan Dollar (NT$)',
};

/** Fallback rate per 1 JPY, when the cache is empty and no source answers. */
export const FALLBACK_RATES: Record<Currency, number> = {
  JPY: 1,
  HKD: 0.0515, // ~¥10,000 JPY ≈ HK$515
  USD: 0.0066,
  EUR: 0.0061,
  GBP: 0.0052,
  CNY: 0.047,
  KRW: 9.1,
  TWD: 0.21,
};

/** Kept for the previous name (HKD is the default target). */
export const FALLBACK_JPY_HKD_RATE = FALLBACK_RATES.HKD;

/**
 * The band a fetched rate must land in to be believable, per currency. Deliberately wide:
 * the guard exists to reject an empty / zero / garbage payload, not to second-guess the
 * market. HKD keeps the exact band it had before §T53.
 */
export const PLAUSIBLE_RATE_BANDS: Record<Currency, { min: number; max: number }> = {
  JPY: { min: 0.5, max: 1.5 },
  HKD: { min: 0.01, max: 0.2 },
  USD: { min: 0.002, max: 0.05 },
  EUR: { min: 0.002, max: 0.05 },
  GBP: { min: 0.001, max: 0.05 },
  CNY: { min: 0.01, max: 0.2 },
  KRW: { min: 1, max: 40 },
  TWD: { min: 0.02, max: 1 },
};

/** Pre-§T53 keys: one fixed pair name, migrated/deleted on read. */
const LEGACY_RATE_KEY = 'jdf_exchange_rate_jpy_hkd';
const LEGACY_UPDATED_KEY = 'jdf_exchange_rate_updated';
const LEGACY_TARGET_KEY = 'jdf_currency';

/** The cache key for one pair. **Keyed by the pair** — that is the whole point. */
export function rateCacheKey(pair: CurrencyPair): string {
  return `jdf_fx_rate_v2:${pair.base}->${pair.target}`;
}

/** The `updatedAt` key for one pair's cached rate. */
export function rateUpdatedKey(pair: CurrencyPair): string {
  return `jdf_fx_rate_v2:${pair.base}->${pair.target}:updated`;
}

/**
 * Is `rate` a believable JPY -> `target` rate?
 *
 * `rates[target]` is "how many `target` per 1 JPY", so the band above is the right
 * comparison. `JPY` is the base itself, whose rate is always 1.
 */
export function plausibleRate(target: Currency, rate: unknown): boolean {
  if (typeof rate !== 'number' || !isFinite(rate)) return false;
  if (target === 'JPY') return Math.abs(rate - 1) < 1e-9;
  const band = PLAUSIBLE_RATE_BANDS[target];
  if (!band) return rate > 0;
  return rate >= band.min && rate <= band.max;
}

/** The fallback rate for one currency (never a throw, never a NaN). */
export function fallbackRate(target: Currency): number {
  return FALLBACK_RATES[target] ?? FALLBACK_RATES[DEFAULT_TARGET_CURRENCY];
}

export function getCachedExchangeRate(pair: CurrencyPair = DEFAULT_PAIR): LiveRateResult {
  try {
    // §T53: the pre-pair cache cannot be attributed to a pair any more — it held an HKD
    // number under a fixed name, which is exactly the stale-pair read this card prevents.
    localStorage.removeItem(LEGACY_RATE_KEY);
    localStorage.removeItem(LEGACY_UPDATED_KEY);

    if (pair.target === 'JPY') {
      return { rate: 1, updatedAt: new Date().toISOString(), source: 'base' };
    }

    const savedRate = localStorage.getItem(rateCacheKey(pair));
    const savedTime = localStorage.getItem(rateUpdatedKey(pair));
    if (savedRate) {
      const parsed = parseFloat(savedRate);
      if (plausibleRate(pair.target, parsed)) {
        // §T57: the cache is now only what the STORE last said. Its age comes from the
        // fetch timestamp it was saved with, and a cached row with no timestamp is
        // reported `stale` rather than stamped with `now` -- the pre-§T57 shape made a
        // timestamp-less cache entry look like a fresh fetch.
        const age = secondsSince(savedTime);
        return {
          rate: parsed,
          updatedAt: savedTime || '',
          source: 'cache',
          ageSeconds: age,
          stale: age === null,
          rateKnown: true,
        };
      }
    }
  } catch {
    // ignore
  }

  return {
    rate: fallbackRate(pair.target),
    updatedAt: '',
    source: 'fallback',
    ageSeconds: null,
    stale: true,
    rateKnown: false,
  };
}

/** Cache one pair's rate **with the store's own fetch time**. */
export function saveStoredRate(pair: CurrencyPair, result: LiveRateResult): void {
  saveRate(pair, result.rate, result.updatedAt || '');
}

/** Record a refresh failure for one pair so the UI can say why (§T57). */
export function saveRateError(pair: CurrencyPair, message: string | null): void {
  try {
    const key = `${rateCacheKey(pair)}:error`;
    if (message) localStorage.setItem(key, message);
    else localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

/** The last-recorded refresh error for one pair, if any. */
export function readRateError(pair: CurrencyPair): string | null {
  try {
    return localStorage.getItem(`${rateCacheKey(pair)}:error`);
  } catch {
    return null;
  }
}

/** Cache one pair's rate. Only ever called with a value that passed `plausibleRate()`. */
export function saveRate(pair: CurrencyPair, rate: number, time: string) {
  try {
    localStorage.setItem(rateCacheKey(pair), rate.toString());
    localStorage.setItem(rateUpdatedKey(pair), time);
  } catch {
    // ignore
  }
}

/**
 * The **setting**: which currency the pair converts into. `jdf_fx_target_v2` is its key.
 *
 * The pre-§T53 `jdf_currency` was the currency being *viewed* in, not a target, and it only
 * ever held `JPY` / `HKD`. It is migrated once (its `HKD` means "convert to HKD", which is
 * the default anyway) and deleted, so the app never reads two keys for one setting.
 */
export function readTargetCurrency(): Currency {
  try {
    const saved = localStorage.getItem('jdf_fx_target_v2');
    if (saved && (CURRENCY_OPTIONS as string[]).includes(saved)) return saved as Currency;

    const legacy = localStorage.getItem(LEGACY_TARGET_KEY);
    localStorage.removeItem(LEGACY_TARGET_KEY);
    if (legacy === 'HKD') return 'HKD';
  } catch {
    // ignore
  }
  return DEFAULT_TARGET_CURRENCY;
}

export function saveTargetCurrency(target: Currency): void {
  try {
    localStorage.setItem('jdf_fx_target_v2', target);
  } catch {
    // ignore
  }
}

/**
 * The currencies the one click on the pair control cycles through (§T53).
 *
 * *"keep jpy, just option to change from hkd to something else ... and just click currency
 * to switch between"* — so: JPY (the unconverted base) **and** the configured target, and
 * nothing else. With the default target that is exactly the old `JPY <-> HKD` toggle; with
 * the target set to USD it is `JPY <-> USD`. The third value (`altTarget`) is folded in when
 * it is not the configured target, so JPY/HKD/USD remains reachable as the target changes.
 */
export function currencyCycle(target: Currency, altTarget?: Currency): Currency[] {
  const cycle: Currency[] = ['JPY'];
  if (target !== 'JPY') cycle.push(target);
  if (altTarget && altTarget !== 'JPY' && !cycle.includes(altTarget)) cycle.push(altTarget);
  return cycle;
}

/** The next currency in the cycle — what one click selects. */
export function nextCurrencyInCycle(
  current: Currency,
  target: Currency,
  altTarget?: Currency
): Currency {
  const cycle = currencyCycle(target, altTarget);
  const index = cycle.indexOf(current);
  return cycle[(index + 1) % cycle.length];
}
