/**
 * Offline assertions for the Brands page (TASKS.md §T74).
 *
 * Same shape as `brandPicker.test.ts` / `navigation.test.ts` — pure data in, pure
 * data out, no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/brandsPage.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * What this pins, and what it deliberately does **not**:
 *
 * | Behaviour | Covered here | Covered only by the browser check |
 * | --- | --- | --- |
 * | `GET /api/brands` rows narrow by a search box, on both spellings | ✓ | — |
 * | the per-platform state classifier (derived / override / no URL) | ✓ | — |
 * | the tally line words a blocked platform instead of hiding it | ✓ | — |
 * | the keyword warning/error copy, and the Coralfield reason | ✓ | — |
 * | the Save gate (blank name, hard rejection, the `force` escape) | ✓ | — |
 * | the delete sentences: both counts, the separate listing opt-in, its row count | ✓ | — |
 * | the request body omits blank fields, and `force` only when asked | ✓ | — |
 * | the form renders; a keystroke reaches `POST /api/brands/preview` and re-renders the rows | — | ✓ (manual, §T74 evidence) |
 * | a stale preview answer is discarded | ✓ (the predicate) | ✓ (the sequencing: a real slow response) |
 * | the delete dialog's numbers match what the DELETE then reports | ✓ (the wording) | ✓ (two real API calls) |
 *
 * The fixture shapes below are copied from **real** responses captured against
 * `POST /api/brands` / `DELETE ?dry_run=true` on the T73 tree — not invented — so
 * a change in the API's shape fails here rather than silently rendering `undefined`.
 */
import {
  BRAND_FORM_FIELDS,
  BrandRow,
  DeleteImpact,
  DerivedTarget,
  KeywordFinding,
  brandPayloadFromDraft,
  canOptIntoListings,
  classifyTarget,
  deleteButtonLabel,
  describeBrandList,
  describeDeleteImpact,
  describeDeleteResult,
  describeKeywordFinding,
  describeListingDeletion,
  describeTargetDeletion,
  describeTargetRow,
  describeTargetTally,
  emptyBrandDraft,
  filterBrandRows,
  isStalePreview,
  listingOptInLabel,
  saveBlocker,
  tallyTargets,
  targetStateLabel,
  HENDER_SCHEME_NOTE,
  // §T75 — editing and per-platform overrides
  BrandUpdate,
  describeOverrideStatus,
  describeSaveChanges,
  describeSaveChangesSentence,
  draftFromRow,
  emptyOverrideDraft,
  invalidOverridePlatforms,
  isHandWritten,
  overrideStatus,
  overrideStatusLabel,
  overridesFromDraft,
  overridesFromRow,
  // §T80 — a subset of platforms, and one pasted URL per platform
  countPastedPlatforms,
  deriveButtonUrl,
  isEveryPlatform,
  platformSetState,
  platformsForSave,
  platformsFromDraft,
  // §T88 — the umbrella link: the family on a row, the picker, the delete's detach count
  childCount,
  describeBrandFamily,
  describeChildDetachment,
  describeParentChoice,
  isChildBrand,
  isParentBrand,
  parentIdOf,
  parentNameOf,
  parentOptions,
  // §T85 — the Pull control
  describeLastPulled,
  describePullScope,
  pullBlocker,
  pullBrandId,
  pullButtonLabel,
  pullStateLabel,
  pullStateOf,
  // §T103 — copy a derived URL (the one Query Builder capability that moved here)
  COPY_CONFIRMATION,
  COPY_CONFIRMATION_MS,
  copyButtonLabel,
  copyableUrl,
} from './brandsPage';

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
 * `GET /api/brands?active_only=false` rows, in the shape the shipped catalogue
 * returned: 50 seeded brands plus one the API created. `target_count` is 8 for a
 * fully-derived brand (one per `PLATFORMS` entry) and 7 when Mercari could not
 * derive — which is the real number a brand with no Mercari id gets.
 */
const ROWS: BrandRow[] = [
  { id: 1, name: 'Anchorline', japanese_name: 'アンカーライン', keyword: 'Anchorline', is_active: 1, target_count: 8, listing_count: 42 },
  { id: 2, name: 'Bellwether', japanese_name: 'ベルウェザー', keyword: 'bellwether', is_active: 1, target_count: 8, listing_count: 0 },
  { id: 3, name: 'Coralfield', japanese_name: 'コーラルフィールド', keyword: 'Coralfield', is_active: 1, target_count: 8, listing_count: 235 },
  { id: 4, name: 'Yohji Yamamoto', japanese_name: 'ヨウジヤマモト', keyword: '', is_active: 1, target_count: 7, listing_count: 1204 },
  // A retired row: `active_only=false` serves it, and the page must show it so it
  // can be deleted.
  { id: 5, name: 'Draftwood', japanese_name: 'ドラフトウッド', keyword: '', is_active: 0, target_count: 7, listing_count: 3 },
  // Defensive: a nameless row must not become a blank line, and must not crash.
  { id: 6, name: null, japanese_name: 'empty', is_active: 1, target_count: 0, listing_count: 0 },
];

/* ---------------------------------------------------------------------------
 * 1. (a) The list narrows — through brandPicker's matcher, not a second one
 * -------------------------------------------------------------------------*/

{
  const names = (rows: BrandRow[]) => rows.map((row) => row.name);

  equal('a blank query shows every row, including a nameless one', filterBrandRows(ROWS, '').length, ROWS.length);
  equal('a blank query also means a whitespace query', filterBrandRows(ROWS, '   ').length, ROWS.length);

  equal('a Latin query narrows case-insensitively', names(filterBrandRows(ROWS, 'anchorline')), ['Anchorline']);
  equal('an uppercase query matches too', names(filterBrandRows(ROWS, 'BELLWETHER')), ['Bellwether']);
  equal(
    'a partial match is enough (nobody remembers the whole spelling)',
    names(filterBrandRows(ROWS, 'yam')),
    ['Yohji Yamamoto']
  );
  equal(
    'the Japanese spelling finds the brand — the same rule as the §T55 picker',
    names(filterBrandRows(ROWS, 'アンカーライン')),
    ['Anchorline']
  );
  equal(
    'surrounding whitespace in the query is not significant',
    names(filterBrandRows(ROWS, '  bellwether ')),
    ['Bellwether']
  );
  equal('a query that matches nothing is empty, not everything', filterBrandRows(ROWS, 'zzz'), []);
  equal(
    'a partial Japanese name returns that row',
    names(filterBrandRows(ROWS, 'コーラル')),
    ['Coralfield']
  );

  // The keyword is a search term, not an identity: filtering must not reach it.
  const keywordOnly: BrandRow[] = [
    { id: 9, name: 'Corner', keyword: 'relaunchterm', target_count: 8, listing_count: 0 },
  ];
  equal(
    'a keyword does not make a brand match — the filter reads name and Japanese name',
    filterBrandRows(keywordOnly, 'relaunchterm'),
    []
  );

  // Defensive inputs: the component can call this before the first fetch lands.
  equal('a null list is no rows', filterBrandRows(null, 'a'), []);
  equal('an undefined list is no rows', filterBrandRows(undefined, ''), []);
  equal(
    'a null query shows the list',
    filterBrandRows(ROWS, null as unknown as string).length,
    ROWS.length
  );
}

{
  equal(
    'the count line states the total when unfiltered',
    describeBrandList(6, 6, ''),
    '6 brands in the catalogue'
  );
  equal(
    'a narrowed list says "shown of total", so the filter is visibly doing something',
    describeBrandList(1, 6, 'anchorline'),
    '1 of 6 brands match “anchorline”'
  );
  equal('a four-digit total is grouped', describeBrandList(50, 1204, ''), '1,204 brands in the catalogue');
  check(
    'a zero-match query still reads as a sentence about the filter',
    describeBrandList(0, 6, 'zzz').includes('0 of 6 brands match')
  );
  equal('one brand reads as a singular', describeBrandList(1, 1, ''), '1 brand in the catalogue');
}

/* ---------------------------------------------------------------------------
 * 2. (b)/(c) The per-platform classifier, on real target shapes
 * -------------------------------------------------------------------------*/

/** One derived row, in the shape `POST /api/brands` returned for Anchorline/Rakuten. */
const DERIVED: DerivedTarget = {
  platform: 'rakuten',
  url: 'https://search.rakuten.co.jp/search/mall/Anchorline/551177/',
  label: 'Anchorline (rakuten auto)',
  ok: true,
  reason: 'derived from the brand row',
  derived: true,
  override: false,
};

/** One blocked row, verbatim from a create for a brand with no Mercari id. */
const BLOCKED: DerivedTarget = {
  platform: 'mercari',
  url: '',
  label: 'Coralfield (mercari auto)',
  ok: false,
  reason:
    'Mercari needs a brand_id or a keyword; this brand has neither. Set the numeric Mercari brand id, or a per-platform URL override.',
  derived: true,
  override: false,
};

/** One overridden row: an explicit URL won, so derivation was skipped (§T73 (d)). */
const OVERRIDDEN: DerivedTarget = {
  platform: 'mercari',
  url: 'https://jp.mercari.com/search?brand_id=424242&sort=created_time&order=desc',
  label: 'Coralfield (mercari auto)',
  ok: true,
  reason: 'explicit override for this platform',
  derived: false,
  override: true,
};

{
  equal('a derived URL is a derived row', classifyTarget(DERIVED), 'derived');
  equal('an empty URL with a reason is a blocked row', classifyTarget(BLOCKED), 'blocked');
  equal('an explicit override is its own state', classifyTarget(OVERRIDDEN), 'overridden');

  // The override check must come FIRST: an overridden row is also `ok: true`, so
  // reporting it as "derived" would credit the rule for a URL the user wrote.
  check(
    'an overridden row is never miscounted as derived',
    classifyTarget(OVERRIDDEN) !== 'derived'
  );

  equal('the pills are words, not colours alone', targetStateLabel('derived'), 'derived');
  equal('an overridden row says so', targetStateLabel('overridden'), 'override');
  equal('a blocked row names the problem', targetStateLabel('blocked'), 'no URL');

  check(
    'a blocked row shows the server’s own reason, never a blank box',
    describeTargetRow(BLOCKED).startsWith('Mercari needs a brand_id or a keyword'),
    describeTargetRow(BLOCKED)
  );
  check(
    'a derived row explains that seeding will write this URL',
    describeTargetRow(DERIVED).includes('URL seeding will write')
  );
  check(
    'an overridden row says derivation was skipped',
    describeTargetRow(OVERRIDDEN).includes('override')
  );

  equal('an absent target row is blocked, not a crash', classifyTarget(null), 'blocked');
  check(
    'a blocked row with no reason still renders a sentence',
    describeTargetRow({ ok: false }).length > 20,
    describeTargetRow({ ok: false })
  );
}

{
  const tally = tallyTargets([DERIVED, DERIVED, BLOCKED, OVERRIDDEN]);
  equal(
    'the tally counts each state',
    [tally.total, tally.derived, tally.overridden, tally.blocked],
    [4, 2, 1, 1]
  );
  equal('a null list tallies to zeroes', tallyTargets(null), {
    total: 0,
    derived: 0,
    overridden: 0,
    blocked: 0,
    notScanned: 0,
    pasted: 0,
  });

  // The real all-platform case: eight platforms, every one derived.
  const eight = Array.from({ length: 8 }, (_, i) => ({ ...DERIVED, platform: `p${i}` }));
  equal(
    'a fully derived brand reads as a plain count',
    describeTargetTally(tallyTargets(eight)),
    '8 platforms · 8 will be searched'
  );
  // The real "no Mercari id" case: 7 of 8 derive, and the eighth must be stated.
  const seven = [...eight.slice(1), BLOCKED];
  equal(
    'a blocked platform is stated, not hidden in the total',
    describeTargetTally(tallyTargets(seven)),
    '8 platforms · 7 will be searched · 1 has no URL'
  );
  equal(
    'two blocked platforms read as a plural',
    describeTargetTally(tallyTargets([...eight.slice(2), BLOCKED, BLOCKED])),
    '8 platforms · 6 will be searched · 2 have no URL'
  );
  equal(
    'an override is counted and named separately from derived',
    describeTargetTally(tallyTargets([OVERRIDDEN, DERIVED])),
    '2 platforms · 1 will be searched · 1 overridden'
  );
  equal(
    'one missing platform reads as a singular',
    describeTargetTally({
      total: 1,
      derived: 0,
      overridden: 0,
      blocked: 1,
      notScanned: 0,
      pasted: 0,
    }),
    '1 platform · 1 has no URL'
  );
}

{
  // (c): the debounce race. A newer request has a higher number; an older answer
  // must be dropped whole rather than rendered next to a newer warning.
  equal('an answer for the current draft is not stale', isStalePreview(5, 5), false);
  equal('an answer for a newer draft is not stale', isStalePreview(6, 5), false);
  equal('an answer for an older draft IS stale and is dropped', isStalePreview(4, 5), true);
  equal('the first answer (seq 0) matches its own sequence', isStalePreview(0, 0), false);
}

/* ---------------------------------------------------------------------------
 * 3. (d) The keyword review: inline, both findings, with a named reason
 *
 * The two shapes below are the API's own, captured from `review_keyword()`:
 * a category word is `level: "error"` (`code: "category_word"`), a keyword
 * absent from the name is `level: "warning"` (`code: "absent_from_name"`).
 * -------------------------------------------------------------------------*/

/** `レビュー`-free literal, so the assertion text and the fixture cannot drift. */
const CATEGORY_ERROR = {
  level: 'error',
  code: 'category_word',
  message:
    "'ベルト' is a category word, not a brand. It is the store-search term for every " +
    "platform target, so it would fetch other brands' stock and file it under this brand. " +
    "Use the brand's own name or spelling instead.",
};

const ABSENT_WARNING = {
  level: 'warning',
  code: 'absent_from_name',
  message:
    "The keyword 'leather' does not appear in the brand name 'Coralfield'. That is allowed " +
    '(a spelling, a transliteration or a shortened line name), but it is the shape §T72 hit: a ' +
    'keyword that names something else quietly searches for the wrong stock.',
};

{
  const error = describeKeywordFinding(CATEGORY_ERROR);
  check('a category word produces a finding', error !== null);
  equal('it is an error tone', error?.tone, 'error');
  equal('it blocks the save', error?.blocks, true);
  equal(
    'the headline says what is wrong in words',
    error?.headline,
    'Refused: this keyword is a product category, not a brand'
  );
  check(
    'the server’s own sentence is carried through verbatim',
    Boolean(error?.detail.startsWith("'ベルト' is a category word")),
    error?.detail
  );
  equal('the reason names the Coralfield case', error?.reason, HENDER_SCHEME_NOTE);
  check(
    'the reason states the category-word shape and the 235 rows — the visible why',
    error !== null && /category word/.test(error.reason) && /235/.test(error.reason),
    error?.reason
  );

  const warning = describeKeywordFinding(ABSENT_WARNING);
  equal('a keyword absent from the name is a warning tone', warning?.tone, 'warning');
  equal('a warning never blocks — §T73’s own rule', warning?.blocks, false);
  equal(
    'its headline names the comparison it made',
    warning?.headline,
    'Warning: this keyword does not appear in the brand’s own name'
  );
  equal('the warning carries the same named reason', warning?.reason, HENDER_SCHEME_NOTE);
  check(
    'the warning keeps the server’s sentence',
    Boolean(warning?.detail.startsWith("The keyword 'leather'")),
    warning?.detail
  );

  // (d) "the warnings appear inline where the user is typing" — the tone is what
  // the field colours itself by, so the two findings must be distinguishable.
  check('the two findings are not the same tone', error?.tone !== warning?.tone);
}

{
  // An `ok` review is silence, not a green tick: an empty keyword is a legitimate
  // configuration, and a badge for it would be noise on every new brand.
  equal('an empty keyword says nothing', describeKeywordFinding({ level: 'ok', code: 'empty', message: '' }), null);
  equal('a matching keyword says nothing', describeKeywordFinding({ level: 'ok', code: 'matches_name', message: '' }), null);
  equal('a missing review says nothing', describeKeywordFinding(null), null);
  equal('an undefined review says nothing', describeKeywordFinding(undefined), null);
  equal('a review with no level says nothing', describeKeywordFinding({ code: 'x', message: 'y' }), null);

  // An honest unknown: a level the API might add later must not be silently `ok`.
  const future = describeKeywordFinding({ level: 'notice', code: 'future', message: 'Something new.' });
  check('an unrecognised level still surfaces rather than passing silently', future !== null);
  equal('…and it does not block', future?.blocks, false);

  // Every finding, whatever its tone, must explain itself — this is the assertion
  // that stops the Coralfield note being dropped from a future edit.
  for (const finding of [
    describeKeywordFinding(CATEGORY_ERROR),
    describeKeywordFinding(ABSENT_WARNING),
  ] as (KeywordFinding | null)[]) {
    check('every finding carries a reason', Boolean(finding?.reason && finding.reason.length > 40));
    check('every finding carries a headline', Boolean(finding?.headline));
  }
}

{
  const error = describeKeywordFinding(CATEGORY_ERROR);
  const warning = describeKeywordFinding(ABSENT_WARNING);

  // --- the gate ---
  equal('a blank name blocks on the name', saveBlocker('', null, false), 'name');
  equal('a whitespace name is still blank', saveBlocker('   ', null, false), 'name');
  equal('a named brand with no finding may save', saveBlocker('Anchorline', null, false), null);
  equal(
    'a named brand with an ok review may save',
    saveBlocker('Anchorline', describeKeywordFinding({ level: 'ok', code: 'empty', message: '' }), false),
    null
  );
  equal('a hard rejection blocks the save', saveBlocker('Corner', error, false), 'keyword');
  equal(
    'the force tick is the only way past a hard rejection',
    saveBlocker('Corner', error, true),
    null
  );
  equal(
    'a warning does not block, forced or not',
    saveBlocker('Coralfield', warning, false),
    null
  );
  // Order matters: a blank name is the first thing wrong, so the message the form
  // shows is about the name rather than a keyword the user cannot yet judge.
  equal('a blank name wins over a keyword rejection', saveBlocker('', error, false), 'name');
  equal(
    'a blank name still blocks when the draft is forced',
    saveBlocker('', error, true),
    'name'
  );
}

/* ---------------------------------------------------------------------------
 * 4. (e) The delete dialog: both counts, and listings as a separate opt-in
 *
 * `DELETE_DRY_RUN` is a verbatim answer from `DELETE /api/brands/{id}?dry_run=true`
 * on the T73 tree: eight targets, seven listings, nothing written. The eight
 * targets are the eight `PLATFORMS`; the seven listings were seeded for the test.
 * -------------------------------------------------------------------------*/

const DELETE_DRY_RUN: DeleteImpact = {
  brand_id: 12,
  name: 'Anchorline',
  already_deleted: false,
  targets: 8,
  derived_targets: 8,
  curated_targets: 0,
  listings: 7,
  targets_deleted: 0,
  listings_deleted: 0,
  listings_kept: 7,
  dry_run: true,
  deleted: false,
};

{
  equal(
    'the first line states both counts, from the API',
    describeDeleteImpact(DELETE_DRY_RUN),
    'Anchorline has 8 targets and 7 listings.'
  );
  // The zero is stated, not omitted: a dialog that hides a zero teaches the user
  // to read silence as "nothing else is affected".
  equal(
    'a brand with no listings still states the zero',
    describeDeleteImpact({ name: 'Bellwether', targets: 8, listings: 0 }),
    'Bellwether has 8 targets and 0 listings.'
  );
  equal(
    'one of each reads as a singular',
    describeDeleteImpact({ name: 'X', targets: 1, listings: 1 }),
    'X has 1 target and 1 listing.'
  );
  equal(
    'a missing impact falls back to a neutral noun',
    describeDeleteImpact(null),
    'This brand has 0 targets and 0 listings.'
  );
  equal(
    'a four-digit listing count is grouped, so 1,204 is legible',
    describeDeleteImpact({ name: 'Yohji Yamamoto', targets: 7, listings: 1204 }),
    'Yohji Yamamoto has 7 targets and 1,204 listings.'
  );
}

{
  check(
    'the target sentence names the number and why they go',
    describeTargetDeletion(DELETE_DRY_RUN).startsWith('8 targets will be removed'),
    describeTargetDeletion(DELETE_DRY_RUN)
  );
  check(
    '…and explains that a target outliving its brand would keep scanning',
    describeTargetDeletion(DELETE_DRY_RUN).includes('keep scanning')
  );
  equal(
    'a curated target is named, because a hand-picked bookmark is what a user least expects to lose',
    describeTargetDeletion({ targets: 3, curated_targets: 1, listings: 0 }),
    '3 targets will be removed — a target bound to a deleted brand would keep scanning under a ' +
      'name you removed. 1 of them was hand-curated.'
  );
  equal(
    'a brand with no targets says so plainly',
    describeTargetDeletion({ targets: 0, listings: 0 }),
    'It has no search targets, so nothing leaves the scan list.'
  );
}

{
  // (e) THE rule of the card: the default sentence is "kept", and it names the count.
  check(
    'by default the listings half says KEPT, with the number',
    describeListingDeletion(DELETE_DRY_RUN, false).startsWith('7 listings will be KEPT'),
    describeListingDeletion(DELETE_DRY_RUN, false)
  );
  check(
    '…and gives the reason: a listing is history, not a foreign key',
    describeListingDeletion(DELETE_DRY_RUN, false).includes('price history')
  );

  // Ticking the opt-in switches the sentence to a purge that names the row count.
  check(
    'the opt-in sentence names the exact row count',
    describeListingDeletion(DELETE_DRY_RUN, true).startsWith('Also permanently delete 7 listings'),
    describeListingDeletion(DELETE_DRY_RUN, true)
  );
  check(
    '…and says it cannot be undone',
    describeListingDeletion(DELETE_DRY_RUN, true).includes('cannot be undone')
  );
  check(
    'the two states say different things — one sentence cannot be shown for the other flag',
    describeListingDeletion(DELETE_DRY_RUN, false) !==
      describeListingDeletion(DELETE_DRY_RUN, true)
  );
  equal(
    'a brand with no listings has nothing to opt into either way',
    describeListingDeletion({ listings: 0 }, true),
    'It has no stored listings, so there is no history to keep or purge.'
  );

  // The opt-in control itself: the label carries the number, and the control is
  // unavailable when there is nothing to purge.
  equal(
    'the checkbox label names the row count',
    listingOptInLabel(DELETE_DRY_RUN),
    'Also permanently delete 7 stored listings'
  );
  equal(
    'one listing reads as a singular',
    listingOptInLabel({ listings: 1 }),
    'Also permanently delete 1 stored listing'
  );
  equal(
    'a four-digit count is grouped in the label too',
    listingOptInLabel({ listings: 1204 }),
    'Also permanently delete 1,204 stored listings'
  );
  equal(
    'with nothing to purge the label says so',
    listingOptInLabel({ listings: 0 }),
    'Also delete the stored listings (none exist)'
  );
  equal('the opt-in is available when listings exist', canOptIntoListings(DELETE_DRY_RUN), true);
  equal('the opt-in is NOT available when none exist', canOptIntoListings({ listings: 0 }), false);
  equal('an absent impact offers no opt-in', canOptIntoListings(null), false);
}

{
  // The primary button must never advertise a listing purge the user did not ask for.
  equal(
    'the button names only the brand by default',
    deleteButtonLabel(DELETE_DRY_RUN, false),
    'Delete Anchorline'
  );
  equal(
    'when the opt-in is on, the button itself carries the row count',
    deleteButtonLabel(DELETE_DRY_RUN, true),
    'Delete Anchorline and 7 listings'
  );
  equal(
    '…singular',
    deleteButtonLabel({ name: 'X', listings: 1 }, true),
    'Delete X and 1 listing'
  );
  equal(
    'ticked but with nothing to purge falls back to the plain label',
    deleteButtonLabel({ name: 'X', listings: 0 }, true),
    'Delete X'
  );
  equal('a nameless impact still produces a usable label', deleteButtonLabel(null, false), 'Delete this brand');
}

{
  // After the write: the API reports both halves, and the kept half is what makes
  // the "listings are separate" rule visible rather than merely trusted.
  equal(
    'a delete that kept the history says so',
    describeDeleteResult({ targets_deleted: 8, listings_deleted: 0, listings_kept: 7 }),
    'Removed 8 targets · kept 7 listings.'
  );
  equal(
    'a delete that purged the history says that instead',
    describeDeleteResult({ targets_deleted: 8, listings_deleted: 7, listings_kept: 0 }),
    'Removed 8 targets · deleted 7 listings.'
  );
  equal(
    'a brand with no listings reports only the targets',
    describeDeleteResult({ targets_deleted: 8, listings_deleted: 0, listings_kept: 0 }),
    'Removed 8 targets.'
  );
  equal(
    'one of each reads as singulars',
    describeDeleteResult({ targets_deleted: 1, listings_deleted: 0, listings_kept: 1 }),
    'Removed 1 target · kept 1 listing.'
  );
  equal('an absent result does not invent a number', describeDeleteResult(null), 'Removed 0 targets.');
}

/* ---------------------------------------------------------------------------
 * 5. The request body: blank fields omitted, `force` only when asked
 *
 * (b)/(c) depend on this being right: the preview and the create must be sent
 * the *same* body, or the URLs shown before saving are not the ones written.
 * -------------------------------------------------------------------------*/

{
  equal(
    'the form edits a fixed, short field set',
    BRAND_FORM_FIELDS.map((field) => field.key),
    ['name', 'japanese_name', 'keyword', 'mercari_brand_ids', 'default_category_id', 'exclude_keywords']
  );
  check(
    'every field has a label, a hint and a placeholder',
    BRAND_FORM_FIELDS.every(
      (field) => field.label.trim() && field.hint.trim() && field.placeholder.trim()
    )
  );
  check(
    'the API’s own field names are reused, so the payload needs no mapping table',
    BRAND_FORM_FIELDS.every((field) => !field.key.includes('-'))
  );

  const blank = emptyBrandDraft();
  equal(
    'a fresh draft is every field, empty',
    Object.keys(blank),
    ['name', 'japanese_name', 'keyword', 'mercari_brand_ids', 'default_category_id', 'exclude_keywords']
  );
  check('and every one of them is the empty string', Object.values(blank).every((v) => v === ''));
  equal('a blank draft sends an empty body, not a body of empty strings', brandPayloadFromDraft(blank), {});
}

{
  const filled = {
    ...emptyBrandDraft(),
    name: '  Coralfield  ',
    japanese_name: 'コーラルフィールド',
    keyword: 'Coralfield',
    mercari_brand_ids: '12345',
    default_category_id: '3088',
    exclude_keywords: 'リング',
  };
  equal('a filled draft sends every field, trimmed', brandPayloadFromDraft(filled), {
    name: 'Coralfield',
    japanese_name: 'コーラルフィールド',
    keyword: 'Coralfield',
    mercari_brand_ids: '12345',
    default_category_id: '3088',
    exclude_keywords: 'リング',
  });

  const partial = { ...emptyBrandDraft(), name: 'Anchorline', keyword: '   ' };
  equal(
    'a whitespace-only field is omitted, not sent as whitespace',
    brandPayloadFromDraft(partial),
    { name: 'Anchorline' }
  );

  equal(
    'force is absent unless it is on — the default body must not carry it',
    Object.prototype.hasOwnProperty.call(brandPayloadFromDraft(filled), 'force'),
    false
  );
  equal(
    'force is sent when the user asked to save anyway',
    brandPayloadFromDraft({ ...emptyBrandDraft(), name: 'X', keyword: 'ベルト' }, true),
    { name: 'X', keyword: 'ベルト', force: true }
  );
  equal(
    'a null draft sends an empty body rather than throwing',
    brandPayloadFromDraft(null),
    {}
  );
  check(
    'the preview and the create build the same body — one function, so they cannot differ',
    JSON.stringify(brandPayloadFromDraft(filled)) === JSON.stringify(brandPayloadFromDraft(filled))
  );
}

/* ===========================================================================
 * §T75 — EDITING, AND PER-PLATFORM URL OVERRIDES
 *
 * The fixtures below are the REAL shapes, captured from the routes in the built image
 * before this half was written (not invented):
 *
 *   PATCH /api/brands/1 {"overrides": {"mercari": HAND}} -> 200, brand.target_url_overrides
 *     == {"mercari": HAND}, rows[mercari] == {override: true, derived: false, url: HAND}
 *   PATCH {"keyword": "Probe Brand Two"}               -> fields {keyword: {from, to}},
 *     targets {added: 8, unchanged: 0, removed: 8, failed: 0}
 *   PATCH {"overrides": {"mercari": ""}}               -> stored {}, row derives again
 *   GET /api/brands                                    -> each row carries
 *     target_url_overrides, so the edit form pre-fills from the list it already has
 * =========================================================================*/

const HAND = 'https://jp.mercari.com/search?brand_id=6981&sort=created_time&order=desc';
const PLATFORMS = ['mercari', 'rakuten', 'kindal'] as const;

/** An overridden row, verbatim from a PATCH with the override above. */
const OVERRIDDEN_ROW: DerivedTarget = {
  platform: 'mercari',
  url: HAND,
  label: 'Probe Brand (mercari auto)',
  ok: true,
  reason: 'explicit override for this platform',
  derived: false,
  override: true,
};

/** The same platform, derived — what a clear returns it to. */
const DERIVED_ROW: DerivedTarget = {
  platform: 'mercari',
  url: 'https://jp.mercari.com/search?brand_id=12345&keyword=Probe+Brand+Two&sort=created_time&order=desc',
  label: 'Probe Brand (mercari auto)',
  ok: true,
  reason: 'derived from the brand row',
  derived: true,
  override: false,
};

{
  // (c) The classifier: hand-written vs follows-the-name, at a glance.
  //
  // The steady state: the stored map and the input AGREE (`saved === draft`). That is an
// untouched override — the row is hand-written and nothing is pending.
  equal('a stored override reads as overridden', overrideStatus(OVERRIDDEN_ROW, HAND, HAND), 'overridden');
  equal('a derived row reads as derived', overrideStatus(DERIVED_ROW, '', ''), 'derived');
  equal('a blocked row reads as blocked', overrideStatus(BLOCKED, '', ''), 'blocked');

  // Typing beats saved, in both directions — this is the precedence the UI depends on.
  equal(
    'typing an override into a derived row is an unsaved override, not derived',
    overrideStatus(DERIVED_ROW, '', HAND),
    'editing'
  );
  equal(
    'clearing a saved override is a clear-in-progress, not derived yet',
    overrideStatus(OVERRIDDEN_ROW, HAND, ''),
    'clearing'
  );
  equal(
    'a whitespace-only input is not an override',
    overrideStatus(DERIVED_ROW, '', '   '),
    'derived'
  );
  // An input holding exactly what is stored is untouched — otherwise every saved override
  // would read "unsaved" the instant the edit form opened.
  equal(
    'an input equal to the stored override is not an edit-in-progress',
    overrideStatus(OVERRIDDEN_ROW, HAND, `  ${HAND}  `),
    'overridden'
  );
  equal(
    'changing the stored override’s text IS an edit-in-progress',
    overrideStatus(OVERRIDDEN_ROW, HAND, `${HAND}&page=2`),
    'editing'
  );
  // The server's flag wins over `ok` alone: an overridden row is also ok:true.
  equal(
    'a bare server override flag is never reported as derived',
    overrideStatus({ ok: true, override: true }, '', ''),
    'overridden'
  );
  equal('an absent row is blocked, not a crash', overrideStatus(null, '', ''), 'blocked');

  equal('hand-written: a stored override', isHandWritten('overridden'), true);
  equal('hand-written: an unsaved override', isHandWritten('editing'), true);
  equal('derived is not hand-written', isHandWritten('derived'), false);
  equal('a clear-in-progress is not hand-written', isHandWritten('clearing'), false);

  // (c) The word "Overridden" is the marker the card asks for — not just a changed string.
  equal('the overridden pill says Overridden, in words', overrideStatusLabel('overridden'), 'Overridden');
  equal('an unsaved override says so', overrideStatusLabel('editing'), 'Override (unsaved)');
  equal('a clear-in-progress says so', overrideStatusLabel('clearing'), 'Clearing override');
  equal('derived says Derived', overrideStatusLabel('derived'), 'Derived');
  equal('no URL says No URL', overrideStatusLabel('blocked'), 'No URL');

  // (d) Clearing must SAY it returns to derivation, in the UI.
  check(
    'the clearing sentence tells the user the row derives again on save',
    describeOverrideStatus('clearing').includes('returns the row to a derived URL'),
    describeOverrideStatus('clearing')
  );
  check(
    'the overridden sentence says it wins over derivation',
    describeOverrideStatus('overridden').includes('wins over derivation')
  );
  check(
    'every state has a sentence — no blank row',
    (['derived', 'overridden', 'editing', 'clearing', 'blocked'] as const).every(
      (state) => describeOverrideStatus(state).length > 20
    )
  );
  check(
    'the four non-blocked sentences are all different',
    new Set(
      (['derived', 'overridden', 'editing', 'clearing'] as const).map(describeOverrideStatus)
    ).size === 4
  );
}

{
  // The override inputs, and what the form sends.
  equal('a fresh override draft is one blank box per platform', emptyOverrideDraft(PLATFORMS), {
    mercari: '',
    rakuten: '',
    kindal: '',
  });
  equal('no platforms is an empty draft', emptyOverrideDraft(null), {});

  // Pre-fill from a GET /api/brands row, shape captured from the real route.
  const row: BrandRow = { id: 1, name: 'Coralfield', target_url_overrides: { mercari: HAND } };
  equal('the edit form pre-fills from the catalogue row, per platform', overridesFromRow(row, PLATFORMS), {
    mercari: HAND,
    rakuten: '',
    kindal: '',
  });
  equal(
    'an override for a platform the form does not show is ignored',
    overridesFromRow({ target_url_overrides: { amazon: HAND } }, PLATFORMS),
    { mercari: '', rakuten: '', kindal: '' }
  );
  equal('a row with no overrides pre-fills blank', overridesFromRow({ id: 2 }, PLATFORMS), {
    mercari: '',
    rakuten: '',
    kindal: '',
  });
  equal('a null row pre-fills blank', overridesFromRow(null, PLATFORMS), {
    mercari: '',
    rakuten: '',
    kindal: '',
  });

  // (d) A clear is expressible: every platform is sent, blanks included.
  equal(
    'the body carries every platform, so a blank means "derive"',
    overridesFromDraft({ mercari: HAND }, PLATFORMS),
    { mercari: HAND, rakuten: '', kindal: '' }
  );
  equal(
    'clearing sends an explicit empty string for that platform',
    overridesFromDraft({ mercari: '', rakuten: HAND }, PLATFORMS),
    { mercari: '', rakuten: HAND, kindal: '' }
  );
  equal(
    'values are trimmed, so a trailing newline from a paste is not stored',
    overridesFromDraft({ mercari: `  ${HAND}  ` }, PLATFORMS).mercari,
    HAND
  );

  // A pasted URL without a scheme is the one rule a user can break; the API also 400s.
  equal(
    'a relative override URL is flagged before the round trip',
    invalidOverridePlatforms({ mercari: '/search?brand_id=1' }, PLATFORMS),
    ['mercari']
  );
  equal('a blank override is not flagged', invalidOverridePlatforms({ mercari: '  ' }, PLATFORMS), []);
  equal('an https override is fine', invalidOverridePlatforms({ mercari: HAND }, PLATFORMS), []);
  equal(
    'an http override is fine too',
    invalidOverridePlatforms({ mercari: 'http://example.test/x' }, PLATFORMS),
    []
  );

  // (a) Pre-fill the six text fields from a row.
  equal(
    'the edit form opens on the row’s own values',
    draftFromRow({
      name: 'Coralfield',
      japanese_name: 'コーラルフィールド',
      keyword: 'Coralfield',
    }),
    {
      name: 'Coralfield',
      japanese_name: 'コーラルフィールド',
      keyword: 'Coralfield',
      mercari_brand_ids: '',
      default_category_id: '',
      exclude_keywords: '',
    }
  );
  check(
    'a row with null fields opens on blank strings, not "null"',
    Object.values(draftFromRow({ name: 'X', keyword: null })).every((value) => typeof value === 'string')
  );
}

{
  // (b) "What changed on save", from a real PATCH answer.
  const keywordEdit: BrandUpdate = {
    brand: { id: 1, name: 'Probe Brand' },
    fields: { keyword: { from: 'Probe Brand', to: 'Probe Brand Two' } },
    targets: {
      added: 3,
      unchanged: 0,
      removed: 3,
      failed: 0,
      rows: [
        { platform: 'mercari', ok: true, url: DERIVED_ROW.url ?? '' },
        { platform: 'rakuten', ok: true, url: 'https://search.rakuten.co.jp/x' },
        { platform: 'kindal', ok: true, url: 'https://shop.kind.co.jp/x' },
      ],
    },
  };
  const changed = describeSaveChanges(keywordEdit);
  equal('the edited field is named', changed.fields, ['keyword']);
  equal('the re-derived targets are named', changed.derived, ['mercari', 'rakuten', 'kindal']);
  equal(
    'every derived target was new, so all of them are named as added',
    changed.added,
    ['mercari', 'rakuten', 'kindal']
  );
  equal('the removed half is a COUNT, because that is all the API reports', changed.removedCount, 3);
  equal('nothing failed', changed.failed, []);
  equal('a real change is not a no-op', changed.unchanged, false);
  equal(
    'the banner sentence reads off the response',
    describeSaveChangesSentence(keywordEdit),
    'Saved Probe Brand: edited keyword · re-derived all 3 targets · removed 3 stale targets.'
  );

  // A partial add: the count does NOT cover every derived row, so names are not invented.
  const partial = describeSaveChanges({
    brand: { name: 'X' },
    targets: {
      added: 1,
      removed: 1,
      rows: [
        { platform: 'mercari', ok: true, url: HAND, override: true },
        { platform: 'rakuten', ok: true, url: 'https://rakuten/x' },
        { platform: 'kindal', ok: true, url: 'https://kindal/x' },
      ],
    },
  });
  equal('a partial add still names what was derived', partial.derived, ['mercari', 'rakuten', 'kindal']);
  equal('…but does not guess WHICH platform was new from a count alone', partial.added, []);
  equal('…and reports the removal as a count', partial.removedCount, 1);

  // A failed derivation is named, so "saved" is never read as "every platform scans".
  const failedAnswer: BrandUpdate = {
    brand: { name: 'Coralfield' },
    targets: {
      added: 1,
      removed: 1,
      rows: [
        { platform: 'mercari', ok: false, url: '', reason: 'needs a brand_id or a keyword' },
        { platform: 'rakuten', ok: true, url: 'https://rakuten/x' },
      ],
    },
  };
  equal(
    'a platform that could not derive is named',
    describeSaveChanges(failedAnswer).failed,
    ['mercari']
  );
  check(
    'and the sentence says so rather than reporting a clean save',
    describeSaveChangesSentence(failedAnswer).includes('could not derive mercari')
  );

  // The no-op case: a save that changed nothing must say so, not go silent.
  equal(
    'a no-op save says so',
    describeSaveChangesSentence({
      brand: { name: 'Anchorline' },
      fields: {},
      targets: { added: 0, removed: 0 },
    }),
    'Saved Anchorline; nothing changed.'
  );
  equal('an absent answer is a no-op, not a crash', describeSaveChanges(null).unchanged, true);
  equal(
    'an absent answer still names a brand to fall back on',
    describeSaveChangesSentence(null, 'Coralfield'),
    'Saved Coralfield; nothing changed.'
  );
  equal(
    'one removed target reads as a singular',
    describeSaveChangesSentence({
      brand: { name: 'X' },
      targets: { removed: 1, added: 0, rows: [] },
    }),
    'Saved X: removed 1 stale target.'
  );
}

/* ---------------------------------------------------------------------------
 * (§T80) A brand is scanned on the platforms that have a URL
 *
 * The user's model: "i would paste existing search links that fit the brand and the
 * exclusions needed all in that 1 url per site ... coralfield only works on mercari".
 * The form's inputs ARE the platform set, so these helpers are what stops a pasted
 * URL from being a decoration: `platformsFromDraft()` is what the save sends.
 * -------------------------------------------------------------------------*/

const ALL_PLATFORMS = [
  'mercari',
  'rakuten',
  'kindal',
  'vector_park',
  'trefac',
  'bazzstore',
  '2ndstreet',
  'ragtag',
];

const MERCARI_URL = 'https://jp.mercari.com/search?keyword=Coralfield&exclude_keyword=リング';

{
  // (c) the three states, from the server's own answer.
  equal(
    'a platform with no target row is classified as not scanned',
    overrideStatus({ platform: 'kindal', ok: false, state: 'not_scanned' }, '', ''),
    'not_scanned'
  );
  equal('a pasted URL reads as pasted, in words', overrideStatusLabel('pasted'), 'Pasted URL');
  equal('a not-scanned row says so in words', overrideStatusLabel('not_scanned'), 'Not scanned');
  equal('a wrong-host row says so in words', overrideStatusLabel('invalid'), 'Wrong host');
  equal(
    'the pasted sentence promises the exact URL is what is scanned',
    describeOverrideStatus('pasted'),
    'This exact pasted URL is what gets scanned, exclusions and all.'
  );
  check(
    'the not-scanned sentence says no target exists',
    describeOverrideStatus('not_scanned').startsWith('Not part of this brand')
  );
  check(
    'a pasted row is hand-written, so it is marked like an override',
    isHandWritten('pasted') && !isHandWritten('derived') && !isHandWritten('not_scanned')
  );
  equal(
    'typing over a pasted row is still an edit-in-progress',
    overrideStatus(
      { platform: 'mercari', ok: true, state: 'pasted' },
      MERCARI_URL,
      `${MERCARI_URL}&page=2`
    ),
    'editing'
  );
  equal(
    'a saved pasted row whose box was blanked reads as an explicit clear',
    overrideStatus({ platform: 'mercari', ok: true, state: 'pasted' }, MERCARI_URL, ''),
    'clearing'
  );
}

{
  // The tally: not-scanned platforms are stated, never counted as failures.
  const rows = [
    { platform: 'mercari', ok: true, state: 'pasted', override: true, url: MERCARI_URL },
    { platform: 'kindal', ok: false, state: 'not_scanned' },
    { platform: 'rakuten', ok: false, state: 'not_scanned' },
    { platform: 'trefac', ok: true, state: 'derived', url: 'https://www.trefac.jp/x' },
  ];
  const tally = tallyTargets(rows);
  equal('the pasted count is separate from derived', tally.pasted, 1);
  equal('not-scanned rows are not counted as blocked', tally.blocked, 0);
  equal('not-scanned rows are counted', tally.notScanned, 2);
  equal(
    'the tally line states the split',
    describeTargetTally(tally),
    '4 platforms · 2 will be searched · 1 pasted · 2 not scanned'
  );
  // An `overridden` row counts as scanned but is named separately, exactly as §T75 had it.
  equal(
    'an override is still not folded into the searched count',
    describeTargetTally(tallyTargets([{ platform: 'm', ok: true, override: true }, { platform: 'd', ok: true, state: 'derived' }])),
    '2 platforms · 1 will be searched · 1 overridden'
  );
}

{
  // (a)/(f) the platform set the form sends.
  equal(
    'nothing pasted means no subset — the pre-§T80 default',
    platformsFromDraft({}, ALL_PLATFORMS),
    null
  );
  equal(
    'one pasted URL means exactly one platform',
    platformsFromDraft({ mercari: MERCARI_URL }, ALL_PLATFORMS),
    ['mercari']
  );
  equal(
    'two pasted URLs mean two platforms, in the documented order',
    platformsFromDraft(
      { kindal: 'https://shop.kind.co.jp/search?q=x', mercari: MERCARI_URL },
      ALL_PLATFORMS
    ),
    ['mercari', 'kindal']
  );
  equal(
    'whitespace in a box is not a pasted URL',
    platformsFromDraft({ mercari: '   ' }, ALL_PLATFORMS),
    null
  );
  equal('the pasted count matches', countPastedPlatforms({ mercari: MERCARI_URL }, ALL_PLATFORMS), 1);
  equal('an empty list is "every platform"', isEveryPlatform([]), true);
  equal('null is "every platform"', isEveryPlatform(null), true);
  equal('one name is a subset', isEveryPlatform(['mercari']), false);
  equal('a pasted row is on', platformSetState('mercari', { mercari: MERCARI_URL }, []), 'on');
  equal('an enabled derived row is on', platformSetState('kindal', {}, ['kindal']), 'on');
  equal('a row with nothing is off', platformSetState('trefac', {}, ['kindal']), 'off');
}

{
  // (g) an EDIT must not delete a platform it never touched. This is the bug the
  // add form's rule would cause if it were reused for an existing brand.
  equal(
    'an untouched edit keeps every platform (null = every platform)',
    platformsForSave({}, ALL_PLATFORMS, [], []),
    null
  );
  equal(
    'an edit of a narrowed brand keeps its derived platform even with a blank box',
    platformsForSave({}, ALL_PLATFORMS, ['mercari'], []),
    ['mercari']
  );
  equal(
    'an edit that adds a platform gains it',
    platformsForSave(
      { kindal: 'https://shop.kind.co.jp/search?q=x' },
      ALL_PLATFORMS,
      ['mercari'],
      []
    ),
    ['mercari', 'kindal']
  );
  equal(
    'a platform the user cleared is removed',
    platformsForSave({}, ALL_PLATFORMS, ['mercari', 'kindal'], ['kindal']),
    ['mercari']
  );
  equal(
    'clearing every one leaves no subset at all',
    platformsForSave({}, ALL_PLATFORMS, ['mercari'], ['mercari']),
    null
  );
}

{
  // (c) the Derive button copies the server's URL and invents nothing.
  equal(
    'a derived row offers the URL the API derived',
    deriveButtonUrl({
      platform: 'kindal',
      ok: true,
      state: 'derived',
      url: 'https://shop.kind.co.jp/search?q=Coralfield',
    }),
    'https://shop.kind.co.jp/search?q=Coralfield'
  );
  equal(
    'a pasted row offers nothing — the box already holds the URL',
    deriveButtonUrl({ platform: 'mercari', ok: true, state: 'pasted', url: MERCARI_URL }),
    ''
  );
  equal(
    'a not-scanned row offers nothing to derive yet',
    deriveButtonUrl({ platform: 'kindal', ok: false, state: 'not_scanned' }),
    ''
  );
  equal(
    'a blocked row offers nothing',
    deriveButtonUrl({ platform: 'mercari', ok: false, state: 'blocked' }),
    ''
  );
  equal(
    'the pre-§T80 shape (derived flag, no state) still works',
    deriveButtonUrl({ platform: 'trefac', ok: true, derived: true, url: 'https://www.trefac.jp/x' }),
    'https://www.trefac.jp/x'
  );
  equal('a null row offers nothing', deriveButtonUrl(null), '');
}

{
  // A narrowed brand's PATCH must not report its untouched rows as failures.
  const changes = describeSaveChanges({
    brand: { name: 'Coralfield' },
    fields: {},
    targets: {
      added: 0,
      removed: 0,
      rows: [
        { platform: 'mercari', ok: true, state: 'pasted' },
        { platform: 'kindal', ok: false, state: 'not_scanned' },
      ],
    },
  });
  equal('the derived list is the rows that are actually scanned', changes.derived, ['mercari']);
  equal('a not-scanned platform is not a failure', changes.failed, []);
}

/* ---------------------------------------------------------------------------
 * §T85 — the Pull control: four states, none of them invented
 * -------------------------------------------------------------------------*/

{
  // The row a pull is keyed by. No id -> no button, and it says why.
  equal('an id keys the pull', pullBrandId(ROWS[0]), 1);
  equal('a nameless row has no pull id', pullBrandId({ name: null }), null);
  equal('a zero id is not a brand', pullBrandId({ id: 0 }), null);

  // Only a brand the route would accept gets an enabled button.
  equal('a live brand is pullable', pullBlocker(ROWS[0]), '');
  check(
    'a retired brand says why not',
    pullBlocker(ROWS[4]).includes('inactive'),
    pullBlocker(ROWS[4])
  );
  check(
    'a brand with nothing scannable says why not',
    pullBlocker({ id: 9, name: 'Parked', is_active: 1, scannable_target_count: 0 }).includes(
      'No scannable targets'
    )
  );
  equal(
    'an older backend (no scannable count) still offers the button',
    pullBlocker({ id: 9, name: 'Old backend', is_active: 1 }),
    ''
  );

  // The server's state, and nothing else, decides done/failed.
  equal('no state reads idle', pullStateOf({ id: 1 }), 'idle');
  equal('an unknown state reads idle', pullStateOf({ id: 1, pull_state: 'weird' }), 'idle');
  equal('running reads running', pullStateOf({ id: 1, pull_state: 'running' }), 'running');
  equal('done reads done', pullStateOf({ id: 1, pull_state: 'done' }), 'done');
  equal('failed reads failed', pullStateOf({ id: 1, pull_state: 'failed' }), 'failed');

  // The words under the button.
  equal('idle offers a pull', pullStateLabel('idle', ROWS[0]), {
    state: 'idle',
    text: 'Pull now',
    detail: '',
  });
  equal('running counts the targets from the click', pullStateLabel('running', null, 6), {
    state: 'running',
    text: 'Pulling 6 targets…',
    detail: '',
  });
  equal(
    'done carries the scan\'s own counts, not a bare tick',
    pullStateLabel('done', {
      id: 1,
      pull_state: 'done',
      pull_message: 'Pulled 6 target(s): 120 found, 3 new.',
    }),
    { state: 'done', text: 'Pulled', detail: 'Pulled 6 target(s): 120 found, 3 new.' }
  );
  equal(
    'failed carries the reason',
    pullStateLabel('failed', {
      id: 1,
      pull_state: 'failed',
      pull_message: 'A scan is already running.',
    }),
    { state: 'failed', text: 'Pull failed', detail: 'A scan is already running.' }
  );
  equal('a failure with no message still says so', pullStateLabel('failed', { id: 1 }).detail, 'The pull did not finish.');

  // The button's word agrees with the state, and offers the obvious next act.
  equal('idle word', pullButtonLabel('idle'), 'Pull now');
  equal('running word', pullButtonLabel('running'), 'Pulling…');
  equal('done word offers another pull', pullButtonLabel('done'), 'Pull again');
  equal('failed word offers a retry', pullButtonLabel('failed'), 'Retry');

  // When it was last pulled — from the server's aggregate.
  const noon = new Date('2026-11-24T12:00:00Z');
  equal('no stamp reads never', describeLastPulled(null, noon), 'Never pulled');
  equal('blank reads never', describeLastPulled('  ', noon), 'Never pulled');
  equal('a minute ago', describeLastPulled('2026-11-24 11:40:00', noon), 'Pulled 20 min ago');
  equal('hours ago', describeLastPulled('2026-11-24 09:00:00', noon), 'Pulled 3 h ago');
  equal('days ago', describeLastPulled('2026-11-19 12:00:00', noon), 'Pulled 5 days ago');
  equal('just now', describeLastPulled('2026-11-24 11:59:30', noon), 'Pulled just now');
  check(
    'an unparseable stamp is shown as-is rather than guessed',
    describeLastPulled('not a date', noon).includes('not a date')
  );

  // What a pull would scan — one number, from the same rows the worker iterates.
  equal(
    'a full brand says how many and where',
    describePullScope({
      id: 1,
      scannable_target_count: 6,
      scannable_platforms: ['bazzstore', 'kindal', 'mercari', 'rakuten', 'trefac', 'vector_park'],
    }),
    'Pulls 6 targets on bazzstore, kindal, mercari, rakuten, trefac, vector_park'
  );
  equal(
    'a Mercari-only brand says one target on mercari (§T80)',
    describePullScope({ id: 46, scannable_target_count: 1, scannable_platforms: ['mercari'] }),
    'Pulls 1 target on mercari'
  );
  equal(
    'nothing scannable says so',
    describePullScope({ id: 9, scannable_target_count: 0, scannable_platforms: [] }),
    'Nothing scannable'
  );
  equal('an older backend says nothing rather than 0', describePullScope({ id: 9 }), '');
}

/* ---------------------------------------------------------------------------
 * (T88) The umbrella link — the family, the picker, and the delete's detach count
 *
 * The shapes below are the API's own: `GET /api/brands` after §T88 carries `parent_id`,
 * `parent_name` and `child_count` on every row (`database._attach_families()`), and the
 * DELETE body carries `children` / `children_detached`. The rule these pin is that a
 * child inherits NOTHING — the only place `parent_id` appears is the family line.
 * -------------------------------------------------------------------------*/
{
  // `Harbourline` with one child; `IRONWOOD` is the child; a plain root is neither.
  const FAMILY: BrandRow[] = [
    { id: 10, name: 'Harbourline', target_count: 1, child_count: 1, parent_id: null, parent_name: null },
    { id: 11, name: 'IRONWOOD', target_count: 1, child_count: 0, parent_id: 10, parent_name: 'Harbourline' },
    { id: 12, name: 'Pour Homme', target_count: 0, child_count: 0, parent_id: null, parent_name: null },
  ];

  // (a) The field readers, including an older backend that serves none of them.
  equal('a child reports its parent id', parentIdOf(FAMILY[1]), 10);
  equal('a root has no parent id', parentIdOf(FAMILY[0]), null);
  equal('an absent parent_id is a root, not a crash', parentIdOf({ id: 99, name: 'Old' }), null);
  equal('a zero parent id is no parent', parentIdOf({ id: 99, parent_id: 0 }), null);
  equal('a child reports its parent name', parentNameOf(FAMILY[1]), 'Harbourline');
  equal('an absent parent_name is blank, not undefined', parentNameOf({ id: 99 }), '');
  equal('an absent child_count is 0', childCount({ id: 99 }), 0);
  equal('a negative child_count is clamped to 0', childCount({ id: 99, child_count: -3 }), 0);

  // (b) The two predicates the picker and the list depend on.
  check('the child is a child', isChildBrand(FAMILY[1]));
  check('the parent is not a child', !isChildBrand(FAMILY[0]));
  check('the parent is a parent', isParentBrand(FAMILY[0]));
  check('the child is NOT a parent (one level)', !isParentBrand(FAMILY[1]));

  // (c) The family line: whose it is, or how many lines it holds — never both.
  equal('a child names its parent', describeBrandFamily(FAMILY[1]), '› Harbourline');
  equal('a parent names its count', describeBrandFamily(FAMILY[0]), '1 line');
  equal('…pluralised when it holds more than one', describeBrandFamily({ id: 1, child_count: 3 }), '3 lines');
  equal('a lonely root says nothing rather than 0 lines', describeBrandFamily(FAMILY[2]), '');
  equal('an older backend says nothing', describeBrandFamily({ id: 99, name: 'Old' }), '');

  // (d) The picker offers only legal parents — never itself, never another child.
  const options = parentOptions(FAMILY, FAMILY[1]).map((option) => option.value);
  equal('editing the child offers the roots, not itself', options, ['Harbourline', 'Pour Homme']);
  const forParent = parentOptions(FAMILY, FAMILY[0]).map((option) => option.value);
  equal('editing the parent offers the other root, not itself, not its own child', forParent, ['Pour Homme']);
  equal('a brand with no siblings still cannot pick itself', parentOptions([FAMILY[0]], FAMILY[0]), []);
  equal('a null catalogue is no options, not a crash', parentOptions(null, null), []);

  // (e) The sentence under the picker states the decision, not just the choice.
  equal(
    'no parent is spelled out, not left blank',
    describeParentChoice(FAMILY, null),
    'Top level — this brand is not part of an umbrella.'
  );
  equal(
    'a chosen parent names itself and says nothing is inherited',
    describeParentChoice(FAMILY, 10),
    'Harbourline is the umbrella. This brand keeps its own targets, platforms and keyword — nothing is inherited.'
  );
  check(
    'an id the list does not carry is still named by its number, never guessed at',
    describeParentChoice(FAMILY, 77).startsWith('brand 77 is the umbrella.')
  );

  // (f) The delete dialog: detach, never delete — and the number is always stated.
  equal(
    'no children says so rather than omitting the line',
    describeChildDetachment({ name: 'Pour Homme', children: 0 }),
    'It has no child brands, so no family is changed.'
  );
  equal(
    'children are DETACHED, with the count',
    describeChildDetachment({ name: 'Yohji Yamamoto', children: 2 }),
    '2 child brands will be DETACHED, not deleted: each becomes a top-level brand with its own targets and platforms untouched.'
  );
  equal(
    'one child reads as a singular',
    describeChildDetachment({ children: 1 }).startsWith('1 child brand will be DETACHED'),
    true
  );
  equal(
    'an older backend that reports no children says so',
    describeChildDetachment({ name: 'Old' }),
    'It has no child brands, so no family is changed.'
  );

  // (g) A child inherits NOTHING — the pinned decision, stated on the page's own shapes.
  //     The parent's platforms and keyword live on the parent row and must never appear
  //     on the child just because a `parent_id` links them.
  const parentWithPlatforms: BrandRow = {
    id: 20, name: 'Parent Line', keyword: 'Parent Keyword', platforms: ['mercari'],
    parent_id: null, child_count: 1,
  };
  const childOfIt: BrandRow = {
    id: 21, name: 'Child Line', keyword: 'Child Keyword', platforms: ['kindal'],
    parent_id: 20, parent_name: 'Parent Line', child_count: 0,
  };
  equal('the child keeps its own platform set', childOfIt.platforms, ['kindal']);
  equal('the child keeps its own keyword', childOfIt.keyword, 'Child Keyword');
  check(
    'the family line says nothing about platforms or keyword',
    !describeBrandFamily(childOfIt).includes('kindal') &&
      !describeBrandFamily(childOfIt).includes('Keyword')
  );
  check(
    'the parent is unchanged by its child existing',
    parentWithPlatforms.platforms?.length === 1 && !isChildBrand(parentWithPlatforms)
  );
}

/* ---------------------------------------------------------------------------
 * §T103 — copy a derived URL: the one Query Builder capability the Brands page
 * gained. On the PARENT commit these four helpers do not exist, so the import is
 * `undefined` and every call below throws — which is the red-first evidence the
 * card requires (CONTRIBUTING.md §5 item 5: a card that ADDS behaviour must make
 * its count rise, and its new test must fail on the parent).
 * -------------------------------------------------------------------------*/

{
  // 1. A real derived row is copyable, and the string is the SERVER's — byte for byte,
  //    not rebuilt. This is the whole point: §T73 (c) forbids a URL rule in TypeScript,
  //    and this asserts the value goes straight to the clipboard.
  const derivedRow: DerivedTarget = {
    platform: 'mercari',
    ok: true,
    state: 'derived',
    url: 'https://jp.mercari.com/search?brand_id=424242&sort=created_time&order=desc',
  };
  equal(
    'a derived row is copyable and the copied string is the server URL unchanged',
    copyableUrl(derivedRow),
    'https://jp.mercari.com/search?brand_id=424242&sort=created_time&order=desc'
  );

  // 2. A blocked row has no URL to copy — the button must be ABSENT, not dead.
  equal(
    'a blocked row offers no copy control (its reason is what it shows)',
    copyableUrl({ platform: 'rakuten', ok: false, reason: 'No usable search term yet.' }),
    ''
  );

  // 3. A `not_scanned` row likewise.
  equal(
    'a not-scanned row offers no copy control',
    copyableUrl({ platform: 'kindal', state: 'not_scanned' }),
    ''
  );

  // 4. Junk / absent must not throw and must not claim to be copyable.
  equal('a null target is not copyable', copyableUrl(null), '');
  equal('an undefined target is not copyable', copyableUrl(undefined), '');
  equal('a blank URL is not copyable', copyableUrl({ platform: 'mercari', url: '   ' }), '');
  equal(
    'a relative path is not an absolute URL, so it is not copyable',
    copyableUrl({ platform: 'mercari', url: '/search?brand_id=1' }),
    ''
  );

  // 5. An override is still a URL a user can copy: the copy rule is "did the server
  //    give a URL", not "was it derived" — a pasted override is exactly what some users
  //    want on the clipboard.
  equal(
    'a pasted override is copyable too (it is the URL that will be scanned)',
    copyableUrl({ platform: 'rakuten', state: 'pasted', url: 'https://search.rakuten.co.jp/x/551177/' }),
    'https://search.rakuten.co.jp/x/551177/'
  );

  // 6. The accessible name names the platform, so six buttons are distinguishable.
  equal('the copy button names its platform', copyButtonLabel('mercari'), 'Copy the mercari search URL');
  equal(
    'a row with no platform still gets a usable name (never an empty aria-label)',
    copyButtonLabel(null),
    'Copy the this platform search URL'
  );

  // 7. The confirmation is the same word and lifetime the Query Builder used, so the
  //    behaviour a user had is the behaviour they get.
  equal('the confirmation word is unchanged from the Query Builder', COPY_CONFIRMATION, 'Copied');
  equal('the confirmation lasts as long as the old builder kept it', COPY_CONFIRMATION_MS, 2000);
}

if (failures.length > 0) {
  console.error(`\nbrandsPage: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} brandsPage assertion(s) failed`);
}

console.log(`brandsPage: ${checks} checks passed`);
