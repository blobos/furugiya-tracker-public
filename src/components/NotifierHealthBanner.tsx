/**
 * The feed banner: "Notifications are switched on but cannot send" (TASKS.md §T95).
 *
 * The user report was *"i just noticed that the webhook was missing so notifications didn't
 * work... i reentered it so that's why it's working"* — a channel switched ON with an empty
 * credential, silent for days, with nothing on screen saying so. This is the on-screen
 * saying so. Every word comes from `utils/notifierHealth.ts` (pinned by
 * `notifierHealth.test.ts` in the `check` gate); this file only places it.
 *
 * Three properties the component must keep, all of them the card's:
 *
 * 1. **It names the channel and the missing field.** A general "check your settings" is the
 *    banner the user learns to dismiss (the §T57 lesson), so each line reads
 *    *"Discord notifications are ON but no Webhook URL is set, so nothing will be sent."*
 * 2. **It is dismissible for the session and returns on reload.** The dismissal is passed in
 *    and handled by `App` as component state — **nothing is persisted**, by design: an
 *    enabled channel with no credential is a standing condition, not a toast.
 * 3. **It is a caution, not an error.** Amber (the palette's heads-up colour, `#brand-window-gap`
 *    uses it), never rose: nothing is broken, something is *off*, and the fix is a link away.
 */
import { AlertTriangle, ArrowRight, X } from "lucide-react";
import type { NotifierHealthReading } from "../utils/notifierHealth";
import { BANNER_DETAIL, BANNER_HEADLINE, bannerLineFor } from "../utils/notifierHealth";

export interface NotifierHealthBannerProps {
  /** `readNotifierHealth(payload)` — the enabled-and-unconfigured channels only. */
  reading: NotifierHealthReading;
  /** `App`'s session dismissal (component state, never persisted). */
  dismissed: boolean;
  /** Dismiss for this session (returns on reload). */
  onDismiss: () => void;
  /** Open the Notifier view — the page where the credential is set. */
  onOpenNotifier: () => void;
}

export function NotifierHealthBanner({
  reading,
  dismissed,
  onDismiss,
  onOpenNotifier,
}: NotifierHealthBannerProps) {
  // The show/hide rule is the pure half's (`bannerVisible`), so `App` and this component
  // cannot disagree about whether the banner should be on screen.
  if (!reading.reported || reading.count === 0 || dismissed) return null;

  return (
    <div
      id="notifier-health-banner"
      role="status"
      aria-live="polite"
      className="mb-4 px-3 py-2.5 rounded-xl bg-amber-950/40 border border-amber-600/40 text-xs text-amber-200"
    >
      <div className="flex items-start gap-2">
        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="flex-1 min-w-0">
          <p id="notifier-health-banner-headline" className="font-semibold text-amber-100">
            {BANNER_HEADLINE}
          </p>
          <p className="mt-0.5 text-amber-200/90">{BANNER_DETAIL}</p>
          <ul className="mt-1.5 space-y-0.5">
            {reading.channels.map((entry, index) => (
              <li key={entry.channel} data-channel={entry.channel} className="flex items-start gap-1.5">
                <span aria-hidden="true">•</span>
                {/* The sentence names the channel and the field; the test pins its words. */}
                <span>{bannerLineFor(entry, index, reading.count)}</span>
              </li>
            ))}
          </ul>
          <button
            type="button"
            id="btn-notifier-health-open"
            onClick={onOpenNotifier}
            className="mt-2 inline-flex items-center gap-1 px-2 py-1 rounded-md border border-amber-500/60 text-amber-100 hover:bg-amber-500/10 font-medium"
          >
            Open Notifier
            <ArrowRight className="w-3 h-3" aria-hidden="true" />
          </button>
        </div>
        <button
          type="button"
          id="btn-dismiss-notifier-health"
          onClick={onDismiss}
          className="p-1 rounded text-amber-300/80 hover:text-amber-100 hover:bg-amber-500/10 shrink-0"
          /* Says what dismissing means: it comes back, because the channel stays off. */
          title="Dismiss for this session — it returns on reload until the credential is saved"
          aria-label="Dismiss the notifications warning for this session"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}