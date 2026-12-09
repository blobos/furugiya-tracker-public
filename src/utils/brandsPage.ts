/**
 * The Brands page's pure half (TASKS.md §T74, extended by §T75).
 *
 * §T73 made the brand catalogue a table the user owns and served it over
 * `/api/brands`. §T74 is the screen: a list, an add form that shows what each
 * platform will search *before* saving, and a delete that says what it touches.
 *
 * **§T75 added the other two surfaces to the same page, not to a second one**: editing
 * an existing brand (`PATCH /api/brands/{id}`) and per-platform URL overrides. The
 * form, the platform rows and the validation renderer were refactored into components
 * so add and edit share them — see `components/BrandsPage.tsx`. What lives here is the
 * part that can be pinned offline: {@link overrideStatus} / {@link overrideDraftFromRow}
 * (which rows are hand-written), {@link overridesFromDraft} (what to PATCH), and
 * {@link describeSaveChanges} (what a save actually did).
 * Everything decided here is data-in/data-out — no React, no fetch — so
 * `npm run test:utils` can pin it and the component is left holding only layout
 * and request sequencing.
 *
 * Three rules this module exists to keep, each of which has bitten a card on this
 * board before:
 *
 * 1. **The URL is never computed here.** The API returns the derived URL per
 *    platform (`POST /api/brands/preview` for a draft, the 201 body after a save)
 *    and this module only *classifies and words* it. A second implementation of
 *    the derivation is exactly the drift §T73's acceptance (c) test guards
 *    against — `derive_brand_targets()` is the one source of truth and the
 *    frontend is not allowed a copy.
 * 2. **A blocked keyword is visible, not a toast.** `review_keyword()` answers
 *    `level: "error"` for a bare category word and `level: "warning"` for a
 *    keyword absent from the name; the form renders both beside the field, and
 *    {@link saveBlocker} is what stops the primary button. A toast can be missed,
 *    so nothing here is toast-shaped.
 * 3. **The delete dialog cannot destroy listings by accident.** The counts come
 *    from the API's own pre-write `brand_deletion_impact()`, the listing opt-in
 *    defaults to off, and {@link describeListingDeletion} names the exact row
 *    count so "delete 1,204 listings" is never a checkbox with no number on it.
 */

/* ---------------------------------------------------------------------------
 * The shapes `GET /api/brands` and the brands routes actually serve
 * -------------------------------------------------------------------------*/

import { brandOptionsFromCatalogue, filterBrandOptions } from './brandPicker';

/**
 * One row of `GET /api/brands`. Only the keys this page reads are declared, and
 * every one is optional: an older backend that predates §T73 serves the bare
 * table (no counts), and the page must render that rather than crash.
 */
export interface BrandRow {
  id?: number | null;
  name?: string | null;
  japanese_name?: string | null;
  keyword?: string | null;
  is_active?: boolean | number | null;
  target_count?: number | null;
  listing_count?: number | null;
  /**
   * §T73's `brands.target_url_overrides`, decoded to `{platform: url}` by the API —
   * verified on the real route, not assumed. This is what the edit form pre-fills its
   * override inputs from, so the page needs no second fetch: the catalogue list already
   * carries it.
   */
  target_url_overrides?: Record<string, string> | null;
  /**
   * §T80: the platforms this brand is scanned on, decoded by the API. `[]`/absent means
   * "every platform" — the pre-§T80 shape and the meaning of a stored `NULL` — so a reader
   * must never treat an empty array as "scans nothing".
   */
  platforms?: string[] | null;
  /**
   * §T85: the server's pull context for this brand, so the row can show when it was last
   * pulled and what a Pull would scan without a second request.
   *
   * `last_scanned_at` is `MAX(targets.last_scanned_at)` — naive UTC text — and
   * `scannable_target_count` / `scannable_platforms` are what `run_scan()` would iterate
   * (active rows on non-parked platforms). `pull_state` / `pull_message` are the last pull
   * started in the backend process: `running` | `done` | `failed` | null, and a sentence
   * built from the scan's own result. All optional: a backend that predates §T85 serves
   * none of them, and the page then simply offers the button.
   */
  last_scanned_at?: string | null;
  /**
   * §T105: **when each platform of this brand was last pulled** — `{platform: stamp}`, the
   * same naive-UTC text as `last_scanned_at`, one key per platform that has an active target
   * which has actually been visited.
   *
   * The server computed this all along and discarded it: `brand_scan_summary()`'s grouped
   * statement already keeps `MAX(last_scanned_at)` per platform, and only the brand-wide
   * `max(...)` was leaving the function. So this is not a second query — it is one dict that
   * stopped being thrown away, and it arrives on the same row as `last_scanned_at`.
   *
   * Two absences, both meaningful, and the page must not flatten them:
   *
   * - a platform **missing from the map** but present in `scannable_platforms` has a target
   *   that has never been visited — `describeLastPulled(undefined)` says `Never pulled`,
   *   which is a fact;
   * - a platform with **no active target** is absent from both lists, and its row says
   *   `no_target` and prints no age at all. "Never pulled" there would read as a defect
   *   rather than a statement about a platform the brand simply does not scan.
   *
   * Absent on a backend that predates §T105, which is why the page must read it as a lookup
   * that can miss rather than assume every platform has an entry.
   */
  last_scanned_by_platform?: Record<string, string | null> | null;
  scanned_target_count?: number | null;
  scannable_target_count?: number | null;
  scannable_platforms?: string[] | null;
  pull_state?: string | null;
  pull_message?: string | null;
  pull_started_at?: string | null;
  pull_finished_at?: string | null;
  pull_new_items?: number | null;
  pull_total_targets?: number | null;
  /**
   * §T88: the umbrella link. `parent_id` is the column; `parent_name` and `child_count`
   * are derived by the API (`_attach_families()`), so the page never resolves an id to a
   * name itself. All three are optional: a backend that predates §T88 serves none of
   * them, and every helper below reads `absent` as `root`.
   *
   * **A child inherits nothing** — these fields say who a brand belongs to, never what it
   * searches. `platforms`, `targets` and `keyword` above are the child's own.
   */
  parent_id?: number | null;
  parent_name?: string | null;
  child_count?: number | null;
}

/**
 * One platform row from `derive_brand_targets()`, as served by
 * `POST /api/brands/preview` and by the `POST /api/brands` 201 body.
 *
 * `ok` is the contract: a `false` row always carries a `reason` a user can act
 * on, so the form never shows an empty box with no explanation.
 */
export interface DerivedTarget {
  platform?: string | null;
  url?: string | null;
  label?: string | null;
  ok?: boolean | null;
  reason?: string | null;
  derived?: boolean | null;
  override?: boolean | null;
  /**
   * §T80's three-way answer, computed by the server from the brand's platform set and the
   * stored URLs: `not_scanned` / `pasted` / `derived` / `invalid` / `blocked`. The page
   * only *classifies* it (`overrideStatus`); it never re-derives it, for §T73 (c)'s reason.
   */
  state?: 'not_scanned' | 'pasted' | 'derived' | 'invalid' | 'blocked' | string | null;
  /** §T80: whether this platform is in the brand's set. */
  enabled?: boolean | null;
  /** Present only when another brand already owns this URL. */
  owner_brand_id?: number | null;
}

/** `keyword_review` from `review_keyword()`. */
export interface KeywordReview {
  level?: 'ok' | 'warning' | 'error' | string | null;
  code?: string | null;
  message?: string | null;
}

/** The parts of a `POST /api/brands/preview` answer this page renders. */
export interface BrandPreview {
  brand?: Record<string, unknown> | null;
  platforms?: string[] | null;
  targets?: DerivedTarget[] | null;
  derived?: number | null;
  failed?: number | null;
  keyword_review?: KeywordReview | null;
  warning?: string | null;
  blocking?: boolean | null;
  forced?: boolean | null;
}

/** `DELETE /api/brands/{id}?dry_run=true` — computed before anything is written. */
export interface DeleteImpact {
  brand_id?: number | null;
  name?: string | null;
  already_deleted?: boolean | null;
  targets?: number | null;
  derived_targets?: number | null;
  curated_targets?: number | null;
  listings?: number | null;
  targets_deleted?: number | null;
  listings_deleted?: number | null;
  listings_kept?: number | null;
  /**
   * §T88: direct children the delete **detaches** (never deletes). `children` is the
   * pre-write count the dialog and a dry run both read; `children_detached` is what the
   * write actually did, so a second DELETE honestly answers 0.
   */
  children?: number | null;
  children_detached?: number | null;
  dry_run?: boolean | null;
  deleted?: boolean | null;
}

const text = (value: unknown): string =>
  value === null || value === undefined ? '' : String(value).trim();

/** `1234` -> `1,234`; anything unusable -> `0`. Kept local so no locale surprises. */
export const formatCount = (value: unknown): string => {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return '0';
  return Math.trunc(n).toLocaleString('en-US');
};

/** A plural formed by appending a suffix: `plural(1,'target','s')` -> `target`. */
const plural = (n: number, one: string, suffix: string): string => `${one}${n === 1 ? '' : suffix}`;

/**
 * Pick one of two whole words, for the irregular cases a suffix cannot express.
 *
 * `plural()` above appends (`target` + `s`), which is right for nouns and wrong
 * for verbs: `plural(2, 'has', 'have')` would produce `hashave`. The tally line
 * needs "1 has no URL" / "2 have no URL", so this chooses instead of appending.
 * (The first version of this called `plural()` for the verb and the test caught
 * it — `brandsPage.test.ts` pins both sentences.)
 */
const pick = (n: number, one: string, many: string): string => (n === 1 ? one : many);

/* ---------------------------------------------------------------------------
 * (a) The list, and the box that narrows it
 * -------------------------------------------------------------------------*/

/**
 * The search box over the catalogue.
 *
 * Deliberately **not** a new matcher: `brandPicker.ts` already owns the one
 * search rule for `/api/brands` rows (case-folded, Latin *or* Japanese spelling,
 * surrounding whitespace insignificant) and §T55 pinned it with 60+ assertions.
 * A second fuzzy matcher over the same rows would be a second set of spelling
 * rules for one catalogue, and the two would drift the first time either changed.
 * So this filters the `GET /api/brands` response through `brandOptionsFromCatalogue()`
 * and `filterBrandOptions()`, then keeps the rows whose name survived.
 *
 * Matching is on **name and Japanese name only** — the same two fields the
 * picker searches — so a query cannot hit a brand because its *keyword* contains
 * the text; the keyword is a search term, not an identity.
 */
export const filterBrandRows = (rows: BrandRow[] | null | undefined, query: string): BrandRow[] => {
  const list = Array.isArray(rows) ? rows : [];
  const needle = text(query).toLowerCase();
  if (!needle) return list;
  const options = brandOptionsFromCatalogue(list);
  const surviving = new Set(filterBrandOptions(options, query).map((option) => option.folded));
  if (surviving.size === 0) return [];
  return list.filter((row) => surviving.has(text(row?.name).toLowerCase()));
};

/**
 * The line under the list: how many brands there are, and how many the box is
 * showing. "50 of 67" is the fact that tells a user the filter is doing
 * something; a bare count leaves "did that do anything?" to be guessed.
 */
export const describeBrandList = (shown: number, total: number, query: string): string => {
  const trimmed = text(query);
  const totalLabel = `${formatCount(total)} ${plural(total, 'brand', 's')}`;
  if (!trimmed) return `${totalLabel} in the catalogue`;
  return `${formatCount(shown)} of ${totalLabel} match “${trimmed}”`;
};

/* ---------------------------------------------------------------------------
 * (b)/(c) The per-platform rows, classified
 * -------------------------------------------------------------------------*/

/**
 * One platform row's state — the classifier the card asks for, applied to the
 * server's own answer. It never recomputes a URL:
 *
 * - `overridden` — an explicit per-platform URL won over derivation
 *   (`override: true`). §T73 stores these; this card only *reports* them, and
 *   editing them is §T75.
 * - `derived`    — the URL the seeder would write (`ok: true`).
 * - `blocked`    — derivation produced no URL (`ok: false`) and `reason` says
 *   why. Named "blocked" rather than "failed": a brand with no Mercari id or
 *   keyword has not failed, it simply cannot derive that one, and the brand is
 *   still worth saving for the other platforms.
 */
export type TargetState = 'derived' | 'overridden' | 'blocked';

export const classifyTarget = (target: DerivedTarget | null | undefined): TargetState => {
  if (target?.override === true) return 'overridden';
  if (target?.ok === true) return 'derived';
  return 'blocked';
};

/** Short label for the state pill. Words, not colour alone (§T33/§T54's rule). */
export const targetStateLabel = (state: TargetState): string => {
  if (state === 'overridden') return 'override';
  if (state === 'derived') return 'derived';
  return 'no URL';
};

/**
 * The explanation line beside one platform row.
 *
 * A derived row also shows the URL itself (the caller renders it as a code
 * line); this is the *reason*, which is why a blocked row is never a blank box —
 * its text is the server's own `reason`.
 */
export const describeTargetRow = (target: DerivedTarget | null | undefined): string => {
  const state = classifyTarget(target);
  if (state === 'blocked') {
    return text(target?.reason) || 'This platform could not be derived from the brand row.';
  }
  if (state === 'overridden') {
    return 'An explicit override for this platform — derivation was skipped.';
  }
  return 'Derived from the brand row; this is the URL seeding will write.';
};

/** Counts across the platform rows, for the form's summary line. */
export interface TargetTally {
  total: number;
  derived: number;
  overridden: number;
  blocked: number;
  /** §T80: platforms this brand is not scanned on. Neither derived nor failed. */
  notScanned: number;
  /** §T80: platforms whose pasted URL is what gets scanned. */
  pasted: number;
}

export const tallyTargets = (targets: DerivedTarget[] | null | undefined): TargetTally => {
  const list = Array.isArray(targets) ? targets : [];
  const tally: TargetTally = {
    total: list.length,
    derived: 0,
    overridden: 0,
    blocked: 0,
    notScanned: 0,
    pasted: 0,
  };
  list.forEach((target) => {
    // The server's §T80 `state` wins over `classifyTarget()`'s pre-§T80 reading: a
    // `not_scanned` row is `ok: false` and would otherwise be counted as blocked.
    const state = text(target?.state).toLowerCase();
    if (state === 'not_scanned') tally.notScanned += 1;
    else if (state === 'pasted') tally.pasted += 1;
    else tally[classifyTarget(target)] += 1;
  });
  return tally;
};

/**
 * "8 platforms · 7 will be searched · 1 has no URL" — the line above the rows.
 *
 * The blocked count is stated rather than hidden: the brand still saves, but the
 * user has to know that platform will not be scanned. Claiming "8 URLs" when one
 * is empty is the plausible-but-wrong sort of number §T68 removed from the
 * last-pull label.
 */
export const describeTargetTally = (tally: TargetTally): string => {
  const parts = [`${formatCount(tally.total)} ${plural(tally.total, 'platform', 's')}`];
  // `derived` and `pasted` are the two states a row can be scanned in, so they are what
  // "will be searched" counts — the same count `derived` alone used to give, plus the
  // pasted rows §T80 adds. An `overridden` row is a hand-written URL *and* it is scanned;
  // before §T80 it was excluded from this number, so it still is, and it gets its own
  // clause so it is never invisible.
  const searched = tally.derived + tally.pasted;
  if (searched > 0) parts.push(`${formatCount(searched)} will be searched`);
  if (tally.pasted > 0) parts.push(`${formatCount(tally.pasted)} pasted`);
  if (tally.overridden > 0) parts.push(`${formatCount(tally.overridden)} overridden`);
  if (tally.blocked > 0) {
    parts.push(`${formatCount(tally.blocked)} ${pick(tally.blocked, 'has', 'have')} no URL`);
  }
  if (tally.notScanned > 0) {
    // Stated, not hidden: "not scanned" is the user's own model (a brand that lives on
    // only), and a tally that silently omits those rows would read as eight searches.
    parts.push(`${formatCount(tally.notScanned)} not scanned`);
  }
  return parts.join(' · ');
};

/**
 * Whether a preview answer is older than the field it was derived from.
 *
 * The form debounces keystrokes and the answers carry no request id, so a slow
 * answer can land after a newer one. The caller keeps a sequence number; this
 * helper makes the decision testable, and the rule is all-or-nothing: a stale
 * answer is discarded whole, never merged field by field, because a URL from one
 * draft next to a warning from another is worse than showing neither.
 */
export const isStalePreview = (requestSeq: number, latestSeq: number): boolean =>
  requestSeq < latestSeq;

/* ---------------------------------------------------------------------------
 * (d) The keyword review, inline
 * -------------------------------------------------------------------------*/

/**
 * The one-line reason the warning exists, naming the measured case.
 *
 * §T73's `review_keyword()` message is accurate but abstract ("a keyword that
 * names something else quietly searches for the wrong stock"). A user reading a
 * warning needs the concrete story, and the repo has one: a single wrong keyword
 * (a category word) wrote eight bad platform targets and filed 235 rows
 * of *other brands' stock* under one row (§T72). Naming that shape is what
 * turns a warning into a reason to look at the field.
 *
 * This is UI copy, not derivation — a constant so a test can pin it and the
 * component cannot quietly reword it into something vaguer.
 */
export const HENDER_SCHEME_NOTE =
  'This brand’s keyword was a category word (“belt”), so every one of its targets searched ' +
  'that category and filed 235 other brands’ rows under this brand. A keyword has to name the brand.';

/** What the keyword field renders: a tone, a headline, the server's sentence, and the reason. */
export interface KeywordFinding {
  tone: 'warning' | 'error';
  headline: string;
  /** The server's own sentence, verbatim — never reworded here. */
  detail: string;
  /** The measured-case line, attached to both tones and never to `ok`. */
  reason: string;
  /** `true` only for a hard rejection: the one state that can block Save. */
  blocks: boolean;
}

/**
 * Turn a `keyword_review` into what the field renders.
 *
 * `null` means "say nothing", and that covers two cases deliberately: an absent
 * review, and `level: "ok"` with `code: "empty"`. An empty keyword is a
 * legitimate configuration ("fall back to the brand name"), and a green tick for
 * "you left it blank" is noise on every new brand.
 */
export const describeKeywordFinding = (
  review: KeywordReview | null | undefined
): KeywordFinding | null => {
  const level = text(review?.level).toLowerCase();
  const code = text(review?.code).toLowerCase();
  if (!level || level === 'ok' || code === 'empty') return null;

  if (level === 'error') {
    return {
      tone: 'error',
      headline:
        code === 'category_word'
          ? 'Refused: this keyword is a product category, not a brand'
          : 'Refused: this keyword cannot be saved',
      detail: text(review?.message),
      reason: HENDER_SCHEME_NOTE,
      blocks: true,
    };
  }
  return {
    tone: 'warning',
    headline: 'Warning: this keyword does not appear in the brand’s own name',
    detail: text(review?.message),
    reason: HENDER_SCHEME_NOTE,
    blocks: false,
  };
};

/** What the primary button is being stopped by. `null` = it may be pressed. */
export type SaveBlocker = 'name' | 'keyword' | null;

/**
 * The Save gate.
 *
 * Three rules, in the order a user meets them:
 *
 * 1. **no name** — `POST` answers 400 for a blank name, so the button is off
 *    before that request is ever made;
 * 2. **a hard keyword rejection** — unless the user has explicitly ticked
 *    "save anyway", which is the UI's own `force`. Requiring that tick is the
 *    "cannot save past it without noticing" half of the card: the button stays
 *    disabled until a checkbox *naming the refusal* is on.
 * 3. otherwise `null`.
 *
 * A **warning** never blocks. That is §T73's own rule — "a warning that blocks a
 * save trains the user to click through it" — and re-deciding it here would make
 * the API and the form disagree about what is saveable.
 */
export const saveBlocker = (
  name: string,
  finding: KeywordFinding | null,
  forced: boolean
): SaveBlocker => {
  if (!text(name)) return 'name';
  if (finding && finding.blocks && !forced) return 'keyword';
  return null;
};

/* ---------------------------------------------------------------------------
 * (e) The delete dialog's numbers
 * -------------------------------------------------------------------------*/

/**
 * The honest first line: "This brand has 8 targets and 0 listings."
 *
 * Both numbers come from the API (`brand_deletion_impact()`, computed before any
 * write) and both are always stated — including the zero. A dialog that mentions
 * listings only when there are some teaches the user to read their absence as
 * "nothing else is affected".
 */
export const describeDeleteImpact = (impact: DeleteImpact | null | undefined): string => {
  const name = text(impact?.name) || 'This brand';
  const targets = Number(impact?.targets ?? 0) || 0;
  const listings = Number(impact?.listings ?? 0) || 0;
  return (
    `${name} has ${formatCount(targets)} ${plural(targets, 'target', 's')} and ` +
    `${formatCount(listings)} ${plural(listings, 'listing', 's')}.`
  );
};

/**
 * What happens to the targets, in the API's own terms.
 *
 * `DELETE` defaults to `delete_targets=true`, and that is not cosmetic: a target
 * bound to a tombstoned brand would keep scanning and keep filing rows under a
 * name the user removed. The curated/derived split is named when it exists,
 * because a hand-curated bookmark is the one part a user might not expect to go.
 */
export const describeTargetDeletion = (impact: DeleteImpact | null | undefined): string => {
  const targets = Number(impact?.targets ?? 0) || 0;
  if (targets === 0) return 'It has no search targets, so nothing leaves the scan list.';
  const curated = Number(impact?.curated_targets ?? 0) || 0;
  const base =
    `${formatCount(targets)} ${plural(targets, 'target', 's')} will be removed — a target ` +
    'bound to a deleted brand would keep scanning under a name you removed.';
  return curated > 0
    ? `${base} ${formatCount(curated)} of them ${pick(curated, 'was', 'were')} hand-curated.`
    : base;
};

/**
 * The listings half — and the reason it is a *separate* opt-in.
 *
 * A listing's `brand_name` is a label on stored history, not a foreign key
 * (§T52). Deleting the brand does not, and must not, delete what was bought — so
 * the default is "keep", the opt-in must be ticked deliberately, and the sentence
 * names the exact number of rows it would purge. `ticked` is a parameter so one
 * function words both states; a caller cannot show one sentence while sending the
 * other flag.
 */
export const describeListingDeletion = (
  impact: DeleteImpact | null | undefined,
  ticked: boolean
): string => {
  const listings = Number(impact?.listings ?? 0) || 0;
  if (listings === 0) {
    return 'It has no stored listings, so there is no history to keep or purge.';
  }
  if (!ticked) {
    return (
      `${formatCount(listings)} ${plural(listings, 'listing', 's')} will be KEPT. ` +
      'Deleting a brand does not delete what was bought — that is price history.'
    );
  }
  return (
    `Also permanently delete ${formatCount(listings)} ${plural(listings, 'listing', 's')} ` +
    'filed under this brand. This purges stored history and cannot be undone.'
  );
};

/**
 * The label on the dangerous opt-in. Always carries the row count, so "delete
 * listings" is never a decision made without a number attached to it.
 */
export const listingOptInLabel = (impact: DeleteImpact | null | undefined): string => {
  const listings = Number(impact?.listings ?? 0) || 0;
  if (listings === 0) return 'Also delete the stored listings (none exist)';
  return `Also permanently delete ${formatCount(listings)} stored ${plural(listings, 'listing', 's')}`;
};

/**
 * Whether the opt-in may be operated at all: nothing to purge means no control to
 * mis-tick, so the checkbox is disabled rather than merely pointless.
 */
export const canOptIntoListings = (impact: DeleteImpact | null | undefined): boolean =>
  (Number(impact?.listings ?? 0) || 0) > 0;

/**
 * The confirmation button's text.
 *
 * It names the destructive half **only** when the user actually asked for it, so
 * the primary button never advertises a listing purge that is not going to
 * happen — and when it is, the button itself carries the number.
 */
export const deleteButtonLabel = (
  impact: DeleteImpact | null | undefined,
  deleteListings: boolean
): string => {
  const name = text(impact?.name) || 'this brand';
  const listings = Number(impact?.listings ?? 0) || 0;
  if (deleteListings && listings > 0) {
    return `Delete ${name} and ${formatCount(listings)} ${plural(listings, 'listing', 's')}`;
  }
  return `Delete ${name}`;
};

/**
 * After a successful delete: what actually happened, from the response.
 *
 * Both halves are reported because the API reports both, and the *kept* half is
 * what makes the "listings are a separate decision" rule visible instead of
 * something the user has to take on trust.
 */
export const describeDeleteResult = (impact: DeleteImpact | null | undefined): string => {
  const targets = Number(impact?.targets_deleted ?? 0) || 0;
  const listings = Number(impact?.listings_deleted ?? 0) || 0;
  const kept = Number(impact?.listings_kept ?? 0) || 0;
  const parts = [`Removed ${formatCount(targets)} ${plural(targets, 'target', 's')}`];
  if (listings > 0) {
    parts.push(`deleted ${formatCount(listings)} ${plural(listings, 'listing', 's')}`);
  } else if (kept > 0) {
    parts.push(`kept ${formatCount(kept)} ${plural(kept, 'listing', 's')}`);
  }
  return `${parts.join(' · ')}.`;
};

/* ---------------------------------------------------------------------------
 * (T88) The umbrella link: a brand's family, and the parent picker
 *
 * The relationship is *between rows* and says nothing about what a brand searches.
 * Everything here is derived from the API's own `parent_id` / `parent_name` /
 * `child_count` — the page never resolves an id to a name, for the same reason it never
 * derives a target URL (§T73 (c)): a second implementation of the backend's rule is a
 * second answer waiting to disagree.
 *
 * The picker is deliberately built from `brandPicker.ts`'s own catalogue helpers rather
 * than a new one. `parentOptions()` is `brandOptionsFromCatalogue()` minus the brands that
 * cannot legally be a parent, so the control cannot offer a choice the API would refuse.
 * -------------------------------------------------------------------------*/

/** How many direct children a row has, from the API's `child_count`. Absent -> 0. */
export const childCount = (row: BrandRow | null | undefined): number =>
  Math.max(0, Math.trunc(Number(row?.child_count ?? 0)) || 0);

/** The parent's name, or `''` for a root — never the id, never `undefined`. */
export const parentNameOf = (row: BrandRow | null | undefined): string =>
  text(row?.parent_name);

/** The parent's id, or `null` for a root. A `0` is treated as no parent. */
export const parentIdOf = (row: BrandRow | null | undefined): number | null => {
  const raw: unknown = row?.parent_id;
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : null;
};

/** `true` when this row is somebody's child (a child is never a parent — §T88). */
export const isChildBrand = (row: BrandRow | null | undefined): boolean =>
  parentIdOf(row) !== null;

/** `true` when this row has children, which is what forbids it having a parent. */
export const isParentBrand = (row: BrandRow | null | undefined): boolean =>
  childCount(row) > 0;

/**
 * The line a list row shows under its name: `› Parent`, or `3 lines`.
 *
 * Deliberately two different sentences because they answer two different questions — a
 * *child* says whose it is ("› Parent"), a *parent* says how many it holds ("3 lines"). A
 * brand that is both is impossible by §T88's one-level rule; a root with no children says
 * nothing at all rather than "0 lines", which would be noise on 45 of 51 rows.
 */
export const describeBrandFamily = (row: BrandRow | null | undefined): string => {
  const parent = parentNameOf(row);
  if (parent) return `› ${parent}`;
  const children = childCount(row);
  if (children === 0) return '';
  return `${formatCount(children)} ${plural(children, 'line', 's')}`;
};

/* ---------------------------------------------------------------------------
 * The add form's fields, and the body it sends
 * -------------------------------------------------------------------------*/

/** One editable field on the add form, in the order the form renders them. */
export type BrandFormKey =
  | 'name'
  | 'japanese_name'
  | 'keyword'
  | 'mercari_brand_ids'
  | 'default_category_id'
  | 'exclude_keywords';

export interface BrandFormField {
  /** Also the API's field name, so the payload needs no mapping table. */
  key: BrandFormKey;
  label: string;
  hint: string;
  placeholder: string;
}

/**
 * The fields the form edits.
 *
 * Deliberately short: the name, the Japanese spelling, and the inputs that
 * actually move a derived URL (`keyword`, the numeric Mercari brand id, and the
 * Mercari category). `aliases`/`notes` are accepted by the API but change no
 * platform URL, so they are not edited here — a field with no preview behind it
 * is just a second place to be wrong. `PATCH` (§T75) remains the way to reach
 * them.
 */
export const BRAND_FORM_FIELDS: readonly BrandFormField[] = [
  {
    key: 'name',
    label: 'Brand name',
    hint: 'Required. This is the spelling a listing is filed under, so use the catalogue’s own form.',
    placeholder: 'Brand name',
  },
  {
    key: 'japanese_name',
    label: 'Japanese name',
    hint: 'Optional. The keyword check reads it too, so a kana keyword still counts as a match.',
    placeholder: 'ブランド名',
  },
  {
    key: 'keyword',
    label: 'Search keyword',
    hint: 'The store-search term every platform uses. Leave blank to search the brand name itself.',
    placeholder: 'Brand name',
  },
  {
    key: 'mercari_brand_ids',
    label: 'Mercari brand id',
    hint: 'Numeric Mercari brand id. Without one, Mercari falls back to the keyword.',
    placeholder: '12345',
  },
  {
    key: 'default_category_id',
    label: 'Mercari category id',
    hint: 'Optional category facet, e.g. 3088. Applies to Mercari only.',
    placeholder: '3088',
  },
  {
    key: 'exclude_keywords',
    label: 'Exclude keywords',
    hint: 'Comma-separated terms Mercari should not return.',
    placeholder: 'リング, タイピン',
  },
];

/** The blank draft a fresh form starts from. */
export const emptyBrandDraft = (): Record<BrandFormKey, string> =>
  BRAND_FORM_FIELDS.reduce(
    (draft, field) => {
      draft[field.key] = '';
      return draft;
    },
    {} as Record<BrandFormKey, string>
  );

/**
 * The request body for `POST /api/brands/preview` and `POST /api/brands`.
 *
 * Blank fields are **omitted**, not sent as `""`. `_brand_payload()` stores an
 * explicit `""` and a missing key identically, but the preview derives from the
 * brand name when the keyword is blank — and omitting the key makes the two
 * calls' inputs visibly identical instead of relying on that equivalence.
 *
 * `force` is only attached when it is on: it is the user's explicit "save it
 * anyway", so the default body must not carry it at all.
 */
export const brandPayloadFromDraft = (
  draft: Record<string, string> | null | undefined,
  force = false
): Record<string, unknown> => {
  const payload: Record<string, unknown> = {};
  BRAND_FORM_FIELDS.forEach((field) => {
    const value = text(draft?.[field.key]);
    if (value) payload[field.key] = value;
  });
  if (force) payload.force = true;
  return payload;
};

/**
 * The parent picker's options: every brand that may legally be a parent of `current`.
 *
 * Two exclusions, each one a rule `database.brand_parent_error()` would otherwise refuse
 * on save — so the control cannot offer a choice the API will reject:
 *
 * 1. **the brand itself** (not its own parent);
 * 2. **any brand that is already a child** (`parent_id` set) — choosing it would nest two
 *    levels.
 *
 * A brand WITH children is still offered when editing a *different* row: adopting is one
 * level by definition. That row simply cannot then be given a parent of its own, which is
 * exactly exclusion (2) seen from the other side.
 *
 * The result is `brandPicker.ts`'s own `BrandOption[]`, so the caller renders it with the
 * shared search / selection machinery instead of a bespoke list.
 */
export const parentOptions = (
  rows: BrandRow[] | null | undefined,
  current: BrandRow | null | undefined
): ReturnType<typeof brandOptionsFromCatalogue> => {
  const selfId = current?.id ?? null;
  const eligible = (Array.isArray(rows) ? rows : []).filter((row) => {
    if (selfId !== null && row?.id === selfId) return false;
    return !isChildBrand(row);
  });
  return brandOptionsFromCatalogue(eligible);
};

/**
 * The sentence under the picker — what the choice *means*, including "no parent".
 *
 * An empty selection is spelled `Top level (no parent)` rather than a blank line: a brand
 * is a root by default, and leaving the wording out would let "did I clear it?" be
 * guessed. The inheritance half is stated here because this is the one place a user could
 * reasonably assume the opposite (§T88 (f)).
 */
export const describeParentChoice = (
  rows: BrandRow[] | null | undefined,
  parentId: number | null | undefined
): string => {
  if (parentId === null || parentId === undefined || Number(parentId) <= 0) {
    return 'Top level — this brand is not part of an umbrella.';
  }
  const match = (Array.isArray(rows) ? rows : []).find((row) => row?.id === Number(parentId));
  const name = match ? text(match.name) : '';
  const target = name || `brand ${parentId}`;
  return `${target} is the umbrella. This brand keeps its own targets, platforms and keyword — nothing is inherited.`;
};

/**
 * What the DELETE dialog says about children: **detached, never deleted**, with the count.
 *
 * The distinction is the whole of acceptance (d): a user deleting `Yohji Yamamoto` must be
 * told `ground y` and `Y's` survive as top-level rows, or the only safe assumption left is
 * that the delete cascades. Stated even at zero, like every other count in this dialog.
 */
export const describeChildDetachment = (impact: DeleteImpact | null | undefined): string => {
  const children = Number(impact?.children ?? 0) || 0;
  if (children === 0) {
    return 'It has no child brands, so no family is changed.';
  }
  return (
    `${formatCount(children)} ${plural(children, 'child brand', 's')} will be DETACHED, ` +
    'not deleted: each becomes a top-level brand with its own targets and platforms untouched.'
  );
};

/* ---------------------------------------------------------------------------
 * (T75) Editing an existing brand, and per-platform URL overrides
 *
 * The card's own framing: "the case derivation cannot express". Mercari's
 * `brand_id` (a store's own numeric id) is a number a user has to look up, and a
 * store's category filter cannot be guessed from a name. So one platform row may
 * carry a URL the user typed, and it wins over the derived one.
 *
 * Verified against the real API before any of this was written, because the card
 * asks for it explicitly rather than trusting the T73 summary:
 *
 *   PATCH /api/brands/{id} {"overrides": {"mercari": "<url>"}}
 *     -> 200, stored `target_url_overrides: {"mercari": "<url>"}`,
 *        the row comes back `override: true, derived: false`
 *   PATCH {"overrides": {"mercari": ""}}      (clear)
 *     -> 200, stored `{}`, the row derives again (`override: false`)
 *   GET /api/brands                           -> each row carries
 *        `target_url_overrides: {"mercari": "<url>"}`, so the edit form pre-fills
 *        from the list it already has
 *
 * One gap that probe found was a T73 defect and was fixed there before this half
 * was built: `POST /api/brands/preview` IGNORED `overrides`, so the live preview
 * would have shown the derived URL for a row whose save wrote the override. The
 * fix is `_brand_payload()` returning the overrides under the name
 * `derive_brand_targets()` reads, pinned by its own pytest case. That matters
 * here: **this module still computes no URL.** The preview is the server's answer,
 * override included, and {@link overrideStatus} only classifies what came back.
 * -------------------------------------------------------------------------*/

/**
 * What one platform row is, from the user's point of view.
 *
 * Deliberately a *different* vocabulary from {@link TargetState}, which answers
 * "what did the server derive". This one answers the card's question — **is this URL
 * hand-written or does it follow the name?** — because the two questions have
 * different fact sources:
 *
 * - a row the server marked `override: true` is hand-written (`overridden`);
 * - a row the *user is currently typing* an override into is `editing` — it wins on
 *   save but the API has not seen it yet, and showing it as `derived` would be a
 *   claim about a URL nobody derived;
 * - a row whose saved override the user has just deleted from the input is
 *   `clearing` — the API still holds the old URL, so calling it `derived` before the
 *   save would be false. This is the state acceptance (d) is about;
 * - otherwise it derives, and if derivation produced no URL it is `blocked`.
 */
export type OverrideStatus =
  | 'derived'
  | 'overridden'
  | 'editing'
  | 'clearing'
  | 'blocked'
  /** §T80: the platform is not in the brand's set, so no target exists. */
  | 'not_scanned'
  /** §T80: the brand carries a pasted URL for this platform, and it is what is scanned. */
  | 'pasted'
  /** §T80: the pasted URL belongs to another store; the API refuses to save it. */
  | 'invalid';

/**
 * Classify one platform row.
 *
 * `savedOverride` is the URL the API says is stored for this platform; `draft` is what
 * the override input currently holds. The precedence is the point: *what is in the input*
 * beats *what is saved*, because the input is what the next save writes — then a saved
 * override that is no longer in the input is a clear-in-progress, then the server's own
 * `override` flag, then derivation.
 *
 * A bare `override: true` with neither a saved nor a typed URL cannot happen against this
 * API (`_brand_overrides()` drops empty values), but it is still classified as
 * `overridden` rather than falling through to `derived`: believing the server's flag is
 * safer than crediting the rule with a URL the user wrote.
 */
export const overrideStatus = (
  target: DerivedTarget | null | undefined,
  savedOverride: string | null | undefined,
  draft: string | null | undefined
): OverrideStatus => {
  const typed = text(draft);
  const saved = text(savedOverride);
  // §T80: the server's own three-way `state` is authoritative for a row nobody is
  // editing, and it is the ONLY place `not_scanned` / `pasted` / `invalid` are decided —
  // this module classifies, it does not re-derive. Checked before the override precedence
  // so a `not_scanned` row (which carries no URL at all) cannot be mistaken for a
  // clear-in-progress.
  const serverState = text(target?.state).toLowerCase();
  if (!typed && !saved) {
    if (serverState === 'not_scanned') return 'not_scanned';
    if (serverState === 'pasted') return 'pasted';
    if (serverState === 'invalid') return 'invalid';
  }
  // An input that still holds what is stored is untouched, not an edit-in-progress —
  // otherwise every saved override would read "unsaved" the moment the form opened.
  if (typed && typed !== saved) return 'editing';
  if (saved) {
    // The stored override is still in force. Blanking the box is the only way to leave
    // this state, and a blank box is a clear-in-progress.
    return typed ? 'overridden' : 'clearing';
  }
  if (target?.override === true) return 'overridden';
  if (target?.ok === true) return 'derived';
  return 'blocked';
};

/**
 * Whether a row's URL is hand-written (as opposed to following the name).
 *
 * §T80 extends this to the server's own `state: "pasted"`, which is the same fact
 * discovered on a saved brand rather than in the open form's input.
 */
export const isHandWritten = (status: OverrideStatus): boolean =>
  status === 'overridden' || status === 'editing' || status === 'pasted';

/**
 * The pill beside a row. Words carry the meaning; colour only agrees with it.
 *
 * "Overridden" is spelled out because the card requires that a user can tell at a glance
 * which targets are hand-written — a different URL string is not a marker, since two
 * derived URLs differ from each other just as much. §T80 makes the three states the card
 * names explicit: **not scanned** (no row exists), **pasted** (that exact URL), and
 * **derived** (the rule's URL).
 */
export const overrideStatusLabel = (status: OverrideStatus): string => {
  if (status === 'not_scanned') return 'Not scanned';
  if (status === 'pasted') return 'Pasted URL';
  if (status === 'overridden') return 'Overridden';
  // §T75 pinned this wording ("Override (unsaved)"); §T80 keeps it, because the pill says
  // *what the row is*, and "pasted" already has its own saved-state pill (`Pasted URL`).
  if (status === 'editing') return 'Override (unsaved)';
  if (status === 'clearing') return 'Clearing override';
  if (status === 'invalid') return 'Wrong host';
  if (status === 'derived') return 'Derived';
  return 'No URL';
};

/**
 * The sentence under a row.
 *
 * Each state says what happens **on save**, because that is the decision being made.
 * `clearing` is the one acceptance (d) names outright: it states that clearing returns the
 * row to derivation, in the UI rather than only in the docs. §T80 adds the two states the
 * user's own model needs: `not_scanned` says the platform is not searched at all, and
 * `invalid` says why a pasted URL cannot be used.
 */
export const describeOverrideStatus = (status: OverrideStatus): string => {
  if (status === 'not_scanned') {
    return 'Not part of this brand — no target exists and nothing is scanned here.';
  }
  if (status === 'pasted') {
    return 'This exact pasted URL is what gets scanned, exclusions and all.';
  }
  if (status === 'invalid') {
    return 'This pasted URL is not a search on this store, so it will not be saved.';
  }
  if (status === 'overridden') {
    return 'Hand-written URL — it wins over derivation, so editing the name or keyword will not change it.';
  }
  if (status === 'editing') {
    return 'Pasted URL — it will win over the derived URL when you save.';
  }
  if (status === 'clearing') {
    return 'Clearing this override returns the row to a derived URL when you save.';
  }
  if (status === 'derived') return 'Derived from the brand row by the backend.';
  return 'The backend could not derive a URL for this platform.';
};

/**
 * A platform's override inputs, as the form holds them: one box per platform.
 *
 * Keyed by the platform name the API serves, so nothing has to be mapped. Every platform
 * starts as `''` — "no override" — which is also how a clear is expressed.
 */
export const emptyOverrideDraft = (
  platforms: readonly string[] | null | undefined
): Record<string, string> =>
  (Array.isArray(platforms) ? platforms : []).reduce<Record<string, string>>((draft, platform) => {
    const key = text(platform).toLowerCase();
    if (key) draft[key] = '';
    return draft;
  }, {});

/**
 * Pre-fill the override inputs from a catalogue row (`GET /api/brands`).
 *
 * Only platforms the form is showing are filled, so a stale row carrying an override for a
 * platform this build does not display cannot smuggle an invisible value into the save.
 * Values are trimmed and a blank one is omitted — the API stores `{}` for "none", and an
 * empty string would only look like a difference to the change summary.
 */
export const overridesFromRow = (
  row: BrandRow | null | undefined,
  platforms: readonly string[] | null | undefined
): Record<string, string> => {
  const draft = emptyOverrideDraft(platforms);
  const saved = row?.target_url_overrides;
  if (!saved || typeof saved !== 'object') return draft;
  Object.keys(draft).forEach((platform) => {
    const value = text((saved as Record<string, string>)[platform]);
    if (value) draft[platform] = value;
  });
  return draft;
};

/**
 * The `overrides` object to send with a `POST`/`PATCH`.
 *
 * Sent as `{platform: url}` with **every** platform the form shows, blanks included: the
 * API reads a blank as "clear this one" (`set_brand_overrides()` drops empty values, so
 * `""` and absence are the same thing to storage). Sending the whole set rather than only
 * the non-blanks is what makes a clear expressible at all — there is no other way to say
 * "forget the override that is currently stored".
 *
 * The API rejects a relative URL or an unknown platform with a 400 naming the accepted
 * set, so no validation is re-implemented here: a typo is refused by the server that owns
 * the rule, and this function's job is only to say what was typed.
 */
export const overridesFromDraft = (
  draft: Record<string, string> | null | undefined,
  platforms: readonly string[] | null | undefined
): Record<string, string> => {
  const result: Record<string, string> = {};
  (Array.isArray(platforms) ? platforms : []).forEach((platform) => {
    const key = text(platform).toLowerCase();
    if (key) result[key] = text(draft?.[key]);
  });
  return result;
};

/**
 * Whether any override input holds something that is not an absolute http(s) URL.
 *
 * A pre-check only — the API is still the authority (it answers 400 with its own
 * sentence). This exists so the form can say it *before* a round trip, on the one rule a
 * user can break by pasting: a store URL without `https://`.
 */
export const invalidOverridePlatforms = (
  draft: Record<string, string> | null | undefined,
  platforms: readonly string[] | null | undefined
): string[] =>
  (Array.isArray(platforms) ? platforms : []).filter((platform) => {
    const value = text(draft?.[text(platform).toLowerCase()]);
    return Boolean(value) && !/^https?:\/\//i.test(value);
  });

/* ---------------------------------------------------------------------------
 * (T80) A platform row is ENABLED by having a pasted URL
 *
 * The user's model, verbatim: *"i'd like to be able to add sites without the
 * assistance of an agent. So i would paste existing search links that fit the
 * brand and the exclusions needed all in that 1 url per site."* So the form's
 * primary input is one pasted URL per platform, and the platform SET is derived
 * from those inputs rather than configured separately:
 *
 *   pasted URL present  -> that platform is enabled, with exactly that URL;
 *   blank               -> that platform is not created for this brand.
 *
 * Derivation stays reachable (the row's **Derive** button fills the input from
 * the server's own answer), and it is still the DEFAULT for a brand with no
 * pasted URLs: `platforms: null` means "every platform", which is the pre-§T80
 * behaviour. This module never computes a URL — see rule 1 at the top of the
 * file — so `deriveButtonUrl()` only *reads* what the API returned.
 * -------------------------------------------------------------------------*/

/**
 * The `platforms` value a save should send, from the pasted-URL inputs.
 *
 * `null` when the form has no pasted URLs at all — "no subset", i.e. every platform,
 * which keeps `POST`'s unchanged behaviour. Otherwise the platform names that DO have a
 * URL, in the platform order the form renders. **This is what makes a blank row mean
 * "not scanned"**: the keys that survive this filter are exactly the platforms the server
 * will derive a target for.
 */
export const platformsFromDraft = (
  draft: Record<string, string> | null | undefined,
  platforms: readonly string[] | null | undefined
): string[] | null => {
  const names = Array.isArray(platforms) ? platforms : [];
  const chosen = names
    .map((platform) => text(platform).toLowerCase())
    .filter((platform) => platform && text(draft?.[platform]));
  return chosen.length > 0 ? chosen : null;
};

/**
 * The `platforms` value an **edit** should send.
 *
 * The add form's rule ({@link platformsFromDraft}: the boxes ARE the set) is right for a
 * new brand and wrong for an existing one, and the difference is worth stating because it
 * is a data-loss bug otherwise:
 *
 * > An existing brand's enabled platform may have a **derived** target — its box is blank
 * > because the user never pasted anything. If a save sent only the boxes, every such
 * > platform would be dropped from the set, deleting a working target as a side effect of
 * > editing the Japanese name. That is exactly the §T45 "silent misconfiguration" shape.
 *
 * So an edit sends the **union** of (a) every box that holds a URL and (b) every platform
 * the brand is already enabled on, minus (c) any platform the user explicitly cleared with
 * the row's *Not scanned* button (`cleared`).
 *
 * Returns `null` when the union is "all of them", because `null` is what the API stores as
 * `NULL` — the pre-§T80, every-platform shape — and storing `["mercari", …, "ragtag"]`
 * would be a second spelling of the same state that a later platform addition would miss.
 */
export const platformsForSave = (
  draft: Record<string, string> | null | undefined,
  platforms: readonly string[] | null | undefined,
  previouslyEnabled: readonly string[] | null | undefined,
  cleared: readonly string[] | null | undefined
): string[] | null => {
  const names = (Array.isArray(platforms) ? platforms : []).map((p) => text(p).toLowerCase());
  const off = new Set(
    (Array.isArray(cleared) ? cleared : []).map((p) => text(p).toLowerCase()).filter(Boolean)
  );
  const keep = new Set<string>();
  names.forEach((platform) => {
    if (!platform || off.has(platform)) return;
    if (text(draft?.[platform])) keep.add(platform);
  });
  (Array.isArray(previouslyEnabled) ? previouslyEnabled : []).forEach((platform) => {
    const key = text(platform).toLowerCase();
    if (key && !off.has(key)) keep.add(key);
  });
  const ordered = names.filter((platform) => keep.has(platform));
  if (ordered.length === 0) return null;
  if (names.length > 0 && ordered.length === names.length) return null;
  return ordered;
};

/** How many of the platform rows currently hold a pasted URL. */
export const countPastedPlatforms = (
  draft: Record<string, string> | null | undefined,
  platforms: readonly string[] | null | undefined
): number =>
  (Array.isArray(platforms) ? platforms : []).filter((platform) =>
    Boolean(text(draft?.[text(platform).toLowerCase()]))
  ).length;

/**
 * The **Derive** button's URL for one platform, read off the server's own answer.
 *
 * The rule the card is emphatic about: derivation must not be re-implemented in
 * TypeScript. So this returns `target.url` for a row the server *derived*
 * (`state === 'derived'`, or the pre-§T80 `derived: true && !override`) and `''` for
 * everything else — a pasted row, a blocked row, a `not_scanned` row. An empty string
 * is the honest answer for "there is nothing to fill in", and the button is disabled on
 * it rather than inventing a URL.
 *
 * `not_scanned` rows have no derived URL to offer, and that is why the form asks the API
 * for **every** platform (`preview.platforms`, not `preview.enabled_platforms`): a user
 * must be able to press Derive on Kindal for a brand that is currently Mercari-only, or
 * adding a platform would be impossible without hand-writing a URL.
 */
export const deriveButtonUrl = (target: DerivedTarget | null | undefined): string => {
  const state = text(target?.state).toLowerCase();
  if (state === 'derived') return text(target?.url);
  if (state) return '';
  if (target?.derived === true && target?.override !== true && target?.ok === true) {
    return text(target?.url);
  }
  return '';
};

/** Whether a `platforms` value means "every platform" (the pre-§T80 default). */
export const isEveryPlatform = (platforms: string[] | null | undefined): boolean =>
  !Array.isArray(platforms) || platforms.length === 0;

/**
 * What one row's platform-set state is, in the user's own terms.
 *
 * Kept separate from {@link overrideStatus} because the two questions are different:
 * *is this platform scanned at all* (this function) versus *which URL does it use*
 * (`overrideStatus`). A row can be enabled and blocked (no keyword to derive from) or
 * disabled and carry a stale saved override.
 */
export const platformSetState = (
  platform: string,
  draft: Record<string, string> | null | undefined,
  enabledPlatforms: readonly string[] | null | undefined
): 'on' | 'off' => {
  const key = text(platform).toLowerCase();
  if (text(draft?.[key])) return 'on';
  return (Array.isArray(enabledPlatforms) ? enabledPlatforms : [])
    .map((name) => text(name).toLowerCase())
    .includes(key)
    ? 'on'
    : 'off';
};

/** The form's fields, filled from a catalogue row — what the edit form opens with. */
export const draftFromRow = (row: BrandRow | null | undefined): Record<BrandFormKey, string> => {
  const draft = emptyBrandDraft();
  const source = (row ?? null) as Record<string, unknown> | null;
  BRAND_FORM_FIELDS.forEach((field) => {
    draft[field.key] = text(source?.[field.key]);
  });
  return draft;
};

/* ---------------------------------------------------------------------------
 * What a PATCH actually did — the card's "report what changed"
 * -------------------------------------------------------------------------*/

/** `PATCH /api/brands/{id}`'s `targets` block, as served (verified on the real route). */
export interface UpdateTargets {
  added?: number | null;
  unchanged?: number | null;
  /** A COUNT. `remove_stale_brand_targets()` returns an int, not a platform list. */
  removed?: number | null;
  failed?: number | null;
  /** One row per platform the PATCH derived — the object that can name what went. */
  rows?: DerivedTarget[] | null;
}

/** The body `PATCH /api/brands/{id}` answers with. */
export interface BrandUpdate {
  brand?: BrandRow | null;
  /** `{field: {from, to}}` for the text fields, computed by the API. */
  fields?: Record<string, { from?: string | null; to?: string | null }> | null;
  targets?: UpdateTargets | null;
  keyword_review?: KeywordReview | null;
  warning?: string | null;
  error?: string | null;
}

/** What one save changed, grouped the way the card words it. */
export interface SaveChanges {
  /** Text fields the API reports as edited, e.g. `["keyword"]`. */
  fields: string[];
  /** Platforms whose target URL the save (re)wrote — `rows` where `ok`. */
  derived: string[];
  /**
   * Platforms the save is known to have ADDED (no target with that URL existed before).
   * Only nameable when the added count covers every derived row; see
   * {@link describeSaveChanges}.
   */
  added: string[];
  /** How many stale targets the API removed. A count: the route does not name them. */
  removedCount: number;
  /** Platforms the API could not derive this time, with its own reason. */
  failed: string[];
  /** `true` when nothing at all moved — the save was a no-op. */
  unchanged: boolean;
}

/**
 * Turn a `PATCH` answer into the lists the card asks a save to report: **which targets
 * were re-derived, which were added, which were removed.**
 *
 * One honest limit, stated rather than papered over: the route reports `removed` as a
 * **number** (`remove_stale_brand_targets()` returns `len(stale)`), so "3 removed" can be
 * reported but not "rakuten, kindal, trefac removed" without a backend change, which this
 * card forbids. The added half IS nameable from `rows`, so it is named — but only when the
 * count proves it: `added` counts targets whose URL was new, and `rows` is one row per
 * platform, so the names are trustworthy exactly when `added === rows.ok.length` (a full
 * re-derive, which is the keyword-edit case). Otherwise the count is reported as a count
 * and the names are left to `derived`. Inventing platform names from a count is the
 * plausible-but-wrong number §T68 removed from the last-pull label.
 */
export const describeSaveChanges = (answer: BrandUpdate | null | undefined): SaveChanges => {
  const fields = Object.keys(answer?.fields ?? {}).sort();
  const rows = Array.isArray(answer?.targets?.rows) ? (answer?.targets?.rows ?? []) : [];
  const derived = rows
    .filter((row) => row?.ok === true)
    .map((row) => text(row.platform))
    .filter(Boolean);
  // §T80: a `not_scanned` row is not a failure — it is a platform the brand excludes, and
  // reporting it as "could not derive" would make a correctly narrowed brand look broken.
  const failed = rows
    .filter((row) => row?.ok !== true && text(row?.state).toLowerCase() !== 'not_scanned')
    .map((row) => text(row.platform) || 'unknown platform');
  const addedCount = Number(answer?.targets?.added ?? 0) || 0;
  const removedCount = Number(answer?.targets?.removed ?? 0) || 0;
  const added = addedCount > 0 && addedCount === derived.length ? [...derived] : [];

  return {
    fields,
    derived,
    added,
    removedCount,
    failed,
    unchanged: fields.length === 0 && removedCount === 0 && addedCount === 0,
  };
};

/**
 * The one-line banner after a successful save.
 *
 * Always states **something**, including the no-op case: a save that changed nothing has
 * to say so, or the user cannot tell it from a request that silently failed. The removed
 * count is attached only when there is one, and phrased as a count because that is all the
 * API reports.
 */
export const describeSaveChangesSentence = (
  answer: BrandUpdate | null | undefined,
  brandName?: string | null
): string => {
  const changes = describeSaveChanges(answer);
  const name = text(answer?.brand?.name) || text(brandName) || 'this brand';
  const parts: string[] = [];
  if (changes.fields.length > 0) parts.push(`edited ${changes.fields.join(', ')}`);
  if (changes.derived.length > 0) {
    const total = formatCount(changes.derived.length);
    parts.push(
      changes.added.length === changes.derived.length
        ? `re-derived all ${total} targets`
        : `re-derived ${total} targets`
    );
  }
  if (changes.removedCount > 0) {
    const n = changes.removedCount;
    parts.push(`removed ${formatCount(n)} stale ${plural(n, 'target', 's')}`);
  }
  if (changes.failed.length > 0) parts.push(`could not derive ${changes.failed.join(', ')}`);
  if (parts.length === 0) return `Saved ${name}; nothing changed.`;
  return `Saved ${name}: ${parts.join(' · ')}.`;
};

/* ---------------------------------------------------------------------------
 * §T85 — the Pull control
 *
 * "I'd also like to manually pull by brands (i think we can do this in the brand
 * page)." A pull is `POST /api/brands/{id}/scan`: it answers 202 immediately and
 * runs only that brand's scannable targets (never a sweep), or 409 with a sentence
 * when a scan is already running — the same answer `POST /api/scan` gives, and it
 * is NOT queued.
 *
 * Everything the row renders is decided here, so the four states are pinned
 * offline rather than by clicking:
 *
 *   idle    -> "Pull now"          (+ what it would scan, when that is known)
 *   running -> a spinner and       (from the click, and from the server's
 *              "Pulling N target(s)…"  `pull_state` on the next list read)
 *   done    -> a tick and the real counts the scan returned
 *   failed  -> a warning and the reason (a busy scan, a crash, no browser)
 *
 * The one rule that matters: **`done` is only ever painted from an outcome the server
 * reported.** A click that starts a pull sets `running`, never `done`; the outcome
 * arrives on the brand row afterwards. That is the whole difference between a tick
 * and a lie.
 * -------------------------------------------------------------------------*/

export type BrandPullState = 'idle' | 'running' | 'done' | 'failed';

/** `POST /api/brands/{id}/scan`'s 202 body — what the pull will visit. */
export interface BrandScanStart {
  brand?: { id?: number | null; name?: string | null; platforms?: string[] | null } | null;
  target_count?: number | null;
  scanned_platforms?: string[] | null;
  message?: string | null;
}

/**
 * The id the row's pull is keyed by, or `null`.
 *
 * A brand with no id (the defensive nameless row) has no route to call, so the button is
 * simply not offered — a Pull button that cannot name its brand is worse than none.
 */
export const pullBrandId = (row: BrandRow | null | undefined): number | null => {
  const id = Number(row?.id);
  return Number.isFinite(id) && id > 0 ? id : null;
};

/**
 * Whether this brand can be pulled at all, and why not when it cannot.
 *
 * Mirrors the route's own refusals so the button can be disabled with the reason *on it*
 * rather than only after a click: a retired brand (`is_active = 0`) is not scannable, and a
 * brand whose every target is on a parked platform would only ever get a 409 back.
 * `scannable_target_count` is absent on a backend that predates §T85, and absence must
 * mean "offer the button", not "zero" — the route is the authority.
 */
export const pullBlocker = (row: BrandRow | null | undefined): string => {
  if (pullBrandId(row) === null) return 'This row has no id, so it cannot be pulled.';
  if (row?.is_active === 0 || row?.is_active === false) {
    return 'This brand is inactive, so there is nothing to pull.';
  }
  if (typeof row?.scannable_target_count === 'number' && row.scannable_target_count === 0) {
    return 'No scannable targets — every platform is parked or missing.';
  }
  return '';
};

/**
 * The row's pull state, from the row itself.
 *
 * `pull_state` is the server's record of the last pull started in its process. Anything
 * unrecognised (an older backend, a value a future version adds) reads `idle`, so a row can
 * never render a state it does not know how to describe. The client's own in-flight click
 * is applied on top by {@link pullStateLabel}'s caller — see `BrandsPage.tsx`.
 */
export const pullStateOf = (row: BrandRow | null | undefined): BrandPullState => {
  const state = String(row?.pull_state ?? '').toLowerCase();
  return state === 'running' || state === 'done' || state === 'failed' ? state : 'idle';
};

/**
 * What to say under the button, per state, as data the component can style.
 *
 * `detail` is the honest half: the counts a finished scan returned (`pull_message`, built
 * by the worker from its own result), or the reason a failed one did not (`busy`, a crash,
 * no browser). It is never a generic "done" — a green tick with no number on it is what
 * makes a user distrust the next one.
 */
export interface PullLabel {
  state: BrandPullState;
  text: string;
  detail: string;
}

export const pullStateLabel = (
  state: BrandPullState,
  row?: BrandRow | null,
  pendingTargetCount?: number
): PullLabel => {
  const message = text(row?.pull_message);
  if (state === 'running') {
    const n = Number(pendingTargetCount ?? row?.pull_total_targets ?? 0) || 0;
    return {
      state,
      text: n > 0 ? `Pulling ${formatCount(n)} ${plural(n, 'target', 's')}…` : 'Pulling…',
      detail: '',
    };
  }
  if (state === 'done') {
    return { state, text: 'Pulled', detail: message || 'The pull finished.' };
  }
  if (state === 'failed') {
    return { state, text: 'Pull failed', detail: message || 'The pull did not finish.' };
  }
  return { state, text: 'Pull now', detail: '' };
};

/**
 * The button's own label: the state in one word, so the control and the sentence agree.
 *
 * A blocked brand keeps its word (`Pull now`) but the tooltip and the disabled state say
 * why — see {@link pullBlocker}. `running` says "Pulling" and `failed` says "Retry", because
 * a second press after a failure is exactly what a user wants and it is safe: the route
 * refuses while a scan runs, so a retry during one is a visible 409, not a second scan.
 */
export const pullButtonLabel = (state: BrandPullState): string => {
  if (state === 'running') return 'Pulling…';
  if (state === 'done') return 'Pull again';
  if (state === 'failed') return 'Retry';
  return 'Pull now';
};

/**
 * "Never pulled" / "Pulled 2 h ago" for the row, from `targets.last_scanned_at`.
 *
 * The value is the server's aggregate (`MAX(last_scanned_at)` over the brand's targets) in
 * naive UTC — `database._utc_stamp()`'s spelling — so it is parsed as UTC and the age is
 * computed against the browser's clock. `now` is injectable so the wording is testable. It
 * is deliberately a *relative* age with the reason attached for the never case: a row with
 * no date at all reads as "never", which is a fact, not a blank.
 */
export const describeLastPulled = (
  stamp: string | null | undefined,
  now: Date = new Date()
): string => {
  const raw = text(stamp);
  if (!raw) return 'Never pulled';
  // `YYYY-MM-DD HH:MM:SS` (no zone) is UTC here, by the server's own convention.
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw) ? `${raw.replace(' ', 'T')}Z` : raw;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return `Pulled at ${raw} (UTC)`;
  const seconds = Math.max(0, Math.floor((now.getTime() - at.getTime()) / 1000));
  if (seconds < 90) return 'Pulled just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `Pulled ${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `Pulled ${hours} h ago`;
  const days = Math.floor(hours / 24);
  return `Pulled ${days} days ago`;
};

/**
 * "6 targets on mercari, rakuten …" — what pressing Pull would actually scan.
 *
 * The count and the platforms both come from the server's aggregate, which is the same
 * `get_targets(only_active=True)` + parked-platform filter `run_scan()` applies. So the
 * promise above the button and the work behind it are one number, and a Mercari-only brand
 * says "1 target on mercari" rather than an alarming count of zero on seven other stores.
 */
export const describePullScope = (row: BrandRow | null | undefined): string => {
  const count = Number(row?.scannable_target_count);
  const platforms = Array.isArray(row?.scannable_platforms)
    ? row.scannable_platforms.map((name) => text(name)).filter(Boolean)
    : [];
  if (!Number.isFinite(count)) return '';
  const n = Math.max(0, count);
  if (n === 0) return 'Nothing scannable';
  const where = platforms.length > 0 ? ` on ${platforms.join(', ')}` : '';
  return `Pulls ${formatCount(n)} ${plural(n, 'target', 's')}${where}`;
};

/* ---------------------------------------------------------------------------
 * Copy a derived URL (§T103 — what the Query Builder had and Brands did not)
 * -------------------------------------------------------------------------*/

/**
 * Whether a row has a URL a user could copy.
 *
 * The card that collapsed the Query Builder (TASKS.md §T103) moved ONE capability
 * across: putting a derived search URL on the clipboard. The rule for *which* rows
 * offer it is this function, kept pure so it is pinned without a DOM and so the
 * button's presence and its click handler cannot disagree.
 *
 * A row is copyable when the server gave a **non-empty absolute URL**, which is
 * exactly the condition `UrlLink` renders an `<a>` on. A blocked row has no URL
 * (its `reason` is what it shows) and a `not_scanned` row has none either, so
 * neither grows a dead button — the same distinction `deriveButtonUrl()` draws for
 * the Derive button. The string is the server's own `target.url`, never composed
 * here: no scheme is added, no query is rebuilt. §T73 acceptance (c) forbids a
 * second URL rule in TypeScript, and this card exists because one had grown in
 * `App.tsx`.
 */
export const copyableUrl = (target: DerivedTarget | null | undefined): string => {
  const url = text(target?.url);
  return /^https?:\/\//i.test(url) ? url : '';
};

/**
 * The spoken label for a row's copy control, naming the platform.
 *
 * Six identical \"Copy\" buttons would be indistinguishable to a screen reader, so
 * the platform is in the accessible name — the same rule the platform row's other
 * controls follow (`aria-label={`Derive the ${platform} URL …`}`).
 */
export const copyButtonLabel = (platform: string | null | undefined): string => {
  const name = text(platform) || 'this platform';
  return `Copy the ${name} search URL`;
};

/** The transient confirmation word after a successful copy. */
export const COPY_CONFIRMATION = 'Copied';

/**
 * Reset the per-row confirmation after this long, so six rows cannot all read
 * \"Copied\" a minute later. The Query Builder used 2,000 ms; kept identical so the
 * behaviour a user had is the behaviour they get.
 */
export const COPY_CONFIRMATION_MS = 2000;
