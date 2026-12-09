/**
 * Offline assertions for the category filter's checkbox set algebra (TASKS.md §T53).
 *
 * Same shape as `interleave.test.ts` / `columns.test.ts` — pure data in, pure data out,
 * no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/productCategories.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * The rule under test is the one the user spelled out verbatim:
 *
 *   *"just expandable menu with check boxes (make sure logic for all items equal to all
 *   items pressed etc.)"*
 *
 * i.e. the *All Items* checkbox is ticked **iff** every category is ticked. The first
 * block below pins that equivalence in both directions over **every** subset of the
 * five buckets (32 of them), which is what makes "equal to all items pressed" a fact
 * rather than a spot check. The two named tests after it are the two directions stated
 * the way the user stated them.
 */
import {
  PRODUCT_CATEGORIES,
  PRODUCT_CATEGORY_LABELS,
  describeCategorySelection,
  isAllCategoriesChecked,
  matchesCategoryFilter,
  normalizeCategories,
  toggleAllCategories,
  toggleCategory,
} from "./productCategories";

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

const ALL = [...PRODUCT_CATEGORIES];

/** Every subset of the five buckets, as a list of selections (2^5 = 32). */
const everySubset = (): string[][] => {
  const subsets: string[][] = [];
  for (let mask = 0; mask < 1 << ALL.length; mask += 1) {
    subsets.push(ALL.filter((_, index) => (mask & (1 << index)) !== 0));
  }
  return subsets;
};

// ---------------------------------------------------------------------------
// The equivalence the user asked for, in BOTH directions, over every subset.
// ---------------------------------------------------------------------------

/**
 * `test_all_items_is_checked_iff_every_category_is_checked`.
 *
 * The "iff" is asserted as an exact equality between two independently computed
 * booleans for every one of the 32 subsets: "the All Items box reads checked" and
 * "every category is in the selection". A `true` on one side without the other fails,
 * so neither a box that lights up early nor one that refuses to light up when the last
 * category is ticked can pass.
 */
for (const selection of everySubset()) {
  const everyCategoryChecked = ALL.every((category) => selection.includes(category));
  equal(
    `all-items iff every category: [${selection.join(",") || "none"}]`,
    isAllCategoriesChecked(selection),
    everyCategoryChecked
  );
}

// Stated as its own assertions so a regression fails with a readable name.
equal("All Items is unchecked with nothing ticked", isAllCategoriesChecked([]), false);
equal(
  "All Items is unchecked with four of five ticked",
  isAllCategoriesChecked(["outerwear", "tops", "pants", "footwear"]),
  false
);
equal("All Items is checked with all five ticked", isAllCategoriesChecked(ALL), true);
equal(
  "All Items is checked whatever order the categories were ticked in",
  isAllCategoriesChecked(["accessories", "footwear", "pants", "tops", "outerwear"]),
  true
);
equal(
  "All Items ignores duplicates and unknown values",
  isAllCategoriesChecked([...ALL, "tops", "shoes", ""]),
  true
);

// ---------------------------------------------------------------------------
// test_ticking_every_category_checkbox_checks_all_items
// ---------------------------------------------------------------------------

/**
 * Start empty and tick the five boxes **one at a time**, in display order, through the
 * same `toggleCategory()` the menu calls. All Items must stay unchecked until the last
 * tick and then be checked — the user's *"ticking every category individually must
 * result in All Items showing as checked"*. Then untick one and watch it fall back.
 */
{
  let selection: string[] = [];
  for (let index = 0; index < ALL.length; index += 1) {
    const isLast = index === ALL.length - 1;
    selection = toggleCategory(selection, ALL[index]);
    equal(`ticking ${ALL[index]} -> All Items checked?`, isAllCategoriesChecked(selection), isLast);
  }
  equal("ticking every checkbox leaves all five selected", selection, ALL);
  equal("... and All Items reads checked", isAllCategoriesChecked(selection), true);
  equal("... and the collapsed label says All Items", describeCategorySelection(selection), "All Items");

  // The other direction of the same rule: one untick unchecks All Items.
  const withoutTop = toggleCategory(selection, "tops");
  equal("unticking one category unchecks All Items", isAllCategoriesChecked(withoutTop), false);
  equal(
    "... and the collapsed label names what is left",
    describeCategorySelection(withoutTop),
    "Outerwear & Coats, Trousers & Pants, Footwear & Shoes, +1 more"
  );
}

// ---------------------------------------------------------------------------
// Clicking All Items: ticks all, then clears all.
// ---------------------------------------------------------------------------

equal("ticking All Items selects every category", toggleAllCategories(true), ALL);
equal("unticking All Items clears every category", toggleAllCategories(false), []);
{
  // The two clicks as the user performs them: the box's state is derived, and each
  // click feeds the *next* state back in — a checkbox's `onChange` contract.
  const firstClick = toggleAllCategories(!isAllCategoriesChecked([]));
  equal("first click on All Items ticks everything", isAllCategoriesChecked(firstClick), true);
  const secondClick = toggleAllCategories(!isAllCategoriesChecked(firstClick));
  equal("second click on All Items clears everything", secondClick, []);
  equal("... so All Items reads unchecked", isAllCategoriesChecked(secondClick), false);
}

// ---------------------------------------------------------------------------
// The collapsed menu says what is selected.
// ---------------------------------------------------------------------------

equal("collapsed: nothing selected", describeCategorySelection([]), "No categories");
equal("collapsed: one category", describeCategorySelection(["tops"]), "Tops & Shirts");
equal(
  "collapsed: a few categories",
  describeCategorySelection(["tops", "pants"]),
  "Tops & Shirts, Trousers & Pants"
);
equal(
  "collapsed: all five, named individually, still reads All Items",
  describeCategorySelection(["footwear", "accessories", "outerwear", "tops", "pants"]),
  "All Items"
);
equal(
  "collapsed: four categories truncates to three plus a count",
  describeCategorySelection(["outerwear", "tops", "pants", "footwear"]),
  "Outerwear & Coats, Tops & Shirts, Trousers & Pants, +1 more"
);
equal("every bucket has a label", ALL.filter((c) => !PRODUCT_CATEGORY_LABELS[c]), []);

// ---------------------------------------------------------------------------
// The predicate: what a selection means for a row.
// ---------------------------------------------------------------------------

equal("empty selection keeps every row (no category constraint)", matchesCategoryFilter("tops", []), true);
equal("empty selection keeps an uncategorised row", matchesCategoryFilter("", []), true);
equal("a selected category keeps its own rows", matchesCategoryFilter("tops", ["tops", "pants"]), true);
equal("a selected category drops another category's rows", matchesCategoryFilter("outerwear", ["tops"]), false);
equal("a chosen category hides uncategorised rows", matchesCategoryFilter("", ["tops"]), false);
equal("all five ticked keeps every categorised row", matchesCategoryFilter("accessories", ALL), true);
equal(
  "normalizeCategories drops unknown values and keeps display order",
  normalizeCategories(["accessories", "shoes", "outerwear"]),
  ["outerwear", "accessories"]
);

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\nproductCategories: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} productCategories assertion(s) failed`);
}

console.log(`productCategories: ${checks} checks passed`);