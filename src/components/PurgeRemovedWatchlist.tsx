/**
 * The burger menu's purge row: *"a button in burger for purge removed listings from saved"*
 * (TASKS.md §T183, owner 2026-12-26).
 *
 * **What it is for.** A saved listing the rescan could not find twice is marked removed
 * (`watchlist.is_active = 0`) and is now **kept for 90 days** so the user can still see it and
 * re-save it. After that window it is eligible to be purged — this is that button, the one
 * manual DELETE for the saved list.
 *
 * **The owner's own limit (2026-12-27): "only for non saved items".** The purge predicate is
 * `is_active = 0` AND past the retention window, so an **active save can never be reached** by
 * it, and it never touches `listings`. That promise is in the sentence under the button, in
 * `describePurgeRemoved()` — pinned by `watchlist.test.ts` — not only in this comment.
 *
 * **It asks first.** The first press is a dry run (`?dry_run=true`, §T56/§T62's
 * confirm-before-destroy precedent) and shows the count it *would* delete; the second press is
 * the DELETE. The count comes from the server (`describePurgeRemoved`), and an unknown count is
 * stated rather than drawn as `0` (§T59/§T68).
 *
 * Every word and id comes from `utils/watchlist.ts` (§T126 split); this file only places them.
 */
import { AlertTriangle, Trash2 } from "lucide-react";
import {
  WATCHLIST_PURGE_CONFIRM_ID,
  WATCHLIST_PURGE_CONFIRM_LABEL,
  WATCHLIST_PURGE_ID,
  WATCHLIST_PURGE_LABEL,
  describePurgeConfirm,
  describePurgeRemoved,
} from "../utils/watchlist";

export interface PurgeRemovedWatchlistProps {
  /** How many removed saves are past the retention window; `null` until the server says. */
  purgeable: number | null;
  /** How long a removed save is kept (`WATCHLIST_REMOVED_RETENTION_DAYS`, 90). */
  retentionDays: number | null;
  /** The first press: ask for the dry-run count and show the confirmation. */
  onAsk: () => void;
  /** The second press: run the purge. */
  onConfirm: () => void;
  /** A request is in flight (either the dry run or the purge), so both buttons are disabled. */
  busy: boolean;
  /** True once the dry run has answered — the confirmation sentence is on screen. */
  confirming: boolean;
  /** What the last purge did, in one sentence. `''` before the first one. */
  outcome: string;
}

export function PurgeRemovedWatchlist({
  purgeable,
  retentionDays,
  onAsk,
  onConfirm,
  busy,
  confirming,
  outcome,
}: PurgeRemovedWatchlistProps) {
  const nothingToPurge = purgeable !== null && purgeable <= 0;

  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        id={WATCHLIST_PURGE_ID}
        onClick={onAsk}
        disabled={busy || nothingToPurge}
        title={describePurgeRemoved(purgeable, retentionDays)}
        className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-left text-xs font-medium text-slate-200 hover:bg-[#1b2130] disabled:opacity-50 disabled:cursor-not-allowed"
      >
        <Trash2 className="w-3.5 h-3.5 shrink-0 text-rose-300" aria-hidden="true" />
        <span className="flex-1 min-w-0 truncate">{WATCHLIST_PURGE_LABEL}</span>
      </button>
      {/* The sentence that says what it would remove — and that an active save is never touched. */}
      <p id="purge-removed-watchlist-detail" className="px-3 text-[11px] leading-relaxed text-slate-400">
        {describePurgeRemoved(purgeable, retentionDays)}
      </p>
      {confirming && (
        <div
          id="purge-removed-watchlist-confirm"
          role="status"
          aria-live="polite"
          className="mx-2 px-2 py-1.5 rounded-lg bg-rose-950/40 border border-rose-600/40 text-[11px] text-rose-200 flex flex-col gap-1.5"
        >
          <span className="flex items-start gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{describePurgeConfirm(purgeable)}</span>
          </span>
          <button
            type="button"
            id={WATCHLIST_PURGE_CONFIRM_ID}
            onClick={onConfirm}
            disabled={busy}
            className="self-start px-2 py-1 rounded-md bg-rose-700 hover:bg-rose-600 text-white text-[11px] font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {WATCHLIST_PURGE_CONFIRM_LABEL}
          </button>
        </div>
      )}
      {outcome && (
        <p id="purge-removed-watchlist-outcome" role="status" aria-live="polite" className="px-3 text-[11px] text-slate-300">
          {outcome}
        </p>
      )}
    </div>
  );
}