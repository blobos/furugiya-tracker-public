/**
 * Offline assertions for the Notifier panel's pure half (TASKS.md §T19, over §T12's
 * settings/test contract and §T18's rules/log contract).
 *
 * Same shape as `interleave.test.ts` / `scanStatus.test.ts` — pure data in, pure data out,
 * no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/notifier.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate. The three
 * things it exists to protect:
 *
 * 1. a secret is never round-tripped (§T19 constraint "masked secrets come back from the
 *    API — never render or round-trip a secret in clear"),
 * 2. a provider rejection carries the **provider's own words** (§T19 acceptance b),
 * 3. a present-but-empty server answer is authoritative while a missing one is not
 *    (§T22).
 */
import {
  NOTIFIER_CHANNELS,
  NOTIFIER_TRIGGERS,
  classifyLogEntry,
  describeRuleKnobs,
  describeRuleTrigger,
  describeStoredCredential,
  describeTargetSource,
  describeTestResult,
  draftFromListItems,
  draftFromSettings,
  listItemsFromDraft,
  logRows,
  previewFromLog,
  newRuleFor,
  readLog,
  readRules,
  rulesPayloadFromRules,
  settingsPayloadFromDraft,
  testRequestFromDraft,
  triggerSpec,
} from './notifier';
import type { NotifierLogEntry, NotifierRule, NotifierSettingsPayload } from '../types';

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
 * 1. Settings → draft → payload: the mask never becomes a value
 * -------------------------------------------------------------------------*/

/** What `GET /api/notifier/settings` answers on the §T12 backend (alerts/settings.py). */
const MASKED_SETTINGS: NotifierSettingsPayload = {
  channels: {
    discord: {
      label: 'Discord webhook',
      enabled: true,
      configured: true,
      fields: {
        webhook_url: {
          label: 'Webhook URL',
          value: '••••tUse',
          set: true,
          secret: true,
          source: 'settings',
        },
      },
    },
    ntfy: {
      label: 'ntfy push',
      enabled: false,
      configured: false,
      fields: {
        topic: { label: 'Topic', value: '', set: false, secret: true, source: null },
      },
    },
    telegram: {
      label: 'Telegram bot',
      enabled: true,
      configured: true,
      fields: {
        bot_token: { label: 'Bot token', value: '••••', set: true, secret: true, source: 'env' },
        chat_id: { label: 'Chat ID', value: '-1001234567890', set: true, secret: false, source: 'env' },
      },
    },
  },
  supported: ['discord', 'ntfy', 'telegram'],
};

{
  const draft = draftFromSettings(MASKED_SETTINGS);

  equal('every channel gets a card, even one the server omitted', Object.keys(draft).sort(), [
    'discord',
    'ntfy',
    'telegram',
  ]);

  // The core promise: the mask is available for DISPLAY and is never an input value.
  equal('a masked secret is not prefilled into the form', draft.discord.fields.webhook_url.value, '');
  equal('the mask is kept aside for the "saved:" line', draft.discord.fields.webhook_url.mask, '••••tUse');
  equal(
    'the saved line names the credential and its source',
    describeStoredCredential(draft.discord.fields.webhook_url),
    '••••tUse · settings'
  );
  equal(
    'a short secret stays fully masked (len <= 8 is entirely a secret)',
    describeStoredCredential(draft.telegram.fields.bot_token),
    '•••• · env'
  );

  // A non-secret field HAS to be visible to be editable.
  equal('chat_id is prefilled because it is not a credential', draft.telegram.fields.chat_id.value, '-1001234567890');
  equal('chat_id has no mask', draft.telegram.fields.chat_id.mask, '');

  // An absent source renders as "saved" rather than "null".
  equal('an empty field says nothing', describeStoredCredential(draft.ntfy.fields.topic), '');

  equal('a saved enabled=false is adopted', draft.ntfy.enabled, false);
  equal('a channel the server did not mention defaults to on', draftFromSettings(null).discord.enabled, true);

  // POST body: untouched secrets are ABSENT (not empty, not the mask).
  const payload = settingsPayloadFromDraft(draft);
  equal(
    'an untouched secret is not round-tripped',
    Object.prototype.hasOwnProperty.call(payload.channels.discord, 'webhook_url'),
    false
  );
  check(
    'the mask never appears in any request body',
    !JSON.stringify(payload).includes('••••'),
    JSON.stringify(payload)
  );
  equal('enabled is always sent', payload.channels.ntfy.enabled, false);
  equal('a non-secret field is always sent, so it can be cleared', payload.channels.telegram.chat_id, '-1001234567890');

  // A typed secret IS sent (that is the only way to set one).
  const typed = draftFromSettings(MASKED_SETTINGS);
  typed.discord.fields.webhook_url.value = 'https://discord.com/api/webhooks/1/abc';
  equal(
    'a typed secret is sent',
    settingsPayloadFromDraft(typed).channels.discord.webhook_url,
    'https://discord.com/api/webhooks/1/abc'
  );
}

/* ---------------------------------------------------------------------------
 * 2. The Test body: an empty field must be OMITTED, not sent as ""
 * -------------------------------------------------------------------------*/

{
  const draft = draftFromSettings(MASKED_SETTINGS);

  // Untouched: the backend resolves settings → env at call time (§T12).
  equal(
    'an empty target is omitted so the saved value is used',
    testRequestFromDraft('discord', draft.discord),
    { channel: 'discord' }
  );
  // The bot token is a secret (empty input, omitted → saved value used); the chat id is
  // not a secret, so the prefilled value rides along. That asymmetry is the point: a Test
  // must not need the token retyped, and must not guess a chat id.
  equal(
    'telegram omits the untouched token but sends the visible chat id',
    testRequestFromDraft('telegram', draft.telegram),
    { channel: 'telegram', chat_id: '-1001234567890' }
  );
  equal(
    'telegram sends no target at all when the token is untouched',
    testRequestFromDraft('telegram', draft.telegram).target,
    undefined
  );

  // Telegram's chat_id is prefilled (non-secret) so it IS sent.
  const withToken = draftFromSettings(MASKED_SETTINGS);
  withToken.telegram.fields.bot_token.value = '123:AA';
  const telegramBody = testRequestFromDraft('telegram', withToken.telegram);
  equal('a typed bot token becomes target', telegramBody.target, '123:AA');
  equal('the prefilled chat id rides along', telegramBody.chat_id, '-1001234567890');

  const ntfy = draftFromSettings(MASKED_SETTINGS);
  ntfy.ntfy.fields.topic.value = '  my-topic  ';
  equal('a trimmed topic becomes target', testRequestFromDraft('ntfy', ntfy.ntfy).target, 'my-topic');

  equal('an undefined card still produces a valid body', testRequestFromDraft('discord', undefined), {
    channel: 'discord',
  });
}

/* ---------------------------------------------------------------------------
 * 3. The Test verdict renders the PROVIDER's words (§T19 acceptance b)
 * -------------------------------------------------------------------------*/

{
  // The live §T12 evidence, verbatim from the card: a bad Discord webhook.
  const rejected = describeTestResult({
    ok: false,
    channel: 'discord',
    status: 404,
    latency_ms: 120,
    error: 'Unknown Webhook',
    detail: '{"message": "Unknown Webhook", "code": 10015}',
    target_source: 'argument',
  });

  equal('a provider rejection is not "delivered"', rejected.ok, false);
  equal('a provider rejection is classified as rejected', rejected.kind, 'rejected');
  equal('the provider error text is passed through verbatim', rejected.providerError, 'Unknown Webhook');
  check('the headline names the provider status', rejected.headline.includes('404'), rejected.headline);
  equal('the provider status is kept', rejected.status, 404);
  equal('the origin of the tested value is kept', describeTargetSource(rejected.targetSource), 'the value typed in this card (not saved)');

  // A 401 from Discord (invalid webhook token) must read as a rejection with its own text.
  const unauthorised = describeTestResult({
    ok: false,
    channel: 'discord',
    status: 401,
    error: 'Invalid Webhook Token',
  });
  equal('a Discord 401 shows Discord’s message', unauthorised.providerError, 'Invalid Webhook Token');
  check('a Discord 401 is never rendered as sent', unauthorised.kind !== 'delivered');

  // Telegram's shape uses `description`, which the backend already normalises into `error`.
  const telegram = describeTestResult({
    ok: false,
    channel: 'telegram',
    status: 401,
    error: 'Unauthorized',
  });
  equal('a Telegram 401 shows "Unauthorized"', telegram.providerError, 'Unauthorized');

  // Success: status + latency, no invented error text.
  const delivered = describeTestResult({
    ok: true,
    channel: 'ntfy',
    status: 200,
    latency_ms: 1167,
    target_source: 'settings',
  });
  equal('a success is delivered', delivered.kind, 'delivered');
  equal('a success invents no error text', delivered.providerError, '');
  check('a success reports the latency', delivered.headline.includes('1,167 ms'), delivered.headline);
  equal('the saved setting is named as the origin', describeTargetSource(delivered.targetSource), 'the saved setting');

  // No HTTP status at all: DNS / timeout. Never dressed up as a provider rejection.
  const unreachable = describeTestResult({ ok: false, channel: 'ntfy', latency_ms: 3, error: 'timed out' });
  equal('a network failure is unreachable, not rejected', unreachable.kind, 'unreachable');
  equal('a network failure keeps its reason', unreachable.providerError, 'timed out');
  equal('a network failure has no provider status', unreachable.status, null);

  // A 404 from OUR api (route missing) is an absence, not a provider verdict.
  const noRoute = describeTestResult(null, 404);
  equal('a missing test endpoint is reported as unsupported', noRoute.kind, 'unsupported');
  check('a missing endpoint says so', noRoute.headline.includes('no test endpoint'), noRoute.headline);

  // A bodyless 500 is still a failure, and says the backend answered.
  const bodyless = describeTestResult(null, 500);
  equal('a bodyless 500 is not silent', bodyless.ok, false);
  check('a bodyless 500 names the status', bodyless.headline.includes('500'), bodyless.headline);

  equal('describeTargetSource tolerates an unknown source', describeTargetSource('mystery'), '');
}

/* ---------------------------------------------------------------------------
 * 4. §T22 on the rules/log endpoints: present beats absent, empty is an answer
 * -------------------------------------------------------------------------*/

{
  const rule: NotifierRule = {
    id: 1,
    trigger: 'price_drop',
    enabled: true,
    channels: ['discord'],
    knobs: { min_drop_yen: 3000, min_drop_pct: 10 },
  };

  // A bare array and a wrapped array both hydrate (§T18 is not merged; do not guess one).
  equal('a bare array parses', readRules([rule])?.length, 1);
  equal('a {rules: []} wrapper parses', readRules({ rules: [rule] })?.length, 1);

  // `[]` is an ANSWER: "this backend looked and there are no rules".
  equal('an empty array is authoritative', readRules([]), []);
  equal('an empty wrapper is authoritative', readRules({ rules: [] }), []);

  // A 404 means the route is absent — NOT "zero rules" (§T22).
  equal('a 404 is "not reported", not empty', readRules(null, 404), null);
  equal('a 405 is "not reported"', readRules({}, 405), null);
  equal('an unrecognised 200 body is "not reported"', readRules({ oops: true }, 200), null);
  equal('the log route 404s the same way', readLog(null, 404), null);
  equal('the log accepts {entries}', readLog({ entries: [{ id: 1 }] })?.length, 1);
  equal('the log accepts {log}', readLog({ log: [{ id: 1 }] })?.length, 1);
  equal('an empty log is authoritative', readLog([]), []);

  // A rule is described in the user's terms, with its own knob values.
  equal('a known trigger is labelled from the table', describeRuleTrigger(rule), 'Price drop');
  equal('knobs render with their units', describeRuleKnobs(rule), '¥3,000 · 10%');

  // An UNKNOWN trigger still renders: the matrix reflects the API, not this build.
  const unknown: NotifierRule = { trigger: 'seller_blacklist', knobs: { sellers: ['a', 'b'] } };
  equal('an unknown trigger keeps its id as the label', describeRuleTrigger(unknown), 'seller_blacklist');
  equal('an unknown trigger shows its knobs raw', describeRuleKnobs(unknown), 'sellers: a, b');

  // A known trigger with no knobs set shows nothing rather than a fake default.
  equal('an empty knob set renders empty', describeRuleKnobs({ trigger: 'price_drop', knobs: {} }), '');

  // A new row is DISABLED: §T18's first criterion is that a disabled rule never dispatches.
  const fresh = newRuleFor('new_brand_item');
  equal('a new rule starts disabled', fresh.enabled, false);
  equal('a new rule carries its trigger', fresh.trigger, 'new_brand_item');
  equal('a new rule routes nowhere until asked', fresh.channels, []);

  // The round-trip body carries every rule unchanged (acceptance c).
  const body = rulesPayloadFromRules([rule, fresh]);
  equal('the round-trip sends every rule', body.rules.length, 2);
  equal('the round-trip preserves the enabled flag', body.rules[0].enabled, true);
  equal('the round-trip preserves the knobs', body.rules[0].knobs, { min_drop_yen: 3000, min_drop_pct: 10 });
  check('the round-trip is a copy, not the same object', body.rules[0] !== rule);
}

/* ---------------------------------------------------------------------------
 * 5. The trigger table is §T18's table, row for row
 * -------------------------------------------------------------------------*/

{
  // The nine triggers TASKS.md §T18 lists, in the card's order.
  const expected = [
    'new_brand_item',
    'price_drop',
    'price_ceiling',
    'title_keywords',
    'watchlist_price_drop',
    'attribute_match',
    'new_seller_item',
    'scan_health',
    'daily_digest',
  ];
  equal('all nine §T18 triggers are offered', NOTIFIER_TRIGGERS.map((spec) => spec.trigger), expected);
  check(
    'every trigger has a label, a description and at least one knob',
    NOTIFIER_TRIGGERS.every((spec) => !!spec.label && !!spec.description && spec.knobs.length > 0)
  );
  check(
    'every knob has a name, a label and a help line',
    NOTIFIER_TRIGGERS.every((spec) => spec.knobs.every((knob) => !!knob.name && !!knob.label && !!knob.help))
  );
  equal(
    'the price-drop trigger exposes both a ¥ and a % threshold',
    triggerSpec('price_drop')?.knobs.map((knob) => knob.name),
    ['min_drop_yen', 'min_drop_pct']
  );
  check('an unknown trigger has no spec', triggerSpec('nope') === null);

  // The three channels §T12 ships, with the primary field each `target` maps to.
  equal('the three channels are Discord, ntfy and Telegram', NOTIFIER_CHANNELS.map((spec) => spec.id), [
    'discord',
    'ntfy',
    'telegram',
  ]);
  equal(
    'each channel names its primary credential',
    NOTIFIER_CHANNELS.map((spec) => spec.primaryField),
    ['webhook_url', 'topic', 'bot_token']
  );
  check(
    'only telegram needs a second field',
    NOTIFIER_CHANNELS.filter((spec) => spec.fields.length > 1).length === 1
  );
  equal('telegram’s second field is the non-secret chat id', NOTIFIER_CHANNELS[2].fields[1].secret, false);
}

/* ---------------------------------------------------------------------------
 * 6. The log view distinguishes suppressed from refused
 * -------------------------------------------------------------------------*/

{
  equal('suppressed:true wins', classifyLogEntry({ suppressed: true }), 'suppressed');
  equal('status "deduped" is a suppression', classifyLogEntry({ status: 'deduped' }), 'suppressed');
  equal('status "quiet_hours" is a suppression', classifyLogEntry({ status: 'quiet_hours' }), 'suppressed');
  equal('an error makes it refused', classifyLogEntry({ error: 'Unauthorized' }), 'rejected');
  equal('ok:true is sent', classifyLogEntry({ ok: true }), 'sent');
  equal('ok:false is refused', classifyLogEntry({ ok: false }), 'rejected');
  equal('a bare record is not reported', classifyLogEntry({}), 'unknown');
  equal('an explicit status beats an inferred one', classifyLogEntry({ status: 'sent', error: 'stale' }), 'sent');

  const entries: NotifierLogEntry[] = [
    { id: 1, created_at: '2026-11-05 10:00:00', channel: 'discord', status: 'sent', title: 'older' },
    { id: 2, created_at: '2026-11-05 12:00:00', channel: 'ntfy', status: 'deduped', title: 'newer' },
    { id: 3, created_at: '2026-11-05 11:00:00', channel: 'telegram', error: 'Unauthorized', title: 'middle' },
  ];
  const rows = logRows(entries, 50);

  equal('the log is newest first', rows.map((row) => row.id), ['2', '3', '1']);
  equal('a suppressed row keeps its own label', rows[0].statusLabel, 'suppressed');
  equal('a refused row keeps the provider text', rows[1].reason, 'Unauthorized');
  equal('a refused row is labelled provider refused', rows[1].statusLabel, 'provider refused');
  equal('the cap is honoured', logRows(entries, 2).length, 2);

  // The preview reads the backend's rendered payload — it never composes its own text,
  // so it cannot disagree with the message that was actually sent.
  const dispatched = [
    {
      id: 9,
      trigger: 'price_drop',
      payload: {
        headline: '🚨 [PRICE DROP] [MERCARI] anchorline: Tee — ~~¥24,000~~ ➔ ¥18,900',
        price_str: '~~¥24,000~~ ➔ ¥18,900',
        brand_name: 'anchorline',
        title: 'Tee',
        platform: 'mercari',
        item_url: 'https://example.com/x',
      },
      brand_name: 'anchorline',
      title: 'Tee',
      platform: 'mercari',
      item_url: 'https://example.com/x',
    },
  ];
  const preview = previewFromLog(dispatched as never, 'price_drop');
  equal('a dispatched trigger previews the rendered headline', preview?.headline.startsWith('🚨 [PRICE DROP]'), true);
  equal('the preview carries the item it came from', preview?.title, 'Tee');
  equal('an un-dispatched trigger has no preview', previewFromLog(dispatched as never, 'new_brand_item'), null);
  equal('no log at all has no preview', previewFromLog(null, 'price_drop'), null);
  equal(
    'a payload without a headline is not previewed',
    previewFromLog([{ id: 1, trigger: 'price_drop', payload: {} }] as never, 'price_drop'),
    null
  );
  equal('no entries is an empty view, not a crash', logRows(null, 50), []);

  // A stamp this build cannot parse must not sort as 1970.
  const mixed = logRows(
    [
      { id: 'bad', created_at: 'not-a-date', status: 'sent' },
      { id: 'good', created_at: '2026-11-05 12:00:00', status: 'sent' },
    ],
    50
  );
  equal('an unparseable stamp keeps server order', mixed.map((row) => row.id), ['bad', 'good']);

  // §T18 limit, made explicit. These two describe a whole sweep, so the per-listing
  // matcher stores them but never dispatches them. The row must say so, because a
  // silent `on` toggle reads exactly like a working rule that never fired.
  equal(
    'only run-level triggers are marked non-dispatchable',
    NOTIFIER_TRIGGERS.filter((spec) => spec.dispatchable === false).map((spec) => spec.trigger),
    ['scan_health', 'daily_digest']
  );
  equal(
    'every non-dispatchable trigger explains itself',
    NOTIFIER_TRIGGERS.every((spec) => spec.dispatchable !== false || !!spec.pending),
    true
  );
  equal(
    'listing triggers stay dispatchable',
    NOTIFIER_TRIGGERS.filter((spec) => spec.trigger !== 'scan_health' && spec.trigger !== 'daily_digest')
      .every((spec) => spec.dispatchable !== false),
    true
  );
}

/* ---------------------------------------------------------------------------
 * 9. §T48 — a list knob round-trips a comma-separated draft
 * -------------------------------------------------------------------------*/

/*
 * The defect: `KnobInput` rebuilt the controlled input's `value` from the array on every
 * render (`value.map(String).join(', ')`) while its `onChange` split and filtered that
 * array on every keystroke. Typing `anchorline,` produced `["anchorline", ""]`, `filter(Boolean)`
 * dropped the empty entry, the array became `["anchorline"]`, and the field re-rendered as
 * `anchorline` — the comma was destroyed by the keystroke that typed it, so a second brand
 * could never be entered at all.
 *
 * The fix is the §T21 `ColumnCountInput` pattern: the input renders a local **draft
 * string** and commits it on blur / Enter. `listItemsFromDraft()` is that commit and
 * `draftFromListItems()` is the seed, so the pure pair is pinned here; the wiring
 * (draft state, Enter/blur commit, Escape revert) is covered by the browser check in the
 * §T48 card.
 */
{
  equal('a typed comma survives as a draft', draftFromListItems(['anchorline']) + ',', 'anchorline,');
  // The empty tail is dropped at commit time, never at the keystroke — that is the fix.
  equal('a trailing comma is committable, not a lost entry', listItemsFromDraft('anchorline,'), ['anchorline']);
  equal(
    'two brands separated by a typed comma commit as two entries',
    listItemsFromDraft('anchorline, bellwether'),
    ['anchorline', 'bellwether']
  );
  equal(
    'the draft->array->draft round trip keeps "anchorline, bellwether" as two entries',
    draftFromListItems(listItemsFromDraft('anchorline, bellwether')),
    'anchorline, bellwether'
  );
  equal(
    'the round trip is stable for the reported input',
    draftFromListItems(listItemsFromDraft('anchorline, bellwether, coralfield')),
    'anchorline, bellwether, coralfield'
  );
  equal(
    'pasting a newline-separated list (the help text promises it) also splits',
    listItemsFromDraft('anchorline\nbellwether'),
    ['anchorline', 'bellwether']
  );
  equal('retypographer de-dupes the same brand spelled twice', listItemsFromDraft('anchorline, Anchorline'), ['anchorline']);
  equal('whitespace-only entries are dropped', listItemsFromDraft(' , , '), []);
  equal(
    'a string value (the shape a hand-written curl may store) seeds the draft as typed',
    draftFromListItems('anchorline, bellwether'),
    'anchorline, bellwether'
  );
  equal('an empty list seeds an empty draft, not "undefined"', draftFromListItems([]), '');
  equal('a missing knob seeds an empty draft', draftFromListItems(undefined), '');
  equal(
    'a round trip through a Refresh (array -> draft) keeps every entry',
    draftFromListItems(['anchorline', 'bellwether', 'coralfield']),
    'anchorline, bellwether, coralfield'
  );
  equal(
    'the payload a committed list knob posts is still an array',
    listItemsFromDraft('anchorline, bellwether'),
    ['anchorline', 'bellwether']
  );

  // The matrix's save body: an ordinary save must not grow a new field, and only a
  // confirmed clear may say so — the API answers 409 to an unconfirmed empty document.
  equal(
    'an ordinary save body is unchanged by §T48',
    Object.keys(rulesPayloadFromRules([])).sort(),
    ['rules']
  );
  equal(
    'a confirmed clear puts confirm_clear in the body',
    rulesPayloadFromRules([], true),
    { rules: [], confirm_clear: true }
  );
}

if (failures.length > 0) {
  console.error(`\nnotifier: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} notifier assertion(s) failed`);
}

console.log(`notifier: ${checks} checks passed`);
