import { Currency } from '../types';
import { CURRENCY_SYMBOLS, FALLBACK_RATES } from './currencyPairs';

/**
 * The marker a converted price carries while its rate is **not a market rate** (TASKS.md §T126).
 *
 * The card's decision (c) was *"the amount plus (a)'s marker — keep the number useful, put the caveat
 * beside it"*: the number stays, and one character says a reader must not treat it as a market
 * price. Removing the number (`—`) was the alternative and it removes information the reader can
 * still act on; leaving the number unmarked is what the card exists to stop.
 *
 * It lives here, in the one function every price on every surface goes through, so the marker
 * cannot appear on three of the four renderers. The legend that says what `†` means is one line,
 * in `FxRateFallbackBanner` (and `fxFallbackLegend()` in `./fxRefresh` owns its words).
 *
 * **Why the marker is `†` and not a colour.** §T33's rule, applied: a state is stated in a
 * character a greyscale screenshot keeps, not in a hue the stylesheet could drop.
 */
export const FX_FALLBACK_MARKER = '†';

/**
 * Format a JPY amount in the display currency (TASKS.md §T53).
 *
 * `amount` is always the stored JPY price; `currency` is the *target* and `exchangeRate` is
 * "how many `currency` per 1 JPY" for the current pair. JPY is the base and is formatted
 * unchanged (`¥28,000`); everything else multiplies and renders its own symbol
 * (`HK$1,443`, `$185`, `₩254,800`). Before §T53 only HKD was special-cased, so any other
 * target silently rendered a `¥` amount.
 *
 * Currencies with no minor unit in practice (JPY, KRW) round to whole units; the rest keep
 * the whole-unit rounding the HKD branch always used, because the feed shows prices at
 * glance and cents there are noise.
 *
 * `rateKnown` (§T126) is the server's own verdict, passed straight through from the rate the
 * conversion used. `false` — never **omitted** — appends `FX_FALLBACK_MARKER`, so a price built on
 * the built-in constant says so. `undefined` (the default, and every caller that has no verdict to
 * hand) renders exactly what it always rendered, which is why this change needed no edit to the
 * twenty-odd call sites that only want a number.
 *
 * **What this deliberately does NOT do.** It does not substitute a different rate, and it does not
 * decide *when* a rate is unknown: `getCachedExchangeRate()` already substitutes the constant
 * client-side and reports `rateKnown: false` with it (§T53/§T57). A second substitution here would
 * be a third place a rate could be invented (§T126 *The trap*, item 2).
 */
export function formatCurrency(
  amount: number,
  currency: Currency = 'JPY',
  exchangeRate: number = FALLBACK_RATES.HKD,
  /**
   * The rate's provenance, from `LiveRateResult.rateKnown`. Only `false` marks the price.
   * Named rather than positional-boolean so a call site reads as what it asserts.
   */
  rateKnown?: boolean
): string {
  if (currency === 'JPY') {
    return `¥${amount.toLocaleString('ja-JP')}`;
  }
  const rate = Number.isFinite(exchangeRate) && exchangeRate > 0 ? exchangeRate : FALLBACK_RATES[currency] ?? 1;
  const converted = Math.round(amount * rate);
  const symbol = CURRENCY_SYMBOLS[currency] ?? currency;
  const marker = rateKnown === false ? FX_FALLBACK_MARKER : '';
  return `${symbol}${converted.toLocaleString('en-US')}${marker}`;
}

/**
 * Calculate discount percentage
 */
export function calculateDiscount(originalPrice?: number, currentPrice?: number): number | null {
  if (!originalPrice || !currentPrice || originalPrice <= currentPrice) return null;
  const percent = Math.round(((originalPrice - currentPrice) / originalPrice) * 100);
  return percent > 0 ? percent : null;
}

/**
 * Format relative time (e.g. '12m ago', '2h ago', 'Yesterday', etc.)
 */
export function formatRelativeTime(dateString: string): string {
  try {
    const date = new Date(dateString);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / (1000 * 60));
    const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
    const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays === 1) return 'Yesterday';
    if (diffDays < 7) return `${diffDays}d ago`;

    return date.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return 'Recently';
  }
}

/**
 * Format full date and time for detail view
 */
export function formatFullDateTime(dateString: string): string {
  try {
    const date = new Date(dateString);
    return date.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    });
  } catch {
    return dateString;
  }
}
