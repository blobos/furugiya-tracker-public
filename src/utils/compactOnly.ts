/**
 * On a phone the feed has **one** view, and the toolbar says so instead of pretending otherwise
 * (TASKS.md §T143).
 *
 * The owner's ask, verbatim (2026-12-14):
 *
 * > *"for mobile only allow compact mode."*
 *
 * Measured on `feat/mobile-pass` @ `a1200eb`: `viewMode` was `useState<ViewMode>("compact")` at
 * `src/App.tsx:1655` and the three mode buttons in `FilterBar` (`:808,818,828` at the time) were
 * **always enabled** at every width. So a thumb on a 375 px screen could press `Grid` and get full
 * cards with an English title and action buttons in a ~170 px column, or press `List` and get a row
 * whose own measured width is 1224 px (§T128) squeezed into 375. Both are pressable states the
 * device cannot render well — the thing the owner is asking to remove.
 *
 * **The breakpoint is `PHONE_MAX_WIDTH` from `utils/columns.ts`**, the same one §T140 used for the
 * density default and the same one this card uses for the page-size default. A second breakpoint
 * would be a second thing to keep in agreement, and they would drift.
 *
 * **This pins the view rather than hiding the buttons.** A control that disappears without a word
 * looks like a bug; a control that looks live and does nothing is worse — it is the §T129 defect
 * class, rebuilt. So the two buttons stay on the row, are `disabled`, and carry a `title` that
 * says which view is the only one and at what width the others come back.
 */
import { PHONE_MAX_WIDTH } from "./columns";
import type { ViewMode } from "../types";

/** Is this viewport narrow enough that compact is the only feed view? */
export const isCompactOnlyViewport = (viewportWidth: number): boolean =>
  viewportWidth < PHONE_MAX_WIDTH;

/**
 * The view the feed actually renders, given the choice in state and the current width.
 *
 * `viewMode` is deliberately **not persisted** (`grep -rn 'fi_view_mode' src/` → 0 hits), so on a
 * phone it is always the `"compact"` initialiser and this function is an identity. It exists for
 * the two cases where it is not:
 *
 * 1. a phone that was rotated into landscape and back — the width moves, the state does not, and a
 *    `"grid"` chosen at 900 px must not survive a return to 375 px;
 * 2. a viewport that shrinks below the boundary while the feed is open (a resized window, a
 *    phone's split-screen). The pinned view has to follow the width, not the other way round.
 *
 * And if a view mode is ever persisted, a stored `"grid"` reaches the screen through this one
 * function — which is where the phone's rule already lives. The state is left **untouched**:
 * returning to a desktop width restores whatever the user chose, so nothing about their choice is
 * destroyed by a phone having looked at it.
 */
export const effectiveViewMode = (viewMode: ViewMode, viewportWidth: number): ViewMode =>
  isCompactOnlyViewport(viewportWidth) ? "compact" : viewMode;

/**
 * What a disabled `Grid` / `List` button says, and the whole of why it is disabled.
 *
 * It has to be readable as a sentence on a phone (a `title` is a long-press on touch, which is
 * exactly the affordance a disabled control can still offer) and it must not blame the user or the
 * feed. The width is interpolated from `PHONE_MAX_WIDTH` rather than typed in, so the sentence and
 * the rule cannot disagree.
 */
export const COMPACT_ONLY_TITLE = `Compact is the only view on a phone — the grid and list views need a screen at least ${PHONE_MAX_WIDTH} px wide.`;