/**
 * Reading the stored exchange rate for one JPY-based pair (TASKS.md §T53, §T57).
 *
 * **Where the rate lives, and when it is fetched.** The rate is a server-side row
 * (`app_settings.jpy_hkd_rate` and its companions) written by the backend's own pull step:
 * `worker.run_scan()` calls `update_exchange_rate()` at the top of **every sweep**, before the
 * browser opens. So the rate is refreshed on every pull whether or not a dashboard is open,
 * and every client reads the same number instead of each browser caching its own.
 *
 * The old comment here said the rate was *"Automatically queried on each marketplace scan /
 * check and cached locally"*. Only the second half was ever true in the browser: this module
 * was called from a React effect, so a deployment whose worker swept for days with no tab
 * open never refreshed anything, and the number on screen carried no age.
 *
 * What this module does now, in order:
 *   1. `GET /api/exchange-rate?target=<pair.target>` — the stored rate, with its server-side
 *      age (`age_seconds`), provenance (`source`) and staleness. It does **not** refresh:
 *      the pull did that.
 *   2. `open.er-api.com/v6/latest/JPY` directly, for a browser pointed at a static build
 *      with no backend running. It does not fetch when the stored number is already fresh.
 *   3. The pair-keyed local cache (§T53), or the labelled `fallback` constant — always with
 *      `source` / `stale` set, so the UI can say *which* of those it is showing.
 *
 * Everything decidable without a network or a bundler — the per-currency metadata, the
 * **pair-keyed** cache, the plausibility guard, the configured target, the one-click cycle —
 * stays in `./currencyPairs`, which imports nothing but types and is testable under `tsx`.
 * The age/provenance wording is in `./fxFreshness`.
 */

import { CurrencyPair } from "../types";
import { apiUrl } from "./apiBase";
import {
  DEFAULT_PAIR,
  LiveRateResult,
  getCachedExchangeRate,
  plausibleRate,
  saveRate,
  saveStoredRate,
  secondsSince,
} from "./currencyPairs";

// One import surface for the callers that have always used `./exchangeRate`.
export * from "./currencyPairs";

/** How old a stored rate may be before this browser tries to freshen it itself. */
export const RATE_STALE_AFTER_SECONDS = 6 * 60 * 60;

/**
 * Read the **stored** JPY -> `pair.target` rate (§T57).
 *
 * 1. The backend's store (`/api/exchange-rate?target=`), which the worker's pull refreshes on
 *    every sweep. Its `updated_at` / `age_seconds` / `source` / `stale` are what gets
 *    rendered — this function never stamps a read with `now`, which is what used to make an
 *    old rate look like a fresh one.
 * 2. If no backend answers (a static build), the public feed directly — but only when the
 *    cached number is missing or older than `RATE_STALE_AFTER_SECONDS`, so a dashboard
 *    refresh does not race the worker's pull for the same source.
 * 3. Otherwise the pair-keyed cache, or the labelled `fallback` constant. Never another
 *    pair's number (§T53), and never a bare number with no provenance (§T57).
 *
 * The backend half is pair-checked: a value is only accepted when it passes **this** pair's
 * band, so a backend answering in HKD cannot be rendered as USD.
 */
export async function queryLiveExchangeRate(
  pair: CurrencyPair = DEFAULT_PAIR
): Promise<LiveRateResult> {
  if (pair.target === 'JPY') {
    return {
      rate: 1,
      updatedAt: new Date().toISOString(),
      source: 'base',
      ageSeconds: 0,
      stale: false,
      rateKnown: true,
    };
  }

  // 1. The stored rate — read, not refreshed. The pull (`worker.run_scan`) owns the refresh.
  try {
    const backendController = new AbortController();
    const timeoutId = setTimeout(() => backendController.abort(), 1200);
    const backendRes = await fetch(
      apiUrl(`/api/exchange-rate?target=${encodeURIComponent(pair.target)}`),
      { signal: backendController.signal }
    );
    clearTimeout(timeoutId);

    if (backendRes.ok) {
      const data = await backendRes.json();
      // A backend that names its target is read from `rates`; the pre-§T53 shape (a bare
      // `rate` for the one pair it knew) is only trusted for HKD.
      const named = typeof data?.target === 'string' || typeof data?.rates === 'object';
      const backendRate = named
        ? data?.rates?.[pair.target]
        : pair.target === 'HKD'
          ? data?.rate
          : undefined;
      if (plausibleRate(pair.target, backendRate)) {
        const rate = backendRate as number;
        const known = data?.rate_known !== false && data?.source !== 'fallback';
        const ageSeconds =
          typeof data?.age_seconds === 'number' ? data.age_seconds : secondsSince(data?.updated_at);
        const result: LiveRateResult = {
          rate,
          updatedAt: typeof data?.updated_at === 'string' ? data.updated_at : '',
          // §T57: the store's own words ("fallback" included) — never a hardcoded claim.
          source: typeof data?.source === 'string' ? data.source : 'local_backend',
          ageSeconds,
          stale: Boolean(data?.stale) || !known || ageSeconds === null,
          rateKnown: known,
          error: typeof data?.error === 'string' ? data.error : null,
        };
        if (known) saveStoredRate(pair, result);
        return result;
      }
    }
  } catch {
    // Backend offline or running standalone, proceed to the direct public feed.
  }

  // 2. Static build: query open.er-api.com directly, but only when the cache is not fresh.
  const cached = getCachedExchangeRate(pair);
  const cacheFresh =
    cached.rateKnown === true &&
    typeof cached.ageSeconds === 'number' &&
    cached.ageSeconds <= RATE_STALE_AFTER_SECONDS;
  if (!cacheFresh) {
    try {
      const publicController = new AbortController();
      const timeoutId = setTimeout(() => publicController.abort(), 3500);
      const res = await fetch('https://open.er-api.com/v6/latest/JPY', {
        signal: publicController.signal
      });
      clearTimeout(timeoutId);

      if (res.ok) {
        const data = await res.json();
        const rate = data?.rates?.[pair.target];
        if (plausibleRate(pair.target, rate)) {
          const updatedAt = new Date().toISOString();
          saveRate(pair, rate, updatedAt);
          return {
            rate,
            updatedAt,
            source: 'open.er-api',
            ageSeconds: 0,
            stale: false,
            rateKnown: true,
          };
        }
      }
    } catch (err) {
      console.warn('[FX] Could not query public exchange rate endpoint:', err);
    }
  }

  // 3. The last number this browser saw, or the labelled fallback — FOR THIS PAIR only.
  return cached;
}

