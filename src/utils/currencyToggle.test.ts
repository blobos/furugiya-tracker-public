/**
 * Offline assertions for the **currency toggle** and the **rate's age label** (TASKS.md §T119).
 *
 * Same shape as `currencySetting.test.ts`: pure data plus a read of the two JSX files, no DOM, no
 * test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/currencyToggle.test.ts
 *
 * The two defects, both reported by the owner on 2026-12-03 after §T113 moved the dropdown into
 * the burger menu:
 *
 *   1. *"it only needs to toggle between jpy and the active currency. rightnow it cycles between
 *      hkd, jpy, (previously (if back to hkd) active currency."* — `currencyCycle()` folded a
 *      third value in (`altTarget`), and `handleSelectCurrencyTarget` set that to the PREVIOUS
 *      target on every change, so after HKD -> USD the toggle walked `JPY -> USD -> HKD -> JPY`.
 *      The third value was for the old toolbar `<select>`, where flicking through currencies was
 *      plausible; with one dropdown (§T113) it is never wanted.
 *
 *   2. *"Can we move the last refreshed under the currency drop down"* — the age of the rate was
 *      only readable as a tooltip or from the toolbar badge, a long way from the control that
 *      changed which rate is in play.
 *
 * What this file pins, in order: the cycle is exactly two states and no caller can widen it; the
 * age label exists, says something honest for every state the rate can be in, and is rendered
 * inside the menu's currency block rather than borrowed from the toolbar.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_TARGET_CURRENCY,
  TARGET_CURRENCY_OPTIONS,
  currencyCycle,
  nextCurrencyInCycle,
} from "./currencyPairs";
import { FX_AGING_WITHIN_SECONDS, describeRateUpdatedAt, formatRateAge } from "./fxFreshness";
import type { Currency } from "../types";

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
// 1. The toggle is TWO states: JPY and the active currency. Nothing else.
// ---------------------------------------------------------------------------

/**
 * `currencyCycle` keeps its `altTarget` parameter — deleting it would be a breaking signature
 * change for one caller and would not, by itself, prove the app cannot widen the cycle. What the
 * fix does is make the parameter **inert**, so the property "the cycle is `[JPY, target]`" holds
 * for every input rather than for the inputs today's caller happens to pass. That is asserted
 * here for every offered target AND for every possible `altTarget`, which is the whole point.
 */
for (const target of TARGET_CURRENCY_OPTIONS) {
  equal(
    `T119 the ${target} cycle is exactly JPY <-> ${target}`,
    currencyCycle(target),
    ["JPY", target]
  );
  equal(
    `T119 one click from JPY lands on ${target}`,
    nextCurrencyInCycle("JPY", target),
    target
  );
  equal(
    `T119 one click from ${target} lands back on JPY`,
    nextCurrencyInCycle(target, target),
    "JPY"
  );
}

/** The regression, written as the report described it. */
equal(
  "T119 an altTarget no longer makes a three-way cycle",
  currencyCycle("USD", "HKD"),
  ["JPY", "USD"]
);
equal(
  "T119 ... so one click from USD goes to JPY, not to the previous target",
  nextCurrencyInCycle("USD", "USD", "HKD"),
  "JPY"
);
equal(
  "T119 ... and one click from JPY goes to the ACTIVE target, not the previous one",
  nextCurrencyInCycle("JPY", "USD", "HKD"),
  "USD"
);
/** Every possible altTarget, not just HKD, so a future one cannot reopen the hole. */
equal(
  "T119 no altTarget of any value widens the cycle",
  TARGET_CURRENCY_OPTIONS.flatMap((alt) =>
    TARGET_CURRENCY_OPTIONS.map((target) => currencyCycle(target, alt).length)
  ).filter((length) => length !== 2),
  []
);
/** The cycle is a round trip: walking it `length` times returns where you started. */
for (const target of TARGET_CURRENCY_OPTIONS) {
  let at: Currency = "JPY";
  const seen: Currency[] = [];
  for (let i = 0; i < currencyCycle(target).length; i += 1) {
    at = nextCurrencyInCycle(at, target);
    seen.push(at);
  }
  equal(`T119 the ${target} cycle is a closed round trip`, seen, [target, "JPY"]);
}
// ---------------------------------------------------------------------------
// 2. The age label: honest in every state the rate can be in, and IN the menu
// ---------------------------------------------------------------------------

/**
 * `describeRateUpdatedAt()` is the new sentence, and it has to answer four different situations
 * without ever implying a rate is fresher than it is (§T57's whole reason for existing):
 *
 *   - there is no timestamp to trust  -> "never fetched", NOT "updated just now";
 *   - it is fresh                      -> the age, in words;
 *   - it is older than the badge's aging window -> the age, worded so it reads as old;
 *   - the currency IS the base         -> there is no conversion, so no age to report.
 */
equal(
  "T119 no timestamp says 'never fetched', not 'just now'",
  describeRateUpdatedAt(null, "HKD"),
  "Rate never fetched — showing the built-in fallback"
);
equal(
  "T119 an empty timestamp is the same as none",
  describeRateUpdatedAt("", "HKD"),
  "Rate never fetched — showing the built-in fallback"
);
equal(
  "T119 an unparseable timestamp is not a fresh one",
  describeRateUpdatedAt("not-a-date", "HKD"),
  "Rate never fetched — showing the built-in fallback"
);
equal(
  "T119 the base currency has no rate to age",
  describeRateUpdatedAt(new Date().toISOString(), "JPY"),
  "JPY is the base — no conversion rate needed"
);

/** A timestamp `seconds` old, as the ISO string the backend serves. */
const ago = (seconds: number): string => new Date(Date.now() - seconds * 1000).toISOString();

equal(
  "T119 a fresh rate says how old it is",
  describeRateUpdatedAt(ago(90), "HKD"),
  `Updated ${formatRateAge(90)}`
);
equal(
  "T119 a rate past the aging window keeps the same shape (the WORD does not change, the badge does)",
  describeRateUpdatedAt(ago(FX_AGING_WITHIN_SECONDS + 3600), "HKD"),
  `Updated ${formatRateAge(FX_AGING_WITHIN_SECONDS + 3600)}`
);
check(
  "T119 the sentence never claims 'live' -- that word belongs to the badge, which knows the source",
  !/live/i.test(describeRateUpdatedAt(ago(60), "HKD")),
  describeRateUpdatedAt(ago(60), "HKD")
);
check(
  "T119 and it never claims 'stale' -- a 15-minute rule must not be restated as a fact here",
  !/stale/i.test(describeRateUpdatedAt(ago(FX_AGING_WITHIN_SECONDS + 60), "HKD")),
  describeRateUpdatedAt(ago(FX_AGING_WITHIN_SECONDS + 60), "HKD")
);

// ---------------------------------------------------------------------------
// 3. It is rendered INSIDE the menu's currency block, not borrowed from the toolbar
// ---------------------------------------------------------------------------

const here = dirname(fileURLToPath(import.meta.url));
const appSource = readFileSync(resolve(here, "..", "App.tsx"), "utf8");
const stripComments = (source: string): string =>
  source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/^[ \t]*\/\/.*$/gm, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");
const appRender = stripComments(appSource);

/**
 * The menu's currency group: from its `aria-label="Currency setting"` to the end of the `div` that
 * wraps both the `<select>` and the age label under it. Bounded by a marker that cannot appear in
 * the block by accident — the backend-status footer that follows it — rather than by a character
 * count, so the assertion is about *this group* and cannot be satisfied by a neighbour drifting
 * into a fixed-width window.
 */
const groupAt = appRender.indexOf('aria-label="Currency setting"');
const groupEnd = groupAt < 0 ? -1 : appRender.indexOf("Backend: Connected", groupAt);
const currencyBlock =
  groupAt < 0 || groupEnd < 0 ? "" : appRender.slice(groupAt, groupEnd);

check(
  "T119 the menu's currency block was found",
  currencyBlock.length > 0,
  `${currencyBlock.length} chars from aria-label="Currency setting" to past </select>`
);
check(
  "T119 the age label is rendered under the dropdown",
  /id="fx-rate-updated-at"/.test(currencyBlock),
  "no `#fx-rate-updated-at` in the menu's currency block"
);
check(
  "T119 ... and it is BELOW the select, not above it",
  currencyBlock.indexOf("</select>") < currencyBlock.indexOf('id="fx-rate-updated-at"'),
  "the age label renders before the select closes, i.e. above it"
);
check(
  "T119 ... and it reads its text from the tested helper",
  /describeRateUpdatedAt\(/.test(currencyBlock),
  "the label does not call `describeRateUpdatedAt()`, so its wording could drift from the suite"
);
check(
  "T119 the label is offered to a screen reader as well as the eye",
  /id="fx-rate-updated-at"[^>]*aria-live/.test(currencyBlock) ||
    /aria-live[^>]*id="fx-rate-updated-at"/.test(currencyBlock),
  "an age that changes while the menu is open must not be silent to a screen reader"
);

// ---------------------------------------------------------------------------
// 4. §T123 (b1): the refresh control sits BESIDE the age line — not in the toolbar
// ---------------------------------------------------------------------------

check(
  "T123 the refresh control is in the menu's currency block",
  /id="btn-refresh-fx-rate"/.test(currencyBlock),
  "no `#btn-refresh-fx-rate` beside `#fx-rate-updated-at`"
);
check(
  "T123 ... and it is rendered AFTER the age line, i.e. beside the fact it refreshes",
  currencyBlock.indexOf('id="fx-rate-updated-at"') <
    currencyBlock.indexOf('id="btn-refresh-fx-rate"'),
  "the refresh control renders above the age it is meant to sit beside"
);
check(
  "T123 ... wired to the §T123 handler, not to a read",
  /onClick=\{onRefreshRate\}/.test(currencyBlock),
  "the button does not call the `onRefreshRate` prop"
);
{
  /**
   * §T121 removed the toolbar's rate pill, its badge and its refresh button. §T123 replaces the
   * *ability* in the menu; it must not restore a second readout to the toolbar. The id differs on
   * purpose from the deleted `#btn-refresh-fx`, so this assertion is about the toolbar rather
   * than about the old name.
   */
  const filterBarSource = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "..", "components", "FilterBar.tsx"),
    "utf8"
  );
  const filterBarRender = stripComments(filterBarSource);
  check(
    "T123 the toolbar still has no rate refresh control",
    !/btn-refresh-fx/.test(filterBarRender),
    "a `#btn-refresh-fx*` control is back in FilterBar -- §T121 deleted it there on purpose"
  );
  check(
    "T123 ... and no rate-age readout either",
    !/fx-rate-updated-at|fx-rate-freshness/.test(filterBarRender),
    "a second rate readout is back in the toolbar"
  );
}

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\ncurrencyToggle: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} currencyToggle assertion(s) failed`);
}

console.log(`currencyToggle: ${checks} checks passed`);
