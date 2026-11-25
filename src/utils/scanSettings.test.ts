/**
 * Offline assertions for the Options page's Scan schedule card (TASKS.md §T78).
 *
 * Same shape as `retentionSettings.test.ts` / `soldState.test.ts` -- pure data in, pure
 * data out, no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/scanSettings.test.ts
 *
 * **What this pins.** The card exists because the daemon quietly swept once a day and
 * nothing on screen said so. Two things must therefore be true of the words: the cadence
 * on the page must be the cadence the daemon keeps (`sweepsPerFull` is the port of
 * `scan_schedule.sweeps_per_full_resweep`, and both sides assert 28), and the two
 * schedules must be separately editable, not one combined control. The backend half
 * (`python_app/tests/test_scan_schedule.py`) proves the schedule; this file proves the
 * **words**, because the words are what a user acts on.
 *
 * **The failing-first proof.** On the parent tree there was no `scanSettings.ts`, no
 * `scan.*` payload, and the daemon's cadence appeared in `src/` nowhere at all -- every
 * expectation below fails by import error there, and the card's §4 evidence says so.
 */
import {
  SCAN_FIELD_ORDER,
  SCAN_GROUPS,
  applyWords,
  describeCadence,
  describePreferredHour,
  draftFor,
  envLine,
  formatDial,
  hourWords,
  scanPayload,
  sourceWords,
  sweepsPerFull,
  validateScanValue,
  valueFromDraft,
  type ScanField,
  type ScanSettings,
} from "./scanSettings";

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

const field = (name: keyof ScanSettings, over: Partial<ScanField> = {}): ScanField => {
  const base: Record<keyof ScanSettings, Partial<ScanField>> = {
    scan_interval_hours: {
      kind: "hours",
      unit: "hours",
      label: "Incremental (cheap) sweep interval",
      minimum: 0.25,
      maximum: 168,
      nullable: false,
      value: 6,
      env_default: 6,
      env_var: "SCAN_INTERVAL_HOURS",
    },
    incremental_preferred_hour: {
      kind: "hour",
      unit: "",
      label: "Incremental sweep preferred hour",
      minimum: 0,
      maximum: 23,
      nullable: true,
      value: null,
      env_default: null,
      env_var: "INCREMENTAL_PREFERRED_HOUR",
    },
    full_resweep_every_days: {
      kind: "days",
      unit: "days",
      label: "Full resweep cadence",
      minimum: 1,
      maximum: 90,
      nullable: false,
      value: 7,
      env_default: 7,
      env_var: "FULL_RESWEEP_EVERY_DAYS",
    },
    full_preferred_hour: {
      kind: "hour",
      unit: "",
      label: "Full resweep preferred hour",
      minimum: 0,
      maximum: 23,
      nullable: true,
      value: null,
      env_default: null,
      env_var: "FULL_PREFERRED_HOUR",
    },
  };
  return {
    name: name as ScanField["name"],
    key: `scan.${name}`,
    namespace: "scan",
    implemented: true,
    affects: "",
    overridden: false,
    live: true,
    scope: "",
    ...base[name],
    ...over,
  } as ScanField;
};

const defaultScan = (over: Partial<ScanSettings> = {}): ScanSettings => ({
  scan_interval_hours: field("scan_interval_hours"),
  incremental_preferred_hour: field("incremental_preferred_hour"),
  full_resweep_every_days: field("full_resweep_every_days"),
  full_preferred_hour: field("full_preferred_hour"),
  ...over,
});

// ---------------------------------------------------------------------------
// 1. The count is the daemon's count (both sides assert 28 for 6 h / 7 days)
// ---------------------------------------------------------------------------
equal("6 h / 7 days is every 28th sweep", sweepsPerFull(6, 7), 28);
equal("2 h / 7 days is every 84th sweep", sweepsPerFull(2, 7), 84);
equal("6 h / 3 days is every 12th sweep", sweepsPerFull(6, 3), 12);
equal("6 h / 1 day is every 4th sweep", sweepsPerFull(6, 1), 4);
equal("a sub-interval cadence collapses to 1", sweepsPerFull(24, 0.5), 1);
equal("a zero interval cannot divide", sweepsPerFull(0, 7), 1);

// ---------------------------------------------------------------------------
// 2. The cadence sentence, with the arithmetic stated
// ---------------------------------------------------------------------------
const cadence = describeCadence(defaultScan());
equal("interval", cadence.intervalHours, 6);
equal("everyDays", cadence.everyDays, 7);
equal("sweepsPerFull", cadence.sweepsPerFull, 28);
check(
  "the sentence names both schedules and the count",
  cadence.sentence ===
    "A cheap sweep every 6 hours; every 28th sweep is a full resweep (every 7 days).",
  cadence.sentence
);
check(
  "1 hour is not '1 hours'",
  describeCadence(
    defaultScan({ scan_interval_hours: field("scan_interval_hours", { value: 1 }) })
  ).sentence.includes("every 1 hour;")
);
check(
  "a cadence shorter than the interval says every sweep is full",
  describeCadence(
    defaultScan({
      scan_interval_hours: field("scan_interval_hours", { value: 24 }),
      full_resweep_every_days: field("full_resweep_every_days", { value: 0.5 }),
    })
  ).sentence.startsWith("Every sweep is a full resweep")
);

// ---------------------------------------------------------------------------
// 3. The two preferred hours are separate schedules, and the words say the rule
// ---------------------------------------------------------------------------
equal("no preference", hourWords(null), "no preferred hour");
equal("padded hour", hourWords(9), "09:00 local");
check(
  "an unset hour says the sweep runs as due",
  describePreferredHour(null).startsWith("No preferred hour"),
  describePreferredHour(null)
);
check(
  "a set hour says it can only delay",
  describePreferredHour(18).includes("never pulled earlier than the interval"),
  describePreferredHour(18)
);
equal(
  "the groups are the two schedules, each with its own frequency and hour",
  SCAN_GROUPS.map((g) => [g.frequency, g.hour]),
  [
    ["scan_interval_hours", "incremental_preferred_hour"],
    ["full_resweep_every_days", "full_preferred_hour"],
  ]
);
equal("four fields, in render order", SCAN_FIELD_ORDER, [
  "scan_interval_hours",
  "incremental_preferred_hour",
  "full_resweep_every_days",
  "full_preferred_hour",
]);

// ---------------------------------------------------------------------------
// 4. Validation names the field and its bound
// ---------------------------------------------------------------------------
equal("6 h is fine", validateScanValue(field("scan_interval_hours"), "6"), null);
equal("a decimal interval is fine", validateScanValue(field("scan_interval_hours"), "2.5"), null);
check(
  "0.1 h is below the floor and the sentence says so",
  (validateScanValue(field("scan_interval_hours"), "0.1") || "").includes("at least 0.25"),
  String(validateScanValue(field("scan_interval_hours"), "0.1"))
);
check(
  "a non-number is refused with its text quoted",
  (validateScanValue(field("scan_interval_hours"), "six") || "").includes('"six"'),
  String(validateScanValue(field("scan_interval_hours"), "six"))
);
check(
  "an empty required field is refused",
  (validateScanValue(field("scan_interval_hours"), "") || "").includes("needs a number"),
  String(validateScanValue(field("scan_interval_hours"), ""))
);
equal(
  "an empty preferred hour is 'no preference'",
  validateScanValue(field("full_preferred_hour"), ""),
  null
);
check(
  "hour 24 is refused by its maximum",
  (validateScanValue(field("full_preferred_hour"), "24") || "").includes("at most 23"),
  String(validateScanValue(field("full_preferred_hour"), "24"))
);
check(
  "a fractional hour is refused",
  (validateScanValue(field("full_preferred_hour"), "9.5") || "").includes("whole hour"),
  String(validateScanValue(field("full_preferred_hour"), "9.5"))
);
check(
  "90 days is the ceiling",
  (validateScanValue(field("full_resweep_every_days"), "91") || "").includes("at most 90"),
  String(validateScanValue(field("full_resweep_every_days"), "91"))
);

// ---------------------------------------------------------------------------
// 5. Drafts and the save body (the §T66 contract: only what changed)
// ---------------------------------------------------------------------------
equal("draft of a value", draftFor(field("scan_interval_hours")), "6");
equal("draft of no preference", draftFor(field("full_preferred_hour")), "");
equal("value of an empty draft", valueFromDraft(""), null);
equal("value of a draft", valueFromDraft(" 9 "), 9);
equal("formatDial trims", formatDial(6), "6");
equal("formatDial keeps a half", formatDial(2.5), "2.5");
equal("formatDial of unset", formatDial(null), "--");

const scanned = defaultScan();
equal(
  "an untouched form sends nothing",
  scanPayload(scanned, {
    scan_interval_hours: "6",
    incremental_preferred_hour: "",
    full_resweep_every_days: "7",
    full_preferred_hour: "",
  }),
  {}
);
equal(
  "only the changed field is sent",
  scanPayload(scanned, {
    scan_interval_hours: "3",
    incremental_preferred_hour: "",
    full_resweep_every_days: "7",
    full_preferred_hour: "",
  }),
  { scan_interval_hours: 3 }
);
equal(
  "clearing a preferred hour sends null (hand it back to .env)",
  scanPayload(
    defaultScan({ full_preferred_hour: field("full_preferred_hour", { value: 5 }) }),
    { full_preferred_hour: "" }
  ),
  { full_preferred_hour: null }
);

// ---------------------------------------------------------------------------
// 6. Provenance and the restart question
// ---------------------------------------------------------------------------
equal("from .env", sourceWords(field("scan_interval_hours")), "from .env");
equal(
  "overridden",
  sourceWords(field("scan_interval_hours", { overridden: true })),
  "overridden"
);
equal(".env line", envLine(field("scan_interval_hours")), "SCAN_INTERVAL_HOURS = 6");
check(
  "no restart needed, and the page says why",
  applyWords().includes("no restart"),
  applyWords()
);

if (failures.length > 0) {
  console.error(`\nscanSettings: ${failures.length} of ${checks} checks FAILED\n`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`scanSettings: ${checks} checks passed`);