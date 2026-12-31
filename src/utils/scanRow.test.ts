/**
 * Offline assertions for the Scan row in the burger menu and the last-scan time beside it
 * (TASKS.md §T173).
 *
 * Same shape as `compactSaveButton.test.ts` / `feedChrome.test.ts` — pure data plus reads of
 * the JSX files, no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/scanRow.test.ts
 *
 * ## The owner's words (verbatim, 2026-12-23)
 *
 * > "the last scanned data is missing, show it in the burger menu next to scan listings. I
 * > think for desktop just make the same as mobile, i.e. unify the behavior"
 *
 * > "lets unify the scan listings in desktop mode and mobile. have it in the burger menu."
 *
 * ## This card REVERSES §T162
 *
 * §T162 (`c2f7e0c`) moved the Scan button into the menu **on phones only** and, in the same
 * commit, removed the last-scan time from the label and the title at every width. The owner has
 * reversed both halves: the menu now owns Scan at **both** widths, and the time is **back** —
 * beside the Scan label, not inside it. What §T162 removed and this card does NOT restore:
 * `utils/lastPullDisplay.ts`, the `fi_last_pull_display` key and the Options "Last-pull display"
 * card. The owner asked for the time to be *shown*, not for the age-vs-exact preference; the
 * words come from `describeLastPull()`'s `chip` (the age), which is what §T146 also asked for.
 *
 * ## The failing-first proof
 *
 * On the parent (`main` @ `acf6786`) every assertion below that reads the menu or the time is
 * red: `App.tsx:1125` gates the Scan row with `{chromeDisplayCompact && scanButton && (`, the
 * header still mounts `<TelemetryChips>` (`App.tsx:4470`), `ScanBanner.tsx` has no `lastPull`
 * prop on `ScanButton` and renders no `#scan-last-pull`, and `TelemetryChips` still exists.
 *
 * ## What this file can and cannot see
 *
 * No DOM. So "one `#btn-scan-marketplaces` per width" is asserted as the two facts the JSX is
 * built from: **one definition site** (one id literal in `ScanBanner.tsx`) and **one mount site**
 * (one `<ScanButton` in `App.tsx`, inside the menu). The rendered count is proved by the browser
 * probe recorded in `docs/tasks/T173.md`, which reads `document.querySelectorAll` at 375 and 1280.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeLastPull, type LastPullEntry, type LastPullPayload } from "./lastPull";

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

const blankKeepingNewlines = (text: string): string => text.replace(/[^\n]/g, "");
const stripComments = (source: string): string =>
  source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, blankKeepingNewlines)
    .replace(/\/\*[\s\S]*?\*\//g, blankKeepingNewlines)
    .replace(/^[ \t]*\/\/.*$/gm, "");

const readSource = (rel: string): string =>
  stripComments(readFileSync(resolve(srcRoot, rel), "utf8"));

const scanBanner = readSource("components/ScanBanner.tsx");
const app = readSource("App.tsx");

const countOccurrences = (source: string, needle: string): number =>
  source.split(needle).length - 1;

check("T173 ScanBanner.tsx was read", scanBanner.length > 1000, "components/ScanBanner.tsx missing");
check("T173 App.tsx was read", app.length > 1000, "App.tsx missing");

/**
 * The `ScanButton` definition, bounded by the next `export` — the slice everything about the
 * single trigger is asserted on. Cutting at the first `>` would read half a tag (§T137's lesson),
 * so the end is the next top-level `export` statement instead.
 */
const scanButtonDef = (() => {
  const at = scanBanner.indexOf("export const ScanButton");
  if (at < 0) return "";
  const nextExport = scanBanner.indexOf("export const ", at + 10);
  return scanBanner.slice(at, nextExport < 0 ? scanBanner.length : nextExport);
})();

/** The `<button` … `>` opening tag of the Scan button — where `title` / `aria-describedby` live. */
const scanButtonTag = (() => {
  const at = scanButtonDef.indexOf("<button");
  const close = at < 0 ? -1 : scanButtonDef.indexOf(">", scanButtonDef.indexOf("disabled=", at));
  return at < 0 || close < 0 ? "" : scanButtonDef.slice(at, close + 1);
})();

/** The `#app-menu` panel: from its id to the end of the file (its rows are the last thing in it). */
const menuBlock = (() => {
  const at = app.indexOf('id="app-menu"');
  return at < 0 ? "" : app.slice(at);
})();

/** The `<header> … </header>` region of `App.tsx`. */
const headerBlock = (() => {
  const start = app.indexOf("<header");
  const end = start < 0 ? -1 : app.indexOf("</header>", start);
  return start < 0 || end < 0 ? "" : app.slice(start, end);
})();

// ---------------------------------------------------------------------------
// (1) ONE trigger, in the burger menu, at BOTH widths (§T173 reverses §T162's phone-only
//     mount). The gate is what §T162 used to keep the desktop button in the header; it is
//     gone, so the row renders whether or not the display row is compact.
// ---------------------------------------------------------------------------
check(
  "(1) T173 the menu renders the Scan row without the compact-chrome gate",
  /scanButton\s*&&\s*\(\s*<div\s+role="group"\s+aria-label="Scan"/.test(menuBlock) &&
    !/chromeDisplayCompact\s*&&\s*scanButton/.test(menuBlock),
  "the menu Scan row is still gated by chromeDisplayCompact (phones only), or it was not found"
);
check(
  "(1) T173 the menu's Scan row is a named group, so a reader is told what the row is",
  (menuBlock.match(/role="group"\s+aria-label="Scan"/g) ?? []).length === 1,
  "the Scan row is unnamed, or there is more than one of them"
);

// The header's own copy is what would make a SECOND trigger at desktop width. §T99/§T121/§T141
// deleted three duplicate controls; this would be the fourth instance of that defect class, so
// the absence is pinned rather than assumed.
check(
  "(1) T173 the header mounts no Scan control any more",
  !/btn-scan-marketplaces/.test(headerBlock) && !/<ScanButton\b/.test(headerBlock),
  "a Scan trigger is back in the header — at 1280 px that is two #btn-scan-marketplaces"
);
check(
  "(1) T173 `TelemetryChips` is DELETED, not left as a dead component (§T126)",
  !/TelemetryChips/.test(scanBanner) && !/TelemetryChips/.test(app),
  "the header wrapper §T173 emptied is still declared or imported somewhere"
);

// Exactly one definition, exactly one mount. A second mount would be a second element with the
// same id, which is the defect; a second *definition* would make the id literal disagree with
// itself the next time one of them is edited.
equal(
  "(1) T173 `#btn-scan-marketplaces` has one definition site in ScanBanner.tsx",
  countOccurrences(scanBanner, 'id="btn-scan-marketplaces"'),
  1
);
equal(
  "(1) T173 App.tsx mounts `<ScanButton>` exactly once — inside the menu",
  countOccurrences(app, "<ScanButton"),
  1
);
check(
  "(1) T173 that one mount is the menu's `scanButton` prop, and it closes the menu first",
  (() => {
    const at = app.indexOf("<ScanButton");
    if (at < 0) return false;
    const mount = app.slice(at, at + 600);
    return (
      /scanButton=\{\(\s*<ScanButton/.test(app.slice(Math.max(0, at - 80), at + 40)) &&
      mount.includes("lastPull={lastPull}") &&
      mount.includes("setIsMenuOpen(false)") &&
      mount.indexOf("setIsMenuOpen(false)") < mount.indexOf("handleTriggerScan()")
    );
  })(),
  "the menu mount is missing, does not receive the pull payload, or does not close the menu first"
);

// ---------------------------------------------------------------------------
// (2) THE WORDS COME FROM `describeLastPull()`, and no second formatter was written.
//
// §T173's brief: "Use `describeLastPull()` for the words - do not write a second formatter."
// `formatPullAge()` is the module's one age formatter (§T68) and it stays the only one: the
// component must not compose a label out of `age_seconds`, a `Date`, or a local pluralisation.
// ---------------------------------------------------------------------------
check(
  "(2) T173 ScanButton words the time through `describeLastPull()`",
  /describeLastPull\(/.test(scanButtonDef),
  "the component does not call the tested module — it must not word a time itself"
);
check(
  "(2) T173 the rendered words are the module's `chip` (the AGE)",
  /\{\s*`Last pull: \$\{lastPullSentence\.chip\}`\s*\}/.test(scanButtonDef),
  "the row does not print `describeLastPull().chip`, or it prints a hand-built string instead"
);
check(
  "(2) T173 no local timestamp arithmetic or formatter in the component",
  !/formatPullAge\(|formatPullStamp\(|new Date\(|age_seconds|toLocaleString|Intl\.DateTimeFormat/.test(
    scanButtonDef
  ),
  "a second age/date formatter was written beside the module's (§T68's one-formatter rule)"
);

{
  /** One `scan_runs` row, as `/api/scan/status` reports it (§T68). */
  const entry = (overrides: Partial<LastPullEntry> = {}): LastPullEntry => ({
    finished_at: "2026-12-23 09:34:00",
    started_at: "2026-12-23 09:30:00",
    platform: "all",
    status: "completed",
    total_found: 120,
    new_items: 4,
    age_seconds: 7200,
    stale: false,
    ...overrides,
  });
  const payload = (overrides: Partial<LastPullPayload> = {}): LastPullPayload => ({
    server_now: "2026-12-23 11:34:00",
    source: "scan_runs",
    stale_after_seconds: 93600,
    global: entry(),
    by_platform: {},
    ...overrides,
  });
  /** The exact instant `server_now` names, so the age is measured without a browser clock. */
  const measuredAt = Date.UTC(2026, 11, 23, 11, 34, 0);

  // (a) A finished pull: the age, not a date — the words the owner has asked for twice now
  // (§T146 and §T173).
  equal(
    "(2) T173 a finished pull prints the AGE",
    describeLastPull(payload(), { timeZone: "UTC", nowMs: measuredAt }).chip,
    "2 hours ago"
  );

  // (b) No finished pull ever: the module's `never`. Not a fake age, and not "just now".
  equal(
    "(2) T173 no finished pull renders the module's `never`",
    describeLastPull(payload({ global: null }), { timeZone: "UTC", nowMs: measuredAt }).chip,
    "never"
  );
  check(
    "(2) T173 `never` never reads as a fresh pull",
    describeLastPull(payload({ global: null })).chip !== "2 hours ago" &&
      describeLastPull(payload({ global: null })).chip !== "just now"
  );

  // (c) The history could not be read: the module's `unknown` — for a payload that says so AND
  // for no payload at all (nothing has been read yet, which is not the same claim as `never`:
  // §T68's rule is that an unreadable history is never dressed up as a plausible age).
  equal(
    "(2) T173 an unreadable history renders the module's `unknown` (source)",
    describeLastPull(payload({ source: "unavailable" }), { timeZone: "UTC", nowMs: measuredAt })
      .chip,
    "unknown"
  );
  equal(
    "(2) T173 no payload at all renders the module's `unknown`",
    describeLastPull(null).chip,
    "unknown"
  );
  check(
    "(2) T173 `unknown` is not a fallback age",
    !/\d/.test(describeLastPull(null).chip) &&
      !/\d/.test(describeLastPull(payload({ source: "unavailable" })).chip),
    "an unreadable history printed a number"
  );

  // (d) A stale pull keeps the server's verdict — the component may render that emphasis but
  // may not re-derive it, so the flag is the module's and it is true only when the server says so.
  check(
    "(2) T173 staleness is the server's flag, carried through untouched",
    describeLastPull(payload({ global: entry({ stale: true }) })).stale === true &&
      describeLastPull(payload({ global: entry({ stale: false }) })).stale === false
  );
}

// The emphasis the age row uses for a stale pull is the banner strip's own rose, and a normal row
// is the menu's existing muted 11px (§T173: "in the menu's existing muted style ... check
// neighbours"). No new colour is invented.
check(
  "(2) T173 a stale pull reuses the existing rose emphasis and the normal row stays muted",
  /lastPullSentence\.stale \? 'text-rose-300' : 'text-slate-500'/.test(scanButtonDef) &&
    /text-\[11px\]/.test(scanButtonDef),
  "the age row lost the menu's muted 11px style, or invented a colour for staleness"
);

// ---------------------------------------------------------------------------
// (3) THE BUTTON'S OWN LABEL IS STILL EXACTLY `Scan listings`.
//
// §T162 removed the time from the label because it got long; §T173 puts the time BESIDE the
// button, which is a different place. So the label is pinned exactly, and the age element is
// pinned to be a SIBLING of the button — if it ever moves inside, the label has been re-merged.
// ---------------------------------------------------------------------------
check(
  "(3) T173 the visible button label is exactly `Scan listings` (time not re-merged into it)",
  /isScanning \? 'Pulling Marketplaces\.\.\.' : 'Scan listings'/.test(scanButtonDef),
  "the button label changed shape — the time must live beside it, not inside it"
);
check(
  "(3) T173 the age is rendered OUTSIDE the button, as a sibling in the Scan row",
  (() => {
    const buttonEnd = scanButtonDef.indexOf("</button>");
    const ageAt = scanButtonDef.indexOf('id="scan-last-pull"');
    return buttonEnd >= 0 && ageAt > buttonEnd;
  })(),
  "the age is inside the button again (that is the label §T162 removed)"
);
/**
 * **§T173 follow-up — the owner's wording is "in same row to the right", not "under".** The first
 * cut put the age on its own line (`flex flex-col`); he corrected it the same day:
 * *"show last pulled time in same row to the right of the scan button"*. So what is pinned is the
 * ROW shape: the container is a `flex flex-wrap items-center` row (never a column), both children
 * are its direct children, and the age comes second in source order — which in a left-to-right
 * flex row is to the right. `flex-wrap` survives on purpose (§T46: wrap, don't overflow); a fixed
 * breakpoint that switches layouts would be the split-render defect.
 */
check(
  "(3) T173 the age sits in the SAME row, to the RIGHT of the button",
  (() => {
    const rowAt = scanButtonDef.indexOf("<div className=");
    const rowEnd = rowAt < 0 ? -1 : scanButtonDef.indexOf(">", rowAt);
    const rowTag = rowAt < 0 || rowEnd < 0 ? "" : scanButtonDef.slice(rowAt, rowEnd + 1);
    const ageAt = scanButtonDef.indexOf('id="scan-last-pull"');
    const buttonAt = scanButtonDef.indexOf('id="btn-scan-marketplaces"');
    return (
      /flex\b/.test(rowTag) &&
      /flex-wrap\b/.test(rowTag) &&
      /items-center\b/.test(rowTag) &&
      !/flex-col\b/.test(rowTag) &&
      buttonAt >= 0 &&
      ageAt > buttonAt
    );
  })(),
  "the age is not in the button's own row to its right (a column, or the wrong order, is what the owner corrected)"
);

// ---------------------------------------------------------------------------
// (4) ARIA: the time is part of the Scan row's accessible description, not an unlabelled span a
// screen reader skips. The button names its description and the element carrying that id is the
// age line. The module's full sentence is that line's `title`, so `never` / `unknown` explain
// themselves and a finished pull still has its exact time reachable.
//
// The BUTTON's own `title` stays §T162's: the reason it may be disabled, never a timestamp. That
// is the half of §T162 this card does not reverse (the brief: "Do not put the time back into the
// button's own label").
// ---------------------------------------------------------------------------
check(
  "(4) T173 the button's accessible description is the age line",
  /aria-describedby="scan-last-pull"/.test(scanButtonDef) &&
    /id="scan-last-pull"/.test(scanButtonDef),
  "the time is an unassociated span: a screen reader reads the button and skips it"
);
check(
  "(4) T173 the button's own title is still only the disabled reason (§T162 kept)",
  scanButtonTag.length > 0 &&
    /title=\{disabledTitle\}/.test(scanButtonTag) &&
    !/title=\{lastPullSentence/.test(scanButtonTag),
  `the time went back into the button's own tooltip, which §T162 removed: ${scanButtonTag}`
);
check(
  "(4) T173 the age line's tooltip is the module's whole sentence",
  /title=\{lastPullSentence\.text\}/.test(scanButtonDef),
  "the age line has no title, so `never`/`unknown` are stated nowhere and the exact time is lost"
);
equal(
  "(4) T173 the description target exists exactly once",
  countOccurrences(scanButtonDef, 'id="scan-last-pull"'),
  1
);

// ---------------------------------------------------------------------------
// (5) The stale-pull strip in `ScanBanner` is untouched (§T173 is not allowed to move it), so
// the banner still explains a stale pull in words.
// ---------------------------------------------------------------------------
check(
  "(5) T173 the banner keeps its stale strip and the strips it still owns",
  scanBanner.includes("lastPullSentence.stale") &&
    scanBanner.includes("blockedTargets.length > 0") &&
    scanBanner.includes("progress.isScanning") &&
    scanBanner.includes("btn-open-solve-panel"),
  "a banner strip moved or vanished with the button"
);

// ---------------------------------------------------------------------------
// (6) The glossary still names the Scan row, and it now says where the time went. A document
// that still claims there is no last-scan time is the §T118 defect the glossary exists to stop.
// ---------------------------------------------------------------------------
{
  const labelsModule = readSource("utils/feedLabels.ts");
  const entry = (() => {
    const at = labelsModule.indexOf('label: "Last pull is stale"');
    return at < 0 ? "" : labelsModule.slice(at, at + 1400);
  })();
  check(
    "(6) T173 the glossary entry for the Scan row documents the time a reader now sees",
    entry.length > 0 &&
      entry.includes('id: "scan-last-pull"') &&
      entry.includes("Last pull: 2 hours ago") &&
      entry.includes("never") &&
      entry.includes("unknown"),
    "the glossary row does not describe `#scan-last-pull`, its age, or the two empty states"
  );
  check(
    "(6) T173 the glossary no longer claims the time is not displayed (§T162's sentence)",
    !/No last-scan time is displayed any more/.test(labelsModule),
    "the glossary still carries §T162's 'no last-scan time' sentence, which §T173 reversed"
  );
}

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`scanRow: ${failures.length} of ${checks} check(s) FAILED\n`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log(`scanRow: ${checks} checks passed`);