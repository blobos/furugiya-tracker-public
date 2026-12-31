/**
 * Undoing a "Mark all seen" press — the inverse, and why it is not "Clear Seen" (TASKS.md §T111).
 *
 * The user's ask: *"there should be an undo mark listings."* Before this card `seenActionHint()`
 * said **"This cannot be undone"** out loud, and that sentence was load-bearing: the write was
 * irreversible from the UI even though the backend had always supported the inverse.
 *
 * **What the inverse is NOT.** `DELETE /api/items/viewed` (`clearViewedItems()`) clears the whole
 * `viewed_items` table. Using it here would unmark every flag the user ever set, on every page,
 * including rows this press never touched — so one mis-click on "Mark all" would silently destroy
 * a month of reading history. That is a data loss the user never asked for, and it is the same
 * *class* of defect §T93 measured: a control whose words and whose write describe different sets.
 * The inverse is therefore the per-item route §T96 already added,
 * `POST /api/items/{item_key}/unview`, replayed over exactly the keys this press wrote.
 *
 * **And it is not every key in the request either.** `seenToMarkFromPage()` deliberately keeps
 * already-seen rows in the bulk write (re-sending them is a free `INSERT OR IGNORE`), so the
 * request's key list is *not* the set the press changed. Unmarking those would be a smaller
 * version of the same mistake: they were seen *before* the press, and undoing a press must not
 * un-see something the user marked earlier. So an offer carries `keys` = written **minus** the
 * set as it stood before the press (`undoOfferFor()`), and nothing else.
 *
 * Pure data in / data out, no DOM and no React, so `seenUndo.test.ts` pins it with `tsx` inside
 * `docker build --target check .` — the same reason `seenState.ts` and `seenAction.ts` live here.
 * The timer that makes the window bounded lives in `App.tsx`; `seenUndoExpired()` states the rule
 * that timer implements, so "bounded in time" is a pinned fact rather than a comment.
 */

/**
 * How long the Undo affordance stays on screen after a press: **8 seconds**.
 *
 * The number is a judgement, and it is written down once so the sentences that quote it
 * (`seenActionHint()` in `seenAction.ts`, `seenUndoHint()` below) cannot drift from the timer:
 * long enough to notice and reach for the mouse after a mis-click, short enough to be gone before
 * the next deliberate action. It is **not** a confirmation dialog — nothing is blocked, nothing
 * has to be dismissed, and the pager and the grid stay usable throughout.
 */
export const SEEN_UNDO_MS = 8000;

/** The same window in whole seconds, for the sentences. Derived, never re-typed. */
export const SEEN_UNDO_SECONDS = SEEN_UNDO_MS / 1000;

/** The control's visible words. One word: the user called the existing label "too verbose". */
export const SEEN_UNDO_LABEL = "Undo";

/** The id suffix: `btn-mark-all-seen` + `-undo` = `btn-mark-all-seen-undo`. */
export const SEEN_UNDO_ID_SUFFIX = "-undo";

/**
 * What an Undo offer is: the exact keys to put back, plus the set those keys are restored into.
 *
 * `keys` is the inverse to send. `snapshot` is the **whole seen set as it was immediately before
 * the press**, kept because the write is optimistic: the render already shows the keys as seen,
 * so "put it back" cannot be computed from the current state alone. It is the *previous* set, not
 * a second source of truth — the server's answer after the undo replay replaces it
 * (`withSeenSet()`), which is the §T22 rule this whole area follows.
 */
export interface SeenUndoOffer {
  /** The `item_key`s this press newly marked — the precise inverse, and nothing else. */
  keys: string[];
  /** The seen set immediately before the press, so the render can be restored without a server. */
  snapshot: string[];
}

/**
 * The offer for a press, or `null` when there is nothing to undo.
 *
 * `before` is the seen set the press started from (`App`'s `seenIds`), `written` is the key list
 * the press sent (`seenToMarkFromPage()`'s answer). The difference is the set the press actually
 * changed. An empty difference — every row on the page was already seen — means the press wrote
 * **nothing**, so offering "Undo" would be offering to reverse a no-op: it returns `null` and the
 * affordance never appears. That is the same honesty rule as the disabled-at-0 button: a control
 * is not rendered when it would do nothing.
 */
export function undoOfferFor(
  before: Iterable<string>,
  written: Iterable<string>
): SeenUndoOffer | null {
  const seen = new Set<string>();
  for (const key of before) {
    const trimmed = typeof key === "string" ? key.trim() : "";
    if (trimmed) seen.add(trimmed);
  }
  const snapshot = [...seen];
  const keys: string[] = [];
  const added = new Set<string>();
  for (const raw of written) {
    const key = typeof raw === "string" ? raw.trim() : "";
    if (!key || seen.has(key) || added.has(key)) continue;
    added.add(key);
    keys.push(key);
  }
  return keys.length ? { keys, snapshot } : null;
}

/**
 * The set after an Undo press, applied locally so the screen flips in the same frame.
 *
 * The keys go back into the set they came out of — the snapshot, not "the current set minus the
 * keys". The difference only shows when something changed the set in between (another browser
 * marking a row seen, a re-read landing): restoring from the snapshot cannot *lose* a flag the
 * user never touched, which subtracting from the current set can. A refused undo returns
 * `previous` unchanged, because inventing a rollback the server rejected would be a lie the next
 * read corrects anyway (§T22's rule).
 */
export function withUndoneSeen(
  previous: string[],
  answer: { offer: SeenUndoOffer | null; ok: boolean }
): string[] {
  if (!answer.ok || !answer.offer) return previous;
  return [...answer.offer.snapshot];
}

/**
 * Has the window closed? `startedAt` is when the offer appeared, `now` the clock reading.
 *
 * The component's `setTimeout` implements this; the predicate exists so the rule is a tested fact
 * rather than a number in a `useEffect`. A clock that goes backwards (a suspended laptop) reads
 * as "not expired", which keeps the affordance reachable instead of deleting it early.
 */
export function seenUndoExpired(startedAt: number, now: number): boolean {
  if (!Number.isFinite(startedAt) || !Number.isFinite(now)) return true;
  return now - startedAt >= SEEN_UNDO_MS;
}

/**
 * The Undo control's tooltip and accessible name. **Long on purpose**: the label is one word, so
 * this is where the scope lives now — how many keys, which page, and the fact that the inverse is
 * precise. A tooltip is not visible clutter (it is not rendered until asked for), which is what
 * lets the visible words be short without becoming untrue.
 */
export function seenUndoHint(keys: number): string {
  const n = Math.max(0, Math.trunc(Number.isFinite(keys) ? keys : 0));
  const rows = n === 1 ? "1 listing" : `${n.toLocaleString("en-US")} listings`;
  return (
    `Put back the ${rows} this page just marked seen — and only those. Flags you set earlier, ` +
    `and listings on another page, keep their state. Available for ${SEEN_UNDO_SECONDS} seconds.`
  );
}

/**
 * The short line the affordance renders beside the button, so the reader knows what "Undo" would
 * reverse. One phrase, not a sentence: the visible text is the part the user called verbose.
 */
export function seenUndoLine(keys: number): string {
  const n = Math.max(0, Math.trunc(Number.isFinite(keys) ? keys : 0));
  return `Marked ${n.toLocaleString("en-US")} seen`;
}