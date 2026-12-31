/**
 * How many rows one feed page holds — and, above all, **which number a browser with no stored
 * preference starts from** (TASKS.md §T143).
 *
 * The owner's ask, verbatim (2026-12-14):
 *
 * > *"allow option for less listings 100, 200, 400. default being 600 for desktop, 200 for
 * > mobile."*
 *
 * Two things are being fixed, and they are one seam rather than two because both are decided in
 * `App.tsx`'s state initialisers at first load:
 *
 * 1. **the list of sizes** was `[600, 1200, 2000]` — three sizes, all large enough that a phone
 *    scrolls a long way down one page. `100 / 200 / 400` join it, so a reader who wants fewer rows
 *    at a time can say so.
 * 2. **the default** was `600` at *every* width, so a fresh 375 px phone asked `/api/listings` for
 *    six hundred rows it would never read in one go. `defaultPageSize()` answers per viewport:
 *    **200 below `PHONE_MAX_WIDTH`, 600 at and above it**.
 *
 * **The breakpoint is not new.** §T140 put `PHONE_MAX_WIDTH` in `utils/columns.ts` for exactly this
 * purpose — the number a browser with no stored preference *starts* from — so it is imported here
 * rather than spelled a second time. One constant, two readers.
 *
 * **`600` is still the desktop default and still an option**, because it is what most existing
 * browsers' `fi_feed_page_size` holds and what the pre-paging first paint was; a card that changed
 * what a stored `600` means would be moving a choice the user already made.
 *
 * **No backend change is needed.** `python_app/app.py` clamps rather than rejects —
 * `limit=max(1, min(int(limit), MAX_FEED_LIMIT))` with `MAX_FEED_LIMIT = 2000` — so 100, 200 and
 * 400 (and every legal value in between) are already served, and `MAX_FEED_PAGE_SIZE` below is the
 * one mirror of that limit on this side.
 *
 * **§T151 correction (2026-12-14).** The owner reported after the mobile pass merged that desktop
 * had lost `1200` and `2000`: *"desktop mode should still allow 1200, 2000 listings."* §T143's
 * ask — *"allow option for less listings 100, 200, 400"* — was an ADDITION to `[600, 1200, 2000]`,
 * not a replacement list. So the full set is `[100, 200, 400, 600, 1200, 2000]`, offered in full
 * at/above `PHONE_MAX_WIDTH`; below it a phone keeps the short list `[100, 200, 400, 600]`
 * (§T143's mobile intent stands). `defaultPageSize()` is unchanged.
 */
import { PHONE_MAX_WIDTH } from "./columns";

/**
 * The sizes the `N / page` menu offers, ascending.
 *
 * 600 is the desktop default and stays. §T151: `1200` and `2000` are offered again — in the
 * desktop set below; a phone (`viewportWidth < PHONE_MAX_WIDTH`) keeps the short list.
 */
import { readStorageValue } from "./storageMigration";

export const FEED_PAGE_SIZES = [100, 200, 400, 600, 1200, 2000] as const;

/** §T151: the phone's short list — §T143's four sizes, none of the restored desktop pair. */
export const PHONE_FEED_PAGE_SIZES = [100, 200, 400, 600] as const;

/** The phone default: fewer rows to walk on a 375 px screen (the owner's *"200 for mobile"*). */
export const PHONE_DEFAULT_PAGE_SIZE = 200;

/** The desktop default, unchanged: the pre-paging first paint, where the long tail fits. */
export const DESKTOP_DEFAULT_PAGE_SIZE = 600;

/** The API's own ceiling (`MAX_FEED_LIMIT` in `python_app/app.py`), mirrored for validation. */
export const MAX_FEED_PAGE_SIZE = 2000;

/**
 * The page size a browser with **no stored preference** starts from (§T143).
 *
 * A named, pure function rather than a literal in `App.tsx`'s inline initialiser is the §T138
 * lesson §T140 already paid for once: a default that lives inside a component cannot be asserted,
 * and that card's defects shipped on a green gate for exactly that reason.
 *
 * **It only decides the starting point.** A stored value always wins (`readStoredPageSize()`
 * returns it first and never clamps it to this number — §T46), nothing writes this number on
 * mount, and a phone rotating or a window being resized does not re-apply it: `useState(() => …)`
 * runs once, which is what keeps a choice the user made intact.
 *
 * `at and above` `PHONE_MAX_WIDTH` is deliberate: exactly 640 is a desktop, so the boundary is
 * testable one side at a time.
 */
export const defaultPageSize = (viewportWidth: number): number =>
  viewportWidth < PHONE_MAX_WIDTH ? PHONE_DEFAULT_PAGE_SIZE : DESKTOP_DEFAULT_PAGE_SIZE;

/**
 * Is this a page size the API will serve as asked?
 *
 * Whole numbers in `[1, MAX_FEED_PAGE_SIZE]` only. A fraction is refused rather than rounded
 * because `app.py` would `int()` it into a different number than the one stored, and `0` cannot be
 * divided by (`searchPagerLabel()` would print `Page 1 of 1` for it — a claim about the window that
 * is false).
 */
export const isLegalPageSize = (value: number): boolean =>
  Number.isInteger(value) && value >= 1 && value <= MAX_FEED_PAGE_SIZE;

/**
 * The options the `N / page` menu must render, given the value currently in state.
 *
 * A `<select>` whose `value` has no matching `<option>` displays its **first** option while the
 * state says something else — the browser is not lying about `value`, it simply has nothing to
 * show — and this app can reach that state honestly: `fi_feed_page_size` may still hold `1200` or
 * `2000` from before this card, and `FEED_PAGE_SIZES` no longer lists either.
 *
 * So a legal current value is spliced into the sorted list when it is not already there. That keeps
 * the "a stored value always wins" rule visible in the one control that shows which value is
 * winning (§T129: a control that looks like it says something it does not is a defect, not a
 * cosmetic detail).
 */
export const pageSizeOptions = (current: number, viewportWidth: number): number[] => {
  const base = viewportWidth < PHONE_MAX_WIDTH ? PHONE_FEED_PAGE_SIZES : FEED_PAGE_SIZES;
  const sizes: number[] = [...base];
  if (isLegalPageSize(current) && !sizes.includes(current)) {
    sizes.push(current);
    sizes.sort((a, b) => a - b);
  }
  return sizes;
};

/**
 * Read the persisted page size, falling back to **the viewport's** default (§T143, §T46).
 *
 * This replaces `App.tsx`'s `storedFeedPageSize()`, which returned one constant for every screen.
 * Two properties are load-bearing and both are asserted in `pageSize.test.ts`:
 *
 * - **a stored value always wins, at any width.** A stored `1200` on a 375 px viewport returns
 *   **1200**, not 200: this function decides a *default*, never a clamp. §T46 removed a
 *   per-viewport clamp from the column count for the same reason — a control whose handler raises
 *   a number the screen then ignores looks frozen.
 * - **an unusable value falls back to the viewport's default**, never to a hardcoded number, so the
 *   phone/desktop split holds for a cleared cache and a corrupt key alike.
 *
 * `Number("")` is `0`, `Number("abc")` is `NaN`, `Number("600.5")` is `600.5` and `Number("1e9")` is
 * a billion — none is a legal page size, so all fall through. `parseInt()` would have read
 * `"600.5"` as `600`, silently accepting a value this app never wrote.
 */
export const readStoredPageSize = (key: string, viewportWidth: number): number => {
  try {
    const saved = Number(readStorageValue(localStorage, key) ?? "");
    return isLegalPageSize(saved) ? saved : defaultPageSize(viewportWidth);
  } catch {
    // Private-mode browsers can throw on localStorage access.
    return defaultPageSize(viewportWidth);
  }
};