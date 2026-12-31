/**
 * The Options page's Scan schedule card, as pure data (TASKS.md §T78).
 *
 * The report: *"did i bring up the issue of the last pulled pill saying 1d ago 09:38am
 * yet? i thought we had scheduled automated pulls."* The daemon really was sweeping --
 * once a day, at a hardcoded 09:00 -- and nothing in the product said so or let it be
 * changed. This module is the words for the two dials that replace it:
 *
 *   cheap (incremental) sweep: every N hours, optional preferred local hour
 *   full sweep:                every M days,   optional preferred local hour
 *
 * Three jobs, all word problems rather than DOM problems, so `npm run check` pins them
 * with `tsx` and no bundler:
 *
 * 1. **Say the cadence as a sentence with the arithmetic in it** -- *"A cheap sweep every
 *    6 hours; every 28th sweep is a full resweep (every 7 days)."* The 28 is not a guess:
 *    it is the backend's own `sweeps_per_full_resweep()`, ported in `sweepsPerFull()`.
 * 2. **Validate before the save**, so a value the daemon would clamp is a sentence beside
 *    the field rather than a silent correction on the server.
 * 3. **Send only what changed**, the §T66 contract: an untouched field is never in the
 *    body, and a cleared one is `null` (the backend's "hand it back to `.env`").
 */

/** The four fields `GET /api/settings` reports under `scan` (§T78). */
export type ScanFieldName =
  | "scan_interval_hours"
  | "incremental_preferred_hour"
  | "full_resweep_every_days"
  | "full_preferred_hour";

export const SCAN_FIELD_ORDER: ScanFieldName[] = [
  "scan_interval_hours",
  "incremental_preferred_hour",
  "full_resweep_every_days",
  "full_preferred_hour",
];

/** The two schedules, as the page groups them. */
export interface ScanScheduleGroup {
  id: "incremental" | "full";
  title: string;
  /** The field that sets the frequency, and the optional hour that nudges it. */
  frequency: ScanFieldName;
  hour: ScanFieldName;
  summary: string;
}

export const SCAN_GROUPS: ScanScheduleGroup[] = [
  {
    id: "incremental",
    title: "Cheap (incremental) sweep",
    frequency: "scan_interval_hours",
    hour: "incremental_preferred_hour",
    summary:
      "Stops as soon as a page's items are already stored, so it is affordable every few hours.",
  },
  {
    id: "full",
    title: "Full resweep",
    frequency: "full_resweep_every_days",
    hour: "full_preferred_hour",
    summary:
      "Re-reads every page of every target, which is the only thing that refreshes a price drop or a sold flag.",
  },
];

/** One field exactly as `GET /api/settings` serves it under `scan`. */
export interface ScanField {
  name: ScanFieldName;
  key: string;
  namespace: "scan";
  implemented: boolean;
  label: string;
  unit: string;
  /** `hours`, `days`, or `hour` (an optional preferred hour). */
  kind: "hours" | "days" | "hour";
  affects: string;
  minimum: number;
  maximum: number | null;
  /** False for the two optional preferred hours, where *empty* is a legal value. */
  nullable: boolean;
  value: number | null;
  env_default: number | null;
  env_var: string;
  overridden: boolean;
  live: boolean;
  scope: string;
}

export type ScanSettings = Record<ScanFieldName, ScanField>;

/** The shape the daemon is actually running, as the page words it. */
export interface CadenceSummary {
  intervalHours: number;
  everyDays: number;
  /** How many sweeps between full resweeps -- the count the daemon counts. */
  sweepsPerFull: number;
  sentence: string;
}

/** `6` / `6.5` -- the dial as a user would write it, never `6.00`. */
export const formatDial = (value: number | null | undefined): string =>
  value === null || value === undefined ? "--" : String(Math.round(value * 100) / 100);

/**
 * How many sweeps fit between two full resweeps -- `every_days` of `interval_hours`.
 *
 * The port of `python_app/scan_schedule.sweeps_per_full_resweep()`, deliberately the
 * same arithmetic (`round`, clamped to >= 1) so the number on the page is the number the
 * daemon counts. A divergence here would be a page that promises a cadence the daemon
 * does not keep, which is the class of bug this card exists to end.
 */
export const sweepsPerFull = (intervalHours: number, everyDays: number): number => {
  if (!(intervalHours > 0) || !(everyDays > 0)) return 1;
  return Math.max(1, Math.round((everyDays * 24) / intervalHours));
};

/**
 * The whole cadence as one sentence, with the count that makes it checkable:
 *
 *   "A cheap sweep every 6 hours; every 28th sweep is a full resweep (every 7 days)."
 *
 * A full resweep cadence shorter than the interval collapses to "every sweep", which is
 * what the daemon does (`sweeps_per_full_resweep` clamps to 1) -- said plainly rather
 * than as "every 1th sweep".
 */
export const describeCadence = (scan: Partial<ScanSettings>): CadenceSummary => {
  const interval = Number(scan.scan_interval_hours?.value ?? 0);
  const everyDays = Number(scan.full_resweep_every_days?.value ?? 0);
  const perFull = sweepsPerFull(interval, everyDays);
  const hours = formatDial(interval);
  const days = formatDial(everyDays);
  const sentence =
    perFull <= 1
      ? `Every sweep is a full resweep (the ${days}-day cadence is shorter than the ${hours}-hour interval).`
      : `A cheap sweep every ${hours} hour${interval === 1 ? "" : "s"}; every ${perFull}th sweep is a full resweep (every ${days} day${everyDays === 1 ? "" : "s"}).`;
  return { intervalHours: interval, everyDays, sweepsPerFull: perFull, sentence };
};

/** `18:00 local` / `no preferred hour`. */
export const hourWords = (value: number | null | undefined): string =>
  value === null || value === undefined
    ? "no preferred hour"
    : `${String(Math.floor(Number(value))).padStart(2, "0")}:00 local`;

/**
 * The sentence under a preferred-hour field.
 *
 * A preferred hour only *delays* a sweep to the next occurrence of that hour, never
 * pulls one inside its interval -- so "waits until" is the honest word, and the second
 * half states the guarantee a user cares about.
 */
export const describePreferredHour = (value: number | null | undefined): string => {
  if (value === null || value === undefined) {
    return "No preferred hour: the sweep runs the moment the interval expires.";
  }
  return `A sweep due after ${hourWords(value)} waits until ${hourWords(value)}. It is never pulled earlier than the interval.`;
};

/** Why a cadence value is refused, or `null` when it is usable. */
export const validateScanValue = (field: ScanField, raw: string): string | null => {
  const text = raw.trim();
  const unit = field.unit ? ` ${field.unit}` : "";
  if (!text) {
    // Only the two optional preferred hours may be empty, and empty means "no preference".
    return field.nullable ? null : `${field.label} needs a number.`;
  }
  if (!/^\d+(\.\d+)?$/.test(text)) {
    return `${field.label} must be a whole number or a decimal, not "${text}".`;
  }
  const value = Number(text);
  if (value < field.minimum) {
    return `${field.label} must be at least ${formatDial(field.minimum)}${unit}.`;
  }
  if (field.maximum !== null && value > field.maximum) {
    return `${field.label} must be at most ${formatDial(field.maximum)}${unit}.`;
  }
  if (field.kind === "hour" && !Number.isInteger(value)) {
    return `${field.label} must be a whole hour (0-23).`;
  }
  return null;
};

/** The editor's text for a field: an empty box for "no preference", else the number. */
export const draftFor = (field: ScanField): string =>
  field.value === null || field.value === undefined ? "" : formatDial(field.value);

/** The value a draft box stands for, or `null` for "cleared". */
export const valueFromDraft = (raw: string): number | null => {
  const text = raw.trim();
  if (!text) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
};

/**
 * The `POST /api/settings` body: only the fields the user changed, `null` for cleared.
 *
 * §T66's contract, reused rather than re-invented: an untouched field is absent, so a
 * save cannot overwrite a value another tab changed, and a cleared field is `null`, which
 * the backend reads as "hand it back to `.env`".
 */
export const scanPayload = (
  fields: Partial<ScanSettings>,
  drafts: Partial<Record<ScanFieldName, string>>
): Record<string, number | null> => {
  const body: Record<string, number | null> = {};
  for (const name of SCAN_FIELD_ORDER) {
    const field = fields[name];
    if (!field) continue;
    const draft = drafts[name];
    if (draft === undefined) continue;
    const value = valueFromDraft(draft);
    const current =
      field.value === null || field.value === undefined ? null : Number(field.value);
    if (value === current) continue;
    body[name] = value;
  }
  return body;
};

/** The badge words for one field. Words, not colour (§T33/§T54). */
export const sourceWords = (field: ScanField): string =>
  field.overridden ? "overridden" : "from .env";

/** The `.env` line under each field. */
export const envLine = (field: ScanField): string =>
  `${field.env_var} = ${field.nullable && field.value === null ? "(unset)" : formatDial(field.env_default)}`;

/** Whether a saved change needs a restart -- it never does, and the page says why. */
export const applyWords = (): string =>
  "Read by the daemon at every sweep, so a saved value takes effect after the current wait -- no restart.";