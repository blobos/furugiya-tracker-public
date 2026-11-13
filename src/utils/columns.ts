/**
 * Column-density limits for the feed views.
 *
 * The toolbar and the CSS grid both clamp against these, so a stale or hand-edited
 * localStorage value can never produce `repeat(NaN, ...)` or an absurd layout.
 * Grid and compact differ only in the lower bound: a full card needs more width
 * before its title/price stack stops wrapping than an image-only compact tile.
 */
export const GRID_COLUMN_MIN = 2;
export const GRID_COLUMN_MAX = 18;

export const COMPACT_COLUMN_MIN = 3;
export const COMPACT_COLUMN_MAX = 18;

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
    const parsed = Number.parseInt(localStorage.getItem(key) ?? "", 10);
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