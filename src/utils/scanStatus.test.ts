/**
 * Offline assertions for the §T30 per-platform scan state (TASKS.md §T30).
 *
 * Same shape as `interleave.test.ts` — pure data in, pure data out, no DOM, no test
 * runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/scanStatus.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 */
import {
  PLATFORM_SCAN_STATE_LABELS,
  classifyPlatformScanState,
  countBlockedByPlatform,
  describePlatformScanState,
  mapScanStatus,
  platformScanStatesFromTargets,
  resolvePlatformScanStates,
  sortPlatformScanStates,
} from "./scanStatus";
import { hydrateDisabledPlatforms } from "../data/platformPolicy";
import type { PlatformScanStatus } from "../types";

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

/** The four situations §T29 could not tell apart, as raw server rows. */
const YIELDING: PlatformScanStatus = {
  platform: "mercari",
  targets: 88,
  targets_scanned: 88,
  last_scanned_at: "2026-11-02 06:24:53",
  listings: 23525,
};
const SCANNED_EMPTY: PlatformScanStatus = {
  platform: "kindal",
  targets: 49,
  targets_scanned: 49,
  last_scanned_at: "2026-11-02 09:26:29",
  listings: 0,
};
const NEVER_SCANNED: PlatformScanStatus = {
  platform: "trefac",
  targets: 49,
  targets_scanned: 0,
  last_scanned_at: null,
  listings: 0,
};
const PARKED: PlatformScanStatus = {
  platform: "ragtag",
  targets: 5,
  targets_scanned: 0,
  last_scanned_at: null,
  listings: 0,
};

// ---------------------------------------------------------------------------
// Acceptance (a): the three states are distinguishable, in words
// ---------------------------------------------------------------------------

{
  const yielding = classifyPlatformScanState(YIELDING);
  const empty = classifyPlatformScanState(SCANNED_EMPTY);
  const never = classifyPlatformScanState(NEVER_SCANNED);

  equal("scanned + rows -> yielding", yielding.kind, "yielding");
  equal("scanned + 0 rows -> empty", empty.kind, "empty");
  equal("no scan evidence -> never_scanned", never.kind, "never_scanned");

  // The distinction must survive the label, not just the enum (AC c).
  const labels = [yielding, empty, never].map((state) => describePlatformScanState(state));
  check("the three states read differently", new Set(labels).size === 3, labels.join(" | "));
  check(
    "the never-scanned label says the words 'never scanned'",
    /never scanned/i.test(labels[2]),
    labels[2]
  );
  check(
    "the empty label distinguishes itself from never scanned",
    !/never/i.test(labels[1]) && /0 rows/i.test(labels[1]),
    labels[1]
  );
  check("the yielding label carries the row count", /23,525/.test(labels[0]), labels[0]);
}

// ---------------------------------------------------------------------------
// §T99: the pill tag loses the word "scanned" for the healthy case ONLY.
//
// The pill already prints the count a healthy platform holds, and a count with rows
// in it *is* a finished scan, so `yielding.short` became the empty string. The other
// two are the §T29 regression guard and this block exists to keep them: a user could
// not tell "no inventory" from "never scanned", and removing those words would put
// that failure back on screen. If a future card empties `empty.short` or
// `never_scanned.short`, these assertions fail rather than the bug returning silently.
// ---------------------------------------------------------------------------

{
  equal(
    "§T99 -> a yielding platform's pill tag is empty (the count is the claim)",
    PLATFORM_SCAN_STATE_LABELS.yielding.short,
    ""
  );
  equal(
    "§T99 -> 'scanned · 0 rows' is UNCHANGED (regression guard for §T29)",
    PLATFORM_SCAN_STATE_LABELS.empty.short,
    "scanned · 0 rows"
  );
  equal(
    "§T99 -> 'never scanned' is UNCHANGED (regression guard for §T29)",
    PLATFORM_SCAN_STATE_LABELS.never_scanned.short,
    "never scanned"
  );
  // Three facts, still three, and the two that must be tellable apart still are.
  check(
    "§T99 -> 'scanned · 0 rows' and 'never scanned' are still different words",
    PLATFORM_SCAN_STATE_LABELS.empty.short !== PLATFORM_SCAN_STATE_LABELS.never_scanned.short
  );
  check(
    "§T99 -> a never-scanned pill never renders as blank",
    PLATFORM_SCAN_STATE_LABELS.never_scanned.short.trim().length > 0
  );
  check(
    "§T99 -> a scanned-with-0-rows pill never renders as blank",
    PLATFORM_SCAN_STATE_LABELS.empty.short.trim().length > 0
  );
  // The full sentences the tooltips/headlines use are untouched, so the evidence
  // behind each verdict is still printed where it always was.
  equal(
    "§T99 -> the yielding headline still says 'Scanned'",
    PLATFORM_SCAN_STATE_LABELS.yielding.headline,
    "Scanned — rows stored"
  );
  equal(
    "§T99 -> the empty headline still says 'Scanned — 0 rows stored'",
    PLATFORM_SCAN_STATE_LABELS.empty.headline,
    "Scanned — 0 rows stored"
  );
  equal(
    "§T99 -> the never-scanned headline is still 'Never scanned'",
    PLATFORM_SCAN_STATE_LABELS.never_scanned.headline,
    "Never scanned"
  );
  // And `parked` / `unknown` keep their tags: §T99's scope was one word, one state.
  equal(
    "§T99 -> the parked pill still says 'parked'",
    PLATFORM_SCAN_STATE_LABELS.parked.short,
    "parked"
  );
  equal(
    "§T99 -> the unknown pill still says 'state unknown'",
    PLATFORM_SCAN_STATE_LABELS.unknown.short,
    "state unknown"
  );
}

{
  // Parked outranks empty: both store zero rows, but one is a decision.
  equal("a parked platform with no scans -> parked", classifyPlatformScanState(PARKED).kind, "parked");
}

// ---------------------------------------------------------------------------
// Missing data is `unknown`, never a made-up zero
// ---------------------------------------------------------------------------

{
  equal("an empty row is unknown", classifyPlatformScanState({ platform: "mercari" }).kind, "unknown");
  equal(
    "scanned but no row count -> unknown",
    classifyPlatformScanState({ platform: "kindal", targets: 4, targets_scanned: 4 }).kind,
    "unknown"
  );
  equal(
    "a server verdict is adopted when the counts cannot decide",
    classifyPlatformScanState({ platform: "kindal", state: "empty" }).kind,
    "empty"
  );
  equal(
    "an unrecognised server verdict falls back to unknown",
    classifyPlatformScanState({ platform: "kindal", state: "banana" }).kind,
    "unknown"
  );
  equal(
    "a negative/invalid count is not trusted",
    classifyPlatformScanState({ platform: "kindal", targets: -1, listings: Number.NaN }).kind,
    "unknown"
  );
}

{
  // `targets_never_scanned` is the other way a backend may express the same fact.
  const derived = classifyPlatformScanState({
    platform: "bazzstore",
    targets: 49,
    targets_never_scanned: 49,
    listings: 0,
  });
  equal("targets_never_scanned derives targets_scanned", derived.targetsScanned, 0);
  equal("...and classifies as never scanned", derived.kind, "never_scanned");
}

{
  // A scan stamp alone is evidence of a scan even without a count.
  equal(
    "a last_scanned_at with no counts is not 'never'",
    classifyPlatformScanState({ platform: "mercari", last_scanned_at: "2026-11-02 06:24:53" }).kind,
    "unknown"
  );
}

{
  // Found by rendering the real app: a platform held rows while none of its live
  // targets carried a stamp (a target URL change inserts a new, unstamped row while
  // the previous URL's listings stay inside retention). The pill read
  // "737 never scanned" — a claim its own number contradicted. Rows must outrank a
  // missing stamp.
  const restamped = classifyPlatformScanState({
    platform: "trefac",
    targets: 49,
    targets_scanned: 0,
    last_scanned_at: null,
    listings: 737,
  });
  equal("rows on disk beat a missing stamp", restamped.kind, "yielding");
  check(
    "and the label never says 'never scanned' next to a row count",
    !/never/i.test(describePlatformScanState(restamped)),
    describePlatformScanState(restamped)
  );

  // The converse still holds: zero rows and no stamp IS never scanned.
  equal(
    "no rows and no stamp is still never scanned",
    classifyPlatformScanState({ platform: "trefac", targets: 49, targets_scanned: 0, listings: 0 }).kind,
    "never_scanned"
  );
}

// ---------------------------------------------------------------------------
// §T22: a present server answer is authoritative
// ---------------------------------------------------------------------------

{
  const fallback = [YIELDING, NEVER_SCANNED];
  equal("an absent field keeps the fallback", resolvePlatformScanStates(undefined, fallback).length, 2);
  equal("an empty array beats the fallback", resolvePlatformScanStates([], fallback).length, 0);

  const resolved = resolvePlatformScanStates([SCANNED_EMPTY], fallback);
  equal("a present array replaces the fallback", resolved.length, 1);
  equal("...and is classified", resolved[0].kind, "empty");

  equal(
    "rows without a platform id are dropped",
    resolvePlatformScanStates([{ platform: "  " } as PlatformScanStatus], []).length,
    0
  );
}

{
  // The live skip count wins over whatever the row carried.
  const resolved = resolvePlatformScanStates(
    [{ ...YIELDING, blocked: 1 }],
    [],
    [{ platform: "mercari" }, { platform: "mercari" }, { platform: "kindal" }]
  );
  equal("blocked counts are merged per platform", resolved[0].blocked, 2);
  equal(
    "countBlockedByPlatform groups by platform id",
    JSON.stringify(countBlockedByPlatform([{ platform: "mercari" }, { platform: "mercari" }])),
    JSON.stringify({ mercari: 2 })
  );
  equal("an empty block list counts nothing", JSON.stringify(countBlockedByPlatform(null)), "{}");
}

// ---------------------------------------------------------------------------
// The interim source (`/api/targets` + `/api/listings/count`)
// ---------------------------------------------------------------------------

{
  const rows = platformScanStatesFromTargets(
    [
      { platform: "mercari", last_scanned_at: "2026-11-02 05:00:00" },
      { platform: "mercari", last_scanned_at: "2026-11-02 06:24:53" },
      { platform: "kindal", last_scanned_at: null },
      { platform: "trefac" },
      { platform: "", last_scanned_at: "2026-11-02 05:00:00" },
    ],
    { mercari: 23525 }
  );

  const byPlatform = Object.fromEntries(rows.map((row) => [row.platform, row]));
  equal("only real platform ids are aggregated", rows.length, 3);
  equal("targets are counted", byPlatform.mercari.targets, 2);
  equal("scanned targets are counted", byPlatform.mercari.targets_scanned, 2);
  equal("the newest stamp wins", byPlatform.mercari.last_scanned_at, "2026-11-02 06:24:53");
  equal("a NULL stamp is not a scan", byPlatform.kindal.targets_scanned, 0);
  equal("a platform absent from the count map really has 0 rows", byPlatform.trefac.listings, 0);

  const states = resolvePlatformScanStates(undefined, rows);
  const kinds = Object.fromEntries(states.map((state) => [state.platform, state.kind]));
  equal("mercari classifies as yielding", kinds.mercari, "yielding");
  equal("kindal (never stamped) classifies as never scanned", kinds.kindal, "never_scanned");
  equal("trefac (missing stamp) classifies as never scanned", kinds.trefac, "never_scanned");
}

{
  // A platform that holds rows but has no target row is still reported.
  const rows = platformScanStatesFromTargets([], { kindal: 12 });
  equal("row-only platforms are listed", rows.length, 1);
  equal("...with no targets", rows[0].targets, 0);
  equal("...and their rows", rows[0].listings, 12);
}

// ---------------------------------------------------------------------------
// Ordering: actionable platforms first
// ---------------------------------------------------------------------------

{
  const ordered = sortPlatformScanStates([
    classifyPlatformScanState(PARKED),
    classifyPlatformScanState(YIELDING),
    classifyPlatformScanState(NEVER_SCANNED),
    classifyPlatformScanState(SCANNED_EMPTY),
  ]);
  equal(
    "never scanned -> empty -> yielding -> parked",
    ordered.map((state) => state.kind),
    ["never_scanned", "empty", "yielding", "parked"]
  );

  // The browser probe's case: rows without a stamp sorts with the yielding block,
  // never with the "look at me" states.
  const withRows = classifyPlatformScanState({
    platform: "trefac",
    targets: 49,
    targets_scanned: 0,
    listings: 737,
  });
  equal("a platform with rows does not sort into the alert block", sortPlatformScanStates([withRows])[0].kind, "yielding");
}

// ---------------------------------------------------------------------------
// The existing mapper keeps its §T14 guarantees (no regression)
// ---------------------------------------------------------------------------

{
  // `ragtag` must classify as parked even when the row itself looks never-scanned.
  hydrateDisabledPlatforms(["2ndstreet", "ragtag"]);
  equal("the parked list is adopted", classifyPlatformScanState(PARKED).kind, "parked");

  const progress = mapScanStatus(
    {
      is_running: true,
      progress: { status: "running", scanned: 1, total: 258, awaiting_captcha: null },
      platforms: [YIELDING, NEVER_SCANNED, PARKED],
    },
    42
  );
  equal("isScanning still mirrors is_running", progress.isScanning, true);
  equal("a running scan never reports 0%", progress.progressPercent, 1);
  equal("itemsFound stays caller-owned", progress.itemsFound, 42);
  equal("platforms are carried through", progress.platforms.length, 3);
  equal(
    "the never-scanned platform keeps its state in the mapper",
    progress.platforms.find((state) => state.platform === "trefac")?.kind,
    "never_scanned"
  );
  equal(
    "a parked platform is labelled parked, not never scanned",
    progress.platforms.find((state) => state.platform === "ragtag")?.kind,
    "parked"
  );

  const fallbackOnly = mapScanStatus({ progress: { status: "idle" } }, 0, [NEVER_SCANNED]);
  equal("the fallback is used when the backend omits the field", fallbackOnly.platforms.length, 1);
  equal("...and is classified, not copied", fallbackOnly.platforms[0].kind, "never_scanned");

  const serverWins = mapScanStatus({ platforms: [] }, 0, [NEVER_SCANNED]);
  equal("an empty server array is authoritative even against a fallback", serverWins.platforms.length, 0);

  // Leave the module as we found it for anything that runs after this file.
  hydrateDisabledPlatforms([]);
}

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\nscanStatus: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} scanStatus assertion(s) failed`);
}

console.log(`scanStatus: ${checks} checks passed`);
