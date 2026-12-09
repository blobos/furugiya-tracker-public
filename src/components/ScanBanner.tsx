import React, { useEffect, useMemo, useState } from 'react';
import {
  RefreshCw,
  Sparkles,
  TrendingDown,
  Layers,
  Clock,
  CheckCircle2,
  ShieldAlert,
  Unlock,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  AlertTriangle
} from 'lucide-react';
import { ScanProgress, PendingCaptcha, BlockedTarget, LastPullPayload } from '../types';
import { describeLastPull } from '../utils/lastPull';

interface ScanBannerProps {
  progress: ScanProgress;
  onTriggerScan: () => void;
  onAckCaptcha: (token: string) => void;
  totalListings: number;
  newCount: number;
  priceDropCount: number;
  lastPull: LastPullPayload | null;
  /**
   * §T112 deleted `exchangeRate?: number` here. The banner was the *second* place the
   * rate was printed; `FilterBar.tsx:670-715` is the first, and it is the one beside the
   * currency control the number is about (`HK$ HKD @ 0.0496` plus the §T57 freshness
   * badge `#fx-rate-freshness`). The user's reason was exactly that: *"it's near the
   * currency swap anyways"*. Nothing else in this file read the value, so the prop went
   * with the chip rather than being left as a dead input — a `grep` for the identifier
   * in this file now matches only this note, no code.
   */
  awaitingCaptcha?: PendingCaptcha | null;
  /** Open the noVNC solve panel for the pending challenge (now rendered in Options). */
  onOpenSolve: () => void;
  /**
   * §T120 deleted `captchaPolicy: boolean` and `onToggleCaptchaPolicy: () => void` here.
   *
   * The banner used to carry an ON/OFF switch for the human-in-the-loop CAPTCHA
   * hand-off (`#btn-captcha-policy`). The hand-off is backlogged indefinitely and not
   * implemented, so the switch was a control for a feature that does not exist — the
   * owner: *"it should be off at the moment without option to turn on since it is not
   * implemented."* Both props existed only to paint and drive that one button, so they
   * went with it rather than being left as dead inputs — the same rule §T112 applied to
   * `exchangeRate` above.
   *
   * `captchaPolicy` still exists in `App.tsx`, because it is the *server's* answer about
   * a per-process global the UI no longer writes (see the note on the status poll). It is
   * deliberately **not** passed down any more: nothing in this banner may set it.
   */
  /** Targets the backend skipped, with the reason (from /api/scan/status). */
  blockedTargets?: BlockedTarget[];
}

/** Human-readable explanation per skip reason (base.py REASON_* constants). */
const BLOCK_REASON_LABELS: Record<string, string> = {
  access_denied: 'Hard WAF block from this IP — not solvable by hand (needs PROXY_URL)',
  challenge_not_allowed: 'Interactive challenge skipped because CAPTCHA help is off',
  challenge_timeout: 'Challenge was not solved in time',
  cancelled: 'You cancelled the challenge',
  rechallenged_after_ack: 'Still challenged after you clicked Resume',
  unspecified: 'Skipped by the anti-bot guard'
};

/**
 * §T99 — the per-platform coverage strip that used to live here is **gone**.
 *
 * It printed a per-platform coverage heading and then a chip per platform ("never
 * scanned" / "scanned · 0 rows" / "scanned", plus §T68's time-since and the row
 * count). Those are the same claims each platform pill in `FilterBar.tsx` already
 * makes in its own scan-state tag and tooltip, and the banner still shows the scan
 * progress line, the CAPTCHA state and the skipped-targets list.
 *
 * **What did NOT move:** the words. `PLATFORM_SCAN_STATE_LABELS` is untouched, so
 * 'never scanned' and 'scanned · 0 rows' still read exactly as §T30/§T29 require —
 * §T99 removed a duplicate rendering, never the distinction between "no inventory"
 * and "never looked".
 */
export const ScanBanner: React.FC<ScanBannerProps> = ({
  progress,
  onTriggerScan,
  onAckCaptcha,
  totalListings,
  newCount,
  priceDropCount,
  lastPull,
  awaitingCaptcha,
  onOpenSolve,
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
    // own title (now "Furugiya Index", §T99) and the nav's "Unified Listings Feed" — for the
    // cost of ~72px of above-the-fold height. The list of marketplaces it named
    // lives in Options now (§T51's copy, as a one-line subtitle), and the scan
    // state it was dressed up as is stated in words on each platform pill
    // (`FilterBar.tsx`, §T99 removed the banner's own copy of it). What is left
    // here is the banner's actual job: telemetry and the Scan button. §T120 removed the
    // last thing this comment used to list — the CAPTCHA toggle — because a control for a
    // hand-off nobody implemented is not a job. The row keeps `justify-between` with a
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
              at 768/1016/1024 and up, so the desktop layout is unchanged.
              §T112: the **frame** is gone, the chips and the wrap are not. The user asked to
              take off "the pill frame surrounding scan/pull listings" — that frame was the
              `bg-[#0c0f17] border border-[#1e2536] rounded-xl px-3.5 py-2` box drawn around
              these chips, and it is the *inner* box. The **outer** card (§T51's
              `bg-[#121622] … rounded-2xl p-5` at the top of this file) is the banner itself
              and **stays** — removing both would have deleted the banner, not decluttered it.
              The §T46 rules move onto the two children, because they are what has to wrap
              now: the chips row keeps `flex-wrap min-w-0` and the Scan button gets
              `max-w-full` so its long label can shrink instead of pushing the page wide. */}
          <div id="scan-banner-telemetry" className="flex flex-wrap items-center gap-2 min-w-0">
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

          {/* §T120: the CAPTCHA-help ON/OFF toggle that used to sit here is **gone**, and
              deliberately not replaced by a disabled one. `#btn-captcha-policy` was a
              control for a hand-off that is not implemented, so a greyed-out version would
              still claim the feature exists — the owner: *"yes, it should be off at the
              moment without option to turn on since it is not implemented."* The state is
              therefore stated in WORDS instead (§T33), in the Options "CAPTCHA solve" card,
              beside the solve panel. Nothing in this banner reads or sets the policy. */}

          {/* Trigger Scan Button */}
          <button
            type="button"
            id="btn-scan-marketplaces"
            onClick={onTriggerScan}
            disabled={progress.isScanning || !!awaitingCaptcha}
            // §T112: `max-w-full` keeps §T46's guarantee now that the frame's padding no
            // longer absorbs the last few pixels. The label is 28 characters, and without
            // a cap the button's intrinsic width can push past the 375px viewport — the
            // mis-fix would have been to keep the frame purely for its `px-3.5`, which
            // would have restored the box the user asked to remove.
            className={`max-w-full px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 transition-all ${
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

      {/* §T99 removed the per-platform coverage strip that stood here. §T29's silence is
          still answered — the never-scanned / scanned-with-0-rows / scanned distinction
          now lives on each platform pill in `FilterBar.tsx`, in the same words and the
          same tooltip, next to the count it describes. */}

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
                  The backend is waiting for you to solve an interactive challenge. §T112 moved
                  the live browser out of this banner and into **Options → CAPTCHA solve** — that
                  is the scan's own session, so the solved session (and its cookies) keeps working
                  afterwards. Click the button below to go straight to it, then "I'm Done — Resume".
                </p>
                <div className="flex items-center gap-2 mt-2 flex-wrap">
                  <button
                    type="button"
                    id="btn-open-solve-panel"
                    onClick={onOpenSolve}
                    title="Open the live noVNC view of the scan's own browser (it now lives in Options → CAPTCHA solve) and solve the challenge there."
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
