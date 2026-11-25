/**
 * "Mark all as seen" — one component, rendered twice (TASKS.md §T71).
 *
 * The report: *"add mark all as seen to footer as well. And Mark all as seen should look
 * different than the other buttons."* The §T41 pager solved the same shape of problem the
 * same way: extract the control, render two instances from **one** props object, so there
 * is one handler, one disabled state and one set of words. Two copies of this markup would
 * drift on exactly the parts that matter — the scope in the label and the `disabled` rule.
 *
 * Everything that is *wording* or *colour* lives in `utils/seenAction.ts` (pure, pinned by
 * `seenAction.test.ts` in `docker build --target check .`), because this repo's harness has
 * no DOM. This file only decides where the words go.
 */
import { CheckCheck } from "lucide-react";
import {
  SEEN_ACTION_CLASSES,
  seenActionDisabled,
  seenActionHint,
  seenActionLabel,
} from "../utils/seenAction";

export interface MarkAllSeenButtonProps {
  /**
   * DOM id. Two elements cannot share one id, so the FilterBar instance keeps the
   * historical `btn-mark-all-seen` and the footer passes `btn-mark-all-seen-footer`.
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
}

export function MarkAllSeenButton({ id, pageCount, onMarkAllSeen }: MarkAllSeenButtonProps) {
  return (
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
  );
}