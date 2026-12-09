/**
 * The feed banner: *"the price you are reading is a built-in fallback, not a market rate"*
 * (TASKS.md §T126).
 *
 * **Why this component exists.** `formatCurrency()` (`src/utils/formatters.ts`) falls back to
 * `FALLBACK_RATES` silently, so a shopper in CNY could read a price **~13 % high** with the only
 * mention of it inside the burger menu. §T57 already forbids that in words — a fallback *"is always
 * labelled, never presented as a market rate"* — and on the feed it was not labelled. This is the
 * labelling.
 *
 * It is deliberately §T95's `NotifierHealthBanner` *shape*, not a new one: a state the user must
 * know about, on the page they use, dismissible for the session, with a way to act on it. The card
 * named that banner as the precedent, so the two read alike on purpose — one is "a channel is on
 * and silent", this is "a price is not a price".
 *
 * Three properties the component must keep, all of them the card's:
 *
 * 1. **It names the currency and the reason.** `fxFallbackNotice()` owns the words (pinned by
 *    `fxFallbackNotice.test.ts` in the `check` gate); this file only places them, so the banner and
 *    the pure rule cannot disagree. A general "check your settings" is the banner a user learns to
 *    ignore (the §T57 lesson).
 * 2. **It is keyed on `rateKnown`, never on whether today's fetch worked** — the decision is
 *    `fxFallbackBannerVisible()`, which is `fxFallbackNotice() !== null`, so a currency that
 *    fetched fine this morning and fails tonight still says so, and a currency that was refreshed
 *    once stops.
 * 3. **It is dismissible for the session and returns on reload.** `dismissed` is `App`'s component
 *    state — **nothing is persisted**, by design: a price converted at a constant is a standing
 *    condition, not a toast, exactly as §T95 argued for a silent channel.
 *
 * It is a **caution, not an error**: amber (the palette's heads-up colour, which `#brand-window-gap`
 * and §T95's banner both use), never rose. Nothing is broken; a number on screen is *off*.
 */
import { AlertTriangle, ArrowRight, X } from 'lucide-react';
import type { LiveRateResult } from '../utils/currencyPairs';
import { fxFallbackLegend, fxFallbackNotice } from '../utils/fxRefresh';

export interface FxRateFallbackBannerProps {
  /** The rate the feed is converting with — the store's answer, not the browser's guess. */
  rate: LiveRateResult;
  /** The currency the prices are *displayed* in (never `JPY`: the base needs no conversion). */
  currency: string;
  /** `App`'s session dismissal (component state, never persisted). */
  dismissed: boolean;
  /** Dismiss for this session (returns on reload). */
  onDismiss: () => void;
  /** Open the currency control — the menu's `#select-menu-currency-target`, the one that fixes it. */
  onOpenCurrencyControl: () => void;
}

export function FxRateFallbackBanner({
  rate,
  currency,
  dismissed,
  onDismiss,
  onOpenCurrencyControl,
}: FxRateFallbackBannerProps) {
  // The show/hide rule and the sentence are both the pure half's, so `App` and this component
  // cannot disagree about whether the banner should be on screen, or about what it says.
  const notice = dismissed ? null : fxFallbackNotice(rate, currency);
  if (notice === null) return null;

  return (
    <div
      id="fx-rate-fallback-banner"
      role="status"
      aria-live="polite"
      className="mb-4 px-3 py-2.5 rounded-xl bg-amber-950/40 border border-amber-600/40 text-xs text-amber-200"
      data-currency={(currency || '').toUpperCase()}
      data-rate-known={String(rate.rateKnown !== false)}
    >
      <div className="flex items-start gap-2">
        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="flex-1 min-w-0">
          <p id="fx-rate-fallback-banner-headline" className="font-semibold text-amber-100">
            These prices are not market rates
          </p>
          {/* The sentence names the currency and the reason; the test pins its words. */}
          <p id="fx-rate-fallback-banner-detail" className="mt-0.5 text-amber-200/90">
            {notice}
          </p>
          {/* The legend for the `†` the prices carry. §T33: the state in words, not colour alone,
              and not a bare glyph either — the marker is explained here, once, in the banner the
              reader is looking at. */}
          <p id="fx-rate-fallback-banner-legend" className="mt-1 font-mono text-[11px] text-amber-200/80">
            {fxFallbackLegend(currency)}
          </p>
          <button
            type="button"
            id="btn-fx-rate-fallback-open"
            onClick={onOpenCurrencyControl}
            className="mt-2 inline-flex items-center gap-1 px-2 py-1 rounded-md border border-amber-500/60 text-amber-100 hover:bg-amber-500/10 font-medium"
          >
            Change currency
            <ArrowRight className="w-3 h-3" aria-hidden="true" />
          </button>
        </div>
        <button
          type="button"
          id="btn-dismiss-fx-rate-fallback"
          onClick={onDismiss}
          className="p-1 rounded text-amber-300/80 hover:text-amber-100 hover:bg-amber-500/10 shrink-0"
          /* Says what dismissing means: it comes back, because the rate is still a constant. */
          title="Dismiss for this session — it returns on reload until a live rate has been fetched"
          aria-label="Dismiss the exchange-rate warning for this session"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}