/**
 * The one mapping from GET /api/scan/status to the banner's ScanProgress.
 *
 * Two independent pollers consume that endpoint -- the trigger loop inside
 * `handleTriggerScan` and the persistent mount poll -- and they must agree, or a
 * browser refresh desynchronises the banner from a scan that is still running on
 * the backend (the scan is a detached asyncio task, so it survives the page).
 *
 * Deliberate choices:
 * - `isScanning` mirrors `is_running` and nothing else. A CAPTCHA raised by a
 *   separate `worker.py` daemon has `is_running: false`; it must surface through
 *   `awaitingCaptcha` without faking a scan this page started.
 * - The mapper is deterministic for a given payload (aside from the
 *   caller-owned `itemsFound`), so the two call sites cannot drift.
 * - A running scan never reports 0%: with ~258 targets the first target rounds
 *   to 0 and the progress bar would look stuck right after a refresh.
 *
 * §T30 adds the third job: classifying each platform's scan state. It belongs here
 * (not in a component) because "never scanned" vs "scanned, zero rows" vs "scanned
 * and yielding" is the *only* thing that answers the §T29 question, and two
 * classifiers would drift exactly like two progress mappers did in §T14.
 * `classifyPlatformScanState()` is the single classifier; both the banner and the
 * platform pills render its output, and both the backend field and the interim
 * `/api/targets` fallback feed into it.
 */
import {
  PlatformScanState,
  PlatformScanStateKind,
  PlatformScanStatus,
  PlatformType,
  ScanProgress,
  ScanStatusPayload,
} from '../types';
import { isPlatformDisabled } from '../data/platformPolicy';

/** Progress percent for a status payload; 5 is the "starting up" placeholder. */
const progressPercentOf = (
  scanned: number | undefined,
  total: number | undefined,
  status: string | undefined,
  isRunning: boolean
): number => {
  if (status === 'finished') return 100;
  if (!total) return isRunning ? 5 : 0;
  const pct = Math.round(((scanned ?? 0) / total) * 100);
  return isRunning ? Math.min(100, Math.max(1, pct)) : Math.min(100, pct);
};

/**
 * Human-readable status line for the banner. `itemsFound` is passed in because
 * the feed owns it (it counts rows the UI already has, not rows the backend
 * reports).
 *
 * `fallbackPlatforms` is the §T30 interim source: while the backend card that adds
 * `platforms` to `/api/scan/status` is unmerged, the app derives the same array from
 * `/api/targets` + `/api/listings/count` (see `platformScanStatesFromTargets()`).
 */
export const mapScanStatus = (
  status: ScanStatusPayload,
  itemsFound: number,
  fallbackPlatforms: PlatformScanStatus[] = []
): ScanProgress => {
  const prog = status.progress ?? {};
  const isRunning = !!status.is_running;

  const stageText =
    prog.status === 'running' && prog.awaiting_captcha
      ? `CAPTCHA pending on ${prog.awaiting_captcha.platform} — solve it, then click Resume`
      : prog.status === 'awaiting_captcha'
        ? '⚠️ CAPTCHA detected — solve it in your browser, then click Resume.'
        : prog.status === 'running'
          ? `Scanning ${prog.scanned ?? 0}/${prog.total ?? 0} targets (new: ${prog.new ?? 0}, drops: ${prog.drops ?? 0})`
          : prog.status === 'failed'
            ? 'Scan failed on backend'
            : prog.status === 'finished'
              ? 'Completed'
              : String(prog.status ?? 'idle');

  return {
    isScanning: isRunning,
    currentPlatform: stageText,
    progressPercent: progressPercentOf(prog.scanned, prog.total, prog.status, isRunning),
    itemsFound,
    newCount: prog.new ?? 0,
    priceDropCount: prog.drops ?? 0,
    blocked: prog.blocked ?? 0,
    awaitingCaptcha: prog.awaiting_captcha ?? null,
    blockedTargets: prog.blocked_targets ?? [],
    platforms: resolvePlatformScanStates(status.platforms, fallbackPlatforms, prog.blocked_targets),
  };
};

/* ===========================================================================
 * §T30 — per-platform scan state
 *
 * §T29's core finding was a reporting gap, not a scraping one: the feed showed
 * 23,291 rows, all Mercari, and nothing anywhere said that the other five platforms
 * had never once completed a sweep. `targets.last_scanned_at IS NULL` held the
 * answer the whole time. Everything below turns that column (and the row counts) into
 * the three states a user can act on.
 * =========================================================================*/

/** A non-negative whole count, or `null` when the payload did not give one. */
const asCount = (value: number | null | undefined): number | null => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.trunc(value);
};

/** `last_scanned_at` as text, or `null` for NULL / blank. */
const asStamp = (value: string | null | undefined): string | null => {
  const text = typeof value === 'string' ? value.trim() : '';
  return text === '' ? null : text;
};

const KNOWN_KINDS: PlatformScanStateKind[] = [
  'yielding',
  'empty',
  'never_scanned',
  'parked',
  'unknown',
];

/** A server-supplied `state`, but only if it is one we understand. */
const adoptServerKind = (value: string | undefined): PlatformScanStateKind | null => {
  const kind = (value ?? '').trim().toLowerCase() as PlatformScanStateKind;
  return KNOWN_KINDS.includes(kind) ? kind : null;
};

/** How many targets the current scan skipped, per platform. */
export const countBlockedByPlatform = (
  blockedTargets: ReadonlyArray<{ platform?: string | null }> | null | undefined
): Record<string, number> => {
  const counts: Record<string, number> = {};
  (blockedTargets ?? []).forEach((target) => {
    const platform = (target?.platform ?? '').trim();
    if (!platform) return;
    counts[platform] = (counts[platform] ?? 0) + 1;
  });
  return counts;
};

/**
 * The one classifier: raw server numbers → the state the UI renders.
 *
 * Precedence is deliberate, because each step only claims what its input proves:
 *
 * 1. `parked` — the platform is in `config.DISABLED_PLATFORMS` (adopted from
 *    `/api/stats`). Parked is a *decision*, not a defect, so it outranks "empty"
 *    even though both store zero rows.
 * 2. `yielding` when `listings > 0` — stored rows are the strongest evidence that a
 *    sweep did run, and they outrank a missing stamp.
 *
 *    **How the two can disagree (measured, not assumed).** `mark_targets_scanned()`
 *    only ever sets the column and it runs *after* the per-target `try/except` in
 *    `worker.run_scan()`, so a target that raises is still stamped; `upsert_target()`
 *    never writes the column at all, and re-seeding an unchanged URL keeps the stamp.
 *    The one path that really produces "rows, but no stamp on any live target" is a
 *    **URL change**: `ON CONFLICT(url)` inserts a *new* row with
 *    `last_scanned_at = NULL`, while the rows the previous URL's sweep stored stay
 *    inside `LISTING_RETENTION_DAYS`. Repro: 2 targets scanned + 3 rows, then the
 *    seeder re-points the target at a new search URL → `(3 targets, 2 stamped)`.
 *
 *    So "never scanned" printed next to a row count is a claim its own evidence
 *    contradicts — the label the browser probe caught. Rows win.
 *    (The all-targets-NULL-with-rows case is reachable only by a manual purge, which
 *    `tools/purge_*` does not do — they delete `listings` and never touch stamps.)
 * 3. `never_scanned` — no target ever finished a scan: `targets_scanned === 0`, or
 *    `last_scanned_at` is NULL while the platform does have targets
 *    (`targets.last_scanned_at` is NULL until `mark_targets_scanned()` stamps one, so a
 *    null max genuinely means "never").
 * 4. `empty` — the platform scanned at least once **and** holds zero rows.
 * 5. `unknown` — anything less than the above. A server-supplied `state` is adopted
 *    *here and nowhere else*, so a guess can never override a measurement.
 *
 * A missing `listings` number stays `unknown` rather than `empty`: "we do not know"
 * and "we know it is zero" are different claims, and §T29 exists because the feed
 * conflated them.
 */
export const classifyPlatformScanState = (
  raw: PlatformScanStatus,
  blocked?: number
): PlatformScanState => {
  const platform = (raw?.platform ?? '').trim();
  const skipCount = blocked ?? asCount(raw?.blocked) ?? 0;
  const targets = asCount(raw?.targets);
  const neverScannedCount = asCount(raw?.targets_never_scanned);
  const listings = asCount(raw?.listings);
  const lastScannedAt = asStamp(raw?.last_scanned_at);
  // Derive `targets_scanned` from whichever pair the server sent.
  const targetsScanned =
    asCount(raw?.targets_scanned) ??
    (targets !== null && neverScannedCount !== null
      ? Math.max(0, targets - neverScannedCount)
      : null);

  const base: PlatformScanState = {
    platform,
    kind: 'unknown',
    targets,
    targetsScanned,
    lastScannedAt,
    listings,
    blocked: skipCount,
  };

  if (platform && isPlatformDisabled(platform as PlatformType)) {
    return { ...base, kind: 'parked' };
  }

  // Rows on disk outrank a missing stamp. The realistic path is a target URL change:
  // upsert_target's ON CONFLICT(url) inserts a NEW row with a NULL stamp, while the
  // previous URL's rows stay inside the retention window — so a platform can hold
  // thousands of rows and still show zero stamped targets. "Never scanned" beside a
  // row count is a claim the platform's own data contradicts.
  if (listings !== null && listings > 0) return { ...base, kind: 'yielding' };

  const hasScanEvidence = (targetsScanned ?? 0) > 0 || lastScannedAt !== null;
  if (!hasScanEvidence) {
    // Nothing in the payload speaks about this platform's targets at all; do not
    // claim "never scanned" from an absence the server never asserted.
    if (targets === null && targetsScanned === null && lastScannedAt === null) {
      return { ...base, kind: adoptServerKind(raw?.state) ?? 'unknown' };
    }
    return { ...base, kind: 'never_scanned' };
  }

  // Scanned at least once. `listings === 0` is the honest empty; a missing count is
  // still "we do not know", unless the server itself said what it meant.
  if (listings === null) return { ...base, kind: adoptServerKind(raw?.state) ?? 'unknown' };
  return { ...base, kind: 'empty' };
};

/**
 * §T22 applied to this field: **a present answer is authoritative.**
 *
 * - `server` is an **array** — including `[]` — so the backend can say "I looked and
 *   there is no scannable platform". We classify it and discard the fallback.
 * - `server` is `undefined` → this backend does not report per-platform state, which
 *   is the only case where the interim `/api/targets` fallback owns the answer.
 *
 * The live skip counts from `blocked_targets` are merged in by platform, so a
 * currently-blocked store still shows its own number whichever source supplied the
 * targets.
 */
export const resolvePlatformScanStates = (
  server: PlatformScanStatus[] | undefined,
  fallback: PlatformScanStatus[] = [],
  blockedTargets?: ReadonlyArray<{ platform?: string | null }> | null
): PlatformScanState[] => {
  const live = countBlockedByPlatform(blockedTargets);
  // One line, and the whole §T22 rule: a present array (even `[]`) wins.
  const source = Array.isArray(server) ? server : fallback;
  return source
    .filter((row) => !!row && typeof row.platform === 'string' && row.platform.trim() !== '')
    .map((row) => {
      // A live skip count from `blocked_targets` beats whatever the row carried.
      const skipped = live[row.platform.trim()];
      return classifyPlatformScanState(row, skipped && skipped > 0 ? skipped : undefined);
    });
};

/**
 * The interim source while §T30's backend field is unmerged: the same array, built
 * from data the API already serves. It is *not* a second classifier — it only
 * assembles `PlatformScanStatus` rows, so both sources end in
 * `classifyPlatformScanState()`.
 *
 * - `/api/targets` gives every active target with `last_scanned_at`, the column
 *   §T29 identified as the evidence nobody surfaced. A target whose value is NULL has
 *   never been scanned.
 * - `/api/listings/count?days=all` → `by_platform` gives how many rows each platform
 *   holds. A platform **missing** from that map really has 0 rows (§T22: an empty
 *   server answer is authoritative) — that is the "scanned, found nothing" case.
 *
 * Parked platforms are included, not dropped: `/api/targets` already hides them, so
 * they only appear if the backend's parked list says otherwise — and then
 * `classifyPlatformScanState()` labels them `parked` rather than "never scanned".
 */
export const platformScanStatesFromTargets = (
  targets: ReadonlyArray<{ platform?: string | null; last_scanned_at?: string | null }> | null | undefined,
  listingCounts: Record<string, number> | null | undefined,
  blockedTargets?: ReadonlyArray<{ platform?: string | null }> | null
): PlatformScanStatus[] => {
  const byPlatform = new Map<string, { targets: number; scanned: number; last: string | null }>();

  (targets ?? []).forEach((target) => {
    const platform = (target?.platform ?? '').trim();
    if (!platform) return;
    const entry = byPlatform.get(platform) ?? { targets: 0, scanned: 0, last: null };
    entry.targets += 1;
    const stamp = asStamp(target?.last_scanned_at);
    if (stamp) {
      entry.scanned += 1;
      // Naive UTC text sorts lexicographically in time order.
      if (entry.last === null || stamp > entry.last) entry.last = stamp;
    }
    byPlatform.set(platform, entry);
  });

  // A platform holding rows but no targets still exists (a re-seed can lag a scan);
  // list it so its rows are never attributed to nobody.
  Object.keys(listingCounts ?? {}).forEach((platform) => {
    if (!byPlatform.has(platform)) byPlatform.set(platform, { targets: 0, scanned: 0, last: null });
  });

  const blocked = countBlockedByPlatform(blockedTargets);

  return Array.from(byPlatform.entries())
    .map(([platform, entry]) => ({
      platform,
      targets: entry.targets,
      targets_scanned: entry.scanned,
      last_scanned_at: entry.last,
      // Absent from the count map == zero rows in the window, not "unknown".
      listings: listingCounts?.[platform] ?? 0,
      blocked: blocked[platform] ?? 0,
    }))
    .sort((a, b) => a.platform.localeCompare(b.platform));
};

/* ---------------------------------------------------------------------------
 * Words, not colours
 * -------------------------------------------------------------------------*/

/**
 * The label per state. Acceptance (a) of §T30 is that a never-scanned platform is
 * distinguishable from one that scanned and found nothing, and this is a
 * data-trust problem: colour can assist, but the words have to carry the claim on
 * their own (a colour-blind user, a screenshot, a greyscale print).
 *
 * `short` is the pill tag; `headline` is the banner line; `hint` is the tooltip that
 * explains what the number actually measured.
 *
 * **§T99 — `yielding.short` is empty on purpose.** The pill already prints the row
 * count next to the tag ("Mercari 23,525"), and a count with rows in it *is* a
 * finished scan, so the word "scanned" was repeating the number. Only the healthy
 * case loses its word: `empty` ('scanned · 0 rows') and `never_scanned`
 * ('never scanned') keep theirs, because the whole §T29 failure was a user unable
 * to tell "no inventory" from "never looked" — silence there would rebuild it.
 * `PLATFORM_SCAN_STATE_LABELS.kind` is still total: the entry exists, its `short`
 * is simply the empty string, and a renderer that prints nothing for it is correct.
 */
export const PLATFORM_SCAN_STATE_LABELS: Record<
  PlatformScanStateKind,
  { short: string; headline: string; hint: string }
> = {
  yielding: {
    // §T99: the pill already prints the count; a count with rows IS scanned.
    short: '',
    headline: 'Scanned — rows stored',
    hint: 'At least one target has completed a scan and this platform has rows in the database.',
  },
  empty: {
    short: 'scanned · 0 rows',
    headline: 'Scanned — 0 rows stored',
    hint: 'Targets completed a scan, but nothing was persisted. This is a real zero (thin inventory, a relevance gate that dropped every card, or a parked store) — not a missing scan.',
  },
  never_scanned: {
    short: 'never scanned',
    headline: 'Never scanned',
    hint: 'No target on this platform has ever finished a sweep (targets.last_scanned_at is NULL on every one). An empty feed here means "we never looked", not "there is no stock".',
  },
  parked: {
    short: 'parked',
    headline: 'Parked — not scanned on purpose',
    hint: 'Listed in config.DISABLED_PLATFORMS (TASKS.md §T10), so no scan is attempted. Zero rows here is a decision, not a failure.',
  },
  unknown: {
    short: 'state unknown',
    headline: 'State not reported',
    hint: 'The backend did not say enough to classify this platform. Shown as unknown rather than guessed.',
  },
};

/** `1296` -> `1,296`. Local so the banner and the pills format identically. */
const formatCount = (value: number): string => value.toLocaleString('en-US');

/**
 * The one-line state description used by the banner and the pill tooltip, e.g.
 * `Scanned — 1,296 rows`, `Scanned — 0 rows`, `Never scanned (0 of 49 targets)`.
 *
 * Deliberately prints the *evidence* next to the verdict, because that was the whole
 * defect: the feed said "0" and never said which of three things produced it.
 */
export const describePlatformScanState = (state: PlatformScanState): string => {
  const label = PLATFORM_SCAN_STATE_LABELS[state.kind];
  const scanned =
    state.targets !== null && state.targetsScanned !== null
      ? `${formatCount(state.targetsScanned)} of ${formatCount(state.targets)} targets scanned`
      : state.targetsScanned !== null
        ? `${formatCount(state.targetsScanned)} targets scanned`
        : '';

  switch (state.kind) {
    case 'yielding':
      return state.listings !== null
        ? `${label.headline}: ${formatCount(state.listings)} rows`
        : label.headline;
    case 'empty':
      return label.headline;
    case 'never_scanned':
      return scanned ? `${label.headline} (${scanned})` : label.headline;
    default:
      return label.headline;
  }
};

/**
 * Display order: attention first. A never-scanned platform is the one the user has
 * to act on (§T29), so it leads; a parked platform needs nothing, so it trails.
 * Sorted by state only — never by row count, which is what made bad platforms look
 * fine for as long as they did.
 */
export const sortPlatformScanStates = (states: PlatformScanState[]): PlatformScanState[] => {
  const rank: Record<PlatformScanStateKind, number> = {
    never_scanned: 0,
    empty: 1,
    unknown: 2,
    yielding: 3,
    parked: 4,
  };
  return [...states].sort(
    (a, b) => rank[a.kind] - rank[b.kind] || a.platform.localeCompare(b.platform)
  );
};


