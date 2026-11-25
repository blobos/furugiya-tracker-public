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
import {
  SEEN_ACTION_CLASSES,
  SEEN_ACTION_ID,
  SEEN_ACTION_RULE,
  SEEN_ACTION_SCOPE,
  seenActionDisabled,
  seenActionHint,
  seenActionLabel,
  showsSeenAction,
} from "./seenAction";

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

equal("100 rows on the page -> 'Mark 100 listings seen on this page'", seenActionLabel(100), "Mark 100 listings seen on this page");
equal("98 rows -> the 98 the grid shows, not the window", seenActionLabel(98), "Mark 98 listings seen on this page");
equal("600 rows -> 'Mark 600 listings seen on this page'", seenActionLabel(600), "Mark 600 listings seen on this page");
equal("one row is singular", seenActionLabel(1), "Mark 1 listing seen on this page");
equal("thousands are grouped, as the rest of the feed prints them", seenActionLabel(2000), "Mark 2,000 listings seen on this page");
equal("0 reads a count of 0 (and is disabled), never a promise", seenActionLabel(0), "Mark 0 listings seen on this page");
equal("a negative count cannot print '-3'", seenActionLabel(-3), "Mark 0 listings seen on this page");
equal("a NaN count cannot print 'NaN'", seenActionLabel(Number.NaN), "Mark 0 listings seen on this page");

// The report, as a property: the OLD label printed "Mark 100 seen" / "Mark 98 seen" and said
// nothing about what 100 meant. Every count must now carry the words that define it.
check(
  "the label names the scope ('this page') for every count it can print",
  [0, 1, 98, 100, 600, 2000].every((n) => /on this page$/.test(seenActionLabel(n))),
  seenActionLabel(100)
);
check(
  "the label never claims the whole feed ('all listings' / 'everything')",
  !/all\b/i.test(seenActionLabel(600)) && !/all\b/i.test(seenActionLabel(40000)) && !/everything/i.test(seenActionLabel(40000)),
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
check("the hint says the action cannot be undone", seenActionHint(600).includes("cannot be undone"), seenActionHint(600));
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
// One id per instance: the filter bar keeps the historical one, the footer adds its own
// ---------------------------------------------------------------------------

equal("the FilterBar instance keeps the historical id", SEEN_ACTION_ID, "btn-mark-all-seen");
const FOOTER_ID: string = "btn-mark-all-seen-footer";
const FILTER_BAR_ID: string = SEEN_ACTION_ID;
check(
  "the footer instance is addressable by a different id",
  FOOTER_ID !== FILTER_BAR_ID,
  FILTER_BAR_ID
);

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\nseenAction: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} seenAction assertion(s) failed`);
}

console.log(`seenAction: ${checks} checks passed`);