/**
 * Offline assertions for the `Only Detailed` chip's **words** (TASKS.md §T139, option **A**).
 *
 * Same shape as `soldState.test.ts` / `feedWindowAge.test.ts` — pure data plus a read of the two
 * JSX files, no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/conditionFilter.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * ## The defect
 *
 * The owner read this chip twice and asked the same thing both times. §T138 recorded his words
 * (*"show regardless if have condition info by default"*) and answered only the **default** — which
 * was already `false`, and is now guarded. The **name** was left, and it is the half that lies:
 * measured on the built bundle at `main` @ `dd53b2a`, `#btn-filter-hide-no-condition` sits restfully
 * at `aria-pressed="false"` (nothing is hidden) while its face reads **`Only Detailed`** — a phrase
 * naming the hiding it is *not* doing.
 *
 * ## The decision this file pins — the owner's, 2026-12-11: **A**
 *
 * | state | label | reads as |
 * | --- | --- | --- |
 * | `false` (the default) | **`Showing all rows`** | where you are |
 * | `true` | **`Detailed only`** | where you are |
 *
 * Chosen over two alternatives because it copies the neighbour **in the same row**: §T54's sold chip
 * renders `Sold shown 34 sold` at rest and `Hide sold` when pressed. `conditionFilterLabel()` is
 * therefore deliberately *not* one phrase for both states — the mutation that collapses it into a
 * constant is §T137's own failing test, one module over, and it fails here too.
 *
 * **No predicate moved.** `onlyDetailedHides()`, the two marketplace exemptions (§T22) and the
 * default (`false`, §T138) are all untouched, and this file asserts that the chip's `onClick`,
 * `aria-pressed` and `id` are unchanged — a rename must not be a behaviour change.
 *
 * ## The second half: the page's counters said nothing happened
 *
 * Measured on a fresh profile at 100,578 retained rows: pressing the chip took page 1 from **600 to
 * 574** cards while `Page 1 of 168`, and the `100,578 listings match these filters` clause in its
 * tooltip, both stayed put — because the predicate is applied **client-side** to the rows already
 * fetched. `describeClientSideNarrowing()` is the one-clause sentence that says so, appended to the
 * label's existing `title`: no new element, no new number on the row (§T137 removed six of those).
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CONDITION_FILTER_CHIP_ID,
  CONDITION_FILTER_GLYPH,
  conditionFilterGlyph,
  conditionFilterHint,
  conditionFilterLabel,
  describeClientSideNarrowing,
} from "./conditionFilter";
import { DEFAULT_HIDE_NO_CONDITION, readOnlyDetailedPreference } from "./feedDefaults";
import { onlyDetailedHides, platformsExemptFromOnlyDetailed } from "./toolbarLayout";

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

const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = resolve(here, "..");

/** Comments stripped, exactly as `feedLabels.test.ts` does it — this card's notes quote the code. */
const stripComments = (source: string): string => {
  const blank = (text: string): string => text.replace(/[^\n]/g, "");
  return source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, blank)
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/^[ \t]*\/\/.*$/gm, "");
};

const filterBar = stripComments(readFileSync(resolve(srcRoot, "components/FilterBar.tsx"), "utf8"));
const app = stripComments(readFileSync(resolve(srcRoot, "App.tsx"), "utf8"));

check("T139 FilterBar.tsx was read", filterBar.length > 1000, "components/FilterBar.tsx missing");
check("T139 App.tsx was read", app.length > 1000, "App.tsx missing");

// ---------------------------------------------------------------------------
// 1. The owner's option A — both states, pinned by value
// ---------------------------------------------------------------------------

equal(
  "T139 (A) at rest the chip says where you are, not what a press does",
  conditionFilterLabel(false),
  "Showing all rows"
);
equal("T139 (A) pressed, it says where you are", conditionFilterLabel(true), "Detailed only");
check(
  "T139 (A) the pair is a function of the state, never one phrase for both",
  conditionFilterLabel(true) !== conditionFilterLabel(false),
  `both states render ${JSON.stringify(conditionFilterLabel(false))} — the chip would lie about one`
);
check(
  "T139 (A) neither label claims the other state",
  !/Detailed only/.test(conditionFilterLabel(false)) && !/all rows/i.test(conditionFilterLabel(true)),
  "a state label names the mode it is not in"
);
check(
  "T139 (A) the resting label is the literal truth of the §T138 default",
  DEFAULT_HIDE_NO_CONDITION === false &&
    /all rows/i.test(conditionFilterLabel(DEFAULT_HIDE_NO_CONDITION)),
  `default is ${DEFAULT_HIDE_NO_CONDITION}, label is ${JSON.stringify(conditionFilterLabel(DEFAULT_HIDE_NO_CONDITION))}`
);

// ---------------------------------------------------------------------------
// 2. The glyph is a second, non-colour signal (§T33) and matches §T54's pair
// ---------------------------------------------------------------------------

equal("T139 the resting glyph is §T54's open circle", conditionFilterGlyph(false), "○");
equal("T139 the pressed glyph is §T54's struck-through mark", conditionFilterGlyph(true), "⊘");
check(
  "T139 the glyph pair is not one glyph, and neither equals the label",
  (CONDITION_FILTER_GLYPH.off as string) !== (CONDITION_FILTER_GLYPH.on as string) &&
    (CONDITION_FILTER_GLYPH.off as string) !== conditionFilterLabel(false),
  "the state is colour's job alone, or the glyph is the label"
);

// ---------------------------------------------------------------------------
// 3. The tooltip: action first, then §T81's audited exemption sentence verbatim
// ---------------------------------------------------------------------------

check(
  "T139 at rest the tooltip opens with the ACTION (the face states the state)",
  conditionFilterHint(false).startsWith("Hide items that have no condition/detail info"),
  conditionFilterHint(false)
);
check(
  "T139 pressed, the tooltip opens with the action that undoes it",
  /^Show every row again/.test(conditionFilterHint(true)),
  conditionFilterHint(true)
);
check(
  "T139 both hints keep §T81's exemption sentence word for word — it was audited, not reworded",
  [false, true].every((on) =>
    conditionFilterHint(on).includes(
      "Mercari/Rakuten rows are exempt, because their search cards never carry a condition (§T22)"
    )
  ),
  conditionFilterHint(true)
);
check(
  "T139 the two hints differ — one tooltip for both states is the old defect",
  conditionFilterHint(false) !== conditionFilterHint(true)
);
check(
  "T139 neither hint claims a count it cannot know",
  !/\d+\s+rows? (are|is) hidden/i.test(conditionFilterHint(true)),
  conditionFilterHint(true)
);

// ---------------------------------------------------------------------------
// 4. The pager clause: the half that made the label more than a wording bug
// ---------------------------------------------------------------------------

const ON = 100578;

equal(
  "T139 the pager says nothing while the chip is off — the count already describes the rows",
  describeClientSideNarrowing(false, ON),
  ""
);
equal(
  "T139 and nothing when the server has not answered (no claim without a number)",
  describeClientSideNarrowing(true, null),
  ""
);
check(
  "T139 pressed, it says the count did NOT move — because the filter runs in the browser",
  /(in the browser|client-side)/i.test(describeClientSideNarrowing(true, ON)) &&
    /still describes/i.test(describeClientSideNarrowing(true, ON)),
  describeClientSideNarrowing(true, ON)
);
check(
  "T139 it names the state the reader is in, so the sentence is traceable",
  describeClientSideNarrowing(true, ON).includes("Detailed only"),
  describeClientSideNarrowing(true, ON)
);
check(
  "T139 it never repeats the number — the label beside it already carries it",
  !describeClientSideNarrowing(true, ON).includes("100,578") &&
    !describeClientSideNarrowing(true, ON).includes("100578"),
  describeClientSideNarrowing(true, ON)
);
check(
  "T139 it never claims rows left the result set, because none did",
  !/\b(narrowed|filtered out|removed|hid)\b/i.test(describeClientSideNarrowing(true, ON)),
  describeClientSideNarrowing(true, ON)
);

// ---------------------------------------------------------------------------
// 5. What must NOT have moved — the predicate, the default, the wiring
// ---------------------------------------------------------------------------

check(
  "T139 the default is still `false` — §T22 is one flip away and §T138 pinned it",
  DEFAULT_HIDE_NO_CONDITION === false && readOnlyDetailedPreference("true") === true,
  "renaming the chip changed the default"
);
equal(
  "T139 the two §T22 exemptions are untouched",
  [...platformsExemptFromOnlyDetailed],
  ["mercari", "rakuten"]
);
check(
  "T139 the predicate is unchanged (spot-checked both ways)",
  onlyDetailedHides({ platform: "kindal", condition: "", enabled: true }) === true &&
    onlyDetailedHides({ platform: "mercari", condition: "", enabled: true }) === false &&
    onlyDetailedHides({ platform: "kindal", condition: "A", enabled: true }) === false &&
    onlyDetailedHides({ platform: "kindal", condition: "", enabled: false }) === false,
  "onlyDetailedHides() changed — that is §T22's territory, not a rename"
);
equal("T139 the chip's id is unchanged", CONDITION_FILTER_CHIP_ID, "btn-filter-hide-no-condition");

/** The rendered chip, sliced once so every assertion below reads the real element. */
const chipTag = (() => {
  const at = filterBar.indexOf('id="btn-filter-hide-no-condition"');
  if (at < 0) return "";
  const open = filterBar.lastIndexOf("<button", at);
  const close = filterBar.indexOf("</button>", at);
  return open < 0 || close < 0 ? "" : filterBar.slice(open, close + "</button>".length);
})();

check("T139 FilterBar still renders the chip", chipTag.length > 0, "the button is gone");
check(
  "T139 the face is `conditionFilterLabel(hideNoCondition)`, not a literal",
  chipTag.includes("conditionFilterLabel(hideNoCondition)"),
  "the label is hard-coded, so the two states cannot differ"
);
check(
  "T139 the old literal `Only Detailed` is no longer the resting face",
  !/<span>\s*Only Detailed\s*<\/span>/.test(chipTag),
  "the chip still prints the §T138 residue as its face"
);
check(
  "T139 the title is `conditionFilterHint(hideNoCondition)` — both states, one call",
  chipTag.includes("conditionFilterHint(hideNoCondition)") && !chipTag.includes("ONLY_DETAILED_HINT"),
  "the tooltip is still the single-state constant"
);
check(
  "T139 the wiring did not move: same handler, same aria-pressed, same id",
  chipTag.includes("onClick={onToggleHideNoCondition}") &&
    chipTag.includes("aria-pressed={hideNoCondition}"),
  chipTag.slice(0, 300)
);
check(
  "T139 no reset path re-enables the hiding filter (§T138's guard, re-asserted)",
  app.indexOf("setHideNoCondition(true)") === -1,
  "App.tsx calls setHideNoCondition(true)"
);

// ---------------------------------------------------------------------------
// 6. The clause reaches an EXISTING title — no seventh element on the row
// ---------------------------------------------------------------------------

check(
  "T139 the clause is computed in App.tsx",
  app.includes("describeClientSideNarrowing("),
  "App.tsx never computes the clause"
);
check(
  "T139 …and it rides `pagerCountTitle`, the one tooltip that label already had",
  /pagerCountTitle\([\s\S]{0,500}describeClientSideNarrowing\(/.test(app),
  "the clause is not inside the existing title call"
);
check(
  "T139 no new element was added to the pager row for it",
  app.indexOf("id={`${id}-client-side`}") === -1 && app.indexOf("id={`${id}-narrowed`}") === -1,
  "a seventh element appeared on the row §T137 decluttered"
);

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`conditionFilter: ${failures.length} of ${checks} checks FAILED`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`conditionFilter: ${checks} checks passed`);