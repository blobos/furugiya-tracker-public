/**
 * Offline assertions for the feed's brand identity (TASKS.md §T70).
 *
 * Same shape as `brandPicker.test.ts` / `interleave.test.ts` — pure data in, pure data out, no
 * DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/brandMatch.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * The bug this pins is the **read path** twin of §T52. `filteredListings` in `src/App.tsx`
 * compared `item.brandName !== selectedBrand` — an exact string compare — against a picker built
 * from `src/data/catalog.ts`. On the measured live DB a single house was filed under five
 * different `brand_name` spellings (a Latin form, a katakana form, a lowercase form, a
 * one-letter-short form and a truncated form), so four spellings' worth of rows could never be
 * selected, never be grouped, and vanished as soon as any brand constraint applied. The same
 * shape recurred for every house a store spelled its own way; the *names* used here are the
 * public catalogue's own, because this file ships.
 *
 * The scheme reused here is the one that already exists on both sides — **normalise by removing
 * everything that is not a letter or a digit, and fold case** — read off
 * `python_app/scrapers/base.py`'s `normalize_match_text()` (`NFKC`, lower, strip
 * `[^0-9a-zぁ-ヿ一-鿿]+`) and `src/utils/brandPicker.ts`'s `folded` field. No third normaliser
 * was invented. What this module *adds* is the one direction the frontend never had: a stored
 * spelling resolves **to** a catalogue brand, including through the catalogue's documented
 * aliases (`Comme des Garçons (Multi)` → `aliases: "commedesgarcons, commedesgarcon"`).
 *
 * NB: there is deliberately **no `from './brandMatch'` import on the first line of this file** —
 * the assertions below drive an import of the module this card creates. There is no text of that
 * name in the tree, so nothing here can pass until the module exists.
 */
export {};

import { BRAND_UMBRELLAS, MASTER_CATALOG } from '../data/catalog';
import {
  UNRESOLVED_BRAND,
  catalogueBrandRecord,
  isUnresolvedBrand,
  matchesBrand,
  resolveBrand,
  brandSpellings,
  matchesBrandInUmbrella,
  selectedUmbrella,
  umbrellaLabel,
  housesForSpelling,
} from './brandMatch';

let checks = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail = '') => {
  checks += 1;
  if (!condition) failures.push(`${label}${detail ? ` -- ${detail}` : ''}`);
};

const equal = (label: string, actual: unknown, expected: unknown) => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  check(label, a === e, `expected ${e}, got ${a}`);
};

/**
 * The catalogue the picker renders, i.e. `src/data/catalog.ts` itself — the shipped 50 rows,
 * aliases included. Using the real file (not a fixture) is the point: the failure the user
 * reported is that the picker's spellings and the stored spellings disagree, and only the real
 * catalogue can reproduce that.
 */
const CATALOGUE = MASTER_CATALOG;

/** A catalogue row by label, so a test reads like the pill a user clicks. */
const brand = (name: string) => {
  const entry = CATALOGUE.find((row) => row.name === name);
  if (!entry) throw new Error(`test fixture: no catalogue row named ${name}`);
  return entry;
};

const COMME = brand('Comme des Garçons (Multi)');
const VIVIENNE = brand('Vivienne Westwood MAN');
const YOHJI = brand('Yohji Yamamoto (All Lines)');

/* ---------------------------------------------------------------------------
 * 1. The reported symptom: a lowercase stored brand is its catalogue brand
 *    (acceptance b) — test_a_lowercase_stored_brand_filters_under_its_catalogue_brand
 * -------------------------------------------------------------------------*/

{
  // The measured shape: a consignment store's Storefront `vendor` is written lowercase.
  equal(
    'test_a_lowercase_stored_brand_filters_under_its_catalogue_brand',
    resolveBrand('commedesgarcons', CATALOGUE),
    COMME.name
  );
  equal(
    '…and the predicate the grid uses agrees, in both directions',
    [matchesBrand('commedesgarcons', COMME.name, CATALOGUE), matchesBrand(COMME.name, 'commedesgarcons', CATALOGUE)],
    [true, true]
  );
  // The row is *counted* by the pill under the catalogue brand (the server's `LIKE`), so the
  // grid must show it under the same constraint. That is the whole bug.
  equal(
    '…so a "Comme des Garçons" selection is non-empty for a lowercase-only page',
    ['commedesgarcons', 'commedesgarcons', 'Comme des Garçons (Multi)'].filter((stored) =>
      matchesBrand(stored, COMME.name, CATALOGUE)
    ).length,
    3
  );
}

/* ---------------------------------------------------------------------------
 * 2. The other measured spellings of the same brand: katakana (acceptance b)
 *    — test_a_katakana_stored_brand_filters_under_its_catalogue_brand
 * -------------------------------------------------------------------------*/

{
  // A vector-park.jp row prints the katakana form — invisible before this card.
  equal(
    'test_a_katakana_stored_brand_filters_under_its_catalogue_brand',
    resolveBrand('コムデギャルソン', CATALOGUE),
    COMME.name
  );
  // The catalogue's `japaneseName` says the same thing through the normaliser, so this is not a
  // lucky string: any Japanese spelling the catalogue carries resolves.
  equal(
    '…and it is the catalogue Japanese spelling, folded the same way',
    resolveBrand('ヨウジヤマモト', CATALOGUE),
    YOHJI.name
  );
  // A one-letter-short form of the catalogue's own declared alias — the alias is what says this
  // is the brand, so the fold finds it without any fuzz. (An alias-only match is why the
  // `aliases` field exists — see §T52's catalogue note.)
  equal('an alias declared in the catalogue is a spelling, not a guess', resolveBrand('commedesgarons', CATALOGUE), COMME.name);
  // …and a spelling **no** row declares is never resolved by guesswork: §T52's rule is
  // resolve-or-say-so, so it keeps its own visible bucket instead of being merged (or fuzzy
  // matched) into a brand it may not be.
  equal('a typo nothing declares is not silently corrected', resolveBrand('commedsgarcons', CATALOGUE), 'commedsgarcons');
  // A spelling **both** Yohji rows are called (`yohjiyamamoto`) is a tie at the *spelling* level
  // and resolves to neither -- §T52's rule, and the reason not to guess. The umbrella is what
  // makes it reachable in the UI (section 8), which is exactly why the umbrella exists.
  equal('a spelling two catalogue rows claim stays a tie at the spelling level', resolveBrand('yohjiyamamoto', CATALOGUE), 'yohjiyamamoto');
}

/* ---------------------------------------------------------------------------
 * 3. Spaced vs unspaced is one brand (acceptance c, measured 1,735 + 258)
 *    — test_a_spaced_versus_unspaced_brand_is_one_brand
 * -------------------------------------------------------------------------*/

{
  equal(
    'test_a_spaced_versus_unspaced_brand_is_one_brand',
    resolveBrand('viviennewestwoodman', CATALOGUE),
    VIVIENNE.name
  );
  equal(
    '…in both directions (the picker value and the stored value are interchangeable)',
    [matchesBrand(VIVIENNE.name, 'viviennewestwoodman', CATALOGUE), matchesBrand('viviennewestwoodman', VIVIENNE.name, CATALOGUE)],
    [true, true]
  );
  // The reported page: the pill counted the rows and the grid showed none. Every row a store
  // files under its own spelling has to survive the pill's constraint.
  equal(
    'the reported page: every row under one pill is a row in the grid',
    ['viviennewestwoodman', 'Vivienne Westwood MAN', 'Vivienne  Westwood  MAN'].map((stored) =>
      matchesBrand(stored, VIVIENNE.name, CATALOGUE)
    ),
    [true, true, true]
  );
  // Punctuation, width and case are all the same fold — a dotted initial is written every way.
  equal('a dotted initial is not part of the identity', resolveBrand('iv  westwood', CATALOGUE), 'iv  westwood');
  equal('a lowercase catalogue spelling still resolves', resolveBrand('viviennewestwoodman', CATALOGUE), 'Vivienne Westwood MAN');
  equal('a case variant is the same brand', resolveBrand('VIVIENNE WESTWOOD MAN', CATALOGUE), 'Vivienne Westwood MAN');
}

/* ---------------------------------------------------------------------------
 * 4. A row that maps to nothing stays visible (acceptance d)
 *    — test_an_unmappable_brand_is_not_dropped_from_an_unfiltered_view
 * -------------------------------------------------------------------------*/

{
  const page = [
    { brandName: COMME.name },
    { brandName: 'commedesgarcons' },
    { brandName: 'コムデギャルソン' },
    { brandName: 'Discontinued Label' }, // not in the catalogue at all
    { brandName: '' },                   // filed under nothing
  ];
  equal(
    'test_an_unmappable_brand_is_not_dropped_from_an_unfiltered_view',
    page.filter((row) => matchesBrand(row.brandName, 'all', CATALOGUE)).length,
    page.length
  );
  // The read-side twin of §T52's write-side bucket: what cannot be named is *shown*, under a
  // label the UI can group on, never dropped and never silently merged into a real brand.
  equal(
    'an unmappable brand keeps its own spelling as its visible group',
    resolveBrand('Discontinued Label', CATALOGUE),
    'Discontinued Label'
  );
  equal('…as does a row filed under nothing', resolveBrand('', CATALOGUE), UNRESOLVED_BRAND);
  // The bucket is for a row filed under NOTHING (blank), not for a label nobody recognises.
  // Those are different questions: a blank name has no label to group on, whereas
  // 'Discontinued Label' has one and it is shown under it (the check above). Putting an
  // unknown label in here too would merge every orphan into one pile and lose the distinction
  // that makes the row findable.
  equal(
    'the bucket is selectable: picking "Unresolved" shows the rows filed under nothing',
    ['Discontinued Label', '', 'commedesgarcons'].map((stored) =>
      matchesBrand(stored, UNRESOLVED_BRAND, CATALOGUE)
    ),
    [false, true, false]
  );
  // A brand constraint excludes a row another brand owns, and never the absence of one.
  equal(
    'an unmappable row is excluded by a *brand* constraint but never by the absence of one',
    [
      matchesBrand('Discontinued Label', COMME.name, CATALOGUE),
      matchesBrand('Discontinued Label', 'all', CATALOGUE),
      matchesBrand('Discontinued Label', 'Discontinued Label', CATALOGUE),
    ],
    [false, true, true]
  );
  equal(
    "the write side's own label is the same bucket, not a second one",
    [isUnresolvedBrand(UNRESOLVED_BRAND), isUnresolvedBrand('unresolved'), isUnresolvedBrand(COMME.name)],
    [true, true, false]
  );
  equal('only a blank label is unresolvable', resolveBrand('   ', null), UNRESOLVED_BRAND);
}

/* ---------------------------------------------------------------------------
 * 5. The measured live spellings — the audit this card ran on 2026-11-17
 * -------------------------------------------------------------------------*/

{
  // Every one of these is the shape a store writes: its own slug, its own case, its own kana.
  // Each must resolve to a catalogue brand, or it is a spelling the UI cannot show.
  const measured: Array<[string, string]> = [
    ['commedesgarcons', COMME.name],
    ['コムデギャルソン', COMME.name],
    ['yohjiyamamotopourhomme', 'Yohji Yamamoto POUR HOMME'],
    ['miharayasuhiro', 'Mihara Yasuhiro'],
    ['beautifulpeople', 'Beautiful People'],
    // Both Yohji rows are called this (one by name, one by first-two-words), so the
    // *spelling* is a tie. The umbrella is what the picker shows, so the row is still reachable:
    // `matchesBrandInUmbrella('yohjiyamamoto', YOHJI.name)` is true (checked in section 8).
    ['viviennewestwoodman', 'Vivienne Westwood MAN'],
    ['VIVIENNE WESTWOOD MAN', 'Vivienne Westwood MAN'],
    ['vivienne  westwood   man', 'Vivienne Westwood MAN'],
    ['ヴィヴィアンウエストウッドマン', 'Vivienne Westwood MAN'],
    ['Mihara  Yasuhiro', 'Mihara Yasuhiro'],
    ['ミハラヤスヒロ', 'Mihara Yasuhiro'],
    ['Beautiful People', 'Beautiful People'],
    ['ビューティフルピープル', 'Beautiful People'],
    ['śukran', 'śukran'], // a label no row declares keeps its own spelling
  ];
  measured.forEach(([stored, expected]) => {
    equal(`measured spelling "${stored}" resolves`, resolveBrand(stored, CATALOGUE), expected);
  });
  // A lowercase slug is the same brand as the catalogue's own mixed-case name — the catalogue's
  // spelling wins the display, whichever way the row was stored.
  equal(
    'the catalogue spelling is what a group is labelled with, never the stored spelling',
    resolveBrand('viviennewestwoodman', CATALOGUE),
    'Vivienne Westwood MAN'
  );
}

/* ---------------------------------------------------------------------------
 * 6. The grouping the pill-vs-grid bug hid behind (§T23 round-robin)
 * -------------------------------------------------------------------------*/

{
  // Round 5's `interleaveByBrand()` buckets on `(brandName||'').trim().toLowerCase()`, so four
  // spellings of one brand were four queues and the page was shared with ghosts. Grouped by
  // identity, one brand is one queue no matter how the stores spell it.
  const keys = ['commedesgarcons', 'Comme des Garçons (Multi)', 'コムデギャルソン', 'commedesgarcons'].map(
    (stored) => resolveBrand(stored, CATALOGUE)
  );
  equal(
    'four stored spellings are one brand key, so the page is not split four ways',
    Array.from(new Set(keys)),
    [COMME.name]
  );
  // A tie is not an answer (§T52), and the catalogue can produce one: a row's whole name is
  // also the first two words of another row. Declared evidence wins over a derived form, so the
  // tie shows up when two rows declare the same spelling -- exactly what this fixture builds.
  const twoYohjis = [
    { name: 'Yohji Yamamoto POUR HOMME', aliases: 'Yohji Yamamoto' },
    { name: 'Yohji Yamamoto (All Lines)', aliases: 'Yohji Yamamoto' },
  ];
  equal(
    'a spelling two catalogue rows declare resolves to neither',
    resolveBrand('Yohji Yamamoto', twoYohjis),
    'Yohji Yamamoto'
  );
  // The same rule seen from the grid: with a tie there is no catalogue label to match, so the
  // selection falls back to spelling equality and cannot claim either row's other spellings.
  equal(
    'a tied spelling matches only rows spelled that way, not either brand',
    [matchesBrand('Yohji Yamamoto', 'Yohji Yamamoto', twoYohjis), matchesBrand('yohjiyamamoto', 'yohjiyamamoto', twoYohjis), matchesBrand('Yohji Yamamoto POUR HOMME', 'Yohji Yamamoto', twoYohjis)],
    [true, true, false]
  );
  // The derived-form tie is real too, and the reason spent:
  equal(
    'both Yohji rows derive their first two words',
    brandSpellings({ name: 'Yohji Yamamoto (All Lines)' }).includes('yohjiyamamoto') &&
      brandSpellings({ name: 'Yohji Yamamoto POUR HOMME' }).includes('yohjiyamamoto'),
    true
  );
}

/* ---------------------------------------------------------------------------
 * 7. The catalogue is the only source of spellings — nothing is invented
 * -------------------------------------------------------------------------*/

{
  // Every catalogue row resolves to itself: the picker's own values can never be filtered out
  // by the predicate that consumes them.
  const selfMisses = CATALOGUE.filter((entry) => resolveBrand(entry.name, CATALOGUE) !== entry.name);
  equal('every catalogue brand resolves to itself', selfMisses.map((entry) => entry.name), []);
  // …and so does its Japanese spelling, which the picker shows beside the label.
  const japaneseMisses = CATALOGUE.filter(
    (entry) => entry.japaneseName && resolveBrand(entry.japaneseName, CATALOGUE) !== entry.name
  );
  equal(
    'every catalogue brand resolves from its Japanese spelling',
    japaneseMisses.map((entry) => `${entry.name} <- ${entry.japaneseName}`),
    []
  );
  equal('no catalogue means no mapping, not a crash', resolveBrand('commedesgarcons', []), 'commedesgarcons');
  equal('the record answers for a spelling that is in it', catalogueBrandRecord(CATALOGUE)[COMME.name], COMME);
}

/* ---------------------------------------------------------------------------
 * 8. Brand umbrellas (§T70, user decision 2026-11-18): one house, one pill
 *
 * "merge all yohji into that one brand. for brands like yohji and cdg, merge all of the
 * sublabels under one big brand umbrella" — and, in the same breath, "no umbrella in database":
 * the *stored* brand stays as filed, the umbrella is a listing-view rule.
 * -------------------------------------------------------------------------*/

{
  // The map is well-formed: every member is a real catalogue row, and every umbrella exists.
  const names = new Set(CATALOGUE.map((row) => row.name));
  const unknownMembers = BRAND_UMBRELLAS.flatMap((entry) =>
    entry.members.filter((member) => !names.has(member)).map((member) => `${entry.umbrella} <- ${member}`)
  );
  equal('every umbrella member is a real catalogue row', unknownMembers, []);
  equal(
    'every umbrella is itself a catalogue row (so the picker can show it)',
    BRAND_UMBRELLAS.filter((entry) => !names.has(entry.umbrella)).map((entry) => entry.umbrella),
    []
  );

  // The rule the user asked for: all Yohji under one umbrella.
  equal(
    'test_yohji_pour_homme_and_all_lines_are_one_house',
    [
      umbrellaLabel('Yohji Yamamoto POUR HOMME', CATALOGUE, BRAND_UMBRELLAS),
      umbrellaLabel('Yohji Yamamoto (All Lines)', CATALOGUE, BRAND_UMBRELLAS),
      umbrellaLabel('yohjiyamamoto', CATALOGUE, BRAND_UMBRELLAS),
      umbrellaLabel('ヨウジヤマモト プールオム', CATALOGUE, BRAND_UMBRELLAS),
    ],
    [YOHJI.name, YOHJI.name, YOHJI.name, YOHJI.name]
  );
  equal(
    '…so selecting the All Lines pill shows POUR HOMME rows',
    matchesBrandInUmbrella('Yohji Yamamoto POUR HOMME', YOHJI.name, CATALOGUE, BRAND_UMBRELLAS),
    true
  );
  equal(
    '…and the reports own spelling reaches the house',
    matchesBrandInUmbrella('yohjiyamamoto', YOHJI.name, CATALOGUE, BRAND_UMBRELLAS),
    true
  );

  // CDG: every stored spelling of the house is one pill, including the Japanese one.
  equal(
    'test_comme_des_garcons_umbrella_covers_every_stored_spelling',
    ['commedesgarcons', 'コムデギャルソン', COMME.name, 'commedesgarcon'].map((stored) =>
      matchesBrandInUmbrella(stored, COMME.name, CATALOGUE, BRAND_UMBRELLAS)
    ),
    [true, true, true, true]
  );
  equal(
    'the other houses in this catalogue resolve to their umbrella too',
    [
      umbrellaLabel('Beautiful People', CATALOGUE, BRAND_UMBRELLAS),
      umbrellaLabel('ビューティフルピープル', CATALOGUE, BRAND_UMBRELLAS),
      umbrellaLabel('Mihara Yasuhiro', CATALOGUE, BRAND_UMBRELLAS),
      umbrellaLabel('ミハラヤスヒロ', CATALOGUE, BRAND_UMBRELLAS),
    ],
    ['Beautiful People', 'Beautiful People', 'Mihara Yasuhiro', 'Mihara Yasuhiro']
  );
  // The tie rule the umbrella exists for, asserted on its own: one house's two rows sharing a
  // spelling is one answer, two houses sharing it is none.
  equal(
    'a spelling two rows of ONE house share answers with that house',
    housesForSpelling('yohjiyamamoto', CATALOGUE, BRAND_UMBRELLAS),
    YOHJI.name
  );
  equal(
    'a spelling two houses share answers with neither',
    housesForSpelling(
      'commonspelling',
      [
        { name: 'House One', japaneseName: '', mercariBrandIds: '', aliases: 'commonspelling' },
        { name: 'House Two', japaneseName: '', mercariBrandIds: '', aliases: 'commonspelling' },
      ] as never,
      BRAND_UMBRELLAS
    ),
    ''
  );
  equal('a spelling one row alone spells has no tie to resolve', housesForSpelling(COMME.name, CATALOGUE, BRAND_UMBRELLAS), '');

  // Nothing else moves: a brand in no umbrella is its own umbrella (acceptance d).
  equal(
    'a brand outside every umbrella is its own group',
    umbrellaLabel('Vivienne Westwood MAN', CATALOGUE, BRAND_UMBRELLAS),
    'Vivienne Westwood MAN'
  );
  equal(
    'an unmappable label keeps its own spelling as its umbrella, never dropped',
    umbrellaLabel('Discontinued Label', CATALOGUE, BRAND_UMBRELLAS),
    'Discontinued Label'
  );
  equal('a blank row stays in the Unresolved bucket', umbrellaLabel('', CATALOGUE, BRAND_UMBRELLAS), UNRESOLVED_BRAND);

  // An umbrella does not leak into its neighbours.
  equal(
    'a Yohji pill does not claim Comme des Garcons rows',
    matchesBrandInUmbrella('commedesgarcons', YOHJI.name, CATALOGUE, BRAND_UMBRELLAS),
    false
  );
  equal(
    'and a Vivienne Westwood pill does not claim Yohji rows',
    matchesBrandInUmbrella('Yohji Yamamoto POUR HOMME', 'Vivienne Westwood MAN', CATALOGUE, BRAND_UMBRELLAS),
    false
  );

  // No umbrellas passed => identical to matchesBrand, so a caller cannot get a different answer
  // by forgetting the argument.
  equal(
    'with no umbrella table the predicate is exactly matchesBrand',
    ['commedesgarcons', 'Yohji Yamamoto POUR HOMME', 'Discontinued Label', ''].map((stored) =>
      matchesBrandInUmbrella(stored, YOHJI.name, CATALOGUE, null) === matchesBrand(stored, YOHJI.name, CATALOGUE)
    ),
    [true, true, true, true]
  );

  // A selection that is not a catalogue brand never claims a house.
  equal('a typo has no umbrella', selectedUmbrella('Yohji Yamamot', CATALOGUE, BRAND_UMBRELLAS), '');
  equal(
    'a typo therefore matches nothing, rather than every Yohji row',
    matchesBrandInUmbrella('Yohji Yamamoto POUR HOMME', 'Yohji Yamamot', CATALOGUE, BRAND_UMBRELLAS),
    false
  );
  equal('“all” still means everything', matchesBrandInUmbrella('whatever', 'all', CATALOGUE, BRAND_UMBRELLAS), true);
}

if (failures.length > 0) {
  console.error(`\nbrandMatch: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} brandMatch assertion(s) failed`);
}

console.log(`brandMatch: ${checks} checks passed`);