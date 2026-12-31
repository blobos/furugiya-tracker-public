/**
 * Is the `Last 30 days` / `All time` toggle *able* to show a difference? (TASKS.md §T59)
 *
 * The toggle is a real filter and the two modes really diverge — measured on a copy of the
 * live table with 5,867 rows backdated to 2026-09-01, `/api/listings/count?days=30` answered
 * **46,356** and `?days=all` answered **52,223**. But a table that is younger than 30 days
 * makes the two modes **necessarily** identical (52,223 rows over 13 days was the state on
 * 2026-11-12), so a user clicking between them sees nothing change and concludes the button
 * is broken. Nothing was wrong with the filter; the label was asserting something it could
 * not prove.
 *
 * This module is the pure half of the fix: given the age of the retained inventory, say what
 * the toggle can actually do, and word it. No DOM, no fetch, no new dependency — so
 * `npm run test:utils` can pin the sentences.
 *
 * Two independent reasons two modes can collapse into one, and both are handled here:
 *
 * 1. **The data is younger than 30 days.** "All 52,223 rows are from the last 13 days, so
 *    both windows contain the same items."
 * 2. **`LISTING_RETENTION_DAYS` is below the requested window.** Retention deletes by
 *    `first_seen_at`, so an operator who sets it to 10 leaves a table that can never hold a
 *    30-day window — the UI must not promise 30 days of data when retention keeps 10.
 */

/** The age of the retained inventory, as `/api/listings/count` reports it under `data`. */
export interface FeedWindowAge {
  total: number;
  within_30_days: number;
  oldest_first_seen_at: string | null;
  newest_first_seen_at: string | null;
  span_days: number | null;
  source?: string;
}

/** The window the `Last 30 days` button asks for — the label the UI has always shown. */
export const WINDOW_TOGGLE_DAYS = 30;

/**
 * How many whole days of data there are, from the API's `span_days`.
 *
 * `null` for anything unusable — a missing summary, an unreadable table (`source` is not
 * `"listings"`), or an empty table, whose `0` days says nothing about age. A caller that gets
 * `null` must stay silent rather than claim an age it does not have.
 */
export function retainedSpanDays(age: FeedWindowAge | null | undefined): number | null {
  if (!age) return null;
  if (age.source && age.source !== "listings") return null;
  if (!(age.total > 0)) return null;
  const span = age.span_days;
  if (typeof span !== "number" || !Number.isFinite(span) || span < 0) return null;
  return Math.round(span);
}

/** Plural-safe day count: `1 day`, `11 days`. */
export function formatDays(days: number): string {
  const n = Math.round(days);
  return `${n} ${n === 1 ? "day" : "days"}`;
}

/** `49,146` — the API's totals are read by humans, so they get separators. */
export function formatCount(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

/**
 * True when `All time` and `Last 30 days` must return the same rows.
 *
 * Deliberately conservative: it only claims equality when the *whole* table is inside the
 * window (`within_30_days === total`). A table one row older than 30 days is left alone —
 * the views differ by that row, and a notice saying otherwise would be the same class of lie
 * this card is fixing, pointing the other way.
 */
export function windowsCollapse(age: FeedWindowAge | null | undefined): boolean {
  if (!age) return false;
  if (age.source && age.source !== "listings") return false;
  if (!(age.total > 0)) return false;
  if (typeof age.within_30_days !== "number") return false;
  return age.within_30_days >= age.total;
}

/**
 * True when `retentionDays` is too short for the toggle to ever offer 30 days.
 *
 * `LISTING_RETENTION_DAYS` (default 180) is the hard ceiling on what the feed can show, so a
 * value below `WINDOW_TOGGLE_DAYS` means "Last 30 days" is a promise retention has already
 * broken — today's data may well be 13 days old, but the knob itself is the reason.
 */
export function retentionShorterThanWindow(retentionDays: number | null | undefined): boolean {
  if (typeof retentionDays !== "number" || !Number.isFinite(retentionDays)) return false;
  return retentionDays < WINDOW_TOGGLE_DAYS;
}

/**
 * The sentence that explains an identical pair of results, or `""` when there is nothing to
 * explain. This is the text a user needs to stop reading "nothing changed" as "broken".
 *
 * - retention below the window → *"Retention keeps 10 days of listings
 *   (LISTING_RETENTION_DAYS), so 'Last 30 days' already reaches back to the oldest row."*
 * - younger than the window → *"All 52,223 rows are from the last 13 days, so both windows
 *   contain the same items."*
 * - a summary that cannot be trusted → `""` (say nothing rather than guess).
 */
export function describeWindowCollapse(
  age: FeedWindowAge | null | undefined,
  retentionDays?: number | null
): string {
  if (retentionShorterThanWindow(retentionDays)) {
    return (
      `Retention keeps ${formatDays(retentionDays as number)} of listings ` +
      `(LISTING_RETENTION_DAYS), so "Last ${WINDOW_TOGGLE_DAYS} days" already reaches back to ` +
      `the oldest row.`
    );
  }
  if (!windowsCollapse(age)) return "";
  const span = retainedSpanDays(age);
  const rows = formatCount((age as FeedWindowAge).total);
  if (span === null) {
    return (
      `All ${rows} rows are inside the ${WINDOW_TOGGLE_DAYS}-day window, ` +
      `so both views contain the same items.`
    );
  }
  return (
    `All ${rows} rows are from the last ${formatDays(span)}, ` +
    `so both windows contain the same items.`
  );
}

/**
 * The age of the retained inventory as a phrase the toggle's tooltip can carry: `42 days`,
 * `no data yet`, `age unknown`, or `""` when there is no summary at all.
 *
 * §T137 moved `Data: 42 days` off the pager row (the owner's *"data: 42 days"* was one of the four
 * things on it that were not worth reading position) and into the tooltip of the control it
 * explains. The words change shape for the new home — a chip stands alone, a clause inside a
 * sentence does not — so `Retained inventory: 42 days` reads as English where `Retained inventory:
 * Data: 42 days` would read as a chip glued to a sentence.
 *
 * It is derived from `windowAgeLabel()` rather than re-deciding anything: one implementation of
 * "how old is the data, and when must we stay silent" means the chip and the tooltip can never
 * disagree about the number, and the five cases `feedWindowAge.test.ts` pins for the label are the
 * five cases this phrase has.
 */
export function windowAgePhrase(age: FeedWindowAge | null | undefined): string {
  const label = windowAgeLabel(age);
  if (!label) return "";
  return label.replace(/^Data: /, "");
}

/**
 * The toggle's visible label: **the state it is in**, not the action it would take.
 *
 * The owner, 2026-12-11: *"rename that button to showing all time"*. Read carefully, it is a toggle
 * carrying a boolean (§T59), so a label identical in both states would lie about one of them — the
 * button would read `Showing all time` while the feed showed 30 days. So the all-time branch is the
 * owner's phrase verbatim and the other branch is the same grammar, which makes the pair read as one
 * control rather than two unrelated buttons:
 *
 * | `allTime` | label |
 * | --- | --- |
 * | `true` | **`Showing all time`** |
 * | `false` | **`Showing last 30 days`** |
 *
 * The *action* — what a press will do — is the `title`'s job (`windowToggleTitle`), which is the
 * division of labour every other control in this toolbar follows: the face says where you are, the
 * tooltip says what happens next.
 */
export function windowToggleLabel(allTime: boolean): string {
  return allTime ? "Showing all time" : windowToggleLastLabel();
}

/** `Showing last 30 days` — named once, because two sentences quote it. */
export function windowToggleLastLabel(): string {
  return `Showing last ${WINDOW_TOGGLE_DAYS} days`;
}

/** What pressing the toggle will do — the other half of §T137's rename. */
export function windowToggleTitle(allTime: boolean): string {
  return allTime
    ? `Switch to last ${WINDOW_TOGGLE_DAYS} days: hide rows the scanner first found before then.`
    : "Switch to all time: show every row retention still holds.";
}

/**
 * The toggle's tooltip. `allTime` is which mode is on now; `age` / `retentionDays` decide what
 * it may claim.
 *
 * §T59 wrote the two factual halves (*"Showing rows first seen in the last 30 days"* / *"Showing the
 * full retained window (LISTING_RETENTION_DAYS)"*) because they are true, and appended the collapse
 * sentence when there was one. §T137 folded **three more things** into the same tooltip, because the
 * owner named the row's volume and this is the control that explains them all:
 *
 * 1. **the age of the data** (`Retained inventory: 42 days`, from `windowAgePhrase`) — the retired
 *    `Data: 42 days` chip;
 * 2. **the collapse reason** — §T59's honesty mechanism, *"All 52,223 rows are from the last 13
 *    days, so both windows contain the same items."* — the retired `same rows — …` sentence;
 * 3. **the delta** — *"48,138 rows are older than 30 days, so Last 30 days and all time differ."* —
 *    the retired `#window-delta` sentence, which used to be printed only when the modes differed.
 *
 * **They are mutually exclusive by construction,** which is the point: `describeWindowCollapse()`
 * and `describeWindowDelta()` are non-empty in disjoint situations (the modes are identical, or they
 * differ), so the tooltip states one or the other and never both. A tooltip that said *"both windows
 * contain the same items"* and *"the modes differ"* in one breath would be the exact defect §T59
 * exists to prevent, wearing a tooltip.
 *
 * Nothing here promises 30 days of data while retention keeps fewer, and nothing claims an age the
 * API did not report.
 */
export function describeWindowTooltip(
  allTime: boolean,
  age: FeedWindowAge | null | undefined,
  retentionDays?: number | null
): string {
  const base = windowToggleTitle(allTime);
  const phrase = windowAgePhrase(age);
  const retention = phrase ? `Retained inventory: ${phrase}` : "";
  const collapse = describeWindowCollapse(age, retentionDays);
  const delta = collapse ? "" : describeWindowDelta(age);
  return [base, retention, collapse || delta].filter((part) => part.length > 0).join(" · ");
}

/**
 * The short label beside the toggle: `Data: 13 days`, `No data yet`, `Age unknown`, or `""`
 * when there is nothing honest to say. §T33/§T54's rule applies — **words, not colour**, so the
 * age is a number on screen rather than an inferred shade, and an unknown age says so instead
 * of guessing.
 */
export function windowAgeLabel(age: FeedWindowAge | null | undefined): string {
  if (!age) return "";
  if (age.source && age.source !== "listings") return "Age unknown";
  if (!(age.total > 0)) return "No data yet";
  const span = retainedSpanDays(age);
  if (span === null) return "Age unknown";
  return `Data: ${formatDays(span)}`;
}

/**
 * How many rows `All time` holds that `Last 30 days` does not, or `null` when they are equal.
 *
 * Used only for the notice, and the notice is rendered only when this is non-null: "0 more
 * rows" is noise that reads like another broken number.
 */
export function windowRowDelta(age: FeedWindowAge | null | undefined): number | null {
  if (!age || !(age.total > 0)) return null;
  if (typeof age.within_30_days !== "number") return null;
  const older = age.total - age.within_30_days;
  return older > 0 ? older : null;
}

/** *"5,867 rows are older than 30 days — 'All time' shows them."* `""` when there are none. */
export function describeWindowDelta(age: FeedWindowAge | null | undefined): string {
  const delta = windowRowDelta(age);
  if (delta === null || !age) return "";
  return (
    `${formatCount(delta)} rows are older than ${WINDOW_TOGGLE_DAYS} days — ` +
    `"All time" shows them.`
  );
}