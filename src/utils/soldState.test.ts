/**
 * Offline assertions for the sold-listing indicator (TASKS.md §T54, extended by §T61 and §T168).
 *
 * Same shape as `productCategories.test.ts` / `columns.test.ts` — pure data in, pure data out,
 * no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/soldState.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as the card's gate and moves
 * the `check` count.
 *
 * **The failing-first proof.** Every block below reads a field the parent commit never read:
 * `isSold` was declared in `src/types.ts:110` and had **no reader anywhere in `src/`**, and the
 * `App.tsx` mapper dropped `d.is_sold` entirely, so on the parent every one of these values is
 * `undefined`. Run against the parent's shape, the eight `isSoldListing` expectations below are
 * the ones that go red (a sold row reads `false`); the filter, count and label assertions fail
 * for the same reason — "nothing is ever sold" is what the parent actually did.
 *
 * The rule the card states, in the user's own words: *"i guess this is fine for user to see past
 * pricing for similar items. so i guess we just need to add a sold/removed listing indicator."*
 * So: sold rows stay in the feed by default, they are labelled wherever they render, and the one
 * narrowing is opt-in.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { ListingItem } from "../types";
import {
  DEFAULT_SOLD_FILTER,
  SOLD_BADGE_HINT,
  SOLD_BADGE_LABEL,
  SOLD_DETAIL_IMAGE_CLASSES,
  SOLD_DETAIL_NOTE,
  SOLD_CONTENT_CLASSES,
  SOLD_FILTER_STORAGE_KEY,
  SOLD_IMAGE_CLASSES,
  SOLD_ON_PHOTO_CLASSES,
  SOLD_ON_PHOTO_LABEL,
  SOLD_MARKER_SURFACES,
  SOLD_PRICE_ANNOUNCEMENT,
  SOLD_PRICE_CLASSES,
  SOLD_PRICE_RULE_CLASSES,
  SOLD_STRUCK_PRICE_SURFACES,
  SOLD_SURFACES,
  SOLD_SURFACE_CLASSES,
  countSoldListings,
  isSoldListing,
  matchesSoldFilter,
  showsSoldMarker,
  soldFilterHint,
  soldFilterLabel,
  soldPriceAccessibleText,
  soldPriceLabel,
  toSoldFilter,
  toggleSoldFilter,
} from "./soldState";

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

/** The smallest thing that satisfies the helper's `Pick<ListingItem, "isSold">`. */
const row = (isSold?: boolean) => ({ isSold });

// ---------------------------------------------------------------------------
// test_a_sold_row_is_identified_by_is_sold_alone
// ---------------------------------------------------------------------------

/**
 * The indicator has exactly one input, and it is `isSold`. `true` is sold; `false` and
 * `undefined` are not. The `undefined` case is the one that matters: `isSold?: boolean` is
 * optional, so a row from an old cached snapshot or a platform that never reports availability
 * arrives without the key — and calling that "sold" would mislabel live stock.
 */
equal("isSold: true is a sold row", isSoldListing(row(true)), true);
equal("isSold: false is a live row", isSoldListing(row(false)), false);
equal("isSold: undefined is not a sold row", isSoldListing(row(undefined)), false);
equal("isSold: a missing key is not a sold row", isSoldListing({} as Pick<ListingItem, "isSold">), false);
// A truthy-but-not-true value is never treated as sold — strict, not coercing.
equal(
  "isSold: a non-boolean truthy value does not mark a row sold",
  isSoldListing({ isSold: 1 as unknown as boolean }),
  false
);

// ---------------------------------------------------------------------------
// test_sold_rows_are_shown_by_default
// ---------------------------------------------------------------------------

/**
 * The user asked for the rows to **stay** (*"this is fine for user to see past pricing"*), so the
 * default is `'show'` and, under it, the predicate keeps every row — sold ones included. This is
 * the assertion that fails first if a future change makes hiding the default.
 */
equal("the default filter is 'show'", DEFAULT_SOLD_FILTER, "show");
equal("default: a sold row is kept", matchesSoldFilter(row(true), DEFAULT_SOLD_FILTER), true);
equal("default: a live row is kept", matchesSoldFilter(row(false), DEFAULT_SOLD_FILTER), true);
equal("default: a row of unknown availability is kept", matchesSoldFilter(row(undefined), DEFAULT_SOLD_FILTER), true);
equal("show: a sold row is kept", matchesSoldFilter(row(true), "show"), true);
equal("show: a live row is kept", matchesSoldFilter(row(false), "show"), true);
equal("show: an unknown row is kept", matchesSoldFilter(row(undefined), "show"), true);

// ---------------------------------------------------------------------------
// test_the_toggle_narrows_to_live_stock_and_is_reversible
// ---------------------------------------------------------------------------

/**
 * `'hide'` drops **only** rows positively marked sold, and one click each way returns to the
 * previous state (`toggleSoldFilter` is its own inverse). An unknown-availability row survives
 * hiding, because hiding something we cannot prove is sold would silently shrink the feed.
 */
equal("hide: a sold row is dropped", matchesSoldFilter(row(true), "hide"), false);
equal("hide: a live row is kept", matchesSoldFilter(row(false), "hide"), true);
equal("hide: an unknown row is kept", matchesSoldFilter(row(undefined), "hide"), true);

equal("toggling 'show' hides", toggleSoldFilter("show"), "hide");
equal("toggling 'hide' shows", toggleSoldFilter("hide"), "show");
equal("the toggle is its own inverse", toggleSoldFilter(toggleSoldFilter("show")), "show");
equal("... from either state", toggleSoldFilter(toggleSoldFilter("hide")), "hide");

// ---------------------------------------------------------------------------
// test_a_persisted_preference_cannot_hide_the_feed_by_accident
// ---------------------------------------------------------------------------

/**
 * Only an exact `true` (what `JSON.parse("true")` yields for the stored value) hides. Every
 * other thing — a missing key, the string `"true"`, `0`, junk, an object — shows, because the
 * failure mode being guarded against is 13,498 rows vanishing on a corrupt preference.
 */
equal("preference: true hides", toSoldFilter(true), "hide");
equal("preference: missing shows", toSoldFilter(null), "show");
equal("preference: false shows", toSoldFilter(false), "show");
equal("preference: the string 'true' shows", toSoldFilter("true"), "show");
equal("preference: 0 shows", toSoldFilter(0), "show");
equal("preference: junk shows", toSoldFilter({ hide: true }), "show");
equal("preference key follows the fi_ convention", SOLD_FILTER_STORAGE_KEY, "fi_hide_sold");

// ---------------------------------------------------------------------------
// test_the_marking_does_not_rely_on_colour_alone
// ---------------------------------------------------------------------------

/**
 * §T54 acceptance (b), and the same rule §T33's scan-state tags follow: a **word** carries the
 * meaning and the reduced-opacity/desaturated treatment reinforces it. So the label must be a
 * real word a reader can parse in greyscale, and the surface classes must exist.
 */
equal("the badge is a word, not a colour", SOLD_BADGE_LABEL, "SOLD");
check("the badge word is uppercase ASCII", /^[A-Z ]+$/.test(SOLD_BADGE_LABEL), SOLD_BADGE_LABEL);
check("the badge hint explains what sold means", SOLD_BADGE_HINT.length > 40, SOLD_BADGE_HINT);
check(
  "the badge hint says the row is kept on purpose",
  /kept in the feed/i.test(SOLD_BADGE_HINT),
  SOLD_BADGE_HINT
);
check(
  "the detail note says the purchase may not complete",
  /no longer complete a purchase/i.test(SOLD_DETAIL_NOTE),
  SOLD_DETAIL_NOTE
);
check(
  "the content treatment carries a non-colour signal (opacity)",
  /opacity-\d+/.test(SOLD_CONTENT_CLASSES),
  SOLD_CONTENT_CLASSES
);
/**
 * §T54 acceptance (b) still holds — a sold row carries a non-colour signal — but **the signal is
 * no longer on the surface**. §T168 follow-up moved the desaturation from the card *root* to the
 * `<img>`, because a `filter` on the root desaturated the text too (see the §T168 block at the end
 * of this file). So this asserts what is true now, rather than deleting the check:
 *
 * 1. the surface keeps its **dashed border** (a non-colour mark that costs the text nothing), and
 *    carries **no filter of its own**;
 * 2. the **image** is where the desaturation lives, and it does carry one (`grayscale-25`, asserted
 *    in the §T168 block).
 *
 * The requirement is "a sold row is marked by more than colour". It is satisfied by the dashed
 * border here plus the desaturated picture there — just not by both on the same element, which is
 * what the old form of this assertion implied.
 */
check(
  "the surface treatment carries a non-colour signal (a dashed border, and no filter)",
  /border-dashed/.test(SOLD_SURFACE_CLASSES) && !/saturate-\d+/.test(SOLD_SURFACE_CLASSES),
  SOLD_SURFACE_CLASSES
);
check(
  "the non-colour signal lives on the image, not on the surface that holds the text",
  /grayscale-\d+/.test(SOLD_IMAGE_CLASSES) && !/grayscale/.test(SOLD_SURFACE_CLASSES),
  `${SOLD_IMAGE_CLASSES} / ${SOLD_SURFACE_CLASSES}`
);
check(
  "the image treatment carries a non-colour signal (a partial desaturate)",
  /grayscale-25/.test(SOLD_IMAGE_CLASSES),
  SOLD_IMAGE_CLASSES
);
// The reason the dimming lives on an inner wrapper and not the card root: the root already
// carries the seen-state `opacity-85`, and two `opacity-*` on one element do not add up.
check(
  "the surface classes do NOT set opacity (it would fight the seen-state opacity-85)",
  !/opacity-\d+/.test(SOLD_SURFACE_CLASSES),
  SOLD_SURFACE_CLASSES
);

// ---------------------------------------------------------------------------
// test_the_toggle_states_which_way_it_is_set
// ---------------------------------------------------------------------------

/**
 * Acceptance (d): *"the toggle's state is obvious"*. The label changes with the state and the
 * tooltip spells out that hiding is the non-default, so the control is readable without
 * recalling which colour meant what.
 */
equal("show-state label", soldFilterLabel("show"), "Sold shown");
equal("hide-state label", soldFilterLabel("hide"), "Hide sold");
check("the two labels differ", soldFilterLabel("show") !== soldFilterLabel("hide"));
check("the show hint says sold items are shown", /shown/i.test(soldFilterHint("show")), soldFilterHint("show"));
check("the show hint says a click narrows the feed", /narrow/i.test(soldFilterHint("show")), soldFilterHint("show"));
check("the hide hint says sold items are hidden", /hidden/i.test(soldFilterHint("hide")), soldFilterHint("hide"));
check(
  "the hide hint says a click restores them",
  /show them again/i.test(soldFilterHint("hide")),
  soldFilterHint("hide")
);

// ---------------------------------------------------------------------------
// test_the_sold_count_reported_by_the_toggle
// ---------------------------------------------------------------------------

/** The `N sold` number beside the toggle counts exactly the rows the badge would mark. */
equal("count: nothing loaded", countSoldListings([]), 0);
equal("count: all live", countSoldListings([row(false), row(undefined), row(false)]), 0);
equal("count: all sold", countSoldListings([row(true), row(true)]), 2);
equal(
  "count: a mixed page counts only the sold rows",
  countSoldListings([row(true), row(false), row(true), row(undefined)]),
  2
);
{
  // The count and the badge must never disagree: for every row in a mixed page, the row is
  // counted iff the badge would mark it.
  const page = [row(true), row(false), row(undefined), row(true), row(false)];
  const counted = page.filter((item) => isSoldListing(item)).length;
  equal("count agrees with the badge predicate, row by row", countSoldListings(page), counted);
}

// ---------------------------------------------------------------------------
// The filter composes with the rest of the feed without hiding anything by default
// ---------------------------------------------------------------------------

{
  // A page as the feed actually holds it: sold rows interleaved with live ones, in the original
  // order. `'show'` must be the identity over it — the indicator labels, it does not reorder or
  // drop — and `'hide'` must be a stable compaction that keeps live rows in place.
  const page = [row(false), row(true), row(false), row(undefined), row(true)];
  equal(
    "show is the identity over the page",
    page.filter((item) => matchesSoldFilter(item, "show")),
    page
  );
  equal(
    "hide keeps the live rows in their original order",
    page.filter((item) => matchesSoldFilter(item, "hide")),
    [row(false), row(false), row(undefined)]
  );
}

// ---------------------------------------------------------------------------
// §T61 — the struck price is the marking, and a marker never sits over a photo
// ---------------------------------------------------------------------------

/**
 * The user's request: *"for sold, just strike out the price, the label is blocking too much of
 * the picture."* Three things have to hold, and each one is asserted below rather than described:
 *
 * 1. the strike exists and is a single, real `text-decoration` utility;
 * 2. the struck price is **not** the only signal — the accessible name still says "sold", because
 *    `line-through` is invisible to a screen reader;
 * 3. the two photograph-led surfaces carry no textual marker, and the two text-led ones do.
 */
equal("the strike-through class is line-through", SOLD_PRICE_CLASSES, "line-through text-rose-300!");
check(
  "the sold price carries the strike-through",
  /(^|\s)line-through(\s|$)/.test(SOLD_PRICE_CLASSES),
  SOLD_PRICE_CLASSES
);
check(
  "the sold price carries a red (§T168 — the owner asked for the price to be red)",
  /(^|\s)text-rose-\d+(!|\s|$)/.test(SOLD_PRICE_CLASSES),
  SOLD_PRICE_CLASSES
);
check(
  "the sold price does NOT set a neutral colour (it must not fight the price's own text colour)",
  !/(^|\s)text-(slate|white|gray)-\d/.test(SOLD_PRICE_CLASSES),
  SOLD_PRICE_CLASSES
);
equal("the announcement word is 'sold'", SOLD_PRICE_ANNOUNCEMENT, "sold");

// `soldPriceLabel()` is what every sold price element puts in `aria-label`.
equal("a sold price is announced with 'sold' after it", soldPriceLabel("¥13,000"), "¥13,000, sold");
equal("an HKD price is announced the same way", soldPriceLabel("HK$1,443"), "HK$1,443, sold");
equal("a USD price is announced the same way", soldPriceLabel("$185"), "$185, sold");
equal(
  "the label never doubles a trailing full stop",
  soldPriceLabel("¥13,000."),
  "¥13,000, sold"
);
equal(
  "surrounding whitespace is trimmed",
  soldPriceLabel("  ¥13,000  "),
  "¥13,000, sold"
);
check(
  "the label always ends with the announcement",
  soldPriceLabel("¥0").endsWith(`, ${SOLD_PRICE_ANNOUNCEMENT}`),
  soldPriceLabel("¥0")
);
check(
  "the label contains the price it annotates",
  soldPriceLabel("¥13,000").includes("13,000"),
  soldPriceLabel("¥13,000")
);

// The plain-text form the card's acceptance (c) names, word for word.
equal(
  "the accessible text is '13,000 yen, sold'",
  soldPriceAccessibleText(13000),
  "13,000 yen, sold"
);
equal("no grouping separator below 1000", soldPriceAccessibleText(950), "950 yen, sold");
equal("a different currency label is honoured", soldPriceAccessibleText(185, "USD"), "185 USD, sold");
equal("a non-finite amount degrades to 0, never 'NaN'", soldPriceAccessibleText(Number.NaN), "0 yen, sold");

// ---------------------------------------------------------------------------
// §T61 requirement 4/6 — which surfaces keep a textual marker
// ---------------------------------------------------------------------------

/**
 * The decision, asserted instead of trusted.
 *
 * **§T168 (2026-12-24) reverses §T61 here, and this block is re-cut rather than deleted.** §T61
 * put `grid` and `compact` in the marked-price-only group because a label on the photograph hid
 * the product: *"the label is blocking too much of the picture."* The owner's latest brief is the
 * opposite — *"just put the word SOLD in the middle of the picture … just need to recognize from
 * distance without delay"* — so all four surfaces now carry a marker, and the two that were
 * marker-free are asserted to say so. Keeping the OLD assertions would have shipped a suite that
 * contradicts the product; deleting them would have lost the record that the rule ever existed,
 * which is why the reversal is stated here and in `soldState.ts`.
 */
equal("the grid now paints a marker on the photo (reversal of §T61)", showsSoldMarker("grid"), true);
equal("the compact card now paints a marker on the photo (reversal of §T61)", showsSoldMarker("compact"), true);
equal("the list row keeps a textual marker", showsSoldMarker("list"), true);
equal("the detail modal keeps its textual marker", showsSoldMarker("detail"), true);
equal(
  "no surface is marker-free any more — the §T61 exemption list is now empty",
  SOLD_SURFACES.filter((surface) => !showsSoldMarker(surface)),
  []
);
equal(
  "the struck-price-only group is empty, and that is the reversal, stated as data",
  SOLD_STRUCK_PRICE_SURFACES,
  []
);
equal(
  "the marker-free surfaces and the marker surfaces partition every surface",
  [...SOLD_STRUCK_PRICE_SURFACES, ...SOLD_MARKER_SURFACES].sort(),
  [...SOLD_SURFACES].sort()
);
equal("no surface appears in both groups", SOLD_STRUCK_PRICE_SURFACES.filter((s) => SOLD_MARKER_SURFACES.includes(s)), []);
equal("there are four surfaces, each decided", SOLD_SURFACES.length, 4);
equal("no surface is listed twice", Array.from(new Set(SOLD_SURFACES)).length, SOLD_SURFACES.length);

// ---------------------------------------------------------------------------
// §T61 acceptance (e) — a live row is indistinguishable from before
// ---------------------------------------------------------------------------

{
  // The whole visual delta of this card hangs off `isSoldListing()`. A live row must therefore
  // take the *default* branch on every surface: no strike class, no `aria-label`, no marker.
  const live = { isSold: false };
  const unknown = {} as Pick<ListingItem, "isSold">;
  equal("a live row is never struck", isSoldListing(live) ? SOLD_PRICE_CLASSES : "", "");
  equal("a row of unknown availability is never struck", isSoldListing(unknown) ? SOLD_PRICE_CLASSES : "", "");
  equal("a live row is never announced as sold", isSoldListing(live) ? soldPriceLabel("¥13,000") : undefined, undefined);
  equal(
    "only a sold row takes the strike and the red",
    isSoldListing({ isSold: true }) ? SOLD_PRICE_CLASSES : "",
    SOLD_PRICE_CLASSES
  );
}

// The §T54 filter still shows/hides them, unchanged — this card never touches the predicate.
equal("the sold filter still shows sold rows by default", matchesSoldFilter(row(true), DEFAULT_SOLD_FILTER), true);
equal("the sold filter still hides sold rows on request", matchesSoldFilter(row(true), "hide"), false);
equal("the filter's storage key is untouched by T61", SOLD_FILTER_STORAGE_KEY, "fi_hide_sold");

// ---------------------------------------------------------------------------
// §T168 — the expanded photo is not grey, the thumbnails are half grey, the price is red
// ---------------------------------------------------------------------------
//
// The owner, 2026-12-23, verbatim:
//   *"for sold items, when expanded, don't make it grayscale, have the sold overlay panel is
//    good enough."*
//   *"for the thumbnail of the listing in the listings page, possible to just desaturate it by
//    50% and make the price red."*
//
// Three asks, three blocks. Everything below is a **source read** or a **constant read**, because
// the visible result is CSS on a rendered page — no DOM here, exactly like the rest of this file.

const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = resolve(here, "..");

const blankKeepingNewlines = (text: string): string => text.replace(/[^\n]/g, "");
/**
 * Comments are stripped before every source assertion, the `currencySetting`/`legibility` idiom:
 * the notes in these files *quote* `grayscale` and `SOLD_IMAGE_CLASSES` while explaining what
 * moved, so a plain substring search over the raw file would fail on the explanation (§T51/§T112).
 * Newlines are preserved so a diagnostic still names the real line.
 */
const stripComments = (source: string): string =>
  source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, blankKeepingNewlines)
    .replace(/\/\*[\s\S]*?\*\//g, blankKeepingNewlines)
    .replace(/^[ \t]*\/\/.*$/gm, "");

const readSource = (rel: string): string => stripComments(readFileSync(resolve(srcRoot, rel), "utf8"));

const detailModal = readSource("components/ListingDetailModal.tsx");
const gridCard = readSource("components/ListingCard.tsx");
const compactCard = readSource("components/ListingCompactCard.tsx");
const listRow = readSource("components/ListingRow.tsx");
const indexCss = readFileSync(resolve(srcRoot, "index.css"), "utf8");

check(
  "T168 all five surfaces were read",
  [detailModal, gridCard, compactCard, listRow, indexCss].every((text) => text.length > 1000),
  "a source file is missing or empty"
);

// --- A. the thumbnail is 50% desaturated, not 100% ------------------------------------------

/**
 * The percentage is the ask, so it is asserted as a **number**, not as the presence of the word
 * "grayscale": `grayscale` alone is Tailwind's `grayscale(100%)`, which would pass a naive
 * `includes("grayscale")` check while doing exactly what the owner asked to stop.
 *
 * `grayscale-25` is Tailwind v4's static partial utility (`--tw-grayscale:grayscale(25%)`), which
 * this repo's Tailwind 4.3.3 emits; the arbitrary forms `grayscale-[25%]` and `grayscale-[.25]` are
 * **not** produced by it, so they are refused here rather than trusted. The owner moved this number
 * twice (100% -> 50% -> 25%), so the check pins the NUMERIC value and the exact class name, and
 * refuses every other grayscale strength -- a future "just tweak it a bit" edit fails here.
 */
check(
  "T168 the thumbnail treatment is the 25% static utility",
  /(^|\s)grayscale-25(\s|$)/.test(SOLD_IMAGE_CLASSES),
  SOLD_IMAGE_CLASSES
);
check(
  "T168 the thumbnail treatment is not one of the strengths the owner rejected (100/50)",
  !/(^|\s)grayscale(-50|-75|-100)?(\s|$)/.test(SOLD_IMAGE_CLASSES),
  `expected only grayscale-25 -- got ${JSON.stringify(SOLD_IMAGE_CLASSES)}`
);
check(
  "T168 the thumbnail treatment is NOT the full-grayscale utility",
  !/(^|\s)grayscale(\s|$)/.test(SOLD_IMAGE_CLASSES),
  `"grayscale" alone is grayscale(100%), which is the behaviour the owner asked to change -- got ${JSON.stringify(SOLD_IMAGE_CLASSES)}`
);
check(
  "T168 the hover release is kept, so a hover still shows the full-colour photo",
  /(^|\s)group-hover:grayscale-0(\s|$)/.test(SOLD_IMAGE_CLASSES),
  SOLD_IMAGE_CLASSES
);
check(
  "T168 the thumbnail treatment uses no arbitrary value (only the utility the compiler emits)",
  !/\[/.test(SOLD_IMAGE_CLASSES),
  SOLD_IMAGE_CLASSES
);

// --- B. the expanded modal is full colour, and its markers are untouched --------------------

/**
 * Ask 1, as a source read: the modal's `<img>` must apply `SOLD_DETAIL_IMAGE_CLASSES` and must
 * **not** apply `SOLD_IMAGE_CLASSES`. The second half is the failing-first assertion — on the
 * parent commit that image carried `SOLD_IMAGE_CLASSES`, i.e. `grayscale` at 100%.
 */
check(
  "T168 the detail modal applies the detail image treatment",
  detailModal.includes("SOLD_DETAIL_IMAGE_CLASSES"),
  "ListingDetailModal.tsx does not read SOLD_DETAIL_IMAGE_CLASSES"
);
check(
  "T168 the detail modal does NOT apply the thumbnail treatment",
  !detailModal.includes("SOLD_IMAGE_CLASSES"),
  "ListingDetailModal.tsx still reads SOLD_IMAGE_CLASSES -- the expanded photo is still desaturated"
);
equal("T168 the detail image treatment is empty (full colour, not a smaller filter)", SOLD_DETAIL_IMAGE_CLASSES, "");
// `String(...)` widens the two literal types, so this stays a runtime assertion rather than a
// comparison `tsc` can fold away (it flagged the direct `!==` as TS2367: no overlap).
check(
  "T168 the two image treatments are different constants, so the surfaces cannot drift back together",
  String(SOLD_IMAGE_CLASSES) !== String(SOLD_DETAIL_IMAGE_CLASSES),
  `${JSON.stringify(SOLD_IMAGE_CLASSES)} vs ${JSON.stringify(SOLD_DETAIL_IMAGE_CLASSES)}`
);

// The modal's two textual markers are the owner's stated reason ("the sold overlay panel is good
// enough"), so they are pinned as still present. Removing them was out of scope; this proves none
// was lost while the image class moved.
check(
  "T168 the detail modal still renders its SOLD badge with a live role",
  detailModal.includes("badge-sold-modal-") && detailModal.includes('role="status"'),
  "the modal's sold badge or its role is gone"
);
check(
  "T168 the detail modal still renders the dashed sold note",
  detailModal.includes("note-sold-") && detailModal.includes("SOLD_DETAIL_NOTE"),
  "the modal's sold note is gone"
);
equal("T168 `detail` is still a marker surface", showsSoldMarker("detail"), true);

// --- C. exactly one constant drives the three thumbnails ------------------------------------

/**
 * The three thumbnail surfaces each read `SOLD_IMAGE_CLASSES` on their `<img>`, and nothing else.
 * Counted rather than eyeballed: one **use** in `ListingCard`, one in `ListingCompactCard`, one in
 * `ListingRow`, and **zero** in `ListingDetailModal`. A second image constant creeping into a card
 * is exactly how the three surfaces would drift apart again.
 *
 * The `import { … } from '../utils/soldState'` block is removed first: it is a *reference*, not a
 * use, and counting it would make "exactly one" impossible to state (every card must import the
 * constant it applies). What is counted is the constant appearing in the component's own code.
 */
const withoutImports = (source: string): string =>
  source.replace(/^import[\s\S]*?from\s+["'][^"']+["'];?[ \t]*$/gm, "");
const imageConstUses = (source: string): number =>
  withoutImports(source).split("SOLD_IMAGE_CLASSES").length - 1;
equal("T168 the grid card reads the one thumbnail constant", imageConstUses(gridCard), 1);
equal("T168 the compact card reads the one thumbnail constant", imageConstUses(compactCard), 1);
equal("T168 the list row reads the one thumbnail constant", imageConstUses(listRow), 1);
equal("T168 the detail modal reads it zero times", imageConstUses(detailModal), 0);
equal(
  "T168 the three thumbnail surfaces are exactly the three that read the constant",
  [gridCard, compactCard, listRow].filter((source) => imageConstUses(source) === 1).length,
  3
);
// …and no surface invents a second image treatment of its own (a raw `grayscale`/`saturate` filter
// written straight into a component would silently bypass the one constant above).
for (const [name, source] of [
  ["ListingCard", gridCard],
  ["ListingCompactCard", compactCard],
  ["ListingRow", listRow],
  ["ListingDetailModal", detailModal],
] as const) {
  check(
    `T168 ${name} writes no image filter of its own`,
    !/\b(grayscale|saturate|sepia|brightness)-\d*\b/.test(source.replace(/SOLD_[A-Z_]+/g, "")),
    `${name} carries a raw filter utility, bypassing the sold constants`
  );
}

/**
 * **The desaturation belongs to the picture, not to the text** (§T168 follow-up, the owner:
 * *"can we change the css desaturate over teh picture only and not the text."*).
 *
 * A CSS `filter` applies to the element **and every descendant**, so `saturate-50` on a card's
 * *root* — which is what this card first shipped — pulled the price, the brand, the title and the
 * chips 50% toward grey as well. Measured in Chromium on the previous build:
 * `getComputedStyle(price).filter` walked up to the card root and read `saturate(0.5)`.
 *
 * The assertion is therefore about the **surfaces' roots**, as a source read: no card root, and no
 * element that contains text, may carry a `filter` utility. The image is the only element allowed
 * one, and it gets it from `SOLD_IMAGE_CLASSES` (asserted above to be `grayscale-25`).
 */
const cardRoots = [
  ["ListingCard", gridCard],
  ["ListingCompactCard", compactCard],
  ["ListingRow", listRow],
] as const;
for (const [name, source] of cardRoots) {
  // The root's className template closes with the sold ternary; take the first 4 lines after the id.
  const at = source.indexOf(`id={\`${name === "ListingCard" ? "listing-card" : name === "ListingCompactCard" ? "compact-card" : "listing-row"}-\${item.id}\`}`);
  check(`T168 ${name}'s root element was found`, at > 0, `no root id template in ${name}`);
  const rootClass = at > 0 ? source.slice(at, source.indexOf("data-sold=", at)) : "";
  check(
    `T168 ${name}'s card root carries no filter utility (it would desaturate the text)`,
    !/\b(saturate|grayscale|sepia|brightness|hue-rotate|invert)-\d*\b/.test(rootClass.replace(/SOLD_[A-Z_]+/g, "")),
    `${name}'s root still names a filter utility, so its text is desaturated with its picture`
  );
}
equal("T168 `SOLD_SURFACE_CLASSES` no longer desaturates anything (the leak)", SOLD_SURFACE_CLASSES, "border-dashed");
check(
  "T168 `SOLD_SURFACE_CLASSES` carries no filter at all",
  !/\b(saturate|grayscale|hue-rotate|invert|sepia|brightness)\b/.test(SOLD_SURFACE_CLASSES),
  SOLD_SURFACE_CLASSES
);
check(
  "T168 `SOLD_SURFACE_CLASSES` keeps the dashed border (the non-colour marker, §T54 b)",
  /border-dashed/.test(SOLD_SURFACE_CLASSES),
  SOLD_SURFACE_CLASSES
);
// §T168 asks for no change here, and the owner did not ask for one either.
equal("T168 `SOLD_CONTENT_CLASSES` is untouched", SOLD_CONTENT_CLASSES, "opacity-70 group-hover:opacity-100");

// --- F. the red line across the row, on top of the strike-through ----------------------------

/**
 * The owner, 2026-12-24: *"add a red line spanning the whole row? on top of the strike through."*
 * So **both** markings exist and they are independent: the strike stays on the price, and the rule
 * is a separate element. Asserted as properties rather than as a string, so the shade may move:
 *
 * 1. it is red, and through the **theme token** (`bg-rose-300`, re-pointed to `#be123c` under
 *    `html[data-theme="light"]`) rather than a hex;
 * 2. it **spans** — `inset-x-0` — and is `absolute`, so it is out of flow and cannot shift layout;
 * 3. it is a **bar**, not a text decoration: `h-0.5` and *no* `line-through`;
 * 4. it does not swallow clicks, because on the list surface it lies across the row's own
 *    click target.
 */
check("T168 the red rule is red", /\bbg-rose-\d+\b/.test(SOLD_PRICE_RULE_CLASSES), SOLD_PRICE_RULE_CLASSES);
check("T168 the red rule spans the full width", /(^|\s)inset-x-0(\s|$)/.test(SOLD_PRICE_RULE_CLASSES), SOLD_PRICE_RULE_CLASSES);
check("T168 the red rule is out of flow, so it shifts no layout", /(^|\s)absolute(\s|$)/.test(SOLD_PRICE_RULE_CLASSES), SOLD_PRICE_RULE_CLASSES);
check("T168 the red rule is a bar with a height", /(^|\s)h-[\d.]+(\s|$)/.test(SOLD_PRICE_RULE_CLASSES), SOLD_PRICE_RULE_CLASSES);
check("T168 the red rule is not a text decoration", !/line-through/.test(SOLD_PRICE_RULE_CLASSES), SOLD_PRICE_RULE_CLASSES);
check("T168 the red rule does not swallow clicks", /(^|\s)pointer-events-none(\s|$)/.test(SOLD_PRICE_RULE_CLASSES), SOLD_PRICE_RULE_CLASSES);
check("T168 the red rule is a token colour, not a hex (§T127)", !/#[0-9a-fA-F]{3,8}/.test(SOLD_PRICE_RULE_CLASSES), SOLD_PRICE_RULE_CLASSES);
check(
  "T168 the strike-through is still there as well",
  /(^|\s)line-through(\s|$)/.test(SOLD_PRICE_CLASSES),
  SOLD_PRICE_CLASSES
);

/**
 * **Every surface that shows a sold price hosts the rule, and its host is `relative`.**
 * A source read per surface: the constant is applied once, and the container it is absolutely
 * positioned against declares `relative` in the same element's className — otherwise the bar
 * would position against some ancestor and span the wrong thing (or the viewport).
 */
const ruleSites = [
  ["ListingCard", gridCard, "relative pt-3 border-t"],
  ["ListingCompactCard", compactCard, "relative flex items-end"],
  ["ListingRow", listRow, "group relative bg-[#131722]"],
  ["ListingDetailModal", detailModal, "relative p-4 rounded-xl"],
] as const;
for (const [name, source, hostNeedle] of ruleSites) {
  // Counted with `withoutImports` (defined above), for the reason given there: the `import { … }`
  // line is a reference, not a render, and every surface must import what it applies.
  equal(
    `T168 ${name} renders the red rule exactly once`,
    withoutImports(source).split("SOLD_PRICE_RULE_CLASSES").length - 1,
    1
  );
  check(
    `T168 ${name}'s rule host is positioned (\`relative\`)`,
    source.includes(hostNeedle),
    `${name} does not carry "${hostNeedle}", so the absolute rule has no positioned host`
  );
  check(
    `T168 ${name} gates the rule on the sold state`,
    /isSold && <span[^>]*SOLD_PRICE_RULE_CLASSES/.test(source),
    `${name} renders the rule without an isSold guard`
  );
}
// The rule is decoration on top of a state that is already announced in words and by the strike;
// a second aria node would make a sold row read "sold" twice per surface.
check(
  "T168 the red rule is hidden from assistive tech (the strike + aria-label already say it)",
  ruleSites.every(([, source]) => /<span aria-hidden="true"[^>]*SOLD_PRICE_RULE_CLASSES/.test(source)),
  "a red rule is exposed to a screen reader, duplicating the sold announcement"
);

// --- F2. the thin red SOLD word on the photograph (§T168, owner 2026-12-24) -----------------

/**
 * The owner, 2026-12-24: *"just put the word SOLD in the middle of the picture, don't outline it,
 * thin red font SOLD is enough, readability not big issue, just need to recognize from distance
 * without delay."*
 *
 * Each clause is a property, so the size may be tuned without rewriting the test:
 *
 * 1. **the word** — `SOLD_BADGE_LABEL`, the one spelling the app already uses;
 * 2. **red, and thin** — a `text-rose-*` and `font-light` (not `font-bold`, not `font-semibold`);
 * 3. **no outline** — no `bg-*`, no `border*`, no `ring*`, no `shadow*`, no `drop-shadow` and no
 *    `backdrop-blur`: a plate is what "outline" means here, and it is what §T61 removed;
 * 4. **in the middle of the picture** — `absolute inset-0` + `flex items-center justify-center`,
 *    over the image and inside its `relative` box, costing no layout;
 * 5. **not a click blocker** — `pointer-events-none`, because the tile and card are click targets.
 */
equal("T168 the on-photo word is the app's one SOLD spelling", SOLD_ON_PHOTO_LABEL, SOLD_BADGE_LABEL);
/**
 * **The colour is the owner's literal `#FF337F`** (2026-12-24: *"make the color FF337F"*), and the
 * check pins the exact hex rather than "is some kind of red": he named a value, so a palette move
 * must not silently repaint it. `#FF337F` on the light theme's white is **3.48:1** — above the 3:1
 * large-text floor, below 4.5:1 body text — which is recorded in the constant's doc block along
 * with the owner's *"readability not big issue"* that accepts it at this size. (The number was
 * written as 3.73:1 for two rounds; that was an arithmetic slip, corrected on 2026-12-25 with the
 * WCAG 2.x relative-luminance figure for `#FF337F` on `#ffffff`. No assertion reads this figure.)
 */
check(
  "T168 the on-photo word is the owner's exact #FF337F",
  /(^|\s)text-\[#FF337F\]!?(\s|$)/i.test(SOLD_ON_PHOTO_CLASSES),
  SOLD_ON_PHOTO_CLASSES
);
check(
  "T168 the on-photo word still wins the cascade (the important modifier)",
  /(^|\s)text-\[#FF337F\]!(\s|$)/i.test(SOLD_ON_PHOTO_CLASSES),
  SOLD_ON_PHOTO_CLASSES
);
check(
  "T168 the on-photo word is thin, not bold",
  /(^|\s)font-light(\s|$)/.test(SOLD_ON_PHOTO_CLASSES) && !/font-(bold|semibold|extrabold|black)/.test(SOLD_ON_PHOTO_CLASSES),
  SOLD_ON_PHOTO_CLASSES
);
check(
  "T168 the on-photo word has no plate/outline behind it (no bg, border, ring, shadow, blur)",
  !/(^|\s)(bg-|border|ring-|shadow|backdrop-|drop-shadow)/.test(SOLD_ON_PHOTO_CLASSES),
  `a plate or outline was added -- the owner asked for the bare word: ${SOLD_ON_PHOTO_CLASSES}`
);
check(
  "T168 the on-photo word is centred over the picture",
  /(^|\s)absolute(\s|$)/.test(SOLD_ON_PHOTO_CLASSES) &&
    /(^|\s)inset-0(\s|$)/.test(SOLD_ON_PHOTO_CLASSES) &&
    /(^|\s)flex(\s|$)/.test(SOLD_ON_PHOTO_CLASSES) &&
    /items-center/.test(SOLD_ON_PHOTO_CLASSES) &&
    /justify-center/.test(SOLD_ON_PHOTO_CLASSES),
  SOLD_ON_PHOTO_CLASSES
);
check("T168 the on-photo word does not block clicks", /(^|\s)pointer-events-none(\s|$)/.test(SOLD_ON_PHOTO_CLASSES), SOLD_ON_PHOTO_CLASSES);
/**
 * **It scales with the tile, not with the viewport** (§T168, owner 2026-12-24: *"it needs to scale
 * to thumbnail size"*). The size is a container-relative `cqw`, not a `sm:`/`md:` breakpoint —
 * a breakpoint is the wrong axis, because one viewport renders a 339 px card, a 226 px tile and a
 * 58 px tile at 18 columns.
 *
 * The second half of this pair is the one that catches the silent failure: a `cqw` length with no
 * container ancestor resolves against the **viewport**, so the word would simply stop shrinking
 * with the tile and nothing would error. Every host named in `onPhotoHosts` must therefore carry
 * `@container` (`container-type: inline-size`), which is asserted from source below.
 */
check(
  "T168 the on-photo word is sized in container units, not breakpoints",
  /(^|\s)text-\[\d+cqw\](\s|$)/.test(SOLD_ON_PHOTO_CLASSES) &&
    !/(^|\s)(sm|md|lg|xl):text-/.test(SOLD_ON_PHOTO_CLASSES) &&
    !/(^|\s)text-(xs|sm|base|lg|xl|\d?xl)(\s|$)/.test(SOLD_ON_PHOTO_CLASSES),
  `expected exactly one cqw font-size and no viewport-breakpoint sizes -- got ${JSON.stringify(SOLD_ON_PHOTO_CLASSES)}`
);

/**
 * **It is sized to fill the line** (owner, 2026-12-24: *"scale up SOLD so it take up the width of
 * the line"*), and the value is not a guess — it is the crossing measured in a browser.
 *
 * A sweep of the glyph width against the red rule's width on the real element gave:
 * `24cqw → 88%`, `26cqw → 95%`, **`27cqw → 99.2%`**, `28cqw → 103%`; on the compact tile
 * `27cqw → 100.5%`. So the pin is the exact value AND the reason it is that value: this test
 * fails if someone nudges it down to leave a gutter or up until it wraps, which is the whole
 * content of the request. The `≤ 1.03` half is what keeps "fills" from meaning "overflows".
 */
const onPhotoCqw = Number((SOLD_ON_PHOTO_CLASSES.match(/text-\[(\d+)cqw\]/) || [])[1]);
check(
  "T168 the on-photo word fills the row: measured 27cqw against a 305px line",
  onPhotoCqw === 27,
  `the size that fills the line is 27cqw (99.2% on the 305px card, 100.5% on the 200px tile); 24cqw leaves a 34px gutter and 28cqw overruns -- got ${onPhotoCqw}`
);
check(
  "T168 the on-photo word does not overrun the line",
  Number.isFinite(onPhotoCqw) && onPhotoCqw <= 28,
  `${onPhotoCqw}cqw -- at 28cqw the glyphs already exceed the rule (103%)`
);

/**
 * **The tracking is tighter and the word is optically centred.** `tracking-[0.3em]` read too wide
 * (the owner: *"spacing too wide"*), so it is 0.15em; and because `letter-spacing` adds a gap after
 * the final letter as well, a tracked, centred word sits half a gap left of true centre — the
 * `-mr-[0.15em]` cancels exactly that half gap. Both are asserted together because either one
 * alone reintroduces one of the two complaints.
 */
check(
  "T168 the on-photo word's tracking is the tighter 0.15em, not 0.3em",
  /(^|\s)tracking-\[0\.15em\](\s|$)/.test(SOLD_ON_PHOTO_CLASSES) && !/tracking-\[0\.3em\]/.test(SOLD_ON_PHOTO_CLASSES),
  SOLD_ON_PHOTO_CLASSES
);
check(
  "T168 the tracking's trailing gap is cancelled, so the word is optically centred",
  /(^|\s)-mr-\[0\.15em\](\s|$)/.test(SOLD_ON_PHOTO_CLASSES),
  `no negative end-margin: a tracked word centred by flex sits half a gap left of centre -- got ${JSON.stringify(SOLD_ON_PHOTO_CLASSES)}`
);
check(
  "T168 the on-photo word's line box is tight",
  /(^|\s)leading-none(\s|$)/.test(SOLD_ON_PHOTO_CLASSES),
  SOLD_ON_PHOTO_CLASSES
);

// Rendered on exactly the two photograph-led surfaces — and NOT on the row or the modal, which
// already carry their own marker (a chip, and a badge bar across a one-item photo).
const onPhotoSites = [
  ["ListingCard", gridCard],
  ["ListingCompactCard", compactCard],
] as const;
for (const [name, source] of onPhotoSites) {
  equal(
    `T168 ${name} prints the on-photo word exactly once`,
    withoutImports(source).split("SOLD_ON_PHOTO_CLASSES").length - 1,
    1
  );
  check(
    `T168 ${name} gates the on-photo word on the sold state`,
    /isSold && \(/.test(source) && /SOLD_ON_PHOTO_CLASSES/.test(source),
    `${name} prints the word without an isSold guard`
  );
  check(
    `T168 ${name} announces the on-photo word (role=status)`,
    /id=\{`badge-sold-photo-\$\{item\.id\}`\}/.test(source) && /role="status"/.test(source),
    `${name}'s on-photo word has no id or no role`
  );
  // The trap this pins: `cqw` with no container ancestor silently resolves against the VIEWPORT,
  // so the word would stop tracking the tile and nothing would break loudly. Each host is a
  // different element per surface (the card's image box; the compact card's whole tile, because
  // its photo is an absolutely-positioned child), so the needle differs and is named, not guessed.
  const hostNeedle = name === "ListingCard" ? "@container relative aspect-square"
    : "@container relative block aspect-[3/4]";
  check(
    `T168 ${name}'s photo host is a size container (@container), so cqw tracks the tile`,
    source.includes(hostNeedle),
    `${name} does not carry "${hostNeedle}", so the cqw size falls back to the viewport`
  );
}
for (const [name, source] of [["ListingRow", listRow], ["ListingDetailModal", detailModal]] as const) {
  check(
    `T168 ${name} does not print a second SOLD over its content`,
    !source.includes("SOLD_ON_PHOTO_CLASSES"),
    `${name} already has its own marker; a second word would double it`
  );
}

// --- D. the price is red as well as struck, and the red survives every shipped theme ---------

// The strike is kept: the card asked for "red **and** strike-through", not red instead of it.
check(
  "T168 the sold price is still struck through",
  /(^|\s)line-through(\s|$)/.test(SOLD_PRICE_CLASSES),
  SOLD_PRICE_CLASSES
);

/**
 * **The red must win the cascade.** Three of the four price sites already set their own colour
 * (`text-slate-100` on grid/row/modal; `text-white`/`text-emerald-400` on compact), and in the
 * built stylesheet those utilities come *after* `.text-rose-300` — so on equal specificity the
 * site's colour wins and a plain `text-rose-300` would paint nothing. Tailwind v4's trailing `!`
 * makes the utility `!important`, the one form that wins regardless of stylesheet order. Asserted
 * as a *shape*, so the token may change while the mechanism may not: swap `rose-300` for another
 * colour and this still passes; drop the `!` and it fails.
 */
check(
  "T168 the sold price's colour is marked important, so it wins against the site's own text colour",
  /(^|\s)text-[a-z]+-\d+!(\s|$)/.test(SOLD_PRICE_CLASSES),
  `no important colour modifier -- a plain colour loses to text-slate-100/text-white in the built stylesheet, got ${JSON.stringify(SOLD_PRICE_CLASSES)}`
);
check(
  "T168 the important modifier is on the colour, not on the strike",
  !/line-through!/.test(SOLD_PRICE_CLASSES),
  SOLD_PRICE_CLASSES
);
check(
  "T168 the sold price's colour is a token class, not a hand-written hex (§T127)",
  !/#[0-9a-fA-F]{3,8}/.test(SOLD_PRICE_CLASSES),
  SOLD_PRICE_CLASSES
);

/**
 * **The token exists in every theme the app ships.** `main` @ `bf02e65` ships Light / Dark / OLED,
 * and `src/index.css` is the file that re-points tokens per theme. A red chosen for the dark
 * surface only would be a contrast bug on the light one, so the authority read here is the theme
 * file, not a hardcoded hex.
 *
 * `rose-300` is re-pointed under `html[data-theme="light"]` (`#be123c`), and OLED re-points only
 * the slate/background scale — so it inherits the dark palette's rose. That is exactly what the
 * assertions below state, and the browser probe in the card's *Evidence* table supplies the
 * measured ratios.
 */
for (const theme of ["light", "oled"] as const) {
  check(
    `T168 the ${theme} theme block exists in src/index.css`,
    indexCss.includes(`html[data-theme="${theme}"]`),
    `no html[data-theme="${theme}"] block -- the app ships a theme this file does not define`
  );
}
check(
  "T168 the light theme re-points the red, so a dark-surface red is not reused on a white page",
  // `[^}]` — the search stays INSIDE the block. `[\s\S]` would happily run past the closing brace
  // into a later theme's declarations and report a hit that is not in this block.
  /html\[data-theme="light"\]\s*\{[^}]*--color-rose-300:/.test(indexCss),
  "light mode does not re-point --color-rose-300, so the sold price would keep a dark-theme red on a white surface"
);
check(
  "T168 the OLED theme does not invent a second red (it inherits the dark palette's)",
  !/html\[data-theme="oled"\]\s*\{[^}]*--color-rose-300:/.test(indexCss),
  "oled re-points --color-rose-300, so the two dark themes would show two different sold prices"
);

// --- E. the live-row guarantee still holds -------------------------------------------------

{
  // A live row must be indistinguishable from before: no strike, no red, no aria-label.
  const live = { isSold: false };
  equal("T168 a live row takes no sold price classes", isSoldListing(live) ? SOLD_PRICE_CLASSES : "", "");
  equal(
    "T168 only a sold row takes the red",
    /text-rose-\d+/.test(isSoldListing({ isSold: true }) ? SOLD_PRICE_CLASSES : ""),
    true
  );
}

if (failures.length > 0) {
  console.error(`\nsoldState: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} soldState assertion(s) failed`);
}

console.log(`soldState: ${checks} checks passed`);