/**
 * Offline assertions for the sold-listing indicator (TASKS.md §T54, extended by §T61).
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
import type { ListingItem } from "../types";
import {
  DEFAULT_SOLD_FILTER,
  SOLD_BADGE_HINT,
  SOLD_BADGE_LABEL,
  SOLD_DETAIL_NOTE,
  SOLD_CONTENT_CLASSES,
  SOLD_FILTER_STORAGE_KEY,
  SOLD_IMAGE_CLASSES,
  SOLD_MARKER_SURFACES,
  SOLD_PRICE_ANNOUNCEMENT,
  SOLD_PRICE_CLASSES,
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
equal("preference key follows the jdf_ convention", SOLD_FILTER_STORAGE_KEY, "jdf_hide_sold");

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
check(
  "the surface treatment carries a non-colour signal (desaturate + a dashed border)",
  /saturate-\d+/.test(SOLD_SURFACE_CLASSES) && /border-dashed/.test(SOLD_SURFACE_CLASSES),
  SOLD_SURFACE_CLASSES
);
check(
  "the image treatment carries a non-colour signal (desaturate)",
  /grayscale/.test(SOLD_IMAGE_CLASSES),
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
equal("the strike-through class is line-through", SOLD_PRICE_CLASSES, "line-through");
check(
  "the strike class names a decoration, not a colour",
  /^(line-through)$/.test(SOLD_PRICE_CLASSES),
  SOLD_PRICE_CLASSES
);
check(
  "the strike class does not set a colour (it must not fight the price's own text colour)",
  !/text-(slate|white|emerald|amber)/.test(SOLD_PRICE_CLASSES),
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
 * The decision, asserted instead of trusted. The two surfaces built around a product photograph
 * (`grid`, `compact`) must **not** paint a marker anywhere on it; the two text-led surfaces may,
 * and neither draws over an image.
 */
equal("the grid relies on the struck price alone", showsSoldMarker("grid"), false);
equal("the compact card relies on the struck price alone", showsSoldMarker("compact"), false);
equal("the list row keeps a textual marker", showsSoldMarker("list"), true);
equal("the detail modal keeps its textual marker", showsSoldMarker("detail"), true);
equal(
  "exactly the two photograph-led surfaces are marker-free",
  SOLD_SURFACES.filter((surface) => !showsSoldMarker(surface)),
  ["grid", "compact"]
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
  equal("only a sold row takes the strike", isSoldListing({ isSold: true }) ? SOLD_PRICE_CLASSES : "", "line-through");
}

// The §T54 filter still shows/hides them, unchanged — this card never touches the predicate.
equal("the sold filter still shows sold rows by default", matchesSoldFilter(row(true), DEFAULT_SOLD_FILTER), true);
equal("the sold filter still hides sold rows on request", matchesSoldFilter(row(true), "hide"), false);
equal("the filter's storage key is untouched by T61", SOLD_FILTER_STORAGE_KEY, "jdf_hide_sold");

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\nsoldState: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} soldState assertion(s) failed`);
}

console.log(`soldState: ${checks} checks passed`);