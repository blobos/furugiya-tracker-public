/**
 * The pure half of the currency-pair machinery (TASKS.md §T53): the per-currency metadata,
 * the **pair-keyed** rate cache, the plausibility guard, the configured target, and the one
 * click that switches currency.
 *
 * Split out of `exchangeRate.ts` on purpose: this file imports **nothing environment-shaped**, so
 * `npm run test:utils` (`npx tsx`) can exercise the cache without a bundler. `exchangeRate.ts`
 * imports `./apiBase`, which reads `import.meta.env` — fine under Vite, a `TypeError` under
 * plain Node, and the §T53 regression (`test_the_rate_cache_is_keyed_by_currency_pair`) has
 * to run in the gate, so the cache cannot live behind that import.
 */

import { Currency, CurrencyPair } from "../types";
import { readStorageValue, removeStorageValue } from "./storageMigration";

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

/** Every currency the renderer knows, JPY first (it is the base). Not a setting's option list. */
export const CURRENCY_OPTIONS: Currency[] = ['JPY', 'HKD', 'USD', 'EUR', 'GBP', 'CNY', 'KRW', 'TWD'];

/**
 * The currencies the **target setting** may actually hold (§T113).
 *
 * `CURRENCY_OPTIONS` is "everything the formatter can render"; this is "everything a *target*
 * can be". They are different questions and conflating them was a real defect: the toolbar's
 * `<select>` offered `CURRENCY_OPTIONS` unfiltered, so it could store `JPY` as the target, at
 * which point `currencyCycle('JPY')` collapsed to the single-element `['JPY']` and the
 * `¥ JPY <-> target` toggle beside it became a control that did nothing while still looking
 * live. With one control left (§T113), a select that can reach that state is the only way the
 * select and the toggle can still disagree — so the option list itself excludes the base.
 *
 * `read()` and `save()` enforce the same rule rather than trusting the UI, because a value
 * this app wrote can come back from a browser the user has been using since §T53.
 */
export const TARGET_CURRENCY_OPTIONS: Currency[] = CURRENCY_OPTIONS.filter((code) => code !== 'JPY');

/**
 * §T156: the **phone's** currency list — `CURRENCY_OPTIONS` with `JPY` kept in it.
 *
 * The owner, 2026-12-21: *"remove the currency. don't call it convert jpy, just select currency and
 * add jpy to the list"* — *"currency toggle only moved on mobile version to the burger menu, not the
 * desktop."* Below `PHONE_MAX_WIDTH` the toolbar's `#btn-toggle-currency` is no longer rendered, so
 * the menu's `<select>` is the ONLY currency control and it has to be able to say **show the stored
 * yen** as well as **convert to HK$**. On a desktop the toggle still exists, so the list stays
 * §T113's target-only one and "convert JPY into JPY" is still not a setting.
 *
 * **This is a list, not a storage rule.** `isTargetCurrency()` / `readTargetCurrency()` still
 * refuse `JPY`, because a phone's pick of JPY is a *view* choice that lasts for the session — the
 * stored target stays the last convertible currency, and a desktop load can never read a `JPY` it
 * would then repair away (§T113's repair would have undone the phone's choice on the next read).
 */
export const currencySelectOptions = (compactOnly: boolean): Currency[] =>
  compactOnly ? CURRENCY_OPTIONS : TARGET_CURRENCY_OPTIONS;

/** §T156: what the menu's currency `<select>` is called at each width. */
export const CURRENCY_SELECT_LABEL = "Select currency";
/** §T113: the desktop's label — the select picks a conversion TARGET, not a display currency. */
export const CURRENCY_TARGET_LABEL = "Convert JPY to";

export const currencySelectLabel = (compactOnly: boolean): string =>
  compactOnly ? CURRENCY_SELECT_LABEL : CURRENCY_TARGET_LABEL;

/**
 * §T156: which value the menu `<select>` shows. On a phone it is the currency being VIEWED in
 * (so `JPY` can be chosen); on a desktop it is the conversion target, as §T113 left it.
 */
export const currencySelectValue = (
  compactOnly: boolean,
  currency: Currency,
  target: Currency
): Currency => (compactOnly ? currency : target);

/** Is `value` a currency the target setting is allowed to hold? (`JPY` is not.) */
export function isTargetCurrency(value: unknown): value is Currency {
  return typeof value === 'string' && (TARGET_CURRENCY_OPTIONS as string[]).includes(value);
}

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

/**
 * Pre-§T53 keys: one fixed pair name, migrated/deleted on read.
 *
 * §T148 adds the read-both half of the prefix rename: a browser the boot migration never reached
 * (or a copy that failed) still holds the value under the old prefix, so every read below goes
 * through `readStorageValue()` and every delete through `removeStorageValue()` — both prefixes,
 * one spelling each, the pair owned by `utils/storageMigration.ts`.
 */
const LEGACY_RATE_KEY = 'fi_exchange_rate_jpy_hkd';
const LEGACY_UPDATED_KEY = 'fi_exchange_rate_updated';
const LEGACY_TARGET_KEY = 'fi_currency';

/** The cache key for one pair. **Keyed by the pair** — that is the whole point. */
export function rateCacheKey(pair: CurrencyPair): string {
  return `fi_fx_rate_v2:${pair.base}->${pair.target}`;
}

/** The `updatedAt` key for one pair's cached rate. */
export function rateUpdatedKey(pair: CurrencyPair): string {
  return `fi_fx_rate_v2:${pair.base}->${pair.target}:updated`;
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
    removeStorageValue(localStorage, LEGACY_RATE_KEY);
    removeStorageValue(localStorage, LEGACY_UPDATED_KEY);

    if (pair.target === 'JPY') {
      return { rate: 1, updatedAt: new Date().toISOString(), source: 'base' };
    }

    const savedRate = readStorageValue(localStorage, rateCacheKey(pair));
    const savedTime = readStorageValue(localStorage, rateUpdatedKey(pair));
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
    else removeStorageValue(localStorage, key);
  } catch {
    // ignore
  }
}

/** The last-recorded refresh error for one pair, if any. */
export function readRateError(pair: CurrencyPair): string | null {
  try {
    return readStorageValue(localStorage, `${rateCacheKey(pair)}:error`);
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
 * The **setting**: which currency the pair converts into. `fi_fx_target_v2` is its key.
 *
 * The pre-§T53 `fi_currency` was the currency being *viewed* in, not a target, and it only
 * ever held `JPY` / `HKD`. It is migrated once (its `HKD` means "convert to HKD", which is
 * the default anyway) and deleted, so the app never reads two keys for one setting.
 *
 * §T113 widened the accepted set from `CURRENCY_OPTIONS` to `TARGET_CURRENCY_OPTIONS` — one
 * value narrower — because the deleted toolbar `<select>` wrote `JPY` here. A stored `JPY`
 * target is repaired on read **and written back**, so a browser that had one stops carrying it
 * into the next load: reading it is "not a target, use the default", and leaving it in place
 * would make the NEXT read repeat that repair forever while the `<select>` sat on a value its
 * own option list does not contain.
 */
export function readTargetCurrency(): Currency {
  try {
    const saved = readStorageValue(localStorage, 'fi_fx_target_v2');
    if (isTargetCurrency(saved)) return saved;
    if (saved !== null) localStorage.setItem('fi_fx_target_v2', DEFAULT_TARGET_CURRENCY);

    const legacy = readStorageValue(localStorage, LEGACY_TARGET_KEY);
    removeStorageValue(localStorage, LEGACY_TARGET_KEY);
    if (legacy === 'HKD') return 'HKD';
  } catch {
    // ignore
  }
  return DEFAULT_TARGET_CURRENCY;
}

/**
 * Persist the target. **Refuses the base**, because `JPY` is not a conversion — it is the
 * absence of one (§T113). Refusing here rather than at the call site means no caller can
 * reintroduce the state where the control and the toggle disagree.
 */
export function saveTargetCurrency(target: Currency): void {
  if (!isTargetCurrency(target)) return;
  try {
    localStorage.setItem('fi_fx_target_v2', target);
  } catch {
    // ignore
  }
}

/**
 * The two currencies the one click on the pair control switches between (§T53, re-cut in §T119).
 *
 * *"keep jpy, just option to change from hkd to something else ... and just click currency
 * to switch between"* — so: JPY (the unconverted base) **and** the configured target, and
 * **nothing else**.
 *
 * **§T119 deleted the third element.** Until this card the cycle also folded in `altTarget` — the
 * *previous* target — whenever it differed from the current one, and `App.tsx`'s
 * `handleSelectCurrencyTarget` sets `altTarget` to the outgoing target on every change. So after
 * choosing HKD then USD the cycle was `['JPY', 'USD', 'HKD']` and one click walked
 * `JPY -> USD -> HKD -> JPY`: a three-state control where the owner had asked for two. The owner's
 * words: *"it only needs to toggle between jpy and the active currency. rightnow it cycles between
 * hkd, jpy, (previously (if back to hkd) active currency."*
 *
 * The `altTarget` parameter is **kept but ignored**, on purpose: rounding it off the signature
 * would be a change that only stops *today's* caller widening the cycle, and this file's whole job
 * is to make the property true for *every* caller. `currencyToggle.test.ts` asserts the two-element
 * result for every offered target crossed with every possible `altTarget`, so the parameter cannot
 * quietly regain a meaning.
 */
export function currencyCycle(target: Currency, altTarget?: Currency): Currency[] {
  // §T119: `altTarget` is deliberately unread. Kept in the signature so no caller needs editing;
  // asserted inert by `currencyToggle.test.ts`.
  void altTarget;
  const cycle: Currency[] = ['JPY'];
  if (target !== 'JPY') cycle.push(target);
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
