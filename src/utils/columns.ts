/**
 * Column-density limits for the feed views.
 *
 * The toolbar and the CSS grid both clamp against these, so a stale or hand-edited
 * localStorage value can never produce `repeat(NaN, ...)` or an absurd layout.
 * **§T156: the floor is 1 for both views.** The two lower bounds used to differ (2 for the full
 * card grid, 3 for the compact tiles), which meant a reader who wanted a single very large tile
 * could not ask for one at either view — the owner's words: *"about the columns: allow floor to
 * be 1 for all, set default 3 for phone."* Both bounds are now the same 1; the *defaults* stay
 * different per width (§T140's `defaultColumns()` below), so the phone still opens at 3 tiles and
 * a desktop at 6 — the floor only decides how far the stepper can go.
 */
import { readStorageValue } from "./storageMigration";

export const GRID_COLUMN_MIN = 1;
export const GRID_COLUMN_MAX = 18;

export const COMPACT_COLUMN_MIN = 1;
export const COMPACT_COLUMN_MAX = 18;

/**
 * The width below which the feed is being read on a **phone** (§T140).
 *
 * 640 is Tailwind's `sm` breakpoint, and it is used here for one purpose only: to pick
 * the number a browser with no stored preference *starts* from. It is not a CSS
 * breakpoint (`sm:grid-cols-3` would ignore the stored value altogether) and it never
 * clamps a choice the user made — see `renderedColumns()` below for why that clamp was
 * removed in §T46 and must not come back.
 */
export const PHONE_MAX_WIDTH = 640;

/** The phone defaults: 3 compact tiles / 2 full cards across a 375 px viewport (§T140). */
export const PHONE_COMPACT_COLUMNS = 3;
export const PHONE_GRID_COLUMNS = 2;

/** The desktop defaults — the two numbers App.tsx used to hardcode as its fallback. */
export const DESKTOP_COMPACT_COLUMNS = 6;
export const DESKTOP_GRID_COLUMNS = 4;

/**
 * The column count a browser with **no stored preference** starts from (§T140).
 *
 * The defect this answers: the fallback used to be the desktop number at every width, so
 * a fresh 375 px phone opened the feed at six compact tiles — `(375 − 12 − 50) / 6` = **52.2 px**
 * per tile, carrying a `whitespace-nowrap` **16 px** price (`ListingCompactCard.tsx:170`).
 * Six 52 px tiles is not a layout bug; it is a *default* that was written for a desktop and
 * then compiled into every visitor's first load.
 *
 * A named, pure function rather than a literal in `App.tsx`'s inline initialiser is the
 * §T138 lesson: a default that lives inside a component cannot be asserted, and both of that
 * card's defects shipped on a green gate for exactly that reason.
 *
 * **It only decides the starting point.** A stored value always wins (`readStoredColumns()`
 * is untouched), no mount write persists this number, and a phone rotating or a window being
 * resized does not re-apply it — `useState(() => …)` runs once, which is what keeps a choice
 * the user made intact. `at and above` `PHONE_MAX_WIDTH` is deliberate: exactly 640 is a
 * desktop, so the boundary is testable on one side each.
 */
export const defaultColumns = (kind: "compact" | "grid", viewportWidth: number): number =>
  viewportWidth < PHONE_MAX_WIDTH
    ? kind === "compact"
      ? PHONE_COMPACT_COLUMNS
      : PHONE_GRID_COLUMNS
    : kind === "compact"
      ? DESKTOP_COMPACT_COLUMNS
      : DESKTOP_GRID_COLUMNS;

/** Every integer column count in [min, max], for the density selector. */
export const columnRange = (min: number, max: number): number[] =>
  Array.from({ length: max - min + 1 }, (_, index) => min + index);

/** Clamp a user-supplied column count into [min, max]; NaN falls back to `min`. */
export const clampColumns = (value: number, min: number, max: number): number => {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.trunc(value)));
};

/** Read a persisted column count, falling back when unset or unparsable. */
export const readStoredColumns = (
  key: string,
  fallback: number,
  min: number,
  max: number
): number => {
  try {
    const parsed = Number.parseInt(readStorageValue(localStorage, key) ?? "", 10);
    return Number.isNaN(parsed) ? fallback : clampColumns(parsed, min, max);
  } catch {
    // Private-mode browsers can throw on localStorage access.
    return fallback;
  }
};

/**
 * How many columns the feed actually renders, given the stored count (§T46).
 *
 * The stored count is clamped into `[min, max]` by `clampColumns()` and is the
 * number the toolbar shows and the `-` / `+` buttons move. That number is what
 * the user asked for; it must be what the user sees.
 *
 * This used to *also* clamp to 1/2 below 640px and 3/4 below 1024px, on the
 * `sm`/`lg` Tailwind breakpoints. Those thresholds predicted the wrong thing:
 * the card grid is fluid (`repeat(N, minmax(0, 1fr))`), so it never overflows
 * the panel at any N — cards just get narrower — while the *control row* that
 * carries the `-` / `+` buttons stops fitting at roughly 1430px, not 1024px.
 * The result was the §T46 report: at a non-maximised window the `+` button
 * raised the stored count (and the typed field, and localStorage) while the
 * rendered grid stayed pinned at the cap, so the UI looked frozen. A narrower
 * viewport also never needed fewer columns to begin with.
 *
 * So the only clamp applied here is the *legitimate* one — the `[min, max]`
 * range from `columns.ts` — which keeps a hand-edited localStorage value from
 * producing `repeat(NaN, ...)`. `windowWidth` is taken (and ignored) so the
 * one call site can stay readable and so a future responsive rule has a seam;
 * the columns a user picks no longer depend on the viewport.
 */
export const renderedColumns = (
  stored: number,
  min: number,
  max: number,
  // Deliberately unused: see the note above. Kept so the call site states the
  // viewport it renders in and a viewport-dependent rule stays a one-line change.
  _windowWidth?: number
): number => clampColumns(stored, min, max);