/**
 * Offline assertions for the feed's **brand dropdown** (TASKS.md §T86).
 *
 * Same shape as `brandPicker.test.ts` / `brandsPage.test.ts` — pure data in, pure data out,
 * no DOM, no test runner, no new dependency:
 *
 *     npx tsx src/utils/brandDropdown.test.ts     # or `npm run test:utils`
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * **The defect this pins.** The user (2026-11-20): *"also brands added via the brand page
 * aren't listed in the brands drop down menu. I guess we should rename the dropdown list from
 * 'All Designer brands' to just 'All listings'"*. `FilterBar.tsx` built its options from
 * `MASTER_CATALOG` — a TypeScript array compiled into the bundle at build time — so a brand
 * created through the Brands page (§T74/T75) wrote to `brands` and changed nothing here.
 * The label also carried `({MASTER_CATALOG.length})`, a number that was a lie the moment the
 * two lists diverged.
 *
 * What is asserted, and what is deliberately not:
 *
 * | Behaviour | Covered here | Covered only by the component |
 * | --- | --- | --- |
 * | the options are the API payload, and `MASTER_CATALOG` cannot contribute a name | ✓ | — |
 * | active-only, de-duped, sorted, umbrella-filtered, matched by §T70's rules | ✓ | — |
 * | loading / error / empty each render a disabled placeholder and *no* brand | ✓ | — |
 * | the label is `All listings`, never `All Designer Brands`, and carries no count | ✓ | — |
 * | a newly created brand shows up when the source list is re-read | ✓ | ✓ (the refetch) |
 */

import { MASTER_CATALOG } from '../data/catalog';
import {
  BRAND_FILTER_ALL_LABEL,
  BRAND_FILTER_EMPTY_OPTION,
  BRAND_FILTER_ERROR_PREFIX,
  BRAND_FILTER_LOADING_HINT,
  BrandSourceState,
  activeBrandRows,
  brandFilterOptions,
  brandFilterSelectableValues,
  describeBrandSource,
  fetchBrandSource,
  isBrandFetchSuccess,
  isSpecificBrand,
  matchesBrandRowName,
  namedActiveBrandRows,
  unfoldBrandName,
  withSelectedBrand,
} from './brandDropdown';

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

/* ---------------------------------------------------------------------------
 * A fixture shaped like a real `GET /api/brands` answer.
 *
 * `Hoshino Lua` stands for the measured case: a brand in the live database (created through
 * the Brands page) and absent from `MASTER_CATALOG` (`grep -c Hoshino src/data/catalog.ts`
 * → 0). `Beautiful People`, `Yohji Yamamoto` and the umbrella member are catalogue names,
 * so the fixture covers the overlap as well as the divergence.
 * -------------------------------------------------------------------------*/

const API_ROWS = [
  { id: 1, name: 'Beautiful People', japanese_name: 'ビューティフルピープル', is_active: 1 },
  { id: 52, name: 'Hoshino Lua', japanese_name: '', is_active: 1 },
  { id: 4, name: 'Yohji Yamamoto (All Lines)', japanese_name: 'ヨウジヤマモト', is_active: 1 },
  // The sub-label: §T70 folds it into the umbrella above, so it gets no option of its own.
  { id: 7, name: 'Yohji Yamamoto POUR HOMME', japanese_name: 'ヨウジヤマモト プールオム', is_active: 1 },
  // A retired row. `GET /api/brands` (active_only defaults true) does not serve it; the
  // helper drops it anyway so a `?active_only=false` caller cannot leak it in.
  { id: 5, name: 'Draftwood', japanese_name: 'ドラフトウッド', is_active: 0 },
  // Defensive rows: no name, and a case-only duplicate of Beautiful People.
  { id: 6, name: null, japanese_name: 'empty', is_active: 1 },
  { id: 60, name: 'BEAUTIFUL PEOPLE', japanese_name: 'ビューティフルピープル', is_active: 1 },
];

/* ---------------------------------------------------------------------------
 * 1. test_the_brand_options_come_from_the_api_not_a_compiled_catalog
 * -------------------------------------------------------------------------*/

{
  const options = brandFilterOptions(API_ROWS);
  const values = options.map((option) => option.value);

  equal(
    'the options are the API response — including the brand the catalogue does not carry',
    values,
    ['Beautiful People', 'Hoshino Lua', 'Yohji Yamamoto (All Lines)']
  );
  check(
    'a brand created on the Brands page is offered (it is not in MASTER_CATALOG at all)',
    values.includes('Hoshino Lua') && !MASTER_CATALOG.some((brand) => brand.name === 'Hoshino Lua')
  );

  // A catalogue brand the API payload does NOT carry must not appear: if the helper still
  // read `MASTER_CATALOG` anywhere, this is the assertion that fails.
  check(
    'a compiled-catalogue brand missing from the API is NOT offered',
    !values.includes('Vivienne Westwood MAN') && MASTER_CATALOG.some((brand) => brand.name === 'Vivienne Westwood MAN'),
    `values: ${JSON.stringify(values)}`
  );
  equal(
    'so the option count is not MASTER_CATALOG.length',
    values.length === MASTER_CATALOG.length,
    false
  );

  const house = options.find((option) => option.value === 'Beautiful People');
  equal('the row text is the API spelling and the API Japanese name', house?.japanese, 'ビューティフルピープル');
  equal(
    'the Japanese-only brand carries no parenthesised suffix',
    options.find((option) => option.value === 'Hoshino Lua')?.japanese,
    ''
  );

  // §T70's umbrella rule, kept: one option per brand house.
  check(
    'the umbrella is offered and its sub-label is not',
    values.includes('Yohji Yamamoto (All Lines)') && !values.includes('Yohji Yamamoto POUR HOMME')
  );
  equal('is-active zero rows are dropped', values.includes('Draftwood'), false);
  equal(
    'a case-only duplicate is one option',
    values.filter((value) => value.toLowerCase() === 'beautiful people').length,
    1
  );

  // Duplicated options are a React key collision waiting to happen; the ids must be 1:1.
  const ids = options.map((option) => option.id);
  equal('every option carries a distinct id', new Set(ids).size, ids.length);
  equal('an option id is derived from the API row id', house?.id, 'brand-1');
}

{
  // An empty / malformed payload is empty, never "the compiled list": no brand option at all,
  // and a disabled placeholder instead of a blank menu.
  equal('an empty API answer yields no brand options', brandFilterOptions([]).length, 1);
  equal('null yields no brand options', brandFilterOptions(null).length, 1);
  equal(
    'a non-array yields no brand options',
    brandFilterOptions({ rows: API_ROWS } as unknown as Parameters<typeof brandFilterOptions>[0]).length,
    1
  );
  equal(
    'a payload of only nameless rows yields no brand options',
    brandFilterOptions([{ name: null }, { name: '   ' }, {}]).length,
    1
  );
  equal('none of them is selectable', brandFilterOptions([]).filter((o) => !o.disabled), []);
}

{
  equal(
    'activeBrandRows reads is_active: 1 as active',
    activeBrandRows(API_ROWS).map((row) => row.id),
    [1, 52, 4, 7, 6, 60]
  );
  equal(
    'a nameless row is active but is not a brand',
    namedActiveBrandRows(API_ROWS).map((row) => row.id),
    [1, 52, 4, 7, 60]
  );
  equal(
    'true / absent / "0" / 0 / false are classified the way a stored flag is',
    activeBrandRows([
      { is_active: true }, {}, { is_active: '0' }, { is_active: 0 }, { is_active: false }, { is_active: '1' },
    ] as never),
    [{ is_active: true }, {}, { is_active: '1' }]
  );
}

{
  // The chosen value round-trips: `selectedBrand` holds the API's own spelling, and §T70's
  // matcher folds both sides, so nothing here re-normalises what is stored.
  equal('a brand name unfolds back to itself', unfoldBrandName('Hoshino Lua'), 'hoshinolua');
  equal(
    'folding is case-insensitive',
    unfoldBrandName('BEAUTIFUL PEOPLE') === unfoldBrandName('beautiful people'),
    true
  );

  const withVivienne = [...API_ROWS, { id: 9, name: 'Vivienne Westwood MAN', japanese_name: 'ヴィヴィアンウエストウッドマン', is_active: 1 }];
  equal(
    'a brand the compiled catalogue was never told about matches its API row',
    withVivienne.filter((row) => matchesBrandRowName(row, 'Vivienne Westwood MAN', withVivienne)).map((row) => row.id),
    [9]
  );
  equal(
    'the umbrella member matches the house the user picked',
    withVivienne
      .filter((row) => matchesBrandRowName(row, 'Yohji Yamamoto (All Lines)', withVivienne))
      .map((row) => row.id)
      .sort(),
    [4, 7]
  );
  equal(
    'case and spacing are not part of the identity (§T70) — both spellings are one brand',
    withVivienne.filter((row) => matchesBrandRowName(row, ' beautiful  people ', withVivienne)).map((row) => row.id),
    [1, 60]
  );
  equal(
    'a brand nobody carries matches nothing',
    withVivienne.filter((row) => matchesBrandRowName(row, 'Nope', withVivienne)),
    []
  );
}

/* ---------------------------------------------------------------------------
 * 2. test_a_newly_created_brand_appears_without_a_reload
 *
 * The component's half of this is the refetch (on app-view change, and on the Brands page's
 * own create/edit/delete success). This is its data half: whatever the source list held
 * before the create, re-reading it after the create offers the new brand — nothing here
 * caches, filters against a compiled allow-list, or needs a new bundle.
 * -------------------------------------------------------------------------*/

{
  const before = brandFilterOptions(API_ROWS);
  const CREATED = { id: 53, name: 'Ryoya Maeda', japanese_name: 'マエダ リョウヤ', is_active: 1 };
  const after = brandFilterOptions([...API_ROWS, CREATED]);

  check(
    'the brand created on the Brands page is not offered before the source is re-read',
    !before.some((option) => option.value === 'Ryoya Maeda')
  );
  equal(
    'and is offered by the very next read — sorted into place, no reload and no rebuild',
    after.map((option) => option.value),
    ['Beautiful People', 'Hoshino Lua', 'Ryoya Maeda', 'Yohji Yamamoto (All Lines)']
  );
  equal(
    'the selectable values include it, so the option can actually be chosen',
    brandFilterSelectableValues(after).includes('Ryoya Maeda'),
    true
  );
  equal(
    'deleting it removes it again on the next read',
    brandFilterOptions(API_ROWS).some((option) => option.value === 'Ryoya Maeda'),
    false
  );
}

{
  /* The fetch wrapper: the component calls `fetchBrandSource()` and stores what it returns,
   * so its own success / error / empty classification is pinned here with a stubbed
   * transport — no network, no new dependency. */
  equal('a successful read is a success', isBrandFetchSuccess({ status: 'ok', rows: API_ROWS, error: '' }), true);
  equal('a failed read is not', isBrandFetchSuccess({ status: 'error', rows: [], error: 'boom' }), false);
  equal('neither is a not-yet-read one', isBrandFetchSuccess({ status: 'loading', rows: [], error: '' }), false);
}

type Answer = { data: unknown; status: number | null; networkError: string };
const stub = (answer: Answer) => async () => answer;

const run = async () => {
  {
    const state = await fetchBrandSource(stub({ data: API_ROWS, status: 200, networkError: '' }));
    equal('a 200 with rows is an ok state carrying those rows', state.status, 'ok');
    equal(
      'and its option list is the API payload',
      brandFilterOptions(state.rows).map((option) => option.value),
      ['Beautiful People', 'Hoshino Lua', 'Yohji Yamamoto (All Lines)']
    );
  }

  {
    const state = await fetchBrandSource(stub({ data: [], status: 200, networkError: '' }));
    equal('an empty successful answer is authoritative (§T22): ok with zero rows', state.status, 'ok');
    equal('so its options hold no brand', brandFilterSelectableValues(brandFilterOptions(state.rows, state)), []);
    check(
      'and the sentence says the catalogue is empty rather than failing',
      (describeBrandSource(state) ?? '').includes('empty'),
      String(describeBrandSource(state))
    );
  }

  {
    const state = await fetchBrandSource(stub({ data: { detail: 'boom' }, status: 500, networkError: '' }));
    equal('a 5xx is an error', state.status, 'error');
    check('and the error names the status', state.error.includes('500'), state.error);
  }

  {
    const state = await fetchBrandSource(stub({ data: null, status: null, networkError: 'Failed to fetch' }));
    equal('an unreachable backend is an error', state.status, 'error');
    check('and the error names the transport failure', state.error.includes('Failed to fetch'), state.error);
  }

  {
    // A 2xx whose body is not a list: an honest failure, not "you have no brands".
    const state = await fetchBrandSource(stub({ data: { brands: API_ROWS }, status: 200, networkError: '' }));
    equal('a non-list 200 is an error, not an empty catalogue', state.status, 'error');
  }
};

/* ---------------------------------------------------------------------------
 * 3. test_a_failed_brand_fetch_is_visible_not_silent
 * -------------------------------------------------------------------------*/

{
  const FAILED: BrandSourceState = {
    status: 'error',
    rows: [],
    error: `${BRAND_FILTER_ERROR_PREFIX}HTTP 503`,
  };
  const options = brandFilterOptions(FAILED.rows, FAILED);

  equal('a failed read renders exactly one option', options.length, 1);
  equal('it is a disabled placeholder', options[0].disabled, true);
  check(
    'and it says the list could not be loaded — not that there are no brands',
    FAILED.error.startsWith(BRAND_FILTER_ERROR_PREFIX) && FAILED.error.length > BRAND_FILTER_ERROR_PREFIX.length,
    FAILED.error
  );
  check(
    'the option cannot be chosen, so a filter is never set to a failure message',
    !brandFilterSelectableValues(options).includes(options[0].value)
  );

  const sentence = describeBrandSource(FAILED);
  check('the sentence under the select also says it failed', sentence.includes('could not be loaded'), sentence);

  // The three dishonest renders this pins against: a stale compiled list, a bare
  // "All listings" with nothing under it, and a silently empty list.
  const offered = new Set(options.map((option) => option.value));
  check(
    'no API brand and no compiled-catalogue brand leaks into a failed render',
    ![...API_ROWS.map((row) => row.name), ...MASTER_CATALOG.map((brand) => brand.name)]
      .filter((name): name is string => Boolean(name))
      .some((name) => offered.has(name))
  );
}

{
  const LOADING: BrandSourceState = { status: 'loading', rows: [], error: '' };
  check(
    'while in flight the sentence says the list is loading',
    describeBrandSource(LOADING).includes(BRAND_FILTER_LOADING_HINT),
    describeBrandSource(LOADING)
  );
  const options = brandFilterOptions(LOADING.rows, LOADING);
  equal('and the select renders one disabled placeholder, not a stale list', options.length, 1);
  equal('which is disabled', options[0].disabled, true);
  check('and cannot be chosen', !brandFilterSelectableValues(options).includes(options[0].value));
}

{
  const EMPTY: BrandSourceState = { status: 'ok', rows: [], error: '' };
  const options = brandFilterOptions(EMPTY.rows, EMPTY);
  equal('an empty catalogue says so rather than showing nothing', options.length, 1);
  equal('it is a disabled placeholder', options[0].disabled, true);
  equal('with the empty-catalogue words', options[0].label, BRAND_FILTER_EMPTY_OPTION);
  check('and the sentence says the catalogue is empty', describeBrandSource(EMPTY).includes('empty'), describeBrandSource(EMPTY));
}

{
  const READY: BrandSourceState = { status: 'ok', rows: API_ROWS, error: '' };
  const options = brandFilterOptions(READY.rows, READY);
  equal('a successful read adds no placeholder', options.filter((option) => option.disabled).length, 0);
  equal('and needs no sentence under the select — the options are the answer', describeBrandSource(READY), null);
  equal('so the select shows only the API brands', brandFilterSelectableValues(options), [
    'Beautiful People',
    'Hoshino Lua',
    'Yohji Yamamoto (All Lines)',
  ]);
}

{
  // A still-selected brand the server no longer serves keeps its option, or the `<select>`
  // renders blank while the feed is still narrowed to it.
  const READY = brandFilterOptions(API_ROWS, { status: 'ok' });
  const options = withSelectedBrand(READY, 'Deleted Brand');
  equal('a stale selection is prepended, not dropped', options[0].value, 'Deleted Brand');
  check('and named as absent from the catalogue', options[0].label.includes('not in the catalogue'), options[0].label);
  equal(
    'a selection the catalogue carries is not duplicated',
    withSelectedBrand(READY, 'Beautiful People'),
    READY
  );
  equal(
    'the "all" sentinel adds nothing',
    withSelectedBrand(READY, 'all'),
    READY
  );
}

/* ---------------------------------------------------------------------------
 * 4. The label: "All listings", with no hardcoded count
 * -------------------------------------------------------------------------*/

{
  equal('the brand dropdown\'s no-constraint label is "All listings"', BRAND_FILTER_ALL_LABEL, 'All listings');
  check('it is not the old wording', !/designer/i.test(BRAND_FILTER_ALL_LABEL));
  check(
    'no option label carries the compiled-catalogue count',
    !brandFilterOptions(API_ROWS).some((option) => option.label.includes(`(${MASTER_CATALOG.length})`))
  );
  equal('the "all" value is still "all" — selectedBrand means what it did', isSpecificBrand('all'), false);
  equal('and a brand value is specific', isSpecificBrand('Hoshino Lua'), true);
}

/* ---------------------------------------------------------------------------
 * 5. Driven from the API's own measured shape
 * -------------------------------------------------------------------------*/

{
  // The shape `GET /api/brands` answers with on a live stack: one row per brand, the last added
  // through the Brands page.
  const LIVE_SHAPE = Array.from({ length: 51 }, (_, index) => ({
    id: index + 1,
    name: index === 50 ? 'Hoshino Lua' : `Brand ${String(index + 1).padStart(2, '0')}`,
    japanese_name: index === 50 ? '' : `ブランド${index + 1}`,
    is_active: 1,
  }));
  const options = brandFilterOptions(LIVE_SHAPE);
  equal('51 API brands produce 51 options', options.length, 51);
  check(
    'including the one added through the Brands page',
    options.some((option) => option.value === 'Hoshino Lua')
  );
  check(
    'and none of the compiled-catalogue names the API did not serve',
    !options.some((option) => option.value === 'Vivienne Westwood MAN')
  );
}

await run();

/*
 * The three tests the card names, as one named assertion each, so a passing run reports the
 * requirement rather than only the checks that make it up.
 */
{
  const apiOptions = brandFilterOptions(API_ROWS);
  check(
    'test_the_brand_options_come_from_the_api_not_a_compiled_catalog',
    brandFilterSelectableValues(apiOptions).join('|') === 'Beautiful People|Hoshino Lua|Yohji Yamamoto (All Lines)' &&
      !brandFilterSelectableValues(apiOptions).includes('Vivienne Westwood MAN')
  );
  check(
    'test_a_newly_created_brand_appears_without_a_reload',
    !brandFilterSelectableValues(apiOptions).includes('Ryoya Maeda') &&
      brandFilterSelectableValues(
        brandFilterOptions([...API_ROWS, { id: 53, name: 'Ryoya Maeda', is_active: 1 }])
      ).includes('Ryoya Maeda')
  );
  const failed = brandFilterOptions([], { status: 'error', error: `${BRAND_FILTER_ERROR_PREFIX}HTTP 503` });
  check(
    'test_a_failed_brand_fetch_is_visible_not_silent',
    failed.length === 1 && failed[0].disabled && failed[0].label.startsWith(BRAND_FILTER_ERROR_PREFIX)
  );
}

if (failures.length > 0) {
  console.error(`\nbrandDropdown: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} brandDropdown assertion(s) failed`);
}

console.log(`brandDropdown: ${checks} checks passed`);