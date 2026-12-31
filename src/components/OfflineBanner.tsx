/**
 * The banner: *"you are offline"* — and nothing else (TASKS.md §T177).
 *
 * **What the owner asked for, verbatim (2026-12-25):** *"yea, don't do offline mode, just have
 * warning say it's offline?"* So this component is a **warning**. There is no service worker, no
 * cache, no stored response and no queued write behind it: `connectivity.ts`'s header carries the
 * refusal and its two measured reasons (37 current-on-arrival endpoints, cross-origin images), so
 * the next reader does not propose offline mode again.
 *
 * **It is §T95/§T126's shape, not a new one.** A state the user must know about, on the page they
 * use, amber (`caution`, never rose — nothing is broken), `AlertTriangle`, a headline, a sentence,
 * and one live region so a screen reader hears the change. The words come from `describeOffline()`
 * and are pinned by `connectivity.test.ts`; this file only places them, so the banner and the rule
 * cannot disagree.
 *
 * **It is NOT dismissible, and that is a decision this card had to make.** The two banners it sits
 * beside *are* dismissible because each describes a standing condition a reload must not lose (a
 * silent channel, a price converted at a constant). Offline is different in one way that matters:
 * **it is not a choice and it ends by itself.** A reader who dismisses it and stays offline has
 * hidden the only thing on screen that explains why nothing is responding — the one place the app
 * would have told them. So there is no ✕, no dismissal prop, no stored flag: the banner is not an
 * interruption to be cleared, it is the explanation of the state the page is already in, and it
 * disappears when the browser says it is back (or when a request succeeds). A missing control is
 * the honest shape here; a persisted dismissal would be a way to make the app lie again.
 *
 * It also has **no action button**, unlike its siblings. Their fixes are one navigation away (open
 * Notifier, change currency); this one's fix is outside the app — the reader's connection, or the
 * server's — and a button that said "retry" would be the retry logic the card puts out of scope.
 */
import { AlertTriangle, WifiOff } from "lucide-react";
import type { ConnectivityState } from "../utils/connectivity";
import { describeOffline } from "../utils/connectivity";

export interface OfflineBannerProps {
  /** `navigator.onLine` as last reported, plus whether a request is caught failing. */
  state: ConnectivityState;
}

export function OfflineBanner({ state }: OfflineBannerProps) {
  // Show/hide AND the sentence are both the pure half's, so `App` and this component cannot
  // disagree about whether the banner should be on screen, or about what it says.
  const notice = describeOffline(state);
  if (!notice.visible) return null;

  return (
    <div
      id="offline-banner"
      role="status"
      aria-live="polite"
      className="mb-2 px-3 py-1.5 rounded-xl bg-amber-950/40 border border-amber-600/40 text-xs text-amber-200"
      data-cause={notice.cause ?? ""}
      data-on-line={String(state.onLine === true)}
    >
      <div className="flex items-start gap-2">
        {/* The glyph states the same fact as the sentence, never instead of it (§T33): a reader
            in greyscale, or with images off, still has the words below. */}
        {notice.cause === "browser-offline" ? (
          <WifiOff className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
        ) : (
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
        )}
        <div className="flex-1 min-w-0">
          <p id="offline-banner-headline" className="font-semibold text-amber-100">
            {notice.headline}
          </p>
          <p id="offline-banner-detail" className="mt-0.5 text-amber-200/90">
            {notice.detail}
          </p>
        </div>
      </div>
    </div>
  );
}