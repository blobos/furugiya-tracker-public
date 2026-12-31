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
import { API_BASE } from "./apiBase";
// §T194: the backend reads go through `apiFetchUrl()` — the ONE place a 401 is noticed (a 401
// from `/api/exchange-rate` is an expired session, not a rate the browser should fall back to).
// The direct `open.er-api.com` call below is NOT this app's API and stays a plain `fetch()`.
import { apiFetchUrl } from "./apiFetch";
import {
  DEFAULT_PAIR,
  LiveRateResult,
  getCachedExchangeRate,
  plausibleRate,
  saveRate,
  saveStoredRate,
  secondsSince,
} from "./currencyPairs";
// §T123: the URL and the after-a-refresh decision live in `./fxRefresh`, which imports nothing but
// types and one formatter — so the gate can pin them under plain `tsx`. This module owns the
// network calls and the parsing; it decides nothing about what the screen keeps.
import {
  classifyRateRefresh,
  exchangeRateRequestUrl,
  type RateReadMode,
  type RateRefreshOutcome,
} from "./fxRefresh";

// One import surface for the callers that have always used `./exchangeRate`.
export * from "./currencyPairs";

/**
 * How old a stored rate may be before this browser tries to freshen it itself.
 *
 * §T123: 6 h -> 10 h, the owner's answer (*"b1, a) set both to 10 then"*). **This constant is not
 * a display rule despite living beside one.** It is the RE-FETCH TRIGGER: `cacheFresh` below
 * decides whether a build with no backend calls `open.er-api.com` again. Moving the display
 * constant without this one would make the UI claim the number is good for 10 h while this
 * browser re-fetched it every 6 — two windows over one number. It must equal
 * `FX_AGING_WITHIN_SECONDS` (`./fxFreshness`) and `FX_STALE_AFTER_SECONDS`
 * (`python_app/database.py`); `fxRateFreshness.test.ts` reads all three and fails if they differ.
 */
export const RATE_STALE_AFTER_SECONDS = 10 * 60 * 60;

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
  return readStoredRate(pair, 'read');
}

/**
 * The §T123 (b1) refresh: the SAME read, with `force_refresh=true` on the one URL builder.
 *
 * Called only from the menu's refresh control. It is a separate function rather than a boolean
 * argument at the call site so no plain read can acquire the flag by accident, and the URL itself
 * is built in `./fxRefresh`, which `fxRateFreshness.test.ts` checks word for word.
 *
 * A failed attempt never throws: `classifyRateRefresh()` (`./fxRefresh`) decides what the screen
 * keeps, and it keeps the previous number and its true age (§T22 — a failed fetch is not an
 * answer, and must not become an optimistic blank).
 */
export async function refreshStoredRate(
  pair: CurrencyPair = DEFAULT_PAIR,
  /**
   * What is ALREADY ON SCREEN, when the caller knows it. §T123's failure rule is "keep the
   * previous rate AND its true age", and the previous row the user is reading is the one the
   * server last served — not the browser cache, which is a separate and older copy. Passing it in
   * is what stops the status line and the age line beside it from printing two ages for one row.
   */
  previousOnScreen?: LiveRateResult
): Promise<RateRefreshOutcome> {
  const previous = previousOnScreen ?? getCachedExchangeRate(pair);
  if (pair.target === 'JPY') {
    return classifyRateRefresh(previous, null, true);
  }

  let after: LiveRateResult | null = null;
  let reachable = false;
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 6000);
    const res = await apiFetchUrl(
      exchangeRateRequestUrl(API_BASE, pair.target, 'refresh') as string,
      { signal: controller.signal }
    );
    clearTimeout(timeoutId);
    // A non-2xx answer means the store did not run the refresh, so it is NOT `reachable` for
    // this purpose: "the server said no" and "there is no server" both keep the old rate.
    if (res.ok) {
      after = rateFromBackendPayload(pair, await res.json());
      reachable = true;
      if (after && after.rateKnown) saveStoredRate(pair, after);
    }
  } catch {
    reachable = false;
  }
  return classifyRateRefresh(previous, after, reachable);
}

/** The backend's JSON, as the `LiveRateResult` the UI renders — one reader, both paths. */
function rateFromBackendPayload(pair: CurrencyPair, data: any): LiveRateResult | null {
  // A backend that names its target is read from `rates`; the pre-§T53 shape (a bare `rate` for
  // the one pair it knew) is only trusted for HKD.
  const named = typeof data?.target === 'string' || typeof data?.rates === 'object';
  const backendRate = named
    ? data?.rates?.[pair.target]
    : pair.target === 'HKD'
      ? data?.rate
      : undefined;
  if (!plausibleRate(pair.target, backendRate)) return null;
  const rate = backendRate as number;
  const known = data?.rate_known !== false && data?.source !== 'fallback';
  const ageSeconds =
    typeof data?.age_seconds === 'number' ? data.age_seconds : secondsSince(data?.updated_at);
  return {
    rate,
    updatedAt: typeof data?.updated_at === 'string' ? data.updated_at : '',
    // §T57: the store's own words ("fallback" included) — never a hardcoded claim.
    source: typeof data?.source === 'string' ? data.source : 'local_backend',
    ageSeconds,
    stale: Boolean(data?.stale) || !known || ageSeconds === null,
    rateKnown: known,
    error: typeof data?.error === 'string' ? data.error : null,
  };
}

/**
 * The one read path: the backend's store, then (static build only) the public feed, then the
 * cache/fallback. `mode` is the ONLY difference between a plain read and §T123's refresh.
 */
async function readStoredRate(
  pair: CurrencyPair,
  mode: RateReadMode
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
    const backendRes = await apiFetchUrl(
      exchangeRateRequestUrl(API_BASE, pair.target, mode) as string,
      { signal: backendController.signal }
    );
    clearTimeout(timeoutId);

    if (backendRes.ok) {
      // §T123: one reader for the payload, shared with `refreshStoredRate()`, so a plain read and
      // a refresh cannot parse the same JSON two different ways.
      const result = rateFromBackendPayload(pair, await backendRes.json());
      if (result) {
        if (result.rateKnown) saveStoredRate(pair, result);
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

