/**
 * Offline assertions for the notifier's brand picker (TASKS.md §T55).
 *
 * Same shape as `navigation.test.ts` / `columns.test.ts` — pure data in, pure data out, no
 * DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/brandPicker.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * What this pins is the chain the card exists for: **pick a brand → store it → the server's
 * `_brand_selected()` matches its listings**. The first two links are pure and live here; the
 * third is `python_app/alerts/rules.py`'s, and `python_app/tests/test_notifier_brand_picker.py`
 * runs the same stored knob through the real matcher (acceptance b, both halves).
 *
 * The three defects behind it, all measured:
 *
 * 1. a free-text field accepts `Bellwethr`, `bellwether ` or `BELLWETHER` and the rule then matches nothing —
 *    no error, no warning, just silence (acceptance a);
 * 2. the catalogue is the only honest source of spellings, and it holds ~90 brands, so the
 *    control needs a search box or nobody will scroll it (acceptance a);
 * 3. a selected brand that the catalogue later drops must stay **visible** in the rule, not
 *    disappear from the UI while remaining in the stored document (acceptance d).
 */
import {
  BrandOption,
  brandOptionsFromCatalogue,
  brandSlug,
  brandsFromPicker,
  describeBrandSelection,
  filterBrandOptions,
  missingBrandNames,
  selectedBrandEntries,
  setBrandSelected,
} from './brandPicker';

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
 * `GET /api/brands`'s shape, as the shipped catalogue answers it — `database.get_brands()`
 * rows, names in the catalogue's own spelling (§T52: that spelling is what a row is filed
 * under too).
 */
const CATALOGUE = [
  { id: 4, name: 'anchorline', japanese_name: 'アンカーライン', is_active: 1 },
  { id: 9, name: 'Bellwether', japanese_name: 'ベルウェザー', is_active: 1 },
  { id: 12, name: 'Coralfield', japanese_name: 'コーラルフィールド', is_active: 1 },
  { id: 15, name: 'Draftwood', japanese_name: null, is_active: 1 },
  { id: 21, name: 'Yohji Yamamoto', japanese_name: 'ヨウジヤマモト', is_active: 1 },
  { id: 30, name: 'Eastfield', japanese_name: 'イーストフィールド', is_active: 0 },
  { id: 33, name: '', japanese_name: 'empty row', is_active: 1 },
  { id: 34, name: null, is_active: 1 },
  { id: 35, name: 'Anchorline', japanese_name: 'アンカーライン', is_active: 1 },
];

const OPTIONS: BrandOption[] = brandOptionsFromCatalogue(CATALOGUE);

/* ---------------------------------------------------------------------------
 * 1. The options come from the catalogue, with its own spellings (acceptance a)
 * -------------------------------------------------------------------------*/

{
  equal(
    'every named catalogue row becomes one option, sorted case-insensitively',
    OPTIONS.map((option) => option.value),
    ['anchorline', 'Bellwether', 'Coralfield', 'Draftwood', 'Eastfield', 'Yohji Yamamoto']
  );
  equal(
    'a nameless row is not an option (never a blank checkbox)',
    OPTIONS.some((option) => !option.value),
    false
  );
  equal(
    'the catalogue spelling is kept verbatim, not normalised',
    OPTIONS.find((option) => option.value.toLowerCase() === 'bellwether')?.value,
    'Bellwether'
  );
  equal(
    'a case-variant row is the same brand, not a second checkbox',
    OPTIONS.filter((option) => option.folded === 'anchorline').length,
    1
  );
  equal(
    'an inactive brand is still offered (hiding it would make a selection vanish)',
    OPTIONS.some((option) => option.value === 'Eastfield'),
    true
  );
  equal(
    'the Japanese spelling is carried for the label',
    OPTIONS.find((option) => option.value === 'Bellwether')?.japanese,
    'ベルウェザー'
  );
  equal('a missing answer is no options, not a crash', brandOptionsFromCatalogue(null), []);
  equal('an empty catalogue is no options', brandOptionsFromCatalogue([]), []);
}

/* ---------------------------------------------------------------------------
 * 2. The search box: ~90 brands, so it must narrow (acceptance a)
 * -------------------------------------------------------------------------*/

{
  equal('a blank query shows every brand', filterBrandOptions(OPTIONS, '').length, OPTIONS.length);
  equal(
    'a Latin query narrows case-insensitively',
    filterBrandOptions(OPTIONS, 'BELL').map((option) => option.value),
    ['Bellwether']
  );
  equal(
    'a partial match is enough (you are not meant to remember the full spelling)',
    filterBrandOptions(OPTIONS, 'yam').map((option) => option.value),
    ['Yohji Yamamoto']
  );
  equal(
    'the Japanese spelling finds the brand too',
    filterBrandOptions(OPTIONS, 'ベルウェザー').map((option) => option.value),
    ['Bellwether']
  );
  equal(
    'a query that matches nothing is empty, not everything',
    filterBrandOptions(OPTIONS, 'zzz'),
    []
  );
  equal(
    'surrounding whitespace in the query is not significant',
    filterBrandOptions(OPTIONS, '  coralfield ').map((option) => option.value),
    ['Coralfield']
  );
}

/* ---------------------------------------------------------------------------
 * 3. Ticking and unticking, and what the knob stores (acceptance b)
 * -------------------------------------------------------------------------*/

{
  equal('the first tick stores the catalogue spelling', setBrandSelected([], 'Bellwether', true), ['Bellwether']);
  equal(
    'a second tick appends',
    setBrandSelected(['Bellwether'], 'Coralfield', true),
    ['Bellwether', 'Coralfield']
  );
  equal('unticking removes exactly that brand', setBrandSelected(['Bellwether', 'Coralfield'], 'Bellwether', false), [
    'Coralfield',
  ]);
  // The tick lands on the catalogue's spelling (the label the user clicked), and the
  // case-insensitive identity means it replaces the earlier entry rather than joining it.
  equal(
    'ticking a brand already selected in another case does not duplicate it',
    setBrandSelected(['anchorline'], 'Anchorline', true),
    ['Anchorline']
  );
  equal(
    '…and it is still one entry, no matter which case was stored first',
    setBrandSelected(['Anchorline'], 'anchorline', true),
    ['anchorline']
  );
  equal(
    'unticking in another case still removes it',
    setBrandSelected(['Bellwether'], 'BELLWETHER', false),
    []
  );
  equal('a blank value is not a tick', setBrandSelected(['Bellwether'], '   ', true), ['Bellwether']);
  equal(
    'a non-array stored value still reads as a selection',
    setBrandSelected('Bellwether', 'Coralfield', true),
    ['Bellwether', 'Coralfield']
  );

  // The stored shape: an empty selection is an *absent* knob (null), which is "every brand"
  // to `_brand_selected()` and is what `updateKnob()` deletes — never `[]`.
  equal('nothing selected stores null, not an empty array', brandsFromPicker([]), null);
  equal('a selection stores the values unshaped', brandsFromPicker(['Bellwether', 'Coralfield']), [
    'Bellwether',
    'Coralfield',
  ]);
  equal('a selection with no known brands is still stored', brandsFromPicker(['Unscraped Brand']), [
    'Unscraped Brand',
  ]);
}

/* ---------------------------------------------------------------------------
 * 4. The escape hatch: a brand the catalogue does not carry (acceptance c)
 * -------------------------------------------------------------------------*/

{
  const typed = setBrandSelected([], 'A Brand Not Scraped Yet', true);
  equal('a brand outside the catalogue can be added', typed, ['A Brand Not Scraped Yet']);
  // Acceptance (d): it is reported as unknown, and it is NOT dropped from the value.
  equal('it is reported as missing from the catalogue', missingBrandNames(typed, OPTIONS), [
    'A Brand Not Scraped Yet',
  ]);
  equal('and it survives the save/refresh round trip unchanged', brandsFromPicker(typed), [
    'A Brand Not Scraped Yet',
  ]);
  equal(
    'it is shown as an entry, marked unknown',
    selectedBrandEntries(typed, OPTIONS).map((entry) => [entry.value, entry.unknown]),
    [['A Brand Not Scraped Yet', true]]
  );
  equal('a known brand is not reported as missing', missingBrandNames(['Bellwether'], OPTIONS), []);
  // The reported defect shape: a typo, `Bellwethr` for `Bellwether`. It is still accepted (the user may
  // know something the catalogue does not) but the rule row says it will never match.
  const typo = setBrandSelected([], 'Bellwethr', true);
  equal('a typo is accepted rather than silently corrected', typo, ['Bellwethr']);
  equal('…and it is called out as unknown', missingBrandNames(typo, OPTIONS), ['Bellwethr']);
  equal(
    '…in words the row can show',
    describeBrandSelection(typo, OPTIONS),
    'Bellwethr is not in the catalogue, so nothing is filed under it yet.'
  );
}

/* ---------------------------------------------------------------------------
 * 5. A selected brand the catalogue has since dropped stays visible (acceptance d)
 * -------------------------------------------------------------------------*/

{
  // Rule 4's live knob on 2026-11-11, plus a brand the catalogue no longer carries.
  const stored = ['bellwether', 'anchorline', 'coralfield', 'draftwood', 'Discontinued Label'];
  const entries = selectedBrandEntries(stored, OPTIONS);
  equal('every stored value keeps an entry', entries.length, stored.length);
  equal(
    'the four catalogue brands are known, the fifth is not',
    entries.map((entry) => [entry.value, entry.unknown]),
    [
      ['bellwether', false],
      ['anchorline', false],
      ['coralfield', false],
      ['draftwood', false],
      ['Discontinued Label', true],
    ]
  );
  equal('only the dropped one is named as missing', missingBrandNames(stored, OPTIONS), [
    'Discontinued Label',
  ]);
  equal(
    'a mixed selection says how many match and which do not',
    describeBrandSelection(stored, OPTIONS),
    '4 brands selected · not in the catalogue (matches nothing yet): Discontinued Label'
  );
  equal(
    'an all-known selection is a plain count',
    describeBrandSelection(stored.slice(0, 4), OPTIONS),
    '4 brands selected'
  );
  equal(
    'one known brand reads as a singular',
    describeBrandSelection(['Bellwether'], OPTIONS),
    '1 brand selected'
  );
  equal(
    'no selection is "every brand", said plainly',
    describeBrandSelection([], OPTIONS),
    'Every brand (no brand filter)'
  );

  // Nothing is dropped on the way back out, which is the whole point: a rule the user can
  // see is a rule the user can fix.
  equal('the unknown entry is not dropped from the value', brandsFromPicker(stored), stored);
  equal(
    'a duplicate stored value is shown once',
    selectedBrandEntries(['bellwether', 'BELLWETHER'], OPTIONS).length,
    1
  );
  equal(
    'blank stored values are not entries',
    selectedBrandEntries(['', '  ', 'bellwether'], OPTIONS).length,
    1
  );
}

/* ---------------------------------------------------------------------------
 * 6. Selector-safe ids, so one brand cannot break the list
 * -------------------------------------------------------------------------*/

{
  equal('a plain name is its own slug', brandSlug('Bellwether'), 'Bellwether');
  equal(
    'spaces and punctuation become underscores',
    brandSlug('Yohji Yamamoto POUR HOMME'),
    'Yohji_Yamamoto_POUR_HOMME'
  );
  equal(
    'an accented name is still usable as an id',
    brandSlug('Comme des Garçons'),
    'Comme_des_Gar_ons'
  );
  equal('a leading digit is prefixed', brandSlug('3.1 Phillip Lim'), '_3_1_Phillip_Lim');
  check(
    'every catalogue brand produces a valid CSS identifier',
    OPTIONS.every((option) => /^[A-Za-z_][A-Za-z0-9_-]*$/.test(brandSlug(option.value))),
    OPTIONS.map((option) => `${option.value}->${brandSlug(option.value)}`).join(', ')
  );
}

if (failures.length > 0) {
  console.error(`\nbrandPicker: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} brandPicker assertion(s) failed`);
}

console.log(`brandPicker: ${checks} checks passed`);