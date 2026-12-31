/**
 * The feed banner: "saved listings are no longer on the store" (TASKS.md §T183).
 *
 * **The owner's report, verbatim (2026-12-26):** *"My saved lists keeps disappearing, I'm not
 * sure if it's cuz rebuild or if it's cuz it's in device cache. It should be in server so
 * accessible/synced."* The watchlist was already server-side (§T82) and a rebuild keeps the
 * named `tracker_data` volume — so neither hypothesis was the cause. The **auto-removal rule**
 * was: a saved listing absent from `WATCHLIST_REMOVAL_MISSES` consecutive re-checks (default 2,
 * `python_app/watchlist.py`) gets `is_active = 0`, `GET /api/watchlist` stopped returning it, and
 * nothing on screen ever said so. Measured on the live database before this card: **48 rows, 40
 * of them `is_active = 0`, every one with `missed_checks = 2`**.
 *
 * This is the sentence that was missing, and the two buttons that make it actionable. Every
 * word, label and id comes from `utils/watchlist.ts` (pinned by `watchlist.test.ts`); this file
 * only places them — the §T95/§T126/§T177 split, so the banner and the rule cannot disagree.
 *
 * Four properties, all the card's:
 *
 * 1. **Amber, never rose** — the §T95/§T126/§T177/§T179 `caution` surface and `AlertTriangle`.
 *    Nothing is broken and nothing was deleted; two facts are being stated at once.
 * 2. **One `role="status"` live region**, so a screen reader hears it.
 * 3. **It lists the items** (title + last known price) so the owner can confirm what went and
 *    re-save, rather than being told a number they cannot act on.
 * 4. **NOT dismissible, and that is deliberate.** The banners it sits beside are dismissible
 *    because each describes a standing condition the reader must be able to clear from view. A
 *    removed save is **news about the user's own list** and the only place in the app that says
 *    so; dismissing it would hide the explanation the card exists to give, and the fix is one
 *    press away (re-save) or a deliberate Forget. It disappears by itself when the list is
 *    dealt with, not by a ✕.
 *
 * **Where it mounts:** inside the feed branch, above the toolbar, beside the other feed banners
 * — the watchlist is rendered in the feed's Saved view and the star lives on the cards, so this
 * is the one surface both are on. It is **not** a new page.
 */
import { AlertTriangle, RotateCcw, Trash2 } from "lucide-react";
import type { WatchlistPayload } from "../utils/watchlist";
import {
  WATCHLIST_REMOVED_BANNER_ID,
  WATCHLIST_REMOVED_DETAIL_ID,
  WATCHLIST_REMOVED_FORGET_HINT,
  WATCHLIST_REMOVED_FORGET_ID,
  WATCHLIST_REMOVED_FORGET_LABEL,
  WATCHLIST_REMOVED_RESAVE_HINT,
  WATCHLIST_REMOVED_RESAVE_ID,
  WATCHLIST_REMOVED_RESAVE_LABEL,
  describeRemovedItem,
  describeRemovedWatchlist,
} from "../utils/watchlist";

export interface WatchlistRemovedBannerProps {
  /** The server's last `GET /api/watchlist` answer; `null` until it answers. */
  payload: WatchlistPayload | null;
  /** The removal rule's threshold as the SAME payload reported it (never hardcoded here). */
  removalMisses?: number | null;
  /** Re-activate every removed save (`POST /api/watchlist/{item_key}`, one per key). */
  onResave: () => void;
  /** Delete every removed save for good (`DELETE /api/watchlist/{item_key}`, one per key). */
  onForget: () => void;
  /** A write is in flight, so both buttons are disabled and say why. */
  busy: boolean;
}

export function WatchlistRemovedBanner({
  payload,
  removalMisses,
  onResave,
  onForget,
  busy,
}: WatchlistRemovedBannerProps) {
  // Show/hide AND the sentence are both the pure half's, so `App` and this component cannot
  // disagree about whether the banner is on screen, or about what it says.
  const notice = describeRemovedWatchlist(payload, removalMisses ?? null);
  if (!notice.visible) return null;

  return (
    <div
      id={WATCHLIST_REMOVED_BANNER_ID}
      role="status"
      aria-live="polite"
      className="mb-2 px-3 py-1.5 rounded-xl bg-amber-950/40 border border-amber-600/40 text-xs text-amber-200"
      data-removed-count={String(notice.count ?? 0)}
    >
      <div className="flex items-start gap-2">
        {/* The glyph states the same fact as the sentence, never instead of it (§T33). */}
        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="flex-1 min-w-0">
          <p id="watchlist-removed-banner-headline" className="font-semibold text-amber-100">
            {notice.headline}
          </p>
          <p id={WATCHLIST_REMOVED_DETAIL_ID} className="mt-0.5 text-amber-200/90">
            {notice.detail}
          </p>
          {/* The items themselves, so the reader can confirm what went. */}
          {notice.removed.length > 0 && (
            <ul id="watchlist-removed-banner-items" className="mt-1.5 space-y-0.5">
              {notice.removed.map((entry) => (
                <li
                  key={entry.itemKey}
                  data-item-key={entry.itemKey}
                  className="flex items-start gap-1.5"
                >
                  <span aria-hidden="true">•</span>
                  <span>{describeRemovedItem(entry)}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              id={WATCHLIST_REMOVED_RESAVE_ID}
              onClick={onResave}
              disabled={busy}
              title={WATCHLIST_REMOVED_RESAVE_HINT}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-amber-500/60 text-amber-100 hover:bg-amber-500/10 font-medium disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {WATCHLIST_REMOVED_RESAVE_LABEL(notice.count ?? 0)}
              <RotateCcw className="w-3 h-3" aria-hidden="true" />
            </button>
            <button
              type="button"
              id={WATCHLIST_REMOVED_FORGET_ID}
              onClick={onForget}
              disabled={busy}
              title={WATCHLIST_REMOVED_FORGET_HINT}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-amber-500/30 text-amber-200/90 hover:bg-amber-500/10 font-medium disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {WATCHLIST_REMOVED_FORGET_LABEL}
              <Trash2 className="w-3 h-3" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}