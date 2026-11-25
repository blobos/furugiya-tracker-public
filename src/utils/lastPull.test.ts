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
 */
import {
  advanceAge,
  describeLastPull,
  formatPullAge,
  formatPullStamp,
  parseStoredUtc,
  type LastPullEntry,
  type LastPullPayload,
} from "./lastPull";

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
equal("the compact chip carries day, time and age", fresh.chip, "Tue 10 Nov, 07:34 · 2 hours ago");
equal("a never-pulled chip says never", describeLastPull(payload({ global: null })).chip, "never");
equal("an unreadable chip says unknown", describeLastPull(null).chip, "unknown");
equal("a fresh pull carries the age on its own", fresh.ageLabel, "2 hours ago");
equal("a fresh pull is not flagged", fresh.stale, false);
equal("a fresh pull has no stale note", fresh.staleNote, "");
equal("a fresh pull is known", fresh.known, true);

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