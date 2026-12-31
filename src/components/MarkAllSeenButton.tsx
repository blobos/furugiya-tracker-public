/**
 * "Mark all as seen" — one component (TASKS.md §T71).
 *
 * The report: *"add mark all as seen to footer as well. And Mark all as seen should look
 * different than the other buttons."* The §T41 pager solved the same shape of problem the
 * same way: extract the control so there is one handler, one disabled state and one set of
 * words. §T157 removed the toolbar copy (the owner: *"move the 'mark all' to the rightmost
 * item in the same pill frame as the page chooser"*), so this is now rendered **once**, by
 * the bottom pager's `FooterSeenSlot` in `App.tsx`.
 *
 * Everything that is *wording* or *colour* lives in `utils/seenAction.ts` (pure, pinned by
 * `seenAction.test.ts` in `docker build --target check .`), because this repo's harness has
 * no DOM. This file only decides where the words go.
 */
import { CheckCheck, Undo2 } from "lucide-react";
import {
  SEEN_ACTION_CLASSES,
  seenActionDisabled,
  seenActionHint,
  seenActionLabel,
} from "../utils/seenAction";
// §T111: the Undo offer — its shape, its inverse and its wording all live in the pure module, so
// this component decides only *where* the control goes.
import {
  SEEN_UNDO_ID_SUFFIX,
  SEEN_UNDO_LABEL,
  seenUndoHint,
  seenUndoLine,
  type SeenUndoOffer,
} from "../utils/seenUndo";

export interface MarkAllSeenButtonProps {
  /**
   * DOM id. §T157: the single pager render passes `btn-mark-all-seen-footer` (the toolbar's
   * `btn-mark-all-seen` copy was removed with the toolbar action group).
   */
  id: string;
  /**
   * §T93 part 2: **how many listings this page is showing** — `App`'s
   * `filteredListings.length`, the same number the FilterBar receives. It is exactly the set
   * the handler writes, so it is what the label counts, and the label says "on this page".
   *
   * It was `unseenCount` = `listings.length - seenIds.length` (the loaded *window*), which is
   * the set the button did **not** write: that is the reported "Mark 100 seen" for a page of
   * 100 out of 600.
   */
  pageCount: number;
  /** `App.handleMarkAllSeen()` — the same function for both instances. */
  onMarkAllSeen: () => void;
  /**
   * §T111: what the press that just happened can be undone with, or `null` when nothing can.
   *
   * It is **not** a boolean and it is **not** derived here. `App` computes the offer from the set
   * the press actually changed (`undoOfferFor()` in `utils/seenUndo.ts`), which is the only place
   * that knows what "before" was. This component therefore cannot offer an undo of a write it
   * does not know the size of — the defect it would be is exactly §T93's: a control describing a
   * set it did not measure.
   */
  undo: SeenUndoOffer | null;
  /** §T111: `App` replays `unmarkItemViewed()` over `undo.keys` and restores the snapshot. */
  onUndo: () => void;
}

/**
 * The transient "Undo" the card asked for: *"there should be an undo mark listings."*
 *
 * Rendered **only** while an offer is live, which is why nothing here needs a `hidden` class: the
 * timer in `App.tsx` sets the offer to `null` after `SEEN_UNDO_MS` and this markup leaves the DOM.
 * It does not block anything — no dialog, no backdrop, no focus trap — so the pager, the grid and
 * the filters stay usable while it is on screen. The wrapper is `inline-flex` so it does not take
 * the row's width unless the row wraps.
 */
export function MarkAllSeenUndo({ id, undo, onUndo }: {
  id: string;
  undo: SeenUndoOffer | null;
  onUndo: () => void;
}) {
  if (!undo) return null;
  const count = undo.keys.length;
  return (
    <span id={`${id}${SEEN_UNDO_ID_SUFFIX}-slot`} className="inline-flex items-center gap-1">
      {/* What it would reverse, in the user's own short register — one phrase, not a sentence. */}
      <span className="text-[11px] text-slate-400">{seenUndoLine(count)}</span>
      <button
        type="button"
        id={`${id}${SEEN_UNDO_ID_SUFFIX}`}
        onClick={onUndo}
        className="px-2 py-1 rounded-md text-xs font-medium border border-slate-600/60 bg-transparent
          text-slate-200 hover:bg-slate-700/40 hover:border-slate-500 transition-colors
          flex items-center gap-1"
        /* Long on purpose: the visible word is "Undo", so the scope and the window live here
           and in the accessible name — the same split `seenActionLabel`/`seenActionHint` use. */
        title={seenUndoHint(count)}
        aria-label={seenUndoHint(count)}
      >
        <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
        <span>{SEEN_UNDO_LABEL}</span>
      </button>
    </span>
  );
}

export function MarkAllSeenButton({ id, pageCount, onMarkAllSeen, undo, onUndo }: MarkAllSeenButtonProps) {
  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        id={id}
        onClick={onMarkAllSeen}
        disabled={seenActionDisabled(pageCount)}
        /* §T71: amber outline (see `SEEN_ACTION_CLASSES`), deliberately not the neutral chip
           of the filters beside it and not the primary blue. */
        className={SEEN_ACTION_CLASSES}
        title={seenActionHint(pageCount)}
        /* The tooltip is the only place the scope is spelled out, so it must not be the only
           accessible description: screen readers get the same sentence. */
        aria-label={seenActionHint(pageCount)}
      >
        <CheckCheck className="w-3.5 h-3.5" aria-hidden="true" />
        <span>{seenActionLabel(pageCount)}</span>
      </button>
      {/* §T111: the inverse, right where the press happened, and gone after `SEEN_UNDO_MS`. */}
      <MarkAllSeenUndo id={id} undo={undo} onUndo={onUndo} />
    </span>
  );
}