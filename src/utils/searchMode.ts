/**
 * The feed search slot's **three states** (§T174), as one pure machine.
 *
 * ## Why this exists, in the owner's words (verbatim, 2026-12-23)
 *
 * > "for both mobile and compact, if there's space, make the search expand and take up the remaining
 * > space between it and all listings. and after clicking away regardless if anything as been
 * > searched, don't have it overlay anymore. only overlay when it is active for typing."
 *
 * §T171 left the slot with TWO answers derived from ONE boolean — `searchOpen = searchExpanded ||
 * term !== ''` — and floated the box whenever that was true. So "a box holding a term that I have
 * clicked away from" was the same state as "a box I am typing in", and the owner could only have one
 * of them. The two questions the slot actually has to answer are:
 *
 *   1. **is the field mounted?** (a collapsed magnifier is not; anything with a term must be — §T81's
 *      *a hidden filter that still filters is not allowed*), and
 *   2. **does it float over the row, or sit in it?**
 *
 * This module names the three states that answer both, and NOTHING else in the app is allowed to
 * derive them from a boolean pair again:
 *
 * | state | mounted | floating | rendered as | first paint |
 * | --- | --- | --- | --- | --- |
 * | `collapsed` | no | no | `#btn-search-expand`, the magnifier, in the row | **below `PHONE_MAX_WIDTH`** (§T180) |
 * | `typing` | yes | **yes** | the field, over the row (`PHONE_SEARCH_OVERLAY_CLASSES`) | |
 * | `open` | yes | no | the field **in the row**, `flex-1 min-w-0`, filling the space up to the brand/sort group | **at/above `PHONE_MAX_WIDTH`** — `initialSearchMode()` |
 *
 * ## The rules, each one an assertion in `searchMode.test.ts`
 *
 * - A press on the magnifier, or focus landing in the field, is `typing` — that is what overlays.
 * - **Ceasing to be the typing target demotes `typing` to `open`, never back to floating, and the
 *   term is not consulted**: *"after clicking away regardless if anything as been searched, don't
 *   have it overlay anymore"* (2026-12-23) and *"it's not taking up the space when nothing was typed
 *   in it"* (2026-12-25). An empty settled box is a box waiting for input, so it keeps the space.
 * - `open` is **stable**: only a fresh focus (`focus`, or `expand`) puts it back over the row, so
 *   clicking away twice cannot make the box flicker over its neighbours again.
 * - `clear` (the `Clear` button) settles the box into the row from ANY state. It must not be
 *   modelled as "empty, therefore typing" — that is the state that stranded an overlay with nothing
 *   in it and made the first press after a clear land on a box that had moved.
 * - `collapse` (the ✕ handle, or Escape on an empty box) is the ONE explicit way back to the
 *   magnifier, so the empty row can be given back deliberately and never by accident.
 * - `normalizeSearchMode` is the same rule applied to whatever state is current, and it is
 *   idempotent, so the component derives its render state from `(state, term)` on every render
 *   instead of trusting that every handler kept them in step. It keeps `open` while `open` (empty or
 *   not) and is also where §T81 is enforced: **a term can never leave the slot collapsed**.
 */
import { PHONE_MAX_WIDTH } from "./columns";

/** The three states, in the order they are visited: closed → being typed in → settled. */
export const SEARCH_MODES = ["collapsed", "typing", "open"] as const;

export type SearchMode = (typeof SEARCH_MODES)[number];

/**
 * **What the slot is on its first paint — and it depends on the width** (§T180).
 *
 * The owner, 2026-12-26: *"in mobile mode on my phone the search overlaps with the brand selection.
 * in this case it should just become a button with the same behavior of overlay when active."*
 *
 * §T174 made `open` the first paint at **both** widths (his earlier ask: *"I want to it be expanded
 * even when never clicked to fill up the gap"*) and it did not consider that the phone's row cannot
 * hold both the field and the brand select: `PHONE_SEARCH_ROW_CLASSES` is one `flex-row` of ~360 px
 * with the brand group in it, so a field mounted `flex-1` at 375 paints over the select. So:
 *
 * - **below `PHONE_MAX_WIDTH`** — `collapsed`: the row shows the 40 px magnifier
 *   (`#btn-search-expand`), and a press is `typing` — the overlay the owner asked for — exactly as
 *   the `collapsed` state already behaved. No new state, no new markup.
 * - **at/above `PHONE_MAX_WIDTH`** — `open`: §T174's behaviour is **unchanged**, the field mounts in
 *   the row, `flex-1`, filling the gap.
 *
 * The breakpoint is `PHONE_MAX_WIDTH` from `utils/columns.ts` — the ONE breakpoint this repo has
 * (§T140/§T143/§T167) — imported rather than spelled, so the two cannot drift and a new `640` literal
 * cannot grow here.
 *
 * It deliberately does NOT start in `typing` at any width: that state floats the field and focuses
 * it, and a page load must not steal focus or paint over the row it is about to settle into.
 *
 * A named, pure function rather than a literal inside the component's `useState` initialiser is
 * §T138's lesson (a default that lives inside a component cannot be asserted), and it takes the
 * viewport as an argument rather than reading `window.innerWidth` so the one consumer can pass the
 * live prop it already has (`FilterBar`'s `pageSizeViewportWidth`) and a resize is followed.
 */
export const initialSearchMode = (viewportWidth: number): SearchMode =>
  viewportWidth < PHONE_MAX_WIDTH ? "collapsed" : "open";

/**
 * Everything that can move the slot. Modelled as events rather than setters so the transitions are a
 * table a suite can walk — a `setSearchMode(true)` at a call site is how the third state would be
 * lost again.
 */
export type SearchSlotEvent =
  | { kind: "expand" }
  | { kind: "focus" }
  /** The `Clear` button removed the term — the box settles into the row rather than floating. */
  | { kind: "clear" }
  | { kind: "collapse" }
  | { kind: "blur"; term: string; insideSlot: boolean };

/** A term means `trim() !== ''` everywhere — whitespace is not a search (§T156's spelling). */
export const hasSearchTerm = (term: string): boolean => term.trim() !== "";

/** Is the real field mounted? `collapsed` is the only state without it. */
export const searchSlotMounted = (mode: SearchMode): boolean => mode !== "collapsed";

/**
 * Does the slot paint OVER the row? Only while it is the active typing target — the owner's
 * *"only overlay when it is active for typing"*.
 */
export const searchSlotOverlays = (mode: SearchMode): boolean => mode === "typing";

/**
 * Is the slot a member of the row rather than a layer over it? Only `open`: the settled box grows
 * into the gap between the row's start and the brand/sort group.
 */
export const searchSlotInFlow = (mode: SearchMode): boolean => mode === "open";

/**
 * The state the slot should DISPLAY, given the state it is in and the term it holds. Applies the
 * invariants the handlers cannot be trusted to keep on their own:
 *
 * - `typing` is kept as-is: focus is the one thing that decides to float, and only the field's own
 *   `onFocus`/`onBlur` can end it.
 * - `open` is kept as-is **whether or not it holds a term** (§T174 follow-up, the owner: *"it's not
 *   taking up the space when nothing was typed in it"*). The settled box is part of the row; an empty
 *   one is a box waiting for input, not a reason to shrink back to a magnifier.
 * - `collapsed` is kept for an empty slot, and a term forces it back to `open` (§T81 — a term can
 *   never leave the slot collapsed).
 *
 * Idempotent: `normalize(normalize(m, t), t) === normalize(m, t)`.
 */
export const normalizeSearchMode = (mode: SearchMode, term: string): SearchMode => {
  if (mode === "typing") return "typing";
  if (mode === "collapsed") return hasSearchTerm(term) ? "open" : "collapsed";
  return "open";
};

/**
 * One transition. See the table in the header; `searchMode.test.ts` walks every pair, including the
 * owner's own path (press → typing, click away → open, click away again → open).
 */
export const nextSearchMode = (mode: SearchMode, event: SearchSlotEvent): SearchMode => {
  switch (event.kind) {
    case "expand":
      // The press on the magnifier: mount the field and make it the typing target. The press path
      // focuses it in an effect, so `focus` arrives too and must agree.
      return "typing";
    case "focus":
      return "typing";
    case "clear":
      // The Clear button removed the term. The box SETTLES: an empty floating box with the pointer
      // elsewhere is not a typing target, and leaving it `typing` would strand an overlay with
      // nothing in it (the owner's *"click clear when not active … doesn't clear it"*).
      return "open";
    case "collapse":
      // The ✕ handle or Escape on an empty box: the one explicit way back to the magnifier. It only
      // exists on an empty box, and `normalizeSearchMode` re-opens the slot from the term on the next
      // render anyway, so a stray dispatch cannot hide a live term.
      return "collapsed";
    case "blur":
      // A press on a control INSIDE the slot (Clear, ✕) is not the user leaving the search.
      if (event.insideSlot) return mode;
      // Focus has left, so the slot is no longer the typing target: it settles into the row. The
      // TERM IS NOT CONSULTED — the owner's *"after clicking away regardless if anything as been
      // searched, don't have it overlay anymore"* — which is also what keeps the row filled when
      // nothing was typed.
      return "open";
    default:
      return mode;
  }
};