import type { FeedWindowAge } from "./utils/feedWindowAge";
import type { LastPullPayload } from "./utils/lastPull";
// Re-exported so a component can take the contract from `types.ts` like every other field
// of `ScanStatusPayload` (`ScanBanner.tsx` imports it from here).
export type { LastPullPayload };

export type PlatformType = 'mercari' | 'rakuten' | '2ndstreet' | 'ragtag' | 'kindal' | 'trefac' | 'vector_park' | 'bazzstore';

// The concrete per-listing category buckets. A listing may have no resolvable
// category (e.g. Mercari search cards), in which case its `category` is '' and the
// UI hides the category entirely.
export type ListingCategory = 'outerwear' | 'tops' | 'pants' | 'footwear' | 'accessories';

/**
 * The category FILTER's selection (TASKS.md §T53).
 *
 * This used to be `'all' | ListingCategory` — one value, driven by six single-select
 * pills. The user asked for checkboxes, so the filter is now a *set*: `selectedCategories`
 * is a `ProductCategory[]` where an empty array means "no category constraint" (exactly
 * what `'all'` used to mean). `'all'` is kept only as the back-compatible alias of a
 * single-value reader, because `'all'` was never a listing's category — it is the
 * *All Items* checkbox, whose state is **derived** and never stored:
 * `isAllCategoriesChecked(selectedCategories)` (`src/utils/productCategories.ts`).
 *
 * The set algebra — the All-Items equivalence, the tick/untick of one box, the collapsed
 * summary and the row predicate — lives in `src/utils/productCategories.ts` and is
 * pinned by `productCategories.test.ts`.
 */
export type ProductCategory = 'all' | ListingCategory;

export type ViewMode = 'grid' | 'list' | 'compact';

/**
 * A display currency (TASKS.md §T53). Prices are stored in JPY, which stays the base and
 * the default; every other code is a *target* the base is converted INTO, chosen from the
 * burger menu's one currency dropdown (§T113 — it used to be two dropdowns, in the toolbar and
 * in Options → Currency) and persisted under `fi_fx_target_v2`.
 *
 * The pair is fetched from `open.er-api.com/v6/latest/JPY`, whose `rates` map carries all
 * of them, so adding a currency is a value here plus a label — not new infrastructure.
 */
export type Currency =
  | 'JPY'
  | 'HKD'
  | 'USD'
  | 'EUR'
  | 'GBP'
  | 'CNY'
  | 'KRW'
  | 'TWD';

/** A convert-from/convert-to pair. JPY is always the base (§T53). */
export type CurrencyPair = { base: 'JPY'; target: Currency };

/**
 * Feed sort modes (TASKS.md §T23, listed-date sort §T20).
 *
 * `brand-roundrobin` shares a single-platform page between brands ("newest row of each
 * brand, then the next of each") instead of leading with the loudest scan batch —
 * `first_seen_at` is discovery time, and one scan target is one burst. See
 * `src/utils/interleave.ts`; the mixed "All platforms" feed keeps its own ordering.
 *
 * The two "newest" modes are deliberately distinct, because only one of them knows a
 * real listing date:
 *
 * - `listed-desc` — labelled "Newest first", sorts by the marketplace's own posted date
 *   (`postedAt`, Mercari's `created` / 出品日). Rows without one fall back to `firstSeenAt`,
 *   i.e. discovery time; they are never treated as the oldest or the newest thing in the feed.
 *   See `compareListedDesc()` in `src/utils/interleave.ts`.
 *
 * Rakuten and the consignment stores publish no date on their cards, so their rows always
 * take the `firstSeenAt` fallback. Whether to read their item pages for one is §T20's third
 * open question, and the answer recorded here is **no**:
 *
 * - the card markup carries no date field at all (measured 2026-10-28, TASKS.md §T20), so a
 *   date can only come from one item-page load per row;
 * - that is ~5,005 rakuten rows plus every consignment row, i.e. thousands of `polite_sleep`
 *   paced loads against the same hosts the sweep already has to be polite to — a crawl
 *   budget change, not a UI change;
 * - Mercari, which does carry the value in its search payload, already fills it for free, so
 *   the listed sort is honest and useful on the platform that owns most rows today.
 *
 * Existing blank rows stay blank and are counted in the `N/M dated` indicator beside the sort
 * control, so the UI never claims a recency it does not have. Revisit this if a card ever
 * exposes a date, or if the consignment stores add one to their list payload.
 */
/*
 * §T93 removed `discount-desc` ("Biggest Price Drops") from this union together with its menu
 * entry. It ranked by a *percentage* of two columns (`original_price` / `price`), which is not
 * an order the server can put in an `ORDER BY` — and every order is the server's now. A value
 * persisted by an older build is dropped by `toFeedSortKey()`, whose allow-list is
 * `SORT_KEYS` (`src/utils/sortOptions.ts`), so no stale choice can reach the feed and render
 * an unselected `<select>`.
 */
export type FeedSortKey =
  | 'listed-desc'
  | 'listed-asc'
  | 'price-asc'
  | 'price-desc'
  | 'unseen-first'
  | 'brand-roundrobin';

export interface ListingItem {
  id: string;
  itemKey: string;
  platform: PlatformType;
  brandName: string;
  title: string;
  japaneseTitle?: string;
  price: number;
  originalPrice?: number;
  itemUrl: string;
  imageUrl: string;
  condition: string;
  size: string;
  category: ListingCategory | '';
  postedAt?: string; // ISO string: real marketplace listing date when available
  firstSeenAt: string; // ISO string
  lastSeenAt: string;
  sellerName?: string;
  storeLocation?: string;
  isSold?: boolean;
  notes?: string;
  isSeen?: boolean;
}

export interface PlatformConfig {
  id: PlatformType;
  name: string;
  shortName: string;
  /** Single-character marker shown on compact cards (first letter of the platform name). */
  initial: string;
  color: string;
  badgeBg: string;
  badgeBorder: string;
  badgeText: string;
  iconName: string;
}

export interface PendingCaptcha {
  token: string;
  platform: string;
  url: string;
  challenge_url: string;
  created_at: string;
}

/**
 * Why the backend skipped a target. Mirrors the REASON_* constants in
 * python_app/scrapers/base.py and the reason field of /api/scan/status.
 */
export type WafBlockReason =
  | 'access_denied'
  | 'challenge_not_allowed'
  | 'challenge_timeout'
  | 'cancelled'
  | 'rechallenged_after_ack'
  | 'unspecified';

/** A target the backend skipped, with the reason (from /api/scan/status). */
export interface BlockedTarget {
  platform: string;
  url: string;
  reason?: WafBlockReason | string;
}

/**
 * What the app knows about the Python backend's reachability (§T51), as the Options page reads
 * it. Declared here rather than inline in `App.tsx` since §T178 lifted that page into
 * `components/OptionsPage.tsx` and the two halves have to agree on the shape: the app writes it
 * (the mount check, the re-check, every feed sync) and the page only renders it.
 */
export interface BackendStatus {
  connected: boolean;
  checking: boolean;
  message: string;
  stats?: {
    total_brands: number;
    total_targets: number;
    total_listings: number;
    price_drops: number;
  };
}

export interface ScanProgress {
  isScanning: boolean;
  currentPlatform: string;
  progressPercent: number;
  itemsFound: number;
  newCount: number;
  priceDropCount: number;
  blocked: number;
  awaitingCaptcha: PendingCaptcha | null;
  blockedTargets: BlockedTarget[];
  /**
   * Per-platform scan state (TASKS.md §T30), already classified. Empty when the
   * backend has answered nothing at all about its targets — never a guess.
   */
  platforms: PlatformScanState[];
}

/**
 * One platform's scan state as the backend reports it (TASKS.md §T30).
 *
 * The point of these numbers is to separate three situations that used to look
 * identical in the feed (§T29: 23,291 rows, all Mercari, while five platforms had
 * never once completed a sweep):
 *
 * - scanned and yielding rows,
 * - scanned, completed, and stored **zero** rows (thin inventory, a relevance gate
 *   that dropped everything, a parked store, …),
 * - never scanned at all (`targets.last_scanned_at IS NULL` on every target).
 *
 * Every field is optional because the client must never invent a claim: a missing
 * count classifies as `unknown`, which the UI renders as "state not reported"
 * instead of a made-up zero.
 */
export interface PlatformScanStatus {
  platform: string;
  /** Active targets for this platform. */
  targets?: number | null;
  /** Targets that have ever finished a scan (`last_scanned_at IS NOT NULL`). */
  targets_scanned?: number | null;
  /** Targets never scanned. `targets - targets_scanned`, if the backend sends it. */
  targets_never_scanned?: number | null;
  /** Newest `last_scanned_at` for this platform (naive UTC text or ISO). */
  last_scanned_at?: string | null;
  /** Rows this platform holds in the DB (not just the loaded page / feed window). */
  listings?: number | null;
  /** Targets the anti-bot guard skipped for this platform in the current scan. */
  blocked?: number | null;
  /**
   * The backend's own verdict, if it ships one. Only consulted when the counts
   * cannot decide — `classifyPlatformScanState()` re-derives from the numbers so
   * the label can never overstate what the backend actually measured.
   */
  state?: string;
}

export type PlatformScanStateKind =
  | 'yielding' // scanned, and rows exist
  | 'empty' // scanned, and nothing was stored
  | 'never_scanned' // no target has ever finished a scan
  | 'parked' // intentionally not scanned (config.DISABLED_PLATFORMS)
  | 'unknown'; // the payload did not say enough

/** A classified per-platform scan state — what the banner and the pills render. */
export interface PlatformScanState {
  platform: string;
  kind: PlatformScanStateKind;
  targets: number | null;
  targetsScanned: number | null;
  lastScannedAt: string | null;
  listings: number | null;
  /** Targets the anti-bot guard skipped for this platform in the current scan. */
  blocked: number;
}

/**
 * The `progress` object of GET /api/scan/status (python_app/worker.py
 * CURRENT_SCAN_PROGRESS, plus the route's live `awaiting_captcha` / `blocked`
 * overrides in python_app/app.py).
 */
export interface ScanStatusProgress {
  status?: string;
  scanned?: number;
  total?: number;
  new?: number;
  drops?: number;
  blocked?: number;
  awaiting_captcha?: PendingCaptcha | null;
  blocked_targets?: BlockedTarget[];
  started_at?: string;
}

/**
 * The whole GET /api/scan/status payload. `is_running` is the worker's
 * per-process lock, so it is false for a scan running in a separate
 * `worker.py` daemon (that case only shows up through the file-backed
 * `awaiting_captcha` bridge).
 */
export interface ScanStatusPayload {
  is_running?: boolean;
  progress?: ScanStatusProgress | null;
  captcha_policy?: boolean;
  vnc_url?: string;
  display?: string;
  disabled_platforms?: string[];
  /**
   * Per-platform scan state (§T30). This is the field the backend card adds; the
   * client also feeds the same array from `/api/targets` + `/api/listings/count`
   * while that card is unmerged (see `platformScanStatesFromTargets()`), so both
   * sources run through `classifyPlatformScanState()` — one shape, one classifier.
   *
   * **Presence is meaningful** (§T22): an *empty* array means "the server looked and
   * found no scannable platform", and replaces whatever the client had. `undefined`
   * (field absent) means "this backend does not report it", which is the only case
   * where a fallback source may fill it in.
   */
  platforms?: PlatformScanStatus[];
  /**
   * When the newest pull **finished**, globally and per platform (§T68).
   *
   * The field is optional for the same reason `platforms` is: an older backend does not
   * send it. `undefined` therefore means "this backend does not report it" and the banner
   * says `unknown` — it must never fall back to a browser clock, because that is exactly
   * the plausible-but-wrong number this card removed.
   */
  last_pull?: LastPullPayload;
}

export interface ExchangeRateInfo {
  rate: number;
  lastUpdated: string;
  source: string;
  isFetching?: boolean;
}

/* ===========================================================================
 * Notifier (TASKS.md §T12 settings/test, §T18 rules/log, §T19 the UI)
 *
 * The whole reason this surface exists is a negative one: before §T12 a bad
 * Discord webhook printed `sent` and a 401 was indistinguishable from a success.
 * So every type below keeps **the provider's own words** (`status`, `error`,
 * `detail`) instead of collapsing them into a boolean, and every secret stays
 * masked (`"••••4f2a"`) because the API never returns one in clear.
 * =========================================================================*/

/** The three transports `alerts/notifier.py` knows (§T12). */
export type NotifierChannel = 'discord' | 'ntfy' | 'telegram';

/**
 * One credential field as `GET /api/notifier/settings` reports it.
 *
 * `value` is the **mask** for a secret (never the credential) and the real value for a
 * non-secret field such as Telegram's `chat_id`, which the form has to show to be
 * editable. `source` says where the value came from, because "why is it still using
 * the .env webhook?" is otherwise unanswerable from the UI.
 */
export interface NotifierSettingsField {
  label?: string;
  value?: string;
  set?: boolean;
  secret?: boolean;
  source?: 'settings' | 'env' | string | null;
}

/**
 * One required field that has no value, as §T95's health signal names it.
 *
 * `field` is the API's own name (`webhook_url`, `topic`, `bot_token`, `chat_id`) and
 * `label` is the same words the channel form prints, so a banner can say
 * *"no Webhook URL is set"* without inventing a vocabulary of its own.
 */
export interface NotifierHealthMissingField {
  field?: string;
  label?: string;
}

/**
 * §T95: whether an enabled channel can actually send.
 *
 * `state` is derived by the **server** from the same `resolve()` the transports use, so
 * a client never infers it (and can never disagree with what the notifier would do):
 *
 * - `live` — enabled and every required field has a value;
 * - `off` — disabled on purpose; **not a fault**, no banner and no badge (§T95 (e));
 * - `unconfigured` — **enabled with a required field missing**; this is the only state
 *   that raises a banner or counts in the burger badge.
 *
 * Absent when the backend predates §T95 — see `readNotifierHealth()` in
 * `utils/notifierHealth.ts`, which says "not reported" rather than "fine".
 */
export interface NotifierChannelHealth {
  state?: 'live' | 'off' | 'unconfigured' | string;
  problem?: string | null;
  missing?: NotifierHealthMissingField[];
}

/** One channel card: its label, on/off flag, and per-field credentials. */
export interface NotifierChannelSettings {
  label?: string;
  enabled?: boolean;
  /** Every field has a value, i.e. the transport would actually send something. */
  configured?: boolean;
  /** §T95: `enabled` + `configured` stated once, derived, with the field named. */
  health?: NotifierChannelHealth;
  fields?: Record<string, NotifierSettingsField>;
}

/**
 * §T95's top-level roll-up — the number the burger menu's badge prints.
 *
 * It is the **server's** list, not a second count computed in the browser: both the banner
 * and the badge read this, so one can never say "2" while the other says "1".
 */
export interface NotifierHealthSummary {
  unconfigured?: string[];
  unconfigured_count?: number;
}

/** `GET|POST /api/notifier/settings` — always masked on the way out. */
export interface NotifierSettingsPayload {
  channels?: Partial<Record<NotifierChannel, NotifierChannelSettings>>;
  supported?: string[];
  /** Channels touched by the last POST (absent on a GET). */
  saved?: string[];
  /** §T95: enabled-but-unconfigured channels + their count (absent pre-§T95). */
  health?: NotifierHealthSummary;
}

/**
 * `POST /api/notifier/test` — the transport's own report.
 *
 * `ok: false` arrives with **HTTP 200** on purpose (§T12): the provider's status and
 * message are the payload, and a generic 500/401 from our own API would throw away the
 * one thing that makes the failure fixable. `status` is `null` when no HTTP response
 * exists at all (bad host, timeout), in which case `error` is the whole story.
 */
export interface NotifierTestResult {
  ok?: boolean;
  channel?: string;
  status?: number | null;
  latency_ms?: number;
  /** The provider's own error text: Discord's `Unknown Webhook`, Telegram's `description`… */
  error?: string | null;
  /** Raw provider body, capped server-side. Rendered as a technical detail. */
  detail?: string | null;
  /** `argument` (the unsaved value in this request), `settings`, or `env`. */
  target_source?: string | null;
  /** One-line summary the backend renders (`summary()`), when it sends one. */
  message?: string;
  /** A malformed *request* (unknown channel) is a 4xx; the body still matches this shape. */
  supported?: string[];
}

/** The triggers §T18 exposes, in the order the matrix renders them. */
export type NotifierTriggerKind =
  | 'new_brand_item'
  | 'price_drop'
  | 'price_ceiling'
  | 'title_keywords'
  | 'watchlist_price_drop'
  | 'attribute_match'
  | 'new_seller_item'
  | 'scan_health'
  | 'daily_digest';

/**
 * One row of `notifier_rules` (TASKS.md §T18).
 *
 * `knobs` is deliberately loose (`unknown`) at the type level and normalised by
 * `src/utils/notifier.ts`: §T18 stores per-trigger JSON, and a rule added through the API
 * must render without a rebuild — so the reader validates what it needs instead of the
 * type pretending every trigger has the same shape.
 */
export interface NotifierRule {
  id?: number | string;
  trigger?: NotifierTriggerKind | string;
  enabled?: boolean;
  /** Per-rule channel routing; empty means "every configured channel". */
  channels?: string[];
  /** Trigger-specific knobs (brand list, ¥ threshold, keyword lists, quiet hours…). */
  knobs?: Record<string, unknown>;
  /** Human label from the backend, if it ships one. */
  label?: string;
  description?: string;
  /** Dedupe window in hours, when the backend reports it per rule. */
  dedupe_hours?: number | null;
  quiet_hours?: { enabled?: boolean; start?: string; end?: string; tz?: string } | null;
  created_at?: string | null;
  updated_at?: string | null;
  [key: string]: unknown;
}

/** `GET|POST /api/notifier/rules`. */
export interface NotifierRulesPayload {
  rules?: NotifierRule[];
  /** The trigger vocabulary the backend offers, when it advertises one. */
  triggers?: Array<{ trigger?: string; label?: string; description?: string }> | string[];
  supported?: string[];
}

/**
 * `GET /api/notifier/log` — one dispatch record. `notifier_log` doubles as the §T18
 * dedupe key, so a record exists for a *suppressed* dispatch too (that is how "quiet
 * hours ate it" stays visible instead of looking like a missed scan).
 */
export interface NotifierLogEntry {
  id?: number | string;
  /** Naive UTC text from SQLite, or an ISO string. */
  created_at?: string | null;
  dispatched_at?: string | null;
  channel?: string;
  trigger?: string;
  rule_id?: number | string | null;
  status?: string;
  ok?: boolean;
  suppressed?: boolean;
  /** Why it did not go out: quiet hours, dedupe window, channel disabled… */
  reason?: string | null;
  error?: string | null;
  title?: string | null;
  brand_name?: string | null;
  platform?: string | null;
  price?: number | null;
  item_url?: string | null;
  item_key?: string | null;
  dedupe_key?: string | null;
  http_status?: number | null;
  latency_ms?: number | null;
  [key: string]: unknown;
}

/** `GET /api/notifier/log`. */
export interface NotifierLogPayload {
  entries?: NotifierLogEntry[];
  log?: NotifierLogEntry[];
  total?: number;
}

/**
 * The `GET /api/listings/count` payload (TASKS.md §T17, split into two meanings in §T28).
 *
 * - `total` — the `page X of N` denominator. **Platform-scoped**: ask for
 *   `?platform=mercari` and it counts mercari only, because that is what the pager pages.
 * - `by_platform` / `all_total` — the platform pills, "how much exists per platform".
 *   **Platform-agnostic**: they list every platform of the same brand / days window
 *   (parked platforms excluded), whatever `?platform=` asked for. `all_total` is the
 *   "All Platforms" pill's number and always equals `sum(by_platform.values())`.
 */
export interface FeedWindowCount {
  total: number;
  by_platform: Record<string, number>;
  all_total: number;
  /**
   * §T129: rows matching the same filters that were first seen inside the `?new_hours=` window —
   * the banner's `New (24h)` chip. Always present on a §T129 backend (`0` is a real answer);
   * absent on an older one, which the banner renders as "not reported".
   *
   * It is a property of THIS interface, not an extra key read by hand: `searchWindowCount()` is
   * typed on `Partial<FeedWindowCount>`, so a field missing here is silently dropped on the way
   * from the response to the chip — which is exactly how the chip first read the whole-window
   * total (51381) instead of its own count (1169) during the §T129 browser probe.
   */
  new?: number;
  /**
   * §T59: how much history the retained table actually holds, so the `Last 30 days` /
   * `All time` toggle can say *why* the two views look identical instead of leaving it
   * mysterious. Filter-independent on purpose — it answers "how much history exists at
   * all". Absent on a backend older than §T59, which the UI treats as "no claim".
   */
  data?: FeedWindowAge;
}

