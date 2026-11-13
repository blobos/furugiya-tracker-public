import { Currency } from '../types';
import { CURRENCY_SYMBOLS, FALLBACK_RATES } from './currencyPairs';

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
 */
export function formatCurrency(
  amount: number,
  currency: Currency = 'JPY',
  exchangeRate: number = FALLBACK_RATES.HKD
): string {
  if (currency === 'JPY') {
    return `¥${amount.toLocaleString('ja-JP')}`;
  }
  const rate = Number.isFinite(exchangeRate) && exchangeRate > 0 ? exchangeRate : FALLBACK_RATES[currency] ?? 1;
  const converted = Math.round(amount * rate);
  const symbol = CURRENCY_SYMBOLS[currency] ?? currency;
  return `${symbol}${converted.toLocaleString('en-US')}`;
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
