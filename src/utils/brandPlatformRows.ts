/**
 * The brand page's per-platform rows (TASKS.md §T100).
 *
 * The page used to be a grid of cards, each with exactly two hand-built links
 * (`buildMercariUrl` / `buildRakutenUrl`) and nothing else. The user's decision
 * (2026-11-26): *"Maybe we can actually keep the brand page, but it needs to include all the
 * link not just mercari and rakuten. I would also like to add buttons to pull listings from
 * that particular brand from that particular platform."*
 *
 * So each brand now renders **one row per platform**, and each row has to answer two
 * questions honestly:
 *
 * 1. **Where does this link go?** — and the answer is `GET
 *    /api/brands/{id}/derived-targets?targets=true`'s `target.url`, the STORED target row,
 *    because that is the URL `run_scan()` will fetch. Building one in the browser is the
 *    drift §T73 acceptance (c) exists to prevent, and the two helpers that did it are gone.
 * 2. **Can this platform be pulled, and how did the last pull go?** — a refusal has to be a
 *    sentence naming the platform (`parked`, `no_target`), never a dead greyed button with
 *    no explanation, and a finished pull has to carry the server's own counts, never a bare
 *    tick (§T85's rule).
 *
 * This module is pure data in / data out — no React, no `apiUrl()`, no fetch — so
 * `brandPlatformRows.test.ts` can pin it under `tsx` inside `docker build --target check .`,
 * exactly as `brandDropdown.ts` (§T86) and `brandsPage.ts` (§T85) are pinned. The HTTP read
 * itself is one method on the existing `notifierApi` `call()` client; the classifier below
 * takes the answer and decides what the row says.
 */
// §T85's four states and their words are REUSED, not restated: the Brands page and this
// page show the same pull, so they must say the same sentence for the same state.
import { BrandPullState, PullLabel, pullStateLabel } from './brandsPage';

/** The six platforms the page renders, in the order `bookmarks_parser.PLATFORMS` lists them. */
export const CATALOG_PLATFORMS = [
  'mercari',
  'rakuten',
  'kindal',
  'vector_park',
  'trefac',
  'bazzstore',
] as const;

export type CatalogPlatform = (typeof CATALOG_PLATFORMS)[number];

/** Platform names as a user reads them. One map, so the rows and the sentences agree. */
export const PLATFORM_LABELS: Record<string, string> = {
  mercari: 'Mercari',
  rakuten: 'Rakuten',
  kindal: 'Kindal',
  vector_park: 'Vector Park',
  trefac: 'Trefac',
  bazzstore: 'Bazzstore',
  '2ndstreet': '2nd Street',
  ragtag: 'RAGTAG',
};

export const platformLabel = (platform: string): string =>
  PLATFORM_LABELS[String(platform).toLowerCase()] || String(platform);

const text = (value: unknown): string =>
  value === null || value === undefined ? '' : String(value).trim();

/**
 * One row of `GET /api/brands/{id}/derived-targets?targets=true`.
 *
 * Structurally `brandsPage.ts`'s `DerivedTarget` plus the stored-row keys, declared here so
 * this module imports no page. Every key optional: an older backend serves none of the
 * `stored*` ones, and the classifier below then says so rather than guessing.
 */
export interface PlatformTargetRow {
  platform?: string | null;
  /** The URL the SCAN will fetch (the stored row), or '' when nothing is stored. */
  url?: string | null;
  label?: string | null;
  ok?: boolean | null;
  reason?: string | null;
  state?: string | null;
  enabled?: boolean | null;
  override?: boolean | null;
  /** §T100: whether a stored target row exists for this platform. */
  stored?: boolean | null;
  is_active?: boolean | null;
  source?: string | null;
  also_stored?: { url?: string | null; label?: string | null; is_active?: boolean | null }[] | null;
}

/** What one platform row IS — the five-way answer the page renders. */
export type RowState =
  /** A stored, active target: a working link and a working PULL button. */
  | 'ready'
  /** §T10: the platform is parked, so a pull would only no-op. Refused, with a sentence. */
  | 'parked'
  /** No stored target for this brand here (§T80 writes absent rows). Refused, named. */
  | 'no_target'
  /** A stored target that is switched off. Named, not silently hidden. */
  | 'off'
  /** The server did not say (older backend, a failed read). Never invented into `ready`. */
  | 'unknown';

export interface ClassifiedRow {
  platform: string;
  label: string;
  state: RowState;
  /** `''` unless the row is `ready` — nothing else may offer a link. */
  url: string;
  /** The server's own sentence, or the classifier's, explaining the state. */
  message: string;
  /** Whether the PULL button is offered (it is not for a parked or targetless row). */
  pullable: boolean;
  /** `true` when the row is refused for a reason the user can act on. */
  refused: boolean;
}

/**
 * Classify one platform row.
 *
 * `parkedPlatforms` is the list the server already publishes (`GET /api/stats` →
 * `disabled_platforms`, adopted by `platformPolicy.hydrateDisabledPlatforms()` on boot). It
 * is passed in rather than imported so this module has no dependency on the boot sequence,
 * and so a test can hand it a parked platform without touching the live set.
 *
 * **Precedence, and why.** Parked beats everything: a parked platform's target row DOES
 * exist (the seeder wrote it), so checking `stored` first would offer a link to a site the
 * scan will never visit — the exact lie §T10's parking exists to prevent. Then
 * no-target, then off, then ready. `unknown` is never `ready`: a backend that predates
 * §T100 serves no `stored` key at all, and the honest answer to "will this link work" is
 * then "ask the Brands page", not a link.
 */
export const classifyPlatformRow = (
  raw: PlatformTargetRow | null | undefined,
  platform: string,
  parkedPlatforms: readonly string[] = []
): ClassifiedRow => {
  const key = text(platform).toLowerCase();
  const label = platformLabel(key);
  const parked = new Set(parkedPlatforms.map((name) => text(name).toLowerCase()));
  const url = text(raw?.url);

  if (parked.has(key)) {
    // The sentence names the platform and says it is parked: a disabled button on a page
    // holding 50 brands has to say which of the two things is wrong.
    return {
      platform: key,
      label,
      state: 'parked',
      url: '',
      message: `${label} is a parked platform, so nothing is scanned there. Unpark it in the backend before pulling.`,
      pullable: false,
      refused: true,
    };
  }
  if (!raw) {
    // The server answered, and this platform was not in the answer. That is a fact about
    // the brand, not a failure of the read: §T80 writes absent rows, and §T100's
    // `?targets=true` answer carries every platform — so an omission means there is no
    // target here, and the row says so without offering a link.
    return {
      platform: key,
      label,
      state: 'no_target',
      url: '',
      message: `The backend reports no ${label} target for this brand.`,
      pullable: false,
      refused: true,
    };
  }
  const state = text(raw.state).toLowerCase();
  const stored = raw.stored;
  if (stored === false || state === 'not_stored' || !url) {
    return {
      platform: key,
      label,
      state: 'no_target',
      url: '',
      message:
        text(raw.reason) ||
        `${label} is not in this brand's platform set, so it has no target here.`,
      pullable: false,
      refused: true,
    };
  }
  if (typeof stored !== 'boolean') {
    // No `stored` key at all: a backend older than this page's contract. The URL it sent is
    // the derivation, not the stored row, so it may not be what the scan fetches.
    return {
      platform: key,
      label,
      state: 'unknown',
      url: '',
      message: `This backend does not report stored ${label} targets; edit the brand on the Brands page to see its links.`,
      pullable: false,
      refused: true,
    };
  }
  if (raw.is_active === false || state === 'off') {
    return {
      platform: key,
      label,
      state: 'off',
      url: '',
      message: text(raw.reason) || `The ${label} target is switched off, so a scan skips it.`,
      pullable: false,
      refused: true,
    };
  }
  const extra = Array.isArray(raw.also_stored) ? raw.also_stored.length : 0;
  return {
    platform: key,
    label,
    state: 'ready',
    url,
    message:
      extra > 0
        ? `Also stored on ${label}: ${extra} more target${extra === 1 ? '' : 's'} (a pull visits ${extra === 1 ? 'it' : 'them'} too).`
        : '',
    pullable: true,
    refused: false,
  };
};

/**
 * The rows one brand renders: **every** platform, in `CATALOG_PLATFORMS` order.
 *
 * A platform the answer does not carry becomes a `no_target` row rather than being skipped,
 * because a brand page that showed only the platforms a brand has targets on would make
 * "Kindal is off for this brand" indistinguishable from "the page has no Kindal row" — and
 * the user asked for all the links, including the ones that are not there yet.
 */
export const rowsForPlatforms = (
  answer: PlatformTargetRow[] | null | undefined,
  parkedPlatforms: readonly string[] = []
): ClassifiedRow[] => {
  const byPlatform = new Map<string, PlatformTargetRow>();
  (Array.isArray(answer) ? answer : []).forEach((row) => {
    const key = text(row?.platform).toLowerCase();
    if (key && !byPlatform.has(key)) byPlatform.set(key, row);
  });
  return CATALOG_PLATFORMS.map((platform) =>
    classifyPlatformRow(byPlatform.get(platform) ?? null, platform, parkedPlatforms)
  );
};

/** How many of the six rows are ready. */
export const countReady = (rows: ClassifiedRow[]): number =>
  rows.filter((row) => row.state === 'ready').length;

/** "3 of 6 platforms have a link" — the line above a brand's rows, stated not implied. */
export const describeRows = (rows: ClassifiedRow[]): string => {
  const ready = countReady(rows);
  const total = rows.length;
  return `${ready} of ${total} platform${total === 1 ? '' : 's'} ha${
    ready === 1 ? 's' : 've'
  } a link`;
};

/* ---------------------------------------------------------------------------
 * The PULL control — §T85's four states, scoped to one platform
 * -------------------------------------------------------------------------*/

/**
 * The pull state of ONE (brand, platform) pair.
 *
 * `BrandsPage.tsx` keys §T85's state by brand (`pull_state` on the `GET /api/brands` row);
 * this page keys it by brand **and** platform, because pressing Mercari must not relabel
 * the Kindal button. `states` is what this client knows about presses it made, and `server`
 * is what the brand row says — a pull the page did not start (another tab, the Brands page).
 *
 * Precedence is §T85's own rule, restated rather than re-decided: **`done` and `failed` are
 * only ever painted from an outcome the server reported.** A click that starts a pull sets
 * `running`; nothing here can say `done` for work it did not see finish. The one place
 * the client's knowledge wins is a local `failed` (a 409 refusal, a transport error), which
 * must not be overwritten by a stale server `running` — a refused pull has to look refused.
 */
export type PullKey = string;

export const pullKey = (brandId: number | null, platform: string): PullKey =>
  `${brandId ?? 'none'}:${String(platform).toLowerCase()}`;

export interface LocalPull {
  state: BrandPullState;
  message: string;
  targets?: number;
}

export const pullStateFor = (
  brandId: number | null,
  platform: string,
  states: Record<PullKey, LocalPull> | null | undefined,
  serverState: BrandPullState | null | undefined
): BrandPullState => {
  const local = states?.[pullKey(brandId, platform)];
  const server = serverState ?? 'idle';
  if (server === 'done' || server === 'failed') return server;
  if (local?.state === 'failed') return 'failed';
  if (local?.state === 'running') return 'running';
  if (local?.state === 'done') return 'done';
  return server;
};

/**
 * The sentence under the PULL button, from §T85's own `pullStateLabel()`.
 *
 * Not re-implemented: the Brands page and this page must say the same words for the same
 * state, so the wording lives in `brandsPage.ts` and this function only chooses the row to
 * hand it — the server's sentence when the server reported, this client's refusal when the
 * client was refused. A local message with no server outcome is what the two-state row
 * would otherwise render as a bare `failed`, which is the tick-with-no-number §T85 forbids.
 */
export const pullLabelFor = (
  state: BrandPullState,
  local: LocalPull | null | undefined,
  serverRow: { pull_message?: string | null; pull_total_targets?: number | null } | null | undefined,
  platform: string
): PullLabel => {
  const localMessage = text(local?.message);
  const localTargets = Number(local?.targets ?? 0) || 0;
  const label = pullStateLabel(state, serverRow ?? null, localTargets || undefined);
  // A running or failed pull the SERVER did not report is this client's news, so the
  // sentence has to come from this client — prefixed with the platform, because 50 brands ×
  // 6 buttons means "Pull failed: A scan is already running" without a platform name could
  // be any row on the page.
  const wantsLocal = (state === 'failed' || state === 'running') && localMessage !== '';
  return wantsLocal
    ? { ...label, detail: `${platformLabel(platform)}: ${localMessage}` }
    : label;
};

/**
 * Whether the PULL button is disabled, and the reason shown on it.
 *
 * A refused row is **disabled with its sentence on it**, not hidden: the page's whole job
 * is to show all six platforms, and a missing button reads as a missing platform. The
 * sentence is `row.message`, which already names the platform (acceptance (c)).
 */
export const pullBlockerFor = (
  row: ClassifiedRow,
  brandActive: boolean,
  busyElsewhere: boolean
): string => {
  if (!brandActive) return 'This brand is inactive, so there is nothing to pull.';
  if (row.state === 'parked') return row.message;
  if (row.state === 'no_target') return row.message;
  if (row.state === 'off') return row.message;
  if (row.state === 'unknown') return row.message;
  if (busyElsewhere) {
    return `A scan is already running. Wait for it to finish, then pull ${row.label}.`;
  }
  return '';
};