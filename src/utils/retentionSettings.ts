/**
 * The Options page's Retention card, as pure data (TASKS.md §T66).
 *
 * Three jobs, all of them word problems rather than DOM problems, which is why they live
 * here where `npm run check` can pin them with `tsx` and no bundler:
 *
 * 1. **Say what a change would cost, before it is committed.** `describeImpact()` turns the
 *    backend's two count blocks into one DANGER-styled sentence — *"180 → 90 days would
 *    delete 12,341 listings."* The numbers come from `POST /api/settings/retention/dry-run`,
 *    which counts with the same SQL predicates the prune deletes with; nothing here guesses.
 * 2. **Say whether a field is live.** Every retention field is, but the page renders the
 *    answer from `field.live` rather than assuming it, because acceptance (c) is that a
 *    field which needs a restart must say so — a setting that silently does nothing is
 *    worse than no setting at all (§T45's lesson).
 * 3. **Say where a value came from.** `overridden` drives the badge and the `.env` default
 *    is always printed beside it, so a user can see *both* numbers and knows which one the
 *    prune is using.
 *
 * `0` on the notifier log is a **value** ("keep forever"), not a typo: nothing in this
 * module coerces it, and `describeImpact` words it rather than deleting the field.
 */

/** One field exactly as `GET /api/settings` reports it. */
export interface RetentionField {
  name: RetentionFieldName;
  key: string;
  namespace: string;
  implemented: boolean;
  label: string;
  unit: string;
  kind: "days" | "bool";
  deletes: string;
  /** The `apply_retention()` key this field's count lands in (`listings`, `scan_runs`, …). */
  class: string;
  minimum: number;
  maximum: number | null;
  zero_means_forever: boolean;
  value: number | boolean;
  env_default: number | boolean;
  env_var: string;
  overridden: boolean;
  live: boolean;
  scope: string;
}

/** The five fields this card owns, in the order the card renders them. */
export type RetentionFieldName =
  | "listings_days"
  | "scan_run_days"
  | "triage_days"
  | "notifier_log_days"
  | "vacuum";

export const RETENTION_FIELD_ORDER: RetentionFieldName[] = [
  "listings_days",
  "scan_run_days",
  "triage_days",
  "notifier_log_days",
  "vacuum",
];

/** A field reserved for a later card: named in the payload, never writable (§T67). */
export interface ReservedField {
  name: string;
  namespace: string;
  implemented: false;
  owner: string;
  label: string;
  note: string;
}

/** The `GET /api/settings` body. */
export interface SettingsPayload {
  namespaces: { retention: RetentionFieldName[]; scan: string[] };
  fields: Record<RetentionFieldName, RetentionField>;
  reserved: Record<string, ReservedField>;
  precedence: string;
}

/** The count keys `database.retention_counts()` reports, plus the file count. */
export interface RetentionCounts {
  listings: number;
  price_history: number;
  viewed_items: number;
  scan_runs: number;
  notifier_log: number;
  triage_files: number;
  /** Listings whose `item_key` spans two platforms — a caveat, not an extra row count. */
  duplicates?: number;
}

/**
 * The `POST /api/settings/retention/dry-run` body.
 *
 * `total` is the headline "a prune would delete N rows": the four age-windowed counts —
 * `listings`, `scan_runs`, `notifier_log`, `triage_files` — and **not** the two orphan
 * sweeps, which run *after* the listing delete and so cannot be an additional row a user
 * is about to lose (`apply_retention()` measured: `listings: 1`, `total: 1`).
 */
export interface RetentionPreview {
  values: Record<RetentionFieldName, number | boolean>;
  current_values: Record<RetentionFieldName, number | boolean>;
  candidates: RetentionCounts;
  current_candidates: RetentionCounts;
  total: number;
  vacuum: boolean;
  dry_run?: boolean;
}

/**
 * The rows a prune **deletes now** for each table, by count key.
 *
 * The notifier log is special twice over: `0` means keep forever, and re-arming a dedupe
 * key is a real consequence, so it gets its own sentence rather than being folded into the
 * listings line.
 */
export const COUNT_LABELS: Record<keyof RetentionCounts, string> = {
  listings: "listings",
  price_history: "price history rows",
  viewed_items: "viewed flags",
  scan_runs: "scan runs",
  notifier_log: "notifier log rows",
  triage_files: "triage dumps",
  duplicates: "duplicate item keys",
};

/** `12,341` — these numbers are read by a human deciding whether to press a button. */
export const formatCount = (n: number): string =>
  Math.round(Number.isFinite(n) ? n : 0).toLocaleString("en-US");

/** `180 -> 90 days would delete N listings.` The unit is part of the sentence. */
export interface ImpactDescription {
  /** `change` when the value is being changed, `prune` when it is the value in force. */
  kind: "change" | "prune" | "none";
  /** The one-line DANGER sentence for the field, or `""` when it deletes nothing. */
  sentence: string;
  /** Rows the *change itself* adds to (or removes from) the next prune. Signed. */
  delta: number;
  /** Rows the prune removes **overall** for the pending value. */
  total: number;
  /** True when the page should style it as a destructive action. */
  danger: boolean;
}

/** `180 days`, or `keep forever` for the one knob where 0 is a value. */
export const formatWindow = (value: number | boolean, field?: RetentionField): string => {
  if (typeof value === "boolean") return value ? "on" : "off";
  if (value === 0 && field?.zero_means_forever) return "keep forever";
  return `${formatCount(value)} ${field?.unit || "days"}`;
};

/** The count key this field's impact lands in (`notifier_log_days` -> `notifier_log`). */
export const countKeyFor = (name: RetentionFieldName): keyof RetentionCounts => {
  switch (name) {
    case "listings_days":
      return "listings";
    case "scan_run_days":
      return "scan_runs";
    case "triage_days":
      return "triage_files";
    case "notifier_log_days":
      return "notifier_log";
    case "vacuum":
      return "listings";
  }
};

/**
 * The DANGER sentence for one field, and the rows the *change* costs.
 *
 * `delta` is `candidates[pending] - current_candidates[in force]` for this field's own
 * count key, so a row that is already past the current window does not inflate the
 * impact of a change: widening 90 -> 180 days gives a **negative** delta (rows the wider
 * window no longer takes), and shrinking 180 -> 90 gives a positive one.
 *
 * The sentence is deliberately blunt and states both numbers, because the whole point of
 * the card is that a user sees the cost *before* pressing Save.
 */
export const describeImpact = (
  field: RetentionField,
  pending: number | boolean,
  preview: RetentionPreview | null | undefined
): ImpactDescription => {
  const current = field.value;
  const unchanged = pending === current;
  const key = countKeyFor(field.name);

  if (field.name === "vacuum") {
    if (unchanged) return { kind: "none", sentence: "", delta: 0, total: 0, danger: false };
    return {
      kind: "change",
      sentence: pending
        ? "Turning VACUUM on rewrites the database file after a prune that removed rows, returning the freed space to the disk. It deletes nothing."
        : "Turning VACUUM off leaves the freed space inside the database file until it is compacted by hand. It deletes nothing.",
      delta: 0,
      total: 0,
      danger: false,
    };
  }

  const from = formatWindow(current, field);
  const to = formatWindow(pending, field);
  if (unchanged || !preview) {
    return { kind: "none", sentence: "", delta: 0, total: 0, danger: false };
  }

  const nowRows = preview.current_candidates[key] ?? 0;
  const pendingRows = preview.candidates[key] ?? 0;
  const delta = pendingRows - nowRows;
  const noun = COUNT_LABELS[key];

  // The one knob where 0 is a value: say what it *means*, not what it deletes.
  if (field.zero_means_forever && pending === 0) {
    return {
      kind: "change",
      sentence:
        `0 means keep forever: ${from} -> ${to} stops deleting ${noun} entirely, ` +
        "so the dedupe keys never expire and a re-scanned item can never notify again.",
      delta,
      total: pendingRows,
      danger: false,
    };
  }

  const shrinking = (pending as number) < (current as number);
  if (!shrinking && delta <= 0) {
    return {
      kind: "change",
      sentence: `${from} -> ${to} deletes nothing that is not already deleted.`,
      delta,
      total: pendingRows,
      danger: false,
    };
  }

  const added = Math.max(delta, 0);
  if (added === 0) {
    // Shrinking, but every row that would go has already gone (aged rows are deleted by
    // the *current* window too). Say so rather than "would delete 0".
    return {
      kind: "change",
      sentence:
        `${from} -> ${to} deletes nothing that is not already deleted ` +
        `(${formatCount(pendingRows)} ${noun} in total).`,
      delta,
      total: pendingRows,
      danger: false,
    };
  }
  return {
    kind: "change",
    sentence: `${from} -> ${to} would delete ${formatCount(added)} ${noun} at the next prune.`,
    delta,
    total: pendingRows,
    danger: true,
  };
};

/** The whole pending matrix's impact: one DANGER line above the Save button. */
export const describePendingImpact = (
  fields: Record<string, RetentionField>,
  pending: Record<string, number | boolean>,
  preview: RetentionPreview | null | undefined
): { changed: string[]; added: number; sentence: string; danger: boolean } => {
  const changed = RETENTION_FIELD_ORDER.filter(
    (name) => fields[name] && pending[name] !== undefined && pending[name] !== fields[name].value
  );
  if (!preview) {
    return { changed, added: 0, sentence: "", danger: false };
  }
  let added = 0;
  const parts: string[] = [];
  for (const name of changed) {
    const field = fields[name];
    if (!field) continue;
    const impact = describeImpact(field, pending[name], preview);
    added = Math.max(added, 0) + Math.max(impact.delta, 0);
    if (impact.danger) parts.push(impact.sentence);
  }
  if (parts.length === 0) {
    return { changed, added: 0, sentence: "", danger: false };
  }
  return {
    changed,
    added,
    sentence: `${parts.join(" ")} This cannot be undone.`,
    danger: true,
  };
};

/** The badge words for one field. §T33/§T54's rule: **words, not colour**. */
export const sourceBadge = (field: RetentionField): string =>
  field.overridden ? "overridden" : "from .env";

/** The live/restart badge. Every retention field is live today; the page still asks. */
export const liveBadge = (field: RetentionField): string =>
  field.live ? "live" : "needs restart";

/** The `.env` line under each field: the value the seed would give if cleared. */
export const envDefaultLine = (field: RetentionField): string =>
  `${field.env_var} = ${formatWindow(field.env_default, field)}`;

/**
 * A pending edit, as the body `POST /api/settings` takes.
 *
 * Only changed fields are sent, so a save cannot overwrite a field the user never
 * touched — and a *cleared* field is sent as `null`, which is the backend's "hand it
 * back to `.env`".
 */
/**
 * The whole matrix of pending values — what a **dry run** and **Prune now** must send.
 *
 * Not `pendingPayload()`: that one is the *diff* against what is saved, which is right for
 * `POST /api/settings` (never overwrite a field the user did not touch) and **wrong for a
 * preview**. A diff of `{}` — nothing edited yet, or a field typed back to its saved value
 * — asks the server to count with the values already in force, so the page reported
 * *"A prune with these values would delete nothing"* while an edit sat on screen. A preview
 * must say what a prune would do with the numbers the user is looking at.
 */
export const previewPayload = (
  fields: Record<string, RetentionField>,
  pending: Record<string, number | boolean>
): Record<string, number | boolean> => {
  const body: Record<string, number | boolean> = {};
  for (const name of RETENTION_FIELD_ORDER) {
    if (!fields[name]) continue;
    const value = pending[name];
    if (value === undefined) continue;
    body[name] = value;
  }
  return body;
};

export const pendingPayload = (
  fields: Record<string, RetentionField>,
  pending: Record<string, number | boolean | null>
): Record<string, number | boolean | null> => {
  const body: Record<string, number | boolean | null> = {};
  for (const name of RETENTION_FIELD_ORDER) {
    if (!fields[name]) continue;
    const next = pending[name];
    if (next === undefined) continue;
    if (next !== null && next === fields[name].value) continue;
    body[name] = next;
  }
  return body;
};

/**
 * Turn the form's text into a number, or `null` for an unusable value.
 *
 * Deliberately strict: `""` is *not* zero (zero is a real value for the notifier log),
 * and a non-integer is rejected rather than silently floored, because the field it feeds
 * decides how much history survives a prune.
 */
export const parseDayInput = (raw: string): number | null => {
  const text = raw.trim();
  if (!text || !/^\d+$/.test(text)) return null;
  return Number(text);
};