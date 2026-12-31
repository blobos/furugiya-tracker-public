/**
 * Offline assertions for the feed's two **defaults** (TASKS.md §T138).
 *
 * Same shape as `feedWindowAge.test.ts` / `feedLabels.test.ts` — pure data plus a read of
 * `App.tsx`, no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/feedDefaults.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * ## The defect
 *
 * The owner, 2026-12-11: *"show all time by default, show regardless if have condition info
 * by default"*. Two defaults were in the way, and only one of them was actually wrong:
 *
 * | key | default before | default asked for | verdict |
 * | --- | --- | --- | --- |
 * | `fi_feed_all_time` | **`false`** (`=== "1"`, so a missing key reads `days=30`) | `true` | **wrong, changed here** |
 * | `fi_only_detailed_v2` | **`false`** (a missing key returns `false`) | `false` | **already right, pinned here** |
 *
 * So this file has two jobs, and the second one is the more important half of the card: the
 * `hideNoCondition` assertions are a **regression guard**, because §T22 exists precisely
 * because that key once defaulted to `true` and hid every one of the ~4.9k Mercari rows. A
 * future tidy-up that "matches the words" by flipping it must fail *here* rather than
 * rediscover §T22 in production.
 *
 * The rule the card pins is deliberately asymmetric: **only an explicit stored `0` may narrow
 * the feed.** An absent key, an empty string, a truncated write, `"[object Object]"` — all of
 * them fall back to `all time`, because a corrupt read must never be able to *reduce* what the
 * feed shows. Read the other way round ("treat anything unreadable as 30 days"), a browser
 * quirk would silently hide half the library and the pager would still look correct.
 *
 * ## The failing-first proof
 *
 * On `main` (`b1eaadd`) this file does not compile: `./feedDefaults` does not exist, and
 * `App.tsx` still reads `localStorage.getItem("fi_feed_all_time") === "1"` with
 * `days: allTime ? "all" : "30"` inline at both request sites. Every assertion below is
 * therefore red on the parent, not merely unrun.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_FEED_ALL_TIME,
  DEFAULT_HIDE_NO_CONDITION,
  FEED_ALL_TIME_STORAGE_KEY,
  ONLY_DETAILED_STORAGE_KEY,
  feedAllTimePreferenceOrDefault,
  feedDaysParam,
  readFeedAllTimePreference,
  readOnlyDetailedPreference,
  writeFeedAllTimePreference,
} from "./feedDefaults";
import { describeWindowCollapse, describeWindowTooltip, windowToggleLabel } from "./feedWindowAge";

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

/**
 * Comments are stripped before every source assertion, exactly as `feedLabels.test.ts` does:
 * this card's own notes quote the initialiser it replaced, so a raw substring search would
 * fail on the explanation rather than on the code. Newlines are preserved so a reported line
 * still points at the real one.
 */
const stripComments = (source: string): string => {
  const blank = (text: string): string => text.replace(/[^\n]/g, "");
  return source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, blank)
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/^[ \t]*\/\/.*$/gm, "");
};

const app = stripComments(readFileSync(resolve(srcRoot, "App.tsx"), "utf8"));

check("T138 App.tsx was read", app.length > 1000, "App.tsx missing");

// ---------------------------------------------------------------------------
// 1. ASK 1 — `feedAllTime`: no key reads ALL TIME; only an explicit `0` narrows
// ---------------------------------------------------------------------------

equal("T138 the default is all time, as the owner asked", DEFAULT_FEED_ALL_TIME, true);

/**
 * The four cases the card names, plus the ones a corrupt read can actually produce. A missing
 * key is the *fresh browser* case: this is the assertion that makes a cold load ask the
 * server for `days=all`.
 */
equal("T138 a fresh browser (no key) shows all time", readFeedAllTimePreference(null), true);
equal("T138 an absent value shows all time", readFeedAllTimePreference(undefined), true);
equal("T138 an explicit 1 shows all time", readFeedAllTimePreference("1"), true);
equal("T138 an explicit 0 keeps last 30 days", readFeedAllTimePreference("0"), false);
equal("T138 a corrupt value falls back to all time", readFeedAllTimePreference("banana"), true);
equal("T138 an empty string is corrupt, so all time", readFeedAllTimePreference(""), true);
equal("T138 a truncated write is corrupt, so all time", readFeedAllTimePreference("["), true);
equal("T138 a stringified object is corrupt, so all time", readFeedAllTimePreference("[object Object]"), true);
equal("T138 an out-of-band number cannot narrow the feed", readFeedAllTimePreference("-1"), true);
equal("T138 a JSON boolean is tolerated (`true`)", readFeedAllTimePreference("true"), true);
equal("T138 a JSON boolean is tolerated (`false`)", readFeedAllTimePreference("false"), false);
equal("T138 surrounding whitespace does not hide the choice", readFeedAllTimePreference(" 0 "), false);
equal("T138 a quoted 0 does not hide the choice", readFeedAllTimePreference('"0"'), false);

check(
  "T138 no unreadable value can ever narrow the feed — the rule is biased to `all time`",
  ["", " ", "null", "undefined", "NaN", "{}", "[]", "0.0", "00", "1x", "ALL", "no"].every(
    (raw) => readFeedAllTimePreference(raw) === DEFAULT_FEED_ALL_TIME
  ),
  "a corrupt value returned `false`"
);

/** The same rule behind a reader that cannot throw: `localStorage` itself may. */
equal(
  "T138 a throwing localStorage reads as the default, not as 30 days",
  feedAllTimePreferenceOrDefault(() => {
    throw new Error("SecurityError: the operation is insecure");
  }),
  true
);
equal("T138 and a working reader still reports the stored 0", feedAllTimePreferenceOrDefault(() => "0"), false);

/** What the toggle writes must be what the initialiser reads, or a reload flips it back. */
equal(
  "T138 the toggle's writer round-trips through the same reader (on)",
  readFeedAllTimePreference(writeFeedAllTimePreference(true)),
  true
);
equal(
  "T138 the toggle's writer round-trips through the same reader (off)",
  readFeedAllTimePreference(writeFeedAllTimePreference(false)),
  false
);
equal("T138 the stored key is the one the browser already holds", FEED_ALL_TIME_STORAGE_KEY, "fi_feed_all_time");

// ---------------------------------------------------------------------------
// 2. ASK 1 — the request's `days` follows `feedAllTime`, and is `all` on a fresh profile
// ---------------------------------------------------------------------------

equal("T138 all time sends `days=all`", feedDaysParam(true), "all");
equal("T138 last-30-days sends `days=30`", feedDaysParam(false), "30");
equal(
  "T138 a fresh profile's FIRST request is `days=all` (the initialiser feeds the first sync)",
  feedDaysParam(readFeedAllTimePreference(null)),
  "all"
);
check(
  "T138 `feedDaysParam` is the only mapping: one call site for the rows, one for the count",
  (app.match(/days: feedDaysParam\(allTime\)/g) ?? []).length === 2,
  `found ${(app.match(/days: feedDaysParam\(allTime\)/g) ?? []).length} call site(s), expected 2`
);
check(
  "T138 the old inline ternary is gone — a request cannot disagree with the toggle",
  app.indexOf('allTime ? "all" : "30"') === -1,
  'App.tsx still builds `days` inline as `allTime ? "all" : "30"`'
);

// ---------------------------------------------------------------------------
// 3. ASK 1 — the initialiser is what the first request reads (§T138 item 2)
// ---------------------------------------------------------------------------

check(
  "T138 the all-time state is initialised through the tested reader",
  app.indexOf("feedAllTimePreferenceOrDefault(") >= 0,
  "App.tsx does not call feedAllTimePreferenceOrDefault()"
);
check(
  'T138 and the old `=== "1"` reader — which made an absent key mean 30 days — is gone',
  app.indexOf('localStorage.getItem("fi_feed_all_time")') === -1,
  'App.tsx still reads localStorage for "fi_feed_all_time" inline'
);
check(
  "T138 the storage key is named once, in the module, not re-typed at each call site",
  app.indexOf('"fi_feed_all_time"') === -1 && app.indexOf("FEED_ALL_TIME_STORAGE_KEY") >= 0,
  'App.tsx still spells "fi_feed_all_time" by hand'
);
check(
  "T138 the toggle persists through the key constant (so writer and reader cannot drift)",
  (app.match(/FEED_ALL_TIME_STORAGE_KEY/g) ?? []).length >= 2,
  `${(app.match(/FEED_ALL_TIME_STORAGE_KEY/g) ?? []).length} use(s)`
);
check(
  "T138 there is ONE initialiser, and it cannot request the other window first (§T138 item 2)",
  (app.match(/useState<boolean>\(\(\) => feedAllTimePreferenceOrDefault\(\)\)/g) ?? []).length === 1 &&
    app.indexOf("feedAllTimePreferenceOrDefault(() =>") === -1,
  "the initialiser's shape moved, so the first paint's window cannot be read off the source"
);

// ---------------------------------------------------------------------------
// 4. ASK 1 — the label agrees with the default (the §T129 defect class)
// ---------------------------------------------------------------------------

/**
 * A label naming a set the code did not fetch is the §T129 bug. With the default flipped, a
 * fresh paint must read `Showing all time` — and that is the label of the *state*
 * (`windowToggleLabel(true)`, §T137's rename), so the two halves are pinned against one
 * constant rather than against a string somebody reads off a screenshot.
 */
equal(
  "T138 a fresh paint's toggle reads `Showing all time`, because that is the window it fetched",
  windowToggleLabel(DEFAULT_FEED_ALL_TIME),
  "Showing all time"
);
equal(
  "T138 and the other state still says what it is (§T137's pair, not reverted)",
  windowToggleLabel(!DEFAULT_FEED_ALL_TIME),
  "Showing last 30 days"
);

// ---------------------------------------------------------------------------
// 5. ASK 2 — `hideNoCondition` defaults to FALSE, and it must stay that way (§T22)
// ---------------------------------------------------------------------------

/**
 * **The regression guard the card was written for.** §T22: this key once defaulted to `true`,
 * which hid every one of the ~4.9k Mercari rows (its search cards carry no condition), and the
 * key name carries `_v2` because a persisted `true` outlived the default change once already.
 * The owner's *"show regardless if have condition info by default"* is therefore already
 * satisfied by `false`; `true` is the defect, not the fix.
 */
equal("T138 (ask 2) showing rows with no condition info is the default", DEFAULT_HIDE_NO_CONDITION, false);
equal("T138 (ask 2) a fresh browser hides nothing", readOnlyDetailedPreference(null), false);
equal("T138 (ask 2) an absent value hides nothing", readOnlyDetailedPreference(undefined), false);
equal("T138 (ask 2) a stored `false` hides nothing", readOnlyDetailedPreference("false"), false);
equal("T138 (ask 2) a stored `true` is honoured — the chip still works", readOnlyDetailedPreference("true"), true);
equal("T138 (ask 2) a corrupt value hides nothing", readOnlyDetailedPreference("{"), false);
equal("T138 (ask 2) `null` hides nothing", readOnlyDetailedPreference("null"), false);
equal("T138 (ask 2) a truthy non-boolean does not hide rows", readOnlyDetailedPreference("1"), false);
equal("T138 (ask 2) an array does not hide rows", readOnlyDetailedPreference("[true]"), false);
equal("T138 (ask 2) the versioned key is the one §T22 shipped", ONLY_DETAILED_STORAGE_KEY, "fi_only_detailed_v2");

check(
  "T138 (ask 2) App.tsx initialises the chip through the tested reader",
  app.indexOf("onlyDetailedPreferenceOrDefault(") >= 0,
  "App.tsx does not call onlyDetailedPreferenceOrDefault()"
);
check(
  "T138 (ask 2) the chip's initialiser reads the rule, not a bare `false`",
  app.indexOf("useState<boolean>(() => onlyDetailedPreferenceOrDefault())") >= 0,
  "the initialiser's shape moved"
);
check(
  "T138 (ask 2) and the retired key names are not re-typed in App.tsx",
  app.indexOf('"fi_only_detailed"') === -1 && app.indexOf('"fi_hide_no_condition"') === -1,
  "App.tsx still spells a retired Only-Detailed key by hand"
);
/**
 * The two reset paths are part of the same default: a button named `Reset all` that switches a
 * narrowing ON is not a reset, and §T54's own comment on the line beside it says a reset
 * "restores the DEFAULT". Before this card both paths called `setHideNoCondition(true)`, i.e.
 * one press of `Reset all` silently hid every consignment row with no condition.
 */
check(
  "T138 (ask 2) no reset path turns the chip ON — a reset restores the default, it does not narrow",
  app.indexOf("setHideNoCondition(true)") === -1,
  "App.tsx still calls setHideNoCondition(true)"
);
/**
 * **§T144 re-cut the count from 2 to 1, and the number that matters is unchanged.**
 *
 * §T138 found TWO reset paths and pinned both, because *"a fix applied to one of a pair"* is the
 * defect it was closing. One of the two was the `Reset all` button inside the `Active filters:`
 * footer row, which §T144 deletes outright (the owner: *"remove the footer pills entirely"*), so
 * there is now exactly **one** reset path in the file — the empty state's `Clear All Filters` — and
 * it still restores the default. Asserting 2 would be asserting that a deleted button exists.
 *
 * What is NOT relaxed: the *"no path turns it ON"* check above still runs over the whole file, so
 * a future reset added anywhere is covered by the rule even though this count no longer counts it,
 * and the surviving path is named rather than merely counted.
 */
equal(
  "T144 one reset path survives the footer deletion — and it uses the default constant",
  (app.match(/setHideNoCondition\(DEFAULT_HIDE_NO_CONDITION\)/g) ?? []).length,
  1
);
check(
  "T144 …and it is the empty state's own reset, not a leftover elsewhere",
  /setHideNoCondition\(DEFAULT_HIDE_NO_CONDITION\);[\s\S]{0,1200}?Clear All Filters/.test(app),
  "the surviving reset is not the empty state's"
);

// ---------------------------------------------------------------------------
// 6. The honest-empty case (§T138 item 5), on the numbers the live table published
// ---------------------------------------------------------------------------

/**
 * The live table on 2026-12-11: `total` 100,578 over a 41.84-day span, of which 51,473 were
 * first seen inside 30 days. With **all time** as the default the two modes genuinely differ,
 * so `describeWindowCollapse()` must stay silent — there is nothing to explain when the wider
 * window is the one being shown; the sentence that belongs there is the **delta**.
 */
const liveAge = {
  total: 100578,
  within_30_days: 51473,
  oldest_first_seen_at: "2026-10-30 09:00:50",
  newest_first_seen_at: "2026-12-11 05:05:39",
  span_days: 41.84,
  source: "listings",
};

equal(
  "T138 (item 5) an all-time fresh load explains nothing as a collapse — the windows differ",
  describeWindowCollapse(liveAge, 180),
  ""
);
check(
  "T138 (item 5) the all-time tooltip states the difference instead, with the server's count",
  describeWindowTooltip(true, liveAge, 180).indexOf("49,105 rows are older than 30 days") >= 0,
  describeWindowTooltip(true, liveAge, 180)
);
check(
  "T138 (item 5) and it never claims the two windows hold the same items while they do not",
  describeWindowTooltip(true, liveAge, 180).indexOf("both windows contain the same items") === -1,
  describeWindowTooltip(true, liveAge, 180)
);

/**
 * The one case where the collapse sentence *does* fire under the new default, recorded rather
 * than suppressed: a table younger than 30 days. It is true in both modes (that is why it is
 * worded as a comparison), it is the only thing that stops the toggle reading as broken when
 * pressing it cannot change a number (§T59), and §T137 pinned it in the all-time branch. This
 * card must not revert that, so the assertion records the behaviour instead of hiding it.
 */
const youngAge = {
  total: 52223,
  within_30_days: 52223,
  oldest_first_seen_at: "2026-10-30 09:00:50",
  newest_first_seen_at: "2026-11-12 09:00:50",
  span_days: 13,
  source: "listings",
};
check(
  "T138 (item 5) a table younger than 30 days still gets §T59's collapse sentence — in both modes",
  describeWindowCollapse(youngAge, 180) !== "" &&
    describeWindowTooltip(true, youngAge, 180).indexOf("both windows contain the same items") >= 0,
  "the collapse sentence vanished from the all-time side"
);

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`feedDefaults: ${failures.length} of ${checks} checks FAILED`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`feedDefaults: ${checks} checks passed`);