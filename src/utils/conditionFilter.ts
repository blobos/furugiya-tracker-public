/**
 * The `Only Detailed` chip's words, and the one sentence the pager owes it (TASKS.md §T139).
 *
 * ## The defect, in the owner's own two messages
 *
 * He asked this twice. First on 2026-11-20 (*"Don't need to toggle hiding active filters (Only
 * Detailed), always show them."* — §T81, which kept the chip and pinned its predicate), then again
 * on 2026-12-11: *"show all time by default, show regardless if have condition info by default"*.
 * §T138 answered the **default** half of the second message — `hideNoCondition` already defaulted to
 * `false`, i.e. "show regardless" was the shipped behaviour, and it is now guarded by
 * `feedDefaults.test.ts`. What §T138 deliberately did not do is rename the control, and it recorded
 * that residue as a follow-up (`docs/kanban-cards/j-only-detailed-states-its-state.md`).
 *
 * So this module is what was left. Measured on the built bundle at `main` @ `dd53b2a`
 * (`#btn-filter-hide-no-condition`, fresh profile):
 *
 * | | value |
 * | --- | --- |
 * | visible label | **`Only Detailed`** |
 * | `aria-pressed` | **`false`** — nothing is hidden |
 * | `title` | *"Hide items that have no condition/detail info — …"* — the **action**, in both states |
 * | box | 113 × 26 px |
 *
 * A control that says `Only Detailed` while it is doing nothing names its *action*, not its state,
 * and a reader glancing at it reads a hiding statement about a feed that is showing everything. That
 * is the §T129 defect class: **a label naming a set the code is not using.** §T137 fixed exactly this
 * one control over (`All time` → `Showing all time` / `Showing last 30 days`); this is the last chip
 * on the row that still had it.
 *
 * ## The decision this implements — the owner picked **A**, 2026-12-11
 *
 * | state | face | tooltip opens with |
 * | --- | --- | --- |
 * | `false` (the default) | **`Showing all rows`** | *"Hide items that have no condition/detail info…"* |
 * | `true` | **`Detailed only`** | *"Show every row again…"* |
 *
 * Option A was chosen over *"All conditions"* and *"Detailed or not"* because it copies the
 * **neighbour in the same row**: §T54's sold chip renders `Sold shown 34 sold` at rest and `Hide sold`
 * when pressed, so the toolbar now reads as one grammar instead of six unrelated switches. The glyph
 * pair is §T54's too (`○` / `⊘`), which is §T33's words-not-colour rule: the state stays legible
 * without relying on a hue.
 *
 * ## The second half, which is why this was not a one-word edit
 *
 * Pressing the chip **hides rows and changes no number on the page.** Measured at 100,578 retained
 * rows: page 1 went from **600 to 574** cards while `Page 1 of 168` — and the
 * `100,578 listings match these filters` clause inside its tooltip — stayed exactly where they were.
 * The reason is structural: this is the one filter in the toolbar applied **client-side**, inside
 * `filteredListings` in `App.tsx`, to the rows already fetched; `/api/listings/count` has never heard
 * of a condition, so §T28's rule (*the pager's denominator describes the rows the feed serves*) has
 * an unannounced exception here. `describeClientSideNarrowing()` is the sentence that admits it, and
 * it rides the `Page N of M` label's **existing** `title` — no seventh element on a row §T137 had
 * just spent a card decluttering, and no change to the count itself (that is a larger, separate
 * card: it would move the denominator, the §T28 pills and the glossary).
 *
 * ## What this module is NOT
 *
 * It decides **words only**. `onlyDetailedHides()` and the two marketplace exemptions stay in
 * `toolbarLayout.ts` where their audit lives (§T22/§T81), and the suite imports them rather than
 * re-deriving them; the default stays `DEFAULT_HIDE_NO_CONDITION = false` in `feedDefaults.ts`
 * (§T138); and the chip's `id`, `aria-pressed` and `onClick` are untouched. A rename that moved any of
 * those would be the §T22 defect wearing a new label. Pure data in, data out — no DOM, no React, no
 * fetch, no new dependency — so `tsx` can pin every branch inside `docker build --target check .`.
 */

/** The chip's DOM id, re-exported so the suite can assert the rename did not move it. */
export const CONDITION_FILTER_CHIP_ID = "btn-filter-hide-no-condition";

/**
 * The chip's face, **state-stating**: where you are, not what a press would do (§T137's rule).
 *
 * Both strings are pinned **by value** in `conditionFilter.test.ts`, including the assertion that
 * they differ — a later "simplification" into one constant is the exact defect this card fixes, so it
 * has to fail a test rather than a screenshot nobody takes.
 */
export const conditionFilterLabel = (enabled: boolean): string =>
  enabled ? "Detailed only" : "Showing all rows";

/**
 * The second, non-colour signal (§T33), taken from §T54's pair rather than invented: an open circle
 * at rest, a struck-through mark while the filter is narrowing.
 */
export const CONDITION_FILTER_GLYPH = { on: "⊘", off: "○" } as const;

/** `⊘` while the chip is hiding rows, `○` while it is not. */
export const conditionFilterGlyph = (enabled: boolean): string =>
  enabled ? CONDITION_FILTER_GLYPH.on : CONDITION_FILTER_GLYPH.off;

/**
 * §T81's audited sentence, kept **word for word**. It states the two things that took a bug to
 * learn: what the chip hides, and that Mercari/Rakuten are exempt because their search cards never
 * carry a condition (§T22). A rename that reworded this would lose the only explanation of the
 * exemptions in the UI.
 */
const EXEMPTION_SENTENCE =
  "Mercari/Rakuten rows are exempt, because their search cards never carry a condition (§T22)";

/**
 * The tooltip: **the action first** (§T137's division of labour — the face says where you are, the
 * tooltip says what happens next), then §T81's exemption sentence unchanged.
 *
 * Each branch names the action in the direction that actually applies, so neither lies: at rest a
 * press hides, when pressed a press shows.
 */
export const conditionFilterHint = (enabled: boolean): string =>
  enabled
    ? `Show every row again, including the ones with no condition/detail info. ${EXEMPTION_SENTENCE}`
    : `Hide items that have no condition/detail info. ${EXEMPTION_SENTENCE}`;

/**
 * The sentence `Page N of M`'s tooltip gains while the chip is on, or `""` when there is nothing to
 * admit.
 *
 * `""` in two cases, both deliberate: **the chip is off** (the count already describes the rows, so
 * the clause would be noise), and **the server has not answered** (`total === null` — a number-free
 * sentence about a number nobody has). It never repeats the count either: the label beside it carries
 * that figure, and a number quoted in two places is how §T135 happened.
 *
 * It is careful not to say the result set got smaller, because it did not: the rows are still in the
 * server's answer, they are just not drawn. That distinction is the whole reason the sentence exists —
 * a reader who presses the chip and watches `Page 1 of 168` sit still must be told why, or the
 * unchanged number reads as a broken button (§T59's lesson, one control over).
 */
export const describeClientSideNarrowing = (
  enabled: boolean,
  total: number | null | undefined
): string => {
  if (!enabled) return "";
  if (typeof total !== "number" || !Number.isFinite(total)) return "";
  return (
    `\`${conditionFilterLabel(true)}\` is on, so some rows on this page are not drawn — that filter ` +
    `runs in the browser over the rows already fetched, so the count above still describes every ` +
    `row these filters match, not only the ones you can see.`
  );
};