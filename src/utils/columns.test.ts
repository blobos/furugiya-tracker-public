/**
 * Offline assertions for the feed's column-density limits (TASKS.md §T46).
 *
 * Same shape as `interleave.test.ts` / `scanStatus.test.ts` — pure data in, pure data
 * out, no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/columns.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * The case that matters is the §T46 defect: `+` raised the *stored* column count while
 * the *rendered* count stayed pinned at a per-viewport cap, so the feed looked frozen at
 * a non-maximised window. `renderedColumns()` exists to make those two numbers the same
 * number, and the assertions below are what stops the second clamp coming back.
 */
import {
  COMPACT_COLUMN_MAX,
  COMPACT_COLUMN_MIN,
  GRID_COLUMN_MAX,
  GRID_COLUMN_MIN,
  clampColumns,
  columnRange,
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
equal("the grid range is 2..18", [GRID_COLUMN_MIN, GRID_COLUMN_MAX], [2, 18]);
equal("the compact range is 3..18", [COMPACT_COLUMN_MIN, COMPACT_COLUMN_MAX], [3, 18]);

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
    readStoredColumns("jdf_grid_columns", 4, GRID_COLUMN_MIN, GRID_COLUMN_MAX),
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
    readStoredColumns("jdf_grid_columns", 4, GRID_COLUMN_MIN, GRID_COLUMN_MAX),
    4
  );
  store["jdf_grid_columns"] = "7";
  equal(
    "readStoredColumns reads a stored value",
    readStoredColumns("jdf_grid_columns", 4, GRID_COLUMN_MIN, GRID_COLUMN_MAX),
    7
  );
  store["jdf_grid_columns"] = "99";
  equal(
    "readStoredColumns clamps a stored value above the range",
    readStoredColumns("jdf_grid_columns", 4, GRID_COLUMN_MIN, GRID_COLUMN_MAX),
    GRID_COLUMN_MAX
  );
  store["jdf_grid_columns"] = "not a number";
  equal(
    "readStoredColumns falls back on an unparsable value",
    readStoredColumns("jdf_grid_columns", 4, GRID_COLUMN_MIN, GRID_COLUMN_MAX),
    4
  );

  // A throwing localStorage (private mode in some browsers) must not crash the feed.
  g.localStorage = { getItem: () => { throw new Error("SecurityError"); } };
  equal(
    "readStoredColumns survives a throwing localStorage",
    readStoredColumns("jdf_grid_columns", 4, GRID_COLUMN_MIN, GRID_COLUMN_MAX),
    4
  );

  if (had) g.localStorage = previous;
  else delete g.localStorage;
}

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\ncolumns: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} columns assertion(s) failed`);
}

console.log(`columns: ${checks} checks passed`);
