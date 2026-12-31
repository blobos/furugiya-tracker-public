/**
 * The **Options** destination, lifted out of `App.tsx` so it can be loaded on demand
 * (`perf/t178-bundle-split`, 2026-12-25).
 *
 * ## Nothing about the page changed — only where its code comes from
 *
 * This file is the Options view's markup, moved **verbatim** out of `App.tsx`'s
 * `{selectedTab === "options" && ( … )}` arm: the same `#options-view`, the same
 * `#options-appearance` card and its three `#btn-theme-*` radios, the same
 * `#btn-options-backend-status` chip, `#btn-options-check-backend`, the CAPTCHA card with
 * `#btn-options-solve-captcha` / `#btn-options-resume-captcha` /
 * `#options-captcha-policy-statement`, the same `RetentionSettings` and
 * `ScanScheduleSettings` panels, the same "About this build" card. Every id, class, order and
 * sentence is byte-identical; what moved is the module boundary, so the bundler can put it in
 * its own chunk (§T178).
 *
 * The one behaviour that had to follow it is `resolveVncUrl()` — the noVNC host rewrite — which
 * nothing outside this page ever read. It is defined here now, with the `DEFAULT_VNC_URL` it
 * falls back to, so the sole reader and the rule live together.
 *
 * ## What stayed in `App.tsx`, and why
 *
 * The **state** did. `theme`, `backendStatus`, `scanProgress`, `captchaPolicy`,
 * `captchaVncUrl`, `captchaDisplay` and `showSolvePanel` are still the app's, because they are
 * not this page's private business: the status poll writes them while the reader is on the feed
 * (§T112's auto-open), the menu reads `backendConnected`, and `applyTheme` runs on the app's
 * `theme`. The page receives them as props, the way `TrackItemPage` receives the add-listing
 * form's draft — *one definition, the container changed*. Deferring the page therefore cannot
 * defer a poll, a fetch or a piece of state: a lazy chunk that never arrives costs nothing.
 *
 * That is also why the CAPTCHA panel still auto-opens while the reader is on the feed if the
 * page has been visited (`showSolvePanel` is the app's), and why nothing here fetches on mount
 * except the two settings panels this page has always mounted.
 */
import React from "react";
import {
  CheckCircle2,
  Contrast,
  Languages,
  Moon,
  RefreshCw,
  Settings,
  ShieldAlert,
  Sun,
  Unlock,
} from "lucide-react";
import { PLATFORM_CONFIGS } from "../data/platforms";
import type { BackendStatus, ScanProgress } from "../types";
import { THEME_OPTIONS, ThemeMode } from "../utils/theme";
// §T181: the brand list's display language — the three choices, their ids and their words live in
// `utils/brandLanguage.ts` (the `THEME_OPTIONS` shape), so this page maps over the list rather
// than hand-writing three radios that could drift from the value the app stores.
import {
  BRAND_LANGUAGE_CHOICES,
  BrandLanguage,
} from "../utils/brandLanguage";
import { CaptchaPanel } from "./CaptchaPanel";
import { RetentionSettings } from "./RetentionSettings";
import { ScanScheduleSettings } from "./ScanScheduleSettings";

interface OptionsPageProps {
  /** The theme in force, so the three radios can state which one is on. */
  theme: ThemeMode;
  /** Write the theme. `App.tsx` owns the value; this page only offers the choice. */
  onSelectTheme: (next: ThemeMode) => void;
  /**
   * §T181: the brand list's display language, and the writer for it. `App.tsx` owns the value
   * (read at boot, written here) exactly as it owns `theme`; the page only offers the choice.
   */
  brandLanguage: BrandLanguage;
  onSelectBrandLanguage: (next: BrandLanguage) => void;
  /** The backend's last known reachability, and the re-check (§T51 moved both here). */
  backendStatus: BackendStatus;
  onCheckBackend: () => void;
  /** The live scan's progress: the CAPTCHA card is conditional on a waiting challenge. */
  scanProgress: ScanProgress;
  /** The server's CAPTCHA policy, adopted by the poll and stated here in words (§T120). */
  captchaPolicy: boolean;
  /** The noVNC endpoint and display the backend reported. */
  captchaVncUrl: string;
  captchaDisplay: string;
  /** Whether the solve panel is open. App state: the poll can open it from the feed (§T112). */
  showSolvePanel: boolean;
  onAckCaptcha: (token: string) => void | Promise<void>;
  onCancelCaptcha: () => void | Promise<void>;
  onOpenSolvePanel: () => void;
  onCloseSolvePanel: () => void;
}

/**
 * Default noVNC endpoint (matches config.py VNC_URL); used only until the backend
 * reports its own value via /api/scan/status.
 */
const DEFAULT_VNC_URL = "http://localhost:6080/vnc.html?autoconnect=1&resize=scale";

/**
 * Point the noVNC URL at the host this dashboard was reached from.
 *
 * The backend reports a localhost URL, which is correct on the scan machine but
 * wrong when the dashboard is opened through a port forward / another host.
 * Rewriting the host keeps the in-panel browser working without editing VNC_URL,
 * as long as the VNC port is forwarded too (see RUNNING.md).
 */
export const resolveVncUrl = (vncUrl?: string): string => {
  const raw = (vncUrl || "").trim() || DEFAULT_VNC_URL;
  try {
    const parsed = new URL(raw);
    if (
      typeof window !== "undefined" &&
      window.location.hostname &&
      window.location.hostname !== parsed.hostname
    ) {
      parsed.hostname = window.location.hostname;
    }
    return parsed.toString();
  } catch {
    return raw;
  }
};


/**
 * The Options page. Every value it renders is passed in by `App.tsx`; nothing here reads or
 * writes app state, which is what makes the module safe to defer (§T178).
 */
export const OptionsPage: React.FC<OptionsPageProps> = ({
  theme,
  onSelectTheme,
  brandLanguage,
  onSelectBrandLanguage,
  backendStatus,
  onCheckBackend,
  scanProgress,
  captchaPolicy,
  captchaVncUrl,
  captchaDisplay,
  showSolvePanel,
  onAckCaptcha,
  onCancelCaptcha,
  onOpenSolvePanel,
  onCloseSolvePanel,
}) => {
  return (
          <div id="options-view" className="space-y-6 max-w-4xl">
            <div className="p-6 rounded-xl bg-[#141824] border border-[#232a3b]">
              <div className="flex items-start gap-3">
                <Settings className="w-5 h-5 text-slate-300 mt-0.5 shrink-0" />
                <div>
                  <h2 className="text-lg font-bold text-slate-100">Options</h2>
                  {/* The red box's copy, kept where it costs nothing: one line,
                      on the page you open deliberately, instead of a banner's
                      height above a feed nobody had scrolled to yet. */}
                  <p className="text-xs text-slate-400 mt-1 max-w-3xl">
                    Real-time feed aggregating Mercari Japan, Rakuten Used, Kindal, Trefac, Vector
                    Park, and Bazzstore into one unified interface.
                  </p>
                </div>
              </div>
            </div>

            <div id="options-appearance" className="p-5 rounded-xl bg-[#141824] border border-[#232a3b] space-y-3">
              <div>
                <h3 className="text-xs font-bold text-slate-300 uppercase tracking-wider font-mono">
                  Appearance
                </h3>
                <p className="text-xs text-slate-400 mt-1">
                  Choose how FuruIndex looks on this browser.
                </p>
              </div>
              <div role="radiogroup" aria-label="Theme" className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {THEME_OPTIONS.map((option) => {
                  const selected = theme === option.id;
                  const Icon = option.id === "light" ? Sun : option.id === "oled" ? Contrast : Moon;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      id={option.buttonId}
                      role="radio"
                      aria-checked={selected}
                      onClick={() => onSelectTheme(option.id)}
                      className={`flex items-start gap-2.5 p-3 rounded-lg border text-left transition-colors cursor-pointer ${
                        selected
                          ? "bg-blue-600/15 border-blue-500/60 text-blue-200"
                          : "bg-[#181e2b] hover:bg-[#232b3d] border-[#2b354c] text-slate-200"
                      }`}
                    >
                      <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${selected ? "text-blue-400" : "text-slate-400"}`} aria-hidden="true" />
                      <span className="min-w-0 flex-1">
                        <span className="block text-xs font-semibold">{option.label}</span>
                        <span className={`block text-[11px] mt-0.5 ${selected ? "text-blue-300/90" : "text-slate-400"}`}>
                          {option.description}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* §T181: the brand list's display language. `bilingual` is today's behaviour and the
                default, so a reader who never touches this sees no change at all. The three radios
                are `BRAND_LANGUAGE_CHOICES` from `utils/brandLanguage.ts` — the same shape as
                `THEME_OPTIONS` above — so the ids and the values cannot drift from the rule. */}
            <div id="options-brand-language" className="p-5 rounded-xl bg-[#141824] border border-[#232a3b] space-y-3">
              <div>
                <h3 className="text-xs font-bold text-slate-300 uppercase tracking-wider font-mono">
                  Brand list language
                </h3>
                <p className="text-xs text-slate-400 mt-1">
                  Choose how brand names read in the feed's brand dropdown.
                </p>
              </div>
              <div role="radiogroup" aria-label="Brand list language" className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {BRAND_LANGUAGE_CHOICES.map((option) => {
                  const selected = brandLanguage === option.id;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      id={option.buttonId}
                      role="radio"
                      aria-checked={selected}
                      onClick={() => onSelectBrandLanguage(option.id)}
                      className={`flex items-start gap-2.5 p-3 rounded-lg border text-left transition-colors cursor-pointer ${
                        selected
                          ? "bg-blue-600/15 border-blue-500/60 text-blue-200"
                          : "bg-[#181e2b] hover:bg-[#232b3d] border-[#2b354c] text-slate-200"
                      }`}
                    >
                      <Languages className={`w-4 h-4 mt-0.5 shrink-0 ${selected ? "text-blue-400" : "text-slate-400"}`} aria-hidden="true" />
                      <span className="min-w-0 flex-1">
                        <span className="block text-xs font-semibold">{option.label}</span>
                        <span className={`block text-[11px] mt-0.5 ${selected ? "text-blue-300/90" : "text-slate-400"}`}>
                          {option.description}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* §T66: the retention knobs — the only settings in the app that delete data.
                They used to live in `.env` where nobody looks, and a value saved here is
                now resolved at call time, so it takes effect at the next prune without a
                restart. The card says that in words, per field. */}
            <RetentionSettings />

            {/* §T78: how often the daemon sweeps. It used to be a hardcoded 09:00 once a
                day while the feed honestly said "1d ago"; the two dials are the cheap
                sweep and the full resweep, separately, and saving one is live. */}
            <ScanScheduleSettings />

            <div className="p-5 rounded-xl bg-[#141824] border border-[#232a3b] space-y-3">
              <h3 className="text-xs font-bold text-slate-300 uppercase tracking-wider font-mono">
                Backend
              </h3>
              <div className="flex flex-wrap items-center gap-3">
                <div
                  id="btn-options-backend-status"
                  className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-mono border ${
                    backendStatus.connected
                      ? "bg-emerald-950/70 border-emerald-500/50 text-emerald-300"
                      : "bg-[#151924] border-[#252f44] text-slate-400"
                  }`}
                >
                  <span className={`w-2 h-2 rounded-full ${backendStatus.connected ? "bg-emerald-400 animate-pulse" : "bg-slate-500"}`} />
                  <span>{backendStatus.connected ? "Backend: Connected (:8080)" : "Backend: Stand-alone"}</span>
                  {backendStatus.checking && <RefreshCw className="w-3 h-3 animate-spin text-blue-400" />}
                </div>
                <button
                  type="button"
                  id="btn-options-check-backend"
                  onClick={onCheckBackend}
                  disabled={backendStatus.checking}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#181e2b] hover:bg-[#232b3d] disabled:opacity-50 border border-[#2b354c] text-slate-200 transition-colors"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${backendStatus.checking ? "animate-spin" : ""}`} />
                  Check connection
                </button>
              </div>
              <p className="text-[11px] text-slate-500">
                {backendStatus.message || "No backend status reported yet."}
              </p>
            </div>

            {/* §T113: the **Currency** card that used to sit here is DELETED, on purpose.
                It held `#select-options-currency-target`, a second control for the same
                setting the toolbar's `#select-currency-target` set. That is the duplication
                the owner reported ("the currency is duplicated"), and it had a real
                consequence: whichever of the two you had last touched, the other showed a
                value you were not on. The setting now has ONE control, and it is in the
                burger menu — where he asked for it: "move the currency drop down menu
                directly to the menu (not a new page in the menu)".
                Nothing was stranded by the removal: Options is a page of *system* status
                (backend, retention, schedule, CAPTCHA), and a currency preference was never
                that. Do not re-add a select here — a second control is the defect. */}

            {/* §T112: the CAPTCHA solve surface, moved out of the feed and into Options.
                It used to be mounted at the top of the feed view, which put a modal that
                is normally *absent* over the most-used screen — the user's words were
                "it's not even in use". Here it costs nothing until a challenge exists,
                and a challenge is exactly the moment a person goes looking for it.

                Two things this move had to keep, and the code below is why it does:
                 1. **Reachability from the feed.** `ScanBanner`'s "Solve in this browser
                    (live)" button now calls `goToDestination("options")` instead of just
                    flipping `showSolvePanel` — see the `onOpenSolve` prop on the banner
                    above. A banner that says a challenge is waiting and cannot take you
                    to the panel is the failure this card was told to avoid.
                 2. **Auto-open.** The poll that sets `showSolvePanel` is *not* gated on
                    `selectedTab` (`useEffect` near the persistent status poll: it only
                    fires once per token, via `autoOpenedCaptchaRef`). So when a challenge
                    genuinely arrives the panel appears no matter which view is on screen,
                    exactly as it did before the move. Do NOT "tidy" that effect by adding
                    a `selectedTab === "options"` guard: that would silently stop a pending
                    challenge from surfacing while the user is reading the feed, which is
                    the one moment it matters. */}
            <div className="p-5 rounded-xl bg-[#141824] border border-[#232a3b] space-y-3">
              <div className="flex items-start gap-3">
                <ShieldAlert className="w-5 h-5 text-amber-400 mt-0.5 shrink-0" />
                <div>
                  <h3 className="text-sm font-bold text-slate-100">CAPTCHA solve</h3>
                  <p className="text-xs text-slate-400 mt-1 max-w-3xl">
                    {scanProgress.awaitingCaptcha
                      ? `A challenge is waiting on ${scanProgress.awaitingCaptcha.platform}. Open the live browser, solve it, then click "I'm Done — Resume" so the scan continues on the same session.`
                      : "Nothing to solve right now. This is where a challenge is solved when one appears: the scan's own browser, live."}
                  </p>
                  {/*
                    §T120 — the state, in WORDS (§T33), and deliberately not a control.

                    What used to be here (on the feed, then briefly in Options) was an ON/OFF
                    switch for the human-in-the-loop hand-off. There is no switch now, and
                    **it is not merely disabled**: a greyed-out toggle still claims the
                    feature exists, which is exactly what the owner said it must not do —
                    *"yes, it should be off at the moment without option to turn on since it
                    is not implemented."* So this is a paragraph, not a `<button>`.

                    Three facts, because a reader needs all three to act correctly:
                     1. CAPTCHA help is **not implemented yet** — so nobody should go looking
                        for a way to switch it on;
                     2. a challenge is therefore **skipped automatically** — which is what the
                        skip list says in those words ("Interactive challenge skipped because
                        CAPTCHA help is off"), so the two never contradict each other;
                     3. the control returns **when the hand-off is built** — this is a
                        deferral, not a quiet deletion of the capability.
                  */}
                  <p
                    className="text-xs text-slate-400 mt-2 max-w-3xl"
                    id="options-captcha-policy-statement"
                  >
                    <strong className="text-slate-300">CAPTCHA help is not implemented yet.</strong>{" "}
                    There is no switch for it, on purpose: a challenge is therefore{" "}
                    <strong className="text-slate-300">skipped automatically</strong> rather than
                    pausing the scan for you to solve. The control comes back here when the
                    hand-off is built.
                  </p>
                  {captchaPolicy && (
                    <p className="text-[11px] text-amber-300/80 mt-1 max-w-3xl" id="options-captcha-policy-server-note">
                      The server currently reports CAPTCHA help as <strong>ON</strong>, which
                      this app cannot turn on and did not turn on. Something outside the UI set
                      it — an environment variable or a manual API call — so challenges may
                      pause. Nothing here can switch it back off.
                    </p>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  id="btn-options-solve-captcha"
                  onClick={onOpenSolvePanel}
                  disabled={!scanProgress.awaitingCaptcha}
                  className={`px-3 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 border transition-colors ${
                    scanProgress.awaitingCaptcha
                      ? "bg-amber-500/20 border-amber-500/60 text-amber-100 hover:bg-amber-500/30"
                      : "bg-[#0c0f17] border-[#2a3348] text-slate-500 cursor-not-allowed"
                  }`}
                >
                  <Unlock className="w-3.5 h-3.5" />
                  {scanProgress.awaitingCaptcha ? "Open the live browser" : "No challenge waiting"}
                </button>
                {scanProgress.awaitingCaptcha && (
                  <button
                    type="button"
                    id="btn-options-resume-captcha"
                    onClick={() => onAckCaptcha(scanProgress.awaitingCaptcha!.token)}
                    className="px-3 py-2 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-black shadow transition-colors flex items-center gap-2"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    I'm Done — Resume
                  </button>
                )}
              </div>
              {/* The panel itself. It is a fixed, `aria-modal` overlay (`CaptchaPanel`),
                  so where it is *mounted* does not change where it is *drawn* — the move
                  is about the code path and the default view, not the geometry. */}
              {scanProgress.awaitingCaptcha && showSolvePanel && (
                <CaptchaPanel
                  pending={scanProgress.awaitingCaptcha}
                  vncUrl={resolveVncUrl(captchaVncUrl)}
                  display={captchaDisplay}
                  onAck={onAckCaptcha}
                  onCancel={onCancelCaptcha}
                  onClose={onCloseSolvePanel}
                />
              )}
            </div>

            <div className="p-5 rounded-xl bg-[#141824] border border-[#232a3b] space-y-2">
              <h3 className="text-xs font-bold text-slate-300 uppercase tracking-wider font-mono">
                About this build
              </h3>
              {/* The banner's "Live Ingestion" badge, in its natural home: a
                  statement about what this build is, not a status. */}
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-400">
                <span className="px-2 py-0.5 rounded bg-blue-500/10 border border-blue-500/30 text-blue-400">
                  Live Ingestion
                </span>
                <span className="px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/30 text-emerald-400">
                  Unified Multi-Platform
                </span>
                <span>{PLATFORM_CONFIGS ? `${Object.keys(PLATFORM_CONFIGS).length} platforms configured` : ""}</span>
              </div>
            </div>
          </div>
  );
};
