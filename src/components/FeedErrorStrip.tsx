/**
 * The strip: *"this page of listings did not load, and here is the one button"* (TASKS.md §T179).
 *
 * **What it is for.** §T177's banner says *why* the page is not responding and deliberately does not
 * say *what* failed. Three shapes of failure were still silent (a thrown fetch, a non-2xx answer, a
 * request that never answered — measured on `main` @ `4dc6898`; all three are in `feedError.ts`'s
 * header), so a reader could not tell a slow page from a dead one. This strip names the failed
 * request and offers **one manual retry** — and still **no offline capability**: no cache, no queue,
 * no automatic retry, no "sync when back online".
 *
 * **It is §T95/§T126/§T177's shape, not a new one.** A state the reader must know about, amber
 * (`caution`, never rose — nothing is broken, one page did not load), `AlertTriangle`, a headline, a
 * sentence, one `role="status"` `aria-live="polite"` region, and a way to act on it. Every word,
 * label and id comes from `feedError.ts` (pinned by `feedError.test.ts`); this file only places
 * them, so the strip and the rule cannot disagree.
 *
 * **DECISION 1 — it IS dismissible, and §T177's argument is what decides it.** §T177 is not
 * dismissible because offline is a *standing condition that is not a choice* and ends by itself: a
 * dismissed copy would hide the only explanation on screen. A **failed request is the opposite kind
 * of thing** — it is an event, it is over the moment a retry succeeds, and nothing about it needs to
 * stay on screen for a reader who has understood it. That is §T95/§T126's case (a standing
 * condition, dismissible for the session, back on reload), and it fits here for the same reason.
 * The trap the card names — *a dismissed strip must not hide a NEW failure* — is answered in the
 * **pure half**, not here: the dismissal is recorded against one monotonic `attempt`, so the next
 * failure always shows again. A boolean would have hidden every later failure in the session.
 *
 * **DECISION 2 — it mounts on the feed only, below §T177's banner and above the toolbar.** It names
 * `/api/listings` and the page being turned, so it is a statement about *this feed*, unlike §T177's
 * statement about *the app*. It sits above the toolbar because it explains why the toolbar's
 * page-size select is greyed (`pageSizeLoading={feedLoading}`) — a reader looking at a dead control
 * finds the sentence in the row above it, not below the fold. It sits below §T177 because when
 * connectivity already explains the failure **this strip is not rendered at all**
 * (`describeFeedFailure()`'s deference rule, pinned by the suite): one failure is never two
 * sentences, and when both could speak, §T177's sentence is the one the reader sees first.
 */
import { AlertTriangle, RefreshCw, X } from "lucide-react";
import type { ConnectivityState } from "../utils/connectivity";
import type { FeedErrorState } from "../utils/feedError";
import {
  FEED_DISMISS_ID,
  FEED_DISMISS_LABEL,
  FEED_DISMISS_TITLE,
  FEED_RETRYING_LABEL,
  FEED_RETRY_ID,
  FEED_STRIP_DETAIL_ID,
  FEED_STRIP_ID,
  describeFeedFailure,
} from "../utils/feedError";

export interface FeedErrorStripProps {
  /** The failure, its monotonic attempt, and the attempt the reader dismissed. */
  state: FeedErrorState;
  /** §T177's state, read only: when it already explains the failure this strip says nothing. */
  connectivity: ConnectivityState;
  /** One manual retry — the SAME `syncListingsFromBackend(…)` the page turn calls. */
  onRetry: () => void;
  /** Dismiss THIS attempt for the session (a later failure shows again). */
  onDismiss: () => void;
  /** A request is already in flight, so the button is disabled and says why. */
  retrying: boolean;
}

export function FeedErrorStrip({ state, connectivity, onRetry, onDismiss, retrying }: FeedErrorStripProps) {
  // Show/hide AND the sentence are both the pure half's, so `App` and this component cannot
  // disagree about whether the strip is on screen, or about what it says.
  const notice = describeFeedFailure(state, connectivity);
  if (!notice.visible) return null;

  return (
    <div
      id={FEED_STRIP_ID}
      role="status"
      aria-live="polite"
      className="mb-2 px-3 py-1.5 rounded-xl bg-amber-950/40 border border-amber-600/40 text-xs text-amber-200"
      data-cause={notice.cause ?? ""}
    >
      <div className="flex items-start gap-2">
        {/* The glyph states the same fact as the sentence, never instead of it (§T33). */}
        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="flex-1 min-w-0">
          <p id="feed-error-strip-headline" className="font-semibold text-amber-100">
            {notice.headline}
          </p>
          <p id={FEED_STRIP_DETAIL_ID} className="mt-0.5 text-amber-200/90">
            {notice.detail}
          </p>
          <button
            type="button"
            id={FEED_RETRY_ID}
            onClick={onRetry}
            disabled={retrying}
            className="mt-2 inline-flex items-center gap-1 px-2 py-1 rounded-md border border-amber-500/60 text-amber-100 hover:bg-amber-500/10 font-medium disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {/* A request is already in flight: the label and the disabled state say so together,
                so a greyed button is never the ONLY thing on screen (§T33/§T129). The idle label is
                the module's, so this file holds no sentence of its own. */}
            {retrying ? FEED_RETRYING_LABEL : notice.retryLabel}
            <RefreshCw className={`w-3 h-3 ${retrying ? "animate-spin" : ""}`} aria-hidden="true" />
          </button>
        </div>
        <button
          type="button"
          id={FEED_DISMISS_ID}
          onClick={onDismiss}
          className="p-1 rounded text-amber-300/80 hover:text-amber-100 hover:bg-amber-500/10 shrink-0"
          /* Says what dismissing means: it comes back, because a later failure is a new attempt. */
          title={FEED_DISMISS_TITLE}
          aria-label={FEED_DISMISS_LABEL}
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}