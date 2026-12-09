/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
// §T100: `buildMercariUrl`/`buildRakutenUrl` are gone. The brand page links the URL the API
// serves (the STORED target — the same string the scan fetches).
// §T103: the Query Builder's preset list is gone too, so `MASTER_CATALOG` here is now ONLY
// the §T70 matcher's catalogue (the umbrella comparison at `matchesBrandInUmbrella`) and the
// add-a-listing form's brand suggestions — never a search-URL source and never a brand menu
// on the Brands page path.
import { 
  MASTER_CATALOG, 
  BRAND_UMBRELLAS,
  BrandEntry 
} from "./data/catalog";
// §T100: the brand page's per-platform rows. The classifier, the six-platform order and
// §T85's four pull states live in these two pure modules (pinned under `tsx`), and the one
// external-URL link is `UrlLink` — shared with the Brands edit form so the two cannot drift.
import {
  CATALOG_PLATFORMS,
  ClassifiedRow,
  LocalPull,
  PlatformTargetRow,
  describeRows,
  platformLabel,
  pullBlockerFor,
  pullKey,
  pullLabelFor,
  pullStateFor,
  rowsForPlatforms,
} from "./utils/brandPlatformRows";
import { describeLastPulled, pullStateOf } from "./utils/brandsPage";
// §T115: navigation INSIDE this one page. The page is ~51 brand cards x 6 platform rows, and the
// only narrowing control was a free-text filter that unmounts every card it does not match — so
// browsing the catalogue meant scrolling 300 rows with nothing sticky and no way back up. Every
// decision (the anchor id, the pill order, the label fallback, the disambiguation, the scroll
// behaviour, the threshold) lives in `utils/brandPageNav.ts`, pinned by its own `tsx` suite,
// because this repo's image has no DOM harness. `App.tsx` only glues, as §T100/§T105 do.
import {
  BACK_TO_TOP_CLASSES,
  BACK_TO_TOP_ID,
  BACK_TO_TOP_LABEL,
  PILL_CLASSES,
  PILL_ROW_CLASSES,
  REDUCED_MOTION_QUERY,
  TOP_ANCHOR_ID,
  brandAnchorId,
  brandDisplayLabel,
  brandNavEntries,
  describePillRow,
  pillAccessibleName,
  scrollBehaviour,
  // §T115b: the card's scroll offset is MEASURED from the live bar, not a `scroll-mt-*` class —
  // a fixed class is a build-time guess at a run-time value, and once the pills wrap the bar is
  // 206px at 1280px and ~340px at 375px. See the measurement note on `PILL_ROW_CLASSES`.
  scrollOffsetStyle,
  scrollTarget,
  showBackToTop,
} from "./utils/brandPageNav";
// §T103: `CopyUrlButton` is the link's copy control, in the same module for the reason
// §T100 gives — the per-platform row is not duplicated, and neither is its link's sibling.
import { CopyUrlButton, UrlLink } from "./components/UrlLink";
// §T105: `describeLastPulled()` is §T85's ONE age formatter ("Never pulled" / "Pulled 3 h
// ago"), reused per platform row. A second formatter here would be a third copy of the same
// sentence — the constraint §T100 applied to the platform order, applied again to the words.
// §T70: one brand however the stores spelled it, and one house however many lines it has. The
// brand filter used to be `item.brandName !== selectedBrand` -- an exact compare that dropped
// every row filed under a store's own spelling. Both the predicate and the round-robin key now
// come from this one module, so they cannot disagree. See `brandMatch.test.ts` (61 checks).
import {
  matchesBrandInUmbrella,
  umbrellaLabel,
} from "./utils/brandMatch";
// §T86: the feed's brand dropdown reads `GET /api/brands` — one fetch client (`notifierApi`) and
// one set of rules (`utils/brandDropdown`). `MASTER_CATALOG` is no longer an option source.
import { BrandSourceState, fetchBrandSource } from "./utils/brandDropdown";
import { notifierApi } from "./utils/notifierApi";
// §T95: the "enabled but cannot send" signal — read, never decided, on the client.
import {
  NotifierHealthReading,
  menuBadgeHint,
  notifierBadgeCount,
  readNotifierHealth,
} from "./utils/notifierHealth";
import { INITIAL_LISTINGS } from "./data/seedListings";
import { hydrateDisabledPlatforms, isPlatformDisabled, parkedPlatformNames } from "./data/platformPolicy";
import { PLATFORM_CONFIGS } from "./data/platforms";
import { ListingItem, PlatformType, ProductCategory, ListingCategory, ScanProgress, ScanStatusPayload, PlatformScanStatus, ViewMode, Currency, FeedSortKey, FeedWindowCount } from "./types";
// §T93 part 3: the orderings themselves (`compareListedDesc`, `interleaveByBrand`) are no
// longer applied here — the server orders the window. Only the §T20 coverage counter is used.
import { countListedDates } from "./utils/interleave";
// §T93 part 3: which sort modes the server answers (`?sort=`) and which stay client-side —
// one list shared by the request and the render, so they cannot disagree.
import { requestSortKey, serverSortKey, toFeedSortKey } from "./utils/sortOptions";
// §T59: the `Last 30 days` / `All time` toggle is a real filter that really diverges, but a
// table younger than 30 days makes the two modes *necessarily* identical — so the UI states the
// actual data age instead of leaving an unchanged result looking like a broken button. The
// wording is pure and lives in one module — see `src/utils/feedWindowAge.test.ts`.
import {
  FeedWindowAge,
  describeWindowCollapse,
  describeWindowDelta,
  describeWindowTooltip,
  windowAgeLabel,
} from "./utils/feedWindowAge";
// §T54: sold listings stay visible and searchable (past pricing is useful) but must never look
// purchasable. All of the sold semantics live in one pure module so they are testable without a
// DOM — see `src/utils/soldState.test.ts`.
import {
  DEFAULT_SOLD_FILTER,
  SOLD_FILTER_STORAGE_KEY,
  SoldFilter,
  countSoldListings,
  matchesSoldFilter,
  toSoldFilter,
  toggleSoldFilter,
} from "./utils/soldState";
import { ListingCard } from "./components/ListingCard";
import { ListingCompactCard } from "./components/ListingCompactCard";
import { ListingRow } from "./components/ListingRow";
import { ListingDetailModal } from "./components/ListingDetailModal";
import { FilterBar } from "./components/FilterBar";
import { ScanBanner } from "./components/ScanBanner";
import { CaptchaPanel } from "./components/CaptchaPanel";
import { NotifierPanel } from "./components/NotifierPanel";
import { NotifierHealthBanner } from "./components/NotifierHealthBanner";
// §T126: the feed's own sentence about a price that is a built-in fallback, not a market rate.
// §T95's banner is the precedent the card names — same shape, different fact.
import { FxRateFallbackBanner } from "./components/FxRateFallbackBanner";
import { RetentionSettings } from "./components/RetentionSettings";
// §T78: the daemon's cadence — the cheap sweep and the full resweep, separately.
import { ScanScheduleSettings } from "./components/ScanScheduleSettings";
// §T74: the Brands page — the UI half of the brands split (§T73 is the API).
import { BrandsPage } from "./components/BrandsPage";
// §T71: "Mark all seen" is one component rendered in the FilterBar AND in the bottom pager
// bar, from one handler and one count — the §T41 shape. Wording and colour live in
// `utils/seenAction.ts`, pinned by `seenAction.test.ts`.
import { MarkAllSeenButton } from "./components/MarkAllSeenButton";

/**
 * Default noVNC endpoint (matches config.py VNC_URL); used only until the backend
 * reports its own value via /api/scan/status.
 */
const DEFAULT_VNC_URL = "http://localhost:6080/vnc.html?autoconnect=1&resize=scale";

/**
 * Point the noVNC URL at the host this dashboard was reached from.
 *
 * The backend reports a localhost URL, which is correct on the scan machine but
 * wrong when the dashboard is opened through a port forward / another host.
 * Rewriting the host keeps the in-panel browser working without editing VNC_URL,
 * as long as the VNC port is forwarded too (see RUNNING.md).
 */
const resolveVncUrl = (vncUrl?: string): string => {
  const raw = (vncUrl || "").trim() || DEFAULT_VNC_URL;
  try {
    const parsed = new URL(raw);
    if (
      typeof window !== "undefined" &&
      window.location.hostname &&
      window.location.hostname !== parsed.hostname
    ) {
      parsed.hostname = window.location.hostname;
    }
    return parsed.toString();
  } catch {
    return raw;
  }
};
import {
  queryLiveExchangeRate,
  refreshStoredRate,
  getCachedExchangeRate,
  nextCurrencyInCycle,
  readTargetCurrency,
  saveTargetCurrency,
  secondsSince,
  type LiveRateResult,
} from "./utils/exchangeRate";
import { describeCategorySelection, matchesCategoryFilter } from "./utils/productCategories";
// §T113: the menu's currency control renders `TARGET_CURRENCY_OPTIONS` (the base excluded)
// with `CURRENCY_LABELS` / `CURRENCY_SYMBOLS`; `CURRENCY_OPTIONS` is no longer referenced here
// because the base must not be offerable as a target.
import {
  CURRENCY_LABELS,
  CURRENCY_SYMBOLS,
  TARGET_CURRENCY_OPTIONS,
} from "./utils/currencyPairs";
// §T119: the age sentence printed under the menu's currency dropdown, and the bucket its colour
// comes from — the same helpers `FilterBar`'s badge uses, so the two cannot disagree.
import { describeRateUpdatedAt, rateFreshness } from "./utils/fxFreshness";
import { API_BASE } from "./utils/apiBase";
import {
  GRID_COLUMN_MIN,
  GRID_COLUMN_MAX,
  COMPACT_COLUMN_MIN,
  COMPACT_COLUMN_MAX,
  clampColumns,
  readStoredColumns,
  renderedColumns,
} from "./utils/columns";
import { dedupeMarketplaceDuplicates } from "./utils/dedupe";
import { mapScanStatus, platformScanStatesFromTargets } from "./utils/scanStatus";
// §T84: the scan path's total readers. Every network answer becomes a tag here, and every
// status payload is shape-gated before it can reach a render-phase `useMemo`.
import {
  describeFailedCheck,
  describeScanStart,
  isScanStatusPayload,
  parseJsonResponse,
  parseScanResponse,
  sanitiseScanStatusPayload,
  scanApiUrl,
  scanPollBackoffMs,
  scanPollGivenUp,
  SCAN_STATUS_UNREACHABLE,
  type ParsedResponse,
  type ResponseLike,
} from "./utils/scanRequest";
import { LastPullPayload } from "./utils/lastPull";
// §T82: the watchlist is the SERVER's list, keyed by `itemKey`. These are the pure rules
// (query flag, §T22 read, the one-shot localStorage migration, the star's identity) so the
// suite can pin them without a DOM.
import {
  clearLegacyWatchlist,
  isWatchlisted,
  migrationSucceeded,
  planLocalStorageMigration,
  readLegacyWatchlist,
  withWatchlist,
  watchlistEmptyMessage,
  watchlistQueryParams,
  watchlistStatusLine,
} from "./utils/watchlist";
// §T96: the seen set is the SERVER's, keyed by `itemKey`. These are the pure rules (the
// `itemKey` identity, §T22's read, the one-shot localStorage migration, the Mark-all-seen write
// and the sentence), so `seenState.test.ts` can pin them with no DOM; the fetches are in
// `seenApi.ts` because `apiUrl()` needs `import.meta.env`.
import {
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
} from "./utils/seenState";
import * as seenApi from "./utils/seenApi";
// §T111: the Undo behind Mark-all-seen. The offer (which keys, and the set to restore) and the
// bounded window live in the pure module, pinned by `seenUndo.test.ts`; this file owns only the
// state, the timer and the `unmarkItemViewed()` replay.
import { SEEN_UNDO_MS, undoOfferFor, withUndoneSeen, type SeenUndoOffer } from "./utils/seenUndo";
// §T83: the feed search. The SERVER decides which rows exist (`?q=` on `/api/listings` and
// `/api/listings/count`); this module only wires the debounce, the query string, the page
// reset, the §T22 authority rule and the pager's sentence. The client-side predicate is
// kept below as a defence — where the two disagree, the server wins.
import {
  clearSearch,
  normaliseSearchTerm,
  reconcileSearchRows,
  searchDebounceMs,
  searchPageAfter,
  searchPagerLabel,
  searchQueryParams,
  searchWindowCount,
} from "./utils/feedSearch";
import {
  AppDestination,
  DEFAULT_DESTINATION,
  destinationFor,
  destinationsInGroup,
  MENU_GROUPS,
  selectedMenuEntry,
  titleFor,
} from "./utils/navigation";
// §T99: the add-listing-by-URL form is a page now (`selectedTab === "track"`), and its
// body lives in one component so the page and the dialog it replaced cannot drift.
import { TrackItemPage } from "./components/TrackItemPage";
import { 
  Search, 
  ExternalLink, 
  // §T103 removed `Copy`, `Check` and `SlidersHorizontal`: their only remaining uses
  // were the Query Builder's copy button and its menu icon / page heading. `ExternalLink`
  // STAYS — the brand page's per-platform rows still open the server's URL in a tab.
  // §T102 removed `Terminal` and `Layers`: their only remaining use was the two menu
  // icons / page icons of the Playwright suite and Target Bookmarks destinations.
  ShoppingBag, 
  ArrowUpRight,
  Sparkles,
  RefreshCw,
  // §T113: the burger menu's currency control. The label glyph the footer's "Convert JPY to"
  // heading carries, so the one setting in the menu reads as a money control, not a link.
  DollarSign,
  // §T100: the PULL control's four states — spinning / failed / done / idle — and the
  // banner's dismiss. Same icons the Brands page's Pull column uses, so the two agree.
  Loader2,
  CheckCircle2,
  Plus,
  X,
  Store,
  LayoutGrid,
  List,
  Clock,
  TrendingDown,
  Bookmark,
  Bell,
  Menu,
  Settings,
  AlertTriangle,
  // §T112: the Options → CAPTCHA solve card, moved here from the feed. `CheckCircle2`
  // was already imported; these two are the card's icon and its "open the live
  // browser" glyph, the same pair `ScanBanner` uses so the two read as one feature.
  ShieldAlert,
  Unlock
} from "lucide-react";

/**
 * Rows per page of the unified feed (TASKS.md §T17, selector added in §T23).
 *
 * 600 is the pre-paging first paint, kept as the default: it is where every platform's
 * long tail is already inside the window, so page 1 looks exactly like it did before
 * paging existed. 2,000 is `MAX_FEED_LIMIT` in `python_app/app.py` -- the largest page
 * the API serves -- and every option is a *page* size, not a cap on how many listings
 * the feed can reach: the pager walks the whole retained window either way.
 */
const FEED_PAGE_SIZES = [600, 1200, 2000] as const;
const DEFAULT_FEED_PAGE_SIZE = 600;

/**
 * localStorage cache for the feed list (TASKS.md §T22).
 *
 * The cache exists so a reload with the backend *unreachable* still shows the last
 * rows the browser saw. It is not a source of truth: after §T16's purge the DB held
 * 0 kindal rows while an open tab could still render the deleted ones, because
 * `syncListingsFromBackend` only replaced the list on a **non-empty** answer. So the
 * key carries a schema version (a bump invalidates every cached copy at once, e.g.
 * after a purge) and the cache is only ever written once the backend has answered.
 */
const LISTINGS_CACHE_KEY = "jdf_unified_listings_v2";
const LEGACY_LISTINGS_CACHE_KEY = "jdf_unified_listings";

/**
 * Marketplace platforms, mirroring `utils/dedupe.ts` (kept local because §T22 is an
 * App.tsx change). Mercari/Rakuten search cards carry no condition -- only the
 * per-target detail enrichment fills it -- so a missing condition there means "not
 * exposed", not "not detailed".
 */
const MARKETPLACE_PLATFORMS: PlatformType[] = ["mercari", "rakuten"];

const storedFeedPageSize = (): number => {
  try {
    const saved = Number(localStorage.getItem("jdf_feed_page_size"));
    return (FEED_PAGE_SIZES as readonly number[]).includes(saved) ? saved : DEFAULT_FEED_PAGE_SIZE;
  } catch {
    return DEFAULT_FEED_PAGE_SIZE;
  }
};

/**
 * The persisted sort choice, or `null` when the user never picked one. `null` lets the
 * feed pick a mode per view (see `sortBy` below) instead of freezing today's default.
 *
 * Validation uses `toFeedSortKey()` against `SORT_OPTIONS` (`src/utils/sortOptions.ts`), the
 * same list `FilterBar` renders: a new mode cannot be added to the menu without becoming
 * valid here. A stale key from an older build (or a hand-edited value) yields `null` and the
 * per-view default rather than an unselected `<select>`.
 */
const storedSortPref = (): FeedSortKey | null => {
  try {
    return toFeedSortKey(localStorage.getItem("jdf_sort_by"));
  } catch {
    return null;
  }
};

/**
 * Everything the pager bar *shows* and *drives*. `App` builds one of these objects and
 * hands the **same** object to both instances (§T41), so the two bars are two views of
 * one state rather than two pagers that have to be kept in agreement.
 */
interface FeedPagerState {
  /** 0-based, exactly like `feedPage`. Printed as `page + 1`. */
  page: number;
  /** `null` until `/api/listings/count` has answered; then the label prints "Page N" alone. */
  totalPages: number | null;
  hasNext: boolean;
  loading: boolean;
  pageSize: number;
  /** `gotoFeedPage()` — the same function both instances call. */
  onGotoPage: (next: number) => void;
  /** The §T23 rows-per-page handler; both selects drive the one state. */
  onPageSizeChange: (next: number) => void;
  loadedCount: number;
  windowTotal: number | null;
  selectedPlatform: PlatformType | "all";
  loadedPlatformCounts: Record<string, number>;
  platformTotals: Record<string, number>;
  allTime: boolean;
  onToggleAllTime: () => void;
  /**
   * §T59: how much history is retained, from `/api/listings/count` → `data`. `null` until the
   * count answers (or on a backend without the field), which the bar renders as "no claim"
   * rather than as an age.
   */
  windowAge: FeedWindowAge | null;
  /**
   * §T59: `LISTING_RETENTION_DAYS`, so the bar can say when retention itself is shorter than
   * the 30-day window. `null` when the backend did not say — never guessed here.
   */
  retentionDays: number | null;
  /**
   * §T71: the "Mark all seen" control, carried by this object for the same reason the page
   * number is — the footer bar is where a reader finishes, so the bulk action has to be
   * reachable there, and it must be the **same** `pageCount` and the **same** handler as
   * the FilterBar instance.
   *
   * §T93 part 2: `pageCount` is **`filteredListings.length`** — the rows the grid is
   * showing on this page — because that is the exact set `handleMarkAllSeen()` writes. It used
   * to be `listings.length - seenIds.length` (the loaded *window*, up to 2,000 rows) while the
   * write covered the page, which is where "Mark 100 seen" / "Mark 98 seen" came from: a
   * label counting one set and a button writing another.
   */
  pageCount: number;
  onMarkAllSeen: () => void;
  /**
   * §T111: the live Undo offer, or `null`. Carried on this object for the same reason
   * `pageCount` is — the footer instance must offer the **same** undo as the FilterBar instance,
   * from the same `App` state, so the two can never disagree about what the last press was.
   */
  undo: SeenUndoOffer | null;
  onUndoMarkAllSeen: () => void;
}

interface FeedPagerProps {
  /** DOM id of the bar itself: `feed-pager` (top) / `feed-pager-bottom` (§T41). */
  id: string;
  pager: FeedPagerState;
  /**
   * Rendered as the `<select>`'s `id` **only when supplied** (§T41): two elements cannot
   * share a DOM id, so just the top instance claims `select-feed-page-size`. The bottom
   * bar is addressable as `#feed-pager-bottom select`. Both keep the `Rows per page`
   * aria-label, so neither loses its accessible name.
   */
  pageSizeSelectId?: string;
  /** Margin for where this instance sits: `mb-4` above the grid, `mt-4` below it. */
  className: string;
}

/**
 * The feed pager bar — page X of N, loaded-vs-available per platform, rows per page,
 * prev/next, and the 30-day / all-time window toggle (TASKS.md §T17 paging, §T23 page
 * size + platform scoping).
 *
 * §T41 renders this **twice**, above and below the listings grid, because one page of
 * 600 rows is taller than a viewport and a pager that only exists at the top cannot be
 * reached from the bottom of the page. It is one component rather than two copies of
 * the markup on purpose: both instances read the same props from `App`'s single
 * `feedPage` / `feedPageSize` / `feedLoading` state, so "change the size at the bottom
 * and the top follows" is a property of the data flow, not something to remember to
 * keep in sync. Two copies of the bar would drift the moment one changed — the disabled
 * logic and the §T23 per-platform denominator are the parts that would drift silently.
 */
function FeedPager({ id, pager, pageSizeSelectId, className }: FeedPagerProps) {
  const {
    page,
    totalPages,
    hasNext,
    loading,
    pageSize,
    onGotoPage,
    onPageSizeChange,
    loadedCount,
    windowTotal,
    selectedPlatform,
    loadedPlatformCounts,
    platformTotals,
    allTime,
    onToggleAllTime,
    windowAge,
    retentionDays,
    pageCount,
    onMarkAllSeen,
    undo,
    onUndoMarkAllSeen,
  } = pager;

  // §T59: worded once, here, from the API's own numbers. `windowCollapse` is the sentence
  // that stops an identical pair of results reading as a broken button; `windowDelta` is the
  // opposite case (the modes really differ right now) and is never rendered when they do not.
  const windowAgeTitle = windowAgeLabel(windowAge).replace(/^Data: /, "");
  const windowCollapse = describeWindowCollapse(windowAge, retentionDays);
  const windowDelta = windowCollapse ? "" : describeWindowDelta(windowAge);

  return (
    <div
      id={id}
      className={`flex flex-wrap items-center gap-x-4 gap-y-2 ${className} px-3 py-2 rounded-xl bg-[#0f1622]/80 border border-slate-800 text-xs text-slate-300`}
    >
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => onGotoPage(page - 1)}
          disabled={page === 0 || loading}
          className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed border border-slate-700 font-medium"
        >
          ‹ Prev
        </button>
        <span className="font-mono px-1" id={`${id}-page`}>
          {/* §T83: `of N` is the denominator of the CURRENT result set. With a search applied
              that is the number of matches, so a narrow search reads `Page 1 of 1` — the
              user's "putting it into 1 page". The wording (and the zero-match and
              unanswered cases) is pinned in `utils/feedSearch.test.ts`. */}
          {searchPagerLabel({ total: windowTotal, pageSize }, page + 1)}
        </span>
        <button
          type="button"
          onClick={() => onGotoPage(page + 1)}
          disabled={!hasNext || loading}
          className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed border border-slate-700 font-medium"
        >
          Next ›
        </button>
        <select
          id={pageSizeSelectId}
          aria-label="Rows per page"
          value={pageSize}
          onChange={(e) => onPageSizeChange(Number(e.target.value))}
          disabled={loading}
          title="Rows per page. Every size still walks the whole retained window; 2,000 is the API's maximum page."
          className="ml-1 px-1.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 disabled:opacity-40 border border-slate-700 font-mono text-xs text-slate-200 cursor-pointer focus:outline-none focus:border-blue-500"
        >
          {FEED_PAGE_SIZES.map(size => (
            <option key={size} value={size}>
              {size} / page
            </option>
          ))}
        </select>
      </div>

      <span className="text-slate-500">|</span>

      <span>
        Loaded{" "}
        <span className="font-mono text-emerald-300">{loadedCount}</span> of{" "}
        <span className="font-mono text-emerald-300">{windowTotal ?? "?"}</span> in window
        {selectedPlatform !== "all" ? ` (${selectedPlatform} only)` : ""}
      </span>

      <div className="flex flex-wrap items-center gap-1">
        {/* `loaded` of `available`, per platform (§T17). The platforms are the union of
            the rows this page holds and the window totals the server reported, so a
            platform that exists in the window but has nothing on this page is still
            listed -- with `?` for the loaded side, because a `0` next to a 12,432 pill
            reads as if the pill is the broken number (§T28). The pills above are the
            server totals; these are the page. */}
        {Array.from(new Set([...Object.keys(loadedPlatformCounts), ...Object.keys(platformTotals)]))
          .sort((a, b) => Number(platformTotals[b] ?? 0) - Number(platformTotals[a] ?? 0))
          .map((platform) => {
            const loaded = loadedPlatformCounts[platform];
            const available = platformTotals[platform];
            return (
              <span
                key={platform}
                className="px-1.5 py-0.5 rounded bg-slate-800/70 border border-slate-700 font-mono text-[10px] text-slate-400"
                title={
                  loaded === undefined
                    ? `nothing loaded on this page; ${available ?? "?"} ${platform} rows in the window`
                    : `${loaded} of ${available ?? "?"} ${platform} rows loaded`
                }
              >
                {platform} {loaded ?? "?"}/{available ?? "?"}
              </span>
            );
          })}
      </div>

      {/* §T59: the toggle and the data age are one group. The tooltip used to claim
          "Showing rows first seen in the last 30 days" unconditionally, which is true of
          the *filter* and false of the *data* whenever the table is younger than 30 days —
          so two identical views looked like a broken button. The tooltip now appends why
          the two modes contain the same rows, the age is a number beside the button
          (§T33/§T54's words-not-colour rule), and an existing gap between the modes is
          stated with its size instead of being left for the user to notice. */}
      <span className="ml-auto flex flex-wrap items-center gap-x-2 gap-y-1">
        {/* §T71: the bulk action joins the pager at the BOTTOM of the page, so it is reachable
            where the reading ends — the same reason §T41 put Next there. One component, one
            handler, one disabled rule; `FooterSeenSlot` renders nothing in the top bar. */}
        <FooterSeenSlot barId={id} pager={pager} />
        <span
          id={`${id}-window-age`}
          className="font-mono text-[10px] text-slate-400 px-1.5 py-0.5 rounded bg-slate-800/70 border border-slate-700"
          title={
            windowCollapse
              ? `Retained inventory: ${windowAgeTitle}. ${windowCollapse}`
              : `Retained inventory: ${windowAgeTitle}`
          }
        >
          {windowAgeLabel(windowAge) || "Age unknown"}
        </span>
        <button
          type="button"
          onClick={onToggleAllTime}
          disabled={loading}
          className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 disabled:opacity-40 border border-slate-700 font-medium"
          title={describeWindowTooltip(allTime, windowAge, retentionDays)}
        >
          {allTime ? "All time" : "Last 30 days"}
        </button>
        {windowCollapse && (
          <span
            id={`${id}-window-collapse`}
            className="text-[10px] text-slate-400"
            data-testid="window-collapse-note"
          >
            same rows — {windowCollapse}
          </span>
        )}
        {windowDelta && !windowCollapse && (
          <span id={`${id}-window-delta`} className="text-[10px] text-slate-400">
            {windowDelta}
          </span>
        )}
      </span>
      {loading && <span className="text-slate-500 animate-pulse">loading…</span>}
    </div>
  );
}

/**
 * Where the §T71 copy of "Mark all seen" sits: inside the pager bar when the pager is the
 * **bottom** one (`#feed-pager-bottom`), and nowhere when it is the top one.
 *
 * The id is what decides, not a separate prop, because the id is already the one thing that
 * distinguishes the two instances (§T41) and a second "am I the footer?" flag would be a
 * second thing to keep in agreement with it. The same `MarkAllSeenButton` component renders
 * the FilterBar instance, from the same `pageCount` (§T93) and the same `onMarkAllSeen`, so
 * the button, its count and its disabled state exist once and appear twice.
 */
function FooterSeenSlot({ barId, pager }: { barId: string; pager: FeedPagerState }) {
  if (barId !== "feed-pager-bottom") return null;
  return (
    <MarkAllSeenButton
      id="btn-mark-all-seen-footer"
      pageCount={pager.pageCount}
      onMarkAllSeen={pager.onMarkAllSeen}
      undo={pager.undo}
      onUndo={pager.onUndoMarkAllSeen}
    />
  );
}

/**
 * The icon each destination carries in the burger menu (§T51).
 *
 * Same icons the tabs used, so the menu reads as the tab bar re-homed rather than
 * as a new surface. Kept here, not in `navigation.ts`, because that module is the
 * data half the test suite imports and this is JSX.
 */
const DESTINATION_ICONS: Record<AppDestination, React.ReactNode> = {
  feed: <Sparkles className="w-4 h-4" />,
  catalog: <ShoppingBag className="w-4 h-4" />,
  // §T103 removed `builder: <SlidersHorizontal … />` here (and the import with it). This
  // `Record<AppDestination, …>` is the third place the union is written out, so `tsc`
  // flagged the stale member the moment `"builder"` left `AppDestination` — the same
  // type-system catch §T102 relied on when it removed `targets` and `python` here.
  // §T102 removed `targets: <Layers … />` here: the destination and its page are gone.
  notifier: <Bell className="w-4 h-4" />,
  // §T74: the Brands page. `Bookmark` rather than `ShoppingBag`, because `catalog`
  // already holds the bag and the two are different things — the catalogue is the
  // list of brands, `catalog` is one card per brand with direct links.
  brands: <Bookmark className="w-4 h-4" />,
  // §T99: Track Item URL — the add-a-listing page. `Plus`, the icon the header button
  // carried, so the entry reads as the same action it replaced.
  track: <Plus className="w-4 h-4" />,
  options: <Settings className="w-4 h-4" />,
};

interface AppMenuProps {
  /** The destination currently rendered, so its entry can be marked current. */
  selected: AppDestination;
  /** Choose a destination. The caller also closes the menu (§T51). */
  onSelect: (destination: AppDestination) => void;
  /** Close without choosing (backdrop, Escape, the × button). */
  onClose: () => void;
  /**
   * Backend reachability, printed as a read-only dot in the menu footer. This is
   * the *moved* status chip's information, not the chip itself: the actionable
   * version (the re-check) lives in Options (§T51), so the footer answers "is this
   * a stand-alone build?" without offering a control the user did not open the menu
   * for. §T102 removed that chip's second control, the jump to the local-setup page.
   */
  backendConnected: boolean;
  backendChecking: boolean;
  /**
   * §T95: how many channels are **enabled and unable to send**. Shown as a count on the
   * Notifier entry — the one place "notifications are on but nothing will arrive" is
   * visible without opening anything. `0` renders no badge at all, and a disabled channel
   * never contributes (that is a deliberate choice, not a fault).
   */
  notifierUnconfigured: number;
  /** The badge's tooltip: names the channels and says where to fix them. */
  notifierUnconfiguredHint: string;
  /**
   * §T113: the currency pair's **target** — the one setting behind `JPY -> target`.
   *
   * This is the control, and it is deliberately a *control* rather than a destination: the
   * owner's words were *"move the currency drop down menu directly to the menu (not a new page
   * in the menu)"*, so `DESTINATIONS` gains nothing and `navigation.test.ts` keeps passing
   * untouched. It arrives as a value plus the setter `App` already owned
   * (`handleSelectCurrencyTarget`) — the SAME path the two deleted selects used, so the menu
   * and `#btn-toggle-currency` cannot drift apart.
   */
  currencyTarget: Currency;
  onSelectCurrencyTarget: (target: Currency) => void;
  /**
   * §T119: when the rate for `currencyTarget` was fetched, so the age can be printed **under the
   * dropdown that chose it**. The owner: *"Can we move the last refreshed under the currency drop
   * down"* — the age already exists in `FilterBar`'s badge, but answering "which rate, and how old
   * is it" should not need a look in two different corners of the screen.
   *
   * `null` is a real state, not missing data: the backend serves `updated_at: null` for a currency
   * it has never fetched, and the label says so rather than stamping "now" (§T57's whole rule).
   */
  rateAgeSeconds: number | null;
  rateUpdatedAt: string | null;
  /** The §T57 age colour, so the new label and the toolbar badge cannot disagree about urgency. */
  rateFreshnessClass: string;
  onRefreshRate: () => void;
  isRefreshingRate: boolean;
  rateRefreshMessage: string;
}

/** The "current" pill on the menu entry for the view that is already showing. */
const CurrentTag: React.FC = () => (
  <span className="mt-0.5 shrink-0 text-[10px] font-mono px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-300">
    current
  </span>
);

/**
 * The burger menu (§T51): every destination the app has, one entry each.
 *
 * A panel anchored under the header, not a full-page route. The pre-§T51 app had
 * six tabs and six `selectedTab === …` panels, both in this file, and §T51's
 * brief was *"can add to burger menu and access them as different pages"* — so the
 * panel is the page and the menu is the way in. A router would have been a new
 * dependency for six destinations, which the card's constraints rule out; the
 * existing `selectedTab` state is the routing.
 *
 * Accessibility is the level the tabs had plus the two things a menu needs:
 * `role="menu"` so screen readers announce it as one, and Escape to close. There
 * is no focus trap — this is a disclosure over the current view, not a modal, and
 * the tab bar never trapped focus either.
 */
const AppMenu: React.FC<AppMenuProps> = ({
  selected,
  onSelect,
  onClose,
  backendConnected,
  backendChecking,
  notifierUnconfigured,
  notifierUnconfiguredHint,
  currencyTarget,
  onSelectCurrencyTarget,
  rateUpdatedAt,
  rateAgeSeconds,
  rateFreshnessClass,
  onRefreshRate,
  isRefreshingRate,
  rateRefreshMessage,
}) => {
  // Escape closes the menu the way it closes every other overlay in this app (the
  // listing modal, the solve panel). Registered only while the menu is mounted.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const currentEntry = selectedMenuEntry(selected);
  const feed = destinationFor(DEFAULT_DESTINATION);

  return (
    <>
      {/* Scrim: a click outside the panel closes it, so the view underneath is
          never unreachable — the same property the always-visible tabs had. */}
      <div
        className="fixed inset-0 z-40 bg-black/50 backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        id="app-menu"
        role="menu"
        aria-label="Main menu"
        className="fixed z-50 top-16 sm:top-20 right-1 sm:right-3 w-[min(22rem,calc(100vw-0.5rem))] max-h-[calc(100vh-5rem)] overflow-y-auto rounded-xl border border-[#262f44] bg-[#11141d] shadow-2xl shadow-black/50 p-2"
      >
        {/* The way back to the feed. Not a peer of the other entries: it is the
            default view, so it owns the menu's header slot. */}
        <button
          type="button"
          id={feed.buttonId}
          role="menuitem"
          onClick={() => onSelect(feed.id)}
          className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-left transition-colors ${
            selected === feed.id ? "bg-blue-600/15 text-blue-200" : "text-slate-200 hover:bg-[#1b2130]"
          }`}
        >
          <span className="text-blue-400">{DESTINATION_ICONS.feed}</span>
          <span className="flex-1 min-w-0">
            <span className="block text-sm font-semibold truncate">{feed.label}</span>
            <span className="block text-[11px] text-slate-500">Back to the feed</span>
          </span>
          {selected === feed.id && <CurrentTag />}
        </button>

        <div className="my-1.5 h-px bg-[#1f2638]" />

        {MENU_GROUPS.map((section) => {
          const entries = destinationsInGroup(section.group);
          if (entries.length === 0) return null;
          return (
            <div key={section.group} className="mb-1">
              <div className="px-3 pt-1.5 pb-1 text-[10px] uppercase tracking-wider font-mono text-slate-500">
                {section.heading}
              </div>
              {entries.map((entry) => {
                const isCurrent = currentEntry === entry.id;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    id={entry.buttonId}
                    role="menuitem"
                    onClick={() => onSelect(entry.id)}
                    className={`w-full flex items-start gap-2.5 px-3 py-2.5 rounded-lg text-left transition-colors ${
                      isCurrent ? "bg-blue-600/15 text-blue-200" : "text-slate-200 hover:bg-[#1b2130]"
                    }`}
                  >
                    <span className={`mt-0.5 ${isCurrent ? "text-blue-400" : "text-slate-400"}`}>
                      {DESTINATION_ICONS[entry.id]}
                    </span>
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm font-semibold truncate">{entry.label}</span>
                      {entry.hint && (
                        <span className="block text-[11px] text-slate-500 truncate">{entry.hint}</span>
                      )}
                    </span>
                    {/* §T95: the count of enabled-but-unconfigured channels, on the Notifier
                        entry only. A `0` renders nothing: a zero pill reads as a count of
                        something. The pill is `aria-label`led with the whole sentence, so a
                        screen reader gets the meaning, not a bare number. */}
                    {entry.id === "notifier" && notifierUnconfigured > 0 && (
                      <span
                        id="notifier-health-badge"
                        className="mt-0.5 shrink-0 text-[10px] font-mono px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-200 border border-amber-500/50"
                        title={notifierUnconfiguredHint}
                        aria-label={notifierUnconfiguredHint}
                        data-count={notifierUnconfigured}
                      >
                        {notifierUnconfigured}
                      </span>
                    )}
                    {isCurrent && <CurrentTag />}
                  </button>
                );
              })}
            </div>
          );
        })}

        {/* §T113 — the currency setting, INLINE, and the ONLY control for it.
            The owner: *"the currency is duplicated, see if you can move the currency drop down
            menu directly to the menu (not a new page in the menu)"*. Two things are load-bearing
            about where this sits:

            1. **It is a control, not a destination.** It is rendered here as markup, below
               `DESTINATIONS`' rows, because a destination is a place you navigate to and this is
               a value you set while the menu is open. `DESTINATIONS` therefore gains no row and
               `navigation.test.ts` is untouched — that diff being empty is the proof.
            2. **It writes through the setter `App` already owned**, `handleSelectCurrencyTarget`,
               which is the same path `#btn-toggle-currency` reads from. There is no second
               setter and no second storage key, which is the only way the two can be guaranteed
               not to disagree — the trap this card exists to avoid.

            Why it does not close the menu (`onSelect` is not called, `onClose` is not called):
            choosing a currency is not choosing a place. The menu stays up so the `current` tag
            and the value you just picked are both visible, and the pair control on the feed
            underneath is already re-rendered from the same state.

            `TARGET_CURRENCY_OPTIONS`, not `CURRENCY_OPTIONS`: the base has no meaning as a
            target (§T113, `currencyPairs.ts`), and offering it is what let the deleted toolbar
            select reach a value that made the toggle inert. */}
        <div
          className="mt-1 pt-2 border-t border-[#1f2638] px-1 pb-1"
          /* §T33's rule, applied here: the panel is `role="menu"`, whose children are expected
             to be menu entries, and this block is not one. `role="group"` is the ARIA-correct way
             to say "a named set inside a menu that is not a set of choices about where to go",
             so a screen reader announces the label rather than reading a stray control. */
          role="group"
          aria-label="Currency setting"
        >
          <label
            htmlFor="select-menu-currency-target"
            className="flex items-center gap-1.5 px-2 pb-1 text-[10px] uppercase tracking-wider font-mono text-slate-500"
          >
            <DollarSign className="w-3 h-3" aria-hidden="true" />
            Convert JPY to
          </label>
          <select
            id="select-menu-currency-target"
            value={currencyTarget}
            onChange={(e) => onSelectCurrencyTarget(e.target.value as Currency)}
            title="Currency the toolbar's ¥ JPY button converts into. JPY is what prices are stored in, so it stays the base. The same value the ¥/currency button switches between."
            aria-label="Currency to convert Japanese Yen prices into"
            className="w-full bg-[#1c2231] border border-[#283247] text-slate-200 text-xs font-mono rounded-lg px-2 py-1.5 focus:outline-none focus:border-blue-500 focus-visible:ring-2 focus-visible:ring-emerald-400/60 cursor-pointer"
          >
            {TARGET_CURRENCY_OPTIONS.map((code) => (
              <option key={code} value={code} title={CURRENCY_LABELS[code]}>
                {CURRENCY_SYMBOLS[code]} {CURRENCY_LABELS[code]}
              </option>
            ))}
          </select>
          {/* §T119: the rate's age, directly under the control that chose which rate is in play.
              The owner: *"Can we move the last refreshed under the currency drop down"*.
              Three deliberate properties:
               1. **It is the age, not a verdict.** `describeRateUpdatedAt()` never says "live" or
                  "stale" — that judgement belongs to `rateFreshnessBadge()` in `FilterBar`, which is
                  the only place that knows the rate's `source` and `stale` flag. Two sentences
                  claiming different freshness for the same number is the §T57 defect rebuilt.
               2. **`aria-live="polite"`**, because the age changes while the menu can be open and a
                  reader who cannot see it re-render deserves to be told once, quietly.
               3. **It does not close the menu or steal focus** — it is a `<span>`, not a control. */}
          <p
            id="fx-rate-updated-at"
            aria-live="polite"
            className={`px-2 pt-1 text-[10px] font-mono ${rateFreshnessClass}`}
            title={
              `When the ${currencyTarget} rate was fetched. The worker refreshes it at the top of ` +
              `every scan, so a rate with no recent scan is old, not broken — the age is printed ` +
              `rather than a fresh-looking number (§T57).`
            }
          >
            {describeRateUpdatedAt(rateUpdatedAt, currencyTarget, rateAgeSeconds)}
          </p>
          {/* §T123 (b1): the refresh control, BESIDE the age line and nowhere near the toolbar.
              §T121 deleted `#btn-refresh-fx` from the toolbar on the owner's instruction and named
              this card as its replacement, so this is a new control in a new place rather than the
              old one coming back. The owner: *"b1, a) set both to 10 then"* — b1 is this.

              Three properties, each one a requirement of the card:
               1. **It sends `force_refresh=true`** (`refreshStoredRate()` → `exchangeRateRequestUrl(…,
                  'refresh')`). A plain read does not, and the route defaults the flag to false.
               2. **A failed refresh keeps the previous number AND its true age** — the outcome is
                  decided in `fxRefresh.ts::classifyRateRefresh()`, which returns the PREVIOUS rate on
                  every non-`refreshed` path, so this control cannot blank the screen (§T22).
               3. **With no backend it says so.** A static build has no server-side store to refresh;
                  that is a sentence, not a silent no-op.
              The colour of the age above still comes from `rateFreshness()` — one rule, one place. */}
          <div className="px-2 pt-1 flex items-center gap-1.5">
            <button
              type="button"
              id="btn-refresh-fx-rate"
              onClick={onRefreshRate}
              disabled={isRefreshingRate || currencyTarget === "JPY"}
              className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-mono border border-[#283247] text-slate-300 hover:text-slate-100 hover:bg-[#1b2130] focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60 disabled:opacity-50 disabled:cursor-not-allowed"
              title={
                currencyTarget === "JPY"
                  ? "JPY is the base — there is no conversion rate to refresh"
                  : `Ask the backend to fetch a new ${currencyTarget} rate now (force_refresh). ` +
                    `If it cannot, the current rate and its age stay on screen unchanged.`
              }
              aria-label={
                currencyTarget === "JPY"
                  ? "Nothing to refresh: JPY is the base"
                  : `Refresh the ${currencyTarget} exchange rate now`
              }
            >
              <RefreshCw
                className={`w-3 h-3 ${isRefreshingRate ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              Refresh rate
            </button>
            {/* The outcome, in words. `rateRefreshStatus` is set by the same handler that keeps the
                old number, so this line and the age line can never claim different things about one
                number (§T57's rule, applied to a button this time). */}
            {rateRefreshMessage && (
              <span
                id="fx-rate-refresh-status"
                role="status"
                aria-live="polite"
                className="text-[10px] font-mono text-slate-400 truncate"
                title={rateRefreshMessage}
              >
                {rateRefreshMessage}
              </span>
            )}
          </div>
        </div>

        {/* The moved backend chip's *information*, minus its controls (§T51):
            re-checking is in Options. §T102 deleted the second control, the jump
            to the local-setup page, along with that page. */}
        <div className="mt-1 pt-2 border-t border-[#1f2638] px-3 pb-1 flex items-center gap-2 text-[11px] font-mono text-slate-500">
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              backendConnected ? "bg-emerald-400" : "bg-slate-500"
            }`}
            aria-hidden="true"
          />
          <span className="truncate">
            {backendConnected ? "Backend: Connected (:8080)" : "Backend: Stand-alone"}
          </span>
          {backendChecking && <RefreshCw className="w-3 h-3 animate-spin text-blue-400 shrink-0" />}
          <button
            type="button"
            onClick={onClose}
            className="ml-auto p-1 rounded text-slate-500 hover:text-slate-200 hover:bg-[#1b2130] shrink-0"
            title="Close the menu (Esc)"
            aria-label="Close the menu"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </>
  );
};

export default function App() {
  // Navigation - DEFAULT TO UNIFIED FEED (§T51)
  //
  // The union lives in `utils/navigation.ts` (`AppDestination`) together with the
  // list of destinations the burger menu renders, so a view cannot be declared
  // without also getting a menu entry. §T19's "notifier" and §T51's "options"
  // joined here; `navigation.test.ts` asserts that every panel below has a row
  // there and every row has a panel.
  const [selectedTab, setSelectedTab] = useState<AppDestination>(DEFAULT_DESTINATION);

  // The burger menu's open/closed state (§T51). Local UI state, not persisted:
  // a reload should land on the same view with the menu closed, like any menu.
  const [isMenuOpen, setIsMenuOpen] = useState(false);

  // Choosing a destination always closes the menu, so there is no state in which
  // a click on "Options" leaves the panel floating over the page it replaced.
  const goToDestination = (destination: AppDestination) => {
    setSelectedTab(destination);
    setIsMenuOpen(false);
  };

  // Listings State (§T22): seeded from the versioned cache for an unreachable backend,
  // otherwise replaced wholesale by whatever the backend answers -- including an empty
  // page, which is how a purge reaches an already-open tab.
  const [listings, setListings] = useState<ListingItem[]>(() => {
    try {
      // The unversioned key predates the invalidation rule and may hold rows a purge
      // has since deleted; drop it instead of trusting it.
      localStorage.removeItem(LEGACY_LISTINGS_CACHE_KEY);
      const saved = localStorage.getItem(LISTINGS_CACHE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        // An empty array is a valid cache entry: it means the backend answered
        // "nothing in this window", which must not resurrect the demo seed.
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return INITIAL_LISTINGS;
  });
  // True once the backend has answered at least once. Until then `listings` is the
  // cache or the demo seed and must not be written back as if it were authoritative.
  const [hasBackendSnapshot, setHasBackendSnapshot] = useState(false);

  // §T82: the saved-listings watchlist is **the server's**, keyed by `itemKey`.
  //
  // What this replaced, and why both halves of the user's report were real:
  //  - the list was `localStorage['jdf_watchlist']`, an array of **row ids** (`be-12`, as
  //    mapped by `syncListingsFromBackend()`) seeded with `["lst-01", "lst-03"]`, two
  //    placeholder ids no table ever held — so it died with the browser profile;
  //  - `filteredListings` applied it over the current page's rows, so a saved item on page 2
  //    could not match, the grid came back empty and toggling the filter off was the only
  //    way out. The filter is now a SERVER query (`?watchlist=true` on `/api/listings` and
  //    `/api/listings/count`), which is what lets it reach any page.
  //
  // `watchlist` still holds `itemKey`s (not ids) because the star, the modal and the filter
  // all ask "is this row saved?" — one representation, `utils/watchlist.ts`'s rule.
  const [watchlist, setWatchlist] = useState<string[]>([]);
  /** `GET /api/watchlist`'s sentence-forming facts; `null` until it answers (never `0`). */
  const [watchlistInfo, setWatchlistInfo] = useState<{
    rescanHours: number | null;
    removalMisses: number | null;
  }>({ rescanHours: null, removalMisses: null });
  /**
   * §T82: the one-shot migration of the old browser key. `false` until a read has settled,
   * so the feed's first paint cannot fire a request for a list that is about to be replaced.
   */
  const [watchlistMigrated, setWatchlistMigrated] = useState(false);

  // Paged feed window (TASKS.md §T17, page-size selector added in §T23). `feedPage` is
  // 0-based; `feedTotal` comes from /api/listings/count with the *same* filters (platform
  // included), so "page X of N" can never promise a page that is empty. `feedPlatformTotals`
  // and `feedAllTotal` come from the same call but deliberately *ignore* the platform
  // filter (§T28): they are the platform pills' numbers, so they must not move when the
  // user switches platform.
  const [feedPage, setFeedPage] = useState(0);
  const [feedPageSize, setFeedPageSize] = useState<number>(storedFeedPageSize);
  const [feedTotal, setFeedTotal] = useState<number | null>(null);
  const [feedPlatformTotals, setFeedPlatformTotals] = useState<Record<string, number>>({});
  /** §T28: `all_total` of the current brand/days window -- the "All Platforms" pill. */
  const [feedAllTotal, setFeedAllTotal] = useState<number | null>(null);
  /**
   * §T59: the age of the retained inventory (`/api/listings/count` → `data`), so the
   * `Last 30 days` / `All time` toggle can explain why the two modes contain the same rows
   * instead of leaving an unchanged result looking like a broken button. `null` until the
   * count answers, and on a backend older than §T59 — which the bar renders as "no claim".
   */
  const [feedWindowAge, setFeedWindowAge] = useState<FeedWindowAge | null>(null);
  /**
   * §T59: `LISTING_RETENTION_DAYS` as the **server** resolved it (`/api/stats` →
   * `retention_days`). Needed because retention is the hard ceiling on what the feed can
   * show: at `LISTING_RETENTION_DAYS=10` the UI must not promise 30 days of data. `null`
   * when the backend did not say, and then no claim is made either way.
   */
  const [retentionDays, setRetentionDays] = useState<number | null>(null);
  const [feedAllTime, setFeedAllTime] = useState<boolean>(() => {
    try {
      return localStorage.getItem("jdf_feed_all_time") === "1";
    } catch {
      return false;
    }
  });
  const [feedLoading, setFeedLoading] = useState(false);
  const feedTotalPages = feedTotal === null ? null : Math.max(1, Math.ceil(feedTotal / feedPageSize));
  const feedHasNext = feedTotalPages === null ? true : feedPage + 1 < feedTotalPages;

  // Filters & Controls State
  /**
   * §T83: what the box holds, character for character — the input is controlled by this, so
   * typing is never laggy. It is NOT what the feed is filtered by.
   */
  const [searchTerm, setSearchTerm] = useState("");
  /**
   * §T83: the term the SERVER has been asked about — committed after a short pause
   * (`searchDebounceMs()`, 300 ms), so a 6-keystroke word is one query, not six. The feed
   * request and `/api/listings/count` both carry **this** value, so the rows and the pager's
   * denominator can never describe two different searches. Clearing the box commits
   * immediately.
   */
  const [searchCommitted, setSearchCommitted] = useState("");
  const searchDebounceRef = useRef<number | null>(null);
  const searchCommittedRef = useRef("");
  /**
   * §T83: the term the feed currently RENDERS. When the server was asked about a term, only
   * rows that still answer it may be drawn — so a stale page cannot survive under a new
   * search (the §T22 rule, applied to the one request whose result is authoritative).
   * Blank once the debounce commits, so clearing never filters.
   */
  const [searchApplied, setSearchApplied] = useState("");

  /**
   * §T83: commit a new search term — restart at page 1 and refetch the same query the box
   * now describes. Fired by the debounce effect below, never per keystroke.
   */
  const commitSearch = (raw: string) => {
    const term = raw.trim();
    const previous = searchCommittedRef.current;
    if (term === previous) return;
    searchCommittedRef.current = term;
    setSearchCommitted(term);
    setSearchApplied(term);
    // A new term is a new result set (and clearing restores the unsearched feed), so the
    // walk restarts at page 1. The request itself is sent by the effect below, which owns
    // the one call site for `q` — `searchQueryParams()` puts `q` beside brand/platform/page.
    if (searchPageAfter(previous, term) === 0) setFeedPage(0);
    setListings([]);
  };

  /**
   * §T83: the search box. `searchTerm` is the input's value (never filtered on directly);
   * the debounce effect above commits it to the server after 300 ms, or at once on a clear.
   */
  const handleSearchChange = (next: string) => {
    if (searchDebounceRef.current !== null) {
      window.clearTimeout(searchDebounceRef.current);
      searchDebounceRef.current = null;
    }
    setSearchTerm(next);
    // Clearing is not a search: commit now, so the unsearched feed and its pager
    // denominator come back without a visible delay (acceptance d).
    if (normaliseSearchTerm(next) === null && searchCommittedRef.current !== "") {
      commitSearch(clearSearch(next));
    }
  };

  /**
   * §T83: the debounce. Typing sets `searchTerm`; `searchDebounceMs()` after the last
   * keystroke the term is committed and ONE query runs — not one per keystroke. A blank
   * term needs no timer and is committed by `handleSearchChange` on the keystroke itself.
   */
  useEffect(() => {
    if (normaliseSearchTerm(searchTerm) === null) return;
    if (normaliseSearchTerm(searchTerm) === normaliseSearchTerm(searchCommittedRef.current)) return;
    searchDebounceRef.current = window.setTimeout(() => {
      searchDebounceRef.current = null;
      commitSearch(searchTerm);
    }, searchDebounceMs(searchTerm));
    return () => {
      if (searchDebounceRef.current !== null) {
        window.clearTimeout(searchDebounceRef.current);
        searchDebounceRef.current = null;
      }
    };
    // `commitSearch` is intentionally not a dependency: it closes over the same state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchTerm]);
  const [selectedPlatform, setSelectedPlatform] = useState<PlatformType | "all">("all");
  const [selectedBrand, setSelectedBrand] = useState("all");
  /**
   * §T86: the brand dropdown's source — `GET /api/brands`, read here and passed to `FilterBar`.
   *
   * Before this card the dropdown rendered `MASTER_CATALOG`, a TypeScript array compiled into
   * the bundle, so a brand created on the Brands page (§T74/T75) never appeared. One reader, one
   * cache: `brandSource` carries the rows *and* whether that read is in flight or failed, so the
   * component can say so instead of showing a stale or silently empty list.
   *
   * Refetch points (acceptance c — no app reload):
   *  1. **on entering the feed view** — the dropdown's own surface, so a brand added on the
   *     Brands page is there the moment the user comes back to the feed;
   *  2. **after the Brands page's own create / edit / delete success**, through
   *     `handleBrandsChanged()` passed down to it;
   *  3. **once at boot**, because the feed is the default view.
   * A day-old tab that never leaves the feed keeps what it has; pressing the Brands page's own
   * Refresh does not re-read it, and §T86 does not pretend otherwise.
   */
  const [brandSource, setBrandSource] = useState<BrandSourceState>({
    status: "loading",
    rows: [],
    error: "",
  });
  /** Sequence guard: a slow answer must not overwrite a newer one (the §T74 preview rule). */
  const brandFetchSeq = useRef(0);
  const [brandsRevision, setBrandsRevision] = useState(0);
  /** Called by the Brands page after a successful create / edit / delete. */
  const handleBrandsChanged = () => setBrandsRevision((n) => n + 1);

  /**
   * §T86: read the brand catalogue for the feed's dropdown.
   *
   * `fetchBrandSource()` (utils/brandDropdown.ts) owns the answer's classification — ok / in
   * flight / failed / empty — and `notifierApi.listActiveBrands()` is the one HTTP client; this
   * effect only decides *when* to ask, and drops an answer a newer read has superseded.
   */
  useEffect(() => {
    const seq = brandFetchSeq.current + 1;
    brandFetchSeq.current = seq;
    const controller = new AbortController();
    // In flight: the component renders a disabled "Loading brands…" and NO list, never a stale
    // one — `brandFilterOptions()` returns the placeholder alone while the status is `loading`.
    // `rows` is kept so an aborted re-read (a quick view change) does not erase a list that was
    // already correct; `fetchBrandSource()` empties it on every genuine failure.
    setBrandSource((prev) => ({ status: "loading", rows: prev.rows, error: "" }));
    void fetchBrandSource((signal) => notifierApi.listActiveBrands(signal), controller.signal).then(
      (next) => {
        if (seq !== brandFetchSeq.current) return; // superseded or aborted: discard whole
        setBrandSource(next);
      }
    );
    return () => controller.abort();
    // The two refetch triggers: entering the feed, and a successful write on the Brands page.
    // (`selectedTab === "feed"` as a dependency, not `selectedTab`, so moving between two
    // non-feed views does not re-read a list neither of them shows.)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTab === "feed", brandsRevision]);
  /**
   * §T53: the category filter is a **set** of buckets, not one value. An empty array is
   * "no category constraint" — what `'all'` used to mean — and the *All Items* checkbox's
   * state is derived from it (`isAllCategoriesChecked`), so "all five ticked" and "All
   * Items ticked" cannot disagree. The set algebra lives in `utils/productCategories.ts`.
   */
  const [selectedCategories, setSelectedCategories] = useState<ProductCategory[]>([]);
  const [selectedCondition, setSelectedCondition] = useState<string>("all");
  const [selectedSize, setSelectedSize] = useState<string>("all");
  /** The user's explicit choice; `null` means "pick per view" (see `sortBy`). */
  const [sortPref, setSortPref] = useState<FeedSortKey | null>(storedSortPref);
  /**
   * The mode actually applied (§T23). A single-platform view defaults to the brand
   * round-robin, because `first_seen_at` is scan-batch time and one brand's batch would
   * otherwise lead the page. The mixed "All platforms" view keeps T17's rank-major order
   * and its "Newest found" (`date-desc`) sort. An explicit choice — either of the two
   * newest modes, "Listed: Newest first" included — always wins and persists (§T20).
   */
  const sortBy: FeedSortKey = sortPref ?? (selectedPlatform === "all" ? "date-desc" : "brand-roundrobin");
  const [priceDropOnly, setPriceDropOnly] = useState(false);
  const [newOnly, setNewOnly] = useState(false);
  const [watchlistOnly, setWatchlistOnly] = useState(false);
  // §T53: currency is a PAIR, `JPY -> target`. JPY stays the base (prices are stored in
  // JPY); `currencyTarget` is the setting for the other side and `currency` is what is being
  // viewed in right now. `readTargetCurrency()`/`saveTargetCurrency()` own the persistence and
  // the migration of the pre-§T53 `jdf_currency` view toggle.
  //
  // §T113: `currencyTarget` has **exactly one** control — `#select-menu-currency-target` in the
  // burger menu. There used to be two (`#select-currency-target` in the toolbar and
  // `#select-options-currency-target` in an Options card) and that was the reported bug, so both
  // are deleted. `handleSelectCurrencyTarget` below is untouched and remains the single writer;
  // do NOT add a second setter or a second localStorage key beside it.
  const [currencyTarget, setCurrencyTarget] = useState<Currency>(() => readTargetCurrency());
  const [altCurrencyTarget, setAltCurrencyTarget] = useState<Currency | undefined>(undefined);
  const [currency, setCurrency] = useState<Currency>(() =>
    readTargetCurrency() === "JPY" ? "JPY" : readTargetCurrency()
  );
  const currencyPair = useMemo(
    () => ({ base: "JPY" as const, target: currencyTarget }),
    [currencyTarget]
  );

  // §T57: the rate is a SERVER-side row (`app_settings`) that the worker's pull refreshes at
  // the top of every sweep, so the number here is the store's, not this browser's own cache.
  // What used to be dropped on the floor — `source` and `updatedAt` — is now rendered: the
  // pair control says whether the rate is live, how old it is, and whether it is a fallback.
  const [rateInfo, setRateInfo] = useState<LiveRateResult>(() => getCachedExchangeRate(currencyPair));
  const exchangeRate = rateInfo.rate;
  const [isFetchingRate, setIsFetchingRate] = useState<boolean>(false);
  const [isRefreshingRate, setIsRefreshingRate] = useState<boolean>(false);
  const [rateRefreshMessage, setRateRefreshMessage] = useState<string>("");

  /** §T123 (b1): ask the store to fetch a NEW rate; keep the old one if it cannot. */
  const handleRefreshRate = async () => {
    if (isRefreshingRate) return;
    setIsRefreshingRate(true);
    try {
      const outcome = await refreshStoredRate(currencyPair, rateInfo);
      if (outcome.status === "refreshed" && outcome.rate.rate > 0) {
        setRateInfo(outcome.rate);
      }
      setRateRefreshMessage(outcome.message);
    } catch (err) {
      console.warn("[FX] Refresh error:", err);
      setRateRefreshMessage("Refresh failed unexpectedly — the rate on screen was not changed.");
    } finally {
      setIsRefreshingRate(false);
    }
  };
  // §T57: a convenience read of the store on load and after a scan. It is NOT the refresh
  // path — `worker.run_scan()` is, and it runs with no dashboard open at all.
  const refreshExchangeRate = async (pair = currencyPair) => {
    setIsFetchingRate(true);
    try {
      const res = await queryLiveExchangeRate(pair);
      // Guard against a slow answer for the PREVIOUS pair landing after a switch: the
      // module already keys its cache by pair, and this keeps the rendered number honest too.
      if (res.rate && res.rate > 0 && pair.target === currencyTarget) {
        setRateInfo(res);
      }
    } catch (err) {
      console.warn("[FX] Exchange rate query error:", err);
    } finally {
      setIsFetchingRate(false);
    }
  };

  // Re-label the age once a minute, so "updated 4m ago" does not silently become a lie while
  // the tab sits open. No fetch, no state churn beyond the label.
  const [, setRateAgeTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setRateAgeTick((tick) => tick + 1), 60_000);
    return () => clearInterval(timer);
  }, []);
  // §T123: the SERVER's age wins when present (the stamp is naive UTC; `Date.parse()` reads it
  // as local time). One number, two lines.
  const rateAgeSeconds =
    typeof rateInfo.ageSeconds === "number" ? rateInfo.ageSeconds : secondsSince(rateInfo.updatedAt);

  /**
   * §T119: the age colour for the label under the menu's currency dropdown.
   *
   * The same bucket `FilterBar` colours its badge with — literally the same `rateFreshness()`
   * call, given the same three facts — so the menu's sentence and the toolbar's badge cannot
   * disagree about how urgent the same number is. Kept as a class string rather than a
   * component so `AppMenu` stays a presenter and the rule lives in `fxFreshness.ts` alone.
   */
  const rateFreshnessClass =
    rateFreshness(rateInfo.source, rateAgeSeconds, rateInfo.stale) === "fresh"
      ? "text-emerald-300"
      : rateFreshness(rateInfo.source, rateAgeSeconds, rateInfo.stale) === "aging"
        ? "text-amber-300"
        : "text-rose-300";

  // Query live rate on app load — for whichever pair the stored setting names.
  useEffect(() => {
    refreshExchangeRate(currencyPair);
  }, []);

  /** §T53: changing the target (the setting) re-reads the cache for the NEW pair and fetches it. */
  const handleSelectCurrencyTarget = (target: Currency) => {
    if (target === currencyTarget) return;
    setAltCurrencyTarget(currencyTarget);
    setCurrencyTarget(target);
    saveTargetCurrency(target);
    const pair = { base: "JPY" as const, target };
    // Never show the previous pair's number while the new one is in flight.
    setRateInfo(getCachedExchangeRate(pair));
    setCurrency((current) => (current === "JPY" ? "JPY" : target));
    void refreshExchangeRate(pair);
  };

  /** §T53: ONE click on the pair control switches currency (JPY <-> target). */
  const handleToggleCurrency = () => {
    const next = nextCurrencyInCycle(currency, currencyTarget, altCurrencyTarget);
    setCurrency(next);
    const pair = { base: "JPY" as const, target: next === "JPY" ? currencyTarget : next };
    setRateInfo(getCachedExchangeRate(pair));
    void refreshExchangeRate(pair);
  };

  const [viewMode, setViewMode] = useState<ViewMode>("compact");

  // §T96: the seen set is **the server's**, keyed by `itemKey` (not by the browser's row `id`).
  //
  // What this replaced, and why the user's report was accurate:
  //  - `seenIds` was `useState` seeded from `localStorage['jdf_seen_items']` and written back on
  //    every change, so a new browser, a reinstall or a cleared cache started empty — exactly
  //    "switching browser/reinstalling it seems to have lost my viewed flag";
  //  - the toggle posted `POST /api/items/${id}/view` with a **row id** (`be-12`), which is not
  //    the `item_key` `viewed_items` stores, so even the write that reached the server was
  //    unusable. Nothing read `GET /api/items/viewed`, so nothing could ever come back.
  //
  // The set now holds `itemKey`s and is read from / written to `viewed_items` through
  // `utils/seenApi.ts`; `utils/seenState.ts` owns the pure rules (identity, §T22 read, migration,
  // the Mark-all-seen write, the sentence) and `seenState.test.ts` pins them.
  const [seenIds, setSeenIds] = useState<string[]>([]);

  /**
   * §T111: the Undo offer for the **last** Mark-all-seen press, or `null`.
   *
   * `null` is the resting state, and it means three things at once, which is why it is one piece
   * of state rather than three: nothing has been pressed yet, the window (`SEEN_UNDO_MS`) has
   * closed, or the press wrote nothing new (`undoOfferFor()` returns `null` rather than offering
   * to reverse a no-op). The control is rendered from this value, so "no offer" and "no control"
   * cannot disagree.
   *
   * It holds the `item_key`s the press newly wrote and the seen set from immediately BEFORE it —
   * `utils/seenUndo.ts` explains why the snapshot is needed: the write is optimistic, so by the
   * time Undo could be pressed the keys already render as seen.
   */
  const [seenUndo, setSeenUndo] = useState<SeenUndoOffer | null>(null);

  /**
   * §T111: the timer that makes the offer **bounded**. One `setTimeout` per press, cleared when a
   * new press replaces the offer or when the component unmounts — without that clear, a second
   * press inside the window would be undone by the FIRST press's timer, which is the kind of
   * off-by-one-state that makes an Undo look like it "sometimes doesn't work".
   *
   * It is a `useEffect` on the offer rather than a `setTimeout` inside the handler because the
   * effect's cleanup runs on exactly the transition that matters (offer A -> offer B, offer ->
   * null). The value never blocks anything: it deletes a control, it does not gate the UI.
   */
  useEffect(() => {
    if (!seenUndo) return;
    const timer = setTimeout(() => setSeenUndo(null), SEEN_UNDO_MS);
    return () => clearTimeout(timer);
  }, [seenUndo]);

  // Filter: Hide already viewed items
  const [hideViewed, setHideViewed] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem("jdf_hide_viewed");
      return saved ? JSON.parse(saved) : false;
    } catch {
      return false;
    }
  });

  // Filter: Hide items that carry no condition/detail info (default OFF).
  //
  // This used to default to ON, which silently hid EVERY Mercari listing: the
  // Mercari search cards carry no condition (see syncListingsFromBackend below),
  // so all ~4.9k Mercari rows failed the `!item.condition` check while every
  // consignment/Rakuten row passed it. "Mercari doesn't work" was this filter.
  //
  // §T22: the key is bumped again (`jdf_only_detailed` -> `jdf_only_detailed_v2`)
  // and the old one deleted on read, because a persisted `true` outlived the default
  // change and kept hiding the 6,241 of 7,171 Mercari rows that carry no condition
  // (1-5 rows left per brand). Marketplace rows are also exempt from the predicate
  // itself: a missing condition there is expected, not a lack of detail.
  const [hideNoCondition, setHideNoCondition] = useState<boolean>(() => {
    try {
      localStorage.removeItem("jdf_hide_no_condition");
      localStorage.removeItem("jdf_only_detailed");
      const saved = localStorage.getItem("jdf_only_detailed_v2");
      return saved !== null ? JSON.parse(saved) : false;
    } catch {
      return false;
    }
  });

  // §T54: sold listings stay in the feed by default — the user asked for them precisely because
  // past pricing is useful for comparison — and the one narrowing is this opt-in toggle.
  //
  // `SOLD_FILTER_STORAGE_KEY` persists the boolean, and `toSoldFilter()` is the only reader: only
  // an exact `true` hides, so a missing/corrupt preference can never silently remove sold rows.
  // (The key is deliberately *not* one of the legacy names, so no pre-§T54 value can carry over.)
  const [soldFilter, setSoldFilter] = useState<SoldFilter>(() => {
    try {
      const saved = localStorage.getItem(SOLD_FILTER_STORAGE_KEY);
      return toSoldFilter(saved !== null ? JSON.parse(saved) : null);
    } catch {
      return DEFAULT_SOLD_FILTER;
    }
  });
  const toggleSoldFilterPref = () => setSoldFilter(prev => toggleSoldFilter(prev));

  // §T96: **the seen set is not persisted to localStorage any more.** It lives in
  // `viewed_items` and this browser reads it back from `GET /api/items/viewed` on every load,
  // so a new browser, a reinstall or a cleared cache shows the same flags. The one remaining
  // localStorage interaction is the one-shot migration below, which *deletes* the old key.

  /**
   * §T96: read the seen set from the server — and migrate the old browser key **once**.
   *
   * Order matters, exactly as §T82's watchlist does it: the old key is read first, translated
   * from row ids to `itemKey`s using the rows this client has in hand, posted to
   * `/api/items/viewed/migrate`, and deleted **only** when the server says every write landed
   * (`clear_local_key`). Then the set is re-read, which is authoritative from here on (§T22: an
   * empty successful answer is the answer; a failed read leaves the previous set alone).
   *
   * A failed migration keeps the local key — the browser's array is the only copy of a user's
   * history, and losing it to a transient 500 is worse than a stale key.
   */
  const syncSeenFromBackend = useCallback(
    async (rows: ListingItem[] = []) => {
      const storage = typeof localStorage === "undefined" ? null : localStorage;
      const legacy = readLegacySeen(storage);
      if (legacy.length) {
        // §T96 fix: **the key is only touched when every id resolves.** This function runs from a
        // mount effect, so on a cold cache `rows` is `INITIAL_LISTINGS` (the demo seed, ids
        // `lst-01`…`lst-10`) and a real list of `be-*` ids maps to nothing. The first version of
        // this card read that as "junk placeholders, drop the key" and destroyed the user's only
        // copy before their real rows had ever been fetched. `legacySeenReady()` states the rule:
        // fully resolvable -> migrate and maybe delete; anything unresolved -> **keep and retry**.
        const plan = planSeenMigration(legacy, rows);
        const readiness = legacySeenReady(plan);
        if (readiness.dropKey) {
          // Provably the demo placeholders (`lst-01`), which no stored row ever had.
          clearLegacySeen(storage);
        } else if (readiness.migrate) {
          const answer = await seenApi.migrateViewedItems({ ids: plan.ids, mapped: plan.mapped });
          const ok = answer.status !== null && answer.status < 400;
          if (seenMigrationSucceeded({ ok, clear: answer.data?.clear_local_key })) {
            clearLegacySeen(storage);
            console.info(
              `[seen] migrated ${answer.data?.migrated ?? 0} seen flag(s) from this browser; ` +
                `unmapped ids (no longer loaded here): ${plan.unmapped.join(", ") || "none"}`
            );
          } else {
            console.warn("[seen] migration incomplete — the browser list is kept for the next load");
          }
        } else {
          // Some ids do not resolve **yet** — keep the key untouched and try again next load. A
          // leftover key is harmless (`INSERT OR IGNORE` makes a replay a no-op); a lost one is not.
          console.info(
            `[seen] ${plan.unmapped.length} of ${plan.ids.length} seen id(s) not loaded yet — ` +
              "the browser list is kept and retried on the next load"
          );
        }
      }

      const answer = await seenApi.getViewedItems();
      const ok = answer.status !== null && answer.status < 400;
      setSeenIds((previous) => withSeenSet(previous, { ok, payload: answer.data }));
    },
    []
  );

  /**
   * §T96: the seen set at boot, so the first paint already knows what is seen.
   *
   * Runs once. The feed's own fetch is what re-reads the rows later; this one settles the set
   * and performs the migration exactly once per browser.
   */
  useEffect(() => {
    void syncSeenFromBackend(listings);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    localStorage.setItem("jdf_hide_viewed", JSON.stringify(hideViewed));
  }, [hideViewed]);

  useEffect(() => {
    localStorage.setItem("jdf_only_detailed_v2", JSON.stringify(hideNoCondition));
  }, [hideNoCondition]);

  // §T54: persist the sold filter as a boolean (`true` = hiding), which is exactly the value
  // `toSoldFilter()` above accepts back. Anything else it reads is treated as "show".
  useEffect(() => {
    try {
      localStorage.setItem(SOLD_FILTER_STORAGE_KEY, JSON.stringify(soldFilter === "hide"));
    } catch {
      // Private mode: the choice simply does not persist across reloads.
    }
  }, [soldFilter]);

  // §T53: nothing persists `currency` any more — it is the *view*, and the only thing worth
  // remembering is the target currency (`saveTargetCurrency`), which is the setting.

  /**
   * §T96: one card's seen flag — **the server is the write**, the local set is its echo.
   *
   * The signature still takes the row's `id` because that is what the four listing surfaces
   * already pass (`ListingCard` / `ListingRow` / `ListingDetailModal` / `ListingCompactCard`).
   * The id is resolved to the row's `itemKey` here — `item_key` is the identity the server
   * stores and the only one that survives a rescan — and a row that is not in hand is
   * **refused rather than guessed**: inventing a key would mark the wrong listing seen.
   *
   * The write is an explicit `mark` / `unmark` (`seenWriteFor()`), not `toggle-view`: a toggle
   * means "the opposite of what you last heard" and the two sides can disagree about that. The
   * full set comes back from `GET /api/items/viewed` when the write lands, so a failure leaves
   * the client showing the server's truth rather than its own optimistic guess (§T22).
   */
  const handleToggleSeen = (id: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const row =
      listings.find((it) => it.id === id) ||
      dedupedListings.find((it) => it.id === id) ||
      (selectedItemForDetail && selectedItemForDetail.id === id ? selectedItemForDetail : undefined);
    const write = seenWriteFor(row ?? {}, isSeen(row ?? {}, seenIds));
    if (!write) {
      console.warn(`[seen] no item_key for listing ${id}: the flag was not sent`);
      return;
    }
    // Optimistic: the eye flips now (it is one bit), and the server's answer replaces the whole
    // set when it lands — §T22, an empty successful answer included.
    setSeenIds((prev) =>
      write.action === "mark"
        ? normaliseKeys([...prev, write.item_key])
        : prev.filter((key) => key !== write.item_key)
    );
    const sent = write.action === "mark"
      ? seenApi.markItemViewed(write.item_key)
      : seenApi.unmarkItemViewed(write.item_key);
    void sent
      .then((answer) => {
        if (answer.status === null || answer.status >= 400) {
          console.warn(`[seen] ${write.item_key}: the server refused the ${write.action} — re-reading`);
        }
        return syncSeenFromBackend(listings);
      })
      .catch((err) => console.warn(`[seen] ${write.item_key}: ${write.action} failed (${err})`));
  };

  /**
   * §T93 part 2: "Mark all seen" is **this page**, and the label now says so.
   *
   * The **scope is unchanged** — every row `filteredListings` is showing, i.e. the current page
   * after every filter — and that is the scope the words and the count come from
   * (`utils/seenAction.ts`). §T96 changes only *where it is stored*: the ids used to reach
   * `setSeenIds()` and nothing else; they now go to `POST /api/items/viewed` in **one** request,
   * so the flag survives a new browser.
   *
   * Option (a) of the §T93 card still applies: a feed-scoped bulk write is ~72,000 rows and
   * belongs to its own card with a confirmation step and a dry-run count (the §T56/§T62
   * precedent), not to a one-click button among the filters. `seenToMarkFromPage()` filters out
   * rows with no `itemKey` (they cannot be written) so the label's number and the write stay one
   * set.
   *
   * The seen state now lives in `viewed_items` on the server — one user, one shared set, no
   * accounts — so a second browser shows the same flags and "Hide Seen" / "Unseen First" agree
   * everywhere. A flag is removed when its listing ages out of `LISTING_RETENTION_DAYS`
   * (180 = six months by default), which is the purge the user asked for.
   */
  const handleMarkAllSeen = () => {
    const keys = seenToMarkFromPage(filteredListings);
    if (!keys.length) return;
    /**
     * §T111: what this press can be undone with, computed **before** the optimistic write, from
     * the set as it stands now. `undoOfferFor()` keeps only the keys that were NOT already seen —
     * re-sending an already-seen row is a free `INSERT OR IGNORE`, but unmarking it on Undo would
     * un-see a flag the user set earlier, which is the data loss this card exists to avoid.
     *
     * A press that adds nothing new gets `null`, so no Undo control appears: there would be
     * nothing to reverse.
     */
    setSeenUndo(undoOfferFor(seenIds, keys));
    // Optimistic — the eyes go purple now; the server's answer replaces the set below.
    setSeenIds((prev) => normaliseKeys([...prev, ...keys]));
    void seenApi
      .markItemsViewed(keys)
      .then((answer) => {
        const ok = answer.status !== null && answer.status < 400;
        if (!ok) {
          console.warn(`[seen] Mark ${keys.length} seen: the server refused the write — re-reading`);
          return syncSeenFromBackend(listings);
        }
        // The answer carries the whole set afterwards, so render *that* rather than a count
        // this browser guessed (§T22).
        setSeenIds((previous) =>
          withSeenSet(previous, { ok, payload: { viewed_keys: answer.data?.viewed_keys } })
        );
      })
      .catch((err) => console.warn(`[seen] Mark ${keys.length} seen failed (${err}); re-reading`));
  };

  /**
   * §T111: **Undo** the last Mark-all-seen press — the inverse of *exactly* what it wrote.
   *
   * The user asked for it directly (*"there should be an undo mark listings"*), and until this
   * card the hint said "This cannot be undone" because nothing offered to. Two decisions matter
   * here, and `utils/seenUndo.ts` argues both:
   *
   * 1. **The precise inverse, not `clearViewedItems()`.** The global clear would also drop the
   *    flags the user set on other pages — a data loss nobody asked for. This replays
   *    `POST /api/items/{key}/unview` (`unmarkItemViewed()`) over `offer.keys` only.
   * 2. **Only the keys the press NEWLY wrote.** `offer.keys` already excludes rows that were seen
   *    before the press, so an Undo cannot un-see an older flag.
   *
   * The screen flips in the same frame from `offer.snapshot` (the set from before the press), and
   * then the set is re-read from the server, which stays authoritative (§T22). The offer is
   * cleared immediately so the control cannot be pressed twice — the second press would unmark
   * keys that are already unmarked, and there is no state left to restore from.
   *
   * **A partial failure is reported, not hidden.** If any unmark is refused, the re-read shows
   * the server's truth and a console line names how many landed; silently claiming "undone" would
   * be the hint-that-lies problem this card also fixes.
   */
  const handleUndoMarkAllSeen = () => {
    const offer = seenUndo;
    setSeenUndo(null);
    if (!offer || !offer.keys.length) return;
    // Optimistic on the same rule as the write: the snapshot is what the screen showed before.
    setSeenIds((previous) => withUndoneSeen(previous, { offer, ok: true }));
    void Promise.all(offer.keys.map((key) => seenApi.unmarkItemViewed(key)))
      .then((answers) => {
        const refused = answers.filter((answer) => answer.status === null || answer.status >= 400);
        if (refused.length) {
          console.warn(
            `[seen] Undo: ${refused.length} of ${offer.keys.length} unmark request(s) were refused — re-reading`
          );
        }
        return syncSeenFromBackend(listings);
      })
      .catch((err) => console.warn(`[seen] Undo failed (${err}); re-reading`));
  };

  /**
   * §T96: "Clear Seen" forgets the whole history — on the **server** too.
   *
   * The wording in `seenAction.ts` ("Clear Seen only forgets the whole history, it does not
   * restore it") was already the promise; until this card only the browser honoured it, so the
   * next load would have read every flag straight back and the button would have looked broken.
   */
  const handleClearSeen = () => {
    setSeenIds([]);
    clearLegacySeen(typeof localStorage === "undefined" ? null : localStorage);
    void seenApi
      .clearViewedItems()
      .then((answer) => {
        if (answer.status === null || answer.status >= 400) {
          console.warn("[seen] Clear Seen: the server refused — re-reading the set");
        }
        return syncSeenFromBackend(listings);
      })
      .catch((err) => console.warn(`[seen] Clear Seen failed (${err}); re-reading`));
  };

  // Dynamic Column Density State (User-configurable up to 18, with persistence)
  const [gridColumns, setGridColumns] = useState<number>(() =>
    readStoredColumns("jdf_grid_columns", 4, GRID_COLUMN_MIN, GRID_COLUMN_MAX)
  );
  const [compactColumns, setCompactColumns] = useState<number>(() =>
    readStoredColumns("jdf_compact_columns", 6, COMPACT_COLUMN_MIN, COMPACT_COLUMN_MAX)
  );

  const handleGridColumnsChange = (cols: number) => {
    const next = clampColumns(cols, GRID_COLUMN_MIN, GRID_COLUMN_MAX);
    setGridColumns(next);
    try {
      localStorage.setItem("jdf_grid_columns", next.toString());
    } catch {
      // Persistence is a convenience; a private-mode browser must not crash the feed.
    }
  };

  const handleCompactColumnsChange = (cols: number) => {
    const next = clampColumns(cols, COMPACT_COLUMN_MIN, COMPACT_COLUMN_MAX);
    setCompactColumns(next);
    try {
      localStorage.setItem("jdf_compact_columns", next.toString());
    } catch {
      // See above.
    }
  };

  // Responsive column limits for clean viewport display
  const [windowWidth, setWindowWidth] = useState(typeof window !== "undefined" ? window.innerWidth : 1200);

  useEffect(() => {
    const handleResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  // §T46: the rendered column count is the *stored* count clamped only into the
  // [min, max] range from `utils/columns.ts` — never clamped again per viewport.
  // The old second clamp (`Math.min(n, 1|2)` below 640px, `Math.min(n, 3|4)` below
  // 1024px) is what made `+` look dead at a non-maximised window: the handler raised
  // the stored value, the toolbar and localStorage agreed, and this expression threw
  // the increase away before it reached `gridTemplateColumns`. The grid is fluid
  // (`repeat(N, minmax(0, 1fr))`), so it does not need the protection; the control
  // row's own overflow is fixed in FilterBar (§T46 defect 2), not by lying about
  // how many columns are on screen.
  const effectiveCompactCols = renderedColumns(
    compactColumns,
    COMPACT_COLUMN_MIN,
    COMPACT_COLUMN_MAX,
    windowWidth
  );

  const effectiveGridCols = renderedColumns(
    gridColumns,
    GRID_COLUMN_MIN,
    GRID_COLUMN_MAX,
    windowWidth
  );

  // Bumped when the backend's parked-platform list arrives, so the feed memos re-run.
  const [platformPolicyVersion, setPlatformPolicyVersion] = useState(0);

  /* -------------------------------------------------------------------------
   * §T95: is every channel that is switched ON actually able to send?
   *
   * The report was *"i just noticed that the webhook was missing so notifications didn't
   * work... i reentered it so that's why it's working"* — an enabled channel with an empty
   * credential, silent for days. The **server** derives the answer (`alerts/settings.py`
   * `health`, from the same `resolve()` the transports use) and serves it on
   * `GET /api/notifier/settings`; `readNotifierHealth()` (utils/notifierHealth.ts) only
   * reads it. This state is that read, and the two surfaces below are its only consumers.
   *
   * `dismissed` is **component state, deliberately not persisted** (§T95 acceptance (c)): an
   * enabled channel with no credential is a standing condition, so a reload brings the
   * banner back. One click must not silence it forever — that is the same failure as the
   * bug, with an extra step.
   * ----------------------------------------------------------------------- */
  const [notifierHealth, setNotifierHealthState] = useState<NotifierHealthReading>(() =>
    readNotifierHealth(null)
  );
  const [notifierHealthDismissed, setNotifierHealthDismissed] = useState(false);
  /**
   * §T126: the feed's fallback banner dismissal — **component state, never persisted**, exactly as
   * §T95's is above and for the same reason.
   *
   * A toast is dismissed once because the event is over. *"This price is the built-in constant"* is
   * not over: it is true until a live rate has been fetched, and every reload is a fresh chance for
   * the reader to mistake the number for a market price. Persisting the dismissal would turn one
   * click into permanent silence — the same failure as the defect, with an extra step and no way to
   * notice.
   */
  const [fxFallbackDismissed, setFxFallbackDismissed] = useState(false);
  /** Bumped by the Notifier view once it has re-read a save — the banner clears with it. */
  const [notifierHealthRevision, setNotifierHealthRevision] = useState(0);
  /** Sequence guard, as the brand source uses: a slow answer must not overwrite a newer one. */
  const notifierHealthSeq = useRef(0);
  const notifierHealthFetched = useRef(false);
  /**
   * Re-read the signal. Called:
   *  - once at boot (the banner is on the feed, which is the default view);
   *  - on entering the feed view;
   *  - on `notifierHealthRevision`, which the Notifier panel bumps after it re-reads a
   *    saved channel — so a fixed channel's banner and badge clear without a reload.
   */
  const refreshNotifierHealth = useCallback(() => {
    const seq = notifierHealthSeq.current + 1;
    notifierHealthSeq.current = seq;
    void notifierApi.getSettings().then((answer) => {
      if (seq !== notifierHealthSeq.current) return; // superseded: discard whole
      notifierHealthFetched.current = true;
      // A failed read leaves the previous reading alone (an unreachable backend is not
      // evidence either way) — `readNotifierHealth(null)` would claim "not reported".
      if (answer.data) setNotifierHealthState(readNotifierHealth(answer.data));
    });
  }, []);
  useEffect(() => {
    refreshNotifierHealth();
  }, [refreshNotifierHealth, selectedTab === "feed", notifierHealthRevision]);
  /** The burger menu's number: enabled-and-unconfigured channels, `0` = no badge. */
  const notifierUnconfiguredCount = notifierBadgeCount(notifierHealth);

  // Local Backend Connection State
  const [backendStatus, setBackendStatus] = useState<{
    connected: boolean;
    checking: boolean;
    message: string;
    stats?: { total_brands: number; total_targets: number; total_listings: number; price_drops: number };
  }>({
    connected: false,
    checking: false,
    message: "Stand-alone / Cloud preview (connect to the Python backend on :8080 when running python_app)",
  });

  // Modal State
  const [selectedItemForDetail, setSelectedItemForDetail] = useState<ListingItem | null>(null);
  // §T99: the add-a-listing form is a PAGE (`TrackItemPage`) now, not a modal, so there
  // is no open/closed flag — `selectedTab === "track"` is what shows it. The five draft
  // values below are the ones the form edits, unchanged from the dialog's.
  const [newCustomUrl, setNewCustomUrl] = useState("");
  const [newCustomTitle, setNewCustomTitle] = useState("");
  const [newCustomBrand, setNewCustomBrand] = useState(MASTER_CATALOG[0].name);
  const [newCustomPrice, setNewCustomPrice] = useState("28000");
  const [newCustomPlatform, setNewCustomPlatform] = useState<PlatformType>("mercari");

  // Escape closes the card detail view (opened by a compact/grid/list card click).
  // Registered only while a card is selected so the other modals/panels keep their
  // own behaviour.
  useEffect(() => {
    if (!selectedItemForDetail) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelectedItemForDetail(null);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectedItemForDetail]);

  // Scan / Crawler Progress State
  const [scanProgress, setScanProgress] = useState<ScanProgress>({
    isScanning: false,
    currentPlatform: "",
    progressPercent: 0,
    itemsFound: listings.length,
    newCount: 4,
    priceDropCount: 7,
    blocked: 0,
    awaitingCaptcha: null,
    blockedTargets: [],
    platforms: []
  });
  /**
   * §T30 interim source for per-platform scan state.
   *
   * The backend card adds `platforms` to `/api/scan/status`; until it is merged this
   * is assembled from `/api/targets` (`last_scanned_at` — the column §T29 found was
   * invisible) and `/api/listings/count?days=all` (`by_platform`). It is only used
   * when that field is **absent**: if the backend sends `platforms` — even `[]` — the
   * server answer wins outright (§T22), which `mapScanStatus()` enforces in one place.
   *
   * Kept as raw `PlatformScanStatus` rows, not classified states, so both sources go
   * through the same single classifier.
   *
   * A ref, not state: the two polls read it synchronously and must not restart just
   * because the list refreshed. `setScanProgress` still re-renders the banner.
   */
  const scanFallbackRef = useRef<PlatformScanStatus[]>([]);
  // The last `/api/scan/status` answer, so a refreshed fallback can be re-mapped
  // through the *same* `mapScanStatus()` instead of a second classification path.
  const lastScanStatusRef = useRef<ScanStatusPayload | null>(null);

  // Human-in-the-loop runtime state. The pending challenge itself lives in
  // scanProgress because it arrives with every status poll; this is the rest of
  // the solve surface's configuration (all cross-process: the backend reports a
  // challenge raised by a CLI/daemon scan through the file-backed bridge).
  const [captchaPolicy, setCaptchaPolicy] = useState<boolean>(false);
  const [captchaVncUrl, setCaptchaVncUrl] = useState<string>("");
  const [captchaDisplay, setCaptchaDisplay] = useState<string>("");
  const [showSolvePanel, setShowSolvePanel] = useState<boolean>(false);
  // Token we already auto-opened the panel for, so closing it while a challenge
  // is still pending does not make the poll pop it open again every 2.5s.
  const autoOpenedCaptchaRef = useRef<string | null>(null);
  // §T68: when the newest pull **finished**, exactly as the server reports it — the UTC
  // stamp, the age it measured, and the clock it measured with. Deliberately *not* a
  // `Date` built here: the old code stamped `new Date()` when a UI-triggered scan stopped
  // and parsed the stored naive-UTC text as local time on the `/api/stats` path, so the
  // label was plausible and wrong by the UTC offset. `null` means "not answered yet (or
  // this backend does not report it)", and the banner says `unknown` rather than guessing.
  const [lastPull, setLastPull] = useState<LastPullPayload | null>(null);

  /**
   * §T103 deleted the Query Builder's state block that sat here (`qbPlatform`,
   * `qbBrandName`, `qbBrandIds`, `qbCategory`, `qbKeyword`, `qbExclude`, `qbSort`) and
   * the `copiedUrl` it used. Those seven values were **literals** — `"Mihara Yasuhiro"`,
   * `"16517"`, `"3088"`, a hand-written exclusion list — seeded into a form that then
   * built a search URL with `generateBuilderUrl()`. A brand row already holds every one
   * of them (`mercari_brand_ids`, `default_category_id`, `keyword`, `exclude_keywords`,
   * `python_app/database.py`), and the server already derives the URL from them, so the
   * page was a second copy of a rule §T73 acceptance (c) says the frontend may not have.
   * Brand rows carry the same fields, and Brands shows what each platform will search.
   */

  /**
   * §T82: read the saved list from the server — and migrate the old browser key **once**.
   *
   * Order matters: the old key is read first, translated from row ids to `itemKey`s using the
   * rows this client has in hand, posted to `/api/watchlist/migrate`, and deleted only when
   * the server says every write landed (`clear_local_key`). Then the list is re-read from the
   * server, which is authoritative from here on (§T22: an empty successful answer is the
   * answer). A failed read leaves the previous list alone rather than emptying it.
   */
  const syncWatchlistFromBackend = async (rows: ListingItem[] = []) => {
    const legacy = readLegacyWatchlist(typeof localStorage === "undefined" ? null : localStorage);
    if (legacy.length) {
      const plan = planLocalStorageMigration(legacy, rows);
      if (Object.keys(plan.mapped).length) {
        const answer = await notifierApi.migrateWatchlist({ ids: plan.ids, mapped: plan.mapped });
        if (migrationSucceeded({ ok: answer.status !== null && answer.status < 400, clear: answer.data?.clear_local_key })) {
          clearLegacyWatchlist(typeof localStorage === "undefined" ? null : localStorage);
          console.info(
            `[watchlist] migrated ${answer.data?.migrated ?? 0} saved listing(s) from this browser; ` +
              `unmapped ids (no longer loaded here): ${plan.unmapped.join(", ") || "none"}`
          );
        } else {
          console.warn("[watchlist] migration incomplete — the browser list is kept for the next load");
        }
      } else if (plan.unmapped.length) {
        // Nothing to migrate and nothing it could map to: the ids were the placeholders the
        // pre-§T82 seed carried. Drop the key rather than retrying it forever.
        clearLegacyWatchlist(typeof localStorage === "undefined" ? null : localStorage);
      }
    }

    const answer = await notifierApi.getWatchlist();
    const ok = answer.status !== null && answer.status < 400;
    setWatchlist((previous) => withWatchlist(previous, { ok, payload: answer.data }));
    if (ok && answer.data) {
      setWatchlistInfo({
        rescanHours: typeof answer.data.rescan_hours === "number" ? answer.data.rescan_hours : null,
        removalMisses:
          typeof answer.data.removal_rule?.consecutive_misses === "number"
            ? answer.data.removal_rule.consecutive_misses
            : null,
      });
    }
    setWatchlistMigrated(true);
  };

  useEffect(() => {
    // §T22: only a list the backend actually answered for is worth caching. Writing
    // the seed/cache straight back would re-stamp purged rows as fresh.
    if (!hasBackendSnapshot) return;
    try {
      localStorage.setItem(LISTINGS_CACHE_KEY, JSON.stringify(listings));
    } catch {
      // Quota or a private-mode browser: the cache is an optimisation, not a need.
    }
  }, [listings, hasBackendSnapshot]);

  /**
   * §T82: the saved list at boot, **before** any saved-filter request can be sent.
   *
   * Runs once. The feed's own effect (`selectedBrand` / `selectedPlatform` / `searchCommitted`)
   * is what re-reads the rows later; this one only settles the list so `watchlistMigrated`
   * flips once and the migration happens exactly once per browser.
   */
  useEffect(() => {
    void syncWatchlistFromBackend(listings);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * §T82: toggling the saved filter is a NEW QUERY, not a new client predicate.
   *
   * On: restart the walk at page 1 and refetch with `?watchlist=true`, so a saved item on
   * page 9 is found. Off: the same walk, without the parameter — the ordinary feed comes
   * back, which is the half of the report the old client-side filter could not honour while
   * the loaded page held none of the saved rows.
   */
  useEffect(() => {
    if (!watchlistMigrated) return; // the first request must carry the migrated list
    void syncListingsFromBackend(selectedBrand, { page: 0, append: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchlistOnly]);

  /**
   * §T93 part 3: changing the sort is a NEW QUERY, not a re-sort of the page.
   *
   * `?sort=` orders the whole filtered window, so the rows on screen must come from a request
   * that carried the new order — restarting at page 1 for the same reason the saved filter does
   * (page 3 of a new order is a different set of rows). Only the modes the server answers are
   * requested; `brand-roundrobin` and `unseen-first` send no `sort` and therefore refetch
   * nothing (`requestSortKey()` returns `null`, and the guard skips the round trip).
   */
  useEffect(() => {
    if (!requestSortKey(sortPref, selectedPlatform)) return;
    void syncListingsFromBackend(selectedBrand, { page: 0, append: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sortPref]);

  /**
   * §T82: save / unsave — **the server is the write**, the local list is its echo.
   *
   * The signature still takes the row's `id` because that is what the four listing surfaces
   * already pass (`ListingCard` / `ListingRow` / `ListingDetailModal` / `ListingCompactCard`).
   * The id is resolved to the row's `itemKey` here — `item_key` is the identity the server
   * stores (stable across rescans; a row id is not) — and an id that is not in hand is
   * **refused rather than guessed**: inventing a key would save the wrong listing.
   */
  const handleToggleWatchlist = (id: string) => {
    const row =
      listings.find((it) => it.id === id) ||
      dedupedListings.find((it) => it.id === id) ||
      (selectedItemForDetail && selectedItemForDetail.id === id ? selectedItemForDetail : undefined);
    const itemKey = (row?.itemKey || "").trim();
    if (!itemKey) {
      console.warn(`[watchlist] no item_key for listing ${id}: the save was not sent`);
      return;
    }
    // Optimistic: the star flips now (it is a one-bit toggle), and the server's answer
    // replaces the whole list when it lands — §T22, an empty successful answer included.
    setWatchlist((prev) => (prev.includes(itemKey) ? prev.filter((k) => k !== itemKey) : [...prev, itemKey]));
    void notifierApi
      .toggleWatchlist(itemKey)
      .then((answer) => {
        if (answer.status === null || answer.status >= 400) {
          console.warn(`[watchlist] ${itemKey}: the server refused the toggle — re-reading the list`);
        }
        return syncWatchlistFromBackend(listings);
      })
      .catch((err) => console.warn(`[watchlist] ${itemKey}: toggle failed (${err}); re-reading the list`))
      .finally(() => {
        // A saved/unsaved row changes *which* rows the saved filter serves, so the pager's
        // denominator must move with it (§T28) — otherwise "Page 1 of 1" outlives the save.
        if (watchlistOnly) void syncListingsFromBackend(selectedBrand, { page: 0, append: false });
      });
  };

  // Dedupe marketplace (mercari/rakuten) listings that repeat a consignment chain
  // listing for the same product. Raw `listings` (and the backend DB) stay intact.
  // Parked platforms (platformPolicy, hydrated from the backend's `disabled_platforms`) are
  // dropped at the pipeline entry, so the feed, the platform counts and the brand/size/
  // category pills all hide them from one place -- including the rows that only exist in the
  // seed data or a localStorage cache.
  const dedupedListings = useMemo(
    () => dedupeMarketplaceDuplicates(listings.filter(item => !isPlatformDisabled(item.platform))),
    [listings, platformPolicyVersion]
  );

  // Loaded-row counts per platform (what *this page* holds). §T28: this is **not** the
  // number the platform pills render -- those come from the server (`feedPlatformTotals`),
  // because after a platform switch this page holds only that platform's rows and every
  // other pill would read 0. These counts only drive the "loaded / available" strip.
  const loadedPlatformCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    dedupedListings.forEach(it => {
      counts[it.platform] = (counts[it.platform] || 0) + 1;
    });
    return counts;
  }, [dedupedListings]);

  // Distinct condition/size values actually present (empty on platforms that
  // don't provide them, e.g. Mercari -> filters are simply hidden).
  const availableConditions = useMemo(() => {
    const set = new Set<string>();
    dedupedListings.forEach(it => {
      const c = (it.condition || "").trim();
      if (c) set.add(c);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [dedupedListings]);

  const availableSizes = useMemo(() => {
    const set = new Set<string>();
    dedupedListings.forEach(it => {
      const s = (it.size || "").trim();
      if (s) set.add(s);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [dedupedListings]);

  // The concrete categories actually present in the current results, in a
  // stable display order. Drives the category filter pills so users only see
  // categories that exist in the feed (and no pill when none is missing-data).
  const availableCategories = useMemo(() => {
    const present = new Set<string>();
    dedupedListings.forEach(it => {
      if (it.category) present.add(it.category);
    });
    const order: ListingCategory[] = ['outerwear', 'tops', 'pants', 'footwear', 'accessories'];
    return order.filter(c => present.has(c));
  }, [dedupedListings]);

  // Does this brand+platform window hold more rows than this *page* shows?
  //
  // `feedPlatformTotals` is the pill count (server-side, over the whole window);
  // `dedupedListings` is what the page actually holds.
  //
  // §T52 introduced this banner because a row filed under a store's own spelling
  // ("commedesgarcons", "コムデギャルソン") was *counted* by the pill and then dropped by an
  // exact-match brand filter — the "number shown, no listings" report. §T70 fixed that on the
  // read path (`matchesBrandInUmbrella` also consults the server's own `LIKE`, which keeps a
  // filter and its count in step), so the remaining difference here is **paging**: the window
  // has N rows and this page shows `feedPageSize` of them. Saying "filed under a store's own
  // spelling" now would be a false explanation of a true number.
  const unlistedByBrandWindow = useMemo(() => {
    if (selectedBrand === "all") return 0;
    const counted =
      selectedPlatform === "all" ? feedAllTotal : feedPlatformTotals[selectedPlatform];
    if (typeof counted !== "number") return 0;
    return Math.max(0, counted - dedupedListings.length);
  }, [selectedBrand, selectedPlatform, feedAllTotal, feedPlatformTotals, dedupedListings]);

  // Filter & Sort listings
  const filteredListings = useMemo(() => {
    // §T83: the term the SERVER was asked about — not what is currently being typed. The
    // box's raw value must never drive the feed: during the debounce window a half-typed
    // word would hide every row, then the answer would arrive and un-hide them.
    //
    // **The server wins.** `/api/listings?q=` decides which rows exist; this predicate is
    // kept only as a defence so a row that cannot carry the term is never drawn under it.
    // It may narrow the server's answer and never widen it — and where the two disagree the
    // render follows the server (the rows are reconciled through `reconcileSearchRows()`,
    // which also makes an empty successful answer authoritative, §T22).
    const term = searchApplied.toLowerCase().trim();
    const now = new Date().getTime();

    const rows = reconcileSearchRows<ListingItem>({ rows: dedupedListings, term }).filter(item => {
      // Platform filter
      if (selectedPlatform !== "all" && item.platform !== selectedPlatform) {
        return false;
      }

      // Brand filter — §T70. This used to be `item.brandName !== selectedBrand`, an exact string
      // compare against a picker built from `catalog.ts`. The pill's *number*, however, comes
      // from the server (`brand_name LIKE '%<brand>%'`), which does not care about case or
      // spacing — so a row filed under a store's own spelling (`commedesgarcons`,
      // `コムデギャルソン`, `johnlawrencesullivan`) was counted by the pill and then dropped
      // here: the "18 in the kindal pill, none in the grid" report. Measured on the live DB
      // 2026-11-17: 117 distinct brand_name values, 50 catalogue spellings, 67 others covering
      // 5,883 rows.
      //
      // `matchesBrandInUmbrella` folds both sides (so every measured spelling matches) and then
      // widens to the brand *house*, so `Yohji Yamamoto POUR HOMME` and `Yohji Yamamoto (All
      // Lines)` are one pill (user decision 2026-11-18). A row nothing can name keeps its own
      // label and stays visible under "All Designer Brands" (acceptance d) instead of vanishing.
      if (!matchesBrandInUmbrella(item.brandName, selectedBrand, MASTER_CATALOG, BRAND_UMBRELLAS)) {
        return false;
      }

      // Category filter (§T53: a set of buckets; empty = no constraint)
      if (!matchesCategoryFilter(item.category, selectedCategories)) {
        return false;
      }

      // Condition filter (only matches when the item carries that value)
      if (selectedCondition !== "all" && (item.condition || "").trim() !== selectedCondition) {
        return false;
      }

      // Hide items without any condition/detail info (default OFF). Marketplace rows
      // are exempt (§T22): a Mercari/Rakuten search card never exposes a condition,
      // so a blank one there is expected and must not read as "not detailed" --
      // that predicate hid 87% of Mercari and left 1-5 rows per brand.
      if (
        hideNoCondition &&
        !MARKETPLACE_PLATFORMS.includes(item.platform) &&
        !(item.condition || "").trim()
      ) {
        return false;
      }

      // Size filter (only matches when the item carries that value)
      if (selectedSize !== "all" && (item.size || "").trim() !== selectedSize) {
        return false;
      }

      // Price Drop filter
      if (priceDropOnly && (!item.originalPrice || item.originalPrice <= item.price)) {
        return false;
      }

      // New (24h) filter
      if (newOnly) {
        const itemDate = new Date(item.firstSeenAt).getTime();
        const hoursAgo = (now - itemDate) / (1000 * 60 * 60);
        if (hoursAgo > 24) return false;
      }

      // §T93 (1): **there is no saved filter here any more.** `?watchlist=true` decides which
      // rows exist, and this list only ever holds rows the server sent for this filter.
      //
      // §T82 turned the filter from `watchlist.includes(item.id)` into a server query but left
      // this predicate as its "defence", keyed by `itemKey`. It was not harmless: `watchlist`
      // is a *second* read of the same server list (`GET /api/watchlist`), and any moment the
      // two reads disagreed — the toggle's optimistic add landing before the rows, a star
      // pressed on another page, a failed re-read leaving a shorter list — the grid dropped
      // rows the server had just said were saved, which is the reported symptom (the saved
      // view coming up empty) rebuilt on the client. The server is the authority; a row it
      // sends under `?watchlist=true` is saved by definition, so nothing is filtered here.

      // Hide already seen/viewed items
      if (hideViewed && isSeen(item, seenIds)) {
        return false;
      }

      // §T54 sold filter. Default is `'show'`, under which this keeps EVERY row — sold
      // listings are price history the user asked to keep. `'hide'` drops only rows the
      // source positively reported as sold; an unknown `isSold` survives, because hiding
      // something we cannot prove is sold would shrink the feed for no reason.
      if (!matchesSoldFilter(item, soldFilter)) {
        return false;
      }

      // §T83: the search predicate is no longer here. It ran on THIS page's rows only — the
      // reported defect ("it only searches within the page") — and it searched `brandName`,
      // `sellerName` and `notes`, none of which the server looks at. It now runs one level
      // up, in `reconcileSearchRows()` over the server's own answer, on the server's own two
      // fields (`title`, `japaneseTitle`), so the defence and the authority agree about what
      // a match is. Everything from here on is a filter that composes WITH the search.
      return true;
    });

    // ---------------------------------------------------------------------
    // ORDER (§T93 part 3): **the server wins.**
    //
    // The whole switch that used to live here ran over `rows` — the current page — *after*
    // `/api/listings` had chosen it, which is the report verbatim: "it seems to sort within in
    // shown listings page and not overall". `?sort=` now orders the whole filtered window
    // before `LIMIT`/`OFFSET`, so the globally cheapest / newest / most expensive row is
    // first whatever page it was on, and the client must not re-order what it was served.
    // The rule is §T22's, applied to order: the server's answer is the answer.
    //
    // What is left here, and why each one is left:
    //
    // - `brand-roundrobin` is the server's own page composition (§T23) and needs no client
    //   step; the early return is only a guard so the reader knows nothing runs for it.
    //
    // **§T124 deleted the last client-side order.** `unseen-first` used to be re-ordered here,
    // by the comparator that used to sit at this point: it sorted `rows` — the CURRENT PAGE —
    // by `isSeen()` then `firstSeenAt`, so page 1 showed *the unseen rows of page 1* and an
    // unseen row on page 2 never moved. That is the owner's report verbatim: *"the unseen items
    // are per page only rather than pushed all froward to the 1st pages"*. §T93 shipped that
    // comparator deliberately, because the seen set was browser-local; §T96 moved the set onto
    // the server and §T124 joined `viewed_items` into the feed query, so `?sort=unseen-first` is
    // now the server's order over the whole filtered window and the client has nothing to add.
    // The comparator is therefore **deleted, not left as a defence**: running it on top of the
    // server's order would re-sort one page of an already-globally-ordered feed, which is a
    // second opinion about what "unseen" means and could only ever move rows the server had
    // already placed. `isSeen()` stays — the card badge, the Hide Seen filter and the seen
    // counters still need it; it is the *comparator* that went.
    // (`discount-desc` left the menu with §T93 — a percentage of two columns is not one of the
    // orders the server can rank by — and a value persisted by an older build maps to `null`,
    // so no saved choice reaches here.)
    if (sortBy === "brand-roundrobin") {
      // Nothing to do: `get_recent_listings()` serves rank 1 of each brand first and the rows
      // are already in that order. (Interleaving them again here would be a second, private
      // definition of §T23 — the drift this comment exists to prevent.)
      return rows;
    }

    // Every mode is the server's order. A row arrives in the position the server gave it, and
    // no comparator runs — not even as a "defence", because a client comparator would be a
    // second opinion about what "cheapest" or "unseen" means (a null price, a tie, a seen flag
    // written after the page was fetched) and the pager, the count and the rows would then
    // describe two different feeds.
    return rows;
  }, [dedupedListings, searchApplied, selectedPlatform, selectedBrand, selectedCategories, selectedCondition, selectedSize, priceDropOnly, newOnly, watchlistOnly, hideViewed, hideNoCondition, soldFilter, seenIds, sortBy, watchlist]);

  /**
   * §T20 acceptance (b): how many of the rows on screen carry a real posted date.
   *
   * `listed-desc` falls back to `firstSeenAt` where `postedAt` is blank, which is most rows
   * today. The fallback is deliberate, but it must not be *silent*: this pair feeds the
   * `N/M dated` counter next to the sort control so the reader can tell whether the order
   * is real listing recency or discovery time. Counted over `filteredListings` (what the user
   * is actually looking at), not the whole window.
   */
  const listedDateCoverage = useMemo(
    () => countListedDates(filteredListings),
    [filteredListings]
  );

  // Statistics
  const newTodayCount = useMemo(() => {
    const now = new Date().getTime();
    return dedupedListings.filter(it => (now - new Date(it.firstSeenAt).getTime()) / (1000 * 60 * 60) <= 24).length;
  }, [dedupedListings]);

  const priceDropsCount = useMemo(() => {
    return dedupedListings.filter(it => it.originalPrice && it.originalPrice > it.price).length;
  }, [dedupedListings]);

  // §T54: how many rows the SOLD badge would mark on the page the feed actually holds — the
  // number shown on the filter toggle, so "N sold" and the badges can never disagree (both
  // read the same `isSoldListing` predicate through `countSoldListings`).
  const soldCount = useMemo(() => countSoldListings(dedupedListings), [dedupedListings]);

  // Trigger a real scan on the local Python backend (no fabricated listings).
  //
  // §T84: this handler is written so that **no** failure can leave the UI unusable. Every
  // network read goes through `parseScanResponse` / `parseJsonResponse`, which return a tag
  // instead of throwing, and every payload that feeds the banner goes through
  // `sanitiseScanStatusPayload()`, so an unusual response cannot make the coverage strip's
  // `useMemo` throw during render (that throw is what blanked the page on 2026-11-20 — see the
  // `scanRequest.ts` docstring for the measurement).
  const handleTriggerScan = async () => {
    if (scanProgress.isScanning) return;

    // Refresh real-time exchange rate on each check/scan
    refreshExchangeRate();

    const BASE = API_BASE;
    const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

    // §T84 acceptance (c): the previous code replaced the whole object here and **dropped
    // `platforms`**, leaving `undefined` for the rest of the scan. The spread keeps every
    // field; the three counters keep their live values until the first poll answers.
    setScanProgress(p => ({
      ...p,
      isScanning: true,
      currentPlatform: "Contacting local Python backend...",
      progressPercent: 5,
      itemsFound: listings.length,
      newCount: newTodayCount,
      priceDropCount: priceDropsCount,
    }));

    // 1. Kick off the scan. `parseScanResponse` runs the fetch itself, so a `TypeError:
    //    Failed to fetch` (no backend) is the `unreachable` tag rather than a rejection.
    //
    // Ask for the headed, human-solvable browser when CAPTCHA help is on: a headless browser
    // shows the human nothing, so a challenge could only be skipped. The backend launches it
    // onto CAPTCHA_DISPLAY (Xvfb via vnc.sh).
    const scanParams = new URLSearchParams();
    if (captchaPolicy) {
      scanParams.set("allow_captcha", "true");
      scanParams.set("headed", "true");
    }
    const scanUrl = scanParams.toString()
      ? scanApiUrl(BASE, `/api/scan?${scanParams.toString()}`)
      : scanApiUrl(BASE, "/api/scan");

    const start = await parseScanResponse(
      () => fetch(scanUrl, { method: "POST" }) as unknown as Promise<ResponseLike>
    );

    if (start.kind !== "started") {
      // One sentence that names *which* thing failed: unreachable / busy / refused / bad reply.
      const message = describeScanStart(start);
      if (start.kind === "unreachable" || start.kind === "bad-response") {
        console.warn(describeFailedCheck(`POST ${scanUrl}`, message));
      }
      setScanProgress(p => ({ ...p, isScanning: false, currentPlatform: message }));
      return;
    }

    // 2. Poll backend progress until it finishes, or until the safety cap trips.
    //    A full scan takes 35-85 minutes (258 targets, most of it inside a browser),
    //    so the old 10-minute cap fired mid-scan and then reported "Completed"
    //    while the backend was still working.
    const deadline = Date.now() + 180 * 60 * 1000;
    let finished = false;
    // §T84: consecutive unreadable ticks — drives the backoff, and it is the number the final
    // message can honestly report instead of guessing.
    let failedTicks = 0;
    while (Date.now() < deadline) {
      await sleep(scanPollBackoffMs(failedTicks));
      // This tick cannot throw: `parseJsonResponse` returns a tag for every answer, including
      // an HTML proxy page, an empty 502 and a dropped connection.
      let parsed: ParsedResponse;
      try {
        parsed = await parseJsonResponse(
          (await fetch(`${BASE}/api/scan/status`)) as unknown as ResponseLike
        );
      } catch (err) {
        // Belt and braces. Nothing above should reject, but a browser extension or an
        // intercepting service worker can, and the poll must still tick rather than take the
        // app down. Logged, never silent.
        console.warn(describeFailedCheck("GET /api/scan/status", err));
        parsed = { kind: "unparseable", status: 0, excerpt: "(fetch rejected)" };
      }

      if (parsed.kind !== "ok" || !isScanStatusPayload(parsed.body)) {
        failedTicks += 1;
        // Log the first failure and then once every 40 ticks (~1 min at the capped backoff):
        // a 30-minute outage should not be 1,200 identical console lines, but it must never be
        // silent (§T84 acceptance e).
        if (failedTicks === 1 || failedTicks % 40 === 0) {
          const why =
            parsed.kind === "unparseable"
              ? `HTTP ${parsed.status}: ${parsed.excerpt}`
              : parsed.kind === "http-error"
                ? `HTTP ${parsed.status}`
                : "not a status payload";
          console.warn(`[scan] status tick ${failedTicks} unreadable (${why}) — still polling`);
        }
        // Keep polling: a container restart mid-scan is exactly the reported case, and the scan
        // itself survives on the backend (detached asyncio task). The banner says so in words.
        setScanProgress(p => (p.isScanning ? { ...p, currentPlatform: SCAN_STATUS_UNREACHABLE } : p));
        continue;
      }

      failedTicks = 0;
      // The shape gate: what reaches `mapScanStatus()` cannot make it throw — this is the
      // render-side half of §T84. The ref gets the sanitised payload too, so every later re-map
      // is built from the same safe shape.
      const st = sanitiseScanStatusPayload(parsed.body);
      lastScanStatusRef.current = st;
      // Same mapper as the persistent mount poll (src/utils/scanStatus.ts) so a browser refresh
      // can never disagree with this loop. §T30: the interim per-platform source is passed in,
      // and `mapScanStatus` only uses it when the backend does not report `platforms` itself.
      if (st.progress) setScanProgress(p => mapScanStatus(st, p.itemsFound, scanFallbackRef.current));
      // §T68: the same poll that drives the progress bar also carries the finished-at stamp, so
      // the header updates the moment the scan ends — from the server's own answer, including
      // the run that just closed (`record_scan_end()` writes `completed_at` before
      // `IS_SCAN_RUNNING` flips).
      setLastPull(st.last_pull ?? null);
      if (!st.is_running) {
        finished = true;
        break;
      }
    }

    // 3. Reload the freshly-scanned real listings from the backend. §T30: a sweep is
    //    exactly when `last_scanned_at` and the row counts move, so re-read the
    //    per-platform evidence too — otherwise the coverage strip would keep saying
    //    "never scanned" about a platform this very scan just visited.
    await syncListingsFromBackend(selectedBrand);
    await refreshScanFallbackPlatforms();
    // §T84 acceptance (c) and (d): the button is always released, and a poll that merely ran out
    // of time says so. `scanPollGivenUp()` returns the sentence, or "" while there is time left;
    // the old code answered "Completed" unconditionally, which was a lie the moment the cap hit.
    const gaveUp = scanPollGivenUp(deadline, Date.now());
    const stopReason = finished
      ? "Completed"
      : gaveUp
        ? gaveUp
        : `Backend scan still running — press the refresh button to pull new listings${
            failedTicks > 0 ? ` (${failedTicks} status read${failedTicks === 1 ? "" : "s"} failed)` : ""
          }`;
    if (gaveUp) console.warn(`[scan] poll deadline exhausted after ${failedTicks} unreadable tick(s)`);
    setScanProgress(p => ({
      ...p,
      // Never leave the button disabled on a poll that has stopped polling: `isScanning` gates
      // the Scan button, so `true` here would be a UI with no way out (§T84 acceptance c).
      isScanning: false,
      currentPlatform: stopReason,
    }));
    // §T68 removed the `setLastPulledAt(new Date())` that used to live here. It stamped the
    // *browser's* clock at the moment the page noticed the scan had stopped — not when the
    // server finished — and it silently overrode the server's answer with a local guess. The
    // status poll above now carries the real `completed_at`, measured against a UTC clock.
  };

  // Human-in-the-loop: tell the backend the interactive CAPTCHA was solved so the
  // blocked scan resumes. The next status poll confirms state.
  const handleAckCaptcha = async (token: string) => {
    const BASE = API_BASE;
    try {
      await fetch(`${BASE}/api/scan/ack?token=${encodeURIComponent(token)}`, { method: "POST" });
    } catch {
      // backend briefly unreachable — poll will re-sync
    }
    setScanProgress(p => ({ ...p, currentPlatform: "CAPTCHA acknowledged — resuming scan..." }));
  };

  // Give up on the pending challenge: the backend stops waiting immediately and
  // records the target as deliberately skipped (reason "cancelled"), instead of
  // re-navigating into the same challenge and burning another full timeout.
  const handleCancelCaptcha = async () => {
    const BASE = API_BASE;
    try {
      await fetch(`${BASE}/api/captcha/cancel`, { method: "POST" });
    } catch {
      // backend briefly unreachable — poll will re-sync
    }
    setShowSolvePanel(false);
    setScanProgress(p => ({ ...p, currentPlatform: "CAPTCHA cancelled — skipping target..." }));
  };

  // Runtime toggle for the human-in-the-loop hand-off. Persisted on the backend, so
  // it survives a reload and applies to terminal (worker.py) scans as well.
  const handleToggleCaptchaPolicy = async () => {
    const BASE = API_BASE;
    const next = !captchaPolicy;
    setCaptchaPolicy(next); // optimistic — the poll confirms the real value
    try {
      const res = await fetch(`${BASE}/api/captcha/policy?allow=${next}`, { method: "POST" });
      const body = await res.json();
      if (typeof body?.allow_captcha === "boolean") setCaptchaPolicy(body.allow_captcha);
      if (typeof body?.vnc_url === "string") setCaptchaVncUrl(body.vnc_url);
      if (typeof body?.display === "string") setCaptchaDisplay(body.display);
    } catch {
      setCaptchaPolicy(!next); // roll back: the backend never accepted it
    }
  };

  // Persistent status poll (not only during a UI-triggered scan) so a challenge
  // raised by a separate `worker.py` CLI/daemon run shows up here too — that is the
  // point of the file-backed bridge in python_app/scrapers/base.py. It also keeps
  // the "skipped by the anti-bot guard" list and the runtime CAPTCHA policy fresh.
  //
  // It rehydrates the *whole* ScanProgress through the same mapper the trigger loop
  // uses: the backend scan is a detached asyncio task, so after a browser refresh it
  // is still running while this component starts from `isScanning: false` (T14).
  useEffect(() => {
    const BASE = API_BASE;
    let cancelled = false;

    // §T84: the persistent poll is the same failure surface as the trigger loop — it also
    // feeds `mapScanStatus()` from a render-time state update, so it gets the same two
    // treatments: a total read, and the sanitised shape. Its catch was silent before, which is
    // the bug the card names; it now logs once per outage run instead of vanishing.
    const syncScanStatus = async () => {
      let parsed: ParsedResponse;
      try {
        parsed = await parseJsonResponse(
          (await fetch(`${BASE}/api/scan/status`)) as unknown as ResponseLike
        );
      } catch (err) {
        console.warn(describeFailedCheck("GET /api/scan/status (persistent poll)", err));
        return;
      }
      if (cancelled) return;
      if (parsed.kind !== "ok" || !isScanStatusPayload(parsed.body)) {
        // The mount poll must not overwrite a good state with a guess: a blip keeps the last
        // known answer (T14/§T30). Logged, so it is not silent.
        console.warn(
          `[scan] persistent status poll unreadable (${
            parsed.kind === "unparseable" ? parsed.excerpt : `HTTP ${parsed.status}`
          }) — keeping the last known scan state`
        );
        return;
      }

      const st = sanitiseScanStatusPayload(parsed.body);
      lastScanStatusRef.current = st;
      // §T68: the persistent poll owns the last-pull label too, so a reload — or a scan
      // run by the daemon or a terminal — shows the server's answer within a tick.
      setLastPull(st.last_pull ?? null);
      if (typeof st.captcha_policy === "boolean") setCaptchaPolicy(st.captcha_policy);
      if (typeof st.vnc_url === "string") setCaptchaVncUrl(st.vnc_url);
      if (typeof st.display === "string") setCaptchaDisplay(st.display);
      const prog = st.progress;
      // §T30: a backend that reports `platforms` but no `progress` still gets its coverage
      // rendered — the two fields are independent.
      if (prog || Array.isArray(st.platforms)) {
        // is_running stays false for a challenge raised by a separate worker.py process, so
        // this cannot fake a scan — it only surfaces the challenge.
        // §T30: same fallback argument as the trigger loop, so the two polls can only differ
        // by their sample time (T14's rule).
        setScanProgress(p => mapScanStatus(st, p.itemsFound, scanFallbackRef.current));
        const pending = prog?.awaiting_captcha ?? null;
        if (pending?.token && autoOpenedCaptchaRef.current !== pending.token) {
          autoOpenedCaptchaRef.current = pending.token;
          /**
           * §T112 — the auto-open, and the trap this card was warned about.
           *
           * The panel is mounted in **Options** now (it used to be mounted inside the
           * feed view), so flipping `showSolvePanel` alone would set a flag that
           * *nothing renders* while the user is reading the feed: the banner would say a
           * challenge is waiting, the panel would be one navigation away, and the moment
           * it matters would pass silently. That is the exact regression a "tidy" version
           * of this move introduces, so the navigation is part of the auto-open.
           *
           * `goToDestination("options")` first, then open: the user lands where the
           * panel and its explanatory card live, and the panel is genuinely on screen.
           * The guard above is unchanged — once per token — so this cannot fight with
           * someone who closes the panel while the challenge is still pending.
           */
          goToDestination("options");
          setShowSolvePanel(true);
        }
      }
    };

    syncScanStatus();
    const timer = window.setInterval(syncScanStatus, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  /**
   * On mount, and whenever the brand, the platform or the committed search term changes,
   * (re)load the feed from the local Python backend — the one place a feed request starts.
   *
   * §T23: the platform is part of the query now, so the pill no longer filters a mixed page
   * client-side. §T83: so is the search (`q`, carried by `syncListingsFromBackend()` via
   * `searchQueryParams()`), which is what makes a search reach every page rather than the
   * loaded one, and makes a search inside a platform view search that platform. Folding the
   * search into this effect rather than adding a second one keeps a single call site, so the
   * mount paint cannot fire two identical requests.
   */
  useEffect(() => {
    syncListingsFromBackend(selectedBrand, {
      page: 0,
      append: false,
      q: searchCommitted,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedBrand, selectedPlatform, searchCommitted]);

  /**
   * §T30 interim source (used only while `/api/scan/status` has no `platforms` field).
   *
   * Two requests, both already served: `/api/targets` (every active target and its
   * `last_scanned_at`, so "never scanned" is provable) and
   * `/api/listings/count?days=all` (how many rows each platform actually holds, so
   * "scanned, 0 rows" is provable). Assembly happens in
   * `platformScanStatesFromTargets()`; classification stays in one place.
   *
   * A failed request leaves the previous answer alone rather than downgrading every
   * platform to "unknown": a network blip must not read as "never scanned".
   */
  const refreshScanFallbackPlatforms = async () => {
    // §T84: both reads are total (`parseJsonResponse` never throws), and the catch now logs
    // instead of swallowing — a silent `catch {}` is what the card was filed about.
    let targets: ParsedResponse;
    let counts: ParsedResponse;
    try {
      [targets, counts] = await Promise.all([
        fetch(`${API_BASE}/api/targets`).then(r => parseJsonResponse(r as unknown as ResponseLike)),
        fetch(`${API_BASE}/api/listings/count?days=all`).then(r =>
          parseJsonResponse(r as unknown as ResponseLike)
        ),
      ]);
    } catch (err) {
      console.warn(describeFailedCheck("GET /api/targets + /api/listings/count", err));
      return;
    }
    if (targets.kind !== "ok" || !Array.isArray(targets.body)) {
      console.warn(
        `[scan] coverage fallback: /api/targets unreadable (${
          targets.kind === "ok" ? "not an array" : `HTTP ${targets.status}`
        }) — keeping the last known platform states`
      );
      return;
    }
    // A failed count read does not invalidate the target read: an absent platform really does
    // hold 0 rows (§T22), so `{}` is the honest default here.
    const countBody = counts.kind === "ok" ? (counts.body as FeedWindowCount | null) : null;
    const byPlatform =
      countBody && typeof countBody.by_platform === "object" && countBody.by_platform !== null
        ? (countBody.by_platform as Record<string, number>)
        : {};
    scanFallbackRef.current = platformScanStatesFromTargets(
      targets.body as Array<{ platform?: string | null; last_scanned_at?: string | null }>,
      byPlatform,
      lastScanStatusRef.current?.progress?.blocked_targets
    );
    // Re-run the *existing* mapper so this path cannot classify on its own.
    const last = lastScanStatusRef.current;
    if (last) setScanProgress(p => mapScanStatus(last, p.itemsFound, scanFallbackRef.current));
  };

  // Load the interim per-platform states at boot (and again when the backend's
  // parked-platform list changes, which reclassifies `parked`). §T30: without this
  // the banner would have no coverage strip on a backend that predates the card.
  useEffect(() => {
    refreshScanFallbackPlatforms();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [platformPolicyVersion]);

  const checkBackendConnection = async () => {
    setBackendStatus(prev => ({ ...prev, checking: true }));
    try {
      const res = await fetch(`${API_BASE}/api/stats`, {
        signal: AbortSignal.timeout(2000)
      });
      if (res.ok) {
        const stats = await res.json();
        // The backend owns the parked-platform list (config.py); adopt it so the client
        // cannot drift. Bumping the version re-runs the feed filter memos below.
        if (Array.isArray(stats.disabled_platforms)) {
          hydrateDisabledPlatforms(stats.disabled_platforms);
          setPlatformPolicyVersion(v => v + 1);
        }
        // §T59: retention is the ceiling on what the feed can ever show. Take the
        // server's resolved value so the window toggle can stop promising 30 days when
        // `LISTING_RETENTION_DAYS` keeps 10 — and leave it `null` when an older backend
        // does not report it, which suppresses the claim rather than inventing one.
        if (typeof (stats as any)?.retention_days === "number") {
          setRetentionDays((stats as any).retention_days as number);
        }
        setBackendStatus({
          connected: true,
          checking: false,
          message: `Online — Connected to Local Python Backend (${API_BASE || window.location.origin})`,
          stats
        });
        // §T68 deleted the `last_run` → `setLastPulledAt(new Date(...))` fallback that
        // used to sit here. `stats.last_run.completed_at` is naive UTC text, and
        // `new Date(text)` reads it as *local* — the exact plausible-but-wrong number the
        // card removes. The last-pull label now comes only from `/api/scan/status`, whose
        // poll above runs on mount and every 2.5 s.
      } else {
        throw new Error("HTTP error");
      }
    } catch {
      setBackendStatus({
        connected: false,
        checking: false,
        message: "Stand-alone / Cloud preview mode",
      });
    }
  };

  const refreshFeedWindowCount = async (
    brand: string = "all",
    allTime: boolean = feedAllTime,
    platform: PlatformType | "all" = selectedPlatform,
    /** §T83: the committed search term — the SAME one the feed request carries. */
    q: string = searchCommitted
  ) => {
    try {
      // §T23: the pager pages the *view*, not the mixed feed. With a platform selected
      // this is that platform's own total (mercari -> 7,171 -> "Page X of 12"), which is
      // what makes "loaded / available" honest in a single-platform view.
      //
      // §T83: `q` rides the same query string as `brand`/`platform` (one helper, one shape,
      // so the denominator and the rows cannot describe two different searches). It makes
      // `total` the number of MATCHES, which is what turns "Page 1 of 12" into "Page 1 of 1".
      const params = watchlistQueryParams(
        searchQueryParams({ q, brand, platform, days: allTime ? "all" : "30" }),
        // §T82: the same predicate as the rows, so `Page X of N` is the pager of the saved
        // items (§T28) — and clearing the filter restores the ordinary denominator.
        watchlistOnly
      );
      const res = await fetch(`${API_BASE}/api/listings/count?${params.toString()}`);
      if (!res.ok) return;
      const body: Partial<FeedWindowCount> = await res.json();
      // The counts are search-scoped server-side already; this only refuses to invent a
      // number the server did not send (`total` absent keeps the previous denominator).
      const data = searchWindowCount(body);
      if (typeof data.total === "number") setFeedTotal(data.total);
      // §T28: `by_platform` / `all_total` ignore the `platform` param on purpose -- they
      // are the pills, which answer "how much exists per platform". Before this, a
      // platform view returned only that platform and the pill for every other platform
      // read 0.
      if (data?.by_platform && typeof data.by_platform === "object") {
        setFeedPlatformTotals(data.by_platform as Record<string, number>);
      }
      if (typeof data?.all_total === "number") setFeedAllTotal(data.all_total);
      // §T59: the age of the retained inventory, so the window toggle can say *why* its two
      // modes contain the same rows while the table is younger than 30 days. Absent on a
      // backend older than §T59 — the bar then makes no claim instead of guessing.
      if (data?.data && typeof data.data === "object") {
        setFeedWindowAge(data.data as FeedWindowAge);
      }
    } catch {
      // The pager degrades to "loaded only" rather than blocking the feed.
    }
  };

  const syncListingsFromBackend = async (
    brand: string = "all",
    opts: {
      page?: number;
      allTime?: boolean;
      append?: boolean;
      pageSize?: number;
      platform?: PlatformType | "all";
      /** §T83: the committed search term; defaults to the one the box has committed. */
      q?: string;
    } = {}
  ) => {
    const page = Math.max(0, opts.page ?? 0);
    const allTime = opts.allTime ?? feedAllTime;
    const append = opts.append ?? false;
    const pageSize = opts.pageSize ?? feedPageSize;
    const platform = opts.platform ?? selectedPlatform;
    const q = opts.q ?? searchCommitted;
    try {
      setBackendStatus(prev => ({ ...prev, checking: true }));
      setFeedLoading(true);
      // T17: page through the whole retained window instead of one capped slice.
      // `per_platform_limit=0` lifts the per-platform cap, `offset` walks the fair
      // union (page 2 is disjoint from page 1) and `days=all` reaches the 180-day
      // retention window. 600 stays the default page size, so the first paint is
      // unchanged; §T23 lets the user pick 1,200 / 2,000 instead.
      //
      // §T23: the pill used to be a client-side filter over the 600 rows already in
      // memory (120 of them mercari), so a platform view could never see more than one
      // page of that platform. Ask the backend for the platform instead; the server
      // ranks rows per brand, so one brand cannot own the page either.
      //
      // §T83: `q` is the search. It is the SAME query string `/api/listings/count` reads
      // (`searchQueryParams`), so the rows served and the pager's denominator are one
      // filter, and a search inside a platform view searches that platform's rows.
      const params = watchlistQueryParams(
        searchQueryParams({
          q,
          brand,
          platform,
          days: allTime ? "all" : "30",
          limit: pageSize,
          offset: page * pageSize,
          perPlatformLimit: 0,
          // §T93 part 3: the ORDER BY is the server's, over the whole filtered window — not a
          // re-sort of the page this request returns (which was the report: "it sorts within
          // the shown listings page and not overall"). `brand-roundrobin` / `unseen-first`
          // send nothing here: they are the server's own composition and a browser-local
          // order respectively (see `sortOptions.ts`).
          sort: requestSortKey(sortPref, platform),
        }),
        // §T82: the saved filter is a server predicate, so it reaches a saved item on any
        // page — the defect the client-side `filteredListings` predicate could not fix.
        watchlistOnly
      );
      const res = await fetch(`${API_BASE}/api/listings?${params.toString()}`);
      if (res.ok) {
        const data = await res.json();
        // §T22: a successful answer is authoritative, including an empty one. It used
        // to require `data.length > 0` (except for an explicitly requested platform),
        // so rows deleted by a purge -- kindal was 0 in the DB -- kept rendering from
        // the cache for as long as the API answered empty. The cache is now versioned
        // and only written from this branch, so an empty page also clears it.
        if (Array.isArray(data)) {
          const mapped: ListingItem[] = data.map((d: any) => ({
            id: `be-${d.id}`,
            itemKey: d.item_key,
            platform: d.platform || "mercari",
            brandName: d.brand_name || "Designer",
            title: d.title,
            japaneseTitle: d.japanese_title || d.title,
            price: d.price,
            originalPrice: d.original_price,
            itemUrl: d.item_url,
            // Real scraped thumbnail; the card/modal render a neutral placeholder
            // when it's empty or fails to load (no fake stock photos).
            imageUrl: d.image_url || "",
            // Only set condition/size when the platform actually provides them
            // (e.g. Mercari search cards don't -> keep empty so no bogus filters).
            condition: (d.condition as string) || "",
            size: (d.size as string) || "",
            // Real per-listing category resolved by the backend; when the
            // marketplace provides none it is '' and the UI hides it.
            category: ((d.category as string) || "") as ListingCategory | "",
            postedAt: (d.posted_at as string) || undefined,
            firstSeenAt: d.first_seen_at || new Date().toISOString(),
            lastSeenAt: d.last_seen_at || new Date().toISOString(),
            sellerName: d.seller_name,
            // §T54: `listings.is_sold` has been scraped and stored since the scrapers first
            // ran (`mercari.py` reads ITEM_STATUS_ON_SALE, `kindal.py` reads `available`, …)
            // and `get_recent_listings()` ships it through `SELECT l.*`, but this mapper
            // dropped it — so `ListingItem.isSold` was declared and never populated, and
            // 13,498 sold rows rendered exactly like the 20,619 live ones. SQLite hands the
            // column back as 0/1, so normalise to a boolean; anything else (a missing key
            // from an older API) stays `undefined` = "unknown", never a guessed `true`.
            isSold: d.is_sold === undefined || d.is_sold === null ? undefined : Boolean(d.is_sold)
          }));
          setListings(prev => {
            if (!append) return mapped;
            const seen = new Set(prev.map(it => it.itemKey));
            return [...prev, ...mapped.filter(it => !seen.has(it.itemKey))];
          });
          // The backend owns the list from here on: the cache effect may now persist it
          // (and an empty answer writes "[]", which invalidates the stale copy).
          setHasBackendSnapshot(true);
          setFeedPage(page);
          // §T82: this page's rows are now the ones in hand, so it is also the moment the
          // old browser key can be translated (it needs those rows) — and the moment the
          // server's saved list can be re-read so a freshly saved row's star is lit.
          void syncWatchlistFromBackend(mapped);
        }
        await refreshFeedWindowCount(brand, allTime, platform, q);
      }
    } catch (err) {
      console.error("Sync error:", err);
    } finally {
      setFeedLoading(false);
      checkBackendConnection();
    }
  };

  const gotoFeedPage = (next: number) =>
    syncListingsFromBackend(selectedBrand, { page: Math.max(0, next), append: false });

  /**
   * §T23 page-size selector. Changing the size changes the offset math, so the walk
   * restarts from page 1 rather than keeping a now-meaningless page index.
   */
  const handleFeedPageSizeChange = (next: number) => {
    const size = (FEED_PAGE_SIZES as readonly number[]).includes(next) ? next : DEFAULT_FEED_PAGE_SIZE;
    setFeedPageSize(size);
    try {
      localStorage.setItem("jdf_feed_page_size", String(size));
    } catch {
      // Private mode: the choice simply does not persist across reloads.
    }
    return syncListingsFromBackend(selectedBrand, { page: 0, pageSize: size, append: false });
  };

  /**
   * An explicit sort choice always beats the per-view default (`sortBy`) and is
   * remembered, so "Newest found" or "Listed: Newest first" survives a reload
   * (§T23 acceptance c, §T20 acceptance a).
   */
  const handleSortChange = (next: FeedSortKey) => {
    setSortPref(next);
    try {
      localStorage.setItem("jdf_sort_by", next);
    } catch {
      // Private mode: the choice simply does not persist across reloads.
    }
  };

  const toggleFeedAllTime = () => {
    const next = !feedAllTime;
    setFeedAllTime(next);
    try {
      localStorage.setItem("jdf_feed_all_time", next ? "1" : "0");
    } catch {
      // Private mode: the toggle simply does not persist across reloads.
    }
    return syncListingsFromBackend(selectedBrand, { page: 0, allTime: next, append: false });
  };

  // Add custom tracked listing
  const handleAddCustomListing = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCustomUrl || !newCustomTitle) return;

    const newItem: ListingItem = {
      id: `custom-${Date.now()}`,
      itemKey: `custom-item-${Date.now()}`,
      platform: newCustomPlatform,
      brandName: newCustomBrand,
      title: newCustomTitle,
      price: parseInt(newCustomPrice) || 25000,
      itemUrl: newCustomUrl,
      imageUrl: '', // neutral placeholder rendered until a real image is provided
      condition: 'Rank A (Custom Ingestion)',
      size: 'Size 2',
      category: ('' as ListingCategory | ''),
      firstSeenAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
      sellerName: 'User Tracked Item'
    };

    setListings(prev => [newItem, ...prev]);
    // §T99: the form is a page now, so there is no dialog to close — the fields are
    // cleared and the user stays where they are (the page says the row was added by
    // the feed count going up). The dialog used to close itself here; that is the one
    // behaviour the modal had that a page cannot keep.
    setNewCustomUrl("");
    setNewCustomTitle("");
  };

  /* ---------------------------------------------------------------------------
   * §T103: the Query Builder's `handleCopy`, `handlePresetSelect` and
   * `generateBuilderUrl()` used to live here.
   *
   * `generateBuilderUrl()` was a hand-written TypeScript URL builder — the literal
   * `https://jp.mercari.com/search?...` and the Rakuten `551177` category — that
   * reproduced a rule the backend already owns (`derive_brand_targets()` /
   * `GET …/derived-targets`). That is the second copy §T73 acceptance (c) forbids,
   * and it drifted: `551177` was hardcoded here as well as read from
   * `RAKUTEN_USED_CATEGORY_ID` (`python_app/config.py`). All three are deleted.
   *
   * `handleCopy` had ONE call site in this file — the Query Builder's "Copy
   * Generated URL" button — so it is deleted with it. (The feed's copy buttons are
   * separate `handleCopy` functions local to `ListingRow`/`ListingCard`/
   * `ListingDetailModal`, and are untouched.) The copy capability itself moves to
   * the Brands page, where each derived URL already carries an `UrlLink`.
   * -------------------------------------------------------------------------*/

  /* -------------------------------------------------------------------------
   * §T100 THE BRAND PAGE: one row per platform, and a PULL per row
   *
   * (c) The list comes from `GET /api/brands` — §T86's rule, applied to the second page
   * that used to compile `MASTER_CATALOG` into a card grid. It is the SAME read the feed's
   * dropdown already makes (`brandSource`), refetched on the same two triggers (entering the
   * page, and a successful write on the Brands page), so a brand added there appears here
   * with no reload and there is still one reader of the route. `MASTER_CATALOG` is NOT a
   * fallback: a compiled list would show a brand the server had deleted, which is exactly
   * what §T73's tombstone exists to prevent — a failed read says so instead.
   *
   * (a) Each brand's rows come from `GET /api/brands/{id}/derived-targets?targets=true`,
   * which answers the STORED `target.url` — the string `run_scan()` fetches. Read in one
   * batch per page entry, cached, so a pull's poll does not re-derive every brand.
   *
   * (e) A pull writes `catalogPulls` under (brand, platform), so pressing Mercari never
   * relabels the Kindal button; the four states are §T85's, from `utils/brandPlatformRows`.
   * -----------------------------------------------------------------------*/
  const [catalogRows, setCatalogRows] = useState<Record<number, ClassifiedRow[]>>({});
  const [catalogErrors, setCatalogErrors] = useState<Record<number, string>>({});
  const [catalogPulls, setCatalogPulls] = useState<Record<string, LocalPull>>({});
  const [catalogBanner, setCatalogBanner] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const catalogFetchSeq = useRef(0);
  const catalogPoll = useRef<number | null>(null);
  const catalogPollRounds = useRef(0);

  /** Which brands the page lists: the server's active rows, narrowed by the existing box. */
  const catalogBrands = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    const rows = brandSource.rows.filter((row) => row.is_active !== 0 && row.is_active !== false);
    if (!term) return rows;
    return rows.filter((row) =>
      [row.name, row.japanese_name].some((value) => String(value ?? "").toLowerCase().includes(term))
    );
  }, [brandSource.rows, searchTerm]);

  /* -------------------------------------------------------------------------
   * §T115 THE NAVIGATION ON THIS PAGE: a sticky pill row and a way back up.
   *
   * Both are derived from `catalogBrands` above — the list the cards are ALREADY rendered from —
   * so a brand added on the Brands page appears as a pill on the next render, with no second
   * fetch, no cache and no list to keep co-ordinated. That is the user's own constraint
   * (*"of course when new brands are added it'll have to appear here too"*), and it is why a
   * compiled `MASTER_CATALOG` list would be the §T73/§T86 defect rebuilt on the very page §T86
   * was written for. Nothing here reads the network.
   *
   * The pills narrow WITH the filter box, deliberately: the box unmounts the cards it does not
   * match, so a pill for an unmounted card would scroll nowhere.
   * -----------------------------------------------------------------------*/
  const brandPills = useMemo(() => brandNavEntries(catalogBrands), [catalogBrands]);

  /**
   * Whether the back-to-top control is on screen.
   *
   * One `scroll` listener, passive, and only while this page is the selected view — the feed's own
   * pager is a different surface and does not need one. The threshold is `showBackToTop()`'s
   * decision, not a number written here, so the suite can assert when the control appears.
   */
  const [brandPageScrolled, setBrandPageScrolled] = useState(false);
  useEffect(() => {
    if (selectedTab !== "catalog") return;
    const onScroll = () => setBrandPageScrolled(showBackToTop(window.scrollY));
    onScroll(); // the page can be re-entered already scrolled
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [selectedTab]);

  /**
   * Scroll to a `#id` — the ONE scroll call site.
   *
   * `behavior` comes from `scrollBehaviour()`, which reads the OS reduced-motion setting: a
   * 300-row smooth scroll is exactly the motion `prefers-reduced-motion: reduce` exists to stop.
   * `scrollTarget()` returns `null` for an empty id, so a control with nothing to jump to does
   * nothing rather than jumping to the top of the document by accident.
   */
  const scrollToBrandAnchor = useCallback((anchorId: string | null) => {
    const target = scrollTarget(anchorId);
    if (!target) return;
    const element = document.querySelector(target);
    if (!element) return;
    const reduced = window.matchMedia?.(REDUCED_MOTION_QUERY).matches ?? false;
    element.scrollIntoView({ behavior: scrollBehaviour(reduced), block: "start" });
  }, []);

  /**
   * §T115b: the sticky bar's measured height, so a jump can land BELOW it.
   *
   * The first build used a fixed `scroll-mt-16` (64px). That is a compile-time guess at a
   * run-time value: once the pills wrap, the bar is 206px at 1280px and ~340px at 375px, and a
   * card jumped to with a 64px offset lands *under* the bar — the exact defect the card forbids.
   * `ResizeObserver` keeps the number honest when the pills re-wrap (a resize, a brand added, the
   * filter box narrowing the list) without a scroll handler, and `scrollOffsetPx()` turns it into
   * the offset the card carries (`scroll-margin-top`, via `scrollOffsetStyle()`).
   */
  const pillRowRef = useRef<HTMLElement | null>(null);
  const [pillRowHeight, setPillRowHeight] = useState(0);
  useEffect(() => {
    const node = pillRowRef.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const read = () => setPillRowHeight(node.getBoundingClientRect().height);
    read(); // the row may already be rendered and wrapped
    const observer = new ResizeObserver(read);
    observer.observe(node);
    return () => observer.disconnect();
    // Re-armed when the pill count changes: the row is mounted on that render, so the first
    // effect run can see `null` when the list starts empty and fills in later.
  }, [brandPills.length, selectedTab]);
  const cardScrollOffset = scrollOffsetStyle(pillRowHeight);

  /**
   * Read every listed brand's stored targets. One request per brand, issued together, with a
   * sequence guard so a slow answer cannot overwrite a newer one (§T74's preview rule).
   *
   * `parkedPlatforms` is the server's own list (`/api/stats`, §T10), not a copy of it: the
   * row classifier is told which platforms are parked rather than deciding for itself.
   */
  const loadCatalogTargets = useCallback(async (brands: { id?: number | null }[]) => {
    const seq = catalogFetchSeq.current + 1;
    catalogFetchSeq.current = seq;
    const parked = parkedPlatformNames();
    const answers = await Promise.all(
      brands
        .map((row) => Number(row.id))
        .filter((id) => Number.isFinite(id) && id > 0)
        .map(async (id) => ({ id, answer: await notifierApi.brandTargets(id) }))
    );
    if (seq !== catalogFetchSeq.current) return; // superseded: discard the whole batch
    const nextRows: Record<number, ClassifiedRow[]> = {};
    const nextErrors: Record<number, string> = {};
    answers.forEach(({ id, answer }) => {
      if (answer.networkError) {
        nextErrors[id] = `Could not reach the backend: ${answer.networkError}`;
        return;
      }
      if (answer.status !== null && answer.status >= 400) {
        nextErrors[id] = `Reading this brand's targets failed with HTTP ${answer.status}.`;
        return;
      }
      const found = answer.data?.targets;
      nextRows[id] = rowsForPlatforms(Array.isArray(found) ? found : [], parked);
    });
    setCatalogRows((current) => ({ ...current, ...nextRows }));
    setCatalogErrors(nextErrors);
  }, []);

  // Entering the page: read the brands, then their targets. Re-runs when a Brands-page write
  // bumps `brandsRevision` (§T86's second trigger), so a new brand appears here.
  useEffect(() => {
    if (selectedTab !== "catalog") return;
    if (brandSource.status !== "ok") return;
    void loadCatalogTargets(catalogBrands);
    // `catalogBrands` is derived from `brandSource.rows` + `searchTerm`; reading on every
    // keystroke would be 50 requests, so the read is keyed on the page + the catalogue.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTab === "catalog", brandSource.status, brandSource.rows, brandsRevision]);

  const stopCatalogPoll = () => {
    if (catalogPoll.current !== null) {
      window.clearInterval(catalogPoll.current);
      catalogPoll.current = null;
    }
    catalogPollRounds.current = 0;
  };
  useEffect(() => stopCatalogPoll, []);

  /**
   * Keep reading the catalogue until no pull is `running`. Bounded (60 rounds ~ 5 min at
   * 5 s) so a backend that never records an outcome cannot spin the page for ever — the
   * button then keeps its last state, which is honest.
   */
  const startCatalogPoll = () => {
    if (catalogPoll.current !== null) return;
    catalogPollRounds.current = 0;
    catalogPoll.current = window.setInterval(async () => {
      catalogPollRounds.current += 1;
      const answer = await notifierApi.listBrands();
      if (!answer.networkError && Array.isArray(answer.data)) {
        setBrandSource({ status: "ok", rows: answer.data, error: "" });
        const stillRunning = answer.data.some((row) => pullStateOf(row) === "running");
        if (!stillRunning || catalogPollRounds.current > 60) stopCatalogPoll();
      } else if (catalogPollRounds.current > 60) {
        stopCatalogPoll();
      }
    }, 5000);
  };

  /**
   * (b) PULL this brand on THIS platform — `POST /api/brands/{id}/scan?platform=…`.
   *
   * Every answer is rendered as words: 202 is a start (never a finish), 409 `busy` is a
   * refusal (refused, not queued), 409 `skipped` carries the server's sentence naming the
   * platform, and a transport error says so. `done`/`failed` only ever come from the
   * server's `pull_state` afterwards — the §T85 rule, unchanged.
   */
  const pullCatalogRow = async (brandId: number, row: ClassifiedRow) => {
    const blocker = pullBlockerFor(row, true, false);
    if (blocker) {
      setCatalogBanner({ kind: "error", text: blocker });
      return;
    }
    const key = pullKey(brandId, row.platform);
    setCatalogPulls((current) => ({ ...current, [key]: { state: "running", message: "", targets: 1 } }));
    const answer = await notifierApi.scanBrandPlatform(brandId, row.platform);
    if (answer.networkError) {
      setCatalogPulls((current) => ({
        ...current,
        [key]: { state: "failed", message: `Could not reach the backend: ${answer.networkError}`, targets: 0 },
      }));
      return;
    }
    if (answer.status === 202 || answer.status === 200) {
      const targets = Number(answer.data?.target_count ?? 1) || 1;
      setCatalogPulls((current) => ({ ...current, [key]: { state: "running", message: "", targets } }));
      setCatalogBanner({ kind: "ok", text: String(answer.data?.message ?? `Pulling ${row.label}…`) });
      // The outcome is the SERVER's; the poll is what turns `running` into `done`/`failed`.
      startCatalogPoll();
      setBrandsRevision((n) => n + 1);
      return;
    }
    const reason =
      (typeof answer.data?.message === "string" && answer.data.message) ||
      (typeof answer.data?.error === "string" && answer.data.error) ||
      `The pull was refused (HTTP ${answer.status ?? "—"}).`;
    setCatalogPulls((current) => ({ ...current, [key]: { state: "failed", message: reason, targets: 0 } }));
    setCatalogBanner({ kind: "error", text: `${row.label}: ${reason}` });
  };

  /**
   * The one pager state object (§T41). Built once per render and handed to **both**
   * `FeedPager` instances, which is why the two bars can never disagree: there is a
   * single `feedPage`, a single `feedPageSize`, a single `feedLoading`, one
   * `gotoFeedPage()` and one `handleFeedPageSizeChange()`. Changing rows-per-page (or
   * Next, or the window toggle) in either instance runs the same handler and re-renders
   * both. Nothing here is copied into the pager, so no state can drift between the top
   * and bottom bars.
   */
  const feedPagerProps: FeedPagerState = {
    page: feedPage,
    totalPages: feedTotalPages,
    hasNext: feedHasNext,
    loading: feedLoading,
    pageSize: feedPageSize,
    onGotoPage: gotoFeedPage,
    onPageSizeChange: handleFeedPageSizeChange,
    loadedCount: dedupedListings.length,
    windowTotal: feedTotal,
    selectedPlatform,
    loadedPlatformCounts,
    platformTotals: feedPlatformTotals,
    allTime: feedAllTime,
    onToggleAllTime: toggleFeedAllTime,
    // §T59: the age of the retained inventory and the retention ceiling, so the toggle can
    // say why its two modes contain the same rows instead of looking broken. Both are
    // server-reported; `null` means "not answered yet", which suppresses the claim.
    windowAge: feedWindowAge,
    retentionDays,
    // §T71 + §T93: the SAME count the FilterBar receives (`filteredListings.length`, passed
    // below) and the SAME handler (`handleMarkAllSeen`). Both instances therefore render one
    // number and call one function, and that number is exactly the set the handler writes —
    // the rows on this page. It used to be `listings.length - seenIds.length` (the loaded
    // window) while the handler wrote the page: "Mark 100 seen" for a page of 100.
    pageCount: filteredListings.length,
    onMarkAllSeen: handleMarkAllSeen,
    // §T111: the SAME offer for both instances, so the footer's Undo and the FilterBar's Undo
    // always reverse the same press (and disappear at the same moment, on one timer).
    undo: seenUndo,
    onUndoMarkAllSeen: handleUndoMarkAllSeen,
  };

  return (
    <div id="app-root" className="min-h-screen bg-[#0b0c10] text-[#f1f5f9] font-sans antialiased selection:bg-blue-600 selection:text-white">
      {/* Sticky App Header */}
      <header className="border-b border-[#1f2430] bg-[#11141b]/90 backdrop-blur-md">
        <div className="w-full px-2.5 sm:px-4 h-16 sm:h-20 flex items-center justify-between">
          {/* Title block = the way home (§T79), reduced to the tile by §T111.
              The JDF tile, the app name, the "Unified Multi-Platform" badge and the one-line
              blurb used to be plain markup, so from any of the non-feed views the only route
              back to the feed was the burger menu. §T79 made them ONE hit target: a real
              `<button type="button">`, which is focusable and activates on Enter/Space without
              any key handler of its own, and which calls the SAME `goToDestination()` the menu
              entries call — so `selectedTab` moves to `DEFAULT_DESTINATION` and the menu's
              "current" tag follows, because both read that one piece of state.

              **§T111 removed the wordmark, the badge and the blurb**, on the user's words
              *"The title of the page along with the pill count can be removed."* The reading
              taken is the HEADER pill, `Unified Multi-Platform` — not the ScanBanner telemetry
              chips, which the user's next report names separately (*"the pill frame surrounding
              scan/pull listings"*) and which are therefore a different card. The badge is a
              fixed string that says the same thing on every screen of a build whose name is
              already in `index.html`'s `<title>`; it was 160px of header spent restating the
              window title.

              **What stays, and why it had to.** Three things the ask did not cover:
              - `#btn-header-home` — the only route back to the feed from a non-feed view
                (§T51/§T79's contract). It is now the JDF tile, which was already `aria-hidden`
                decoration, so it keeps its size, its hover ring and its focus ring and simply
                becomes the thing you click.
              - the `<h1>` — one heading per page. The removal takes the *visible* wordmark, not
                the page title, so the heading keeps `aria-label="Furugiya Index"` and the outline
                still says what `index.html` says. A page with no `<h1>` would be an accessibility
                regression, and this card does not take one.
              - an `sr-only` span carrying the wordmark *inside* the button, so the control's
                visible content ("JDF") and its accessible name ("Go to the listings feed") are
                not the only two things a text-mode reader can find. The title is still rendered,
                just not painted.
              The `<h1>` wraps the button rather than the other way round: `h1` is where a page
              keeps its one heading, and a button is valid phrasing content inside it, while a
              heading inside a button is not. */}
          <h1 className="m-0 min-w-0" aria-label="Furugiya Index">
            <button
              type="button"
              id="btn-header-home"
              onClick={() => goToDestination(DEFAULT_DESTINATION)}
              aria-label="Go to the listings feed"
              title="Go to the listings feed"
              className="group -m-1 p-1 rounded-xl flex items-center gap-4 text-left bg-transparent cursor-pointer transition-colors hover:bg-[#181e2b] focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/80 focus-visible:ring-offset-2 focus-visible:ring-offset-[#11141b]"
            >
              <span
                aria-hidden="true"
                className="w-11 h-11 shrink-0 rounded-xl bg-gradient-to-br from-slate-800 to-slate-950 border border-slate-700/80 group-hover:border-emerald-500/40 flex items-center justify-center font-serif text-lg font-bold tracking-widest text-slate-100 shadow-md transition-colors"
              >
                JDF
              </span>
              {/* §T111: the wordmark is no longer painted, but it is still the page's name, so
                  it stays in the tree for a reader who searches text (and it is what the `<h1>`'s
                  `aria-label` says). `sr-only`, not `hidden`: `hidden` would take it out of the
                  accessibility tree too, which is the thing this card is preserving. */}
              <span className="sr-only">Furugiya Index</span>
            </button>
          </h1>

          {/* Header actions.
              §T99: the "Track Item URL" button that used to sit here is **gone** —
              it was the only opener of the add-listing dialog, and the user asked
              for that feature to be a page reached from the menu instead. The
              feature is not gone: it is the `track` destination in
              `utils/navigation.ts`, rendered by `TrackItemPage`, and it is the only
              place a listing can be added by URL (there is no modal any more).
              §T51's backend chip stays in Options, which the menu reaches, and the
              status dot stays in the menu footer. §T102 deleted the other half of
              that chip's pair, the Local Venv Setup jump. */}
          <div className="flex items-center gap-2">
            {/* Burger (§T51): the six tabs, one entry each, in a menu. */}
            <button
              type="button"
              id="btn-app-menu"
              onClick={() => setIsMenuOpen(open => !open)}
              aria-haspopup="menu"
              aria-expanded={isMenuOpen}
              aria-controls="app-menu"
              title="Open the menu"
              className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                isMenuOpen
                  ? "bg-[#232b3d] border-slate-500 text-slate-100"
                  : "bg-[#181e2b] hover:bg-[#232b3d] border-[#2b354c] text-slate-200"
              }`}
            >
              <Menu className="w-4 h-4" />
              <span className="hidden sm:inline">Menu</span>
            </button>
          </div>
        </div>
      </header>

      {/* Burger menu (§T51).
          The six tabs used to be a `nav` bar of six buttons, permanently on screen
          for the sake of a choice made once per session. They are a menu now: the
          entries are `DESTINATIONS` from `utils/navigation.ts`, grouped exactly as
          the pink box's controls were separated (views vs system), and each entry
          carries the pre-§T51 `tab-btn-*` id so nothing that reached a tab by id
          broke. `feed` is the menu header's back-link rather than an entry, because
          it is where you already are by default. */}
      {isMenuOpen && (
        <AppMenu
          selected={selectedTab}
          onSelect={goToDestination}
          onClose={() => setIsMenuOpen(false)}
          backendConnected={backendStatus.connected}
          backendChecking={backendStatus.checking}
          notifierUnconfigured={notifierUnconfiguredCount}
          notifierUnconfiguredHint={menuBadgeHint(notifierHealth)}
          // §T113: the currency setting, handed to the menu — the one control for it. The
          // value is the same `currencyTarget` the feed's pair control renders, and the
          // setter is the same `handleSelectCurrencyTarget` the two deleted selects called.
          currencyTarget={currencyTarget}
          onSelectCurrencyTarget={handleSelectCurrencyTarget}
          // §T119: the age of the rate for the currency the dropdown is set to, printed under it.
          // `rateInfo.updatedAt` is what the STORE last said, never a read-time stamp (§T57).
          rateUpdatedAt={rateInfo.updatedAt || null}
          rateAgeSeconds={rateAgeSeconds}
          rateFreshnessClass={rateFreshnessClass}
          onRefreshRate={handleRefreshRate}
          isRefreshingRate={isRefreshingRate}
          rateRefreshMessage={rateRefreshMessage}
        />
      )}

      {/* Where-am-I bar. §T51 replaced a 44px tab bar with this ~36px line, which
          still answers "which view is this?" when the menu is shut — the one thing
          the tabs did that a burger menu cannot do by existing.

          §T111b removed the two numeric PILLS that used to sit at the end of this bar:
          `{filteredListings.length}` beside the feed's label and `{MASTER_CATALOG.length}`
          beside the catalogue's. The user pointed at the first one and said *"the pill
          next to the Unified Listings Feed"* — a `1955` in a `rounded-full bg-blue-500/20`
          capsule that restated, in the chrome, a number the pager already prints twice
          ("Page 1 of N", "Loaded X of Y in window") and the Brand Links page prints again
          per brand. Two consequences worth stating, because BOTH count pills went:
          - the feed's count was `filteredListings.length`, the *client's* filtered rows,
            while the pager's numbers are the *server's* (§T28) — so the chrome carried a
            third, client-side figure that could disagree with both neighbours;
          - the catalogue's count was `MASTER_CATALOG.length`, the **bundled** array, on a
            page whose own summary line states the count from `GET /api/brands` (§T74).
          Neither pill was a fact the page was short of. The pill **frame** around
          scan/pull listings is a different report and a different card. */}
      <div className="border-b border-[#1f2430] bg-[#0e1118]/80 backdrop-blur-md">
        <div
          id="where-am-i"
          className="w-full px-2.5 sm:px-4 py-2 flex items-center gap-2 min-w-0"
        >
          <Menu className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
          <button
            type="button"
            onClick={() => setIsMenuOpen(open => !open)}
            aria-haspopup="menu"
            aria-expanded={isMenuOpen}
            aria-controls="app-menu"
            className="text-xs font-semibold text-slate-200 hover:text-white truncate text-left"
            title="Change view"
          >
            {titleFor(selectedTab)}
          </button>
          {/* §T74's rule, now applied to every view: the page states its own numbers, in
              the sentence that says what they count, and the chrome states none. */}
        </div>
      </div>

      {/* Main Container - Edge-to-edge layout with minimal side padding */}
      <main className="w-full px-1.5 sm:px-3 py-4">
        {/* ========================================================================= */}
        {/* PRIMARY VIEW: UNIFIED LISTINGS FEED (Photo, Price, Link, Date Added)      */}
        {/* ========================================================================= */}
        {selectedTab === "feed" && (
          <div id="unified-feed-view">
            {/* §T95: an enabled channel with no credential is ON and delivering nothing.
                It sits above the scan banner because it is about *what the user is not
                being told*, which outranks how the scan is going. Dismissible for the
                session (`notifierHealthDismissed`, component state) — a reload brings it
                back, because the channel is still on and still silent. The link opens
                Notifier, where the credential is set. */}
            <NotifierHealthBanner
              reading={notifierHealth}
              dismissed={notifierHealthDismissed}
              onDismiss={() => setNotifierHealthDismissed(true)}
              onOpenNotifier={() => goToDestination("notifier")}
            />

            {/* §T126: a price converted at the built-in constant is not a market price, and until
                this banner the feed said so nowhere — the only mention was inside the burger menu.
                The defect was measured, not theorised: with `/api/exchange-rate` answering
                `rate_known: false` a ¥28,000 listing rendered **$185** where the live rate makes it
                **$175**, and in CNY the constant is **~13 % high**.

                Four properties, each a requirement of the card:
                 1. **The state is stated in words**, naming the currency and the reason. The words
                    are `fxFallbackNotice()`'s (`utils/fxRefresh.ts`), pinned by
                    `fxFallbackNotice.test.ts`; this component only places them.
                 2. **It is keyed on `rateKnown` / a recorded error — never on whether today's fetch
                    worked.** A successful sweep makes it disappear; the first sweep that fails must
                    not let a months-old number pass as a market price, and `stale` alone is a
                    *different* sentence that this banner deliberately does not print.
                 3. **Dismissible for the session, back on reload** — component state, never
                    persisted, because the condition is still true (§T95's rule, reused).
                 4. **It sits above the feed** and offers the one action that fixes it: the currency
                    control in the menu. Dismissing is not the fix; changing currency or getting a
                    live rate is.
                `currency` is the currency the PRICES are displayed in, not `currencyTarget`: a
                reader looking at `¥ JPY` prices is reading stored yen and needs no caveat. */}
            <FxRateFallbackBanner
              rate={rateInfo}
              currency={currency}
              dismissed={fxFallbackDismissed}
              onDismiss={() => setFxFallbackDismissed(true)}
              onOpenCurrencyControl={() => {
                setIsMenuOpen(true);
                // The menu's currency group is the control that changes this; opening the menu is
                // as far as this button goes, because the `<select>` is the user's choice to make.
              }}
            />

            {/* Live Scan & Telemetry Banner.
                §T112 moved the noVNC solve surface OUT of here and into Options
                (`selectedTab === "options"`, further down this file). The user's reason:
                *"it's not even in use"* — a modal that is normally absent was occupying
                the top of the most-used view. The banner below keeps the amber "a
                challenge is waiting" strip and the button that opens the panel, so the
                feed still says what is happening and still has a way to act on it.
                The `exchangeRate` prop is gone too: the banner no longer prints the rate
                (it lives beside the currency control in `FilterBar`). */}
            <ScanBanner
              progress={scanProgress}
              onTriggerScan={handleTriggerScan}
              onAckCaptcha={handleAckCaptcha}
              awaitingCaptcha={scanProgress.awaitingCaptcha}
              // §T112: BOTH halves, and the browser probe is why. Navigating alone left
              // the user on Options with the panel still shut (the card's own "Open the
              // live browser" button then needing a second click), and opening alone
              // would set a flag nothing renders while the feed is on screen. Do both:
              // land on the view that mounts the panel, then open it.
              onOpenSolve={() => {
                goToDestination("options");
                setShowSolvePanel(true);
              }}
              captchaPolicy={captchaPolicy}
              onToggleCaptchaPolicy={handleToggleCaptchaPolicy}
              blockedTargets={scanProgress.blockedTargets}
              totalListings={listings.length}
              newCount={newTodayCount}
              priceDropCount={priceDropsCount}
              lastPull={lastPull}
            />

            {/* Filter & Search Bar */}
            <FilterBar
              // §T83: the box is controlled by `searchTerm` and the feed by `searchCommitted` —
              // the debounce state is the only reason the two differ, so `searchBasis`
              // tells FilterBar which one to spell out in the results line.
              searchTerm={searchTerm}
              onSearchChange={handleSearchChange}
              searchBasis={normaliseSearchTerm(searchCommitted) ?? undefined}
              selectedPlatform={selectedPlatform}
              onSelectPlatform={setSelectedPlatform}
              selectedBrand={selectedBrand}
              onSelectBrand={setSelectedBrand}
              // §T86: the brand options are the server's rows (read above, refetched on a view
              // change and after a Brands-page write) — never the compiled `MASTER_CATALOG`.
              brandRows={brandSource.rows}
              brandSource={brandSource}
              selectedCategories={selectedCategories}
              onSelectCategories={setSelectedCategories}
              availableCategories={availableCategories}
              selectedCondition={selectedCondition}
              onSelectCondition={setSelectedCondition}
              availableConditions={availableConditions}
              selectedSize={selectedSize}
              onSelectSize={setSelectedSize}
              availableSizes={availableSizes}
              sortBy={sortBy}
              onSortChange={handleSortChange}
              listedDateCoverage={listedDateCoverage}
              priceDropOnly={priceDropOnly}
              onTogglePriceDrop={() => setPriceDropOnly(p => !p)}
              newOnly={newOnly}
              onToggleNewOnly={() => setNewOnly(p => !p)}
              watchlistOnly={watchlistOnly}
              onToggleWatchlistOnly={() => setWatchlistOnly(p => !p)}
              hideViewed={hideViewed}
              onToggleHideViewed={() => setHideViewed(p => !p)}
              hideNoCondition={hideNoCondition}
              onToggleHideNoCondition={() => setHideNoCondition(p => !p)}
              soldFilter={soldFilter}
              onToggleSoldFilter={toggleSoldFilterPref}
              soldCount={soldCount}
              // §T93 part 2: the Mark-all-seen count IS the rows on this page -- exactly the set
              // `handleMarkAllSeen()` writes -- so the label's number and its words agree with the
              // grid. The 'Hide Seen' chip keeps its own count of the LOADED rows, which is what
              // 'Hide Seen' would hide.
              pageCount={filteredListings.length}
              unseenCount={listings.filter(it => !isSeen(it, seenIds)).length}
              seenCount={seenIds.length}
              onMarkAllAsViewed={handleMarkAllSeen}
              // §T111: the same offer and handler the footer pager got, so both instances
              // render one Undo for one press.
              undo={seenUndo}
              onUndoMarkAllSeen={handleUndoMarkAllSeen}
              currency={currency}
              onToggleCurrency={handleToggleCurrency}
              // §T113: the target is READ here, never written — the one control that writes it
              // is in the burger menu. Passing the setter too would put a second writer back.
              currencyTarget={currencyTarget}
              exchangeRate={exchangeRate}
              rateKnown={rateInfo.rateKnown}
              // §T121: `onRefreshExchangeRate` / `isFetchingRate` are no longer passed — their
              // only consumers were the deleted `#btn-refresh-fx` pill and the spinner inside the
              // toggle. `refreshExchangeRate()` is still called by the mount effect and by
              // `handleSelectCurrencyTarget()`, which is where the re-read belongs.
              //
              // §T126: `rateSource` / `rateStale` / `rateError` used to be passed here and read
              // NOTHING — they outlived §T121's deleted `#fx-rate-freshness` badge, which is why
              // the feed could be pricing in a built-in constant and say so nowhere. They are
              // deleted from `FilterBarProps` and from this call; the reader that was missing is
              // `FxRateFallbackBanner` below, which takes the whole `rateInfo` instead of three
              // facts scraped off it. `rateAgeSeconds` went with them — the card's `grep` counted 8 for
              // three props and this card's own source-level test found the fourth: `App` computes
              // the age for `AppMenu`'s line (`#fx-rate-updated-at`), which re-declares the prop,
              // so passing it to the toolbar too was a second copy with no reader.
              viewMode={viewMode}
              onSelectViewMode={setViewMode}
              gridColumns={gridColumns}
              onGridColumnsChange={handleGridColumnsChange}
              compactColumns={compactColumns}
              onCompactColumnsChange={handleCompactColumnsChange}
              platformTotals={feedPlatformTotals}
              allTotal={feedAllTotal}
              platformScanStates={scanProgress.platforms}
            />

            {/* The pager is ONE component rendered twice (§T41): the same bar sits above and
                below the listings grid, because a 600-row page is taller than any viewport
                and a control that only exists at the top cannot be reached from the bottom
                of the list. Both instances are fed by the single feedPage / feedPageSize /
                feedLoading state below, so they cannot disagree about the page.
                Page 1 at 600 rows is the pre-paging first paint; the size is a *page* size,
                not a cap on reachable listings (§T17, page size + platform scoping §T23). */}
            <FeedPager id="feed-pager" className="mb-4" pager={feedPagerProps} pageSizeSelectId="select-feed-page-size" />

            {/* §T52 introduced this because the pill counted rows the grid dropped. §T70 fixed
                the cause (a spelling-insensitive, umbrella-aware brand filter), so what is left
                is paging: the window holds more rows than this page. The wording says that,
                because claiming otherwise would explain a true number with a false reason. */}
            {unlistedByBrandWindow > 0 && (
              <div
                id="brand-window-gap"
                className="mb-4 px-3 py-2 rounded-xl bg-amber-950/40 border border-amber-600/40 text-xs text-amber-200 flex items-start gap-2"
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  {unlistedByBrandWindow.toLocaleString()} more listing
                  {unlistedByBrandWindow === 1 ? " is" : "s are"} in this{" "}
                  <strong>{selectedBrand}</strong> window but on another page. Every spelling of the
                  brand counts here; use the pager to reach the rest.
                </span>
              </div>
            )}

            {/* Active Filter Indicators if any */}
            {(selectedPlatform !== "all" || selectedBrand !== "all" || selectedCategories.length > 0 || selectedCondition !== "all" || selectedSize !== "all" || priceDropOnly || newOnly || watchlistOnly || hideViewed || hideNoCondition || searchTerm) && (
              <div className="flex items-center gap-2 mb-4 text-xs text-slate-400 flex-wrap">
                <span>Active filters:</span>
                {hideViewed && (
                  <span className="px-2 py-0.5 rounded bg-purple-950/80 border border-purple-500/50 text-purple-200 flex items-center gap-1">
                    {/* §T96: say *where* the flag lives, right where it is being applied. The
                        report was "switching browser/reinstalling lost my viewed flag", and the
                        answer is a sentence a reader can check rather than a silent change. */}
                    <span title={seenPersistenceLine(retentionDays)}>Hiding Seen ({seenIds.length})</span>
                    <button
                      type="button"
                      onClick={() => setHideViewed(false)}
                      className="text-purple-300 hover:text-white ml-0.5"
                    >
                      ×
                    </button>
                  </span>
                )}
                {hideNoCondition && (
                  <span className="px-2 py-0.5 rounded bg-slate-800/80 border border-slate-500/40 text-slate-300 flex items-center gap-1">
                    <span>Hidden: no condition info</span>
                    <button
                      type="button"
                      onClick={() => setHideNoCondition(false)}
                      className="text-slate-300 hover:text-white ml-0.5"
                    >
                      ×
                    </button>
                  </span>
                )}
                {/* §T54: only listed when it is actually narrowing the feed — "sold shown" is
                    the default, so a chip for it would be noise on every visit. */}
                {soldFilter === "hide" && (
                  <span className="px-2 py-0.5 rounded bg-slate-800/80 border border-slate-500/40 text-slate-200 flex items-center gap-1">
                    <span>Hiding Sold ({soldCount})</span>
                    <button
                      type="button"
                      id="btn-clear-sold-filter"
                      onClick={() => setSoldFilter("show")}
                      className="text-slate-200 hover:text-white ml-0.5"
                      aria-label="Show sold listings again"
                    >
                      ×
                    </button>
                  </span>
                )}
                {selectedPlatform !== "all" && (
                  <span className="px-2 py-0.5 rounded bg-[#1b2230] border border-[#2b354c] text-blue-300">
                    Platform: {PLATFORM_CONFIGS[selectedPlatform]?.shortName || selectedPlatform}
                  </span>
                )}
                {selectedBrand !== "all" && (
                  <span className="px-2 py-0.5 rounded bg-[#1b2230] border border-[#2b354c] text-blue-300">
                    Brand: {selectedBrand}
                  </span>
                )}
                {selectedCategories.length > 0 && (
                  <span className="px-2 py-0.5 rounded bg-[#1b2230] border border-[#2b354c] text-blue-300 flex items-center gap-1">
                    <span>Categories: {describeCategorySelection(selectedCategories)}</span>
                    <button
                      type="button"
                      id="btn-clear-category-filter"
                      onClick={() => setSelectedCategories([])}
                      className="text-blue-300 hover:text-white ml-0.5"
                      aria-label="Clear the category filter"
                    >
                      ×
                    </button>
                  </span>
                )}
                {selectedCondition !== "all" && (
                  <span className="px-2 py-0.5 rounded bg-[#1b2230] border border-[#2b354c] text-amber-300 flex items-center gap-1">
                    <span>Condition: {selectedCondition}</span>
                    <button
                      type="button"
                      onClick={() => setSelectedCondition("all")}
                      className="text-amber-300 hover:text-white ml-0.5"
                    >
                      ×
                    </button>
                  </span>
                )}
                {selectedSize !== "all" && (
                  <span className="px-2 py-0.5 rounded bg-[#1b2230] border border-[#2b354c] text-amber-300 flex items-center gap-1">
                    <span>Size: {selectedSize}</span>
                    <button
                      type="button"
                      onClick={() => setSelectedSize("all")}
                      className="text-amber-300 hover:text-white ml-0.5"
                    >
                      ×
                    </button>
                  </span>
                )}
                {priceDropOnly && (
                  <span className="px-2 py-0.5 rounded bg-emerald-950/70 border border-emerald-500/40 text-emerald-300">
                    Price Drops Only
                  </span>
                )}
                {newOnly && (
                  <span className="px-2 py-0.5 rounded bg-blue-950/70 border border-blue-500/40 text-blue-300">
                    New Arrivals (24h)
                  </span>
                )}
                {/* §T82: the chip says WHAT the filter is doing, not just that it is on — and
                    the sentence beside it states the count, the re-check cadence and the
                    removal rule (`watchlistStatusLine()`), because "saved listings are
                    checked regularly" is a promise the user cannot otherwise see. */}
                {watchlistOnly && (
                  <>
                    <span className="px-2 py-0.5 rounded bg-amber-950/70 border border-amber-500/40 text-amber-300">
                      Saved Watchlist ({watchlist.length})
                    </span>
                    {watchlistStatusLine(watchlist.length, watchlistInfo.rescanHours, watchlistInfo.removalMisses) && (
                      <span id="watchlist-status" className="text-slate-400">
                        {watchlistStatusLine(watchlist.length, watchlistInfo.rescanHours, watchlistInfo.removalMisses)}
                      </span>
                    )}
                  </>
                )}
                {searchTerm && (
                  <span className="px-2 py-0.5 rounded bg-[#1b2230] border border-[#2b354c] text-slate-200">
                    Search: &quot;{searchTerm}&quot;
                  </span>
                )}
                <button
                  type="button"
                  id="btn-clear-all-filters"
                  onClick={() => {
                    setSelectedPlatform("all");
                    setSelectedBrand("all");
                    setSelectedCategories([]);
                    setSelectedCondition("all");
                    setSelectedSize("all");
                    setPriceDropOnly(false);
                    setNewOnly(false);
                    setWatchlistOnly(false);
                    setHideViewed(false);
                    setHideNoCondition(true);
                    // §T54: "Reset all" restores the DEFAULT, which is showing sold rows.
                    setSoldFilter(DEFAULT_SOLD_FILTER);
                    // §T83: the search is a server-side filter now, so resetting it means
                    // committing the clear — `setSearchTerm("")` alone would leave the feed
                    // answering a `q` no longer shown in the box.
                    setSearchTerm(clearSearch());
                    commitSearch(clearSearch());
                  }}
                  className="text-blue-400 hover:text-blue-300 underline ml-2 cursor-pointer"
                >
                  Reset all
                </button>
              </div>
            )}

            {/* Empty State */}
            {filteredListings.length === 0 ? (
              <div className="p-12 text-center rounded-2xl bg-[#121622] border border-[#232a3b] my-8">
                <div className="w-12 h-12 rounded-full bg-slate-800/80 flex items-center justify-center mx-auto mb-3 text-slate-400">
                  <Search className="w-6 h-6" />
                </div>
                <h3 className="text-base font-semibold text-slate-200 mb-1">No matching listings found</h3>
                <p className="text-xs text-slate-400 max-w-md mx-auto mb-4">
                  {/* §T82: with the saved filter on, an empty grid means "nothing is saved
                      (yet)" — not "adjust your search". The old client-side predicate made
                      this state indistinguishable from a broken filter, which is exactly how
                      the report read. */}
                  {watchlistOnly && watchlist.length === 0
                    ? watchlistEmptyMessage()
                    : hideViewed && seenIds.length > 0
                    ? `You have hidden ${seenIds.length} seen items. Turn off "Hide Seen" to view them again.`
                    : watchlistOnly
                    ? "None of your saved listings match the other filters. Clear a filter above, or press Saved Watchlist again to leave the saved view."
                    : "Try adjusting your search keyword, platform filter, or clearing the price drop toggle."}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedPlatform("all");
                    setSelectedBrand("all");
                    setSelectedCondition("all");
                    setSelectedSize("all");
                    setSelectedCategories([]);
                    setPriceDropOnly(false);
                    setNewOnly(false);
                    setWatchlistOnly(false);
                    setHideViewed(false);
                    setHideNoCondition(true);
                    setSoldFilter(DEFAULT_SOLD_FILTER);
                    // §T83: clearing the search here must reach the server too.
                    setSearchTerm(clearSearch());
                    commitSearch(clearSearch());
                  }}
                  className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold"
                >
                  Clear All Filters
                </button>
              </div>
            ) : (
              <>
                {/* 1. Compact Mode View (Overlay description on image, no English description, no View/Copy buttons, direct link click, dynamic user-selected columns) */}
                {viewMode === "compact" && (
                  <div 
                    className="grid gap-2.5 sm:gap-3"
                    style={{
                      gridTemplateColumns: `repeat(${effectiveCompactCols}, minmax(0, 1fr))`
                    }}
                  >
                    {filteredListings.map(item => (
                      <ListingCompactCard
                        key={item.id}
                        item={item}
                        currency={currency}
                        exchangeRate={exchangeRate}
                        // §T126: `false` marks each converted price with the fallback glyph;
                        // `undefined`/`true` renders exactly what it always rendered.
                        rateKnown={rateInfo.rateKnown}
                        isSeen={isSeen(item, seenIds)}
                        onToggleSeen={handleToggleSeen}
                        onOpenDetail={(it) => {
                          setSelectedItemForDetail(it);
                          if (!isSeen(it, seenIds)) {
                            handleToggleSeen(it.id);
                          }
                        }}
                      />
                    ))}
                  </div>
                )}

                {/* 2. Visual Grid View (Square image, action buttons, dynamic user-selected columns) */}
                {viewMode === "grid" && (
                  <div 
                    className="grid gap-4 sm:gap-5"
                    style={{
                      gridTemplateColumns: `repeat(${effectiveGridCols}, minmax(0, 1fr))`
                    }}
                  >
                    {filteredListings.map(item => (
                      <ListingCard
                        key={item.id}
                        item={item}
                        currency={currency}
                        exchangeRate={exchangeRate}
                        // §T126: `false` marks each converted price with the fallback glyph;
                        // `undefined`/`true` renders exactly what it always rendered.
                        rateKnown={rateInfo.rateKnown}
                        isWatchlisted={isWatchlisted(item, watchlist)}
                        onToggleWatchlist={handleToggleWatchlist}
                        onOpenDetail={(it) => {
                          setSelectedItemForDetail(it);
                          if (!isSeen(it, seenIds)) {
                            handleToggleSeen(it.id);
                          }
                        }}
                        isSeen={isSeen(item, seenIds)}
                        onToggleSeen={handleToggleSeen}
                      />
                    ))}
                  </div>
                )}

                {/* 3. Dense List View */}
                {viewMode === "list" && (
                  <div className="space-y-2.5">
                    {filteredListings.map(item => (
                      <ListingRow
                        key={item.id}
                        item={item}
                        currency={currency}
                        exchangeRate={exchangeRate}
                        // §T126: `false` marks each converted price with the fallback glyph;
                        // `undefined`/`true` renders exactly what it always rendered.
                        rateKnown={rateInfo.rateKnown}
                        isWatchlisted={isWatchlisted(item, watchlist)}
                        onToggleWatchlist={handleToggleWatchlist}
                        onOpenDetail={(it) => {
                          setSelectedItemForDetail(it);
                          if (!isSeen(it, seenIds)) {
                            handleToggleSeen(it.id);
                          }
                        }}
                        isSeen={isSeen(item, seenIds)}
                        onToggleSeen={handleToggleSeen}
                      />
                    ))}
                  </div>
                )}
              </>
            )}

            {/* §T41: the SAME pager, below the grid. A 600-row page is taller than any
                viewport, so Next used to be reachable only by scrolling back to the top.
                Same `feedPagerProps` object as the top bar — same feedPage, same
                gotoFeedPage(), same disabled logic — so the two cannot disagree. Own DOM
                id (`feed-pager-bottom`) so `#feed-pager` still means the top bar, and no
                `select-feed-page-size` here: ids must be unique, so only the top select
                carries it and this one is reached as `#feed-pager-bottom select`. */}
            <FeedPager id="feed-pager-bottom" className="mt-4" pager={feedPagerProps} />
          </div>
        )}

        {/* ========================================================================= */}
        {/* SECONDARY VIEW: BRAND CATALOG DIRECT LAUNCH                               */}
        {/* ========================================================================= */}
        {selectedTab === "catalog" && (
          <div id={TOP_ANCHOR_ID}>
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-6">
              <div className="relative w-full sm:w-96">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                <input
                  type="text"
                  placeholder="Filter brands (e.g. Yohji, Mihara Yasuhiro, Beautiful People)..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="w-full pl-9 pr-4 py-2 bg-[#141822] border border-[#232938] rounded-md text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:border-blue-500"
                />
              </div>

              <div className="text-xs text-slate-400 max-w-xl">
                Every link is the URL the scanner will fetch, served by the backend. <strong className="text-slate-300">Pull</strong> scans
                this brand on that platform only — one scan at a time, refused not queued.
              </div>
            </div>

            {/* §T115 THE STICKY PILL ROW — one pill per rendered brand, in render order.
                This page is ~51 cards x 6 platform rows, and the filter box above only helps if
                you already know the spelling: it *unmounts* every card it does not match, so you
                cannot browse with it. A pill is a one-click jump and doubles as an index of what
                the catalogue contains, and it costs no new data read — `brandPills` is built from
                `catalogBrands`, the list the cards below are already rendered from.

                Rendered ONLY for a non-empty list (§T115): loading, failed, empty and
                filtered-to-nothing each already have their own sentence just below, and a pill
                row for zero brands would be a second, contradictory answer.

                **The pills WRAP — no scrollbar (§T115b, the owner's call).** The first build kept
                them on ONE line and let the strip scroll, because wrapping had been measured as
                unsafe: at 51 pills it made this bar **206px** tall and a jump landed the 40th
                brand's card at `cardTop 64` under `barBottom 206` — behind the bar. That was a
                real defect, but the cause was the FIXED `scroll-mt-16` (64px) offset, not the
                wrapping: a build-time guess cannot know a run-time height. `CARD_ANCHOR_CLASSES`
                is gone; each card now carries `style={cardScrollOffset}` — a `scroll-margin-top`
                measured from this bar by `pillRowRef` + `ResizeObserver` — so the jump clears the
                bar at every width. Wrapped, every pill is on screen at once instead of ~4 of 51
                behind a drag.

                §T46 is intact: with `flex-wrap` and no `overflow-x-auto`, nothing overflows at all,
                so `documentElement.scrollWidth - innerWidth` is 0 at 375px (probed) and the row's
                own `scrollWidth === clientWidth`.

                Each pill is a real `<button type="button">` (§T79's lesson: Enter and Space then
                work with no key handler), so the row is keyboard reachable with nothing added. */}
            {brandPills.length > 0 && (
              <nav
                id="brand-pill-row"
                ref={pillRowRef}
                aria-label={describePillRow(brandPills.length)}
                className={PILL_ROW_CLASSES}
              >
                {brandPills.map((pill) => (
                  <button
                    key={pill.pillId}
                    type="button"
                    id={pill.pillId}
                    onClick={() => scrollToBrandAnchor(pill.anchorId)}
                    aria-label={pillAccessibleName(pill, brandPills)}
                    title={pill.japaneseName ? `${pill.label} (${pill.japaneseName})` : pill.label}
                    className={PILL_CLASSES}
                  >
                    {pill.label}
                  </button>
                ))}
              </nav>
            )}

            {/* §T100: the list is `GET /api/brands` (§T86's rule), so a brand added on the
                Brands page is here without a reload. Loading, failed and empty are three
                different sentences — a short list is never silent, and a broken read never
                reads as "you have no brands". */}
            {brandSource.status === "loading" && (
              <p className="px-3 py-6 text-center text-xs text-slate-500">Loading the brand catalogue…</p>
            )}
            {brandSource.status === "error" && (
              <div
                id="catalog-list-error"
                role="alert"
                className="px-3 py-2 rounded-lg bg-rose-950/40 border border-rose-600/40 text-xs text-rose-200 flex items-start gap-2"
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{brandSource.error || "The brand catalogue could not be loaded."}</span>
              </div>
            )}
            {brandSource.status === "ok" && catalogBrands.length === 0 && (
              <p className="px-3 py-6 text-center text-xs text-slate-500">
                {searchTerm.trim()
                  ? `No brand matches “${searchTerm}”.`
                  : "The brand catalogue is empty. Add a brand on the Brands page and it appears here."}
              </p>
            )}

            {catalogBanner && (
              <div
                id="catalog-banner"
                role={catalogBanner.kind === "error" ? "alert" : "status"}
                className={`mb-4 px-3 py-2 rounded-lg border text-xs flex items-start gap-2 ${
                  catalogBanner.kind === "error"
                    ? "bg-rose-950/40 border-rose-600/40 text-rose-200"
                    : "bg-emerald-950/40 border-emerald-600/40 text-emerald-200"
                }`}
              >
                <span className="flex-1">{catalogBanner.text}</span>
                <button
                  type="button"
                  onClick={() => setCatalogBanner(null)}
                  className="p-0.5 rounded hover:bg-white/10"
                  aria-label="Dismiss"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* §T100: one card per brand, ONE ROW PER PLATFORM. The old card had exactly two
                hand-built links (Mercari + Rakuten); each row now carries the server's stored
                URL (the string the scan fetches) and a PULL scoped to that platform. */}
            <div className="space-y-4">
              {catalogBrands.map((brand, brandIndex) => {
                const brandId = Number(brand.id);
                const hasId = Number.isFinite(brandId) && brandId > 0;
                // Before the targets land, six `unknown` rows are *absent*, not invented: the
                // card says it is reading. After a failed read, the error is on the card.
                const rows: ClassifiedRow[] | undefined = hasId ? catalogRows[brandId] : undefined;
                const brandError = hasId ? catalogErrors[brandId] : "";
                // §T115: the header's words come from the module, so the pill above and the card
                // header below cannot read differently — the same helper `brandNavEntries()` uses.
                const label = brandDisplayLabel(brand);
                // §T115: the card's anchor is the ONE place `catalog-brand-<id>` is spelled, and
                // it is `null` for a brand with no usable id. That is deliberate: the old
                // positional fallback (`catalog-brand-${brandIndex}`) moved the moment a brand was
                // added above, so a pill — or a saved link — could point at the wrong card. A brand
                // with no stable id gets NO anchor and NO pill, and the card still renders.
                const cardAnchor = brandAnchorId(brand);
                const serverPull = pullStateOf({
                  pull_state: brand.pull_state,
                  pull_message: brand.pull_message,
                });
                return (
                  <div
                    key={cardAnchor ?? `catalog-brand-row-${brandIndex}`}
                    id={cardAnchor ?? undefined}
                    // §T115b: the offset is the BAR's measured height, not a `scroll-mt-*` class.
                    // The pills wrap, so the bar is 206px at 1280px and ~340px at 375px — a fixed
                    // 64px class would land this card's header *under* the bar.
                    style={cardScrollOffset}
                    className="rounded-lg bg-[#141822] border border-[#232938]"
                  >
                    <div className="px-4 py-3 border-b border-[#1f2430] flex flex-wrap items-center gap-x-3 gap-y-1">
                      <h3 className="font-semibold text-base text-slate-100">{label}</h3>
                      {brand.japanese_name && (
                        <span className="text-xs text-slate-400 font-jp">{brand.japanese_name}</span>
                      )}
                      {rows && (
                        <span className="text-[11px] font-mono text-slate-500">{describeRows(rows)}</span>
                      )}
                      {!rows && !brandError && (
                        <span className="text-[11px] text-slate-500 flex items-center gap-1">
                          <Loader2 className="w-3 h-3 animate-spin" /> reading targets…
                        </span>
                      )}
                      {brandError && (
                        <span role="alert" className="text-[11px] text-rose-300">{brandError}</span>
                      )}
                    </div>

                    <ul className="divide-y divide-[#191f2c]">
                      {(rows ?? CATALOG_PLATFORMS.map((platform) => ({
                        platform,
                        label: platformLabel(platform),
                        state: "unknown" as const,
                        url: "",
                        message: "Reading this brand's targets…",
                        pullable: false,
                        refused: true,
                      }))).map((row) => {
                        const key = pullKey(hasId ? brandId : null, row.platform);
                        const local = catalogPulls[key];
                        const state = pullStateFor(hasId ? brandId : null, row.platform, catalogPulls, serverPull);
                        const blocker = pullBlockerFor(row, true, false);
                        const pullLabel = pullLabelFor(state, local, brand, row.platform);
                        const isnullId = !hasId;
                        return (
                          <li
                            key={`${brand.id ?? brandIndex}-${row.platform}`}
                            id={`catalog-row-${brand.id ?? brandIndex}-${row.platform}`}
                            data-platform={row.platform}
                            data-state={row.state}
                            data-pull-state={state}
                            className="px-4 py-2 flex flex-col sm:flex-row sm:items-start gap-2 sm:gap-4"
                          >
                            <span className="sm:w-28 shrink-0 font-mono text-[11px] text-slate-200 flex items-center gap-2">
                              <span
                                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                  row.state === "ready" ? "bg-emerald-500" : row.refused ? "bg-amber-500/70" : "bg-slate-600"
                                }`}
                                aria-hidden="true"
                              />
                              {row.label}
                            </span>
                            <div className="min-w-0 flex-1">
                              {row.url ? (
                                // §T103: the URL and its copy control share one line, so a
                                // derived URL can be copied from the page the same way the
                                // Query Builder let you copy one it had built by hand. The
                                // URL itself is still the SERVER's stored target.
                                <div className="flex items-start gap-2">
                                  <div className="min-w-0 flex-1">
                                    <UrlLink
                                      url={row.url}
                                      id={`catalog-link-${brand.id ?? brandIndex}-${row.platform}`}
                                      className="block font-mono text-[11px] text-blue-300 hover:text-blue-200 break-all underline decoration-blue-800"
                                    />
                                  </div>
                                  <CopyUrlButton
                                    url={row.url}
                                    platform={row.platform}
                                    id={`catalog-copy-${brand.id ?? brandIndex}-${row.platform}`}
                                  />
                                </div>
                              ) : (
                                <p
                                  id={`catalog-nolink-${brand.id ?? brandIndex}-${row.platform}`}
                                  className={`text-[11px] ${row.refused ? "text-amber-200/80" : "text-slate-400"}`}
                                >
                                  {row.message}
                                </p>
                              )}
                              {row.url && row.message && (
                                <p className="text-[10px] text-slate-500 mt-0.5">{row.message}</p>
                              )}
                              {/* §T105: WHEN THIS ROW WAS LAST PULLED. The stamp is the
                                  server's per-platform `MAX(last_scanned_at)`, which
                                  `GET /api/brands` has been computing and discarding all
                                  along; `describeLastPulled()` (the same formatter the
                                  Brands table's `Last pulled` column uses) turns it into
                                  words, so both pages say one sentence for one fact.

                                  Printed ONLY for a `ready` row — an active target on a
                                  platform a pull would visit, which is exactly the row set
                                  the server's map is built from. A `no_target` row prints
                                  its refusal and NO age: "Never pulled" for a platform the
                                  brand does not scan reads as a defect rather than a fact.
                                  A `ready` row whose stamp is missing reads
                                  `Never pulled`, which is the fact it is.

                                  No clock arithmetic here, and no second parser: the stamp
                                  is naive-UTC text and `describeLastPulled()` reads it as
                                  UTC (§T68's rule), so the age is never computed from
                                  `Date.now()` deltas in the page. */}
                              {row.state === "ready" && (
                                <p
                                  id={`catalog-last-pulled-${brand.id ?? brandIndex}-${row.platform}`}
                                  className="text-[10px] text-slate-500 mt-0.5"
                                >
                                  {describeLastPulled(
                                    (brand.last_scanned_by_platform ?? {})[row.platform]
                                  )}
                                </p>
                              )}
                            </div>
                            <div className="sm:w-56 shrink-0 sm:text-right" data-pull-state={state}>
                              <button
                                type="button"
                                id={`btn-catalog-pull-${brand.id ?? brandIndex}-${row.platform}`}
                                onClick={() => void pullCatalogRow(brandId, row)}
                                disabled={Boolean(blocker) || state === "running" || isnullId}
                                title={blocker || `Pull ${label} on ${row.label} now`}
                                aria-label={`Pull ${label} on ${row.label} now`}
                                className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold border disabled:opacity-50 disabled:cursor-not-allowed ${
                                  state === "failed"
                                    ? "bg-rose-950/40 hover:bg-rose-900/60 border-rose-700/40 text-rose-200"
                                    : state === "done"
                                      ? "bg-emerald-950/40 hover:bg-emerald-900/60 border-emerald-700/40 text-emerald-200"
                                      : "bg-blue-950/40 hover:bg-blue-900/60 border-blue-700/40 text-blue-200"
                                }`}
                              >
                                {state === "running" ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : state === "failed" ? (
                                  <AlertTriangle className="w-3 h-3" />
                                ) : state === "done" ? (
                                  <CheckCircle2 className="w-3 h-3" />
                                ) : (
                                  <RefreshCw className="w-3 h-3" />
                                )}
                                {pullLabel.text === "Pull now" ? `Pull ${row.label}` : pullLabel.text}
                              </button>
                              {/* (e) The server's own sentence under every non-idle state —
                                  counts for `done`, the reason for `failed`, the scope for
                                  `running`. Never a bare tick. A refused row says why ON the
                                  row rather than nowhere. */}
                              {(state === "running" || state === "done" || state === "failed") && (
                                <p
                                  id={`catalog-pull-detail-${brand.id ?? brandIndex}-${row.platform}`}
                                  role={state === "failed" ? "alert" : "status"}
                                  className={`text-[10px] mt-0.5 break-words ${state === "failed" ? "text-rose-300" : "text-slate-400"}`}
                                >
                                  {pullLabel.detail || pullLabel.text}
                                </p>
                              )}
                              {state === "idle" && blocker && (
                                <p className="text-[10px] mt-0.5 text-slate-500 break-words">{blocker}</p>
                              )}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                );
              })}
            </div>

            {/* §T115 THE WAY BACK UP — one control, rendered once, appearing only after the user
                has actually scrolled.

                It is ONE control, not two: the source brief offered a leading `Top` pill in the
                sticky row *or* a fixed button, and warned that building both is the
                duplicate-affordance defect §T99/§T102 spent two cards deleting. This is the fixed
                button, for one measured reason — the sticky row is inside the page flow, so it
                scrolls away as soon as the row itself is off screen at the bottom of a 300-row
                list, which is exactly where "back to top" is needed. A leading pill would have to
                be sticky to be useful, and the row already is; the button is one element and does
                not touch the row's layout.

                It is hidden while the burger menu is open: a fixed control competing with the
                menu's `z-40` scrim reads as broken (§T115). `showBackToTop()` decides WHEN, so the
                threshold is asserted in `brandPageNav.test.ts` rather than guessed here. */}
            {brandPageScrolled && !isMenuOpen && (
                <button
                  type="button"
                  id={BACK_TO_TOP_ID}
                  onClick={() => scrollToBrandAnchor(TOP_ANCHOR_ID)}
                  aria-label={BACK_TO_TOP_LABEL}
                  title={BACK_TO_TOP_LABEL}
                  className={BACK_TO_TOP_CLASSES}
                >
                  <ArrowUpRight className="w-3.5 h-3.5 -rotate-45" aria-hidden="true" />
                  <span>Top</span>
                </button>
              )}
          </div>
        )}

        {/* ========================================================================= */}
        {/* TAB 5: NOTIFIER (TASKS.md §T19 — channels, trigger matrix, dispatch log)   */}
        {/* ========================================================================= */}
        {selectedTab === "notifier" && (
          /* §T95: a save bumps `notifierHealthRevision`, so the banner and the badge clear
             the moment the credential is stored — no reload, and no stale warning. */
          <NotifierPanel onSettingsChanged={() => setNotifierHealthRevision((n) => n + 1)} />
        )}

        {/* ========================================================================= */}
        {/* VIEW: BRANDS (§T74) — the catalogue as a table the user owns. The list,   */}
        {/* the add form with the live per-platform URL preview, and a delete that    */}
        {/* states its counts. Editing and per-platform overrides are §T75.           */}
        {/* ========================================================================= */}
        {/* §T86: the page tells the feed's brand dropdown when it has written a brand, so the
                new one is in the menu without an app reload (acceptance c). */}
        {selectedTab === "brands" && <BrandsPage onBrandsChanged={handleBrandsChanged} />}

        {/* ========================================================================= */}
        {/* VIEW: TRACK AN ITEM (§T99) — the add-listing-by-URL form, as a page.      */}
        {/* It was a modal opened by a header button; the user asked for it to be a   */}
        {/* menu destination instead, so the form moved here and the button went.     */}
        {/* The five draft values and the submit handler are still `App.tsx`'s, so    */}
        {/* the behaviour is the dialog's — only the container changed.              */}
        {/* ========================================================================= */}
        {selectedTab === "track" && (
          <TrackItemPage
            draft={{
              url: newCustomUrl,
              title: newCustomTitle,
              platform: newCustomPlatform,
              price: newCustomPrice,
              brand: newCustomBrand,
            }}
            onChange={{
              url: setNewCustomUrl,
              title: setNewCustomTitle,
              platform: setNewCustomPlatform,
              price: setNewCustomPrice,
              brand: setNewCustomBrand,
            }}
            brands={MASTER_CATALOG}
            onSubmit={handleAddCustomListing}
          />
        )}

        {/* ========================================================================= */}
        {/* VIEW: OPTIONS (§T51) — the pink box's diagnostics given their own page.    */}
        {/* Backend status was a header button, on screen and competing with the feed  */}
        {/* for attention, for information a user checks occasionally. It lives here   */}
        {/* now, one menu click away. (§T102 removed its neighbour, the Local Venv     */}
        {/* Setup jump, because the page behind it is gone.)                          */}
        {/* §T99: the third control that used to share that row, "Track Item URL",    */}
        {/* is now its own menu destination (`selectedTab === "track"`, above)        */}
        {/* rather than a header button — see the header's own note.                  */}
        {/* ========================================================================= */}
        {selectedTab === "options" && (
          <div id="options-view" className="space-y-6 max-w-4xl">
            <div className="p-6 rounded-xl bg-[#141824] border border-[#232a3b]">
              <div className="flex items-start gap-3">
                <Settings className="w-5 h-5 text-slate-300 mt-0.5 shrink-0" />
                <div>
                  <h2 className="text-lg font-bold text-slate-100">Options</h2>
                  {/* The red box's copy, kept where it costs nothing: one line,
                      on the page you open deliberately, instead of a banner's
                      height above a feed nobody had scrolled to yet. */}
                  <p className="text-xs text-slate-400 mt-1 max-w-3xl">
                    Real-time feed aggregating Mercari Japan, Rakuten Used, Kindal, Trefac, Vector
                    Park, and Bazzstore into one unified interface.
                  </p>
                </div>
              </div>
            </div>

            {/* §T66: the retention knobs — the only settings in the app that delete data.
                They used to live in `.env` where nobody looks, and a value saved here is
                now resolved at call time, so it takes effect at the next prune without a
                restart. The card says that in words, per field. */}
            <RetentionSettings />

            {/* §T78: how often the daemon sweeps. It used to be a hardcoded 09:00 once a
                day while the feed honestly said "1d ago"; the two dials are the cheap
                sweep and the full resweep, separately, and saving one is live. */}
            <ScanScheduleSettings />

            <div className="p-5 rounded-xl bg-[#141824] border border-[#232a3b] space-y-3">
              <h3 className="text-xs font-bold text-slate-300 uppercase tracking-wider font-mono">
                Backend
              </h3>
              <div className="flex flex-wrap items-center gap-3">
                <div
                  id="btn-options-backend-status"
                  className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-mono border ${
                    backendStatus.connected
                      ? "bg-emerald-950/70 border-emerald-500/50 text-emerald-300"
                      : "bg-[#151924] border-[#252f44] text-slate-400"
                  }`}
                >
                  <span className={`w-2 h-2 rounded-full ${backendStatus.connected ? "bg-emerald-400 animate-pulse" : "bg-slate-500"}`} />
                  <span>{backendStatus.connected ? "Backend: Connected (:8080)" : "Backend: Stand-alone"}</span>
                  {backendStatus.checking && <RefreshCw className="w-3 h-3 animate-spin text-blue-400" />}
                </div>
                <button
                  type="button"
                  id="btn-options-check-backend"
                  onClick={checkBackendConnection}
                  disabled={backendStatus.checking}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#181e2b] hover:bg-[#232b3d] disabled:opacity-50 border border-[#2b354c] text-slate-200 transition-colors"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${backendStatus.checking ? "animate-spin" : ""}`} />
                  Check connection
                </button>
              </div>
              <p className="text-[11px] text-slate-500">
                {backendStatus.message || "No backend status reported yet."}
              </p>
            </div>

            {/* §T113: the **Currency** card that used to sit here is DELETED, on purpose.
                It held `#select-options-currency-target`, a second control for the same
                setting the toolbar's `#select-currency-target` set. That is the duplication
                the owner reported ("the currency is duplicated"), and it had a real
                consequence: whichever of the two you had last touched, the other showed a
                value you were not on. The setting now has ONE control, and it is in the
                burger menu — where he asked for it: "move the currency drop down menu
                directly to the menu (not a new page in the menu)".
                Nothing was stranded by the removal: Options is a page of *system* status
                (backend, retention, schedule, CAPTCHA), and a currency preference was never
                that. Do not re-add a select here — a second control is the defect. */}

            {/* §T112: the CAPTCHA solve surface, moved out of the feed and into Options.
                It used to be mounted at the top of the feed view, which put a modal that
                is normally *absent* over the most-used screen — the user's words were
                "it's not even in use". Here it costs nothing until a challenge exists,
                and a challenge is exactly the moment a person goes looking for it.

                Two things this move had to keep, and the code below is why it does:
                 1. **Reachability from the feed.** `ScanBanner`'s "Solve in this browser
                    (live)" button now calls `goToDestination("options")` instead of just
                    flipping `showSolvePanel` — see the `onOpenSolve` prop on the banner
                    above. A banner that says a challenge is waiting and cannot take you
                    to the panel is the failure this card was told to avoid.
                 2. **Auto-open.** The poll that sets `showSolvePanel` is *not* gated on
                    `selectedTab` (`useEffect` near the persistent status poll: it only
                    fires once per token, via `autoOpenedCaptchaRef`). So when a challenge
                    genuinely arrives the panel appears no matter which view is on screen,
                    exactly as it did before the move. Do NOT "tidy" that effect by adding
                    a `selectedTab === "options"` guard: that would silently stop a pending
                    challenge from surfacing while the user is reading the feed, which is
                    the one moment it matters. */}
            <div className="p-5 rounded-xl bg-[#141824] border border-[#232a3b] space-y-3">
              <div className="flex items-start gap-3">
                <ShieldAlert className="w-5 h-5 text-amber-400 mt-0.5 shrink-0" />
                <div>
                  <h3 className="text-sm font-bold text-slate-100">CAPTCHA solve</h3>
                  <p className="text-xs text-slate-400 mt-1 max-w-3xl">
                    {scanProgress.awaitingCaptcha
                      ? `A challenge is waiting on ${scanProgress.awaitingCaptcha.platform}. Open the live browser, solve it, then click "I'm Done — Resume" so the scan continues on the same session.`
                      : "Nothing to solve right now. This is where a challenge is solved when one appears: the scan's own browser, live. Scans only pause for it when CAPTCHA help is ON (the banner's toggle on the feed)."}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  id="btn-options-solve-captcha"
                  onClick={() => setShowSolvePanel(true)}
                  disabled={!scanProgress.awaitingCaptcha}
                  className={`px-3 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 border transition-colors ${
                    scanProgress.awaitingCaptcha
                      ? "bg-amber-500/20 border-amber-500/60 text-amber-100 hover:bg-amber-500/30"
                      : "bg-[#0c0f17] border-[#2a3348] text-slate-500 cursor-not-allowed"
                  }`}
                >
                  <Unlock className="w-3.5 h-3.5" />
                  {scanProgress.awaitingCaptcha ? "Open the live browser" : "No challenge waiting"}
                </button>
                {scanProgress.awaitingCaptcha && (
                  <button
                    type="button"
                    id="btn-options-resume-captcha"
                    onClick={() => handleAckCaptcha(scanProgress.awaitingCaptcha!.token)}
                    className="px-3 py-2 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-black shadow transition-colors flex items-center gap-2"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    I'm Done — Resume
                  </button>
                )}
              </div>
              {/* The panel itself. It is a fixed, `aria-modal` overlay (`CaptchaPanel`),
                  so where it is *mounted* does not change where it is *drawn* — the move
                  is about the code path and the default view, not the geometry. */}
              {scanProgress.awaitingCaptcha && showSolvePanel && (
                <CaptchaPanel
                  pending={scanProgress.awaitingCaptcha}
                  vncUrl={resolveVncUrl(captchaVncUrl)}
                  display={captchaDisplay}
                  onAck={handleAckCaptcha}
                  onCancel={handleCancelCaptcha}
                  onClose={() => setShowSolvePanel(false)}
                />
              )}
            </div>

            <div className="p-5 rounded-xl bg-[#141824] border border-[#232a3b] space-y-2">
              <h3 className="text-xs font-bold text-slate-300 uppercase tracking-wider font-mono">
                About this build
              </h3>
              {/* The banner's "Live Ingestion" badge, in its natural home: a
                  statement about what this build is, not a status. */}
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-400">
                <span className="px-2 py-0.5 rounded bg-blue-500/10 border border-blue-500/30 text-blue-400">
                  Live Ingestion
                </span>
                <span className="px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/30 text-emerald-400">
                  Unified Multi-Platform
                </span>
                <span>{PLATFORM_CONFIGS ? `${Object.keys(PLATFORM_CONFIGS).length} platforms configured` : ""}</span>
              </div>
            </div>
          </div>
        )}

      </main>

      {/* Item Detail Modal */}
      <ListingDetailModal
        item={selectedItemForDetail}
        currency={currency}
        exchangeRate={exchangeRate}
        // §T126: the modal is where a buyer decides, so the marker matters most here.
        rateKnown={rateInfo.rateKnown}
        isWatchlisted={selectedItemForDetail ? isWatchlisted(selectedItemForDetail, watchlist) : false}
        onToggleWatchlist={handleToggleWatchlist}
        isSeen={selectedItemForDetail ? isSeen(selectedItemForDetail, seenIds) : false}
        onToggleSeen={handleToggleSeen}
        onClose={() => setSelectedItemForDetail(null)}
      />

    </div>
  );
}
