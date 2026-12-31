/**
 * Offline assertions for the "Mark all as seen" action (TASKS.md §T71).
 *
 * Same shape as `soldState.test.ts` / `columns.test.ts` — pure data in, pure data out, no
 * DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/seenAction.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is the card's `check` gate for the
 * wording and the treatment. The rendering itself is covered by the §T41-style browser
 * check recorded in the card's Evidence table: this module has no DOM, and the repo has no
 * browser harness in the image.
 *
 * **The failing-first proof.** On the parent commit there is no `seenAction.ts` at all, so
 * this suite cannot even be imported (`Cannot find module './seenAction'`) — that is the
 * red state. The three claims it pins that a reader can check by eye on the old markup:
 * the label was the words `Mark All Seen` with no count, the tooltip said only "Mark all
 * current items as seen" (`current` is ambiguous: page? filter? window?), and the button
 * wore the neutral `bg-[#141824] border-[#232b3d]` chip of the filters beside it.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  SEEN_ACTION_CLASSES,
  SEEN_ACTION_RULE,
  SEEN_ACTION_SCOPE,
  seenActionDisabled,
  seenActionHint,
  seenActionLabel,
  showsSeenAction,
} from "./seenAction";

const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = resolve(here, "..");
const stripComments = (source: string): string =>
  source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^[ \t]*\/\/.*$/gm, "");
const appSource = stripComments(readFileSync(resolve(srcRoot, "App.tsx"), "utf8"));
const filterBarSource = stripComments(
  readFileSync(resolve(srcRoot, "components", "FilterBar.tsx"), "utf8")
);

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
// (c) §T93 part 2: the label states the scope truthfully — a count OF THIS PAGE
// ---------------------------------------------------------------------------

/**
 * §T111 shortened the words and kept both load-bearing halves. The user, verbatim: *"since it's
 * mark all listings in page, it's too verbose. just ask mark all listings in page."* So the
 * label is `Mark all <n> in page`: the count (§T93's whole point — a number the reader can check
 * against the grid) and the word "page" (the only thing separating this from a feed-wide write).
 *
 * It is SHORTER than §T93's `Mark 600 listings seen on this page` (38 chars → 23) and it is still
 * one assertion away from the §T93 defect: `Mark all 600` would be the same number with no scope.
 */
equal("100 rows -> 'Mark all 100 in page'", seenActionLabel(100), "Mark all 100 in page");
equal("98 rows -> the 98 the grid shows, not the window", seenActionLabel(98), "Mark all 98 in page");
equal("600 rows -> 'Mark all 600 in page'", seenActionLabel(600), "Mark all 600 in page");
/** No plural/singular branch any more: "all 1 in page" is one page's one row, and reads fine. */
equal("one row reads the same way, with its own count", seenActionLabel(1), "Mark all 1 in page");
equal("thousands are grouped, as the rest of the feed prints them", seenActionLabel(2000), "Mark all 2,000 in page");
equal("0 reads a count of 0 (and is disabled), never a promise", seenActionLabel(0), "Mark all 0 in page");
equal("a negative count cannot print '-3'", seenActionLabel(-3), "Mark all 0 in page");
equal("a NaN count cannot print 'NaN'", seenActionLabel(Number.NaN), "Mark all 0 in page");

// The report, as a property: the OLD label printed "Mark 100 seen" / "Mark 98 seen" and said
// nothing about what 100 meant. Every count must still carry the words that define it.
check(
  "the label names the scope ('in page') for every count it can print",
  [0, 1, 98, 100, 600, 2000].every((n) => / in page$/.test(seenActionLabel(n))),
  seenActionLabel(100)
);
/** §T111's own acceptance: the scope survives, and the label is genuinely shorter than §T93's. */
check(
  "the label is shorter than §T93's, and still says which page",
  seenActionLabel(600).length < "Mark 600 listings seen on this page".length &&
    seenActionLabel(600).includes("page"),
  `${seenActionLabel(600).length} chars: ${seenActionLabel(600)}`
);
/**
 * §T111 changed the words but not this property. `Mark all … in page` contains the word "all",
 * and that is fine: "all **in page**" is the page's rows. What must never come back is a claim
 * about the whole feed — "all listings", "everything", or a bare "all" with no set after it —
 * because that is the ambiguity §T93's defect was made of. Asserted across the counts a big feed
 * can print, including one larger than the 2,000-row window.
 */
check(
  "the label never claims the whole feed ('all listings' / 'everything' / a bare 'all')",
  [600, 2000, 40000].every((n) => {
    const label = seenActionLabel(n);
    return !/all listings/i.test(label) && !/everything/i.test(label) && /all [\d,]+ in page$/.test(label);
  }),
  seenActionLabel(40000)
);
check(
  "the label does not count unseen rows — it counts what it marks (100 of 600, not 500)",
  seenActionLabel(100) !== seenActionLabel(600),
  seenActionLabel(100)
);
/**
 * The tooltip: the scope first (`this page`), the number in words, the irreversible warning,
 * and what is NOT touched. A reader who only sees the tooltip gets the same claim the label
 * makes — this is where "another page" is spelled out, since the label is too short for it.
 */
check(
  "the hint says how many rows, in words",
  seenActionHint(600).includes("all 600 listings on this page"),
  seenActionHint(600)
);
/**
 * §T111 **inverted** this check. It used to read `includes("cannot be undone")`, and that sentence
 * was true until the Undo affordance existed. Now the hint must say the opposite — and it must not
 * over-promise either: the window is bounded, so the sentence names it. A hint that lies is worse
 * than no hint (§T111's own rule), which is why this is an assertion rather than a comment.
 */
check(
  "the hint no longer says the action cannot be undone",
  !/cannot be undone/i.test(seenActionHint(600)),
  seenActionHint(600)
);
check(
  "the hint says what CAN be undone, and for how long",
  /undo/i.test(seenActionHint(600)) && seenActionHint(600).includes("8 seconds"),
  seenActionHint(600)
);
check(
  "the hint still says Clear Seen does not restore anything (true after the window too)",
  seenActionHint(600).includes("does not restore it"),
  seenActionHint(600)
);
check(
  "the hint says what is NOT touched (another page / another filter / outside the window)",
  seenActionHint(600).includes("another page") && seenActionHint(600).includes("another filter"),
  seenActionHint(600)
);
check("the hint says 'listing', singular, for one row", seenActionHint(1).includes("the 1 listing on this page"), seenActionHint(1));
equal("at 0 the hint is an explanation, not a warning", seenActionHint(0), "This page has no unseen listings, so there is nothing to mark.");
equal("the scope constant is 'page'", SEEN_ACTION_SCOPE, "page");
check(
  "the shared rule names the grid, not the loaded window and not the database",
  SEEN_ACTION_RULE.includes("the grid is showing") &&
    !/currently loaded/i.test(SEEN_ACTION_RULE) &&
    !/all listings/i.test(SEEN_ACTION_RULE),
  SEEN_ACTION_RULE
);

// ---------------------------------------------------------------------------
// Never vanishes on click: rendered whenever the feed is, disabled at 0
// ---------------------------------------------------------------------------

equal("the action is always rendered in the feed view", showsSeenAction(), true);
equal("0 unseen -> disabled", seenActionDisabled(0), true);
equal("NaN unseen -> disabled", seenActionDisabled(Number.NaN), true);
equal("1 unseen -> enabled", seenActionDisabled(1), false);
equal("600 unseen -> enabled", seenActionDisabled(600), false);

// ---------------------------------------------------------------------------
// (b) The treatment: distinct from the filter chips and from the primary blue
// ---------------------------------------------------------------------------

check(
  "the button is outlined in amber",
  SEEN_ACTION_CLASSES.includes("border-amber-600/60") && SEEN_ACTION_CLASSES.includes("text-amber-300"),
  SEEN_ACTION_CLASSES
);
check(
  "it does not wear the neutral filter-chip background",
  !SEEN_ACTION_CLASSES.includes("bg-[#141824]") && !SEEN_ACTION_CLASSES.includes("bg-slate-800"),
  SEEN_ACTION_CLASSES
);
check(
  "it is not the primary Browse blue (or any solid fill)",
  !SEEN_ACTION_CLASSES.includes("bg-blue") && !/(^|\s)bg-(amber|rose|emerald)-[5-9]00/.test(SEEN_ACTION_CLASSES),
  SEEN_ACTION_CLASSES
);
check(
  "it is not the emerald Price Drops or the slate Sold chip",
  !SEEN_ACTION_CLASSES.includes("emerald") && !SEEN_ACTION_CLASSES.includes("slate-"),
  SEEN_ACTION_CLASSES
);

// ---------------------------------------------------------------------------
// §T157: the pager frames carry Mark-all (top desktop + footer); the toolbar copy stays gone
// ---------------------------------------------------------------------------

const FOOTER_ID: string = "btn-mark-all-seen-footer";
const TOP_ID: string = "btn-mark-all-seen";
check(
  "§T157 the two pager slots keep their ids (`btn-mark-all-seen` top, `-footer` bottom)",
  appSource.includes(`id="${TOP_ID}"`) &&
    appSource.includes(`id="${FOOTER_ID}"`) &&
    (appSource.match(/<MarkAllSeenButton/g) ?? []).length === 2,
  "the top/footer Mark-all-seen renders or their ids are missing"
);
check(
  "§T157 the toolbar's historical `btn-mark-all-seen` render is gone",
  !filterBarSource.includes('id="btn-mark-all-seen"') &&
    !filterBarSource.includes("<MarkAllSeenButton"),
  "FilterBar still renders the toolbar Mark-all-seen copy"
);

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\nseenAction: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} seenAction assertion(s) failed`);
}

console.log(`seenAction: ${checks} checks passed`);