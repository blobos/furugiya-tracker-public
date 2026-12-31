/**
 * Offline assertions for the feed window's honesty (TASKS.md §T59).
 *
 * Same shape as `soldState.test.ts` / `fxFreshness.test.ts` — pure data in, pure data out, no
 * DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/feedWindowAge.test.ts
 *
 * **What this pins, and why it is a card at all.** The `Last 30 days` / `All time` toggle is a
 * real filter: measured on a copy of the live table with 5,867 rows backdated to 2026-09-01,
 * `?days=30` answered **46,356** and `?days=all` answered **52,223**. But the live table on
 * 2026-11-12 spanned **13 days**, so both modes answered **52,223** and the label on the
 * button — *"Showing rows first seen in the last 30 days"* — claimed a 30-day window the data
 * could not fill. A user clicking between two identical views reasonably concluded the button
 * was broken. Nothing about the filter changed here; the **words** did.
 *
 * **The failing-first proof.** Every `describeWindowCollapse` / `describeWindowTooltip` /
 * `windowAgeLabel` expectation below reads a value the parent commit never computed: on
 * `main` the tooltip was a two-branch ternary with no access to the data age
 * (`App.tsx`, `title={allTime ? "Showing the full retained window …" : "Showing rows first
 * seen in the last 30 days"}`), so there was no function to call and no sentence to produce.
 * The last block reimplements the parent's expression verbatim and shows it returning the
 * same string for the 13-day table and the 60-day one — which is the defect, stated.
 */
import {
  WINDOW_TOGGLE_DAYS,
  describeWindowCollapse,
  describeWindowDelta,
  describeWindowTooltip,
  formatCount,
  formatDays,
  retentionShorterThanWindow,
  retainedSpanDays,
  windowAgeLabel,
  windowAgePhrase,
  windowRowDelta,
  windowToggleLabel,
  windowToggleTitle,
  windowsCollapse,
  type FeedWindowAge,
} from "./feedWindowAge";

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

/** A healthy `/api/listings/count` → `data` block. */
const age = (over: Partial<FeedWindowAge> = {}): FeedWindowAge => ({
  total: 52223,
  within_30_days: 52223,
  oldest_first_seen_at: "2026-10-30 09:00:50",
  newest_first_seen_at: "2026-11-12 09:08:19",
  span_days: 13,
  source: "listings",
  ...over,
});

// ---------------------------------------------------------------------------
// 1. Reading the age — and refusing to read one that is not there
// ---------------------------------------------------------------------------

equal("the live table's span reads as 13 days", retainedSpanDays(age()), 13);
equal("a 0.9-day span rounds to 1 day", retainedSpanDays(age({ span_days: 0.9 })), 1);
equal("a missing summary yields no age", retainedSpanDays(null), null);
equal("an undefined summary yields no age", retainedSpanDays(undefined), null);
equal(
  "an unreadable table yields no age",
  retainedSpanDays(age({ source: "unavailable" })),
  null
);
equal("an empty table yields no age", retainedSpanDays(age({ total: 0, within_30_days: 0, span_days: 0 })), null);
equal("a null span yields no age", retainedSpanDays(age({ span_days: null })), null);
equal("a negative span is refused, not rounded", retainedSpanDays(age({ span_days: -3 })), null);
equal("a NaN span is refused", retainedSpanDays(age({ span_days: Number.NaN })), null);

equal("1 day is singular", formatDays(1), "1 day");
equal("13 days is plural", formatDays(13), "13 days");
equal("a fractional day count is rounded", formatDays(0.4), "0 days");
equal("totals are grouped for humans", formatCount(52223), "52,223");

// ---------------------------------------------------------------------------
// 2. When the two modes MUST contain the same rows
// ---------------------------------------------------------------------------

check("the live 13-day table collapses the two windows", windowsCollapse(age()));
check(
  "a table exactly 30 days old still collapses (every row is inside the window)",
  windowsCollapse(age({ within_30_days: 500, total: 500 }))
);
check(
  "one row older than the window is NOT a collapse",
  !windowsCollapse(age({ within_30_days: 499, total: 500 }))
);
check(
  "the backdated copy does not collapse (46,356 of 52,223 in-window)",
  !windowsCollapse(age({ total: 52223, within_30_days: 46356, span_days: 73 }))
);
check("an empty table collapses nothing (nothing to explain)", !windowsCollapse(age({ total: 0, within_30_days: 0 })));
check("a missing summary collapses nothing", !windowsCollapse(null));
check("an unreadable table collapses nothing", !windowsCollapse(age({ source: "unavailable" })));

// ---------------------------------------------------------------------------
// 3. The sentence: (b) the UI states the actual data age
// ---------------------------------------------------------------------------

equal(
  "the live table is explained with its real age and size",
  describeWindowCollapse(age(), 180),
  "All 52,223 rows are from the last 13 days, so both windows contain the same items."
);
equal(
  "a one-day table says '1 day'",
  describeWindowCollapse(age({ total: 10, within_30_days: 10, span_days: 1 }), 180),
  "All 10 rows are from the last 1 day, so both windows contain the same items."
);
equal(
  "when the modes differ there is nothing to explain",
  describeWindowCollapse(age({ total: 52223, within_30_days: 46356, span_days: 73 }), 180),
  ""
);
equal("no summary, no sentence", describeWindowCollapse(null, 180), "");
equal(
  "an unreadable table makes no claim",
  describeWindowCollapse(age({ source: "unavailable" }), 180),
  ""
);
equal(
  "a collapse with no readable span still says the rows are inside the window",
  describeWindowCollapse(age({ span_days: null }), 180),
  "All 52,223 rows are inside the 30-day window, so both views contain the same items."
);
check(
  "the sentence never promises 30 days of data",
  !describeWindowCollapse(age(), 180).includes("last 30 days")
);

// ---------------------------------------------------------------------------
// 4. (c) retention shorter than the window: the UI must not promise 30 days
// ---------------------------------------------------------------------------

check("the default 180-day retention is not shorter than the window", !retentionShorterThanWindow(180));
check("exactly 30 days of retention is not shorter than the window", !retentionShorterThanWindow(WINDOW_TOGGLE_DAYS));
check("10 days of retention IS shorter than the window", retentionShorterThanWindow(10));
check("an unknown retention makes no claim", !retentionShorterThanWindow(null));
check("an undefined retention makes no claim", !retentionShorterThanWindow(undefined));
check("a NaN retention makes no claim", !retentionShorterThanWindow(Number.NaN));

equal(
  "short retention is named as the reason, and the promise is withdrawn",
  describeWindowCollapse(age(), 10),
  'Retention keeps 10 days of listings (LISTING_RETENTION_DAYS), so "Last 30 days" already reaches back to the oldest row.'
);
equal(
  "retention wins even when the table itself is fully inside 30 days",
  describeWindowCollapse(age({ span_days: 2 }), 3),
  'Retention keeps 3 days of listings (LISTING_RETENTION_DAYS), so "Last 30 days" already reaches back to the oldest row.'
);
check("a 10-day retention never mentions 30 days of DATA", !describeWindowCollapse(age(), 10).includes("30 days of"));

// ---------------------------------------------------------------------------
// 5. (c) the tooltip no longer claims "last 30 days" when the data cannot cover it
// ---------------------------------------------------------------------------

/**
 * **§T137 re-cut these, and the re-cut is the card.** §T59 pinned the tooltip as *"the 30-day side
 * keeps its true half and adds the collapse"* — one factual half plus one honesty clause. §T137
 * moved three more facts into the same tooltip (the retained age, the collapse reason, the row
 * delta) because the owner asked for exactly that: *"add to tooltip of all time/30days toggle"*.
 *
 * So what is pinned is no longer one sentence per case but the **presence and exclusivity of the
 * parts**, plus the one thing that must never change: the tooltip never promises 30 days of data
 * the table cannot fill. The parts are joined with ` · `, which is asserted, not assumed.
 */
const tooltipParts = (s: string): string[] => s.split(" · ");

equal(
  "the 30-day side keeps its true half, the age, and the collapse",
  describeWindowTooltip(false, age(), 180),
  "Switch to all time: show every row retention still holds. · Retained inventory: 13 days · " +
    "All 52,223 rows are from the last 13 days, so both windows contain the same items."
);
equal(
  "the all-time side keeps its true half, the age, and the collapse",
  describeWindowTooltip(true, age(), 180),
  "Switch to last 30 days: hide rows the scanner first found before then. · " +
    "Retained inventory: 13 days · " +
    "All 52,223 rows are from the last 13 days, so both windows contain the same items."
);
equal(
  "with real history there is no collapse clause, and the age is still stated",
  describeWindowTooltip(false, age({ total: 500, within_30_days: 400, span_days: 60 }), 180),
  "Switch to all time: show every row retention still holds. · Retained inventory: 60 days · " +
    "100 rows are older than 30 days — \"All time\" shows them."
);
equal(
  "with no summary the tooltip says nothing it cannot support",
  describeWindowTooltip(true, null, null),
  "Switch to last 30 days: hide rows the scanner first found before then."
);
equal(
  "a 10-day retention withdraws the 30-day promise in the tooltip",
  describeWindowTooltip(false, null, 10),
  "Switch to all time: show every row retention still holds. · Retention keeps 10 days of " +
    'listings (LISTING_RETENTION_DAYS), so "Last 30 days" already reaches back to the oldest row.'
);
check(
  "T137 the tooltip carries the age the retired `Data: N days` chip carried",
  /Retained inventory: 13 days/.test(describeWindowTooltip(false, age(), 180)),
  describeWindowTooltip(false, age(), 180)
);
check(
  "T137 the tooltip carries the `N rows are older than 30 days` sentence the retired delta span carried",
  /100 rows are older than 30 days/.test(
    describeWindowTooltip(false, age({ total: 500, within_30_days: 400, span_days: 60 }), 180)
  ),
  describeWindowTooltip(false, age({ total: 500, within_30_days: 400, span_days: 60 }), 180)
);
check(
  "T137 the tooltip never states the collapse AND the delta (they are disjoint by construction)",
  !(
    /both windows contain the same items/.test(
      describeWindowTooltip(false, age({ total: 500, within_30_days: 400, span_days: 60 }), 180)
    ) && /older than 30 days/.test(describeWindowTooltip(false, age(), 180))
  ),
  "one tooltip claims the modes are identical and that they differ"
);
check(
  "T137 the tooltip never went above four clauses (it is a tooltip, not a paragraph)",
  tooltipParts(describeWindowTooltip(false, age(), 180)).length <= 4,
  `${tooltipParts(describeWindowTooltip(false, age(), 180)).length} clauses`
);

// ---------------------------------------------------------------------------
// 6. The age label beside the button — words, not colour (§T33/§T54)
// ---------------------------------------------------------------------------

equal("the live table's label states its age", windowAgeLabel(age()), "Data: 13 days");
equal("an unreadable table says so", windowAgeLabel(age({ source: "unavailable" })), "Age unknown");
equal("an empty table says so", windowAgeLabel(age({ total: 0, within_30_days: 0 })), "No data yet");
equal("no summary says nothing at all", windowAgeLabel(null), "");
equal("an unreadable span says so rather than guessing", windowAgeLabel(age({ span_days: null })), "Age unknown");

// ---------------------------------------------------------------------------
// 6b. §T137: the toggle's FACE says its state, in both states
// ---------------------------------------------------------------------------

/**
 * **The one assertion this card exists to make unfalsifiable.** The owner: *"rename that button to
 * showing all time"*. A literal, always-`Showing all time` label is the tempting reading and it is a
 * lie in one of the two states — the button would say "all time" while the feed served 30 days.
 *
 * So the pair is pinned by value, in both branches, and `windowToggleLabel` is asserted **not** to be
 * a constant: a later "simplification" to a single string fails here rather than on a screenshot
 * nobody takes.
 */
equal("T137 the all-time state says so, in the owner's own words", windowToggleLabel(true), "Showing all time");
equal("T137 the 30-day state says so too", windowToggleLabel(false), "Showing last 30 days");
check(
  "T137 the label is a function of the state, not one phrase for both",
  windowToggleLabel(true) !== windowToggleLabel(false),
  `both states render ${JSON.stringify(windowToggleLabel(true))} — the button would lie about one`
);
check(
  "T137 neither label claims the OTHER mode",
  !/last 30 days/.test(windowToggleLabel(true)) && !/all time/.test(windowToggleLabel(false)),
  "a state label names the mode it is not in"
);
check(
  "T137 the pair reads as one control (same grammar: `Showing …`)",
  /^Showing /.test(windowToggleLabel(true)) && /^Showing /.test(windowToggleLabel(false)),
  "the two labels use different grammar, so they read as unrelated buttons"
);

/**
 * And the *action* — what a press does — is the tooltip's first clause. A toggle whose face states
 * its action is the defect §T137 is avoiding; a toggle whose tooltip does not state it is a control
 * a reader cannot predict.
 */
check(
  "T137 the tooltip says what a press will DO, and it is the other mode",
  /Switch to all time/.test(windowToggleTitle(false)) &&
    /Switch to last 30 days/.test(windowToggleTitle(true)),
  `${windowToggleTitle(false)} / ${windowToggleTitle(true)}`
);
check(
  "T137 the tooltip's first clause is the action, so one hover answers `what happens if I click`",
  describeWindowTooltip(false, age(), 180).startsWith(windowToggleTitle(false)),
  describeWindowTooltip(false, age(), 180)
);

// ---------------------------------------------------------------------------
// 6c. §T137: the age phrase the retired `Data: N days` chip used to print
// ---------------------------------------------------------------------------

equal("T137 the age phrase drops the chip's `Data: ` prefix", windowAgePhrase(age()), "13 days");
equal("T137 an unreadable table still says `Age unknown`", windowAgePhrase(age({ source: "unavailable" })), "Age unknown");
equal("T137 an empty table still says `No data yet`", windowAgePhrase(age({ total: 0, within_30_days: 0 })), "No data yet");
equal("T137 no summary still says nothing at all", windowAgePhrase(null), "");
/**
 * One implementation, so the retired chip and the tooltip can never disagree about the number: the
 * phrase is the label minus its prefix, and nothing else.
 */
check(
  "T137 the phrase is the label minus `Data: ` and nothing else",
  windowAgeLabel(age()) === `Data: ${windowAgePhrase(age())}`,
  `${JSON.stringify(windowAgeLabel(age()))} vs ${JSON.stringify(windowAgePhrase(age()))}`
);

// ---------------------------------------------------------------------------
// 7. The other case: the modes really do differ, so say by how much
// ---------------------------------------------------------------------------

equal("the two modes are equal, so there is no delta", windowRowDelta(age()), null);
equal(
  "the backdated copy differs by exactly the backdated rows",
  windowRowDelta(age({ total: 52223, within_30_days: 46356, span_days: 73 })),
  5867
);
equal("no summary, no delta", windowRowDelta(null), null);
equal(
  "the delta is worded with its size",
  describeWindowDelta(age({ total: 52223, within_30_days: 46356, span_days: 73 })),
  '5,867 rows are older than 30 days — "All time" shows them.'
);
equal("equal modes are not rendered as a sentence about zero", describeWindowDelta(age()), "");

// ---------------------------------------------------------------------------
// 8. THE FAILING-FIRST PROOF: the parent's own tooltip expression, verbatim
// ---------------------------------------------------------------------------

// `main` @ 421cd75, `src/App.tsx` — the whole of what the button could say. It had no
// access to the data age, so it cannot tell a 13-day table from a 60-day one.
const parentTooltip = (allTime: boolean): string =>
  allTime
    ? "Showing the full retained window (LISTING_RETENTION_DAYS)"
    : "Showing rows first seen in the last 30 days";

check(
  "the parent's tooltip is the same string whatever the data age",
  parentTooltip(false) === "Showing rows first seen in the last 30 days" && describeWindowCollapse(age(), 180) !== ""
);
check(
  "this branch separates the two cases the parent could not",
  describeWindowTooltip(false, age(), 180) !==
    describeWindowTooltip(false, age({ total: 500, within_30_days: 400, span_days: 60 }), 180)
);
check(
  "and it withdraws the promise at a 10-day retention, which the parent also could not",
  parentTooltip(false).includes("last 30 days") && !describeWindowCollapse(age(), 10).includes("last 30 days")
);

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`feedWindowAge: ${failures.length} of ${checks} checks FAILED`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`feedWindowAge: ${checks} checks passed`);