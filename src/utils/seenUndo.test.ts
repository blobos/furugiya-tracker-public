/**
 * Offline assertions for the Undo affordance behind "Mark all seen" (TASKS.md §T111).
 *
 * Same shape as `seenAction.test.ts` / `seenState.test.ts` — pure data in, pure data out, no DOM,
 * no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/seenUndo.test.ts
 *
 * **The failing-first proof.** `src/utils/seenUndo.ts` does not exist on the parent commit
 * (`8edbbc6`), so this file cannot even be imported there — `tsx` stops with
 * `Error: Cannot find module './seenUndo'` — and that is the red state. The four claims it pins
 * are each checkable by eye on the parent's behaviour:
 *
 *   (a) an Undo offer exists after a press, and it lasts a bounded time (`SEEN_UNDO_MS`);
 *   (b) the inverse is the keys the press **newly** wrote — never the already-seen rows the bulk
 *       request also carries, and never `clearViewedItems()`'s global wipe;
 *   (c) pressing it puts the set back to its prior contents, and no unrelated key moves;
 *   (d) the sentence that said "cannot be undone" is gone (`seenAction.test.ts` pins the new hint).
 */
import {
  SEEN_UNDO_ID_SUFFIX,
  SEEN_UNDO_LABEL,
  SEEN_UNDO_MS,
  SEEN_UNDO_SECONDS,
  seenUndoExpired,
  seenUndoHint,
  seenUndoLine,
  undoOfferFor,
  withUndoneSeen,
} from "./seenUndo";
import { SEEN_ACTION_UNDO_SENTENCE, seenActionHint } from "./seenAction";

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
// (a) An offer exists, and it is bounded in time rather than sticky
// ---------------------------------------------------------------------------

/** The page: three unseen rows and one the user had already marked before this press. */
const PAGE = ["mercari:1", "mercari:2", "mercari:3", "rakuten:9"];
/** The user's seen set before the press: `rakuten:9` is the one already marked. */
const BEFORE = ["rakuten:9"];

const offer = undoOfferFor(BEFORE, PAGE);
check("a press that marks new rows offers an Undo", offer !== null);
equal(
  "(a) the inverse is the rows the press NEWLY marked, not every key it sent",
  offer ? offer.keys : [],
  ["mercari:1", "mercari:2", "mercari:3"]
);
check(
  "(a) the already-seen row is not in the inverse — undoing must not un-see an earlier flag",
  offer ? !offer.keys.includes("rakuten:9") : false,
  JSON.stringify(offer ? offer.keys : null)
);
equal("(a) the offer keeps the prior set as its snapshot", offer ? offer.snapshot : [], BEFORE);
check("(a) the window is a real number of milliseconds", Number.isFinite(SEEN_UNDO_MS) && SEEN_UNDO_MS > 0);
check("(a) the window is the same number in seconds, derived not retyped", SEEN_UNDO_SECONDS === SEEN_UNDO_MS / 1000);
equal("(a) the window is 8 seconds", SEEN_UNDO_SECONDS, 8);
check(
  "(a) just before the window closes the offer is still live",
  seenUndoExpired(1000, 1000 + SEEN_UNDO_MS - 1) === false,
  `at ${SEEN_UNDO_MS - 1} ms`
);
check(
  "(a) at the window's edge the offer is expired",
  seenUndoExpired(1000, 1000 + SEEN_UNDO_MS) === true,
  `at ${SEEN_UNDO_MS} ms`
);
check(
  "(a) a backwards clock does not delete the affordance early",
  seenUndoExpired(5000, 1000) === false,
  "a suspended laptop must not lose the undo"
);
check("(a) a NaN clock reads as expired, never as a stuck offer", seenUndoExpired(Number.NaN, 1) === true);
equal("(a) the control's visible word is short", SEEN_UNDO_LABEL, "Undo");
equal("(a) the id suffix makes both instances addressable", SEEN_UNDO_ID_SUFFIX, "-undo");

// ---------------------------------------------------------------------------
// (b) Nothing to undo means no control — a press over an all-seen page wrote nothing
// ---------------------------------------------------------------------------

check(
  "(b) a press over rows that were ALL already seen offers no Undo",
  undoOfferFor(BEFORE, ["rakuten:9"]) === null,
  "an Undo that reverses a no-op is a lie"
);
check("(b) an empty write offers no Undo", undoOfferFor(BEFORE, []) === null);
check(
  "(b) a key the press sent twice appears in the inverse once",
  JSON.stringify(undoOfferFor([], ["m:1", "m:1", " m:1 "])) ===
    JSON.stringify({ keys: ["m:1"], snapshot: [] }),
  JSON.stringify(undoOfferFor([], ["m:1", "m:1", " m:1 "]))
);
check(
  "(b) a blank key can never become an inverse",
  undoOfferFor([], ["", "   "]) === null,
  "an empty item_key is not an identity (§T96's rule, reused)"
);

// ---------------------------------------------------------------------------
// (c) The undo restores the prior contents AND leaves every unrelated key alone
// ---------------------------------------------------------------------------

/** What the screen shows right after the optimistic write: the press's rows plus the old flag. */
const AFTER_PRESS = [...BEFORE, "mercari:1", "mercari:2", "mercari:3"];

const undone = withUndoneSeen(AFTER_PRESS, { offer, ok: true });
equal("(c) after Undo the set is its prior contents again", undone, BEFORE);
check(
  "(c) no unrelated key was unmarked: the earlier flag survives",
  undone.includes("rakuten:9"),
  JSON.stringify(undone)
);
check(
  "(c) the rows the press marked are gone from the set",
  ["mercari:1", "mercari:2", "mercari:3"].every((key) => !undone.includes(key)),
  JSON.stringify(undone)
);
/** The acceptance's own property, stated once: undo changes exactly the inverse, nothing else. */
const inverseKeys = offer ? offer.keys : [];
const unaffected = AFTER_PRESS.filter((key) => !inverseKeys.includes(key));
check(
  "(c) undo changes exactly the inverse — every other key is untouched",
  unaffected.every((key) => undone.includes(key) === AFTER_PRESS.includes(key)),
  `unrelated keys were ${JSON.stringify(unaffected)}`
);
/**
 * The inverse that was rejected. `clearViewedItems()` answers with an empty set, which would also
 * drop `rakuten:9` — so a later "simplification" back to the global clear fails here rather than
 * silently un-seeing rows the user marked on other pages.
 */
check(
  "(c) the global clear is NOT the inverse: it would have dropped the earlier flag",
  undone.includes("rakuten:9"),
  "undo must not behave like Clear Seen"
);

const refused = withUndoneSeen(AFTER_PRESS, { offer, ok: false });
equal("(c) a refused undo leaves the set exactly as it was", refused, AFTER_PRESS);
equal("(c) no offer -> no change", withUndoneSeen(AFTER_PRESS, { offer: null, ok: true }), AFTER_PRESS);

// ---------------------------------------------------------------------------
// (d) The words: short on screen, precise in the tooltip, and no "cannot be undone"
// ---------------------------------------------------------------------------

equal("(d) the visible line says how many were just marked", seenUndoLine(3), "Marked 3 seen");
check(
  "(d) the tooltip names the inverse's scope: only the rows this page just marked",
  seenUndoHint(600).includes("and only those") && seenUndoHint(600).includes("another page"),
  seenUndoHint(600)
);
check(
  "(d) the tooltip states the window, read from the same constant the timer uses",
  seenUndoHint(600).includes(`Available for ${SEEN_UNDO_SECONDS} seconds`),
  seenUndoHint(600)
);
check(
  "(d) the old hint's promise is gone: it no longer says the action cannot be undone",
  !/cannot be undone/i.test(seenActionHint(600)),
  seenActionHint(600)
);
check(
  "(d) the hint now says what CAN be undone",
  /undo/i.test(seenActionHint(600)),
  seenActionHint(600)
);
check(
  "(d) the hint names the window, so it matches the control that disappears",
  seenActionHint(600).includes(`${SEEN_UNDO_SECONDS} seconds`),
  seenActionHint(600)
);
check(
  "(d) the shared sentence is scoped to the WINDOW, not to forever",
  /undo/i.test(SEEN_ACTION_UNDO_SENTENCE) && !/cannot be undone/i.test(SEEN_ACTION_UNDO_SENTENCE),
  SEEN_ACTION_UNDO_SENTENCE
);

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\nseenUndo: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} seenUndo assertion(s) failed`);
}

console.log(`seenUndo: ${checks} checks passed`);