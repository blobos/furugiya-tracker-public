/**
 * Offline assertions for the "last pull" label (TASKS.md §T68).
 *
 * Same shape as `fxFreshness.test.ts` / `feedWindowAge.test.ts` — pure data in, pure data
 * out, no DOM, no runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/lastPull.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as the `check` gate.
 *
 * The defect these pin, in the order the card asks for it:
 *
 *   * `test_the_stored_stamp_is_read_as_utc` — `2026-11-10 09:34:00` is an instant, and it is
 *     the instant the server meant, not whatever the viewer's clock calls it (acceptance d,
 *     proved with one example: UTC+08:00 must read 17:34, not 09:34);
 *   * `test_the_age_is_written_in_words_at_every_boundary` — seconds, minutes, hours, days,
 *     and an unknown age that never says "just now" (acceptance b);
 *   * `test_the_sentence_flags_a_stale_pull` — the stale verdict is the server's, and it
 *     comes with words rather than a colour (acceptance c);
 *   * `test_the_server_clock_is_what_advances_the_label` — the label advances from
 *     `server_now`, so a browser clock that is wrong cannot move it.
 *
 * §T146 added the chip's two faces and the toggle's breakpoint: the chip prints the AGE, the exact
 * time is its second face, and only a viewport at or above `PHONE_MAX_WIDTH` is offered the press.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  advanceAge,
  describeLastPull,
  formatPullAge,
  formatPullStamp,
  lastPullChipAriaLabel,
  lastPullChipFaces,
  lastPullChipText,
  lastPullChipTitle,
  lastPullHasTwoFaces,
  parseStoredUtc,
  type LastPullEntry,
  type LastPullPayload,
} from "./lastPull";

const here = dirname(fileURLToPath(import.meta.url));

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
// test_the_stored_stamp_is_read_as_utc
// ---------------------------------------------------------------------------

const stored = parseStoredUtc("2026-11-10 09:34:00");
check("the stored text parses", stored !== null);
equal(
  "the stored text is UTC, not local",
  stored?.getTime(),
  Date.UTC(2026, 10, 10, 9, 34, 0)
);
equal("a padded stamp parses too", parseStoredUtc(" 2026-11-10 09:34:00 "), stored);
equal("an ISO stamp with an offset is left alone", parseStoredUtc("2026-11-10T09:34:00+00:00"), stored);
equal("a Z stamp is left alone", parseStoredUtc("2026-11-10T09:34:00Z"), stored);

equal("empty is unknown", parseStoredUtc(""), null);
equal("null is unknown", parseStoredUtc(null), null);
equal("garbage is unknown", parseStoredUtc("not a timestamp"), null);

// The acceptance-(d) example, in one line: the same instant, two zones, one right
// answer each. The bug was reading the UTC text as if it were already local.
equal("UTC renders 09:34", formatPullStamp("2026-11-10 09:34:00", { timeZone: "UTC" }), "Tue 10 Nov, 09:34");
equal(
  "the same instant in Hong Kong renders 17:34",
  formatPullStamp("2026-11-10 09:34:00", { timeZone: "Asia/Hong_Kong" }),
  "Tue 10 Nov, 17:34"
);
equal(
  "and in Tokyo it is 18:34",
  formatPullStamp("2026-11-10 09:34:00", { timeZone: "Asia/Tokyo" }),
  "Tue 10 Nov, 18:34"
);
equal("an unreadable stamp renders nothing", formatPullStamp("nope"), "");
equal("a midnight stamp keeps the 00 hour", formatPullStamp("2026-11-10 00:05:00", { timeZone: "UTC" }), "Tue 10 Nov, 00:05");

// ---------------------------------------------------------------------------
// test_the_age_is_written_in_words_at_every_boundary
// ---------------------------------------------------------------------------

equal("0s is 'just now'", formatPullAge(0), "just now");
equal("9s is still 'just now'", formatPullAge(9), "just now");
equal("10s starts the seconds tier", formatPullAge(10), "10 seconds ago");
equal("59s is the last second", formatPullAge(59), "59 seconds ago");
equal("60s is a minute", formatPullAge(60), "1 minute ago");
equal("90s does not round up to two", formatPullAge(90), "1 minute ago");
equal("59 minutes stays in minutes", formatPullAge(59 * 60 + 59), "59 minutes ago");
equal("60 minutes is an hour", formatPullAge(60 * 60), "1 hour ago");
equal("23h 59m stays in hours", formatPullAge(23 * 3600 + 3599), "23 hours ago");
equal("24h is a day", formatPullAge(24 * 3600), "1 day ago");
equal("2 days, as the card words it", formatPullAge(2 * 86400), "2 days ago");
equal("fractional seconds are floored", formatPullAge(125.9), "2 minutes ago");

// The rule that matters: an unreadable age must never read as fresh. "just now" for a
// timestamp nobody could parse is the plausible-lie this card exists to remove.
equal("a null age is unknown", formatPullAge(null), "age unknown");
equal("an undefined age is unknown", formatPullAge(undefined), "age unknown");
equal("a NaN age is unknown", formatPullAge(NaN), "age unknown");
equal("a negative age is unknown", formatPullAge(-1), "age unknown");
check("an unknown age never says 'just now'", formatPullAge(null) !== "just now");

// ---------------------------------------------------------------------------
// test_the_server_clock_is_what_advances_the_label
// ---------------------------------------------------------------------------

const serverNow = "2026-11-10 09:34:00";
const measuredAt = Date.UTC(2026, 10, 10, 9, 34, 0);

equal("at the moment of the fetch the age is the server's", advanceAge(serverNow, 7200, measuredAt), 7200);
equal("30 s later it is 30 s older", advanceAge(serverNow, 7200, measuredAt + 30_000), 7230);
equal("an hour later it is an hour older", advanceAge(serverNow, 7200, measuredAt + 3_600_000), 10800);
equal(
  "only the elapsed time matters, not the absolute clock",
  (advanceAge(serverNow, 7200, measuredAt + 3_600_000) ?? 0) -
    (advanceAge(serverNow, 7200, measuredAt) ?? 0),
  3600
);
equal("a browser behind the server cannot go negative", advanceAge(serverNow, 5, measuredAt - 3_600_000), 0);
equal("an unknown age stays unknown", advanceAge(serverNow, null, measuredAt), null);
equal("an unreadable server clock makes it unknown", advanceAge("garbage", 7200, measuredAt), null);

// ---------------------------------------------------------------------------
// test_the_sentence_flags_a_stale_pull
// ---------------------------------------------------------------------------

const entry = (overrides: Partial<LastPullEntry> = {}): LastPullEntry => ({
  finished_at: "2026-11-10 07:34:00",
  started_at: "2026-11-10 05:34:00",
  platform: "all",
  status: "completed",
  total_found: 421,
  new_items: 12,
  age_seconds: 2 * 3600,
  stale: false,
  ...overrides,
});

const payload = (overrides: Partial<LastPullPayload> = {}): LastPullPayload => ({
  server_now: serverNow,
  source: "scan_runs",
  stale_after_seconds: 26 * 3600,
  global: entry(),
  by_platform: {},
  ...overrides,
});

const fresh = describeLastPull(payload(), { timeZone: "UTC", nowMs: measuredAt });
equal("a fresh pull reads day, time and time-since", fresh.text, "Last pull: Tue 10 Nov, 07:34 (2 hours ago)");
/**
 * **§T146 re-cut this assertion; it inverted it.** §T68 pinned the chip as `stamp · age`, and the
 * owner's 2026-12-14 instruction is *"Reduce last pull to x hours ago instead of exact date."*
 * So the chip is the AGE and the stamp moves to the tooltip and to the desktop toggle's second
 * face — which is why the two assertions below are a pair: the age is what prints, the exact time
 * is still carried, and neither may go missing.
 */
equal("the compact chip is the AGE, not a date (§T146)", fresh.chip, "2 hours ago");
check(
  "...and it carries no weekday stamp at all (§T146)",
  !/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/.test(fresh.chip) && !/\d{2}:\d{2}/.test(fresh.chip),
  fresh.chip
);
equal("the exact time is still carried, for the toggle's other face", fresh.stamp, "Tue 10 Nov, 07:34");
equal("a never-pulled chip says never", describeLastPull(payload({ global: null })).chip, "never");
equal("an unreadable chip says unknown", describeLastPull(null).chip, "unknown");
equal("a fresh pull carries the age on its own", fresh.ageLabel, "2 hours ago");
equal("a fresh pull is not flagged", fresh.stale, false);
equal("a fresh pull has no stale note", fresh.staleNote, "");
equal("a fresh pull is known", fresh.known, true);

// ---------------------------------------------------------------------------
// §T146 — the two faces, and who may toggle between them.
//
// The rule the card asks for is *"a real `<button>` with `aria-pressed` only at/above the desktop
// breakpoint; below it the chip is static text"*. All of that is decided HERE, in pure data, so the
// component only has to render the answer — and the answer is asserted without a DOM.
// ---------------------------------------------------------------------------
equal("§T146 the chip's first face is its age", lastPullChipFaces(fresh).age, "2 hours ago");
equal("§T146 the chip's second face is the exact time", lastPullChipFaces(fresh).exact, "Tue 10 Nov, 07:34");
equal("§T146 the default text is the age", lastPullChipText(fresh, false), "2 hours ago");
equal("§T146 the toggled text is the exact time", lastPullChipText(fresh, true), "Tue 10 Nov, 07:34");
check("§T146 there are two faces to toggle between", lastPullHasTwoFaces(fresh));

equal(
  "§T146 asking for the exact face cannot print a blank chip",
  lastPullChipText(describeLastPull(payload({ global: null })), true),
  "never"
);
check(
  "§T146 a never-pulled chip has nothing to toggle to",
  !lastPullHasTwoFaces(describeLastPull(payload({ global: null })))
);
check("§T146 an unreadable chip has nothing to toggle to", !lastPullHasTwoFaces(describeLastPull(null)));
equal(
  "§T146 ...and its one face still says why",
  lastPullChipText(describeLastPull(null), true),
  "unknown"
);

/**
 * The tooltip is the width-independent half of §T146's *"a reader must still be able to learn the
 * exact time at every width"*: it carries BOTH halves on whichever face is showing, so a phone
 * (static text) loses nothing.
 */
check(
  "§T146 the chip's title carries the exact time AND the age, on either face",
  /Tue 10 Nov, 07:34/.test(lastPullChipTitle(fresh)) && /2 hours ago/.test(lastPullChipTitle(fresh)),
  lastPullChipTitle(fresh)
);
check(
  "§T146 the button's aria-label names the face you are on and the one a press reaches",
  /2 hours ago/.test(lastPullChipAriaLabel(fresh, false)) &&
    /exact time/.test(lastPullChipAriaLabel(fresh, false)) &&
    /Tue 10 Nov, 07:34/.test(lastPullChipAriaLabel(fresh, true)) &&
    /time since/.test(lastPullChipAriaLabel(fresh, true)),
  `${lastPullChipAriaLabel(fresh, false)} / ${lastPullChipAriaLabel(fresh, true)}`
);

/**
 * **§T154 re-cut this block; it deleted the width gate, it did not move it.** §T146 pinned
 * `canToggleLastPull(width)` — a desktop-only press with `PHONE_MAX_WIDTH` imported. The owner
 * then asked for the choice as a **stored preference at both widths**, so the gate has no
 * surviving caller and is deleted with its constant (§T126's dead-export rule). What still
 * holds, and is pinned here instead: the module no longer imports `columns` at all, and the
 * two faces survive unchanged — `lastPullChipText(sentence, showExact)` still picks the face,
 * with `showExact` now supplied by `lastPullDisplay.ts`'s preference.
 */
check(
  "§T154 lastPull.ts no longer spells (or imports) a breakpoint — the preference replaced the gate",
  !/PHONE_MAX_WIDTH/.test(readFileSync(resolve(here, "lastPull.ts"), "utf8")) &&
    !/canToggleLastPull/.test(readFileSync(resolve(here, "lastPull.ts"), "utf8")),
  "the deleted §T146 toggle rule is back"
);

const later = describeLastPull(payload(), { timeZone: "UTC", nowMs: measuredAt + 3_600_000 });
equal("the label moves with the clock, not with the payload", later.text, "Last pull: Tue 10 Nov, 07:34 (3 hours ago)");

const stale = describeLastPull(
  payload({
    server_now: "2026-11-10 09:34:00",
    global: entry({ finished_at: "2026-11-08 17:34:00", age_seconds: 40 * 3600, stale: true }),
  }),
  { timeZone: "UTC", nowMs: measuredAt }
);
equal("a stale pull still shows the time", stale.text, "Last pull: Sun 8 Nov, 17:34 (1 day ago)");
equal("a stale pull is flagged", stale.stale, true);
check("the flag comes with words, not just a colour", stale.staleNote.includes("26 h"), stale.staleNote);
check("...and says why it matters", stale.staleNote.includes("daily"), stale.staleNote);

const noStamp = describeLastPull(
  payload({ global: entry({ finished_at: "", age_seconds: null }) }),
  { timeZone: "UTC", nowMs: measuredAt }
);
check("an unreadable stamp prints no fake time", noStamp.text.startsWith("Last pull: age unknown"), noStamp.text);
check("...and no age it cannot compute", noStamp.ageLabel === "", noStamp.ageLabel);
equal("an unreadable stamp is not called stale", noStamp.stale, false);

equal(
  "no finished pull is said out loud",
  describeLastPull(payload({ global: null }), { timeZone: "UTC", nowMs: measuredAt }).text,
  "Last pull: never — no pull has finished yet"
);
check(
  "an unavailable table says so",
  describeLastPull(payload({ source: "unavailable" })).text.includes("unavailable")
);
check(
  "a missing payload says so",
  describeLastPull(null).text.includes("unreadable")
);

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\nlastPull: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} lastPull assertion(s) failed`);
}

console.log(`lastPull: ${checks} checks passed`);