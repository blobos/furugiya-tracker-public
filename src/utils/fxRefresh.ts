/**
 * The refresh *decisions* for the stored exchange rate (TASKS.md §T123).
 *
 * **Why this module exists at all.** §T121 deleted the toolbar's rate pill and its refresh
 * button on the owner's instruction, and named this card as the replacement. The replacement is
 * a control beside the menu's age line (`#fx-rate-updated-at`), and the two things it must get
 * right are testable without a browser, a bundler or a network:
 *
 *  1. **the URL** — a refresh sends `force_refresh=true`, a plain read does not. The route
 *     already supports it (`python_app/app.py:1641`, default `False`), and the client had never
 *     sent it: `grep -rn 'force_refresh' src/` matched one COMMENT and no code.
 *  2. **the outcome** — a failed refresh keeps the previous rate AND its true age on screen, and
 *     an unreachable backend is *stated* rather than silently ignored (§T22: an empty successful
 *     answer is the answer; a failed one is not an answer).
 *
 * So both live here, in a module that imports nothing but types plus the one labelling helper.
 * `exchangeRate.ts` imports `./apiBase`, which reads `import.meta.env` and is a `TypeError` under
 * plain `tsx` -- the §T53 split rule -- so a decision the gate has to pin cannot live there.
 *
 * The colour is **not** decided here: it still comes from `rateFreshness()` in `./fxFreshness`,
 * one place, both consumers. This module only says *what happened* and *what to keep*.
 */
import type { LiveRateResult } from './currencyPairs';
import { formatRateAge } from './fxFreshness';

/** What the control asked for. A plain read is not a refresh, and must never become one. */
export type RateReadMode = 'read' | 'refresh';

/**
 * The one place the exchange-rate URL is built.
 *
 * Returns `null` for `JPY`, the base: there is no conversion to fetch and no store row to
 * refresh, so there is no request to make. The caller says so in words rather than issuing a
 * request whose answer it would have to ignore.
 */
export function exchangeRateRequestUrl(
  base: string,
  target: string,
  mode: RateReadMode
): string | null {
  if ((target || '').toUpperCase() === 'JPY') return null;
  const path = `/api/exchange-rate?target=${encodeURIComponent(target)}`;
  return `${base}${path}${mode === 'refresh' ? '&force_refresh=true' : ''}`;
}

/**
 * The five things a refresh can honestly report.
 *
 * `never-fetched` is deliberately NOT `kept`: a currency the store has never fetched is a
 * different sentence and a different repair from a rate that is merely old (measured on the live
 * dashboard 2026-12-03 with `target=USD` -> `source: "fallback"`, `updated_at: null`).
 */
export type RateRefreshStatus = 'refreshed' | 'kept' | 'offline' | 'never-fetched' | 'base';

export interface RateRefreshOutcome {
  /** The rate to keep rendering. On every non-`refreshed` path this is the PREVIOUS one. */
  rate: LiveRateResult;
  status: RateRefreshStatus;
  /** One sentence for the reader. Never claims a refresh that did not happen. */
  message: string;
}

/** The age in words: `now` / `4h 12m ago` / `age unknown`. One formatter, `fxFreshness.ts`. */
export function rateAgeWords(rate: LiveRateResult): string {
  if (typeof rate.ageSeconds === 'number' || rate.ageSeconds === null) {
    return formatRateAge(rate.ageSeconds);
  }
  const parsed = rate.updatedAt ? Date.parse(rate.updatedAt) : NaN;
  if (!isFinite(parsed)) return formatRateAge(null);
  return formatRateAge(Math.max(0, Math.floor((Date.now() - parsed) / 1000)));
}

/**
 * `from 4h 46m ago` for a real age, `from age unknown` when the stamp cannot be trusted.
 *
 * A small helper rather than a template because `formatRateAge()` returns `now` for anything
 * under a minute, and *"Still showing the rate from now"* is the kind of sentence that makes a
 * reader distrust the whole line (measured in this card's own browser probe). Both spellings read
 * correctly with `from`, so the unit stays where it was — in `formatRateAge()`.
 */
function rateWhen(rate: LiveRateResult): string {
  const words = rateAgeWords(rate);
  return words === "age unknown" ? "from an unknown time" : `from ${words}`;
}

/**
 * Decide what the screen keeps after a refresh attempt.
 *
 * @param previous  what was on screen before the press. Never discarded on a failure.
 * @param after     the answer, when the backend was reachable; `null` when it was not.
 * @param reachable whether the request reached the backend at all. Passed in rather than
 *                  inferred, so "the server answered with an old row" and "there is no server"
 *                  cannot be confused — they are different sentences (a static build has no
 *                  store to refresh; that is stated, not a silent no-op).
 *
 * The rules, in order:
 *  - `JPY` (the base) has nothing to refresh.
 *  - a fallback is `never-fetched`, which is not `stale`.
 *  - a number that is genuinely newer wins.
 *  - everything else **keeps `previous`, timestamp and all** — never an optimistic blank, and
 *    never a re-stamped `now` (§T57: a rate that looks freshly fetched is the defect).
 */
export function classifyRateRefresh(
  previous: LiveRateResult,
  after: LiveRateResult | null,
  reachable: boolean
): RateRefreshOutcome {
  if (previous.source === 'base') {
    return {
      rate: previous,
      status: 'base',
      message: 'JPY is the base — there is no conversion rate to refresh',
    };
  }

  const stillFallback = after !== null && after.rateKnown === false;
  if (stillFallback || (after === null && previous.rateKnown === false)) {
    return {
      rate: after ?? previous,
      status: 'never-fetched',
      message:
        'This currency has never fetched a live rate — the number shown is the built-in ' +
        'fallback, not a market rate',
    };
  }

  const refreshed =
    after !== null &&
    after.rateKnown !== false &&
    typeof after.rate === 'number' &&
    after.rate > 0 &&
    after.updatedAt !== previous.updatedAt;
  if (refreshed) {
    return {
      rate: after,
      status: 'refreshed',
      message: `Rate refreshed ${rateAgeWords(after)} · source ${after.source}`,
    };
  }

  if (!reachable) {
    return {
      rate: previous,
      status: 'offline',
      message:
        'Backend unreachable — no server-side store to refresh, so the rate was NOT updated. ' +
        `Still showing the rate ${rateWhen(previous)}.`,
    };
  }

  // The backend answered but stored nothing new (its own source was down, or the payload carried
  // no believable rate). `update_exchange_rate()` deliberately keeps the last known good row in
  // that case, so the honest sentence is "kept", not "refreshed", and the age must not move.
  const why = after?.error ? `: ${after.error}` : '';
  return {
    rate: previous,
    status: 'kept',
    message: `Refresh did not get a new rate${why} — kept the rate ${rateWhen(previous)}.`,
  };
}

/* ---------------------------------------------------------------------------
 * §T126: the feed's own sentence about a rate that is not a market rate
 * ------------------------------------------------------------------------- */

/**
 * The one sentence a **feed** shows when the active currency's price is not a market price
 * (TASKS.md §T126, decision (a): *"a dismissible banner above the feed"*).
 *
 * **Why this is here and not a second rule.** §T123 already decided *what happened* to a rate in
 * `classifyRateRefresh()` above, and its `never-fetched` status has its own sentence. §T57's lesson
 * is that a second rule is how the first one stops being true, so this is the same module, reading
 * the same `LiveRateResult`, with no new vocabulary: a rate that is not known is a rate that is not
 * known, whether the reader met it through a refresh press or by opening the page.
 *
 * **The key is `rateKnown`, and only `rateKnown`.** Not `source`, and — this is the trap the card
 * names — **not whether today's fetch worked**. A successful sweep produces
 * `source: "open.er-api"` and makes the sentence disappear; the first sweep that fails then leaves a
 * months-old number rendering as a market price with nothing said. `rateKnown: false` is the
 * server's statement that no live number has *ever* been stored, and a recorded `error` is its
 * statement that the last attempt failed, so:
 *
 *   - `rateKnown === false`  -> the built-in-fallback sentence (this is the card's defect);
 *   - a **recorded error** on a known rate -> its own sentence, because "we could not refresh
 *     today" is a different fact from "we have never had a number" and the reader can act on both;
 *   - `stale: true` on a known rate -> **`null`**, deliberately. An old rate is a *different*
 *     sentence, already printed beside the currency control (`describeRateFreshness()` in
 *     `./fxFreshness`), and folding it in here would make the banner say two things at once and
 *     make `stale` indistinguishable from `never-fetched`. §T126's acceptance (d) is exactly this
 *     case: an old rate must NOT trigger the fallback banner.
 *
 * @returns the sentence, or `null` when the price **is** a market price.
 */
export function fxFallbackNotice(rate: LiveRateResult, currency: string): string | null {
  const code = (currency || '').toUpperCase();
  // JPY is the base: the price IS the stored amount, so there is no conversion to caveat.
  if (code === 'JPY' || rate.source === 'base') return null;

  if (rate.rateKnown === false) {
    return (
      `Prices in ${code} are a built-in fallback, not a market rate — no ${code} rate has ever ` +
      `been fetched, so every converted price is an estimate and can be several percent out.`
    );
  }

  // A recorded failure on a rate we DO have. `classifyRateRefresh()` keeps the previous number in
  // this case, so the price on screen is the last good one and the honest thing to say is which.
  if (rate.error) {
    const when = rateWhen(rate);
    return (
      `The ${code} rate could not be refreshed (${rate.error}), so prices are converted at the ` +
      `last good rate ${when} — not today's market rate.`
    );
  }

  return null;
}

/**
 * The legend line for `FX_FALLBACK_MARKER` — one sentence, next to the banner that explains it.
 *
 * The marker on its own is a glyph a reader has to guess at (§T33's rule cuts both ways: a state is
 * stated in words *and* in a mark that survives greyscale, never in a mark alone). This is the
 * words half, and it lives here so the banner cannot print a marker whose meaning it re-words.
 */
export function fxFallbackLegend(currency: string): string {
  const code = (currency || '').toUpperCase();
  return `† converted at the built-in ${code} fallback rate — not a market rate.`;
}

/**
 * Should the feed's fallback banner be on screen at all?
 *
 * `dismissed` is **session state passed in**, exactly as §T95's `bannerVisible()` takes it: nothing
 * is persisted, because an unlabelled price is a standing condition and a reload must bring the
 * warning back while the condition holds — that is the whole difference between a banner and a
 * toast (§T95 acceptance (c), reused rather than re-argued).
 */
export function fxFallbackBannerVisible(
  rate: LiveRateResult,
  currency: string,
  dismissed: boolean
): boolean {
  if (dismissed) return false;
  return fxFallbackNotice(rate, currency) !== null;
}