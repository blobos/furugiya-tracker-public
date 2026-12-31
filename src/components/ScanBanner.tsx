import React, { useEffect, useMemo, useState } from 'react';
// §T146 removed `Sparkles` and `TrendingDown` with the two counted chips they decorated. Nothing
// is left importing an icon no element draws (§T126: a dead import is the same defect as a dead
// prop, one step earlier).
import {
  RefreshCw,
  CheckCircle2,
  ShieldAlert,
  Unlock,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  AlertTriangle
} from 'lucide-react';
import { ScanProgress, PendingCaptcha, BlockedTarget, LastPullPayload } from '../types';
// §T173: the ONE wording source for a pull's age. `describeLastPull().chip` is the age
// (`2 hours ago`) or the module's honest `never` / `unknown`; the stale strip and the menu's age
// line both read it, so the banner and the menu cannot drift apart. §T154's Options preference
// (age vs exact) was deleted by §T162 and is deliberately NOT restored here — see the note below.
import { describeLastPull } from '../utils/lastPull';

interface ScanBannerProps {
  progress: ScanProgress;
  /**
   * §T68/§T130/§T173: the last-pull payload. Two things word it, both through
   * `describeLastPull()` — the menu's age line (`ScanButton` above) and the stale strip below.
   */
  lastPull: LastPullPayload | null;
  /**
   * §T152 deleted `onTriggerScan` here — deliberately, not left declared-and-unread
   * (§T126's dead-prop rule). The Scan button it fed moved out of this card and, since §T173,
   * is mounted **only** by the burger menu (`<ScanButton>` in `App.tsx`, same
   * `handleTriggerScan` handler); the banner renders no scan trigger at any width. The payload
   * above stays because the stale strip below words it.
   */
  onAckCaptcha: (token: string) => void;
  /**
   * §T130 moved `evidence` OUT of this interface (and `lastPull` to the top of it — the stale
   * strip below the button still needs its sentence, even though the *chip* then moved to the
   * header — and since §T173 the header copy is gone too, so the chip is the menu's age line).
   * The banner keeps its own
   * state (progress, CAPTCHA, skipped targets) and nothing else — which is what lets its card,
   * border and padding be deleted (the owner: *"I just don't want the border/frame around it taking
   * up more space than we need"*).
   *
   * §T129 deleted `totalListings`, `newCount` and `priceDropCount` here.
   *
   * All three were numbers about **the page the browser had loaded**: `totalListings` was
   * `App.tsx`'s `listings.length` (the fetch's page size — 600 in the owner's screenshot), and the
   * other two were `filter(...)` counts over that same array. The owner: *"I don't think we need to
   * list items indexed in page in the pill header part … Also the new today shuold be in whole
   * index not just per page."* The `Indexed` group they fed is gone, and the two remaining counted
   * chips read `evidence` below, which only carries **server** counts. The props went with them
   * rather than being left as dead inputs — the same rule §T112 applied to `exchangeRate`.
   */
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
 * §T173 — the ONE Scan trigger, in the burger menu, at both widths, with the last-scan time
 * beside it. **This reverses §T162's removal of that time.**
 *
 * Two things §T173 deleted outright, recorded here so the next reader does not re-add either:
 *
 * - **The header's telemetry row** (`id="scan-banner-telemetry"`, which held the `Last pull` chip
 *   and then the Scan button). §T173 put the one Scan trigger in the burger menu at both widths
 *   and deleted the header's copy, because at 1280 px that copy plus the menu's row would have
 *   been **two** `#btn-scan-marketplaces` — the exact duplicate-control defect §T99/§T121/§T141
 *   each deleted. `TelemetryChips`, the wrapper it lived in, went with it (§T126: a component
 *   with no mount is a component to remove, not to park).
 * - **Not** `scanButtonLabel()` / `fi_last_pull_display` (§T154): those stay deleted. §T162 removed
 *   them with the Options "Last-pull display" card, and §T173 deliberately does not restore that
 *   preference — the owner asked for the time to be *shown* beside Scan, not for the age-vs-exact
 *   choice. The words are `describeLastPull().chip` — the age — which is what §T146 asked for too.
 *
 * The owner, 2026-12-23: *"the last scanned data is missing, show it in the burger menu next to
 * scan listings. I think for desktop just make the same as mobile, i.e. unify the behavior"* …
 * *"lets unify the scan listings in desktop mode and mobile. have it in the burger menu."*
 *
 * §T162 had left the button reading plain `Scan listings` with a tooltip that said only why it
 * might be disabled, and it mounted the button in the header at desktop width. §T173 undoes the
 * *placement* (the header copy is deleted, so the menu's row is the only one at either width) and
 * restores the *time* — **beside the button, never inside its label**, so the label §T162 shrank
 * stays exactly `Scan listings`.
 *
 * The side is the owner's, given the same day the first attempt shipped: *"show last pulled time
 * in same row to the right of the scan button"*. So the row is `flex flex-wrap items-center`:
 * button first, age second, on one line when the 22 rem menu panel can hold them and wrapped only
 * when it genuinely cannot (§T46's "wrap, don't overflow" — never a fixed breakpoint).
 *
 * Three rules this component obeys, all of them §T68/§T146's rather than new ones:
 *
 * 1. **The words come from `describeLastPull()`** — its `chip` is the age (`2 hours ago`), which
 *    is what the owner asked for in §T146 and again here. No second age formatter exists.
 * 2. **The empty states are the module's**, spoken out loud: `never` when no pull has finished,
 *    `unknown` when the history is unreadable. A fake age is never rendered.
 * 3. **A stale pull keeps the server's emphasis** — the `stale` flag is `lastPull.ts`'s, and the
 *    rose is the same one the banner's strip uses. Nothing is re-derived here.
 *
 * The exact time stays reachable as the age line's `title`, which is the module's whole sentence.
 *
 * One definition site (`id="btn-scan-marketplaces"`), one mount site (`App.tsx`'s menu row): a
 * width-conditional pair of copies is the duplicate-control defect §T99/§T121/§T141 each deleted.
 */
export const ScanButton: React.FC<{
  isScanning: boolean;
  awaitingCaptcha: boolean;
  /** §T173: the `/api/scan/status` payload — the age line is worded from it, never invented. */
  lastPull: LastPullPayload | null;
  onTriggerScan: () => void;
}> = ({ isScanning, awaitingCaptcha, lastPull, onTriggerScan }) => {
  // Tick every 30 s so `2 hours ago` does not freeze while the menu is open. Same cadence as the
  // banner's own tick: one rule for how fast a relative label may age.
  const [now, setNow] = useState<number>(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);

  const lastPullSentence = useMemo(
    () => describeLastPull(lastPull, { nowMs: now }),
    [lastPull, now]
  );

  const disabledTitle = isScanning
    ? 'Scan in progress'
    : awaitingCaptcha
      ? 'Unavailable while a CAPTCHA challenge is waiting to be solved'
      : 'Scan listings now';
  return (
    // §T173 — ONE ROW: the button, then the time to its RIGHT. The owner, 2026-12-25:
    // *"show last pulled time in same row to the right of the scan button"* — so this is not the
    // column it first shipped as. `flex-wrap` is kept on purpose: the button is ~123 px and the
    // longest age (`Last pull: 2 hours ago`, ~149 px) together exceed the 22 rem menu panel on a
    // narrow phone, and §T46's rule is "wrap, don't overflow" — so the age drops to a second line
    // only when the row genuinely cannot hold it, never by a fixed breakpoint.
    // `min-w-0 max-w-full` stay: they are what keeps a long label from widening the panel.
    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0 max-w-full">
      {/* §T162's tooltip is kept exactly: it states why the button may be disabled and never a
          timestamp. The time is the sibling to the right, which `aria-describedby` attaches to
          this button so a screen reader reads the age with it instead of skipping an
          unassociated span. */}
      <button
        type="button"
        id="btn-scan-marketplaces"
        onClick={onTriggerScan}
        disabled={isScanning || awaitingCaptcha}
        className={`max-w-full px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 transition-all ${
          isScanning || awaitingCaptcha
            ? 'bg-blue-600/40 text-blue-300 cursor-not-allowed border border-blue-500/30'
            : 'bg-blue-600 hover:bg-blue-500 text-white shadow-md shadow-blue-900/30 active:scale-95'
        }`}
        title={disabledTitle}
        aria-label={disabledTitle}
        aria-describedby="scan-last-pull"
      >
        <RefreshCw className={`w-3.5 h-3.5 ${isScanning ? 'animate-spin' : ''}`} />
        <span>{isScanning ? 'Pulling Marketplaces...' : 'Scan listings'}</span>
      </button>
      {/* Same row, to the right of the button, in the menu's own muted micro-label style (11px,
          `slate-500` — the neighbours' convention) and the banner strip's rose when the server
          calls the pull stale. `Last pull: ` names what the age is about; the `title` carries the
          module's full sentence (exact stamp, or the whole `never` / `unknown` explanation).
          `shrink-0` keeps it on one line instead of letting `flex-wrap` squeeze it mid-phrase. */}
      <span
        id="scan-last-pull"
        title={lastPullSentence.text}
        className={`shrink-0 text-[11px] font-mono px-0.5 ${lastPullSentence.stale ? 'text-rose-300' : 'text-slate-500'}`}
      >
        {`Last pull: ${lastPullSentence.chip}`}
      </span>
    </div>
  );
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
  onAckCaptcha,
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

  /**
   * §T129 — the two counted chips, worded by the tested helper.
   *
   * Both numbers are the **server's**: `evidence.newLast24h` is `new` from
   * `GET /api/listings/count` and `evidence.priceDrops` is that route's `total` under
   * `?price_drop=true`. Neither is derived here — this component cannot see a row array at all,
   * which is the point: the old version did, and that is how a 600-row page came to be printed
   * under the word "Indexed". `now` is deliberately not a dependency: a chip's window is measured
   * on the server, and re-deriving it here from a browser clock would be a second opinion about
   * what "the last 24 hours" means.
   */
  return (
    // §T51 removed the banner's left column: a hero heading ("Unified
    // Multi-Marketplace Ingestion Feed"), a "Live Ingestion" badge and a blurb
    // naming the six marketplaces. It was landing-page copy standing above the
    // feed, and it was the *third* title on one screen — after the app header's
    // own title (now "FuruIndex", §T99 renamed it Furugiya Index, §T149 FuruIndex) and the nav's "Unified Listings Feed" — for the
    // cost of ~72px of above-the-fold height. The list of marketplaces it named
    // lives in Options now (§T51's copy, as a one-line subtitle), and the scan
    // state it was dressed up as is stated in words on each platform pill
    // (`FilterBar.tsx`, §T99 removed the banner's own copy of it). What is left
    // here is the banner's actual job: telemetry and the Scan button. §T120 removed the
    // last thing this comment used to list — the CAPTCHA toggle — because a control for a
    // hand-off nobody implemented is not a job. The row keeps `justify-between` with a
    // single child — that is a no-op now and lets the action group stay right
    // aligned exactly as before when the column was present.
    // **§T130 deleted this element's CARD** — `bg-[#121622] border border-[#22293b] rounded-2xl
    // p-5 mb-6 shadow-lg` — on the owner's own words: *"I just don't want the border/frame around it
    // taking up more space than we need."* §T112 had pinned that card as the thing to keep and
    // §T129 returned the question rather than guessing; this is the answer, so the box, its border
    // and its 20px of padding are gone. What is left is one action row — the Scan button — plus the
    // conditional strips below, each opened by a `border-t` rule, which is a line between rows
    // rather than a frame around a box.
    <div className="mb-2">
      {/* §T120: the CAPTCHA-help ON/OFF toggle that used to sit here is **gone**, and
          deliberately not replaced by a disabled one. `#btn-captcha-policy` was a
          control for a hand-off that is not implemented, so a greyed-out version would
          still claim the feature exists — the owner: *"yes, it should be off at the
          moment without option to turn on since it is not implemented."* The state is
          therefore stated in WORDS instead (§T33), in the Options "CAPTCHA solve" card,
          beside the solve panel. Nothing in this banner reads or sets the policy.

          §T152: the Scan button that stood in this row has moved beside the `Last pull`
          chip in the header (`<ScanButton>` in `App.tsx`, owner: *"Move scan listing
          next to pull time"*). This card's own row is therefore left with only its
          conditional strips below — the stale sentence, the CAPTCHA strip, the
          progress line and the blocked-targets list — which is fine: an empty row
          renders nothing, and those strips are the banner's actual job. */}

      {/* §T68 acceptance (c): a stale pull is *flagged*, not merely printed. The chip above
          turns rose, and this line says why — the daemon pulls daily, so a gap past 26 h
          means the schedule has stopped rather than that the feed is quiet. Words, not
          colour alone (§T33). */}
      {lastPullSentence.stale && (
        <div className="mt-2 pt-2 border-t border-[#1f2638] flex items-start gap-2 text-[11px] text-rose-300 animate-in fade-in">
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
        <div className="mt-2 pt-2 border-t border-[#1f2638] animate-in fade-in">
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
        <div className="mt-2 pt-2 border-t border-[#1f2638] space-y-2 animate-in fade-in">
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
        <div className="mt-2 pt-2 border-t border-[#1f2638] animate-in fade-in">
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
