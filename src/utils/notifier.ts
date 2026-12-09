/**
 * The Notifier panel's pure half (TASKS.md §T19, over §T12's settings/test endpoints and
 * §T18's rules/log endpoints).
 *
 * Everything here is data-in/data-out on purpose — same reason `utils/scanStatus.ts` and
 * `utils/sortOptions.ts` live outside components: the repo's only test harness is
 * `tsx src/utils/*.test.ts` with no DOM and no runner, so the logic a gate can pin has to
 * be importable without React. `NotifierPanel.tsx` renders the results and owns nothing
 * else.
 *
 * Three decisions worth knowing before reading on:
 *
 * 1. **A secret is never put in a form field.** `GET /api/notifier/settings` returns the
 *    mask (`"••••4f2a"`); `draftFromSettings()` keeps that mask aside for display and
 *    leaves the input **empty**. A save therefore only sends fields the user actually
 *    typed — there is no state in which the browser holds a credential it could echo
 *    back, and pressing Save on an untouched form is a no-op for every secret.
 * 2. **The Test button reports the provider's own words** (§T19 acceptance b).
 *    `describeTestResult()` reads `status` / `error` / `detail` and never renders
 *    "sent" unless the backend said `ok: true`; a Discord 401 shows Discord's message.
 * 3. **§T22 applies here too**: a *present* answer is authoritative, so
 *    `readRules()` / `readLog()` distinguish "the server says there are zero rules"
 *    (`[]`) from "this backend does not report rules" (`null`, the route is missing on a
 *    pre-§T18 build). The panel renders those differently instead of showing a
 *    reassuring empty table for an endpoint that does not exist.
 */
import {
  NotifierChannel,
  NotifierChannelSettings,
  NotifierLogEntry,
  NotifierLogPayload,
  NotifierRule,
  NotifierRulesPayload,
  NotifierSettingsPayload,
  NotifierTestResult,
  NotifierTriggerKind,
} from '../types';

/* ---------------------------------------------------------------------------
 * The channels — one card each (mirrors §T12's alerts/settings.CHANNEL_SPECS)
 * -------------------------------------------------------------------------*/

export interface NotifierFieldSpec {
  /** The API's field name (`webhook_url`, `topic`, `bot_token`, `chat_id`). */
  name: string;
  label: string;
  placeholder: string;
  /** A secret is masked on read and never prefilled; a non-secret is shown to be editable. */
  secret: boolean;
  help: string;
}

export interface NotifierChannelSpec {
  id: NotifierChannel;
  label: string;
  blurb: string;
  /** The field `target` maps to in `POST /api/notifier/test` (§T12's PRIMARY_FIELD). */
  primaryField: string;
  fields: NotifierFieldSpec[];
}

export const NOTIFIER_CHANNELS: NotifierChannelSpec[] = [
  {
    id: 'discord',
    label: 'Discord webhook',
    blurb:
      'Posts an embed to a channel webhook. A revoked or wrong webhook answers 401/404 with Discord’s own message.',
    primaryField: 'webhook_url',
    fields: [
      {
        name: 'webhook_url',
        label: 'Webhook URL',
        placeholder: 'https://discord.com/api/webhooks/…',
        secret: true,
        help: 'Channel → Edit → Integrations → Webhooks → Copy Webhook URL.',
      },
    ],
  },
  {
    id: 'ntfy',
    label: 'ntfy push',
    blurb: 'A phone push through ntfy.sh, or your own ntfy server if you paste a full URL.',
    primaryField: 'topic',
    fields: [
      {
        name: 'topic',
        label: 'Topic (or a full https://ntfy.sh/<topic> URL)',
        placeholder: 'my-designer-drops',
        secret: true,
        help: 'Anyone who knows the topic can read it, so treat it as a password.',
      },
    ],
  },
  {
    id: 'telegram',
    label: 'Telegram bot',
    blurb: 'Sends a Markdown message through the Bot API. Both the token and the chat id are needed.',
    primaryField: 'bot_token',
    fields: [
      {
        name: 'bot_token',
        label: 'Bot token',
        placeholder: '123456789:AA…',
        secret: true,
        help: 'From @BotFather. A bad token answers 401 “Unauthorized”.',
      },
      {
        name: 'chat_id',
        label: 'Chat ID',
        placeholder: '-1001234567890',
        secret: false,
        help: 'Not a credential — it only names the chat, and it is useless without the token.',
      },
    ],
  },
];

export const channelSpec = (id: NotifierChannel): NotifierChannelSpec =>
  NOTIFIER_CHANNELS.find((spec) => spec.id === id) ?? NOTIFIER_CHANNELS[0];

/* ---------------------------------------------------------------------------
 * The triggers — §T18's table, row for row
 * -------------------------------------------------------------------------*/

export type NotifierKnobType = 'number' | 'percent' | 'text' | 'list' | 'brands' | 'multi' | 'time';

export interface NotifierKnobSpec {
  name: string;
  label: string;
  type: NotifierKnobType;
  help: string;
  /** For `multi`: the allowed values plus their labels. */
  options?: Array<{ value: string; label: string }>;
  /** Placeholder for a `text` knob. */
  placeholder?: string;
  /** `number` / `percent` suffix rendered beside the input. */
  unit?: string;
  /** `number`: the help line when the value is 0 — the honest reading of a special case. */
  zeroHelp?: string;
}

export interface NotifierTriggerSpec {
  trigger: NotifierTriggerKind;
  label: string;
  /** One line, in the user's terms — what the rule notices. */
  description: string;
  knobs: NotifierKnobSpec[];
  /**
   * False when §T18 stores the rule but never dispatches it.
   *
   * `scan_health` and `daily_digest` describe a *sweep*, not a listing, so the
   * per-listing matcher cannot evaluate them. The backend accepts and round-trips
   * them, which means a user can tick the box and hear nothing forever — the worst
   * available failure mode. This flag is what lets the matrix say so out loud
   * instead of shipping a silently dead toggle. Omitted = dispatchable.
   */
  dispatchable?: boolean;
  /** Why it cannot fire yet — shown beside the row when `dispatchable` is false. */
  pending?: string;
  /**
   * Every rule row also carries the two **per-rule** fields §T18 stores beside the trigger:
   * `notifier_rules.dedupe_hours` and `notifier_rules.quiet_hours`. They are not knobs — they
   * live in columns, not in the trigger's JSON — but they are edited on the same row, and
   * until §T55 the matrix showed neither. `schema` says whether this build exposes them on
   * this row (true for every rule: the columns exist for every row).
   */
}

/* ---------------------------------------------------------------------------
 * §T55 — the two per-rule columns the matrix has always been editing blind
 * -------------------------------------------------------------------------*/

/**
 * `dedupe_hours`'s help, and the reason acceptance (e) exists.
 *
 * `notifier_log.dedupe_key` is UNIQUE on `(rule, item)` and `DEFAULT_DEDUPE_HOURS = 0` means
 * "no time expiry" — i.e. the same listing notifies **once per rule, ever**, and `0` is not
 * "no dedupe", it is the *strongest* dedupe. What confused the live rule was the opposite
 * reading: rule 4 holds `dedupe_hours: 0` and a user choosing that needs to know that the
 * item will not come round again on the next scan.
 */
export const DEDUPE_HOURS_HELP =
  '0 = no dedupe expiry: each item notifies once per rule and never again, even if it is re-scanned or its price changes into the rule. A number of hours lets the same item notify again once that window has passed.';

/** Shown under the number input when the stored value is 0 — the words for the number. */
export const DEDUPE_HOURS_ZERO_HELP =
  '0 stored right now: no expiry — this rule never re-notifies the same item. That is dedupe at its strongest, not “off”.';

/** The per-rule knobs every row exposes, in the order the row renders them. */
export const RULE_COLUMN_KNOBS: NotifierKnobSpec[] = [
  {
    name: 'dedupe_hours',
    label: 'Dedupe window',
    type: 'number',
    unit: 'h',
    help: DEDUPE_HOURS_HELP,
    zeroHelp: DEDUPE_HOURS_ZERO_HELP,
  },
];

/**
 * The quiet-hours window, as one editable string (`22:00-08:00`, in JST).
 *
 * `text` rather than `time`: it is a *window*, and the backend stores it as one object
 * (`{enabled, start, end, tz}`). A blank value means "no quiet hours", which is the stored
 * default, so the field is empty on nearly every rule.
 */
export const QUIET_HOURS_HELP =
  'JST window during which nothing is sent, e.g. 22:00-08:00. Suppressed rows are still logged, so nothing is lost — it arrives once the window ends. Blank = no quiet hours.';

/**
 * §T18's nine triggers (TASKS.md, "Trigger options to expose"), in the card's order —
 * a matrix that reorders itself is a matrix nobody can learn.
 *
 * This is a **default vocabulary, not an allow-list**: `describeRule()` still renders a
 * trigger it does not know, because §T19's acceptance is that a rule added through the
 * API appears without a rebuild.
 */
export const NOTIFIER_TRIGGERS: NotifierTriggerSpec[] = [
  {
    trigger: 'new_brand_item',
    label: 'New item in brand(s)',
    description: 'Fires the first time an item from a watched brand is stored.',
    knobs: [
      {
        name: 'brands',
        label: 'Brands',
        type: 'brands',
        help: 'Tick the brands to watch — the list is the catalogue, so the spelling always matches a stored row. Add one by hand only for a brand that is not in the list yet. Nothing ticked matches every brand.',
      },
    ],
  },
  {
    trigger: 'price_drop',
    label: 'Price drop',
    description: 'Fires when a stored item gets cheaper than the first price seen.',
    knobs: [
      {
        name: 'min_drop_yen',
        label: 'Minimum drop',
        type: 'number',
        unit: '¥',
        help: 'Absolute drop. Blank or 0 turns this half off.',
      },
      {
        name: 'min_drop_pct',
        label: 'Minimum drop',
        type: 'percent',
        unit: '%',
        help: 'Percentage drop. Blank or 0 turns this half off.',
      },
    ],
  },
  {
    trigger: 'price_ceiling',
    label: 'New item under a price ceiling',
    description: 'Fires for a new item priced at or below the ceiling.',
    knobs: [
      {
        name: 'max_price_yen',
        label: 'Ceiling',
        type: 'number',
        unit: '¥',
        help: 'A per-brand ceiling is a second rule; this one is global.',
      },
      { name: 'brands', label: 'Only these brands', type: 'list', help: 'Empty means every brand.' },
    ],
  },
  {
    trigger: 'title_keywords',
    label: 'Title keyword match',
    description: 'Fires when the title contains an include word and no exclude word.',
    knobs: [
      {
        name: 'include',
        label: 'Include',
        type: 'list',
        help: 'Comma- or newline-separated. Case-insensitive.',
      },
      { name: 'exclude', label: 'Exclude', type: 'list', help: 'Any match here suppresses the push.' },
    ],
  },
  {
    trigger: 'watchlist_price_drop',
    label: 'Watchlist-only price drops',
    description: 'Price drops limited to the items you marked seen / watched in the feed.',
    knobs: [
      {
        name: 'min_drop_yen',
        label: 'Minimum drop',
        type: 'number',
        unit: '¥',
        help: 'Blank means any drop at all.',
      },
    ],
  },
  {
    trigger: 'attribute_match',
    label: 'Size / condition / category match',
    description: 'Fires when a listing’s stored attributes match every field you fill in.',
    knobs: [
      {
        name: 'category',
        label: 'Category',
        type: 'multi',
        help: 'Nothing selected matches any category.',
        options: [
          { value: 'outerwear', label: 'Outerwear' },
          { value: 'tops', label: 'Tops' },
          { value: 'pants', label: 'Pants' },
          { value: 'footwear', label: 'Footwear' },
          { value: 'accessories', label: 'Accessories' },
        ],
      },
      {
        name: 'size',
        label: 'Size contains',
        type: 'text',
        placeholder: 'M / 48 / 3',
        help: 'Substring match on the stored size string.',
      },
      {
        name: 'condition',
        label: 'Condition contains',
        type: 'text',
        placeholder: 'good',
        help: 'Substring match on the stored condition text.',
      },
    ],
  },
  {
    trigger: 'new_seller_item',
    label: 'New item from a seller',
    description: 'Fires when a watched Mercari seller lists something new.',
    knobs: [
      {
        name: 'seller_name',
        label: 'Seller',
        type: 'text',
        placeholder: 'the name Mercari prints',
        help: 'The seller’s display name, not the numeric id.',
      },
    ],
  },
  {
    trigger: 'scan_health',
    label: 'Scan health alert',
    description:
      'Warns you the sweep itself is failing, instead of letting an empty feed look like no stock.',
    dispatchable: false,
    pending:
      'Stored but not sent yet: this describes a whole sweep, and §T18 only evaluates one listing at a time. Turns on when a run-level evaluator lands.',
    knobs: [
      {
        name: 'events',
        label: 'Alert on',
        type: 'multi',
        help: 'Nothing selected means all four.',
        options: [
          { value: 'waf_block', label: 'WAF block' },
          { value: 'challenge', label: 'Interactive challenge seen' },
          { value: 'zero_yield', label: 'Zero-yield run' },
          { value: 'crash', label: 'Scan crash' },
        ],
      },
    ],
  },
  {
    trigger: 'daily_digest',
    label: 'Daily digest',
    description: 'One summary message instead of N pushes.',
    dispatchable: false,
    pending:
      'Stored but not sent yet: batching needs a run-level evaluator, and §T18 evaluates one listing at a time.',
    knobs: [
      {
        name: 'time',
        label: 'Send at',
        type: 'time',
        help: 'JST (Asia/Tokyo) — the timezone the sweep runs in.',
      },
    ],
  },
];

export const triggerSpec = (trigger: string): NotifierTriggerSpec | null =>
  NOTIFIER_TRIGGERS.find((spec) => spec.trigger === trigger) ?? null;

/* ---------------------------------------------------------------------------
 * Channel card form state
 * -------------------------------------------------------------------------*/

/** One input on a channel card. */
export interface ChannelFieldDraft {
  /** What the user typed. `''` means "leave whatever the server has" (never a secret). */
  value: string;
  /** The mask the API reported, for the "saved: ••••4f2a" line. Never an input value. */
  mask: string;
  /** A credential exists server-side right now. */
  set: boolean;
  /** `settings` (saved from this UI), `env` (the pre-§T12 variable), or null. */
  source: string | null;
  secret: boolean;
  label: string;
}

export interface ChannelDraft {
  enabled: boolean;
  /** True when the server says every field has a value, i.e. the transport would send. */
  configured: boolean;
  fields: Record<string, ChannelFieldDraft>;
}

export type NotifierDraft = Record<NotifierChannel, ChannelDraft>;

/**
 * Seed the three cards from `GET /api/notifier/settings`, whether or not the server
 * mentioned them — the form has to render its cards on a backend that answers `{}`
 * (a pre-§T12 build), so an absent channel becomes an empty, enabled card rather than
 * a missing one.
 *
 * Secrets arrive as a **mask only**, which is why `value` starts empty (see the file
 * comment). A non-secret field (`chat_id`) is prefilled, because hiding it would make it
 * uneditable.
 *
 * `enabled` defaults to **true** when the server says nothing: §T12's rule is that
 * turning a channel off must be an explicit, saved choice, so defaulting to off here
 * would silently mute a working webhook.
 */
export const draftFromSettings = (payload?: NotifierSettingsPayload | null): NotifierDraft => {
  const reported = payload?.channels ?? {};
  const draft = {} as NotifierDraft;

  NOTIFIER_CHANNELS.forEach((channel) => {
    const fromServer: NotifierChannelSettings | undefined = reported[channel.id];
    const fields: Record<string, ChannelFieldDraft> = {};
    channel.fields.forEach((field) => {
      const reportedField = fromServer?.fields?.[field.name];
      const secret = reportedField?.secret ?? field.secret;
      const reportedValue = typeof reportedField?.value === 'string' ? reportedField.value : '';
      fields[field.name] = {
        value: secret ? '' : reportedValue,
        mask: secret ? reportedValue : '',
        set: !!reportedField?.set,
        source: reportedField?.source ?? null,
        secret,
        label: reportedField?.label || field.label,
      };
    });
    draft[channel.id] = {
      enabled: fromServer?.enabled ?? true,
      configured: !!fromServer?.configured,
      fields,
    };
  });

  return draft;
};

/**
 * The POST body for `POST /api/notifier/settings`. Only fields the user typed are
 * included, so:
 *
 * - an untouched secret is **absent** from the request (the stored value survives; an
 *   echoed mask would be ignored server-side, but not sending it at all is stronger);
 * - a non-secret field is always sent, because clearing `chat_id` is a real action;
 * - `enabled` is always sent, so the toggle is a decision and not an omission.
 */
export const settingsPayloadFromDraft = (
  draft: NotifierDraft
): { channels: Record<string, Record<string, unknown>> } => {
  const channels: Record<string, Record<string, unknown>> = {};

  NOTIFIER_CHANNELS.forEach((channel) => {
    const card = draft[channel.id];
    if (!card) return;
    const body: Record<string, unknown> = { enabled: card.enabled };
    channel.fields.forEach((field) => {
      const value = (card.fields?.[field.name]?.value ?? '').trim();
      if (!field.secret) {
        body[field.name] = value;
      } else if (value) {
        body[field.name] = value;
      }
    });
    channels[channel.id] = body;
  });

  return { channels };
};

export interface TestRequest {
  channel: NotifierChannel;
  target?: string;
  chat_id?: string;
}

/**
 * The `POST /api/notifier/test` body for one card.
 *
 * `target` is **omitted** when the field is empty, not sent as `""`: the backend then
 * resolves the stored setting → env var at call time (§T12), which is what makes
 * "Test the saved webhook without retyping it" work.
 */
export const testRequestFromDraft = (
  channel: NotifierChannel,
  card: ChannelDraft | undefined
): TestRequest => {
  const spec = channelSpec(channel);
  const request: TestRequest = { channel };
  const target = (card?.fields?.[spec.primaryField]?.value ?? '').trim();
  if (target) request.target = target;
  if (channel === 'telegram') {
    const chatId = (card?.fields?.chat_id?.value ?? '').trim();
    if (chatId) request.chat_id = chatId;
  }
  return request;
};

/** `••••4f2a · settings` for the "saved" hint; `''` when nothing is stored. */
export const describeStoredCredential = (field: ChannelFieldDraft | undefined): string => {
  if (!field?.set) return '';
  const mask = field.mask ? `${field.mask} · ` : '';
  return `${mask}${field.source ?? 'saved'}`;
};

/* ---------------------------------------------------------------------------
 * The Test button's verdict (§T19 acceptance b)
 * -------------------------------------------------------------------------*/

export type TestOutcomeKind =
  | 'delivered' // the provider accepted it
  | 'rejected' // the provider answered, and said no (401, 404, 400…) — show its words
  | 'unreachable' // no HTTP answer at all: DNS, refused, timeout
  | 'unsupported'; // our own API has no /api/notifier/test — a §T22 "not reported", not a failure

export interface TestOutcome {
  kind: TestOutcomeKind;
  ok: boolean;
  /** One line for the card. */
  headline: string;
  /**
   * The provider's OWN error text, verbatim (`Unknown Webhook`, `Unauthorized`,
   * `invalid request: …`). Empty on success or when the failure was not the provider's.
   */
  providerError: string;
  /** Raw provider body / HTTP note, for the `<details>` block. */
  detail: string;
  status: number | null;
  latencyMs: number | null;
  /** `argument` means the value typed into the card was used, not the saved one. */
  targetSource: string | null;
}

/**
 * Turn `POST /api/notifier/test`'s answer into the card's verdict.
 *
 * The rule this function exists to enforce: **never say "sent" unless the backend said
 * `ok: true`, and never replace a provider message with our own.** Before §T12 a Discord
 * 401 and a success both read as "sent"; §T19 acceptance (b) is that the provider's text
 * reaches the screen, so `providerError` is passed through untouched and only the
 * *headline* is phrased by us.
 *
 * `httpStatus` is the status of the **API call itself** (optional). It only matters when
 * the body is not a test result: a 404 means this backend has no test route yet (§T18/§T12
 * unmerged), which is reported as `unsupported` — an absence, not a provider failure.
 */
export const describeTestResult = (
  result: NotifierTestResult | null | undefined,
  httpStatus?: number | null
): TestOutcome => {
  const latencyMs = typeof result?.latency_ms === 'number' ? result.latency_ms : null;
  const latencyText = latencyMs === null ? '' : ` in ${latencyMs.toLocaleString('en-US')} ms`;

  if (!result || typeof result !== 'object') {
    const code = typeof httpStatus === 'number' ? httpStatus : null;
    // 404/405 from our own API: the route is not there. Saying "Discord failed" here would
    // blame a transport that was never called.
    if (code === 404 || code === 405) {
      return {
        kind: 'unsupported',
        ok: false,
        headline: `The backend has no test endpoint (HTTP ${code}) — read the provider status from a saved credential instead.`,
        providerError: '',
        detail: '/api/notifier/test is missing on this build (§T12).',
        status: null,
        latencyMs: null,
        targetSource: null,
      };
    }
    return {
      kind: 'unreachable',
      ok: false,
      headline:
        code === null
          ? 'No answer from the backend — is it running?'
          : `The backend answered HTTP ${code} without a result.`,
      providerError: '',
      detail: '',
      status: null,
      latencyMs: null,
      targetSource: null,
    };
  }

  const ok = result.ok === true;
  const status = typeof result.status === 'number' ? result.status : null;
  const providerError = (result.error ?? '').trim();
  const detail = (result.detail ?? '').toString().trim();
  const targetSource = result.target_source ?? null;
  const channel = (result.channel || '').trim();

  if (ok) {
    return {
      kind: 'delivered',
      ok: true,
      headline: `Delivered — HTTP ${status ?? 200}${latencyText}`,
      providerError: '',
      detail,
      status,
      latencyMs,
      targetSource,
    };
  }

  if (status !== null) {
    // The provider answered and refused. Its words lead; our phrasing is the label.
    return {
      kind: 'rejected',
      ok: false,
      headline: `${channel || 'The provider'} rejected it — HTTP ${status}${latencyText}`,
      providerError: providerError || detail || `HTTP ${status}`,
      detail,
      status,
      latencyMs,
      targetSource,
    };
  }

  // No HTTP status at all: nothing answered, so the message is a config/network one
  // (a missing webhook, a refused connection, a timeout).
  return {
    kind: 'unreachable',
    ok: false,
    headline: providerError ? 'Could not send — the provider answered nothing' : 'Could not send',
    providerError: providerError || 'no error text was returned',
    detail,
    status: null,
    latencyMs,
    targetSource,
  };
};

/** Where the tested value came from, in words (`''` when the backend did not say). */
export const describeTargetSource = (source: string | null | undefined): string => {
  switch ((source ?? '').trim()) {
    case 'argument':
      return 'the value typed in this card (not saved)';
    case 'settings':
      return 'the saved setting';
    case 'env':
      return 'the environment variable (.env)';
    default:
      return '';
  }
};

/* ---------------------------------------------------------------------------
 * Rules (§T18) and the dispatch log
 * -------------------------------------------------------------------------*/

const isObjectLike = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * §T22 for `GET /api/notifier/rules`: a present array is authoritative — including `[]`,
 * which means "this backend looked and there are no rules". `null` means the endpoint is
 * absent (a pre-§T18 build answering 404/405), and the panel says so instead of rendering
 * an empty matrix that looks like "nothing configured".
 *
 * The payload is accepted in several shapes on purpose: §T18 is not merged yet and the
 * only promise the card makes is "a rule added through the API appears without a rebuild",
 * so a bare array and a `{rules: […]}` wrapper both hydrate.
 */
export const readRules = (payload: unknown, httpStatus?: number | null): NotifierRule[] | null => {
  if (typeof httpStatus === 'number' && (httpStatus === 404 || httpStatus === 405)) return null;
  if (Array.isArray(payload)) return payload.filter(isObjectLike) as NotifierRule[];
  const body = payload as NotifierRulesPayload | null | undefined;
  if (Array.isArray(body?.rules)) return body!.rules!.filter(isObjectLike) as NotifierRule[];
  // A 200 whose body we do not understand is "not reported", never "zero rules".
  return null;
};

/**
 * §T22 for `GET /api/notifier/log`, with the same three shapes plus `{log: […]}`. A
 * present-but-empty array is the authoritative "nothing has been dispatched", which is a
 * real answer on a fresh install.
 */
export const readLog = (payload: unknown, httpStatus?: number | null): NotifierLogEntry[] | null => {
  if (typeof httpStatus === 'number' && (httpStatus === 404 || httpStatus === 405)) return null;
  if (Array.isArray(payload)) return payload.filter(isObjectLike) as NotifierLogEntry[];
  const body = payload as NotifierLogPayload | null | undefined;
  if (Array.isArray(body?.entries)) return body!.entries!.filter(isObjectLike) as NotifierLogEntry[];
  if (Array.isArray(body?.log)) return body!.log!.filter(isObjectLike) as NotifierLogEntry[];
  return null;
};

/** The trigger a rule fires on, as the API spelled it (never invented from a label). */
export const ruleTrigger = (rule: NotifierRule): string => (rule?.trigger ?? '').toString().trim();

/** A rule's knobs as a plain object, so a missing/odd shape cannot crash the matrix. */
export const ruleKnobs = (rule: NotifierRule): Record<string, unknown> =>
  isObjectLike(rule?.knobs) ? (rule.knobs as Record<string, unknown>) : {};

/** `New item in brand(s)` for a known trigger; the raw id for one this build has not met. */
export const describeRuleTrigger = (rule: NotifierRule): string => {
  const trigger = ruleTrigger(rule);
  const spec = triggerSpec(trigger);
  return spec?.label || (rule?.label ?? '').toString() || trigger || 'unnamed trigger';
};

/** `¥3,000` / `10%` / a list, for one knob value. Used by `describeRuleKnobs`. */
const knobText = (raw: unknown, unit?: string): string => {
  if (Array.isArray(raw)) {
    return raw
      .map((entry) => (entry === null || entry === undefined ? '' : String(entry)))
      .filter(Boolean)
      .join(', ');
  }
  if (typeof raw === 'number') {
    const digits = raw.toLocaleString('en-US');
    return unit ? `${unit === '¥' ? '¥' : ''}${digits}${unit === '¥' ? '' : unit}` : digits;
  }
  if (typeof raw === 'boolean') return raw ? 'on' : '';
  return String(raw ?? '').trim();
};

/**
 * One line of knobs for a matrix row, e.g. `¥3,000 or 10%`, `a brand, anchorline`.
 *
 * It reads §T18's knob names first, then falls back to a generic rendering of whatever
 * the object holds. That fallback is the point: an unknown or renamed trigger still shows
 * its settings instead of an empty cell, so the matrix reflects the API rather than a
 * guess about it.
 */
export const describeRuleKnobs = (rule: NotifierRule): string => {
  const knobs = ruleKnobs(rule);
  const spec = triggerSpec(ruleTrigger(rule));
  const parts: string[] = [];

  if (spec) {
    spec.knobs.forEach((knob) => {
      const raw = knobs[knob.name];
      if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) return;
      if (Array.isArray(raw) && raw.length === 0) return;
      const text = knobText(raw, knob.unit);
      if (text) parts.push(text);
    });
  }

  if (parts.length === 0) {
    Object.entries(knobs).forEach(([key, raw]) => {
      if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) return;
      if (Array.isArray(raw) && raw.length === 0) return;
      const text = knobText(raw);
      if (text) parts.push(`${key}: ${text}`);
    });
  }

  return parts.join(' · ');
};

/**
 * The body `POST /api/notifier/rules` receives: the whole matrix as one document.
 *
 * §T18 is not merged, so the panel cannot assume a per-row path or a PATCH verb. One
 * document round-trip is the smallest contract that satisfies acceptance (c) — "the matrix
 * round-trips against /api/notifier/rules" — and it is still the shape that card describes
 * (a rules collection, not one route per rule).
 */
export const rulesPayloadFromRules = (
  rules: NotifierRule[],
  confirmClear = false
): { rules: NotifierRule[]; confirm_clear?: true } => {
  const body: { rules: NotifierRule[]; confirm_clear?: true } = {
    rules: rules.map((rule) => ({ ...rule })),
  };
  // §T48: only an explicitly confirmed clear carries the flag. A normal save's body is
  // exactly what it was before this card, so nothing else about the contract moved.
  if (confirmClear) body.confirm_clear = true;
  return body;
};

/* ---------------------------------------------------------------------------
 * A `list` knob's draft ↔ array pair (§T48)
 *
 * A list knob is stored as an **array** (§T18 keeps brand / keyword lists as JSON) and
 * edited as one comma-separated line. Splitting that line into the array on every
 * keystroke is what made a comma impossible to type: `"anchorline,"` splits to
 * `["anchorline", ""]`, the empty tail is dropped, and a controlled input rebuilt from the
 * array re-renders as `"anchorline"` — the comma is destroyed by the keystroke that typed it,
 * so the second brand can never be entered.
 *
 * So the component keeps a local **draft string** and commits it on blur / Enter (§T21's
 * `ColumnCountInput`). These two functions are the commit and the seed, kept here, pure,
 * because that is the half `npm run test:utils` can pin with no DOM.
 * -------------------------------------------------------------------------*/

/** One entry as the user means it; blank entries are not brands. */
const listEntry = (value: unknown): string =>
  (value === null || value === undefined ? '' : String(value)).trim();

/**
 * A list knob's stored value → the text the input shows.
 *
 * Accepts the array the matrix posts *and* a plain string, which is what a hand-written
 * `curl` or an older row may hold (and what `describeRuleKnobs()` already renders). A
 * missing knob seeds `''`, never `"undefined"`.
 */
export const draftFromListItems = (value: unknown): string => {
  if (Array.isArray(value)) return value.map(listEntry).filter(Boolean).join(', ');
  return listEntry(value).replace(/\s*\n\s*/g, ', ');
};

/**
 * The draft a user typed → the array to store. This is the **commit**, not the keystroke:
 * only here does an empty entry disappear, so `"anchorline,"` can sit in the field while it is
 * being typed and still commit as `["anchorline"]`.
 *
 * A comma **or a newline** separates entries — the knob's help text promises both. Entries
 * are de-duped case-insensitively (two spellings of one brand are one brand, the §T47
 * lesson) while the first spelling the user typed is what is kept. `[]` means "no filter",
 * which the caller turns into an absent knob via `updateKnob`.
 */
export const listItemsFromDraft = (draft: string): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  String(draft ?? '')
    .split(/[,\n]/)
    .map(listEntry)
    .forEach((entry) => {
      if (!entry) return;
      const key = entry.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      out.push(entry);
    });
  return out;
};

/**
 * A fresh, disabled rule for the trigger's "add" button.
 *
 * Disabled on purpose: §T18's first acceptance criterion is that a disabled rule never
 * dispatches, so a half-filled row the user has not finished editing must not start
 * pushing to their phone.
 */
export const newRuleFor = (trigger: NotifierTriggerKind): NotifierRule => ({
  trigger,
  enabled: false,
  channels: [],
  knobs: {},
});

/* ---------------------------------------------------------------------------
 * The log's presentation
 * -------------------------------------------------------------------------*/

export type LogStatusKind = 'sent' | 'rejected' | 'suppressed' | 'unknown';

export interface LogRow {
  id: string;
  at: string;
  channel: string;
  trigger: string;
  status: LogStatusKind;
  statusLabel: string;
  /** Why it did not go out, verbatim from the backend (provider text or suppression reason). */
  reason: string;
  title: string;
  brand: string;
  platform: string;
  price: number | null;
  itemUrl: string;
  httpStatus: number | null;
}

const text = (value: unknown): string => (value === null || value === undefined ? '' : String(value)).trim();

/**
 * Classify one dispatch record.
 *
 * `suppressed` is the interesting state for §T18: quiet hours and the dedupe window **log
 * but do not send**, and keeping that distinct from "failed" is what stops "why did
 * nothing arrive?" from becoming a debugging session. An explicit
 * `suppressed`/`status`/`ok` from the backend always wins over our inference from `error`.
 */
export const classifyLogEntry = (entry: NotifierLogEntry): LogStatusKind => {
  if (entry?.suppressed === true) return 'suppressed';
  const status = text(entry?.status).toLowerCase();
  if (status === 'suppressed' || status === 'skipped' || status === 'deduped' || status === 'quiet_hours') {
    return 'suppressed';
  }
  if (status === 'failed' || status === 'error' || status === 'rejected') return 'rejected';
  if (status === 'sent' || status === 'delivered' || status === 'ok') return 'sent';
  if (entry?.ok === true) return 'sent';
  if (entry?.ok === false) return 'rejected';
  if (text(entry?.error)) return 'rejected';
  return 'unknown';
};

const LOG_STATUS_LABELS: Record<LogStatusKind, string> = {
  sent: 'sent',
  rejected: 'provider refused',
  suppressed: 'suppressed',
  unknown: 'not reported',
};

/** `2026-11-05 13:08:39` (SQLite) or an ISO string → a local `MMM d, HH:mm` stamp. */
export const formatLogStamp = (value: string | null | undefined): string => {
  const raw = text(value);
  if (!raw) return '';
  // SQLite text has no `T`; make it ISO-like and mark it UTC, as the rest of the app does.
  const iso = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return raw;
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

/** Milliseconds for a stamp, or `null` when it cannot be parsed. */
const stampMs = (row: LogRow): number | null => {
  const ms = Date.parse(row.at);
  return Number.isNaN(ms) ? null : ms;
};

/**
 * Normalise the log for rendering: newest first, capped.
 *
 * Sort on the parsed timestamp, and keep server order for anything unparseable — an entry
 * with a stamp this build cannot read keeps its place instead of being sorted as 1970.
 */
/* ---------------------------------------------------------------------------
 * The message preview
 * -------------------------------------------------------------------------*/

/**
 * One previewed line: what the *server* rendered, not what this file guesses.
 *
 * §T19 deferred this panel until §T18's `rules.render()` existed, for a good reason:
 * a preview built independently would sooner or later disagree with the real message,
 * which is the one thing a preview must never do. So the only inputs here are fields
 * the backend actually produced (`payload.headline`, `price_str`, `item_url`), taken
 * from a real dispatch record in `notifier_log`, or from a rule's knobs when nothing
 * has been sent yet — in which case the preview says so instead of inventing a sample.
 */
export interface PreviewLine {
  /** The single line every channel can print (`rules.render().headline`). */
  headline: string;
  priceText: string;
  brand: string;
  title: string;
  platform: string;
  url: string;
}

/**
 * Read the rendered payload of the newest log entry for `trigger`.
 *
 * Returns `null` when nothing has been dispatched for that trigger yet — the caller
 * renders "no message yet, enable the rule and wait for a match" rather than a mock.
 */
export const previewFromLog = (
  entries: NotifierLogEntry[] | null | undefined,
  trigger: string
): PreviewLine | null => {
  // Newest first is the API's order, so the first hit is the most recent message —
  // which is the one worth previewing.
  const entry = (entries ?? []).find((row) => text(row?.trigger) === trigger);
  if (!entry) return null;
  const payload = isObjectLike(entry.payload) ? (entry.payload as Record<string, unknown>) : {};
  const headline = text(payload.headline);
  if (!headline) return null;
  return {
    headline,
    priceText: text(payload.price_str),
    brand: text(payload.brand_name) || text(entry.brand_name),
    title: text(payload.title) || text(entry.title),
    platform: text(payload.platform) || text(entry.platform),
    url: text(payload.item_url) || text(entry.item_url),
  };
};

/* ---------------------------------------------------------------------------
 * The log's presentation
 * -------------------------------------------------------------------------*/

export const logRows = (entries: NotifierLogEntry[] | null | undefined, limit = 50): LogRow[] => {
  const rows = (entries ?? []).map((entry, index) => {
    const kind = classifyLogEntry(entry);
    return {
      row: {
        id: `${text(entry?.id) || `row-${index}`}`,
        at: formatLogStamp((entry?.created_at ?? entry?.dispatched_at) as string | null | undefined),
        channel: text(entry?.channel),
        trigger: text(entry?.trigger),
        status: kind,
        statusLabel: LOG_STATUS_LABELS[kind],
        reason: text(entry?.error) || text(entry?.reason),
        title: text(entry?.title),
        brand: text(entry?.brand_name),
        platform: text(entry?.platform),
        price: typeof entry?.price === 'number' ? entry.price : null,
        itemUrl: text(entry?.item_url),
        httpStatus: typeof entry?.http_status === 'number' ? entry.http_status : null,
      } as LogRow,
      index,
    };
  });

  return rows
    .sort((a, b) => {
      const at = stampMs(a.row);
      const bt = stampMs(b.row);
      if (at === null || bt === null || at === bt) return a.index - b.index;
      return bt - at;
    })
    .map(({ row }) => row)
    .slice(0, Math.max(0, limit));
};
