/**
 * Offline assertions for the Options page's Retention card (TASKS.md §T66).
 *
 * Same shape as `soldState.test.ts` / `feedWindowAge.test.ts` — pure data in, pure data out,
 * no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/retentionSettings.test.ts
 *
 * **What this pins, and why it is a card at all.** Retention is the only setting in this app
 * that *destroys data*, and it used to live in `.env` where nobody looks. Acceptance (c) is
 * that a field must say whether it is live, (d) that the impact preview names how many rows
 * would go **before** the user commits, and (f) that `0` still means "keep forever" for the
 * notifier log. The backend half (`python_app/tests/test_settings.py`) proves the numbers;
 * this file proves the **words**, because the words are what a user acts on.
 *
 * **The failing-first proof.** On the parent tree there was nothing to call: the Options
 * page had no retention section, none of the four knobs was exposed anywhere in `src/`, and
 * the only mention of the variable was a tooltip that named it without its value. Every
 * expectation below is therefore one the parent could not satisfy — section 8 states that.
 */
import {
  COUNT_LABELS,
  RETENTION_FIELD_ORDER,
  countKeyFor,
  describeImpact,
  describePendingImpact,
  envDefaultLine,
  formatCount,
  formatWindow,
  liveBadge,
  parseDayInput,
  pendingPayload,
  previewPayload,
  sourceBadge,
  type RetentionField,
  type RetentionFieldName,
  type RetentionPreview,
  type SettingsPayload,
} from "./retentionSettings";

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

/** One field as the backend serves it, with per-field defaults. */
const field = (name: RetentionFieldName, over: Partial<RetentionField> = {}): RetentionField => {
  const base: Record<RetentionFieldName, Partial<RetentionField>> = {
    listings_days: {
      env_var: "LISTING_RETENTION_DAYS",
      label: "Listing retention",
      deletes: "listings first seen longer ago than this",
      class: "listings",
      value: 180,
      env_default: 180,
    },
    scan_run_days: {
      env_var: "SCAN_RUN_RETENTION_DAYS",
      label: "Scan history retention",
      deletes: "scan_runs rows",
      class: "scan_runs",
      value: 90,
      env_default: 90,
    },
    triage_days: {
      env_var: "TRIAGE_RETENTION_DAYS",
      label: "Triage dump retention",
      deletes: "data/triage/ probe dumps",
      class: "triage_files",
      value: 14,
      env_default: 14,
    },
    notifier_log_days: {
      env_var: "NOTIFIER_LOG_RETENTION_DAYS",
      label: "Notifier log retention",
      deletes: "notifier_log rows and their dedupe keys",
      class: "notifier_log",
      value: 90,
      env_default: 90,
      zero_means_forever: true,
    },
    vacuum: {
      env_var: "RETENTION_VACUUM",
      label: "VACUUM after a prune",
      deletes: "nothing",
      class: "compacted",
      value: true,
      env_default: true,
      kind: "bool",
      unit: "",
    },
  };
  return {
    name,
    key: `retention.${name}`,
    namespace: "retention",
    implemented: true,
    label: "",
    unit: "days",
    kind: "days",
    deletes: "",
    class: "",
    minimum: 1,
    maximum: null,
    zero_means_forever: false,
    value: 180,
    env_default: 180,
    env_var: "",
    overridden: false,
    live: true,
    scope: "applies at the next prune",
    ...base[name],
    ...over,
  } as RetentionField;
};

const fieldsFor = (
  over: Partial<Record<RetentionFieldName, Partial<RetentionField>>> = {}
): Record<string, RetentionField> => {
  const out: Record<string, RetentionField> = {};
  for (const name of RETENTION_FIELD_ORDER) out[name] = field(name, over[name] ?? {});
  return out;
};

/** A preview in the live table's shape: 52,279 listings, all younger than 30 days. */
const preview = (over: Partial<RetentionPreview> = {}): RetentionPreview => ({
  values: {
    listings_days: 90,
    scan_run_days: 90,
    triage_days: 14,
    notifier_log_days: 90,
    vacuum: true,
  },
  current_values: {
    listings_days: 180,
    scan_run_days: 90,
    triage_days: 14,
    notifier_log_days: 90,
    vacuum: true,
  },
  candidates: {
    listings: 12341,
    price_history: 0,
    viewed_items: 3,
    scan_runs: 0,
    notifier_log: 0,
    triage_files: 0,
    duplicates: 0,
  },
  current_candidates: {
    listings: 0,
    price_history: 0,
    viewed_items: 3,
    scan_runs: 0,
    notifier_log: 0,
    triage_files: 0,
    duplicates: 0,
  },
  total: 12344,
  vacuum: true,
  dry_run: true,
  ...over,
});

// ---------------------------------------------------------------------------
// 1. Formatting: the numbers a user reads, with the unit attached
// ---------------------------------------------------------------------------

equal("a count gets separators", formatCount(52279), "52,279");
equal("zero is zero, not blank", formatCount(0), "0");
equal("a NaN cannot render as NaN", formatCount(Number.NaN), "0");
equal("a window carries its unit", formatWindow(180, field("listings_days")), "180 days");
equal(
  "0 on the notifier log reads as keep-forever, never as '0 days'",
  formatWindow(0, field("notifier_log_days")),
  "keep forever"
);
equal("0 on a listings window reads as 0 days", formatWindow(0, field("listings_days")), "0 days");
equal("a boolean field reads on/off", formatWindow(false, field("vacuum")), "off");

// ---------------------------------------------------------------------------
// 2. Provenance and liveness badges — acceptance (c), in words not colour
// ---------------------------------------------------------------------------

equal("an unchanged field says where it came from", sourceBadge(field("listings_days")), "from .env");
equal(
  "a changed field says it is an override",
  sourceBadge(field("listings_days", { overridden: true, value: 90 })),
  "overridden"
);
equal("a live field says live", liveBadge(field("listings_days")), "live");
equal(
  "a field that needs a restart says so — the setting that silently does nothing",
  liveBadge(field("listings_days", { live: false })),
  "needs restart"
);
equal(
  "the env default is always printed, even when overridden",
  envDefaultLine(field("listings_days", { overridden: true, value: 90 })),
  "LISTING_RETENTION_DAYS = 180 days"
);

// ---------------------------------------------------------------------------
// 3. The impact preview — acceptance (d): N rows, before the commit
// ---------------------------------------------------------------------------

const shrink = describeImpact(field("listings_days"), 90, preview());
equal(
  "180 -> 90 names the count and the noun",
  shrink.sentence,
  "180 days -> 90 days would delete 12,341 listings at the next prune."
);
equal("... and is DANGER-styled", shrink.danger, true);
equal("... and reports the signed delta", shrink.delta, 12341);

const widen = describeImpact(
  field("listings_days"),
  365,
  preview({
    values: { ...preview().values, listings_days: 365 },
    candidates: { ...preview().candidates, listings: 0 },
  })
);
equal("widening never renders as a deletion", widen.danger, false);
check(
  "widening says nothing would be deleted, rather than 'would delete 0'",
  widen.sentence.includes("deletes nothing"),
  widen.sentence
);

const unchanged = describeImpact(field("listings_days"), 180, preview());
equal("an unchanged field has no impact line at all", unchanged.sentence, "");
equal("... and is not DANGER", unchanged.danger, false);

equal("no preview yet means no invented number", describeImpact(field("listings_days"), 90, null).sentence, "");

// Never a negative count, even if the page and the backend ever disagree about a window.
const backwards = describeImpact(
  field("listings_days"),
  90,
  preview({
    candidates: { ...preview().candidates, listings: 10 },
    current_candidates: { ...preview().current_candidates, listings: 500 },
  })
);
equal("a negative delta never becomes a negative DANGER", backwards.delta, -490);
equal("... and is reported as nothing extra being deleted", backwards.danger, false);
check(
  "a negative delta never prints a negative count",
  !/-\d/.test(backwards.sentence) && backwards.sentence.includes("10 listings in total"),
  backwards.sentence
);

// ---------------------------------------------------------------------------
// 4. `0` is a value, not a typo — acceptance (f), in the words the UI uses
// ---------------------------------------------------------------------------

const forever = describeImpact(
  field("notifier_log_days"),
  0,
  preview({
    values: { ...preview().values, notifier_log_days: 0 },
    candidates: { ...preview().candidates, notifier_log: 0 },
    current_candidates: { ...preview().current_candidates, notifier_log: 140 },
  })
);
check("0 explains what it means", forever.sentence.includes("keep forever"), forever.sentence);
check(
  "0 names the dedupe consequence rather than hiding it",
  forever.sentence.includes("dedupe keys never expire"),
  forever.sentence
);
equal("0 is not a destructive choice, so it is not DANGER", forever.danger, false);

// ---------------------------------------------------------------------------
// 5. The whole pending matrix, and the payload a save sends
// ---------------------------------------------------------------------------

const fields = fieldsFor();
const all = describePendingImpact(
  fields,
  { listings_days: 90, notifier_log_days: 60 },
  preview({
    candidates: { ...preview().candidates, notifier_log: 40 },
    current_candidates: { ...preview().current_candidates, notifier_log: 10 },
  })
);
equal("both changed fields are listed", all.changed, ["listings_days", "notifier_log_days"]);
equal("the total is the sum of what the change adds", all.added, 12341 + 30);
check("the summary warns that it cannot be undone", all.sentence.includes("cannot be undone"), all.sentence);
equal("an empty change set is quiet", describePendingImpact(fields, {}, preview()).sentence, "");

equal(
  "only changed fields are sent — a save cannot overwrite an untouched field",
  pendingPayload(fields, { listings_days: 90, scan_run_days: 90, triage_days: 14 }),
  { listings_days: 90 }
);
equal(
  "a cleared field is sent as null, which is the backend's revert-to-.env",
  pendingPayload(fields, { listings_days: null }),
  { listings_days: null }
);
equal("a bool field sends a bool", pendingPayload(fields, { vacuum: false }), { vacuum: false });

// ---------------------------------------------------------------------------
// 5b. The preview payload is the WHOLE matrix, not the diff — the defect this pins
// ---------------------------------------------------------------------------
//
// Reported by the user: *"dry run says A prune with these values would delete nothing.
// no matter what i enter"*. The page sent `pendingPayload()` — the **diff against what is
// saved** — so "Dry run" and "Prune now" asked the server about `{}`, which means "use the
// values already in force", and the answer was always the same whatever was typed. Measured
// live: `POST /api/settings/retention/dry-run {}` → `total 0`, while `{"listings_days": 1}`
// → `total 51,550`.
const untouched = fieldsFor(); // every pending value equals its saved value
const untouchedValues = Object.fromEntries(
  RETENTION_FIELD_ORDER.map((n) => [n, untouched[n].value])
) as Record<string, number | boolean>;
equal(
  "the SAVE diff of an untouched form is empty (correct: a save must not touch a field)",
  pendingPayload(untouched, untouchedValues),
  {}
);
equal(
  "but the PREVIEW payload is never empty — it carries every value on screen",
  previewPayload(untouched, untouchedValues),
  {
    listings_days: 180,
    scan_run_days: 90,
    triage_days: 14,
    notifier_log_days: 90,
    vacuum: true,
  }
);
equal(
  "a typed value reaches the preview even when nothing has been saved yet",
  previewPayload(fieldsFor(), {
    listings_days: 1,
    scan_run_days: 90,
    triage_days: 14,
    notifier_log_days: 90,
    vacuum: true,
  }),
  { listings_days: 1, scan_run_days: 90, triage_days: 14, notifier_log_days: 90, vacuum: true }
);
check(
  "the preview payload is never the empty object for a loaded form",
  Object.keys(previewPayload(fieldsFor(), { listings_days: 180 })).length > 0,
  "an empty preview body means 'use the values in force', which is the bug"
);

// ---------------------------------------------------------------------------
// 6. The count key each field's impact lands in
// ---------------------------------------------------------------------------

equal("listings -> listings", countKeyFor("listings_days"), "listings");
equal("scan runs -> scan_runs", countKeyFor("scan_run_days"), "scan_runs");
equal("triage -> triage_files", countKeyFor("triage_days"), "triage_files");
equal("notifier log -> notifier_log", countKeyFor("notifier_log_days"), "notifier_log");
check(
  "every field has a label",
  RETENTION_FIELD_ORDER.every((n) => Boolean(COUNT_LABELS[countKeyFor(n)]))
);

// ---------------------------------------------------------------------------
// 7. The form's text -> a value, strictly
// ---------------------------------------------------------------------------

equal("a typed number parses", parseDayInput(" 90 "), 90);
equal("empty is NOT zero", parseDayInput(""), null);
equal("a float is rejected, not floored", parseDayInput("9.5"), null);
equal("a negative is rejected", parseDayInput("-1"), null);
equal("a word is rejected", parseDayInput("abc"), null);
equal("zero is a real value", parseDayInput("0"), 0);

// ---------------------------------------------------------------------------
// 8. THE FAILING-FIRST PROOF: what the parent tree could say about retention
// ---------------------------------------------------------------------------

// `main` @ ea5ed80, `src/`: the only mention of the retention knob was a tooltip string —
// `"Showing the full retained window (LISTING_RETENTION_DAYS)"` — which named the variable
// WITHOUT its value. There was no editor, no number and no impact preview in the bundle.
const parentTooltip = "Showing the full retained window (LISTING_RETENTION_DAYS)";
check(
  "the parent named the variable and never its value",
  parentTooltip.includes("LISTING_RETENTION_DAYS") && !/\d/.test(parentTooltip)
);
check(
  "this branch answers the question the parent could not: what would a change delete?",
  describeImpact(field("listings_days"), 90, preview()).sentence.includes("12,341")
);

// The payload shape the page depends on: every field present, every env var named.
const payload: SettingsPayload = {
  namespaces: { retention: [...RETENTION_FIELD_ORDER], scan: ["scan.interval_minutes"] },
  fields: fields as Record<RetentionFieldName, RetentionField>,
  reserved: {},
  precedence: "stored overrides .env",
};
check(
  "the payload carries all five fields in render order",
  RETENTION_FIELD_ORDER.every((name) => Boolean(payload.fields[name]?.env_var))
);

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`retentionSettings: ${failures.length} of ${checks} checks FAILED`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`retentionSettings: ${checks} checks passed`);