import React, { useEffect, useMemo, useState } from 'react';
import {
  RefreshCw,
  Sparkles,
  TrendingDown,
  Layers,
  Clock,
  CheckCircle2,
  ShieldAlert,
  ShieldCheck,
  Unlock,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  AlertTriangle,
  HelpCircle,
  PauseCircle
} from 'lucide-react';
import { ScanProgress, PendingCaptcha, BlockedTarget, PlatformScanState, LastPullPayload } from '../types';
import { advanceAge, describeLastPull, formatPullAge } from '../utils/lastPull';
import {
  PLATFORM_SCAN_STATE_LABELS,
  describePlatformScanState,
  sortPlatformScanStates,
} from '../utils/scanStatus';
import { PLATFORM_CONFIGS } from '../data/platforms';

interface ScanBannerProps {
  progress: ScanProgress;
  onTriggerScan: () => void;
  onAckCaptcha: (token: string) => void;
  totalListings: number;
  newCount: number;
  priceDropCount: number;
  lastPull: LastPullPayload | null;
  exchangeRate?: number;
  awaitingCaptcha?: PendingCaptcha | null;
  /** Open the noVNC solve panel for the pending challenge. */
  onOpenSolve: () => void;
  /** Runtime human-in-the-loop toggle (persisted by the backend, no restart). */
  captchaPolicy: boolean;
  onToggleCaptchaPolicy: () => void;
  /** Targets the backend skipped, with the reason (from /api/scan/status). */
  blockedTargets?: BlockedTarget[];
}

/**
 * Icon + surface per state. These are *reinforcement only*: every chip also prints
 * the state in words (§T30 acceptance c), because the whole point is that a user
 * must be able to tell "no inventory" from "never scanned" in greyscale.
 *
 * Shape carries the signal too, not just hue: a full ring for a platform that
 * scanned and yielded, a dashed ring for one that scanned and found nothing, and a
 * crossed-out ring for one that was never looked at.
 */
const STATE_STYLES: Record<
  PlatformScanState['kind'],
  { icon: React.ReactNode; chip: string; dot: string }
> = {
  never_scanned: {
    icon: <AlertTriangle className="w-3 h-3" aria-hidden="true" />,
    chip: 'bg-rose-500/10 border-rose-500/50 text-rose-200 border-dashed',
    dot: 'border-rose-400 border-dashed',
  },
  empty: {
    icon: <HelpCircle className="w-3 h-3" aria-hidden="true" />,
    chip: 'bg-amber-500/10 border-amber-500/40 text-amber-200',
    dot: 'border-amber-400 border-dashed',
  },
  yielding: {
    icon: <CheckCircle2 className="w-3 h-3" aria-hidden="true" />,
    chip: 'bg-emerald-500/10 border-emerald-500/40 text-emerald-200',
    dot: 'bg-emerald-400 border-emerald-400',
  },
  parked: {
    icon: <PauseCircle className="w-3 h-3" aria-hidden="true" />,
    chip: 'bg-slate-700/40 border-slate-600 text-slate-300',
    dot: 'bg-slate-600 border-slate-600',
  },
  unknown: {
    icon: <HelpCircle className="w-3 h-3" aria-hidden="true" />,
    chip: 'bg-slate-700/30 border-slate-600 text-slate-300 border-dotted',
    dot: 'border-slate-500 border-dotted',
  },
};

/** Human-readable explanation per skip reason (base.py REASON_* constants). */
const BLOCK_REASON_LABELS: Record<string, string> = {
  access_denied: 'Hard WAF block from this IP — not solvable by hand (needs PROXY_URL)',
  challenge_not_allowed: 'Interactive challenge skipped because CAPTCHA help is off',
  challenge_timeout: 'Challenge was not solved in time',
  cancelled: 'You cancelled the challenge',
  rechallenged_after_ack: 'Still challenged after you clicked Resume',
  unspecified: 'Skipped by the anti-bot guard'
};

/** `2026-11-02 09:26:29` -> `2026-11-02 09:26` (naive UTC text from SQLite). */
const shortStamp = (value: string | null): string => {
  if (!value) return '';
  // Parse defensively: SQLite text has no `T`, so make it ISO-like for Date.
  const d = new Date(value.includes('T') ? value : value.replace(' ', 'T') + 'Z');
  if (isNaN(d.getTime())) return value;
  return `${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
};

/**
 * §T30 — per-platform scan coverage.
 *
 * Three states, each stated in words, because a bare `0` pill answers none of the
 * questions a user actually has:
 *
 * - **never scanned** — no target has ever completed a sweep. An empty feed here
 *   means "we never looked".
 * - **scanned · 0 rows** — it ran and stored nothing. A real zero.
 * - **scanned** — it ran and rows exist; the count says how many.
 *
 * Renders nothing at all until the backend (or the interim `/api/targets` fallback)
 * has answered, so an unknown state is never dressed up as a verdict.
 */
const ScanCoverageStrip: React.FC<{
  states: PlatformScanState[];
  /** §T68: the server's per-platform finish times, keyed by platform id. */
  byPlatform?: LastPullPayload['by_platform'];
  /** The server's clock when it measured those ages — the label advances from it. */
  serverNow?: string;
  /** The banner's 30 s tick, so every age on screen moves together. */
  nowMs: number;
}> = ({ states, byPlatform, serverNow, nowMs }) => {
  // §T84: this `useMemo` is the exact line that blanked the page on 2026-11-20.
  // `sortPlatformScanStates()` does `[...states]`, so a caller that forgot to pass `platforms`
  // (measured: `App.tsx`'s `setScanProgress({...})` dropped it) threw `TypeError: states is not
  // iterable` *during render*, with no boundary above it — React unmounted the tree and the page
  // went white. The caller is fixed and `sanitiseScanStatusPayload()` now guarantees the shape,
  // but a render path must not depend on every future caller remembering that: a non-array here
  // draws nothing instead of throwing.
  const ordered = useMemo(
    () => (Array.isArray(states) ? sortPlatformScanStates(states) : []),
    [states]
  );
  if (ordered.length === 0) return null;

  const countOf = (kind: PlatformScanState['kind']) =>
    ordered.filter((state) => state.kind === kind).length;
  const neverScanned = countOf('never_scanned');
  const empty = countOf('empty');
  const blocked = ordered.reduce((total, state) => total + state.blocked, 0);

  return (
    <div className="mt-4 pt-3 border-t border-[#1f2638]">
      <div className="flex items-center gap-2 flex-wrap mb-2">
        <span className="text-[10px] uppercase tracking-wide font-mono text-slate-400">
          Scan coverage by platform
        </span>
        {neverScanned > 0 && (
          <span className="text-[11px] font-semibold text-rose-300">
            {neverScanned} never scanned
          </span>
        )}
        {empty > 0 && (
          <span className="text-[11px] font-semibold text-amber-300">
            {empty} scanned with 0 rows
          </span>
        )}
        {blocked > 0 && (
          <span className="text-[11px] text-slate-400">
            {blocked} target{blocked === 1 ? '' : 's'} skipped this run
          </span>
        )}
      </div>

      <ul className="flex flex-wrap items-center gap-1.5">
        {ordered.map((state) => {
          const style = STATE_STYLES[state.kind];
          const label = PLATFORM_SCAN_STATE_LABELS[state.kind];
          // A platform the UI does not know about still gets its chip, raw id and all.
          const name =
            (PLATFORM_CONFIGS as Record<string, { shortName?: string } | undefined>)[state.platform]
              ?.shortName ?? state.platform;
          const stamp = shortStamp(state.lastScannedAt);
          // §T68: how long ago this platform's own pull finished, from the **server's**
          // clock (`by_platform`), not from `last_scanned_at` parsed in the browser. A
          // platform with no finished run is simply absent from `by_platform`, and an
          // unreadable age is dropped rather than printed as "just now".
          const pull = byPlatform?.[state.platform];
          const pullAge = pull
            ? formatPullAge(advanceAge(serverNow, pull.age_seconds, nowMs))
            : '';
          const pullAgeLabel = pullAge && pullAge !== 'age unknown' ? pullAge : '';
          return (
            <li
              key={state.platform}
              // The words carry the state; the title carries the evidence behind it.
              title={`${name}: ${describePlatformScanState(state)}${
                stamp ? ` · last scanned ${stamp}` : ''
              }${state.blocked > 0 ? ` · ${state.blocked} target(s) skipped by the anti-bot guard` : ''}${
                pullAgeLabel ? ` · last finished ${pullAgeLabel}` : ''
              }\n${label.hint}`}
              className={`flex items-center gap-1.5 px-2 py-1 rounded-lg border text-[11px] ${style.chip}`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full border ${style.dot}`}
                aria-hidden="true"
              />
              {style.icon}
              <span className="font-semibold">{name}</span>
              <span className="text-slate-400/80">·</span>
              {/* The label is never abbreviated away: this is the §T30 deliverable. */}
              <span>{label.short}</span>
              {state.kind === 'yielding' && state.listings !== null && (
                <span className="font-mono opacity-80">
                  {state.listings.toLocaleString('en-US')}
                </span>
              )}
              {/* §T68: the platform's own time-since, so "scanned" stops meaning
                  "sometime in the last month". Words first, never a bare number. */}
              {pullAgeLabel && (
                <span className="text-slate-400/80 whitespace-nowrap">{pullAgeLabel}</span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
};

export const ScanBanner: React.FC<ScanBannerProps> = ({
  progress,
  onTriggerScan,
  onAckCaptcha,
  totalListings,
  newCount,
  priceDropCount,
  lastPull,
  exchangeRate,
  awaitingCaptcha,
  onOpenSolve,
  captchaPolicy,
  onToggleCaptchaPolicy,
  blockedTargets = []
}) => {
  // Tick every 30s so the relative "x min ago" label stays fresh without rerendering the whole app.
  const [now, setNow] = useState<number>(Date.now());
  const [showBlocked, setShowBlocked] = useState<boolean>(false);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);

  /**
   * §T68 — the whole label, in one place.
   *
   * Before this card the banner built the string itself, from a `Date` the *browser* had
   * stamped after a UI-triggered scan (or from `new Date('2026-11-10 09:34:00')`, which JS
   * reads as local). Now the server sends the finished-at stamp, the age it measured and
   * the clock it measured with, and `describeLastPull()` words it. Nothing here invents a
   * time: with no payload, or an old backend that does not send one, the chip says so.
   */
  const lastPullSentence = useMemo(
    () => describeLastPull(lastPull, { nowMs: now }),
    [lastPull, now]
  );

  return (
    // §T51 removed the banner's left column: a hero heading ("Unified
    // Multi-Marketplace Ingestion Feed"), a "Live Ingestion" badge and a blurb
    // naming the six marketplaces. It was landing-page copy standing above the
    // feed, and it was the *third* title on one screen — after the app header's
    // "JAPANESE DESIGNER TRACKER" and the nav's "Unified Listings Feed" — for the
    // cost of ~72px of above-the-fold height. The list of marketplaces it named
    // lives in Options now (§T51's copy, as a one-line subtitle), and the scan
    // state it was dressed up as lives in the coverage strip below, which says it
    // in words. What is left here is the banner's actual job: telemetry, the
    // CAPTCHA toggle and the Scan button. The row keeps `justify-between` with a
    // single child — that is a no-op now and lets the action group stay right
    // aligned exactly as before when the column was present.
    <div className="bg-[#121622] border border-[#22293b] rounded-2xl p-5 mb-6 shadow-lg shadow-black/20">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        {/* Telemetry Chips & Action Buttons */}
        <div className="flex items-center gap-3 flex-wrap">
          {/* Telemetry Stats.
              §T46: `flex-wrap` + `min-w-0` so the stat groups wrap inside the chip instead
              of forcing the chip wider than the viewport. At 375x600 the chip's intrinsic
              width is 391px, which made the *page* 418px wide and produced a horizontal
              scrollbar — it was previously hidden behind §T46's FilterBar overflow
              (1,103px), so fixing the toolbar exposed it. The four groups fit on one line
              at 768/1016/1024 and up, so the desktop layout is unchanged. */}
          <div className="flex flex-wrap items-center gap-2 min-w-0 bg-[#0c0f17] border border-[#1e2536] rounded-xl px-3.5 py-2">
            <div className="flex items-center gap-1.5 text-xs text-slate-300">
              <Layers className="w-3.5 h-3.5 text-blue-400" />
              <span className="font-mono font-bold text-slate-100">{totalListings}</span>
              <span className="text-[11px] text-slate-400">Indexed</span>
            </div>

            <div className="w-px h-3.5 bg-slate-800" />

            <div className="flex items-center gap-1.5 text-xs text-slate-300">
              <Sparkles className="w-3.5 h-3.5 text-amber-400" />
              <span className="font-mono font-bold text-amber-300">{newCount}</span>
              <span className="text-[11px] text-slate-400">New Today</span>
            </div>

            <div className="w-px h-3.5 bg-slate-800" />

            <div className="flex items-center gap-1.5 text-xs text-slate-300">
              <TrendingDown className="w-3.5 h-3.5 text-emerald-400" />
              <span className="font-mono font-bold text-emerald-400">{priceDropCount}</span>
              <span className="text-[11px] text-slate-400">Price Drops</span>
            </div>

            {exchangeRate && (
              <>
                <div className="w-px h-3.5 bg-slate-800 hidden sm:block" />
                <div className="hidden sm:flex items-center gap-1.5 text-xs text-slate-300" title="Exchange rate queried on each marketplace check">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  <span className="font-mono font-bold text-slate-100">{exchangeRate.toFixed(4)}</span>
                  <span className="text-[11px] text-slate-400">HKD/JPY</span>
                </div>
              </>
            )}

            <div className="w-px h-3.5 bg-slate-800" />

            {/* §T68: when the last pull *finished*, in the viewer's timezone, plus the
                time since — both from the server (§T26: the stored text is UTC). A stale
                pull is coloured AND has a sentence below; colour alone is not a state
                (§T33's rule). */}
            <div
              className="flex items-center gap-1.5 text-xs text-slate-300"
              title={lastPullSentence.text}
            >
              <Clock className="w-3.5 h-3.5 text-slate-400" />
              <span
                className={`font-mono font-bold ${
                  lastPullSentence.stale ? 'text-rose-300' : 'text-slate-100'
                }`}
              >
                {lastPullSentence.chip}
              </span>
              <span className="text-[11px] text-slate-400">Last pull</span>
            </div>
          </div>

          {/* Human-in-the-loop toggle: with it ON a challenge pauses the scan so a
              human can solve it in the live browser (see the solve panel). */}
          <button
            type="button"
            id="btn-captcha-policy"
            onClick={onToggleCaptchaPolicy}
            title={captchaPolicy
              ? 'CAPTCHA help is ON: a challenge pauses the scan so you can solve it on the live browser.'
              : 'CAPTCHA help is OFF: a challenge is skipped immediately (the scan cannot see anything to solve).'}
            className={`px-3 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 border transition-colors ${
              captchaPolicy
                ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/20'
                : 'bg-[#0c0f17] border-[#2a3348] text-slate-400 hover:text-slate-200 hover:bg-[#161b2a]'
            }`}
          >
            {captchaPolicy ? <ShieldCheck className="w-3.5 h-3.5" /> : <ShieldAlert className="w-3.5 h-3.5" />}
            <span>{captchaPolicy ? 'CAPTCHA help: ON' : 'CAPTCHA help: OFF'}</span>
          </button>

          {/* Trigger Scan Button */}
          <button
            type="button"
            id="btn-scan-marketplaces"
            onClick={onTriggerScan}
            disabled={progress.isScanning || !!awaitingCaptcha}
            className={`px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 transition-all ${
              (progress.isScanning || !!awaitingCaptcha)
                ? 'bg-blue-600/40 text-blue-300 cursor-not-allowed border border-blue-500/30'
                : 'bg-blue-600 hover:bg-blue-500 text-white shadow-md shadow-blue-900/30 active:scale-95'
            }`}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${progress.isScanning ? 'animate-spin' : ''}`} />
            <span>{progress.isScanning ? 'Pulling Marketplaces...' : 'Scan / Pull Fresh Listings'}</span>
          </button>
        </div>
      </div>

      {/* §T68 acceptance (c): a stale pull is *flagged*, not merely printed. The chip above
          turns rose, and this line says why — the daemon pulls daily, so a gap past 26 h
          means the schedule has stopped rather than that the feed is quiet. Words, not
          colour alone (§T33). */}
      {lastPullSentence.stale && (
        <div className="mt-4 pt-3 border-t border-[#1f2638] flex items-start gap-2 text-[11px] text-rose-300 animate-in fade-in">
          <AlertTriangle className="w-3.5 h-3.5 mt-px shrink-0" aria-hidden="true" />
          <span>
            <span className="font-semibold">Last pull is stale</span> — {lastPullSentence.staleNote}.
            The listings below are the last ones fetched.
          </span>
        </div>
      )}

      {/* Per-platform scan coverage (§T30).
          §T29's whole failure was silence: 23,291 rows, all Mercari, and nothing on
          screen said the other five platforms had never completed a sweep. Each chip
          therefore leads with WORDS — "never scanned" / "scanned · 0 rows" /
          "scanned" — and the icon + border only reinforce that, so the states stay
          distinguishable in greyscale, in a screenshot, and for a colour-blind
          reader. The row counts here deliberately do NOT touch the platform pills:
          those keep §T28's server totals. */}
      <ScanCoverageStrip
        states={progress.platforms}
        byPlatform={lastPull?.by_platform}
        serverNow={lastPull?.server_now}
        nowMs={now}
      />

      {/* Human-in-the-loop CAPTCHA banner */}
      {awaitingCaptcha && (
        <div className="mt-4 pt-3 border-t border-[#1f2638] animate-in fade-in">
          <div className="flex flex-col sm:flex-row sm:items-center gap-3 bg-amber-500/10 border border-amber-500/40 rounded-xl px-4 py-3">
            <div className="flex items-start gap-3 flex-1">
              <ShieldAlert className="w-5 h-5 text-amber-400 mt-0.5 shrink-0" />
              <div>
                <p className="text-xs font-semibold text-amber-300">
                  CAPTCHA / anti-bot challenge detected on {awaitingCaptcha.platform}
                </p>
                <p className="text-xs text-amber-200/70 mt-0.5 break-all">
                  The backend is waiting for you to solve an interactive challenge. Solve it in the
                  live browser below — that is the scan's own session, so the solved session (and its
                  cookies) keeps working afterwards. Then click "I'm Done — Resume".
                </p>
                <div className="flex items-center gap-2 mt-2 flex-wrap">
                  <button
                    type="button"
                    onClick={onOpenSolve}
                    title="Open the live noVNC view of the scan's own browser and solve the challenge there."
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-500/20 border border-amber-500/60 text-amber-100 hover:bg-amber-500/30 transition-colors flex items-center gap-1.5"
                  >
                    <Unlock className="w-3.5 h-3.5" />
                    Solve in this browser (live)
                  </button>
                  <a
                    href={awaitingCaptcha.challenge_url || awaitingCaptcha.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[11px] text-amber-200/60 hover:text-amber-100 underline decoration-dotted"
                  >
                    <ExternalLink className="w-3 h-3 inline mr-0.5" />
                    challenge page
                  </a>
                  <button
                    type="button"
                    onClick={() => onAckCaptcha(awaitingCaptcha.token)}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-black shadow transition-colors"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5 inline mr-1" />
                    I'm Done — Resume
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Progress Bar when Scanning */}
      {progress.isScanning && (
        <div className="mt-4 pt-3 border-t border-[#1f2638] space-y-2 animate-in fade-in">
          <div className="flex items-center justify-between text-xs font-mono">
            <span className="text-blue-400 flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-blue-400 animate-ping" />
              Scraping & parsing: {progress.currentPlatform}...
            </span>
            <span className="text-slate-400">{progress.progressPercent}%</span>
          </div>
          <div className="w-full h-1.5 bg-[#090b10] rounded-full overflow-hidden">
            <div 
              className="h-full bg-gradient-to-r from-blue-500 via-indigo-400 to-emerald-400 transition-all duration-300 ease-out"
              style={{ width: `${progress.progressPercent}%` }}
            />
          </div>
        </div>
      )}

      {/* Skipped targets: say *why* a platform produced nothing, instead of just
          silently returning fewer listings. */}
      {blockedTargets.length > 0 && (
        <div className="mt-4 pt-3 border-t border-[#1f2638] animate-in fade-in">
          <button
            type="button"
            onClick={() => setShowBlocked((v) => !v)}
            className="flex items-center gap-2 text-xs font-semibold text-slate-300 hover:text-slate-100 transition-colors"
          >
            {showBlocked ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            <ShieldAlert className="w-3.5 h-3.5 text-rose-400" />
            <span>
              {blockedTargets.length} target{blockedTargets.length === 1 ? '' : 's'} skipped by the
              anti-bot guard
            </span>
          </button>
          {showBlocked && (
            <ul className="mt-2 space-y-1.5">
              {blockedTargets.map((b, i) => (
                <li
                  key={`${b.platform}-${b.url}-${b.reason || 'unspecified'}-${i}`}
                  className="text-[11px] text-slate-400 bg-[#0c0f17] border border-[#1e2536] rounded-lg px-3 py-2"
                >
                  <span className="font-semibold text-slate-200 uppercase">{b.platform}</span>
                  <span className="mx-1.5 text-slate-600">·</span>
                  <span>{BLOCK_REASON_LABELS[b.reason || 'unspecified'] || BLOCK_REASON_LABELS.unspecified}</span>
                  <a
                    href={b.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block mt-0.5 truncate text-slate-500 hover:text-slate-300"
                  >
                    {b.url}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
};
