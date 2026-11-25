/**
 * "Mark all as seen" — what it actually does, in one place (TASKS.md §T71).
 *
 * The report was *"add mark all as seen to footer as well. And Mark all as seen should look
 * different than the other buttons."* Both halves are about the same thing: the control is a
 * **bulk, irreversible** action sitting among the filter chips, and it looked like one of
 * them. This module owns the two facts that have to stay true wherever it is rendered — the
 * colour treatment and the wording — so the FilterBar instance and the footer instance cannot
 * drift (§T41's rule for the pager, applied to the stock of the same idea).
 *
 * **What the button really does, measured, not assumed.** `App.handleMarkAllSeen()` marks
 * every id in `filteredListings` — the rows the grid is showing **after every filter on
 * this page**. So the write is page-scoped and the label has to say so (§T93 part 2):
 *
 * - §T71's label counted `listings.length - seenIds.length` — the loaded **window** (up to
 *   2,000 rows) — while the write covered only what was on screen. The user report was
 *   *"after clicking Mark xxx Seen, it says Mark 100 seen or Mark 98 seen"*: a number that
 *   described nothing they could see, because it described a set the button never wrote.
 * - The count is now `filteredListings.length`, the same number the grid renders, and the
 *   words say **on this page**. Nothing in the label is a number the user cannot check.
 * - It never reaches a row `/api/listings` did not send (another page, another filter, the
 *   30-day window), so it is not a feed-wide action and the label does not imply one. A
 *   feed-scoped bulk write is a separate card (the §T93 card's option (b)): 72,000 rows
 *   deserve a confirmation step and a dry-run count first (§T56/§T62's precedent).
 *
 * A count of 0 is a disabled button rather than a hidden one — see `SEEN_ACTION_RULE`.
 *
 * Pure data in / data out, no DOM and no React, so `seenAction.test.ts` pins it with `tsx`
 * inside `docker build --target check .` — the same reason `soldState.ts` lives here.
 */

/**
 * The visual treatment, chosen from the existing palette (§T71 asks for one, and for the
 * reason). **Outlined amber, not a filled chip, and never the primary blue.**
 *
 * - The neighbouring filters (Hide Seen / Only Detailed / Price Drops / Sold) are neutral
 *   `#141824` chips that change background when pressed. This one stays `bg-transparent`
 *   and is drawn with an amber border — it reads as an action sitting *beside* the toggles,
 *   not as a toggle with a state.
 * - Amber is the palette's existing "heads-up" colour (`#brand-window-gap` already uses
 *   `amber-950/40` + `amber-600/40`), which matches an irreversible action without stealing
 *   the rose used for sold/danger rows or the emerald used for Price Drops.
 * - Blue (`bg-blue-600`) is the Browse action and `blue-500/20` is the header pill; using it
 *   here would make a bulk write look like the primary thing on the page.
 * - Colour is never the only signal: the label is a verb phrase with a count and the icon is
 *   a double-check, so the buttons differ in words as well as in hue.
 */
export const SEEN_ACTION_CLASSES =
  "px-2 py-1 rounded-md text-xs font-medium border border-amber-600/60 bg-transparent " +
  "text-amber-300 hover:bg-amber-500/10 hover:border-amber-500 hover:text-amber-200 " +
  "disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent " +
  "disabled:hover:border-amber-600/60 disabled:hover:text-amber-300 " +
  "flex items-center gap-1 transition-colors";

/** `id` of the FilterBar instance. The footer instance is `#btn-mark-all-seen-footer`. */
export const SEEN_ACTION_ID = "btn-mark-all-seen";

/** One sentence, one place. Says *how many* and *what that number is*, then the cost. */
export const SEEN_ACTION_RULE =
  "Every listing the grid is showing is marked seen at once. This cannot be undone " +
  "here — Clear Seen only forgets the whole history, it does not restore it.";

/**
 * The button's visible words (`§T93` part 2): **the count is the grid's rows, and the words
 * say so**. `count` is `filteredListings.length`.
 *
 * The report was *"after clicking Mark xxx Seen, it says Mark 100 seen or Mark 98 seen"* —
 * a number the user could not reconcile with anything, because the old label counted the
 * **loaded window** (`listings.length - seenIds.length`, up to 2,000 rows) while the write
 * covered the **filtered page actually on screen** (100 / 98). A label that names neither
 * scope, and a write that covers a third one, is a number that lies about scope.
 *
 * So the label reads `Mark 100 seen` *and* the words that make 100 true: **on this page**.
 * Option (a) of the §T93 card, chosen over a feed-scoped bulk write (72,000 rows) because a
 * bulk write deserves its own card with a confirmation step and a dry-run count (§T56/§T62's
 * precedent). The words are not decoration — they are the acceptance criterion: a count in
 * this label is only honest while it is qualified by the set it counts.
 */
export const seenActionLabel = (count: number): string => {
  const n = clampedCount(count);
  const rows = n === 1 ? "1 listing" : `${n.toLocaleString("en-US")} listings`;
  return `Mark ${rows} seen on this page`;
};

/**
 * The tooltip: the scope first (`this page`), then the irreversible warning. Worded for a
 * reader who has not read this file — it says which rows, how many, and what is untouched.
 */
export const seenActionHint = (count: number): string => {
  const n = clampedCount(count);
  if (n === 0) {
    return "This page has no unseen listings, so there is nothing to mark.";
  }
  const rows = n === 1 ? "the 1 listing on this page" : `all ${n.toLocaleString("en-US")} listings on this page`;
  return `${rows} will be marked seen. ${SEEN_ACTION_RULE} Listings on another page, behind another filter, or outside the current window are not touched.`;
};

/** A count that cannot print `-3` or `NaN`; shared by the label, the hint and `disabled`. */
const clampedCount = (count: number): number =>
  Math.max(0, Math.trunc(Number.isFinite(count) ? count : 0));

/**
 * Show-when rule. The original control was rendered only while `unseenCount > 0`, which is
 * why a footer copy would vanish exactly when the user had just used the FilterBar one —
 * a control that disappears on click reads as a malfunction. It is rendered whenever the
 * feed view is, and **disabled** at 0 with the hint above saying why.
 */
export const showsSeenAction = (): boolean => true;

/** Can it be pressed? Never on an empty count; nothing would change and nothing would say so. */
export const seenActionDisabled = (count: number): boolean =>
  !(Number.isFinite(count) && count > 0);

/**
 * The scope in one word, for the card and for anybody writing a label later: `"page"`.
 *
 * §T71 chose `"loaded"` because the write covered `filteredListings` — the loaded window
 * after every filter, which is not one page and is not "all listings" either. §T93 part 2
 * measured what the two numbers actually were and settled on option (a): the write stays
 * page-scoped (it marks the rows on screen, which is what the grid shows the user) and the
 * label now says so. A "loaded" label could not do that — 600 rows of a 2,000-row window is
 * a set with no name a reader can see. Kept as a constant so the words and the code are one
 * claim rather than two.
 */
export const SEEN_ACTION_SCOPE = "page" as const;