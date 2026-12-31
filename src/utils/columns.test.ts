/**
 * Offline assertions for the feed's column-density limits (TASKS.md §T46, §T140).
 *
 * Same shape as `interleave.test.ts` / `scanStatus.test.ts` — pure data in, pure data
 * out, no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/columns.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * The case that matters for §T46 is the defect: `+` raised the *stored* column count while
 * the *rendered* count stayed pinned at a per-viewport cap, so the feed looked frozen at
 * a non-maximised window. `renderedColumns()` exists to make those two numbers the same
 * number, and the assertions below are what stops the second clamp coming back.
 *
 * §T140 adds the other half, and it is the opposite direction: a browser with **no** stored
 * preference used to start from a desktop number at every width, so a 375 px phone opened the
 * feed at six compact tiles — 52.2 px each, carrying a 16 px price. `defaultColumns()` is the
 * named fallback, and the assertions pin (a) the phone/desktop boundary, (b) that a stored
 * value still wins at the phone width specifically, and (c) — by reading `App.tsx`'s source,
 * since this image has no DOM — that both initialisers go through it, that no literal
 * fallback survives, that `renderedColumns()` still has no viewport clamp, and that nothing
 * writes the chosen default on mount.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  COMPACT_COLUMN_MAX,
  COMPACT_COLUMN_MIN,
  DESKTOP_COMPACT_COLUMNS,
  DESKTOP_GRID_COLUMNS,
  GRID_COLUMN_MAX,
  GRID_COLUMN_MIN,
  PHONE_COMPACT_COLUMNS,
  PHONE_GRID_COLUMNS,
  PHONE_MAX_WIDTH,
  clampColumns,
  columnRange,
  defaultColumns,
  readStoredColumns,
  renderedColumns,
} from "./columns";

let checks = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail = "") => {
  checks += 1;
  if (!condition) failures.push(`${label}${detail ? ` -- ${detail}` : ""}`);
};

const equal = (label: string, actual: unknown, expected: unknown) => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  check(label, a === e, `expected ${e}, got ${a}`);
};

// ---------------------------------------------------------------------------
// The §T46 regression: the stored count is the rendered count, at every width.
// ---------------------------------------------------------------------------

/**
 * The widths the card was measured at, plus both sides of the old cap boundaries
 * (640 and 1024) so a clamp cannot hide behind an untested breakpoint.
 */
const WIDTHS = [375, 480, 639, 640, 641, 768, 1023, 1024, 1025, 1280, 1440, 1600];

for (const width of WIDTHS) {
  for (let stored = GRID_COLUMN_MIN; stored <= GRID_COLUMN_MAX; stored += 1) {
    equal(
      `grid: ${stored} stored renders ${stored} at ${width}px`,
      renderedColumns(stored, GRID_COLUMN_MIN, GRID_COLUMN_MAX, width),
      stored
    );
  }
  for (let stored = COMPACT_COLUMN_MIN; stored <= COMPACT_COLUMN_MAX; stored += 1) {
    equal(
      `compact: ${stored} stored renders ${stored} at ${width}px`,
      renderedColumns(stored, COMPACT_COLUMN_MIN, COMPACT_COLUMN_MAX, width),
      stored
    );
  }
}

// The specific pair the report quoted, stated as its own assertion so a regression
// fails with the numbers in the message rather than in a loop counter. At 375x600 the
// stored count went 4 -> 9 while the rendered grid stayed at 1 column.
equal(
  "§T46: 375px with 9 stored grid columns renders 9, not the old cap of 1",
  renderedColumns(9, GRID_COLUMN_MIN, GRID_COLUMN_MAX, 375),
  9
);
equal(
  "§T46: 768px with 9 stored grid columns renders 9, not the old cap of 3",
  renderedColumns(9, GRID_COLUMN_MIN, GRID_COLUMN_MAX, 768),
  9
);
equal(
  "§T46: 768px with 9 stored compact columns renders 9, not the old cap of 4",
  renderedColumns(9, COMPACT_COLUMN_MIN, COMPACT_COLUMN_MAX, 768),
  9
);

// A step is visible: `+` then `-` returns to where it started, and every step in
// between is a distinct rendered count — this is "the control is not frozen".
{
  let previous = renderedColumns(4, GRID_COLUMN_MIN, GRID_COLUMN_MAX, 375);
  for (const stored of [5, 6, 7, 8, 9, 8, 7, 6, 5, 4]) {
    const rendered = renderedColumns(stored, GRID_COLUMN_MIN, GRID_COLUMN_MAX, 375);
    equal(`375px: stored ${stored} renders ${stored}`, rendered, stored);
    check(
      `375px: stored ${stored} is a visible change from the previous step`,
      stored === 4 || rendered !== previous,
      `rendered stayed ${rendered}`
    );
    previous = rendered;
  }
}

// The legitimate clamp still applies: `renderedColumns` is not "return the input".
equal(
  "below the range clamps up to the grid min",
  renderedColumns(0, GRID_COLUMN_MIN, GRID_COLUMN_MAX, 1440),
  GRID_COLUMN_MIN
);
equal(
  "above the range clamps down to the grid max",
  renderedColumns(99, GRID_COLUMN_MIN, GRID_COLUMN_MAX, 1440),
  GRID_COLUMN_MAX
);
equal(
  "NaN falls back to the min, so the grid never gets `repeat(NaN, ...)`",
  renderedColumns(Number.NaN, GRID_COLUMN_MIN, GRID_COLUMN_MAX, 1440),
  GRID_COLUMN_MIN
);
equal(
  "a fractional count is truncated",
  renderedColumns(6.9, GRID_COLUMN_MIN, GRID_COLUMN_MAX, 1440),
  6
);
equal(
  "compact has its own lower bound",
  renderedColumns(1, COMPACT_COLUMN_MIN, COMPACT_COLUMN_MAX, 1440),
  COMPACT_COLUMN_MIN
);
equal(
  "the viewport argument is optional",
  renderedColumns(7, GRID_COLUMN_MIN, GRID_COLUMN_MAX),
  7
);


// ---------------------------------------------------------------------------
// The pre-existing helpers keep their contracts (§T21, and §T46's call sites).
// ---------------------------------------------------------------------------

equal("columnRange(2, 5) is the inclusive integer range", columnRange(2, 5), [2, 3, 4, 5]);
equal("columnRange is one entry for a one-wide range", columnRange(3, 3), [3]);
/**
 * §T156: the floor is 1 for BOTH views — the owner, 2026-12-21: *"about the columns: allow floor
 * be 1 for all, set default 3 for phone."* The two ranges used to start at 2 (grid) and 3
 * (compact); both now start at 1, and the DEFAULTS are untouched (the next block pins them).
 */
equal("§T156 the grid range is 1..18", [GRID_COLUMN_MIN, GRID_COLUMN_MAX], [1, 18]);
equal("§T156 the compact range is 1..18", [COMPACT_COLUMN_MIN, COMPACT_COLUMN_MAX], [1, 18]);
equal(
  "§T156 a single column is reachable in both views (floor 1, not 2 or 3)",
  [clampColumns(0, GRID_COLUMN_MIN, GRID_COLUMN_MAX), clampColumns(0, COMPACT_COLUMN_MIN, COMPACT_COLUMN_MAX)],
  [1, 1]
);
equal(
  "§T156 the phone default is still 3 compact tiles and the desktop default still 6",
  [defaultColumns("compact", 375), defaultColumns("compact", 1280)],
  [3, 6]
);

equal("clampColumns keeps an in-range value", clampColumns(9, 2, 18), 9);
equal("clampColumns clamps a low value", clampColumns(0, 2, 18), 2);
equal("clampColumns clamps a high value", clampColumns(99, 2, 18), 18);
equal("clampColumns truncates", clampColumns(5.7, 2, 18), 5);
equal("clampColumns maps NaN to the min", clampColumns(Number.NaN, 2, 18), 2);
// `Infinity` is not finite either, so it takes the same fallback as NaN — the guard is
// `Number.isFinite`, not a range comparison. This is the pre-existing §T21 behaviour.
equal("clampColumns maps Infinity to the min", clampColumns(Infinity, 2, 18), 2);
equal("clampColumns maps -Infinity to the min", clampColumns(-Infinity, 2, 18), 2);

// `readStoredColumns` needs a localStorage. Node has none and this suite has no DOM
// harness by design, so the parse path and the failure path are covered with a
// throwaway stub that is put back afterwards.
{
  const g = globalThis as { localStorage?: unknown };
  const had = "localStorage" in g;
  const previous = g.localStorage;

  // No localStorage at all (the private-mode browser case): fall back, never throw.
  delete g.localStorage;
  equal(
    "readStoredColumns falls back when localStorage is missing",
    readStoredColumns("fi_grid_columns", 4, GRID_COLUMN_MIN, GRID_COLUMN_MAX),
    4
  );

  const store: Record<string, string> = {};
  g.localStorage = {
    getItem: (k: string) => (k in store ? store[k] : null),
    setItem: (k: string, v: string) => { store[k] = v; },
    removeItem: (k: string) => { delete store[k]; },
  };
  equal(
    "readStoredColumns falls back when the key is unset",
    readStoredColumns("fi_grid_columns", 4, GRID_COLUMN_MIN, GRID_COLUMN_MAX),
    4
  );
  store["fi_grid_columns"] = "7";
  equal(
    "readStoredColumns reads a stored value",
    readStoredColumns("fi_grid_columns", 4, GRID_COLUMN_MIN, GRID_COLUMN_MAX),
    7
  );
  store["fi_grid_columns"] = "99";
  equal(
    "readStoredColumns clamps a stored value above the range",
    readStoredColumns("fi_grid_columns", 4, GRID_COLUMN_MIN, GRID_COLUMN_MAX),
    GRID_COLUMN_MAX
  );
  store["fi_grid_columns"] = "not a number";
  equal(
    "readStoredColumns falls back on an unparsable value",
    readStoredColumns("fi_grid_columns", 4, GRID_COLUMN_MIN, GRID_COLUMN_MAX),
    4
  );

  // A throwing localStorage (private mode in some browsers) must not crash the feed.
  g.localStorage = { getItem: () => { throw new Error("SecurityError"); } };
  equal(
    "readStoredColumns survives a throwing localStorage",
    readStoredColumns("fi_grid_columns", 4, GRID_COLUMN_MIN, GRID_COLUMN_MAX),
    4
  );

  if (had) g.localStorage = previous;
  else delete g.localStorage;
}

// ---------------------------------------------------------------------------
// §T140 -- DEFAULT COLUMNS: the phone/desktop fallback, and its boundary
// ---------------------------------------------------------------------------

/**
 * The defect, in one line each: the fallback was a desktop number at every width, so a fresh
 * 375 px phone opened at 6 compact tiles of `(375 − 12 − 50) / 6` = 52.2 px under a 16 px
 * `whitespace-nowrap` price, and 4 full cards of `(375 − 12 − 48) / 4` = 78.75 px.
 */
equal("T140 the phone breakpoint is the documented 640", PHONE_MAX_WIDTH, 640);
equal("T140 a phone starts at 3 compact columns", PHONE_COMPACT_COLUMNS, 3);
equal("T140 a phone starts at 2 grid columns", PHONE_GRID_COLUMNS, 2);
equal("T140 a desktop starts at the old compact fallback, 6", DESKTOP_COMPACT_COLUMNS, 6);
equal("T140 a desktop starts at the old grid fallback, 4", DESKTOP_GRID_COLUMNS, 4);

// The four readings the card names, plus both sides of the boundary stated separately so a
// regression fails with the width in the message rather than in a loop counter.
equal("T140 defaultColumns(compact, 375) is 3", defaultColumns("compact", 375), 3);
equal("T140 defaultColumns(compact, 639) is 3", defaultColumns("compact", 639), 3);
equal("T140 defaultColumns(compact, 640) is 6 -- exactly 640 is a desktop", defaultColumns("compact", 640), 6);
equal("T140 defaultColumns(compact, 1280) is 6", defaultColumns("compact", 1280), 6);
equal("T140 defaultColumns(grid, 375) is 2", defaultColumns("grid", 375), 2);
equal("T140 defaultColumns(grid, 639) is 2", defaultColumns("grid", 639), 2);
equal("T140 defaultColumns(grid, 640) is 4 -- exactly 640 is a desktop", defaultColumns("grid", 640), 4);
equal("T140 defaultColumns(grid, 1280) is 4", defaultColumns("grid", 1280), 4);

// Every width on the phone side reads the phone number and every width on the desktop side the
// desktop one -- the two ranges are exhaustive and disjoint, so no width has an undefined fallback.
for (const width of [0, 1, 320, 360, 375, 393, 414, 480, 540, 600, 639]) {
  equal(`T140 compact at ${width}px is a phone`, defaultColumns("compact", width), PHONE_COMPACT_COLUMNS);
  equal(`T140 grid at ${width}px is a phone`, defaultColumns("grid", width), PHONE_GRID_COLUMNS);
}
for (const width of [640, 641, 768, 1024, 1280, 1440, 1920, 3840]) {
  equal(`T140 compact at ${width}px is a desktop`, defaultColumns("compact", width), DESKTOP_COMPACT_COLUMNS);
  equal(`T140 grid at ${width}px is a desktop`, defaultColumns("grid", width), DESKTOP_GRID_COLUMNS);
}

// The defaults are inside the ranges `readStoredColumns()` and the toolbar clamp against, so a
// fallback can never be a value the `-` / `+` buttons cannot then move away from.
check(
  "T140 every default is inside its own [min, max] range",
  defaultColumns("compact", 375) >= COMPACT_COLUMN_MIN &&
    defaultColumns("compact", 375) <= COMPACT_COLUMN_MAX &&
    defaultColumns("compact", 1280) >= COMPACT_COLUMN_MIN &&
    defaultColumns("compact", 1280) <= COMPACT_COLUMN_MAX &&
    defaultColumns("grid", 375) >= GRID_COLUMN_MIN &&
    defaultColumns("grid", 375) <= GRID_COLUMN_MAX &&
    defaultColumns("grid", 1280) >= GRID_COLUMN_MIN &&
    defaultColumns("grid", 1280) <= GRID_COLUMN_MAX,
  "a default falls outside the range the toolbar clamps against"
);

// `defaultColumns` is a *decision*, not a clamp, and a `useState` initialiser relies on it
// giving the same answer twice.
equal(
  "T140 defaultColumns is pure -- same input, same answer",
  defaultColumns("compact", 375),
  defaultColumns("compact", 375)
);

// ---------------------------------------------------------------------------
// §T140 -- A STORED VALUE STILL WINS, on the phone width specifically (§T46 guard)
// ---------------------------------------------------------------------------

/**
 * This is the half that must NOT change. §T46 removed the viewport clamp because it made `+`
 * look dead; a card that fixes a *default* is one edit away from reintroducing it as a clamp,
 * so the stored-`9`-at-375 case is asserted here at the phone width rather than only at 1440.
 * A phone user who presses `+` up to 9 must see 9 tiles, however narrow they end up.
 */
{
  const g = globalThis as { localStorage?: unknown };
  const previous = g.localStorage;
  const store: Record<string, string> = {};
  g.localStorage = {
    getItem: (k: string) => (k in store ? store[k] : null),
    setItem: (k: string, v: string) => { store[k] = v; },
  };

  store["fi_compact_columns"] = "9";
  equal(
    "T140 a stored 9 compact at 375px still returns 9 -- §T46 is not reopened",
    readStoredColumns("fi_compact_columns", defaultColumns("compact", 375), COMPACT_COLUMN_MIN, COMPACT_COLUMN_MAX),
    9
  );
  store["fi_grid_columns"] = "9";
  equal(
    "T140 a stored 9 grid at 375px still returns 9 -- §T46 is not reopened",
    readStoredColumns("fi_grid_columns", defaultColumns("grid", 375), GRID_COLUMN_MIN, GRID_COLUMN_MAX),
    9
  );
  equal(
    "T140 and that stored 9 is what the grid renders, at 375px",
    renderedColumns(9, GRID_COLUMN_MIN, GRID_COLUMN_MAX, 375),
    9
  );

  // The fallback is only consulted when the key is absent, and then it is the width's number.
  delete store["fi_compact_columns"];
  equal(
    "T140 with no stored key at 375px the fallback is the phone default",
    readStoredColumns("fi_compact_columns", defaultColumns("compact", 375), COMPACT_COLUMN_MIN, COMPACT_COLUMN_MAX),
    PHONE_COMPACT_COLUMNS
  );
  delete store["fi_grid_columns"];
  equal(
    "T140 with no stored key at 1280px the fallback is the desktop default",
    readStoredColumns("fi_grid_columns", defaultColumns("grid", 1280), GRID_COLUMN_MIN, GRID_COLUMN_MAX),
    DESKTOP_GRID_COLUMNS
  );

  g.localStorage = previous;
}

// ---------------------------------------------------------------------------
// §T140 -- THE SOURCE READ (§T128's technique: the check image has no DOM)
// ---------------------------------------------------------------------------

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Comments are stripped before every source assertion, as `feedDefaults.test.ts` does: the card
 * quotes the initialiser it replaced, and `App.tsx`'s own §T140 note names `setItem`, so a raw
 * substring search would fail on the explanation rather than on the code. Newlines are
 * preserved so a reported line still points at the real one.
 */
const stripComments = (source: string): string => {
  const blank = (text: string): string => text.replace(/[^\n]/g, "");
  return source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, blank)
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/^[ \t]*\/\/.*$/gm, "");
};

const app = stripComments(readFileSync(resolve(here, "..", "App.tsx"), "utf8"));

check("T140 App.tsx was read", app.length > 1000, "App.tsx missing");

// Both initialisers pass a `defaultColumns(` call, and each passes its own kind.
check(
  'T140 the compact initialiser passes defaultColumns("compact", …)',
  app.indexOf('defaultColumns("compact", currentViewportWidth())') >= 0,
  'App.tsx does not pass defaultColumns("compact", currentViewportWidth())'
);
check(
  'T140 the grid initialiser passes defaultColumns("grid", …)',
  app.indexOf('defaultColumns("grid", currentViewportWidth())') >= 0,
  'App.tsx does not pass defaultColumns("grid", currentViewportWidth())'
);

/** No literal `6` / `4` fallback survives: neither initialiser may spell one by hand. */
check(
  "T140 no bare numeric fallback survives in either initialiser",
  !/readStoredColumns\(\s*"fi_(grid|compact)_columns"\s*,\s*\d/.test(app),
  "an initialiser still spells a literal fallback -- pass defaultColumns() instead"
);
equal(
  "T140 there are exactly two readStoredColumns() call sites",
  (app.match(/readStoredColumns\(/g) ?? []).length,
  2
);

// `renderedColumns()` still starts from the *stored* count, and no per-viewport clamp is back.
check(
  "T140 the rendered counts still start from the stored values",
  /renderedColumns\(\s*compactColumns\s*,/.test(app) &&
    /renderedColumns\(\s*gridColumns\s*,/.test(app),
  "a rendered count no longer starts from the stored value"
);
check(
  "T140 no viewport clamp survives in the effective-column expressions",
  !/Math\.min\(\s*(compactColumns|gridColumns|effectiveCompactCols|effectiveGridCols)\s*,\s*\d/.test(app),
  "a per-viewport Math.min() is back -- that is the §T46 defect"
);

// No mount write: the two column `setItem` calls live inside the two change handlers, so the
// fallback this card chose is never persisted. `-` / `+` stays the only thing that writes.
{
  const handlerStart = app.indexOf("const handleGridColumnsChange");
  // The end anchor is code, not the `// Responsive column limits` comment: the source read
  // strips comments, so a comment cannot delimit anything here.
  const handlerEnd = app.indexOf("const [windowWidth");
  check(
    "T140 both column handlers were found",
    handlerStart >= 0 && handlerEnd > handlerStart,
    "the two change handlers are not where the source read expects them"
  );
  equal(
    "T140 both column writes live inside the two change handlers",
    (app.slice(handlerStart, handlerEnd).match(/localStorage\.setItem\("fi_(grid|compact)_columns"/g) ?? []).length,
    2
  );
  equal(
    "T140 there are exactly two column writes in the whole file",
    (app.match(/localStorage\.setItem\("fi_(grid|compact)_columns"/g) ?? []).length,
    2
  );
  check(
    "T140 no column write happens inside a useState initialiser",
    !/useState<number>\(\(\)\s*=>\s*\{[\s\S]{0,400}?setItem/.test(app),
    "a column count is written where `useState` initialises -- the default must not be persisted"
  );
}

// The helper exists, reads `window.innerWidth` once, and is guarded for a window-less first pass.
check(
  "T140 currentViewportWidth() guards for a window-less first pass",
  /const currentViewportWidth = \(\): number =>\s*\n?\s*typeof window === "undefined"/.test(app),
  "currentViewportWidth() is missing or unguarded"
);
check(
  "T140 currentViewportWidth() reads window.innerWidth",
  /const currentViewportWidth = \(\): number =>[\s\S]{0,200}window\.innerWidth/.test(app),
  "currentViewportWidth() does not read window.innerWidth"
);

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\ncolumns: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} columns assertion(s) failed`);
}

console.log(`columns: ${checks} checks passed`);
