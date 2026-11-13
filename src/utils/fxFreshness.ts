// Verified run times for the FX age label, in seconds (TASKS.md §T57).
export const FX_FRESH_WITHIN_SECONDS = 15 * 60;
export const FX_AGING_WITHIN_SECONDS = 6 * 60 * 60;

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