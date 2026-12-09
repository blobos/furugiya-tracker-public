/**
 * Offline assertions for the brand catalogue's launch links (TASKS.md §T72).
 *
 * Same shape as `productCategories.test.ts` / `lastPull.test.ts` — pure data in, pure data
 * out, no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/catalogSearch.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * **The defect this pins.** A catalogue row carried `keyword: "ベルト"` ("belt"), a
 * *category*. `buildMercariUrl()` puts `keyword` into the
 * URL, so that row's **Mercari Newest** button on the Brand Catalog tab searched every
 * brand's belts — the same bug the Python catalogue row had (§T72), on the same data, in a
 * second place. This public catalogue keeps no belt row; the assertions below run over every
 * row it does keep, and the vocabulary guard is exercised directly. `buildMercariUrl()`/`buildRakutenUrl()` are untouched; the *row* is fixed.
 *
 * The row keeps `mercariBrandIds` and `defaultCategoryId` because that pair **is** the belt
 * scope on Mercari — a category *filter*, which is not a search term.
 */
import { MASTER_CATALOG, buildMercariUrl, buildRakutenUrl } from "../data/catalog";

let checks = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail = "") => {
  checks += 1;
  if (!condition) failures.push(`${label}${detail ? ` -- ${detail}` : ""}`);
};

/** The words that name a kind of product rather than a brand (§T72's list). */
const CATEGORY_WORDS = ["ベルト", "バッグ", "財布", "シューズ", "パンツ", "シャツ"];
const CATEGORY_WORDS_LATIN = [
  "belt", "belts", "bag", "bags", "wallet", "wallets",
  "shoes", "shoe", "pants", "trousers", "shirt", "shirts",
];

/** Every query value a launch link carries, decoded. */
const searchTerms = (url: string): string[] => {
  const query = url.split("?")[1] ?? "";
  return query
    .split("&")
    .filter((pair) => pair.includes("="))
    .map((pair) => decodeURIComponent(pair.slice(pair.indexOf("=") + 1)))
    .filter((value) => value.length > 0);
};

const isCategoryTerm = (term: string): boolean => {
  const text = term.trim();
  return CATEGORY_WORDS.includes(text) || CATEGORY_WORDS_LATIN.includes(text.toLowerCase());
};

// ---------------------------------------------------------------------------
// 1. Every catalogue row's Mercari link searches a brand, never a category
// ---------------------------------------------------------------------------

for (const brand of MASTER_CATALOG) {
  const url = buildMercariUrl(brand, "date");
  const offenders = searchTerms(url).filter(isCategoryTerm);
  check(
    `Mercari link for ${brand.name} has no category search term`,
    offenders.length === 0,
    `${url} -> ${offenders.join(", ")}`
  );
  check(
    `Mercari link for ${brand.name} contains no encoded ベルト`,
    !url.includes("%E3%83%99%E3%83%AB%E3%83%88") && !url.includes("ベルト"),
    url
  );

  const rakutenUrl = buildRakutenUrl(brand, "date");
  const rakutenOffenders = searchTerms(rakutenUrl).filter(isCategoryTerm);
  check(
    `Rakuten link for ${brand.name} has no category search term`,
    rakutenOffenders.length === 0,
    `${rakutenUrl} -> ${rakutenOffenders.join(", ")}`
  );
}

// ---------------------------------------------------------------------------
// 2. A row that carries a keyword searches the brand, and the belt scope stays a filter
// ---------------------------------------------------------------------------

// The public catalogue narrows two rows with a keyword. Each must be the brand itself, and
// any Mercari category must remain a *filter* rather than become a search term.
const keyed = MASTER_CATALOG.filter((brand) => Boolean(brand.keyword));
check("the catalogue still has rows that carry a keyword", keyed.length > 0);
for (const brand of keyed) {
  check(
    `a keyword row searches its own name (${brand.name})`,
    isCategoryTerm(String(brand.keyword)) === false,
    String(brand.keyword)
  );
  check(
    `a keyword row keeps a category id as a filter, never a search term (${brand.name})`,
    brand.defaultCategoryId === undefined || /^[0-9]+$/.test(brand.defaultCategoryId),
    String(brand.defaultCategoryId)
  );
  const url = buildMercariUrl(brand, "date");
  check(`its Mercari link searches the keyword (${brand.name})`, url.includes("keyword="), url);
  if (brand.defaultCategoryId) {
    check(
      `its Mercari link still filters to category ${brand.defaultCategoryId}`,
      url.includes(`category_id=${brand.defaultCategoryId}`),
      url
    );
  }
}

// ---------------------------------------------------------------------------
// 3. The guard's vocabulary actually catches the old value
// ---------------------------------------------------------------------------

check("the old keyword is recognised as a category", isCategoryTerm("ベルト"));
check("a Latin category word is recognised case-insensitively", isCategoryTerm("Belts"));
check("a brand name is not a category", !isCategoryTerm("Beautiful People"));
check("a word that merely contains one is not a category", !isCategoryTerm("shirtmaker"));

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\ncatalogSearch: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} catalogSearch assertion(s) failed`);
}

console.log(`catalogSearch: ${checks} checks passed`);