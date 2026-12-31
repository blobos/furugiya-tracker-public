// §T119: `describeRateUpdatedAt()` needs the same two pure readers the pair control uses, so the
// age it prints under the menu's dropdown is the age the toolbar badge prints — one implementation,
// not a second one that agrees by coincidence. `currencyPairs.ts` imports nothing but types, so this
// stays loadable under plain `tsx` (the §T53 rule for this file family).
import { secondsSince } from './currencyPairs';
import type { Currency } from '../types';

// Verified run times for the FX age label, in seconds (TASKS.md §T57).
//
// §T123 moved ONLY the aging line, from 6 h to 10 h — the owner, 2026-12-03: *"b1, a) set both to
// 10 then"*. **`FX_FRESH_WITHIN_SECONDS` deliberately stays at 15 minutes**: he asked about
// *stale*, and widening "live" to ten hours would make the word cover most of a working day — a
// larger claim he did not make, and it would leave no amber band at all.
//
// This is ONE of the THREE constants that must move together (§T123): this one colours the label,
// `RATE_STALE_AFTER_SECONDS` in `exchangeRate.ts` decides when a static build re-fetches, and
// `FX_STALE_AFTER_SECONDS` in `python_app/database.py` decides what the API reports as `stale`.
// `fxRateFreshness.test.ts` and `python_app/tests/test_fx_rate_freshness.py` read all three and
// fail if they are not the same number.
export const FX_FRESH_WITHIN_SECONDS = 15 * 60;
export const FX_AGING_WITHIN_SECONDS = 10 * 60 * 60;

/** The age bucket a label is coloured by. */
export type FxFreshness = 'fresh' | 'aging' | 'stale';

/**
 * How old a rate is, in the words the UI prints: `now`, `4m ago`, `2h 10m ago`, `3d ago`.
 *
 * `null`/`undefined`/negative input means the age is **unknown**, and the label says
 * `age unknown` rather than `now` -- an unparseable timestamp must never look fresh
 * (§T57: a stale rate that looks identical to a fresh one is the defect).
 */
export function formatRateAge(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !isFinite(seconds) || seconds < 0) {
    return 'age unknown';
  }
  const whole = Math.floor(seconds);
  if (whole < 60) return 'now';
  const minutes = Math.floor(whole / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  if (hours < 24) return restMinutes > 0 ? `${hours}h ${restMinutes}m ago` : `${hours}h ago`;
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours > 0 ? `${days}d ${restHours}h ago` : `${days}d ago`;
}

/** Is the stored number a **live** figure, or the labelled fallback constant? */
export function isRateLive(source: string | null | undefined): boolean {
  if (!source) return false;
  const held = source.trim().toLowerCase();
  // `base` is JPY itself (rate 1, no fetch needed) and is never a guess.
  return held !== 'fallback' && held !== 'unknown' && held !== '';
}

/**
 * The one user-visible sentence about a rate's age and provenance (§T57).
 *
 * `pull` names where the refresh happens, because "updated on every pull" is only
 * true if the UI says *which* pull. A fallback is never rendered as a market rate:
 * the label says there is no live rate at all.
 */
export function describeRateFreshness(
  source: string | null | undefined,
  ageSeconds: number | null | undefined,
  stale: boolean | null | undefined,
  pull = 'last scan'
): string {
  // JPY is the base: there is no conversion to fetch, so there is no rate to be stale.
  if (source === 'base') return 'JPY is the stored base (no conversion rate needed)';
  if (!isRateLive(source)) {
    return 'no live rate yet — showing the built-in fallback, not a market rate';
  }
  const staleTag = stale ? ' · STALE — the source has not answered since' : '';
  return `live ${source} · updated ${formatRateAge(ageSeconds)} (${pull})${staleTag}`;
}

/** The age bucket a label is coloured by; `stale` also wins for a non-live rate. */
export function rateFreshness(
  source: string | null | undefined,
  ageSeconds: number | null | undefined,
  stale: boolean | null | undefined
): FxFreshness {
  if (!isRateLive(source)) return 'stale';
  if (stale) return 'stale';
  if (ageSeconds === null || ageSeconds === undefined || !isFinite(ageSeconds)) return 'stale';
  if (ageSeconds <= FX_FRESH_WITHIN_SECONDS) return 'fresh';
  if (ageSeconds <= FX_AGING_WITHIN_SECONDS) return 'aging';
  return 'stale';
}

/**
 * The age of the rate in one sentence, for the line under the currency dropdown (§T119).
 *
 * The owner asked: *"Can we move the last refreshed under the currency drop down"*. The toolbar
 * already says `HK$ HKD @ 0.0487 /¥ live`, but that badge is in `FilterBar`, and the control that
 * decides WHICH rate is in play is now the menu's dropdown — so the age belongs next to the
 * dropdown, or the reader has to look in two places to answer one question.
 *
 * **What this deliberately does NOT say**, because saying it is how §T57 went wrong:
 *  - not "live" / "stale" — that verdict needs the rate's `source` and `stale` flag, which this
 *    helper is not given. Asserting a freshness verdict from an age alone would be a second,
 *    weaker copy of the badge's rule, and the two would drift;
 *  - not "updated just now" when there is no timestamp. A missing `updated_at` is the *unknown*
 *    case: the backend serves `updated_at: null` for a currency it has never fetched (measured
 *    2026-12-03: `target=USD` -> `{"rate_known":false,"updated_at":null,"source":"fallback"}`),
 *    and stamping "now" on that is precisely the lie §T57 exists to prevent;
 *  - not an age for JPY. The base has no conversion, so there is nothing to age.
 *
 * It says the age, and only the age. The colour and the badge keep owning the judgement.
 */
export function describeRateUpdatedAt(
  updatedAt: string | null | undefined,
  currency: Currency,
  ageSeconds?: number | null
): string {
  if (currency === 'JPY') return 'JPY is the base — no conversion rate needed';
  // §T123: **prefer the server's own age.** `updated_at` arrives as naive UTC
  // (`"2026-12-08 03:34:10"`), and `Date.parse()` reads that as the BROWSER's local time — so a
  // tab at UTC+8 computed an age 8 hours away from the API's `age_seconds` for the same row
  // (measured in a real browser by this card's probe: `Updated 2h 34m ago` where the API said
  // `age_seconds: 17202` = 4h 47m). §T57 already says every client shows the same age; the store
  // computes it in one place, so take that number and fall back to parsing only when it is absent
  // (the browser's own cache in a static build).
  const age =
    typeof ageSeconds === 'number' && isFinite(ageSeconds) ? Math.max(0, Math.floor(ageSeconds)) : secondsSince(updatedAt);
  if (age === null) return 'Rate never fetched — showing the built-in fallback';
  // **No trailing "ago" here.** `formatRateAge()` already returns `4m ago` / `4h 46m ago` /
  // `3d ago` — the first cut of this line appended another one and rendered
  // "Updated 4h 46m ago ago" (measured in a real browser 2026-12-03). The helper owns the units.
  return `Updated ${formatRateAge(age)}`;
}

/** The compact badge text for the one control in the filter bar. */
export function rateFreshnessBadge(
  source: string | null | undefined,
  ageSeconds: number | null | undefined,
  stale: boolean | null | undefined
): string {
  if (!isRateLive(source)) return 'fallback';
  // The same bucket the colour comes from, so the word and the colour can never disagree.
  const bucket = rateFreshness(source, ageSeconds, stale);
  return bucket === 'fresh' ? 'live' : bucket;
}