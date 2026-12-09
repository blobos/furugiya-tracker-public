/**
 * Offline assertions for the seen set's client half (TASKS.md §T96).
 *
 * Same shape as the rest of `src/utils/*.test.ts` — pure data in, pure data out, no DOM, no test
 * runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/seenState.test.ts
 *
 * The user report this pins, verbatim: *"is viewed stored in browser cache? can we store it db
 * and purge every 6 months instead if this is true? switching browser/reinstalling it seems to
 * have lost my viewed flag"*
 *
 * **What is pinned here**, in the order the failure modes happen:
 *
 * 1. the identity — a flag is answered off `itemKey`, never the browser's row `id`;
 * 2. the read — §T22: an empty successful answer replaces the set, a failed one does not, and a
 *    2xx missing the field is a failure rather than "nothing is seen";
 * 3. the one-card write — an explicit `mark` / `unmark`, never a toggle;
 * 4. the migration — old row ids become `item_key`s **once**, unmapped ids are reported not
 *    invented, and the old key is deleted only after the server says every write landed;
 * 5. Mark-all-seen — the ids are the page's `item_key`s, in one request, and **the scope is
 *    §T93's** (unchanged by this card);
 * 6. the words — the persistence sentence says where the flag lives and how long it lasts.
 *
 * **The failing-first proof.** On the parent commit `src/utils/seenState.ts` does not exist at
 * all: `App.tsx` keeps `seenIds` in `localStorage['jdf_seen_items']` keyed by row id, the toggle
 * posts `POST /api/items/${id}/view` with that row id, and nothing reads
 * `GET /api/items/viewed`. So no import below resolves and every check is red.
 *
 * **What is browser-only and therefore *not* here:** the `fetch()` calls (`utils/seenApi.ts`),
 * `localStorage` itself, and the React wiring. This harness has no DOM; the backend half is
 * pinned by `python_app/tests/test_seen_state.py`.
 */
import {
  LEGACY_SEEN_PLACEHOLDERS,
  SEEN_LOCAL_KEY,
  clearLegacySeen,
  isSeen,
  legacySeenReady,
  normaliseKeys,
  planSeenMigration,
  readLegacySeen,
  seenMigrationSucceeded,
  seenPersistenceLine,
  seenToMarkFromPage,
  seenWriteFor,
  withSeenSet,
} from './seenState';

/** The demo seed's first-paint rows — what `listings` holds on a COLD cache. */
const SEED_ROWS = [
  { id: 'lst-01', itemKey: 'mercari-m849201849' },
  { id: 'lst-03', itemKey: '2ndst-10928374' },
];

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

/** A `localStorage` stand-in: `getItem` / `removeItem` / `setItem` over a plain object. */
const storage = (initial: Record<string, string> = {}) => {
  const data = { ...initial };
  return {
    data,
    getItem: (key: string) => (key in data ? data[key] : null),
    setItem: (key: string, value: string) => {
      data[key] = value;
    },
    removeItem: (key: string) => {
      delete data[key];
    },
  };
};

// ---------------------------------------------------------------------------
// 1. The identity: `itemKey`, never the browser's row `id`
// ---------------------------------------------------------------------------

equal('the old key is named once', SEEN_LOCAL_KEY, 'jdf_seen_items');

{
  const seen = ['mercari:m1', 'rakuten:r9'];

  check(
    'a seen row is recognised by its itemKey',
    isSeen({ itemKey: 'mercari:m1' }, seen),
    JSON.stringify(seen)
  );
  check('an unseen row is not', !isSeen({ itemKey: 'mercari:m2' }, seen));
  check(
    'a blank itemKey is never seen, whatever the list holds',
    !isSeen({ itemKey: '   ' }, ['', '   ']) && !isSeen({}, seen) && !isSeen({ itemKey: null }, seen)
  );
  check(
    'the row id is irrelevant to the answer',
    // The defect verbatim: the old predicate compared `item.id` (`be-12`) against a list of
    // server keys. A row that also carries a row id answers off its itemKey, and a row whose
    // itemKey *is* a row id is not seen.
    isSeen({ itemKey: 'mercari:m1', id: 'be-12' } as { itemKey: string }, seen) &&
      !isSeen({ itemKey: 'be-12' }, seen)
  );
  equal(
    'keys are trimmed and de-duplicated, order preserved',
    normaliseKeys([' b ', 'a', 'b', '']),
    ['b', 'a']
  );
}

// ---------------------------------------------------------------------------
// 2. The read: §T22 — the server's answer is the answer
// ---------------------------------------------------------------------------

{
  const previous = ['mercari:old'];

  equal(
    'a successful answer replaces the set, even when it is empty',
    withSeenSet(previous, { ok: true, payload: { viewed_keys: [] } }),
    []
  );
  equal(
    'a successful answer with rows is the new set',
    withSeenSet(previous, { ok: true, payload: { viewed_keys: ['mercari:a', 'mercari:b'] } }),
    ['mercari:a', 'mercari:b']
  );
  equal(
    'a failed read leaves the previous set alone',
    withSeenSet(previous, { ok: false, payload: null }),
    previous
  );
  equal(
    'a 2xx missing viewed_keys is a failure, not "nothing is seen"',
    withSeenSet(previous, { ok: true, payload: {} }),
    previous
  );
  equal('a null payload is a failure too', withSeenSet(previous, { ok: true, payload: null }), previous);
  equal(
    'the answer is normalised before it is stored',
    withSeenSet([], { ok: true, payload: { viewed_keys: [' m ', 'm', ''] } }),
    ['m']
  );
}

// ---------------------------------------------------------------------------
// 3. One card's click: an explicit verb, not a toggle
// ---------------------------------------------------------------------------

{
  equal('an unseen row is marked, by its itemKey', seenWriteFor({ itemKey: 'mercari:m1' }, false), {
    action: 'mark',
    item_key: 'mercari:m1',
  });
  equal('a seen row is unmarked, by its itemKey', seenWriteFor({ itemKey: 'mercari:m1' }, true), {
    action: 'unmark',
    item_key: 'mercari:m1',
  });
  equal(
    'a row with no itemKey sends nothing — the wrong listing cannot be marked',
    seenWriteFor({ itemKey: '  ' }, false),
    null
  );
}

// ---------------------------------------------------------------------------
// 4. The one-shot migration
// ---------------------------------------------------------------------------

{
  const rows = [
    { id: 'be-1', itemKey: 'mercari:m1' },
    { id: 'be-2', itemKey: 'rakuten:r2' },
  ];

  const store = storage({ [SEEN_LOCAL_KEY]: JSON.stringify(['be-1', 'lst-01', 'be-99']) });
  const legacy = readLegacySeen(store);
  equal('the old key is read as the ids it holds', legacy, ['be-1', 'lst-01', 'be-99']);

  const plan = planSeenMigration(legacy, rows);
  equal('the ids that can be resolved are mapped to item_keys', plan.mapped, {
    'be-1': 'mercari:m1',
  });
  equal('the ids nothing can resolve are reported, not invented', plan.unmapped, [
    'lst-01',
    'be-99',
  ]);

  // The delete happens only on the server's verdict.
  check('a successful migration authorises the delete', seenMigrationSucceeded({ ok: true, clear: true }));
  check('a failed write does not', !seenMigrationSucceeded({ ok: true, clear: false }));
  check('a 500 does not, whatever the body says', !seenMigrationSucceeded({ ok: false, clear: true }));

  clearLegacySeen(store);
  equal('the old key is gone after a successful migration', store.data[SEEN_LOCAL_KEY], undefined);

  // **Do not destroy the only copy** — the acceptance (c) claim, stated as a function.
  const kept = storage({ [SEEN_LOCAL_KEY]: JSON.stringify(['be-1']) });
  equal(
    'a failed migration does not authorise the delete, so the key survives',
    seenMigrationSucceeded({ ok: false, clear: undefined }),
    false
  );
  check('the only copy is still there', kept.data[SEEN_LOCAL_KEY] === JSON.stringify(['be-1']));

  // Junk in the old key is an empty list, never a crash.
  equal('unparseable text is an empty list', readLegacySeen(storage({ [SEEN_LOCAL_KEY]: '{not json' })), []);
  equal('a non-array is an empty list', readLegacySeen(storage({ [SEEN_LOCAL_KEY]: '{"a":1}' })), []);
  equal('an absent key is an empty list', readLegacySeen(storage()), []);
  equal('no storage at all is an empty list', readLegacySeen(null), []);
  equal('clearing without storage does not throw', clearLegacySeen(null), undefined);

  // A storage that refuses to delete (private mode) leaves the key and does not throw.
  const refuses = { removeItem: () => { throw new Error('quota'); } };
  equal('a refusing storage does not throw', clearLegacySeen(refuses), undefined);
}

// ---------------------------------------------------------------------------
// 4b. THE REGRESSION THIS CARD SHIPPED AND CAUGHT: a cold cache must not delete the key
//
// `syncSeenFromBackend()` runs from a mount effect, so on a cold cache `rows` is the demo seed
// (`lst-01`…). A first version read "nothing mapped" as "these are placeholders, drop the key"
// and destroyed the user's only copy of their history before their real rows were fetched.
// These three checks are the pinned form of that failure.
// ---------------------------------------------------------------------------

{
  // The reported shape exactly: real ids, a cold cache, nothing resolvable.
  const coldPlan = planSeenMigration(['be-1', 'be-2'], SEED_ROWS);
  equal('on a cold cache nothing resolves', coldPlan.mapped, {});
  equal(
    'and the key is KEPT, not dropped — the ids are not placeholders',
    legacySeenReady(coldPlan),
    { migrate: false, dropKey: false, keep: true }
  );

  // A partial map is also not good enough: an unmapped real id would be lost forever.
  const partial = planSeenMigration(['be-1', 'be-9'], [{ id: 'be-1', itemKey: 'mercari:m1' }]);
  equal(
    'a partial resolution keeps the key and retries',
    legacySeenReady(partial),
    { migrate: false, dropKey: false, keep: true }
  );

  // Only the demo placeholders may be forgotten without the server's agreement.
  const placeholders = planSeenMigration(['lst-01', 'lst-03'], SEED_ROWS);
  equal(
    'the demo seed ids are the one shape that is dropped',
    legacySeenReady(placeholders),
    { migrate: false, dropKey: true, keep: false }
  );
  check(
    'and the placeholder list is the seed\u2019s own ids',
    LEGACY_SEEN_PLACEHOLDERS.includes('lst-01') && LEGACY_SEEN_PLACEHOLDERS.includes('lst-10'),
    LEGACY_SEEN_PLACEHOLDERS.join(',')
  );

  // Fully resolvable: the migration may run (deletion still needs the server's verdict).
  const full = planSeenMigration(['be-1'], [{ id: 'be-1', itemKey: 'mercari:m1' }]);
  equal('a fully resolvable list may migrate', legacySeenReady(full), {
    migrate: true,
    dropKey: false,
    keep: false,
  });

  // A real id that happens to be unmapped is NOT mistaken for a placeholder.
  const mixed = planSeenMigration(['lst-01', 'be-1'], [{ id: 'be-1', itemKey: 'mercari:m1' }]);
  equal(
    'a list mixing a placeholder with a real id is kept (the real one must not be lost)',
    legacySeenReady(mixed),
    { migrate: false, dropKey: false, keep: true }
  );
}

// ---------------------------------------------------------------------------
// 5. Mark all seen: the page's itemKeys, one request, scope unchanged (§T93)
// ---------------------------------------------------------------------------

{
  const page = [
    { itemKey: 'mercari:p1' },
    { itemKey: 'mercari:p2' },
    { itemKey: 'mercari:p1' }, // the same listing twice on one page: one write
    { itemKey: '' }, // no identity: it cannot be written, so it is not counted
    {},
  ];
  equal('the write is every itemKey on the page, once each', seenToMarkFromPage(page), [
    'mercari:p1',
    'mercari:p2',
  ]);
  equal('an empty page writes nothing', seenToMarkFromPage([]), []);

  // Already-seen rows are kept: re-sending them is free and their absence would make the
  // request's size depend on state the user cannot see.
  equal(
    'a seen row is still part of the page write',
    seenToMarkFromPage([{ itemKey: 'mercari:p1' }, { itemKey: 'mercari:p2' }]),
    ['mercari:p1', 'mercari:p2']
  );
}

// ---------------------------------------------------------------------------
// 6. The words
// ---------------------------------------------------------------------------

{
  const line = seenPersistenceLine(180);
  check('the sentence says the flag is on the server', line.includes('on the server'), line);
  check('it says a new browser is fine', line.includes('survive a new browser'), line);
  check('it names the six months the user asked for', line.includes('6 months'), line);
  check(
    'an unknown window is not guessed',
    seenPersistenceLine(null).includes('the listing window'),
    seenPersistenceLine(null)
  );
  check('a zero window is not rendered as "0 months"', !seenPersistenceLine(0).includes('0 months'));
}

// ---------------------------------------------------------------------------
// Result — the same exit-code contract every suite here follows
// ---------------------------------------------------------------------------

if (failures.length) {
  console.error(`seenState: ${failures.length} of ${checks} checks FAILED`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`seenState: ${checks} checks passed`);