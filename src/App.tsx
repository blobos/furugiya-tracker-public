/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// §T178: `lazy` and `Suspense` are how the four rarely-opened destinations below leave the
// initial bundle. `lazy` is the loader; `Suspense` is the seam that gives the seam a fallback, so
// a deferred page's arrival is a painted panel rather than a blank `<main>`.
import React, { useState, useEffect, useMemo, useRef, useCallback, useLayoutEffect, lazy, Suspense } from "react";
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
import { BRAND_LOCKUP, LOCKUP_HEIGHT_CLASSES } from "./utils/brandLockup";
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
import { FEED_RESULTS_ID, FEED_VIEW_ID, shouldRevealFailedTurn } from "./utils/feedPageTurn";
// §T160: the header is a plain block (§T160 below); feedChrome owns the pager layout and
// Mark-all ids so `feedChrome.test.ts` can pin them without a DOM. §T141 FAB stays removed.
import {
  CHROME_ROW_ATTRIBUTE,
  CHROME_ROW_LATCHES_OFF,
  ChromeRowKey,
  ChromeRowLatches,
  ChromeRowReadings,
  chromeRowFlags,
  chromeRowLatchesEqual,
  emptyChromeRowReadings,
  isChromeRowKey,
  nextWrappedChromeRows,
  PAGER_BAR_CLASSES,
  PAGER_PLATFORM_STRIP_CLASSES,
  showFooterPagerMarkAll,
  showPagerPageSizeSelect,
  showPagerPlatformStrip,
  showTopPagerMarkAll,
} from "./utils/feedChrome";

// §T142: the URL, Back, and the three layers as history entries. Every decision is in this module
// (path <-> destination, whether a change is a navigation, what a pop means, which layer closes
// first), so the whole contract is pinned by `historyNav.test.ts` with no DOM — the §T141/§T115 shape.
import {
  currentPath,
  destinationEntry,
  destinationFromPath,
  layerEntry,
  LayerOpenState,
  pathForDestination,
  popDecision,
  syncHistory,
  topmostLayer,
} from "./utils/historyNav";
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
// §T178: `PLATFORM_CONFIGS` moved to `components/OptionsPage.tsx` with the "About this build"
// card — the only thing that ever counted platforms.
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
//
// §T137: **two names stayed, three went.** `describeWindowCollapse` / `describeWindowDelta` /
// `windowAgeLabel` are no longer called here because nothing prints at rest any more — every
// sentence they produce is now composed *inside* `describeWindowTooltip()`, which is the only
// thing the pager calls, and that composition is what `feedWindowAge.test.ts` pins. Keeping the
// three imports for a call site that no longer exists is how a later card mistakes a removed
// element for a live one (§T134's `PAGER_LOADED_LABEL` argument, one module over).
import { FeedWindowAge, describeWindowTooltip, windowToggleLabel } from "./utils/feedWindowAge";
// T139: the condition chip's words, and the one sentence the pager owes it. The chip states its
// state now (`Showing all rows` / `Detailed only`) instead of naming the action it is not doing, and
// because that filter runs in the BROWSER the page label's tooltip has to say so — otherwise pressing
// it drops rows from the page while `Page 1 of 168` sits still and reads as a broken button.
import { describeClientSideNarrowing } from "./utils/conditionFilter";
// §T138: the feed's two DEFAULTS, moved out of two inline `try { … } catch` initialisers so the
// rule (what a missing key means, what a corrupt one means) is assertable without a DOM. Both
// defaults used to be decided *here*, which is how §T22's `true` shipped with a green suite. The
// two asks — all time by default, and show rows with no condition info by default — are one
// flipped constant and one already-correct value that is now pinned (`feedDefaults.test.ts`).
import {
  DEFAULT_HIDE_NO_CONDITION,
  FEED_ALL_TIME_STORAGE_KEY,
  feedAllTimePreferenceOrDefault,
  feedDaysParam,
  onlyDetailedPreferenceOrDefault,
  writeFeedAllTimePreference,
} from "./utils/feedDefaults";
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
// §T189: the `Sold last` display option - an ORDER by the server, not a hide and not a sort-menu
// entry. Its words, its `fi_` key and the one query flag live in `utils/soldLast.ts`.
import {
  DEFAULT_SOLD_LAST,
  SOLD_LAST_STORAGE_KEY,
  soldLastPreferenceOrDefault,
  soldLastQuery,
  toggleSoldLast,
} from "./utils/soldLast";
import { ListingCard } from "./components/ListingCard";
import { ListingCompactCard } from "./components/ListingCompactCard";
import { ListingRow } from "./components/ListingRow";
import { ListingDetailModal } from "./components/ListingDetailModal";
import { FilterBar } from "./components/FilterBar";
import { ScanBanner, ScanButton } from "./components/ScanBanner";
import { NotifierHealthBanner } from "./components/NotifierHealthBanner";
// §T126: the feed's own sentence about a price that is a built-in fallback, not a market rate.
// §T95's banner is the precedent the card names — same shape, different fact.
import { FxRateFallbackBanner } from "./components/FxRateFallbackBanner";
// §T177: the ONE thing this app says about connectivity — a warning, never offline mode. The
// words are `describeOffline()`'s (`utils/connectivity.ts`), pinned by `connectivity.test.ts`.
import { OfflineBanner } from "./components/OfflineBanner";
import type { ConnectivityState } from "./utils/connectivity";
// §T179: the feed's own sentence about ONE failed request — the `report` half of "a report and one
// manual retry". §T177 says *why* the page is not responding; this says *what* did not load, names
// the endpoint, and offers the one button. The words are `utils/feedError.ts`'s, pinned by
// `feedError.test.ts`; below it defers to §T177 so one failure is never two sentences.
import { FeedErrorStrip } from "./components/FeedErrorStrip";
import type { FeedErrorState } from "./utils/feedError";
// §T183: the saved listings the rescan's removal rule marked gone (`is_active = 0`) are
// **reported** here instead of silently vanishing. The words, the labels and the ids are
// `utils/watchlist.ts`'s (`describeRemovedWatchlist` / `describeRemovedItem`), pinned by
// `watchlist.test.ts`; this component only places them, and it is the only place in the app
// that says a save was removed.
import { WatchlistRemovedBanner } from "./components/WatchlistRemovedBanner";
// §T183 (owner, 2026-12-26): *"a button in burger for purge removed listings from saved"* —
// the manual DELETE for removed saves past their 90-day window. Only `is_active = 0` rows are
// reachable (owner 2026-12-27: *"only for non saved items"*), and it asks first (a dry run).
import { PurgeRemovedWatchlist } from "./components/PurgeRemovedWatchlist";
import { isRemovedWatchlisted, removedWatchlistKeySet, removedWatchlistKeys } from "./utils/watchlist";
import type { WatchlistPayload } from "./utils/watchlist";
import {
  FEED_REQUEST_TIMEOUT_MS,
  INITIAL_FEED_ERROR_STATE,
  classifyFeedFailure,
  clearFeedFailure,
  dismissFeedFailure,
  recordFeedFailure,
} from "./utils/feedError";
import {
  INITIAL_CONNECTIVITY,
  inferRequestOutcome,
  nextConnectivity,
  subscribeConnectivity,
} from "./utils/connectivity";
// §T178: the four destinations a reader rarely opens are DEFERRED — `lazy()` here, one
// `<Suspense>` per page at the mount site, and the fallback's surface copied from the panel every
// one of these pages already draws (`PAGE_PANEL_CLASSES`, `utils/lazyPages.ts`). Measured on
// `main` @ `1c8505c`: one 574,983-byte chunk carrying all six destinations; the split takes
// Brands / Notifier / Options / Track out of it and leaves the feed and Catalog in.
//
// **The feed is NOT lazy, and neither is Catalog.** The feed is the default route (§T51), so
// deferring it would move the wait onto every visit to save it on four rare ones; `catalog` is
// the second menu entry and is built on the same per-platform rows the brand dropdown already
// needs. `LAZY_DESTINATIONS` is the record of that decision and a suite pins the partition.
//
// These are NOT dynamic `import()` calls in a comment-free style for a reason: `lazy()` with a
// static specifier is what lets Vite put each page in its own chunk while `tsc --noEmit` still
// type-checks the module's exports. The named-export shape (`{ default: Page }`) is required
// because every one of these files exports a named component, not a default.
const NotifierPanel = lazy(() =>
  import("./components/NotifierPanel").then((module) => ({ default: module.NotifierPanel }))
);
// §T74: the Brands page — the UI half of the brands split (§T73 is the API).
const BrandsPage = lazy(() =>
  import("./components/BrandsPage").then((module) => ({ default: module.BrandsPage }))
);
const OptionsPage = lazy(() =>
  import("./components/OptionsPage").then((module) => ({ default: module.OptionsPage }))
);
// §T71: "Mark all seen" is one component rendered in the FilterBar AND in the bottom pager
// bar, from one handler and one count — the §T41 shape. Wording and colour live in
// `utils/seenAction.ts`, pinned by `seenAction.test.ts`.
import { MarkAllSeenButton } from "./components/MarkAllSeenButton";

// §T178: `DEFAULT_VNC_URL` and `resolveVncUrl()` moved to `components/OptionsPage.tsx`, with the
// only thing that ever read them. Leaving a copy here would be a second noVNC host-rewrite rule
// that nothing renders — the exact "a rule with no reader" defect §T68/§T112/§T126 each deleted.
import {
  queryLiveExchangeRate,
  // §T123 (b1): the refresh path. It is a SEPARATE export from `queryLiveExchangeRate()` on
  // purpose — a plain read must not be able to acquire `force_refresh` by passing a flag, and the
  // URL for both is built in one place (`utils/fxRefresh.ts`).
  refreshStoredRate,
  getCachedExchangeRate,
  nextCurrencyInCycle,
  readTargetCurrency,
  saveTargetCurrency,
  secondsSince,
  type LiveRateResult,
} from "./utils/exchangeRate";
// §T144: `describeCategorySelection` was imported here for the deleted `Active filters:` row's
// `Categories: …` pill. The set algebra itself is untouched and still owned by this module — the
// panel's checkboxes call `matchesCategoryFilter` below and its own header reads the selection — so
// only the now-unread import left (§T126: an unused import is the same defect as an unread prop).
import { matchesCategoryFilter } from "./utils/productCategories";
// §T113: the menu's currency control renders `TARGET_CURRENCY_OPTIONS` (the base excluded)
// with `CURRENCY_LABELS` / `CURRENCY_SYMBOLS`; `CURRENCY_OPTIONS` is no longer referenced here
// because the base must not be offerable as a target.
import {
  CURRENCY_LABELS,
  CURRENCY_SYMBOLS,
  TARGET_CURRENCY_OPTIONS,
  // §T156: the mobile-chrome currency list, label and select value. When the toolbar is compact,
  // `#btn-toggle-currency` is hidden and the menu's `<select>` has to offer JPY too. All three are
  // pure functions in `currencyPairs.ts`.
  currencySelectLabel,
  currencySelectOptions,
  currencySelectValue,
} from "./utils/currencyPairs";
// §T119: the age sentence printed under the menu's currency dropdown, and the bucket its colour
// comes from — the same helpers `FilterBar`'s badge uses, so the two cannot disagree.
import { describeRateUpdatedAt, rateFreshness } from "./utils/fxFreshness";
import { API_BASE } from "./utils/apiBase";
// §T194: the auth gate's pure half (the three states and the sign-in words), the four auth
// calls, and the ONE 401 wrapper every backend read in this file goes through.
import {
  AUTH_LOADING,
  AUTH_SIGNED_OUT,
  authSignedIn,
  authStateFromMe,
  isUnauthorizedStatus,
  SIGN_IN_LOADING_LABEL,
  SIGN_OUT_EVERYWHERE_ASK,
  SIGN_OUT_EVERYWHERE_CANCEL,
  SIGN_OUT_EVERYWHERE_CANCEL_ID,
  SIGN_OUT_EVERYWHERE_BUTTON_ID,
  SIGN_OUT_EVERYWHERE_CONFIRM,
  SIGN_OUT_EVERYWHERE_CONFIRM_ID,
  SIGN_OUT_EVERYWHERE_LABEL,
  SIGN_OUT_EVERYWHERE_TITLE,
  SIGN_OUT_BUTTON_ID,
  SIGN_OUT_LABEL,
  SIGN_OUT_TITLE,
  type AuthState,
  type AuthUser,
} from "./utils/authSession";
import * as authApi from "./utils/authApi";
import { apiFetchUrl, registerUnauthorizedListener } from "./utils/apiFetch";
import { SignInScreen } from "./components/SignInScreen";
import {
  GRID_COLUMN_MIN,
  GRID_COLUMN_MAX,
  COMPACT_COLUMN_MIN,
  COMPACT_COLUMN_MAX,
  clampColumns,
  defaultColumns,
  readStoredColumns,
  renderedColumns,
} from "./utils/columns";
// §T143: the two numbers a browser decides at first load — the page size (per viewport, with a
// stored value always winning) and the view (compact is the only one below PHONE_MAX_WIDTH). Both
// modules import `PHONE_MAX_WIDTH` from `utils/columns.ts`, so there is one breakpoint, not three.
import {
  defaultPageSize,
  isLegalPageSize,
  pageSizeOptions,
  readStoredPageSize,
} from "./utils/pageSize";
import { effectiveViewMode, isCompactOnlyViewport } from "./utils/compactOnly";
import { flexRowWraps } from "./utils/toolbarLayout";
// §T148: the read-both half of the storage-prefix rename — every read below goes through here so a
// browser the boot migration never reached still serves its preference from the old key.
import { readStorageValue, removeStorageValue } from "./utils/storageMigration";
// §T178: `THEME_OPTIONS` moved to `components/OptionsPage.tsx`; the app still owns the value.
import { ThemeMode, applyTheme, readTheme, saveTheme } from "./utils/theme";
// §T181: the brand list's display language — a three-value preference, read at boot like the
// theme and written by the Options card. Default `bilingual` is today's behaviour.
import {
  BrandLanguage,
  readBrandLanguage,
  writeBrandLanguage,
} from "./utils/brandLanguage";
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
/**
 * §T129: the banner's counted chips. `BANNER_NEW_WINDOW_HOURS` is the single definition of the
 * 24-hour window — the chip, the `New (24h)` filter's request (`?new_hours=`) and its client-side
 * defence all read it, so the three cannot drift into two slightly different windows.
 */
import { BANNER_NEW_WINDOW_HOURS, BannerEvidence, filterCounts } from "./utils/bannerStats";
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
  // §T144: `watchlistStatusLine` was imported for the deleted `Active filters:` row's
  // `Saved Watchlist (n)` pill and its one sentence. The watchlist itself, `?watchlist=true`, the
  // star and the empty-state sentence are untouched; only the unread import left.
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
  // §T144: `seenPersistenceLine` was read by exactly ONE element — the `Hiding Seen (n)` pill's
  // `title`, inside the `Active filters:` row this card deletes (`§T96` put it there). The helper
  // itself is **kept** in `seenState.ts` with its six checks, because it states a rule the product
  // still obeys (the flag is on the server; retention removes it) and §T146 is the card that will
  // give it a reader in the panel. Deleting it here would lose a pinned sentence with no owner.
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
  // §T157: the compact phone pager label (`1/168`); the full sentence stays on the tooltip.
  compactPagerLabel,
  // §T135: the three count requests, one per number the feed prints — so the pager's denominator
  // and the banner's chip can no longer be answered by the same response.
  feedCountRequests,
  normaliseSearchTerm,
  reconcileSearchRows,
  searchDebounceMs,
  searchPageAfter,
  searchPagerLabel,
  searchQueryParams,
  searchWindowCount,
} from "./utils/feedSearch";
// §T134: the pager's loaded-in-view counter. `in window` was the code's own name for a set the
// reader was never told about, so the words live in a pure module beside the sort scope's —
// `feedLabels.test.ts` pins them, and the numbers they sit between are untouched.
//
// §T137: **one import survived, two went.** `PAGER_LOADED_LABEL` / `PAGER_COUNT_SCOPE_LABEL` are
// deleted rather than left exported-and-unused, because a dead export is how a later card mistakes
// a removed thing for a live one. `pagerCountTitle` is still here — it is now the `title` on
// `Page N of M`, and it carries both numbers the counter used to print.
import { pagerCountTitle } from "./utils/feedLabels";
import {
  AppDestination,
  DEFAULT_DESTINATION,
  destinationFor,
  destinationsInGroup,
  MENU_GROUPS,
  selectedMenuEntry,
  titleFor,
} from "./utils/navigation";
// §T178: the loading seam's data half — which destinations are deferred (`LAZY_DESTINATIONS`,
// `EAGER_DESTINATIONS`), the fallback's id and the panel surface it is drawn on. Kept in a module
// rather than inline so `lazyPages.test.ts` can pin the partition and the surface without a DOM.
import { PAGE_FALLBACK_ID, PAGE_PANEL_CLASSES } from "./utils/lazyPages";
// §T99: the add-listing-by-URL form is a page now (`selectedTab === "track"`), and its
// body lives in one component so the page and the dialog it replaced cannot drift.
// §T178: it is DEFERRED — see the `lazy()` group above for why, and the mount site for the
// Suspense seam. The props it takes (the five draft values and the submit handler) are still
// `App.tsx`'s, so the page's behaviour is byte-for-byte the dialog's; only its CODE moved.
const TrackItemPage = lazy(() =>
  import("./components/TrackItemPage").then((module) => ({ default: module.TrackItemPage }))
);
// §T178: the four lazy destinations' ONE fallback. The surface and the id are module constants
// (`utils/lazyPages.ts`) so a suite can assert this is the same panel a real card draws, and not
// a spinner invented for one screen. It says which page is coming — a bare box would leave the
// reader wondering whether the navigation worked — and it is `role="status"` so a screen reader
// announces the wait rather than skipping the gap.
const PageFallback: React.FC<{ label: string }> = ({ label }) => (
  <div id={PAGE_FALLBACK_ID} role="status" className={PAGE_PANEL_CLASSES}>
    <h3 className="text-xs font-bold text-slate-300 uppercase tracking-wider font-mono">{label}</h3>
    <p className="text-xs text-slate-400 mt-1">Loading…</p>
  </div>
);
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
  // §T178: `ShieldAlert`, `Unlock`, `Sun`, `Moon` and `Contrast` moved to
  // `components/OptionsPage.tsx` with the only card that drew them — an icon import
  // with no call site is the same defect as an unread prop (§T112/§T126).
} from "lucide-react";

/**
 * Rows per page of the unified feed (TASKS.md §T17, selector added in §T23, per-viewport default
 * and the smaller sizes in §T143).
 *
 * The list and the default now live in `utils/pageSize.ts`, because §T143 gave the default a
 * viewport to depend on and a default inside this file cannot be asserted (§T138/§T140):
 *
 * - `FEED_PAGE_SIZES` is `[100, 200, 400, 600, 1200, 2000]` (§T151 restored the pair §T143's
 *   reading dropped) — the owner's *"allow option for less listings 100, 200, 400"*, with 600 kept
 *   because it is the pre-paging first paint and every existing browser's stored value;
 * - `defaultPageSize(viewportWidth)` is **200 below `PHONE_MAX_WIDTH`, 600 at and above it** — the
 *   same breakpoint §T140 uses for the column density, imported from `utils/columns.ts`;
 * - `readStoredPageSize(key, viewportWidth)` keeps §T46's guarantee: **a stored value always
 *   wins**, at any width. Only a missing or unusable value reaches the default.
 *
 * Every option is a *page* size, not a cap on how many listings the feed can reach: the pager walks
 * the whole retained window either way. §T151: 2,000 (`MAX_FEED_LIMIT`) is offered again on desktop
 * (below `PHONE_MAX_WIDTH` the phone keeps §T143's short list) and is still legal everywhere, so a
 * browser that stored it keeps it.
 */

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
const LISTINGS_CACHE_KEY = "fi_unified_listings_v2";
const LEGACY_LISTINGS_CACHE_KEY = "fi_unified_listings";

/**
 * Marketplace platforms, mirroring `utils/dedupe.ts` (kept local because §T22 is an
 * App.tsx change). Mercari/Rakuten search cards carry no condition -- only the
 * per-target detail enrichment fills it -- so a missing condition there means "not
 * exposed", not "not detailed".
 */
const MARKETPLACE_PLATFORMS: PlatformType[] = ["mercari", "rakuten"];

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
    return toFeedSortKey(readStorageValue(localStorage, "fi_sort_by"));
  } catch {
    return null;
  }
};

/**
 * The viewport width the feed decides its **first** density from (§T140).
 *
 * One line, named, because the property that matters is *when* it is read: once, inside a
 * `useState` initialiser, so the number is decided at first load and a later resize cannot
 * re-lay-out a choice the user made. A bare `window.innerWidth` in the initialiser would be
 * the same behaviour and an untestable one — the suite can at least see that both
 * fallbacks go through `defaultColumns(…, currentViewportWidth())` and neither spells a
 * literal. `1200` is the desktop fallback `windowWidth` below already used, for a
 * server-rendered or `window`-less first pass; it reads as a desktop, which is the
 * conservative direction (a desktop given 3 compact columns would look broken, never
 * unreadable).
 */
const currentViewportWidth = (): number =>
  typeof window === "undefined" ? 1200 : window.innerWidth;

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
  /**
   * The §T23 rows-per-page handler (`handleFeedPageSizeChange`), shared by both desktop
   * pager selects and the phone's `Display` sheet select in `FilterBar`.
   */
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
   * §T139: whether the toolbar's condition chip is on.
   *
   * The pager needs it because that is the one filter in the feed applied **in the browser**: the
   * rows are dropped from `filteredListings`, not from the server's answer, so `windowTotal` (and
   * therefore `Page N of M`) does not move when it is pressed. Measured at 100,578 retained rows,
   * one press took page 1 from 600 to 574 cards with `Page 1 of 168` unchanged — a still counter in
   * response to a control that visibly removed rows reads as a broken button (§T59's lesson).
   *
   * Read through `describeClientSideNarrowing()` into the page label's existing `title`, never
   * printed at rest.
   */
  hideNoCondition: boolean;
  /**
   * §T71: the "Mark all seen" control, carried by this object for the same reason the page
   * number is — the pager frames are where it renders. §T157 removed the toolbar copy; the
   * follow-up correction places it in the UPPER pager's pill frame, to the right of the
   * per-platform listings (desktop; the bottom pager keeps its own copy at the footer's right
   * edge).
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
   * §T111: the live Undo offer, or `null`. Carried on this object so the pager renders the
   * transient control from `App`'s own state.
   */
  undo: SeenUndoOffer | null;
  onUndoMarkAllSeen: () => void;
}

interface FeedPagerProps {
  /** DOM id of the bar itself: `feed-pager` (top) / `feed-pager-bottom` (§T41). */
  id: string;
  pager: FeedPagerState;
  // §T161: no page-size select id any more. The rows-per-page select left `FeedPager`
  // entirely (it is ONE render in `FilterBar`, `#select-feed-page-size`), so neither bar
  // threads an id for it and neither renders a `<select>`.
  /**
   * §T151/§T161: the LIVE viewport width. The rows-per-page options moved to `FilterBar`
   * (§T161, `pageSizeOptions(pageSize, pageSizeViewportWidth)` there); this prop now only
   * sizes the per-platform strip decision below, which reads the same live width.
   */
  pageSizeViewportWidth: number;
  /**
   * §T153: the one phone boundary, as `App` already computed it (`compactOnly` =
   * `isCompactOnlyViewport(windowWidth)`, `< PHONE_MAX_WIDTH`). Below it the per-platform
   * strip is not rendered (the owner's *"the green stuff can be hidden in mobile view"*).
   * Threaded as a prop rather than re-derived here, for the same reason
   * `pageSizeViewportWidth` is: one rule, one reader, no second breakpoint to drift.
   */
  compactOnly: boolean;
  /**
   * §T172: the `display` row's own compact flag. The rows-per-page select is one of the
   * controls that row owns, so it travels with that row and no other — a wrap in the platform
   * row cannot move it.
   */
  pageSizeInSheet: boolean;
  /** Margin for where this instance sits: `mb-4` above the grid, `mt-4` below it. */
  className: string;
}

/**
 * The feed pager bar — page X of N, loaded-vs-available per platform, prev/next, and
 * the 30-day / all-time window toggle (TASKS.md §T17 paging, §T23 page size + platform
 * scoping).
 *
 * §T161: **no rows-per-page select in either bar.** The owner asked for it in the display
 * drop-down (*"Move # of items per page from footer to display drop-down"*) because
 * §T157 had put it in the phone footer INSTEAD of the footer Mark-all, to keep the bar one
 * row. Moving it out frees both bars' right edge for Mark-all at every width, and the one
 * remaining control lives in `FilterBar` (§T156 hoist pattern), still writing through the
 * same `handleFeedPageSizeChange`.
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
function FeedPager({ id, pager, pageSizeViewportWidth, compactOnly, pageSizeInSheet, className }: FeedPagerProps) {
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
    hideNoCondition,
    pageCount,
    onMarkAllSeen,
    undo,
    onUndoMarkAllSeen,
  } = pager;

  // §T59: worded once, here, from the API's own numbers. §T137 moved the whole group into the
  // toggle's tooltip, so this component computes nothing about the window any more — the three
  // sentences (`describeWindowCollapse`, `describeWindowDelta`, the age) are composed inside
  // `describeWindowTooltip()` and nowhere prints at rest. That is deliberate: a local variable
  // that only fed a deleted element is how the next reader concludes the element still exists.

  const showPlatformStrip =
    id === "feed-pager" && showPagerPlatformStrip(pageSizeViewportWidth, compactOnly);

  return (
    <div
      id={id}
      className={`${PAGER_BAR_CLASSES} ${className} px-3 py-2 rounded-xl bg-[#0f1622]/80 border border-slate-800 text-xs text-slate-300`}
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
        <span
          className="font-mono px-1"
          id={`${id}-page`}
          /* §T137: the ONE tooltip on this row. §T134 put both numbers on screen
             (`Loaded 598 of 51,403 in this view`); the owner, 2026-12-11, called the row's volume
             the problem and said *"maybe tooltip for page u of w for the latter"* — so the visible
             label is `Page N of M` (the number you navigate with) and both halves of the fraction,
             what each counts and why they differ, moved onto it. Nothing was deleted: `loadedCount`
             and `windowTotal` are both still here, in this sentence. */
          title={pagerCountTitle(
            loadedCount,
            windowTotal,
            searchPagerLabel({ total: windowTotal, pageSize }, page + 1),
            /* §T139: the condition chip is the ONE filter in this toolbar that runs in the browser,
               so pressing it removes rows from this page while `Page N of M` (correctly) does not
               move. This clause is that admission, appended to the tooltip that already carries both
               numbers — no new element on the row (§T137 emptied it), and no change to the count
               itself (a server-side version of the predicate is a larger, separate card). */
            describeClientSideNarrowing(hideNoCondition, windowTotal)
          )}
        >
          {/* §T83: `of N` is the denominator of the CURRENT result set. With a search applied
              that is the number of matches, so a narrow search reads `Page 1 of 1` — the
              user's "putting it into 1 page". The wording (and the zero-match and
              unanswered cases) is pinned in `utils/feedSearch.test.ts`.

              §T157: on a phone the visible label is the compact `x/y` (`1/168`) — the owner:
              *"in mobile call it x/y instead of page x of y."* Desktop keeps `Page 1 of 168`.
              The `title` above still gets `searchPagerLabel(...)` at BOTH widths, so the full
              sentence stays one hover / long-press away. */}
          {compactOnly
            ? compactPagerLabel({ total: windowTotal, pageSize }, page + 1)
            : searchPagerLabel({ total: windowTotal, pageSize }, page + 1)}
        </span>
        <button
          type="button"
          onClick={() => onGotoPage(page + 1)}
          disabled={!hasNext || loading}
          className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed border border-slate-700 font-medium"
        >
          Next ›
        </button>
      </div>

      <span className="text-slate-500">|</span>

      {showPagerPageSizeSelect(pageSizeInSheet) && (
        <select
          id={id === "feed-pager" ? "select-feed-page-size" : undefined}
          aria-label="Rows per page"
          value={pageSize}
          onChange={(e) => onPageSizeChange(Number(e.target.value))}
          disabled={loading}
          title="Rows per page. Every size still walks the whole retained window. A phone starts at 200 rows and a desktop at 600; 2,000 is still the API's largest page."
          className="px-1.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 disabled:opacity-40 border border-slate-700 font-mono text-xs text-slate-200 cursor-pointer focus:outline-none focus:border-blue-500"
        >
          {pageSizeOptions(pageSize, pageSizeViewportWidth).map((size) => (
            <option key={size} value={size}>
              {size.toLocaleString()} / page
            </option>
          ))}
        </select>
      )}

      {/* §T137: the `Loaded 598 of 51,403 in this view` counter is GONE from this row and its
          whole sentence now lives on `Page N of M`'s `title` above (see the §T137 note there).
          The owner, 2026-12-11: *"there's too many stats on the page that aren't important …
          loaded x of y in this view … maybe tooltip for page u of w for the latter"*. Both
          numbers are still rendered — as a sentence, on the control they are about — and
          `pagerCountTitle()` is what composes it, so there is one place they can come from.

          §T28's per-platform chips stay: they are the only place the "the pill is not the
          broken number" claim lives, and the owner did not name them. */}

      {/* §T153 (ask 1): **the strip is phone-hidden, desktop-kept.** The owner, 2026-12-14:
          *"the green stuff can be hidden in mobile view"*. The guard is the one `compactOnly`
          seam (§T143) threaded in as a prop — never a bare CSS class, so the threshold has one
          definition. **This is a recorded information loss, not a cleanup:** the strip is the
          ONLY surface where §T28's loaded-of-available claim is made (§T99 deleted the
          banner's copy of it), so below `PHONE_MAX_WIDTH` the phone no longer makes it; at and
          above it the strip and each chip's `title` are byte-identical. Measured (§T153 probe):
          375 px strip 12 spans → 0, each pager 160 px → 78 px; 1280 px unchanged.

          §T155: **the strip is now TOP-BAR-ONLY.** The owner, 2026-12-14: *"hide these stats
          at the footer, taking up too much space"*. The guard is the id check
          (`id === "feed-pager"`) rather than a second `isFooter` flag, because the id is
          already the one thing that distinguishes the two instances (§T41) — the same
          argument `FooterSeenSlot` makes below. At desktop width a reader therefore loses
          the per-platform breakdown at the *bottom* of the page; it survives at the top and
          in the condensed line's `title` in the bottom bar, so §T28's loaded-of-available
          claim still has a visible home. Measured on a 6-platform stub (§T155 probe):
          bottom bar 78 px → 44 px at 1280 px; the top bar is unchanged. */}
      {showPlatformStrip && (
      <div className={PAGER_PLATFORM_STRIP_CLASSES}>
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
                /* §T127: `mercari 412/36601` is a number a reader compares — 12px, the card's
                   "12px where the element is a number a user compares" rule. */
                className="px-1.5 py-0.5 rounded bg-slate-800/70 border border-slate-700 font-mono text-[12px] text-slate-400"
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
      )}

      {/* §T59, re-cut by §T137: **one control, one tooltip, no sentences at rest.**
          §T59 was right that the toggle must not look broken when its two modes contain the same
          rows — but it answered that by printing three things beside the button: `Data: 42 days`,
          `same rows — All 52,223 rows are from the last 13 days…`, and (when the modes differed)
          `48,138 rows are older than 30 days — "All time" shows them.` The owner, 2026-12-11:
          *"there's too many stats on the page that aren't important … data: 42 days … (add to
          tooltip of all time/30days toggle)"*.

          So every one of those sentences moved **into this button's `title`**
          (`describeWindowTooltip()`, which composes the age, the collapse reason and the delta —
          mutually exclusive by construction), and the button's *face* says the state it is in:
          `Showing all time` / `Showing last 30 days` (`windowToggleLabel()`). The action — what a
          press will do — is the tooltip's first clause, because a toggle labelled with its action
          lies about one of its two states.

          **Nothing became unreachable:** the age, the collapse reason and the delta are all still
          one hover away, on the one control that can change the answer. */}

      {/* §T155 (ask 2): **the bottom bar's ONE condensed line.** It prints the SAME
          `loadedCount` / `windowTotal` pair the chips and the Page label read — never
          re-derived, never a sum — and its `title` carries the per-platform breakdown the
          chips used to show at the bottom, in the chips' own sentences, so nothing became
          unreachable. Bottom-bar-only by the same id check; the top bar keeps the chips. */}
      {!compactOnly && id === "feed-pager-bottom" && (
        <span
          className="font-mono text-[12px] text-slate-400"
          title={Array.from(new Set([...Object.keys(loadedPlatformCounts), ...Object.keys(platformTotals)]))
            .sort((a, b) => Number(platformTotals[b] ?? 0) - Number(platformTotals[a] ?? 0))
            .map((platform) => {
              const loaded = loadedPlatformCounts[platform];
              const available = platformTotals[platform];
              return loaded === undefined
                ? `nothing loaded on this page; ${available ?? "?"} ${platform} rows in the window`
                : `${loaded} of ${available ?? "?"} ${platform} rows loaded`;
            })
            .join("; ")}
        >
          {`${loadedCount} of ${windowTotal ?? "?"} rows this page`}
        </span>
      )}
      <span className="ml-auto flex flex-nowrap items-center gap-x-2">
        {/* §T157 follow-up: the UPPER pager's right edge carries Mark-all at BOTH widths (the
            owner: *"the mark all restore needs to be on mobile version too"*), to the right of
            the per-platform listings on desktop. */}
        <TopSeenSlot barId={id} pager={pager} />
        {/* §T71/§T155/§T161: the BOTTOM pager's right-edge copy
            (`btn-mark-all-seen-footer`), at EVERY width since §T161 — the owner: *"put mark
            as seen in footer (so have one on top (current) and on at footer.)"*. The select
            that §T157 kept here instead has left the pager (see the component doc above), so
            the bar stays one row with Mark-all at its right edge. */}
        <FooterSeenSlot barId={id} pager={pager} compactOnly={compactOnly} />
        {/* §T153 (ask 2): the all-time toggle is GONE from the pager. It lived here as
            `#${id}-window-toggle` — two controls, one per pager instance, each derived from
            the pager's own id — and the owner asked for it up beside the other state chips:
            *"move showing all time up to the other stuff like showing all rows, sold shown
            etc."* It now renders ONCE in `FilterBar`'s chip row as `#btn-window-toggle`
            (same label, same tooltip, same handler, same boolean), at both widths. The
            tooltip's sentences (§T59/§T137) are untouched — only the control moved. */}
      </span>
      {loading && <span className="text-slate-500 animate-pulse">loading…</span>}
    </div>
  );
}

/**
 * §T157 follow-up: the UPPER pager's Mark-all copy — rightmost item of the top pill frame,
 * right of the per-platform listings on desktop, and the phone's copy too (the owner:
 * *"the mark all restore needs to be on mobile version too"*). The historical
 * `btn-mark-all-seen` id returns here.
 */
function TopSeenSlot({ barId, pager }: { barId: string; pager: FeedPagerState }) {
  if (!showTopPagerMarkAll(barId)) return null;
  return (
    <MarkAllSeenButton
      id="btn-mark-all-seen"
      pageCount={pager.pageCount}
      onMarkAllSeen={pager.onMarkAllSeen}
      undo={pager.undo}
      onUndo={pager.onUndoMarkAllSeen}
    />
  );
}

/**
 * Where the §T155 copy of "Mark all seen" sits: inside the pager bar when the pager is the
 * **bottom** one (`#feed-pager-bottom`), at every width since §T161
 * (`showFooterPagerMarkAll`). The id keeps `btn-mark-all-seen-footer`; the top copy uses
 * the historical `btn-mark-all-seen`.
 */
function FooterSeenSlot({
  barId,
  pager,
  compactOnly,
}: {
  barId: string;
  pager: FeedPagerState;
  compactOnly: boolean;
}) {
  if (!showFooterPagerMarkAll(barId, compactOnly)) return null;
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
  /**
   * §T156: the currency the feed is VIEWING in. When the `display` row is compact the menu's
   * select IS the display currency (JPY included), so it needs both values: the view (`currency`)
   * and the stored target.
   */
  currency: Currency;
  onSelectCurrencyTarget: (target: Currency) => void;
  /**
   * §T172: the `display` row's own compact flag — the row whose currency control this menu takes
   * over when it is compact. It is NOT a bar-wide mode: a wrap in the platform row leaves both the
   * toolbar's currency button and this menu's desktop wording exactly as they are.
   */
  chromeDisplayCompact: boolean;
  /**
   * §T123: the age in seconds, as the **server** computed it (`age_seconds`), so the menu and the
   * API report one number. Preferred over parsing `rateUpdatedAt` — see
   * `describeRateUpdatedAt()`'s note: the backend's naive-UTC stamp is read as local time by
   * `Date.parse()`, which is how the two views disagreed by the browser's UTC offset.
   */
  rateAgeSeconds: number | null;
  /**
   * §T119: when the rate for `currencyTarget` was fetched, so the age can be printed **under the
   * dropdown that chose it**. The owner: *"Can we move the last refreshed under the currency drop
   * down"* — the age already exists in `FilterBar`'s badge, but answering "which rate, and how old
   * is it" should not need a look in two different corners of the screen.
   *
   * `null` is a real state, not missing data: the backend serves `updated_at: null` for a currency
   * it has never fetched, and the label says so rather than stamping "now" (§T57's whole rule).
   */
  rateUpdatedAt: string | null;
  /** The §T57 age colour, so the new label and the toolbar badge cannot disagree about urgency. */
  rateFreshnessClass: string;
  /**
   * §T123 (b1): the refresh control, beside the age it refreshes.
   *
   * §T121 removed the toolbar's copy (`#btn-refresh-fx`) on the owner's instruction — *"if last
   * refresh in burger, then no need pill next to active currency/yen swap/toggle"* — and named
   * this card as the replacement, so the control belongs HERE, next to `#fx-rate-updated-at`,
   * not in the toolbar. The handler sends `force_refresh=true`; a plain read never does.
   */
  onRefreshRate: () => void;
  /** True while the one refresh request is in flight, so the button cannot be double-pressed. */
  isRefreshingRate: boolean;
  /** What the last attempt did, in one sentence. `''` before the first press. */
  rateRefreshMessage: string;
  /**
   * §T162 added this row for phones; **§T173 makes it the menu's row at every width**, and the
   * header's copy is deleted, so this is the app's ONE Scan trigger (see `ScanButton`).
   */
  scanButton?: React.ReactNode;
  /**
   * §T183 (owner, 2026-12-26): *"a button in burger for purge removed listings from saved"*.
   * Rendered as its own `role="group"` row, the way `scanButton` is — a named set inside
   * `role="menu"`, never a bare button beside the destinations.
   */
  purgeRemoved?: React.ReactNode;
  /**
   * §T194: the two sign-outs, in the menu footer beside the backend status.
   *
   *  - `onSignOut`           → `POST /api/auth/logout`, this device only;
   *  - `onSignOutEverywhere` → `POST /api/auth/logout-all`, every device. A **destructive** action,
   *    so the menu asks first: pressing the item swaps in a confirm strip that names what will
   *    happen (`SIGN_OUT_EVERYWHERE_ASK`) and only its confirm button calls the prop.
   *
   * Both close the menu on success; the gate then swaps the whole feed for the sign-in screen.
   */
  onSignOut: () => void;
  onSignOutEverywhere: () => void;
  /** The signed-in account's name, so the footer can say WHO is signed in (§T33's words rule). */
  signedInAs?: string;
}

/**
 * The "current" pill on the menu entry for the view that is already showing.
 *
 * §T127: the word \"current\" says which destination you are on, so it is functional text —
 * raised from 10px to 11px. The pill's own colours (`blue-300` on `blue-500/20`) were never
 * a contrast failure.
 */
const CurrentTag: React.FC = () => (
  <span className="mt-0.5 shrink-0 text-[11px] font-mono px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-300">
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
  currency,
  onSelectCurrencyTarget,
  chromeDisplayCompact,
  rateUpdatedAt,
  rateAgeSeconds,
  rateFreshnessClass,
  onRefreshRate,
  isRefreshingRate,
  rateRefreshMessage,
  scanButton,
  purgeRemoved,
  onSignOut,
  onSignOutEverywhere,
  signedInAs,
}) => {
  /**
   * §T194: "Sign out everywhere" is **destructive** — it ends every session for this account on
   * every device. So it asks: the first press only reveals the confirm strip (`SIGN_OUT_EVERYWHERE_ASK`),
   * and only that strip's confirm button calls `onSignOutEverywhere()`. The plain "Sign out" (this
   * device only) needs no confirm — it is reversible by signing in again.
   */
  const [confirmingEverywhere, setConfirmingEverywhere] = useState(false);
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
        className="fixed z-50 top-16 sm:top-20 right-1 sm:right-3 w-[min(22rem,calc(100vw-0.5rem))] max-h-[calc(100dvh-5rem)] overflow-y-auto rounded-xl border border-[#262f44] bg-[#11141d] shadow-2xl shadow-black/50 p-2"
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

        {/* §173 — the ONE Scan trigger, at BOTH widths. §T162 gated this row with
            `chromeDisplayCompact`, which put Scan in the menu on phones and left a second copy in
            the header on desktop; the owner unified them: *"lets unify the scan listings in
            desktop mode and mobile. have it in the burger menu."* So the gate is gone and the
            header copy is gone with it — one mount, one id, one behaviour, and the accepted cost
            is that scanning is now two clicks on desktop (open the menu, press Scan) where it was
            one. `role="group"` + `aria-label` keep it a named set inside `role="menu"` (§T113's
            rule for the currency block below), and the age line inside `ScanButton` is part of
            the button's accessible description. */}
        {scanButton && (
          <div role="group" aria-label="Scan" className="px-2 py-1.5">
            {scanButton}
          </div>
        )}
        {/* §T183: the saved-list cleanup. It deletes ONLY removed saves past their retention
            window (`is_active = 0`), never an active save, and it asks first. */}
        {purgeRemoved && (
          <div role="group" aria-label="Saved listings" className="px-2 py-1.5">
            {purgeRemoved}
          </div>
        )}
        <div className="my-1.5 h-px bg-[#1f2638]" />

        {MENU_GROUPS.map((section) => {
          const entries = destinationsInGroup(section.group);
          if (entries.length === 0) return null;
          return (
            <div key={section.group} className="mb-1">
              {/* §T127: the group heading NAMES the rows below it (the menu's only structure).
                  It is a letterspaced micro-label, which the rule keeps in scope, so 11px —
                  and `slate-400`, because it is content, not an inactive state. */}
              <div className="px-3 pt-1.5 pb-1 text-[11px] uppercase tracking-wider font-mono text-slate-400">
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
                        /* §T127: a COUNT of broken notification channels — a number a reader compares to
                          zero, and the only signal that "notifications are on but nothing will
                          arrive" without opening the panel. 12px. */
                        className="mt-0.5 shrink-0 text-[12px] font-mono px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-200 border border-amber-500/50"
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
            /* §T127: names the control below it — 11px (letterspaced micro-label, in scope),
              `slate-400` (content, not an inactive state). */
            className="flex items-center gap-1.5 px-2 pb-1 text-[11px] uppercase tracking-wider font-mono text-slate-400"
          >
            <DollarSign className="w-3 h-3" aria-hidden="true" />
            {/* §T156: in mobile chrome the words are `Select currency` — the owner: *"don't call it
                convert jpy, just select currency and add jpy to the list"*. Desktop keeps §T113's
                `Convert JPY to`, because there the select really is a conversion target. */}
            {currencySelectLabel(chromeDisplayCompact)}
          </label>
          <select
            id="select-menu-currency-target"
            value={currencySelectValue(chromeDisplayCompact, currency, currencyTarget)}
            onChange={(e) => onSelectCurrencyTarget(e.target.value as Currency)}
            /* §T156: both sentences are the desktop's, kept word for word; while the `display` row
               is compact the control is the display currency, so the title says that instead of
               naming a toolbar button that is not rendered there. */
            title={
              chromeDisplayCompact
                ? "Currency the feed's prices are shown in. JPY shows the stored yen unconverted; any other currency converts at the stored rate."
                : "Currency the toolbar's ¥ JPY button converts into. JPY is what prices are stored in, so it stays the base. The same value the ¥/currency button switches between."
            }
            aria-label={
              chromeDisplayCompact
                ? "Currency the feed's prices are shown in"
                : "Currency to convert Japanese Yen prices into"
            }
            className="w-full bg-[#1c2231] border border-[#283247] text-slate-200 text-xs font-mono rounded-lg px-2 py-1.5 focus:outline-none focus:border-blue-500 focus-visible:ring-2 focus-visible:ring-emerald-400/60 cursor-pointer"
          >
            {/* §T156: `JPY` joins the list in mobile chrome (see `currencySelectOptions`). */}
            {currencySelectOptions(chromeDisplayCompact).map((code) => (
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
            /* §T127: the rate's AGE — the one number §T119 exists to put here. 11px, NOT 12: its
              own colour already carries the freshness rule (`rateFreshnessClass`), and §T127 is a
              legibility fix, not a re-statement of §T119's type choices. */
            className={`px-2 pt-1 text-[11px] font-mono ${rateFreshnessClass}`}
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
              /* §T127: "Refresh rate" is a button label — functional text, so 11px minimum. */
              className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-mono border border-[#283247] text-slate-300 hover:text-slate-100 hover:bg-[#1b2130] focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60 disabled:opacity-50 disabled:cursor-not-allowed"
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
                className="text-[11px] font-mono text-slate-400 truncate"
                title={rateRefreshMessage}
              >
                {rateRefreshMessage}
              </span>
            )}
          </div>
        </div>

        {/* §T194 — the sign-out group. The owner's ask: *"There is an existing AppMenu with a
            currency block and a status footer. Add Sign out there"*. It sits BELOW the currency
            group (a setting, §T113) and ABOVE the backend status line, inside `role="menu"`.

            Two entries, because the server has two routes and they are different promises:
              - **Sign out** (`POST /api/auth/logout`) drops THIS session — reversible, no confirm;
              - **Sign out everywhere** (`POST /api/auth/logout-all`) is DESTRUCTIVE — every device
                for this account loses its session — so the first press only reveals a confirm
                strip that says exactly that, and only its confirm button calls the route.
            The `signedInAs` line names WHO is signed in (§T33: state it in words, not colour). */}
        <div
          className="mt-1 pt-2 border-t border-[#1f2638] px-1 pb-1"
          role="group"
          aria-label="Account"
        >
          {signedInAs && (
            <p className="px-2 pb-1 text-[11px] font-mono text-slate-400 truncate">
              Signed in as <span className="text-slate-200">{signedInAs}</span>
            </p>
          )}
          <button
            type="button"
            id={SIGN_OUT_BUTTON_ID}
            onClick={onSignOut}
            title={SIGN_OUT_TITLE}
            className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-left text-slate-200 hover:bg-[#1b2130] transition-colors"
          >
            <span className="flex-1 min-w-0 block text-sm font-semibold truncate">
              {SIGN_OUT_LABEL}
            </span>
          </button>
          {!confirmingEverywhere ? (
            <button
              type="button"
              id={SIGN_OUT_EVERYWHERE_BUTTON_ID}
              onClick={() => setConfirmingEverywhere(true)}
              title={SIGN_OUT_EVERYWHERE_TITLE}
              className="w-full flex items-start gap-2.5 px-3 py-2.5 rounded-lg text-left text-rose-200 hover:bg-[#1b2130] transition-colors"
            >
              <span className="flex-1 min-w-0">
                <span className="block text-sm font-semibold truncate">
                  {SIGN_OUT_EVERYWHERE_LABEL}
                </span>
                <span className="block text-[11px] text-slate-500 truncate">
                  Every device — asks first
                </span>
              </span>
            </button>
          ) : (
            <div id="sign-out-everywhere-confirm" className="px-2 pt-1">
              <p className="text-[11px] text-rose-200">{SIGN_OUT_EVERYWHERE_ASK}</p>
              <div className="mt-2 flex items-center gap-1.5">
                <button
                  type="button"
                  id={SIGN_OUT_EVERYWHERE_CONFIRM_ID}
                  onClick={onSignOutEverywhere}
                  className="flex-1 rounded-lg bg-rose-600 px-2 py-1.5 text-[11px] font-semibold text-white hover:bg-rose-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60"
                >
                  {SIGN_OUT_EVERYWHERE_CONFIRM}
                </button>
                <button
                  type="button"
                  id={SIGN_OUT_EVERYWHERE_CANCEL_ID}
                  onClick={() => setConfirmingEverywhere(false)}
                  className="flex-1 rounded-lg border border-[#283247] px-2 py-1.5 text-[11px] font-semibold text-slate-200 hover:bg-[#1b2130] focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60"
                >
                  {SIGN_OUT_EVERYWHERE_CANCEL}
                </button>
              </div>
            </div>
          )}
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

const feedChromeRoots = (): HTMLElement[] => {
  const roots: HTMLElement[] = [];
  const header = document.querySelector<HTMLElement>("header");
  if (header) roots.push(header);

  const feedView = document.getElementById("unified-feed-view");
  if (feedView) {
    for (const child of Array.from(feedView.children)) {
      if (child.id === FEED_RESULTS_ID) break;
      if (child instanceof HTMLElement) roots.push(child);
    }
  }

  return roots;
};

const feedChromeRows = (): HTMLElement[] =>
  feedChromeRoots().flatMap(root => [root, ...Array.from(root.querySelectorAll<HTMLElement>("*"))]).filter(row => {
    if (row.getClientRects().length === 0) return false;
    const style = window.getComputedStyle(row);
    return (
      (style.display === "flex" || style.display === "inline-flex") &&
      (style.flexDirection === "row" || style.flexDirection === "row-reverse") &&
      style.flexWrap !== "nowrap"
    );
  });

/**
 * §T172: one measurement pass over the chrome, **per row**.
 *
 * The roots are the header and every child of `#unified-feed-view` above `#feed-results` — the
 * same set §T163/§T167 scanned. What changed is the question asked of a candidate: a flex row is
 * a measured row only if it carries `data-chrome-row="<key>"`, and its answer is recorded under
 * that KEY. A node with no key is not measured at all, which is exactly why the compact
 * replacements carry none: while a row is drawn compact there is nothing under its key that could
 * report a wrap, so its latch holds until the window is wider than where it engaged.
 *
 * A node that IS keyed is measured whether it is wrapped or not — "this row did not wrap" is a
 * reading too (it is how a row stays released), so the key is recorded with `wraps: false` when
 * the row is on one line, and the row is read again on the next pass.
 *
 * `window.innerWidth` is read ONCE, in `measureChromeRows`, for the whole pass, so every row's
 * reading is recorded against the same width — §T167's rule, now applied per row.
 */
const chromeRowElements = (): { row: HTMLElement; key: ChromeRowKey }[] => {
  const found: { row: HTMLElement; key: ChromeRowKey }[] = [];
  for (const root of feedChromeRoots()) {
    const candidates = [root, ...Array.from(root.querySelectorAll<HTMLElement>("*"))];
    for (const row of candidates) {
      const key = row.getAttribute(CHROME_ROW_ATTRIBUTE);
      if (isChromeRowKey(key)) found.push({ row, key });
    }
  }
  return found;
};

/** Does this flex row sit on more than one line? The same test §T167 used, per row. */
const chromeRowWraps = (row: HTMLElement): boolean => {
  if (row.getClientRects().length === 0) return false;
  const items = Array.from(row.children)
    .filter((child): child is HTMLElement => {
      if (!(child instanceof HTMLElement) || child.getClientRects().length === 0) return false;
      const { position } = window.getComputedStyle(child);
      return position !== "absolute" && position !== "fixed";
    })
    .map((child) => {
      const { top, bottom } = child.getBoundingClientRect();
      return { top, bottom };
    });
  return flexRowWraps(items);
};

/**
 * §T172: read every keyed row once, at ONE live width. A key whose row is not on screen is not
 * re-read (the recorded width on its latch carries the release), so a row that is unmounted —
 * because it is currently compact, or because the `Display` sheet it moved into is closed —
 * cannot report anything and therefore cannot flap.
 */
const readChromeRows = (width: number): ChromeRowReadings => {
  const readings = emptyChromeRowReadings(width);
  for (const { row, key } of chromeRowElements()) {
    readings[key] = { wraps: chromeRowWraps(row), width };
  }
  return readings;
};

export default function App() {
  // §T194 — the auth gate. This is the app's ONLY entry point (main.tsx mounts `<App />`), and
  // its job is the owner's step-3 requirement: *"On mount call GET /api/auth/me. Three states:
  // loading / signed-out / signed-in. While loading, do not flash the feed (a 401 must not look
  // like an empty feed)."*
  //
  // Three things, and nothing else:
  //  1. the boot read — `GET /api/auth/me`, classified by `authStateFromMe()` (401 → signed-out);
  //  2. the **one** 401 listener — `registerUnauthorizedListener()` from `utils/apiFetch.ts`, the
  //     single place every request notices a 401. A mid-session 401 (cookie expired or revoked)
  //     flips the state to signed-out, which unmounts the feed and renders `<SignInScreen>`; no
  //     helper has to know what a 401 means, because it happens here once;
  //  3. the render decision — loading / sign-in / the feed. **`FeedApp` is rendered ONLY when the
  //     state is signed-in**, so its 40-odd effects (the feed sync, the 2.5 s scan poll, the seen
  //     and watchlist reads) cannot fire against a 401 and paint an empty feed: the component
  //     that makes those calls is not mounted until there is a session.
  const [auth, setAuth] = useState<AuthState>(AUTH_LOADING);

  // The boot read. One request, once per mount. 401 is the deterministic "not signed in".
  useEffect(() => {
    let cancelled = false;
    void authApi.getMe().then((answer) => {
      if (cancelled) return;
      setAuth(authStateFromMe(answer.status, answer.data));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // The ONE reaction to a 401 from anywhere: *"a 401 mid-session (cookie expired/revoked) must
  // send the user back to the sign-in screen rather than silently showing stale data."*
  useEffect(
    () =>
      registerUnauthorizedListener(() => {
        setAuth(AUTH_SIGNED_OUT);
      }),
    []
  );

  // The sign-out handlers. `logout()` drops THIS session; `logoutAll()` drops every device's
  // (the destructive one — `AppMenu` asks before calling it, see the confirm strip there).
  // Either way the gate flips to signed-out and the feed unmounts with its state.
  const handleSignOut = useCallback(async () => {
    await authApi.logout();
    setAuth(AUTH_SIGNED_OUT);
  }, []);
  const handleSignOutEverywhere = useCallback(async () => {
    await authApi.logoutAll();
    setAuth(AUTH_SIGNED_OUT);
  }, []);

  if (auth.phase === "loading") {
    // Not the feed and not the sign-in screen: the answer is not in yet. §T178's panel surface
    // (`role=status`, `aria-live`) so the wait is announced, not a blank page.
    return (
      <div
        id="auth-loading"
        role="status"
        aria-live="polite"
        className="min-h-screen bg-[#0b0c10] text-[#f1f5f9] font-sans antialiased flex items-center justify-center"
      >
        <p className="text-xs text-slate-400">{SIGN_IN_LOADING_LABEL}</p>
      </div>
    );
  }

  if (auth.phase === "signed-out") {
    return (
      <SignInScreen
        onSignedIn={(user: AuthUser) => setAuth(authSignedIn(user))}
      />
    );
  }

  // signed-in: the feed app mounts with a session, and unmounts the moment a 401 says otherwise.
  return (
    <FeedApp
      user={auth.user}
      onSignOut={handleSignOut}
      onSignOutEverywhere={handleSignOutEverywhere}
    />
  );
}

/** The props the gate hands the feed app (§T194): who is signed in, and the two sign-outs. */
interface FeedAppProps {
  user: AuthUser | null;
  onSignOut: () => void;
  onSignOutEverywhere: () => void;
}

function FeedApp({ user, onSignOut, onSignOutEverywhere }: FeedAppProps) {
  // Navigation - DEFAULT TO UNIFIED FEED (§T51)
  //
  // The union lives in `utils/navigation.ts` (`AppDestination`) together with the
  // list of destinations the burger menu renders, so a view cannot be declared
  // without also getting a menu entry. §T19's "notifier" and §T51's "options"
  // joined here; `navigation.test.ts` asserts that every panel below has a row
  // there and every row has a panel.
  // §T142: the view is ALSO in the URL, and this is where the two are reconciled.
  //
  // `selectedTab` is still the one piece of routing state (`navigation.test.ts` pins the type), but
  // its initial value now comes from the address bar through `destinationFromPath()`, so a reload
  // or a bookmark lands where it was rather than always on the feed. `currentPath()` is the module's
  // one reader of `window`, guarded, and `destinationFromPath("/")` is `DEFAULT_DESTINATION` — the
  // default is unchanged for a clean URL, which is why this is an initialiser and not a new default.
  const [selectedTab, setSelectedTab] = useState<AppDestination>(() =>
    destinationFromPath(currentPath())
  );

  // The burger menu's open/closed state (§T51). Local UI state, not persisted:
  // a reload should land on the same view with the menu closed, like any menu.
  //
  // §T142: it is also a *history layer* — opening it pushes an entry and closing it pops one, so
  // Back closes the menu instead of leaving the app. The write lives in ONE effect (search for
  // `syncHistory`), never in the handlers, because a `history.back()` in a close handler plus a
  // `popstate` close is the classic double-pop loop.
  const [isMenuOpen, setIsMenuOpen] = useState(false);

  // Modal State — declared HERE, above the navigation effect, because that effect reads it as one
  // of the three history layers. §T142 moved the three-line declaration up; the comment and the
  // Escape handler stayed exactly where they were, so the modal's own behaviour is unchanged.
  const [selectedItemForDetail, setSelectedItemForDetail] = useState<ListingItem | null>(null);

  // §T142: the toolbar's filter sheet, lifted out of `FilterBar`.
  //
  // It used to be `FilterBar`'s own `useState`, which made it invisible to this component — and a
  // layer `App` cannot see is a layer Back cannot close. The value is still ONE boolean for ONE
  // panel: `FilterBar` receives it as a prop and calls back with its next value, so the trigger,
  // the click-outside handler and Escape still close the same thing they always did.
  const [filtersOpen, setFiltersOpen] = useState(false);

  const [theme, setTheme] = useState<ThemeMode>(() =>
    readTheme(typeof window !== "undefined" ? window.localStorage : undefined)
  );

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const handleSelectTheme = useCallback((next: ThemeMode) => {
    setTheme(next);
    saveTheme(next, typeof window !== "undefined" ? window.localStorage : undefined);
    applyTheme(next);
  }, []);

  /**
   * §T181: the brand list's display language. Read once at boot beside the theme (so a reload
   * keeps the choice) and lifted here for the same reason the theme is: the Options card is a
   * lazy-loaded page (§T178) and this app owns the value, so a change there reaches the feed
   * without any reload. Stored under `fi_brand_language`.
   */
  const [brandLanguage, setBrandLanguage] = useState<BrandLanguage>(() =>
    readBrandLanguage(typeof window !== "undefined" ? window.localStorage : undefined)
  );

  const handleSelectBrandLanguage = useCallback((next: BrandLanguage) => {
    setBrandLanguage(next);
    writeBrandLanguage(next, typeof window !== "undefined" ? window.localStorage : undefined);
  }, []);

  // Choosing a destination always closes the menu, so there is no state in which
  // a click on "Options" leaves the panel floating over the page it replaced.
  const goToDestination = (destination: AppDestination) => {
    setSelectedTab(destination);
    setIsMenuOpen(false);
  };

  /**
   * §T142 — **the app's whole History integration, in one effect and one pure decision.**
   *
   * Before this, `grep -rn 'pushState\|popstate\|replaceState' src/` was **0 hits**: six
   * destinations in React state, an address bar that said `/` on every view, a reload that always
   * landed on the feed, and a phone's Back button that left the app rather than closing the listing
   * on screen. What follows is the smallest wiring that fixes the cause without becoming a router:
   *
   *   - **every decision is `utils/historyNav.ts`'s.** `syncHistory()` compares *the entry on top of
   *     the stack* with *what is on screen* and answers push / replace / back / nothing;
   *     `popDecision()` says what a Back press means; `pathForDestination()` and
   *     `destinationFromPath()` own the URL's shape. This effect only performs the answer, which is
   *     why `historyNav.test.ts` can pin the whole contract with no DOM.
   *   - **one write site.** `writeHistory()` below is the ONLY caller of `pushState`,
   *     `replaceState` and `back()` in `src/`. Escape and the close buttons keep setting plain
   *     React state; a close handler that called `history.back()` itself would double-pop against
   *     the `popstate` it causes — the loop the card names — and the suite asserts no handler does.
   *   - **the sync is state-driven, not change-driven, and that is the second version.** The first
   *     one wrote one entry per difference between two commits and looked correct; the browser probe
   *     caught it inside one run (a close that changed no React state left the "a pop is coming"
   *     flag set, the NEXT navigation was swallowed as if it had arrived by pop, and the Back after
   *     it walked off the app). Comparing the stack with the screen is idempotent: run twice it
   *     changes nothing, run late it still converges, and there is no flag to leak.
   *
   * `afterPopRef` is the ONE piece of carried state, and it suppresses exactly one answer (`back`).
   * A `popstate` has already moved the cursor; asking it to move again is the double-pop.
   */
  const afterPopRef = useRef(false);
  /** The layers as they are on screen, read by a `popstate` that fires between two commits. */
  const openLayersRef = useRef<LayerOpenState>({});

  useEffect(() => {
    const openNow: LayerOpenState = {
      detail: Boolean(selectedItemForDetail),
      menu: isMenuOpen,
      filters: filtersOpen,
    };
    openLayersRef.current = openNow;

    const decision = syncHistory({
      entryState: window.history.state,
      path: currentPath(),
      destination: selectedTab,
      open: openNow,
      afterPop: afterPopRef.current,
    });
    // The flag means "the stack moved a moment ago", so it is spent by the first commit that reads
    // it, whichever action that commit takes. Leaving it set is how the swallowed-navigation bug
    // above happened.
    afterPopRef.current = false;

    // **The one place the history is written from.** `syncHistory()` returns the entry and the URL
    // it wants (so both are pinned by the suite with no DOM); this performs it.
    if (decision.action === "back") {
      history.back();
    } else if (decision.action === "push" || decision.action === "replace") {
      if (decision.action === "push") history.pushState(decision.entry, "", decision.url ?? "/");
      else history.replaceState(decision.entry, "", decision.url ?? "/");
    }

    const onPopState = (event: PopStateEvent) => {
      const decision = popDecision({
        entryState: event.state,
        path: currentPath(),
        open: openLayersRef.current,
      });

      // The URL is read for the destination -- React state has not caught up with the press yet, and
      // taking it from state would navigate to the view we are leaving. Going through
      // `goToDestination()` (rather than `setSelectedTab()`) keeps the menu tag and the header title
      // following for free, which is §T51/§T79's whole contract.
      if (decision.closeLayer === "detail") setSelectedItemForDetail(null);
      if (decision.closeLayer === "menu") setIsMenuOpen(false);
      if (decision.closeLayer === "filters") setFiltersOpen(false);
      if (decision.destination !== selectedTab) goToDestination(decision.destination);

      // The cursor has already moved: the commit this causes must not ask it to move again.
      afterPopRef.current = true;
    };

    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [selectedTab, isMenuOpen, selectedItemForDetail, filtersOpen]);

  // §T157 follow-up: §T141's floating menu FAB and its `feedScrollY` listener are removed. The
  // feed header is a plain block (§T160), so `#btn-app-menu` scrolls away; no scroll listener needed.

  // Listings State (§T22): seeded from the versioned cache for an unreachable backend,
  // otherwise replaced wholesale by whatever the backend answers -- including an empty
  // page, which is how a purge reaches an already-open tab.
  const [listings, setListings] = useState<ListingItem[]>(() => {
    try {
      // The unversioned key predates the invalidation rule and may hold rows a purge
      // has since deleted; drop it instead of trusting it.
      removeStorageValue(localStorage, LEGACY_LISTINGS_CACHE_KEY);
      const saved = readStorageValue(localStorage, LISTINGS_CACHE_KEY);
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
  //  - the list was `localStorage['fi_watchlist']`, an array of **row ids** (`be-12`, as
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
    /** §T183: how long a removed save is kept before it can be purged (90 days). */
    removedRetentionDays: number | null;
    /** §T183: how many removed saves the burger menu's purge would delete right now. */
    purgeable: number | null;
  }>({ rescanHours: null, removalMisses: null, removedRetentionDays: null, purgeable: null });
  /**
   * §T183: the last `GET /api/watchlist` answer as the server sent it, kept because the removed
   * saves (`removed`, `counts.removed`) are the one fact the flat `watchlist` key list cannot
   * carry. `null` until a successful read — never an assumed empty list (§T22).
   */
  const [watchlistPayload, setWatchlistPayload] = useState<WatchlistPayload | null>(null);
  /**
   * §T183: the keys of the saves the rescan marked removed, as one list the four card surfaces
   * can ask about (`isRemovedWatchlisted()`). Derived from the payload rather than held twice, so
   * the banner and the card overlay can never disagree about which items are gone.
   */
  const removedWatchlistKeysMemo = useMemo(
    () => removedWatchlistKeySet(watchlistPayload),
    [watchlistPayload]
  );
  /** §T183: a re-save / forget write is in flight, so the banner's two buttons are disabled. */
  const [watchlistRemovedBusy, setWatchlistRemovedBusy] = useState(false);
  /** §T183: the burger menu's purge row — a request is in flight. */
  const [purgeBusy, setPurgeBusy] = useState(false);
  /** §T183: the dry run has answered, so the confirmation sentence is on screen. */
  const [purgeConfirming, setPurgeConfirming] = useState(false);
  /** §T183: what the last purge did, in one sentence. `''` before the first one. */
  const [purgeOutcome, setPurgeOutcome] = useState("");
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
  /**
   * §T143: the starting page size is **the viewport's**, read once.
   *
   * `readStoredPageSize()` returns a stored value first and only falls back to
   * `defaultPageSize(currentViewportWidth())` — 200 rows on a phone, 600 on a desktop — so this is
   * a default and never a clamp (§T46): a phone that stored `1200` still asks for 1,200 rows.
   * `currentViewportWidth()` is the §T140 helper, read here and nowhere else in this initialiser,
   * and `useState(() => …)` runs once, so rotating the phone or resizing the window cannot
   * re-default a choice the user made.
   */
  const [feedPageSize, setFeedPageSize] = useState<number>(() =>
    readStoredPageSize("fi_feed_page_size", currentViewportWidth())
  );
  const [feedTotal, setFeedTotal] = useState<number | null>(null);
  /**
   * §T129: the banner's two counted chips, as the SERVER reports them over the whole filtered
   * window — `null` until `/api/listings/count` answers, and `null` (never 0) on a backend that
   * does not send them, so the chip goes blank instead of printing a page count.
   *
   * `feedNewLast24h` is that route's `new` under `?new_hours=24`: first seen in the last 24
   * hours, which is the same predicate the `New (24h)` filter applies to `/api/listings`.
   * `feedPriceDrops` is the route's `total` under `?price_drop=true`: the same predicate the
   * `Price Drops` filter applies. Neither is computed from `listings` — that was the defect
   * (`listings.length` printed under the word "Indexed"; `dedupedListings.filter(...)` printed
   * as "New Today" and "Price Drops", both page-scoped).
   */
  const [feedNewLast24h, setFeedNewLast24h] = useState<number | null>(null);
  const [feedPriceDrops, setFeedPriceDrops] = useState<number | null>(null);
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
  /**
   * §T138: **all time by default** — the owner's *"show all time by default"* — and the initialiser
   * is the whole fix, because it is what the FIRST `syncListingsFromBackend()` reads. Loading 30
   * days and then re-requesting `days=all` would double the work and flash a window the browser was
   * never told to show (§T138 item 2 forbids it, and `feedDefaults.test.ts` asserts one initialiser).
   *
   * The rule itself lives in `utils/feedDefaults.ts`, so "no key / a stored 0 / a corrupt value"
   * is pinned by `tsx` rather than by rendering this app. Read it as three facts in one line:
   * a fresh browser gets the full retained window; a browser whose owner chose "Last 30 days" keeps
   * that choice (§T138 item 3 — the stored `"0"` still wins); and a value that cannot be parsed
   * falls back to **all time**, never to the narrowing answer.
   *
   * "All time" is `days=all` = the full RETENTION window (`LISTING_RETENTION_DAYS`, §T59), not the
   * whole history: this card does not change what retention keeps, and nothing here should later be
   * read as "stop pruning" — the old rows are still pruned on the same schedule.
   */
  const [feedAllTime, setFeedAllTime] = useState<boolean>(() => feedAllTimePreferenceOrDefault());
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
   * otherwise lead the page. The mixed "All platforms" view defaults to "Newest first"
   * (`listed-desc`). An explicit choice always wins and persists (§T20).
   */
  const sortBy: FeedSortKey = sortPref ?? (selectedPlatform === "all" ? "listed-desc" : "brand-roundrobin");
  const [priceDropOnly, setPriceDropOnly] = useState(false);
  const [newOnly, setNewOnly] = useState(false);
  const [watchlistOnly, setWatchlistOnly] = useState(false);
  // §T53: currency is a PAIR, `JPY -> target`. JPY stays the base (prices are stored in
  // JPY); `currencyTarget` is the setting for the other side and `currency` is what is being
  // viewed in right now. `readTargetCurrency()`/`saveTargetCurrency()` own the persistence and
  // the migration of the pre-§T53 `fi_currency` view toggle.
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
  /**
   * §T123 (b1): the menu's refresh control.
   *
   * `isRefreshingRate` and `rateRefreshMessage` are deliberately separate from `isFetchingRate`:
   * that one belongs to the load/switch read (which §T121 left with no reader), while these two
   * describe one press of the button in the menu.
   */
  const [isRefreshingRate, setIsRefreshingRate] = useState<boolean>(false);
  const [rateRefreshMessage, setRateRefreshMessage] = useState<string>("");

  /**
   * §T123 (b1): ask the backend to fetch a NEW rate (`force_refresh=true`), and keep the old one
   * if it cannot.
   *
   * The decision about what stays on screen is **not** made here: `refreshStoredRate()` returns a
   * `RateRefreshOutcome` whose `rate` is the previous one on every non-`refreshed` path, and whose
   * `message` is the sentence this control prints. That is what makes "a failed fetch keeps the
   * previous rate and its true age" a property of a tested pure function rather than of this
   * handler's care (`fxRefresh.ts`, pinned by `fxRateFreshness.test.ts`).
   */
  const handleRefreshRate = async () => {
    if (isRefreshingRate) return;
    setIsRefreshingRate(true);
    try {
      /**
       * The "previous" this press must keep is **the row on screen**, not whatever the browser's
       * cache holds. `rateInfo` came from the store with the SERVER's `age_seconds`; the cache is a
       * separate, older copy, and using it made the status line print a different age from the line
       * above it (`kept the rate from 2h 38m ago` beside `Updated 4h 46m ago` — same row, one
       * screen). Passing it in keeps §T57's "one number" rule true for a press as well.
       */
      const outcome = await refreshStoredRate(currencyPair, rateInfo);
      // §T22 + §T57: on a failure this is the PREVIOUS result, timestamp and all — never a blank
      // and never a re-stamped "now". Only a genuine refresh replaces the number.
      if (outcome.status === "refreshed" && outcome.rate.rate > 0) {
        setRateInfo(outcome.rate);
      }
      setRateRefreshMessage(outcome.message);
    } catch (err) {
      // `refreshStoredRate()` does not throw on a network failure; this is belt-and-braces for a
      // bug in it, and it still must not blank the rate the user is reading.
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
  /**
   * The age the menu prints and the colour it is given (§T119, corrected in §T123).
   *
   * **The SERVER's `age_seconds` wins when it is there.** This used to be
   * `secondsSince(rateInfo.updatedAt)` unconditionally, which recomputes the age in the browser
   * from a timestamp the backend serves as **naive UTC** (`"2026-12-08 03:34:10"`). `Date.parse()`
   * reads a string like that as the *browser's* local time, so a tab in UTC+8 reported an age 8
   * hours away from the API's own `age_seconds` for the same row — two views of one number that
   * disagreed, which is exactly what this card's browser probe is meant to rule out (and did
   * catch: the probe printed `Updated 2h 34m ago` for a row whose `age_seconds` was 17202).
   *
   * The store already computes the age in one place (`database.get_exchange_rate_status()`), and
   * §T57's rule is that every client shows the same age. So: use the server's number, and fall
   * back to the local computation only for the shapes that have no server age (the `base` pair,
   * and the browser's own cache in a static build).
   */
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
    /* §T156: while the `display` row is compact this select is the ONLY currency control
       (`#btn-toggle-currency` is hidden), so it picks what the feed SHOWS.

       `JPY` means "show the stored yen": it sets the view to JPY and leaves the stored target
       alone — `isTargetCurrency()` still refuses `JPY`, and `readTargetCurrency()` still repairs a
       stored `JPY` back to the default, so a yen view choice is session-only by construction.
       Any other currency falls through to the ONE writer below, which sets the target (as §T53
       always has) and the pair. */
    if (chromeRows.display) {
      setCurrency(target);
      if (target === "JPY") {
        const yenPair = { base: "JPY" as const, target: currencyTarget };
        setRateInfo(getCachedExchangeRate(yenPair));
        void refreshExchangeRate(yenPair);
        return;
      }
    }
    if (target === currencyTarget) {
      // The setting did not move. While the display row is compact the VIEW just did (above), so the
      // pair the rate is for is still re-read; with a wide display row this is §T53's no-op.
      if (chromeRows.display) {
        const samePair = { base: "JPY" as const, target };
        setRateInfo(getCachedExchangeRate(samePair));
        void refreshExchangeRate(samePair);
      }
      return;
    }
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
  //  - `seenIds` was `useState` seeded from `localStorage['fi_seen_items']` and written back on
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
      const saved = readStorageValue(localStorage, "fi_hide_viewed");
      return saved ? JSON.parse(saved) : false;
    } catch {
      return false;
    }
  });

  // Filter: Hide items that carry no condition/detail info — **default OFF**, and it stays OFF.
  //
  // This used to default to ON, which silently hid EVERY Mercari listing: the
  // Mercari search cards carry no condition (see syncListingsFromBackend below),
  // so all ~4.9k Mercari rows failed the `!item.condition` check while every
  // consignment/Rakuten row passed it. "Mercari doesn't work" was this filter.
  //
  // §T22: the key is bumped again (`fi_only_detailed` -> `fi_only_detailed_v2`)
  // and the old one deleted on read, because a persisted `true` outlived the default
  // change and kept hiding the 6,241 of 7,171 Mercari rows that carry no condition
  // (1-5 rows left per brand). Marketplace rows are also exempt from the predicate
  // itself: a missing condition there is expected, not a lack of detail.
  //
  // §T138 ask 2: the owner's *"show regardless if have condition info by default"* is
  // **already the behaviour of this line** — `false` here means "hide nothing", so every row
  // shows whether it carries a condition or not. The predicate is therefore NOT changed; what
  // this card adds is the regression guard (`feedDefaults.test.ts` pins the default, the
  // corrupt-read fallback and the two reset paths), because §T22's bug was exactly this value
  // being flipped "to match the words". The remaining half of that report is the chip's LABEL
  // (`Only Detailed` names a hiding action), which is §T137's rename, not a default.
  //
  // The rule now lives in `utils/feedDefaults.ts` so it is assertable without a DOM — including
  // the two legacy-key removals, which are cleanup and cannot resurrect a stale `true` because
  // only the versioned key is ever read back.
  const [hideNoCondition, setHideNoCondition] = useState<boolean>(() => onlyDetailedPreferenceOrDefault());

  // §T54: sold listings stay in the feed by default — the user asked for them precisely because
  // past pricing is useful for comparison — and the one narrowing is this opt-in toggle.
  //
  // `SOLD_FILTER_STORAGE_KEY` persists the boolean, and `toSoldFilter()` is the only reader: only
  // an exact `true` hides, so a missing/corrupt preference can never silently remove sold rows.
  // (The key is deliberately *not* one of the legacy names, so no pre-§T54 value can carry over.)
  const [soldFilter, setSoldFilter] = useState<SoldFilter>(() => {
    try {
      const saved = readStorageValue(localStorage, SOLD_FILTER_STORAGE_KEY);
      return toSoldFilter(saved !== null ? JSON.parse(saved) : null);
    } catch {
      return DEFAULT_SOLD_FILTER;
    }
  });
  const toggleSoldFilterPref = () => setSoldFilter(prev => toggleSoldFilter(prev));

  // §T189: the `Sold last` display option - **default OFF**, so nothing changes for a user who
  // never touches the switch. It is the ORDER counterpart of `soldFilter` above: that one HIDES
  // sold rows client-side (`matchesSoldFilter()`), this one asks the SERVER to list them last over
  // the whole filtered window (`?sold_last=true`), which is why it touches no predicate here. The
  // reader refuses anything but an exact stored `true`, so a corrupt preference cannot re-order a
  // feed nobody asked to re-order.
  const [soldLast, setSoldLast] = useState<boolean>(() => soldLastPreferenceOrDefault());
  const toggleSoldLastPref = () => setSoldLast(prev => toggleSoldLast(prev));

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
    localStorage.setItem("fi_hide_viewed", JSON.stringify(hideViewed));
  }, [hideViewed]);

  useEffect(() => {
    localStorage.setItem("fi_only_detailed_v2", JSON.stringify(hideNoCondition));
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

  // §T189: persist the `Sold last` switch the same way, as the boolean the reader accepts back.
  useEffect(() => {
    try {
      localStorage.setItem(SOLD_LAST_STORAGE_KEY, JSON.stringify(soldLast));
    } catch {
      // Private mode: the choice simply does not persist across reloads.
    }
  }, [soldLast]);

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
   *
   * §T190: **one stable identity.** It is handed to every card as `onToggleSeen`, so the §T190
   * `React.memo` on the three cards only bites while its identity holds across renders — an inline
   * closure here would re-render every one of the 600 cards each time `App` rendered. The body is
   * written once and reads the current state through `latestStateRef` (written every render below)
   * rather than capturing a stale one, so an empty dependency list is still correct at runtime.
   */
  const handleToggleSeen = useCallback((id: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const { listings, dedupedListings, selectedItemForDetail, seenIds } = latestStateRef.current;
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
        return syncSeenFromBackend(latestStateRef.current.listings);
      })
      .catch((err) => console.warn(`[seen] ${write.item_key}: ${write.action} failed (${err})`));
  }, []);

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
  // §T140: the *fallback* is decided by the viewport, once, at first load — a browser with no
  // stored preference starts at 3 compact / 2 grid on a phone instead of the desktop 6 / 4.
  // Nothing writes that fallback (`setItem` stays inside the two change handlers below), so a
  // phone that rotates keeps whatever number the user last chose, and a stored value always
  // wins because `readStoredColumns()` is untouched.
  const [gridColumns, setGridColumns] = useState<number>(() =>
    readStoredColumns(
      "fi_grid_columns",
      defaultColumns("grid", currentViewportWidth()),
      GRID_COLUMN_MIN,
      GRID_COLUMN_MAX
    )
  );
  const [compactColumns, setCompactColumns] = useState<number>(() =>
    readStoredColumns(
      "fi_compact_columns",
      defaultColumns("compact", currentViewportWidth()),
      COMPACT_COLUMN_MIN,
      COMPACT_COLUMN_MAX
    )
  );

  const handleGridColumnsChange = (cols: number) => {
    const next = clampColumns(cols, GRID_COLUMN_MIN, GRID_COLUMN_MAX);
    setGridColumns(next);
    try {
      localStorage.setItem("fi_grid_columns", next.toString());
    } catch {
      // Persistence is a convenience; a private-mode browser must not crash the feed.
    }
  };

  const handleCompactColumnsChange = (cols: number) => {
    const next = clampColumns(cols, COMPACT_COLUMN_MIN, COMPACT_COLUMN_MAX);
    setCompactColumns(next);
    try {
      localStorage.setItem("fi_compact_columns", next.toString());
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

  /**
   * §T143: **on a phone the feed has one view.** The owner, 2026-12-14: *"for mobile only allow
   * compact mode."*
   *
   * `viewMode` is the user's choice and is deliberately **not persisted** (`fi_view_mode` has 0
   * hits in `src/`), so on a fresh phone it is already `"compact"`. This is the pin, and it is a
   * *derived* value rather than a second piece of state, for three reasons:
   *
   * 1. the state is never destroyed — a `"grid"` chosen at 900 px comes back when the window
   *    returns above `PHONE_MAX_WIDTH`, so a phone looking at it does not overwrite the choice;
   * 2. a viewport that shrinks below the boundary (a resize, a phone's split-screen) pins
   *    immediately, which `useState`'s once-only initialiser could not do;
   * 3. and if a view mode is ever persisted, a stored `"grid"` reaches the screen through
   *    `effectiveViewMode()` — the one place the phone's rule lives — instead of needing a second
   *    guard beside the reader (`compactOnly.test.ts` asserts the initialiser stays unpersisted).
   *
   * The three render branches below and `FilterBar` both read **this**, never the raw `viewMode`,
   * so what the buttons highlight and what the grid draws cannot disagree.
   */
  const activeViewMode = effectiveViewMode(viewMode, windowWidth);
  /**
   * §T143: **the 640 px listing restriction**, and nothing else. It decides which views a phone may
   * use (`effectiveViewMode` above, the two disabled buttons, the listing behaviour in the pager).
   * §T163/§T167 split *chrome* away from it and §T172 made that split PER ROW: `chromeRows` below
   * is the one record every PLACEMENT decision reads, and `chromeRows.platform` can be false at
   * 1280 px while `chromeRows.filters` is true, because each row answers for itself.
   */
  const compactOnly = isCompactOnlyViewport(windowWidth);
  /**
   * §T172: **one wrap latch per row** (see `utils/feedChrome.ts`). Each row engages on its own
   * measured wrap and is released only by a WIDER reading, so a row cannot flap at the boundary
   * and no row can move another. This replaces §T167's single `wrappedChrome` boolean; the
   * bar-wide API is deleted, not parked, so there is no second mechanism to fall back into.
   */
  const [chromeLatches, setChromeLatches] = useState<ChromeRowLatches>(CHROME_ROW_LATCHES_OFF);
  const chromeLatchesRef = useRef<ChromeRowLatches>(CHROME_ROW_LATCHES_OFF);
  /**
   * What every consumer reads. `compactOnly` is ORed in per row by `chromeRowFlags` — it is a
   * rule, not a measurement, so it can never be released — and it still decides `activeViewMode`
   * above, the two disabled view buttons and `pageSizeOptions`, none of which this card touches.
   */
  const chromeRows = chromeRowFlags(compactOnly, chromeLatches);
  /**
   * §T172: **the header is not a toolbar row, and it follows ONE row's key — `search`.**
   *
   * Why `search`: the header's compact shape is the §T156/§T170 two-line header (title block
   * under the first line, telemetry block beneath), and what forces it is the same pressure that
   * first collapses the search row — the top of the toolbar running out of horizontal room. It is
   * the FIRST row of the feed, so when it cannot hold one line nothing below it can either; a
   * header that compacted only after the platform or filter row wrapped would be reacting to a
   * cause further down the page than itself.
   *
   * Why not a union of all five keys: that is precisely the bar-wide mechanism §T172 deletes.
   * Why not `compactOnly` alone: that is the 640 px listing rule, and the header has to react to a
   * measured wrap above 640 too (§T163's case, which §T167 shipped).
   *
   * The header is therefore the ONE consumer whose key is chosen rather than obvious, and it is
   * stated here rather than inferred from a variable name.
   */
  const headerCompact = chromeRows.search;

  const evaluateChromeRows = useCallback(() => {
    /* §T167: the measurement and the width it is recorded against must come from the SAME moment.
       A `ResizeObserver` callback runs after layout but BEFORE React commits the `resize`
       listener's `setWindowWidth`, so `windowWidth` here is one resize step stale. Measured on the
       preserved tree: a wrap at `window.innerWidth` 1366 recorded 1440, which pushed the release
       point from ~1400 to 1600 — the same layout released at two different widths depending on
       whether the page loaded there or was resized there. §T172 keeps that rule and applies it to
       all five rows at once: `readChromeRows` takes ONE width and stamps every reading with it. */
    const width = typeof window !== "undefined" ? window.innerWidth : windowWidth;
    const next = nextWrappedChromeRows(
      chromeLatchesRef.current,
      readChromeRows(width),
      selectedTab === DEFAULT_DESTINATION && !compactOnly
    );
    if (chromeRowLatchesEqual(next, chromeLatchesRef.current)) {
      return;
    }
    chromeLatchesRef.current = next;
    setChromeLatches(next);
  }, [compactOnly, selectedTab, windowWidth]);

  useLayoutEffect(() => {
    evaluateChromeRows();
  }, [evaluateChromeRows]);

  useEffect(() => {
    if (selectedTab !== DEFAULT_DESTINATION || typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver(evaluateChromeRows);
    const targets = new Set([...feedChromeRoots(), ...feedChromeRows()]);
    targets.forEach(target => observer.observe(target));
    return () => observer.disconnect();
  }, [evaluateChromeRows, selectedTab]);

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

  /* -------------------------------------------------------------------------
   * §T177: connectivity — a warning, never offline mode
   *
   * The owner, 2026-12-25: *"yea, don't do offline mode, just have warning say it's offline?"*
   * There is no service worker, no cache and no queued write anywhere in this tree; what follows
   * is **observing** a state the app already has and saying it in words. `utils/connectivity.ts`
   * carries the refusal and its two reasons, and owns every sentence on the banner.
   *
   * Two observations, both events, never a timer (the card's rule):
   *
   * 1. **The browser's own signal**, below — `navigator.onLine` read once at mount plus the
   *    `online`/`offline` events, with the listeners removed on unmount. `subscribeConnectivity()`
   *    is the pure half, so the transition is pinned by `connectivity.test.ts` rather than by a
   *    grep in this file.
   * 2. **A request that actually failed**, derived from `backendStatus.connected` plus a tally of
   *    finished probes, both of which this app already produces from its own `/api/stats` call.
   *    This card **edits no request path**: no retry, no queue, no "sync when back online" — it
   *    only reads an outcome the app already has.
   *    That is what makes the second cause honest: the browser says online and something past it
   *    is not answering, which `navigator.onLine` cannot see.
   *
   * The two are folded into ONE state, so the banner has one truth.
   * ----------------------------------------------------------------------- */
  const [connectivity, setConnectivity] = useState<ConnectivityState>(INITIAL_CONNECTIVITY);

  /* -------------------------------------------------------------------------
   * §T179: ONE failed feed request, reported — and one manual retry
   *
   * The measured gaps this closes are in `utils/feedError.ts`'s header (a thrown fetch reached
   * `console.error` and nothing else; a non-2xx answer never reached the `catch` at all; the feed
   * fetch had no timeout, so a stalled backend stalled the page silently). What follows is a
   * **report**, not a capability: no cache, no queue, no automatic retry, no "sync when back
   * online". The retry button calls the SAME `syncListingsFromBackend(…)` a page turn calls.
   *
   * The state is one object, written in `syncListingsFromBackend()`'s own `try`/`catch` — the one
   * place the request is built — so there is no second fetch and no second effect:
   *   - a non-2xx answer records `bad-status` with its number (the `else` the card requires);
   *   - a thrown error records `timed-out` when it is our own `AbortSignal.timeout()` and
   *     `no-answer` otherwise (`classifyFeedFailure()`, the one place the two are told apart);
   *   - a successful answer CLEARS it (`clearFeedFailure()`), because a reply is the end of the
   *     condition.
   * The counters are pure (`recordFeedFailure()` / `dismissFeedFailure()`), so "a dismissed strip
   * must not hide a NEW failure" is a rule the suite can pin rather than a boolean everybody hopes
   * for.
   * ----------------------------------------------------------------------- */
  const [feedError, setFeedError] = useState<FeedErrorState>(INITIAL_FEED_ERROR_STATE);
  /**
   * How many probes have **finished**. A count rather than a "was one in flight" flag, because
   * two failures were measured on the way to this shape — both in a real browser, with every
   * `/api/*` request rejecting:
   *
   *  1. a flag set during the `checking` render is **never observed**, because React batches
   *     `checking: true` and the failure into one commit; and
   *  2. **a ref alone is not enough either**: when the boot probe fails, nothing in `backendStatus`
   *     changes (`connected` is `false` before and after), so an effect keyed on those fields never
   *     re-runs to read it — and the banner stayed absent, which is the one case it exists for.
   *
   * So the number lives in a ref (written synchronously in `checkBackendConnection()`'s `finally`,
   * once per completed answer whatever the outcome) **and** in state (the dependency that makes the
   * effect run). `inferRequestOutcome()` — pure, pinned by the suite — decides what the number means.
   */
  const backendProbesDone = useRef(0);
  /** The same count as state, because the effect below must RE-RUN on it — see the note. */
  const [probesDone, setProbesDone] = useState(0);

  useEffect(() => {
    // `window` IS the target in the browser; the module takes it as a parameter so the same code
    // runs under `tsx` against a fake. The unsubscribe removes both listeners (cleanup on
    // unmount), and the immediate read inside means a reader who was ALREADY offline sees the
    // banner on the first paint, with no event ever firing.
    return subscribeConnectivity(window, (next) => {
      // Only the browser's two fields come from this source; the request-failure half belongs to
      // the effect below, so this publication must not clear it.
      setConnectivity((prev) => ({ ...next, requestsFailing: prev.requestsFailing }));
    });
  }, []);

  useEffect(() => {
    // Runs whenever a probe's answer lands (`connected`/`checking`) and whenever one **finishes**
    // (`probesDone`, which `checkBackendConnection()`'s `finally` bumps): the first completed answer
    // decides whether there is anything to say, and every later one either raises the
    // request-failed warning or clears it. Nothing extra is fetched — `checkBackendConnection()`
    // already runs on boot and after every feed sync.
    const outcome = inferRequestOutcome({
      completedProbes: backendProbesDone.current,
      checking: backendStatus.checking,
      connected: backendStatus.connected,
    });
    // `null` means "no probe has finished yet", or "a newer one is in flight" — in both cases the
    // previous answer stands, so the banner neither fires on a bare load nor flaps while a probe
    // that supersedes the last one is running.
    if (outcome === null) return;
    setConnectivity((prev) => nextConnectivity(prev, outcome));
    // **`probesDone` is in this list, and that is the fix for the measured hole.** A probe that
    // fails while the app was never connected changes NOTHING in `backendStatus` (`false` before,
    // `false` after), so an effect keyed only on those fields never re-runs and the warning this
    // card exists for never appears. The count is a dependency so the completion itself wakes the
    // effect.
  }, [backendStatus.connected, backendStatus.checking, probesDone]);

  // Modal State — `selectedItemForDetail` is declared above the §T142 navigation effect, which
  // reads it as the "detail" history layer. Only the declaration moved.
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
        // §T183: the retention policy and the purgeable count are the payload's own numbers
        // (§T126), so the menu's sentence and the endpoint's predicate cannot disagree.
        removedRetentionDays:
          typeof answer.data.removal_rule?.removed_retention_days === "number"
            ? answer.data.removal_rule.removed_retention_days
            : null,
        purgeable:
          typeof answer.data.removal_rule?.purgeable === "number"
            ? answer.data.removal_rule.purgeable
            : null,
      });
      // §T183: the removed saves ride the same answer. A failed read leaves the previous payload
      // alone (the same §T22 rule `withWatchlist()` applies to the key list) rather than drawing
      // "nothing was removed" over a list we could not ask about.
      setWatchlistPayload(answer.data);
    }
    setWatchlistMigrated(true);
  };

  /**
   * §T183: the two actions the removed-items banner offers — and **no new route**.
   *
   * Re-save reuses `POST /api/watchlist/{item_key}` (`api_add_watchlist`, which §T183 also fixed
   * to stop treating a removed row as an unsave) and forget reuses
   * `DELETE /api/watchlist/{item_key}`. Both are one call per key, issued together and followed
   * by one re-read of the list, so the banner's numbers and the stars cannot disagree: a re-saved
   * item is back in `item_keys`, a forgotten one is gone from every field.
   *
   * Errors are reported and nothing is swallowed: a failed write leaves the row where it was, and
   * the list is re-read anyway so the screen states what the server actually holds (§T22).
   */
  const handleRemovedWatchlist = async (mode: "resave" | "forget") => {
    const keys = removedWatchlistKeys(watchlistPayload);
    if (!keys.length || watchlistRemovedBusy) return;
    setWatchlistRemovedBusy(true);
    try {
      for (const key of keys) {
        const answer =
          mode === "resave"
            ? await notifierApi.addWatchlist(key)
            : await notifierApi.deleteWatchlist(key);
        if (answer.status === null || answer.status >= 400) {
          console.warn(
            `[watchlist] ${key}: the server refused the ${mode} — re-reading the list`
          );
        }
      }
    } catch (err) {
      console.warn(`[watchlist] ${mode} failed (${err}); re-reading the list`);
    } finally {
      await syncWatchlistFromBackend(listings);
      setWatchlistRemovedBusy(false);
      // A re-saved row comes back into the saved filter's window, so the pager's denominator
      // must move with it (§T28) — the same reason the star's toggle does this.
      if (watchlistOnly) void syncListingsFromBackend(selectedBrand, { page: 0, append: false });
    }
  };

  /**
   * §T183 (owner, 2026-12-26): *"a button in burger for purge removed listings from saved"*.
   *
   * Two presses, never one. `"ask"` calls the route's **dry run** (`?dry_run=true`) and shows the
   * count it would delete (§T56/§T62's confirm-before-destroy precedent, the same shape the
   * Brands page uses); `"confirm"` runs the DELETE and reports what it removed (§T57).
   *
   * The purge reaches ONLY removed saves past their retention window — `is_active = 0` is the
   * first clause of the server's predicate, so an active save cannot be touched (the owner,
   * 2026-12-27: *"only for non saved items"*). After either press the saved list is re-read, so
   * the menu's count and the banner's removed list describe what the server now holds (§T22).
   */
  const handlePurgeRemoved = async (mode: "ask" | "confirm") => {
    if (purgeBusy) return;
    setPurgeBusy(true);
    try {
      const answer = await notifierApi.purgeRemovedWatchlist(mode === "ask");
      const refused = answer.status === null || answer.status >= 400;
      if (refused) {
        console.warn(`[watchlist] the purge was refused (HTTP ${answer.status ?? "none"})`);
        setPurgeOutcome("The server refused the purge — nothing was deleted.");
        setPurgeConfirming(false);
        return;
      }
      if (mode === "ask") {
        setPurgeConfirming(true);
        setPurgeOutcome("");
        return;
      }
      const removed = typeof answer.data?.removed === "number" ? answer.data.removed : 0;
      setPurgeConfirming(false);
      setPurgeOutcome(
        removed === 0
          ? "Nothing was purged — no removed save was past its retention window."
          : `${removed} removed saved ${removed === 1 ? "listing" : "listings"} purged.`
      );
      await syncWatchlistFromBackend(listings);
    } catch (err) {
      console.warn(`[watchlist] purge failed (${err})`);
      setPurgeOutcome("The purge failed — nothing was deleted.");
      setPurgeConfirming(false);
    } finally {
      setPurgeBusy(false);
    }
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
  const handleToggleWatchlist = useCallback((id: string) => {
    // §T190: a stable identity, because it is a prop on all three memoised cards. The state it
    // needs is read through `latestStateRef` (written every render, below) so the callback can
    // keep an empty dependency list without ever seeing a stale list.
    const { listings, dedupedListings, selectedItemForDetail, selectedBrand, watchlistOnly } =
      latestStateRef.current;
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
        return syncWatchlistFromBackend(latestStateRef.current.listings);
      })
      .catch((err) => console.warn(`[watchlist] ${itemKey}: toggle failed (${err}); re-reading the list`))
      .finally(() => {
        // A saved/unsaved row changes *which* rows the saved filter serves, so the pager's
        // denominator must move with it (§T28) — otherwise "Page 1 of 1" outlives the save.
        if (watchlistOnly) void syncListingsFromBackend(selectedBrand, { page: 0, append: false });
      });
  }, []);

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

      // New (24h) filter — §T129: **the server decides which rows exist** (`?new_hours=24`, sent by
      // `syncListingsFromBackend()`), and this predicate is kept only as a defence so a row that
      // cannot be inside the window is never drawn under it. It may narrow the server's answer and
      // never widen it — the same rule §T83 applied to the search. `BANNER_NEW_WINDOW_HOURS` is the
      // one definition of "24" for the chip, the filter and the count.
      if (newOnly) {
        const itemDate = new Date(item.firstSeenAt).getTime();
        const hoursAgo = (now - itemDate) / (1000 * 60 * 60);
        if (hoursAgo > BANNER_NEW_WINDOW_HOURS) return false;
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
  }, [dedupedListings, searchApplied, selectedPlatform, selectedBrand, selectedCategories, selectedCondition, selectedSize, priceDropOnly, newOnly, watchlistOnly, hideViewed, hideNoCondition, soldFilter, soldLast, seenIds, sortBy, watchlist]);

  /**
   * §T190: **the card handlers' one window onto current state.**
   *
   * `handleToggleSeen`, `handleToggleWatchlist` and `handleOpenDetail` are handed to every card as
   * props, and §T190's `React.memo` on the three cards works only while those identities hold
   * across renders. A `useCallback` with a full dependency array would change identity on every
   * seen flip or page change — which is exactly the re-render this card removes — so the three
   * read what they need through this ref (written on every render, below) instead of closing over
   * it, and take an empty dependency list. That is one identity for the life of the component.
   *
   * The ref is written in the same render that reads it, never only in an effect: a click arrives
   * between renders and must see the state as of the last one.
   */
  const latestStateRef = useRef({
    listings,
    dedupedListings,
    selectedItemForDetail,
    seenIds,
    watchlist,
    selectedBrand,
    watchlistOnly,
  });
  latestStateRef.current = {
    listings,
    dedupedListings,
    selectedItemForDetail,
    seenIds,
    watchlist,
    selectedBrand,
    watchlistOnly,
  };

  /**
   * §T190: **the detail modal's opener, one identity for every card.**
   *
   * This replaces the three inline `onOpenDetail={(it) => { … }}` closures the render sites used
   * to build per card — a new function object per card per render, which alone would have defeated
   * the `React.memo` on all three. The behaviour is byte-for-byte the one they had: open the modal
   * and mark a row the reader has not seen yet, through `handleToggleSeen` (a §T22 write whose
   * failure is reported, never a local guess).
   */
  const handleOpenDetail = useCallback((it: ListingItem) => {
    setSelectedItemForDetail(it);
    const { seenIds } = latestStateRef.current;
    if (!isSeen(it, seenIds)) {
      handleToggleSeen(it.id);
    }
  }, []);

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

  /**
 * §T129 — the banner's evidence: two SERVER counts, plus the page-shaped numbers that can only
 * *confirm* them.
 *
 * What this replaced: `newTodayCount` (`dedupedListings.filter(firstSeenAt within 24h).length`) and
 * `priceDropsCount` (`dedupedListings.filter(originalPrice > price).length`), both counting the
 * loaded page and both printed as if they described the library. The owner: *"the new today shuold
 * be in whole index not just per page."*
 *
 * The numbers now come from `/api/listings/count` (`feedNewLast24h` / `feedPriceDrops`, both `null`
 * until it answers); the two page counts below are handed to the banner only so its tooltip can say
 * how much of that number is on screen — and the helper refuses to say anything the page cannot
 * support (`utils/bannerStats.ts`). Neither page count is ever printed as a chip value.
 *
 * The page counts read `filteredListings` rather than `dedupedListings` deliberately: a row the
 * reader has hidden (Seen / condition / size) is not "on this page" as far as the sentence goes.
 */
const newPageCount = useMemo(() => {
  const now = new Date().getTime();
  return filteredListings.filter(
    it => (now - new Date(it.firstSeenAt).getTime()) / (1000 * 60 * 60) <= BANNER_NEW_WINDOW_HOURS
  ).length;
}, [filteredListings]);

const priceDropsPageCount = useMemo(
  () => filteredListings.filter(it => it.originalPrice && it.originalPrice > it.price).length,
  [filteredListings]
);

/** §T129: the one object `ScanBanner` reads its two counted chips from. */
const bannerEvidence: BannerEvidence = {
  newLast24h: feedNewLast24h,
  pageNewRows: newPageCount,
  priceDrops: feedPriceDrops,
  pagePriceDropRows: priceDropsPageCount,
};

  // §T54: `soldCount` -- how many rows the SOLD badge would mark -- rendered as "N sold" on the
  // toolbar toggle. §T144 removed it at every width; §T151 restored it for DESKTOP only
  // (FilterBar renders it inside `!compactOnly`; the footer pill it also fed stays deleted, and
  // the predicate did not move: `isSoldListing()` / `matchesSoldFilter()` are byte-identical).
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
    // field, so the counters keep their live values until the first poll answers.
    //
    // §T129: this used to seed `newCount` / `priceDropCount` from the two page-shaped memos. They
    // are seeded from the SERVER counts the banner shows (`bannerEvidence`) instead, so the
    // in-flight progress line and the banner cannot disagree about the same number — and the
    // reader never sees "new: 300" turn into "new: 506" when the first poll lands.
    setScanProgress(p => ({
      ...p,
      isScanning: true,
      currentPlatform: "Contacting local Python backend...",
      progressPercent: 5,
      itemsFound: listings.length,
      newCount: bannerEvidence.newLast24h ?? 0,
      priceDropCount: bannerEvidence.priceDrops ?? 0,
    }));

    // 1. Kick off the scan. `parseScanResponse` runs the fetch itself, so a `TypeError:
    //    Failed to fetch` (no backend) is the `unreachable` tag rather than a rejection.
    //
    // §T120: this used to build `scanParams` with `allow_captcha=true` and `headed=true`
    // whenever the (now deleted) CAPTCHA-help toggle was ON. **The app never asks for a
    // headed, human-solvable browser any more** — that was the request half of the feature
    // the owner has backlogged indefinitely. A plain `POST /api/scan` with no query string
    // is the whole contract: no `allow_captcha`, so the backend falls back to its own
    // `captcha_allowed()` global (`python_app/scrapers/base.py`) and the UI cannot turn the
    // hand-off on. The `scanParams`/`scanUrl` pair went with the params rather than being
    // left as a builder that is always handed an empty set.
    const scanUrl = scanApiUrl(BASE, "/api/scan");

    const start = await parseScanResponse(
      () => apiFetchUrl(scanUrl, { method: "POST" }) as unknown as Promise<ResponseLike>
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
          (await apiFetchUrl(`${BASE}/api/scan/status`)) as unknown as ResponseLike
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
      await apiFetchUrl(`${BASE}/api/scan/ack?token=${encodeURIComponent(token)}`, { method: "POST" });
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
      await apiFetchUrl(`${BASE}/api/captcha/cancel`, { method: "POST" });
    } catch {
      // backend briefly unreachable — poll will re-sync
    }
    setShowSolvePanel(false);
    setScanProgress(p => ({ ...p, currentPlatform: "CAPTCHA cancelled — skipping target..." }));
  };

  // §T120 deleted `handleToggleCaptchaPolicy` here. It was the only writer of
  // `captchaPolicy` and its only caller was the banner's `#btn-captcha-policy`, which is
  // gone — a handler with no caller is the dead input `exchangeRate` was (§T112).
  //
  // **What it used to do, and why removing it is the point of the card:** it POSTed
  // `/api/captcha/policy?allow=…`, flipping a per-process global in the backend. The
  // hand-off behind that global is backlogged indefinitely and not implemented, so a
  // control that could flip it was a control for a feature that does not exist. The
  // endpoint still exists and still works if called directly (`python_app/app.py`, the
  // `captcha_policy` route); §T120 makes it **unreachable from the UI** and changes
  // nothing on the backend.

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
          (await apiFetchUrl(`${BASE}/api/scan/status`)) as unknown as ResponseLike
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
      /**
       * §T120 **kept this line, on purpose** — and that is the honest version of "no option
       * to turn CAPTCHA help on", not a contradiction of it.
       *
       * Measured on the backend: `_CAPTCHA_ALLOWED` (`python_app/scrapers/base.py`) is a
       * **module global** seeded from `ALLOW_INTERACTIVE_CAPTCHA` (`python_app/config.py`),
       * and it is *per process* — not a row in the database. `run_scan()` calls
       * `set_captcha_allowed(allow_captcha)` when the caller passes a value
       * (`python_app/worker.py`), and the scan endpoint's own `allow_captcha` defaults to
       * `None`, so `scrapers/base.py` then falls back to `captcha_allowed()`. **So the
       * backend can genuinely be ON while the UI never asked for it** — an env var, a
       * terminal `worker.py` run, or a direct `curl` can all set it.
       *
       * Deleting this line would make the UI claim "OFF" while the backend is ON: a label
       * that disagrees with the thing it labels, which is exactly the §T68/§T93/§T107
       * defect class. Adopting the server's answer is how the UI stays truthful about a
       * state it does not own. **It is not a turn-on control:** nothing in this app writes
       * `captchaPolicy` any more (`handleToggleCaptchaPolicy` is deleted, and the scan
       * request sends no `allow_captcha`), so the only way `true` can arrive here is from
       * outside the UI — and when it does, the Options card says so in words rather than
       * pretending otherwise.
       */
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
   *
   * §T135: `newOnly` belongs in this list for the same reason `watchlistOnly` (§T82) and
   * `sortPref` (§T93) each got their own effect — the `New (24h)` filter is a **server**
   * predicate already (`syncListingsFromBackend()` puts `new_hours` on the rows' request), but
   * nothing re-ran that request when the filter was pressed, so the predicate could never reach
   * the server and the pager's denominator could never describe the filtered rows. §T129's note
   * said the filter "is now a SERVER predicate"; this is the missing half of that sentence, and
   * without it pressing the filter cannot make the pager read `Page 1 of 2`. What the filter
   * MEANS is untouched: the same rows, counted and served by the same clause.
   *
   * §T189: `soldLast` joins this SAME list, not a second effect of its own — the flag is an
   * ORDER the server applies (`?sold_last=true` -> one leading `ORDER BY` term over the whole
   * filtered window), so flipping the switch has to re-ask the server, and a second effect would
   * make the mount paint fire two identical requests (the reason §T83 folded `q` in here).
   * Nothing about the ORDER is computed in this file: the client holds one page, and a comparator
   * here would re-sort that page alone — the defect §T93 and §T124 each deleted once.
   */
  useEffect(() => {
    syncListingsFromBackend(selectedBrand, {
      page: 0,
      append: false,
      q: searchCommitted,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedBrand, selectedPlatform, searchCommitted, newOnly, soldLast]);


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
        apiFetchUrl(`${API_BASE}/api/targets`).then(r => parseJsonResponse(r as unknown as ResponseLike)),
        apiFetchUrl(`${API_BASE}/api/listings/count?days=all`).then(r =>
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
    // §T194: a 401 from this probe is **"signed out"**, NOT "offline". The probe used to throw on
    // any non-2xx answer, so an expired cookie made `connected: false`, and the §T177 banner then
    // read "You are online, but the server is not answering" — the exact conflation this card
    // forbids. The fix is a flag: a 401 still counts as `connected: false` (there is no session to
    // serve stats to), but it does NOT bump the probe tally, so `inferRequestOutcome()` never sees
    // a failed probe and the offline banner never fires. The server ANSWERED; it is you who are
    // signed out.
    let unauthorized = false;
    try {
      const res = await apiFetchUrl(`${API_BASE}/api/stats`, {
        signal: AbortSignal.timeout(2000)
      });
      if (isUnauthorizedStatus(res.status)) {
        unauthorized = true;
        setBackendStatus({
          connected: false,
          checking: false,
          message: "Signed out — sign in to load the dashboard",
        });
        return;
      }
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
    } finally {
      /**
       * §T177: **one finished answer**, either way. This is the only edit this card makes to a
       * request path, and it is a tally rather than a retry or a queue: nothing is re-sent, nothing
       * is stored, and no response is kept. The counter is what lets the connectivity banner tell
       * "nothing has been asked yet" from "a probe ran and failed" — two states that both sit at
       * `connected: false`, and the second of which is the reader this card exists for. It is a
       * count, not a flag, because a `checking` render can be swallowed by React's batching when
       * the server is gone (measured — see `inferRequestOutcome()`).
       */
      // §T194: a 401 is an ANSWER from the server, not a failed probe. Counting it would make
      // `inferRequestOutcome()` say "request-failed" and §T177's banner would claim the server is
      // not answering — a 401 must never present as offline. So the tally is skipped (and only
      // then) and the banner stays quiet.
      if (!unauthorized) {
        backendProbesDone.current += 1;
        // ...and the same number in STATE, because the effect that reads it must re-run. A ref alone
        // was measured to leave the banner silent exactly when the boot probe failed: `connected` did
        // not change, so nothing re-rendered to re-read the ref.
        setProbesDone(backendProbesDone.current);
      }
    }
  };

  /**
   * §T135: **one request per question.** This function used to send ONE `/api/listings/count`
   * request, built by cloning the pager's params and forcing `new_hours=24` onto the clone, and then
   * read the pager's denominator (`total`), the pills and the banner's chips out of that single
   * answer. But `total` under `new_hours` **is** the 24-hour count — the server applies the filter
   * to `total` on purpose, because with the `New (24h)` filter on those are the only rows the feed
   * serves — so `feedTotal` became 1,094, `searchPagerLabel()` divided by 600 and printed
   * `Page 1 of 2`. The owner: *"so why is there only onyl 2 pages, when there used to be 86"*.
   *
   * The fix is not a different number, it is a different **shape**: `feedCountRequests()` builds
   * three query strings, and each number below is written from the one answer whose predicate makes
   * it true. A response that can write only one field cannot corrupt the other five.
   *
   * - `window` → `total` (the pager's denominator), `by_platform` / `all_total` (the pills) and
   *   `data` (the window age). Its predicate is the ROWS' predicate — the §T28 rule, which is what
   *   makes `Page 1 of 1` correct while the filter is on.
   * - `newChip` → `new` only. Always the 24-hour window, whatever the filter is doing.
   * - `priceDrops` → `total` only, under `?price_drop=true`.
   *
   * The `Price Drops` read was already this shape (§T129); the chip's read was the one sharing a
   * request with the pager, and it is the one that is now separated.
   */
  const refreshFeedWindowCount = async (
    brand: string = "all",
    allTime: boolean = feedAllTime,
    platform: PlatformType | "all" = selectedPlatform,
    /** §T83: the committed search term — the SAME one the feed request carries. */
    q: string = searchCommitted,
    /** §T129: whether the toolbar's `New (24h)` filter is on — the SAME predicate the rows use. */
    serverNewOnly: boolean = newOnly
  ) => {
    try {
      // §T23: the pager pages the *view*, not the mixed feed. With a platform selected this is that
      // platform's own total (mercari -> 7,171 -> "Page X of 12"), which is what makes
      // "loaded / available" honest in a single-platform view.
      //
      // §T83: `q` rides the same query string as `brand`/`platform` (one helper, one shape, so the
      // denominator and the rows cannot describe two different searches). It makes `total` the
      // number of MATCHES, which is what turns "Page 1 of 12" into "Page 1 of 1".
      //
      // §T82: `watchlistOnly` is the same predicate as the rows, so `Page X of N` is the pager of
      // the saved items (§T28) — and clearing the filter restores the ordinary denominator.
      const requests = feedCountRequests({
        q,
        brand,
        platform,
        days: feedDaysParam(allTime),
        watchlistOnly,
        newOnly: serverNewOnly,
        newWindowHours: BANNER_NEW_WINDOW_HOURS,
      });

      // (1) THE PAGER'S QUESTION — the rows' own predicate, so `Page X of N` divides exactly the
      // rows under it. This is the only read that writes `feedTotal`.
      const res = await apiFetchUrl(`${API_BASE}/api/listings/count?${requests.window.toString()}`);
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
      // (2) THE CHIP'S QUESTION — its own request, always the 24-hour window, read for `new` and
      // nothing else. The `total` on THIS answer is the 24-hour total and is deliberately ignored:
      // that number belongs to the pager's question, which was answered above. Falling back to it
      // is exactly the §T135 defect, and it is the reason this read no longer shares a request.
      //
      // §T129: `typeof … === "number"`, NOT `!== null` — the first version read
      // `data?.new !== null`, which is `true` when the key is absent (`undefined !== null`), and
      // then stored `null`. A key the server did not send must leave the previous value alone.
      const chipRes = await apiFetchUrl(`${API_BASE}/api/listings/count?${requests.newChip.toString()}`);
      if (chipRes.ok) {
        const chipBody: Partial<FeedWindowCount> = await chipRes.json();
        if (typeof chipBody.new === "number") setFeedNewLast24h(chipBody.new);
      }

      // (3) THE `Price Drops` CHIP'S QUESTION — the same route with that filter's own predicate on:
      // `?price_drop=true` is exactly what the toolbar sends when the filter is pressed, so this
      // number and the rows it serves are one count. Only its `total` is read.
      const dropRes = await apiFetchUrl(
        `${API_BASE}/api/listings/count?${requests.priceDrops.toString()}`
      );
      if (dropRes.ok) {
        const dropBody: Partial<FeedWindowCount> = await dropRes.json();
        if (typeof dropBody.total === "number") setFeedPriceDrops(dropBody.total);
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
    let landed = false;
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
          days: feedDaysParam(allTime),
          limit: pageSize,
          offset: page * pageSize,
          perPlatformLimit: 0,
          // §T93 part 3: the ORDER BY is the server's, over the whole filtered window — not a
          // re-sort of the page this request returns (which was the report: "it sorts within
          // the shown listings page and not overall"). `brand-roundrobin` / `unseen-first`
          // send nothing here: they are the server's own composition and a browser-local
          // order respectively (see `sortOptions.ts`).
          sort: requestSortKey(sortPref, platform),
          // §T129: the `New (24h)` filter is now a SERVER predicate (`?new_hours=24`), the same
          // one the banner's chip counts with. Keeping it client-side would have left the chip
          // stating a number the filter's page could not produce — a whole-feed number sitting
          // beside a page's rows, which is the pair §T129 exists to prevent.
          newHours: newOnly ? BANNER_NEW_WINDOW_HOURS : null,
          // §T189: the `Sold last` display option. An ORDER, so it rides the ROWS' query only and
          // sends nothing when off - a browser that never touched the switch asks for exactly the
          // URL it asked for before this card. The order is applied by the server over the whole
          // filtered window (see `database.get_recent_listings()`), never by a comparator here: the
          // client holds one page, and a `.sort()` would re-order that page alone (§T93/§T124).
          soldLast: soldLastQuery(soldLast),
        }),
        // §T82: the saved filter is a server predicate, so it reaches a saved item on any
        // page — the defect the client-side `filteredListings` predicate could not fix.
        watchlistOnly
      );
      /**
       * §T179: **one timeout, on the one request, beside §T177's `/api/stats` one.**
       *
       * The measured gap was that this fetch carried no signal at all, so a backend that accepted
       * the connection and then stalled left the reader waiting with nothing on screen saying
       * anything — and §T177 could not help, because its second cause is derived from a *finished*
       * `/api/stats` probe and `navigator.onLine` was `true`. The duration is a named constant in
       * `utils/feedError.ts`, so the suite pins it and the sentence names the same number instead
       * of a second literal.
       *
       * `AbortSignal.timeout()` rejects with a `DOMException` named `TimeoutError`, which the
       * `catch` below classifies as `timed-out` rather than `no-answer`: "the server never
       * answered" and "we stopped waiting" are two different facts, and §T177's card is explicit
       * that conflating two causes is how a banner starts lying.
       */
      const res = await apiFetchUrl(`${API_BASE}/api/listings?${params.toString()}`, {
        signal: AbortSignal.timeout(FEED_REQUEST_TIMEOUT_MS),
      });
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
          landed = true;
        }
        // §T135: the last argument is the `New (24h)` filter's own STATE, not a window. The pager's
        // denominator then carries that predicate only when the filter is on (the §T28 rule, so it
        // still divides the rows above), while the chip's own request asks for the 24-hour window
        // every time — the two questions are separate requests precisely so neither can answer for
        // the other.
        //
        // §T190: **`void`, not `await`.** This call is three more sequential requests (the pager's
        // count, the chip's, the price-drops read) and every number it writes has its own
        // `useState` setter — nothing below this line reads a value it returns, and it cannot
        // reject (its own `try`/`catch` swallows everything). Awaiting it made a page turn wait for
        // the COUNTS before `landed` was reported, and `gotoFeedPage` scrolls on `landed`, so the
        // rows were on screen for 2.2–2.7 s (measured: 375 px, 1280 px) before the page went back
        // up. The rows are the page; the counts are the pager's tail, and they land when they land.
        // The failure branch above still does NOT call this — §T179's rule is untouched.
        void refreshFeedWindowCount(brand, allTime, platform, q, newOnly);
      } else {
        /**
         * §T179: **the `else` this branch never had.** An HTTP 500 (or a 404, or a 502 from a
         * proxy) used to be skipped silently — the rows simply did not change and nothing said so,
         * which is the second of the card's three measured gaps. The status number is carried into
         * the sentence, because "the server answered 500" is a fact and "something went wrong" is
         * not (§T57).
         *
         * `refreshFeedWindowCount()` is deliberately NOT called here: it has its own
         * `if (!res.ok) return;`, so on a failing backend it would add three more requests whose
         * answers are all dropped. The strip already says what the reader needs.
         */
        setFeedError((prev) => recordFeedFailure(prev, { cause: "bad-status", status: res.status }));
        return false;
      }
      // §T179: a successful answer is authoritative — the condition is over, so the report goes.
      // Above the `return` so `landed` stays the §T160 signal it always was.
      setFeedError((prev) => clearFeedFailure(prev));
      // §T160: report landing so a page turn scrolls only when the new page is on screen.
      return landed;
    } catch (err) {
      /**
       * §T179: **the `catch` that used to reach only the console.** The classification is the pure
       * module's (`classifyFeedFailure()`), so `TimeoutError` from the `AbortSignal.timeout()`
       * above is a DIFFERENT fact from a DNS/refused/CORS failure and the strip says so.
       *
       * The `console.error` line stays: a developer reading the console should still see the raw
       * error. What changed is that the reader is no longer the only one not told.
       */
      console.error("Sync error:", err);
      setFeedError((prev) => recordFeedFailure(prev, { cause: classifyFeedFailure(err), status: null }));
      return false;
    } finally {
      setFeedLoading(false);
      checkBackendConnection();
    }
  };

  const gotoFeedPage = async (next: number) => {
    // §T191: **scroll FIRST, then load.** The owner, 2026-12-30: *"is it possible to scroll up
    // first and load. instead of waiting for next page to load before scrolling?"* So the scroll
    // is issued on the press, before the request, and the rows then arrive under the reader
    // who is already at the top of the listings.
    //
    // §T160's rule 1 (scroll only after the rows) is REVERSED here, and its premise was
    // measured rather than assumed: it said scrolling before the sync would aim at the old
    // page height. That is not what happens, because the target is the wrapper the grid is
    // drawn in, not the grid: `#feed-results` document top is the same whatever the page
    // holds. Measured at 375 px: docTop **203 px** on a 200-row page (10,874 px tall) and
    // **203 px** on a 37-row page (2,102 px tall). The scroll aims at that top, which does not
    // move; the old height was the grid height, which is below it.
    //
    // §T160's rule 2 (never scroll on a failed sync) is kept as a VERDICT rather than a
    // gate: the press has already moved the reader, so a turn that did not land must say so
    // where the reader now is, which is what `shouldRevealFailedTurn()` gates.
    scrollToBrandAnchor(FEED_RESULTS_ID);
    const landed = await syncListingsFromBackend(selectedBrand, { page: Math.max(0, next), append: false });
    if (shouldRevealFailedTurn(landed)) revealTurnFailure();
  };

  /**
   * §T179: **the one manual retry** — and it re-issues the SAME request, on purpose.
   *
   * It calls the existing `syncListingsFromBackend(selectedBrand, { page: feedPage, append: false })`
   * with exactly the arguments a page turn uses, so there is **one** call site for the feed request
   * (`feedError.test.ts` pins that) and no second fetch, no second retry loop and no second
   * `useEffect`. Nothing here is automatic: no timer, no backoff, no queue, no "sync when back
   * online" — §T177 put all of that out of scope and this card does not reopen it. A press is the
   * only thing that sends the request again.
   *
   * `feedLoading` is the in-flight flag the button is disabled on; it is set by
   * `syncListingsFromBackend()` itself, so a press during a page turn cannot double-send.
   */
  const retryFeed = () => {
    if (feedLoading) return;
    void syncListingsFromBackend(selectedBrand, { page: feedPage, append: false });
  };

  /** §T179: dismiss THIS attempt only — `dismissFeedFailure()` records the attempt number, so the
   *  next failure rises past it and shows again. Component state; nothing is persisted (§T95's
   *  rule, reused: a failed request is an event, not a stored preference). */
  const dismissFeedError = () => setFeedError((prev) => dismissFeedFailure(prev));

  /**
   * §T23 page-size selector. Changing the size changes the offset math, so the walk
   * restarts from page 1 rather than keeping a now-meaningless page index.
   */
  const handleFeedPageSizeChange = (next: number) => {
    // §T143: the same rule the reader applies, so a value the menu cannot produce is refused
    // here rather than stored. A legal size outside the offered set (a hand-edited `350`, or a
    // held `2000` on a phone) is still honoured: it is a *page* size the API serves, and the menu
    // keeps a slot for it (`pageSizeOptions()`), so refusing it would silently discard a choice.
    const size = isLegalPageSize(next) ? next : defaultPageSize(currentViewportWidth());
    setFeedPageSize(size);
    try {
      localStorage.setItem("fi_feed_page_size", String(size));
    } catch {
      // Private mode: the choice simply does not persist across reloads.
    }
    return syncListingsFromBackend(selectedBrand, { page: 0, pageSize: size, append: false });
  };

  /**
   * An explicit sort choice always beats the per-view default (`sortBy`) and is
   * remembered, so "Newest first" or "Unseen First" survives a reload
   * (§T23 acceptance c, §T20 acceptance a).
   */
  const handleSortChange = (next: FeedSortKey) => {
    setSortPref(next);
    try {
      localStorage.setItem("fi_sort_by", next);
    } catch {
      // Private mode: the choice simply does not persist across reloads.
    }
  };

  const toggleFeedAllTime = () => {
    const next = !feedAllTime;
    setFeedAllTime(next);
    try {
      localStorage.setItem(FEED_ALL_TIME_STORAGE_KEY, writeFeedAllTimePreference(next));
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
   * §T191: **a page turn that did not land says so where the reader now is.**
   *
   * §T160's second rule was "never scroll on a failed sync", because scrolling after a failure
   * "would move a reader who is still looking at the page they were on". The press has already
   * moved them (§T191 scrolls first), so the obligation inverts: the failure has to come to
   * them. This scrolls to the feed panel's top — where §T179's strip and §T177's banner mount —
   * and it is the SAME `scrollToBrandAnchor` call, so the reduced-motion rule and `scrollTarget()`
   * are not spelled a second time.
   *
   * The anchor is the panel rather than the strip: the panel's top is the same whether or not
   * the strip has rendered yet (measured: 61 px with the strip on screen, 69 px without), so the
   * reveal cannot aim at a box that does not exist yet and needs no timer or second render.
   */
  const revealTurnFailure = useCallback(() => {
    scrollToBrandAnchor(FEED_VIEW_ID);
  }, [scrollToBrandAnchor]);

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
   * `gotoFeedPage()`. (§T161: rows-per-page left the pager; the one select in `FilterBar`
   * drives the same `handleFeedPageSizeChange`.) Changing Next (or the window toggle) in
   * either instance runs the same handler and re-renders both. Nothing here is copied
   * into the pager, so no state can drift between the top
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
    // §T139: the one filter the pager cannot see, because it runs in the browser.
    hideNoCondition,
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
      {/* §T132 (F4): **two skip links, and they are the document's first focusable elements.**
          The §T127 critique measured `skipLink: 0` and a first Tab stop of the pager's `Next ›`,
          because `FeedPager` renders above the toolbar and the cards: a keyboard user had to walk
          the whole feed to reach the search box, and had to walk the header to reach anything.

          **What this does NOT do: reorder the DOM.** The pager comes first because that is where
          `FeedPager` sits in `App.tsx`, and whether it *should* is a layout decision with its own
          card — recorded as a follow-up, not done here. A skip link is the half that changes no
          layout, so it is the half this card takes.

          **`sr-only focus:not-sr-only`** — hidden at rest, painted when focused. Both halves are
          load-bearing: without `sr-only` it is a permanent row (a layout change, and every
          sighted reader pays for it), and without `not-sr-only` it is invisible to the sighted
          keyboard user, which is the original defect wearing a fix's clothes. `not-sr-only` is
          Tailwind's own static utility (`position:static; width:auto; height:auto; padding:0;
          margin:0; overflow:visible; clip-path:none; white-space:normal`) — checked in the built
          stylesheet, not assumed.

          11px is §T127's floor for functional text, and a skip link is functional text; the
          `focus-visible:ring` is the same emerald ring the rest of the header uses, so the focused
          link reads as the app's own control rather than a browser default. `bg-[#1b2230]` is the
          app's existing hover surface, so the painted link is legible without inventing a colour.

          `#feed-results` is a real, always-present target — a wrapper rendered on EVERY feed
          state (loading, empty, populated) — because a skip link into an element that only exists
          when rows do would move focus nowhere on an empty feed, which is worse than no link.
          `tabIndex={-1}` is what lets a fragment link move focus to a NON-interactive element;
          without it the browser scrolls and leaves focus behind.

          **They render only on the feed**, because both targets are feed-only: the search box
          lives in `FilterBar` and the results in the feed panel. A skip link present on the Brands
          page would point at an id that is not in the document — which is worse than no link, and
          is precisely why the pair is scoped to `DEFAULT_DESTINATION` rather than hoisted to every
          view. The tab-order problem the critique measured is the feed's: it is the only view that
          renders the pager above the toolbar. */}
      {selectedTab === DEFAULT_DESTINATION && (
        <>
          <a
            href="#input-listings-search"
            className="sr-only focus:not-sr-only focus:absolute focus:top-1 focus:left-1 focus:z-[60] focus:rounded-lg focus:bg-[#1b2230] focus:px-3 focus:py-2 focus:text-[11px] focus:font-semibold focus:text-slate-100 focus:ring-2 focus:ring-emerald-400/80 focus:outline-none"
          >
            Skip to search
          </a>
          <a
            href="#feed-results"
            className="sr-only focus:not-sr-only focus:absolute focus:top-1 focus:left-40 focus:z-[60] focus:rounded-lg focus:bg-[#1b2230] focus:px-3 focus:py-2 focus:text-[11px] focus:font-semibold focus:text-slate-100 focus:ring-2 focus:ring-emerald-400/80 focus:outline-none"
          >
            Skip to the feed
          </a>
        </>
      )}
      {/* §T130: the header is a COLUMN below `md` and a row at `md` and up.
          Measured reason, not a guess: with the chips on the first line at 375 px the header grew to
          96 px and the telemetry row (96 px tall, 3 lines) pushed *up* to `top: -16` and overlapped
          the row above it. Giving the chips their own line below `md` keeps the first line within
          the header's minimum height and lets the chips wrap in their own box, which is the shape
          §T46 was written for. T164 lowers only the feed minimum to 56px on phones / 64px at md;
          the 44px home target remains. At `md` and up the blocks share the line.

          §T153 (ask 3): **the first line is a row at every width.** The owner, 2026-12-14:
          *"the burger menu in mobiel needs to be moved back to the right."* Measured on the
          parent bundle at 375 px: `#btn-app-menu` sat at **left 62–104** — beside the tile,
          not at the row's right edge — because the column layout wrapped the title block onto
          its own flex line *before* the button. (§T147, which the brief names as the card that
          moved it left at every width, does not exist on `main`: no commit, no §2/§3 row, no
          card file; the leftward phone position is §T130's wrap, and the panel has been
          right-anchored since §T51.) The fix keeps §T130's two-line header below `md` — the
          title/telemetry block still wraps under the first line — but makes that first line
          `flex-row justify-between`, so the burger is its last item at the right edge at 375 px
          exactly as it already is at 1280 px. One control, one id, no width-conditional branch:
          the trigger's side now agrees with the panel's (`right-1 sm:right-3`) at every width,
          and §T141's bottom-right FAB remains a second trigger for the same menu (see the
          §T153 card). */}
      {/* §T160: plain block at every width; it scrolls away (owner: "should not float/be persistent"). §T157 sticky replaced §T141 FAB; the ruling rejects a FAB too, so none is resurrected. Skip links still land: #feed-results is in flow. */}
      <header className="border-b border-[#1f2430] bg-[#11141b]/90 backdrop-blur-md">
        <div className={`w-full px-2.5 sm:px-4 ${selectedTab === DEFAULT_DESTINATION ? "min-h-14 md:min-h-16" : "min-h-16 md:min-h-20"} flex flex-row flex-wrap ${headerCompact ? "" : "md:flex-nowrap md:items-center md:justify-between"}`}>
          {/* Title block = the way home (§T79), reduced to the tile by §T111.
              The 古I tile, the app name, the "Unified Multi-Platform" badge and the one-line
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
                (§T51/§T79's contract). It is now the 古I tile (§T149, was JDF), which was already `aria-hidden`
                decoration, so it keeps its size, its hover ring and its focus ring and simply
                becomes the thing you click.
              - the `<h1>` — one heading per page. The removal takes the *visible* wordmark, not
                the page title, so the heading keeps `aria-label="FuruIndex"` and the outline
                still says what `index.html` says. A page with no `<h1>` would be an accessibility
                regression, and this card does not take one.
              - an `sr-only` span carrying the wordmark *inside* the button, so the control's
                visible content ("古I", §T149) and its accessible name ("Go to the listings feed") are
                not the only two things a text-mode reader can find. The title is still rendered,
                just not painted.
              The `<h1>` wraps the button rather than the other way round: `h1` is where a page
              keeps its one heading, and a button is valid phrasing content inside it, while a
              heading inside a button is not. */}
          {/* The first line at 375 px: the tile/title and the menu share it. `md:contents` makes this
              wrapper disappear at `md`, so the three blocks become siblings of the header row there
              rather than nesting a row inside a row. */}
          {/* §T132 (F1): **the button owns its box.**
              The §T127 critique recorded `#btn-header-home` computing to 113 × 16 px with the
              `<h1>` clamping it. Two things had to be true for that, and only one of them was ever
              about the button's own class:

              1. the button declared no height at all — its box was whatever its content left,
                 i.e. the 44 px 古I tile plus `p-1`. That is 52 px *by accident of the tile*, not
                 by declaration, so a tile that ever shrinks would take the hit target with it.
                 §T132 answered with `min-h-11` (a 44 px floor); §T169 then *did* shrink the
                 tile, to 34 px, which is exactly the case that sentence predicted — see the
                 §T169 note below, where the floor moves to `min-h-12` (48 px).
              2. the `<h1>` was a `min-w-0` **flex item**, so the row could squeeze it narrower than
                 its own child — measured at 375 px: the `<h1>` was **33 px wide while the button
                 inside it painted 52 px**, i.e. the heading's box did not contain its own content.
                 `shrink-0` stops that. **`contents` was the other candidate the critique named and
                 is deliberately NOT used**: `display: contents` on a heading has a history of
                 dropping the element from the accessibility tree, and "Only one `<h1>` on the whole
                 page" is one of the strengths the same critique recorded. Trading a real heading
                 for a tidy box is the wrong side of that trade.

              **The box changes; the accessible name does not.** `aria-label`, `title`, the
              `aria-hidden` 古i tile and the `<h1>` all stay exactly as they were, and
              `navigation.test.ts` pins the pair together so a later edit cannot buy height with the
              name.

              **§T169 moved the floor from `min-h-11` to `min-h-12`.** `min-h-11` was chosen
              *because the tile was 44 px*; with the owner's 34 px badge the button's intrinsic
              height is 34 + 2×4 px of padding = 42, so the lockup line measured **44 px** (the
              old floor) and the bar fell under the owner's own 48 px minimum. At `min-h-12`
              the line is **48 px** exactly — the floor, not an estimate — the header stays
              **57 px at 320–639 and 65 px at 640+**, and the hit target gets *bigger*
              (44 → 48 px) while the badge gets smaller.

              **§T169 follow-up (2026-12-26) — the vertical padding is gone.** The owner:
              *"Make it Bigger by 25%, remove vertical padding in tile bar"*. `p-1` became
              `px-1 py-0`, so the badge is the line rather than the badge plus 8 px of air —
              which is what keeps the 25 %-bigger 42.5 px badge inside the owner's 48–52 px
              band instead of pushing the line to 50.5 px. `-m-1` becomes `-my-1`: the negative
              *vertical* margin stays, so the line's ceiling is still the `min-h-12` floor at
              **48 px** (the badge overflows the button box, which is allowed because `overflow`
              is visible). The horizontal half of the padding and its margin are untouched, so
              the lockup's left edge does not move. */}
          {/* §T156: the wrapper WRAPS. T153 made this row a row, and the row still put the
              burger between the logo and the title block because `order-last` on the title block
              rests on the row being able to WRAP — in a nowrap flex row `order-last` simply paints
              the title after the burger, i.e. line 1 read `古I | Menu | Unified Listings Feed`. With
              `flex-wrap` line 1 is the logo and the burger pinned to the edges by `justify-between`
              and line 2 is the title + telemetry block. `md:contents` still dissolves this wrapper
              at `md`, so the desktop layout is byte-identical. */}
          <div className={`flex flex-wrap items-center justify-between gap-2 min-w-0 flex-1 ${headerCompact ? "" : "md:contents"}`}>
          <h1 className="m-0 min-w-0 shrink-0" aria-label="FuruIndex">
            <button
              type="button"
              id="btn-header-home"
              onClick={() => goToDestination(DEFAULT_DESTINATION)}
              aria-label="Go to the listings feed"
              title="Go to the listings feed"
              className="group -my-1 px-1 py-0 min-h-12 rounded-xl flex items-center text-left bg-transparent cursor-pointer transition-colors hover:bg-[#181e2b] focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/80 focus-visible:ring-offset-2 focus-visible:ring-offset-[#11141b]"
              data-brand-pairing={BRAND_LOCKUP.pairing}
            >
              {/* §T169: the lockup — badge 古i + the wordmark FuruIndex, ONE hit target.
                  The three class lists come from `utils/brandLockup.ts`, the module that
                  rolls the pairing ONCE per page load, so the badge and the wordmark can
                  never disagree and a re-render can never flip them. Everything about the
                  numbers (the 25%-bigger box, gap, font sizes, and since §T187 the wordmark
                  shown at EVERY width — phones included — with the local 古 fallback in the
                  stack) is argued there, next to the strings.
                  `data-brand-pairing` is what a browser probe reads to log the roll once. */}
              <span className={BRAND_LOCKUP.containerClasses}>
                <span aria-hidden="true" className={BRAND_LOCKUP.badgeClasses}>
                  古i
                </span>
                {/* §T169: the wordmark is PAINTED again — §T111's `sr-only` span is gone — and
                    the button keeps `aria-label="Go to the listings feed"`, so the control's
                    accessible name is unchanged and is said ONCE: an `aria-label` overrides the
                    element's own content, so a reader hears the destination, not "古i FuruIndex".
                    The painted text is the page's name to a sighted reader; the heading above
                    (`<h1 aria-label="FuruIndex">`) is what tells a reader what page this is. */}
                <span className={BRAND_LOCKUP.wordmarkClasses}>FuruIndex</span>
              </span>
            </button>
          </h1>

          {/**
           * §T130 — **the page title, in the header**, and the telemetry beside it.
           *
           * The owner: *"Maybe we can move it and the page title to the header?"* The title used to
           * be a second bar (`#where-am-i`, ~36 px) whose only job was to name the view, one row
           * below a header that already states the app's name; it is now the header's own line, so
           * the bar is gone and the header is the one place that says *where you are*.
           *
           * **It is static text, not a button.** The same title was the trigger for the menu on that
           * bar; the header's `Menu` button beside this already is one, so a second trigger would be
           * a duplicate control with no new action. The label keeps `titleFor(selectedTab)`, which is
           * §T51's one source of names — no card-local copy of "Unified Listings Feed".
           *
           * **The chips are the Feed's, and the Feed's only.** `evidence` is produced by
           * `/api/listings/count` with the feed's own filters, so on Brands/Notifier/Options they
           * would be a number about a page you are not looking at — §T74's rule. They are therefore
           * rendered only on `DEFAULT_DESTINATION`, where the banner used to render them.
           */}
          <div
            className={`order-last w-full flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2 min-w-0 justify-start mx-0 py-0.5 sm:py-1 ${headerCompact ? "" : "md:order-none md:w-auto md:gap-3 md:flex-1 md:mx-4 md:py-0"}`}
          >
            {/* §T157: the feed view renders NO title — the owner: *"Remove unified listings
                feed title, but leave the other page titels alone."* Every other destination
                keeps its title from `titleFor()` (§T51's one source of names); the navigation
                label itself is untouched. */}
            {selectedTab !== DEFAULT_DESTINATION && (
              <span
                id="header-view-title"
                className="text-xs font-semibold text-slate-200 truncate shrink-0 md:max-w-none"
                data-testid="header-view-title"
              >
                {titleFor(selectedTab)}
              </span>
            )}
            {selectedTab === DEFAULT_DESTINATION && (
              <>
                {/* §T170: the decorative rule that used to open this fragment is **gone**. It was
                    a self-closing `<span aria-hidden="true">` sized 1 px wide, 16 px tall,
                    painted `bg-[#2b354c]`, and gated `hidden sm:block` — so it existed above
                    640 px and disappeared below it, which changed the row's ITEM COUNT at the
                    breakpoint and moved everything after it when the header compacted. The
                    owner: *"the divider seperating monogram and scan listings moves the next
                    row when compacted, it shouldbe removed."*
                    Three things this deliberately does not do:
                    (a) it adds no margin to "compensate" — the parent row already carries
                    `gap-1 sm:gap-2 md:gap-3`, and re-adding the space would be inventing a rule
                    back that nobody asked for;
                    (b) it touches no other separator — that span was the only separator
                    ELEMENT in `App.tsx`, and the one remaining `w-px` mention below is §T146's
                    prose about a rule that card already deleted;
                    (c) it leaves the Scan button, `Last pull`, the monogram tile, the burger and
                    the header's height exactly as they were.
                    Nothing is lost by the absence: the span was `aria-hidden`, so it carried no
                    name, no state and no meaning. */}
                {/* §T146: `evidence` no longer travels here. The two counted chips moved to the
                    filter panel — `<FilterBar filterCounts={…}>` below — and §T173 removed the
                    last thing that was left: the telemetry row itself.

                    **§T173 — the header's Scan trigger (and its `TelemetryChips` wrapper) is
                    GONE, and this fragment is now empty on purpose.** §T152 put Scan beside
                    `Last pull` here; §T162 moved it into the menu on phones and kept this copy on
                    desktop; the owner then unified the two: *"lets unify the scan listings in
                    desktop mode and mobile. have it in the burger menu."* Keeping this copy would
                    have meant **two** `#btn-scan-marketplaces` at 1280 px — the duplicate-control
                    defect §T99/§T121/§T141 each deleted — so the menu's row in `AppMenu` above is
                    now the only trigger at both widths, carrying the last-scan time as its
                    description. `TelemetryChips` is deleted rather than left unmounted (§T126).
                    The accepted cost is written where the row now lives: scanning is two clicks
                    on desktop (open the menu, press Scan) where it was one.

                    The fragment survives as the feed-only guard: everything in this block is
                    rendered only on `DEFAULT_DESTINATION`, which is §T74's rule for numbers about
                    the feed. Nothing is rendered from it right now. */}
              </>
            )}
          </div>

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
            {/* Burger (§T51): the six tabs, one entry each, in a menu.
                §T187 (owner, 2026-12-29): *"make the burger menu the heigh of the monogra
                text as well. it's off balance"*. Its height is now LOCKUP_HEIGHT_CLASSES —
                the SAME constant the badge box builds `h-[42.5px]` from (§T140/§T143's
                one-source rule), so the two cannot drift apart again. Before this the button
                had no height at all and `py-1.5` + the `w-4 h-4` icon measured **30 px**
                against the 42.5 px badge at both widths; `py-1.5` is therefore removed (the
                explicit height is the line, exactly as `py-0` did on the lockup button in
                §T169). `px-3`, the width, the border/colour, the `Menu` icon and the
                `hidden sm:inline` label are untouched.
                **`-my-1` is the other half, and it is §T169's own precedent.** Without it a
                42.5 px burger made the compact wrapper's two stacked lines (title block +
                8 px gap) measure 42.5 + 8 + 8 = **58.5 px**, i.e. the header grew **57 →
                59.5 px at 640–767 px only** (measured). `-my-1` pulls the button's MARGIN
                box back to 40.5 px (42.5 − 2), so the same 40 px line floor the home
                button's own `-my-1` sets still decides the line and the header is **57 px
                at 320–639 and 65 px at 640+**, unchanged from `main` at every measured
                width. */}
            <button
              type="button"
              id="btn-app-menu"
              onClick={() => setIsMenuOpen(open => !open)}
              aria-haspopup="menu"
              aria-expanded={isMenuOpen}
              aria-controls="app-menu"
              title="Open the menu"
              className={`inline-flex items-center gap-2 px-3 ${LOCKUP_HEIGHT_CLASSES} -my-1 rounded-lg text-xs font-semibold border transition-colors ${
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
          currency={currency}
          onSelectCurrencyTarget={handleSelectCurrencyTarget}
          chromeDisplayCompact={chromeRows.display}
          // §T119: the age of the rate for the currency the dropdown is set to, printed under it.
          // `rateInfo.updatedAt` is what the STORE last said, never a read-time stamp (§T57).
          rateUpdatedAt={rateInfo.updatedAt || null}
          rateAgeSeconds={rateAgeSeconds}
          rateFreshnessClass={rateFreshnessClass}
          // §T123 (b1): the refresh control beside the age line. `handleRefreshRate()` sends
          // `force_refresh=true` and keeps the previous number when it fails; the URL itself is
          // built in `utils/fxRefresh.ts` and pinned by `fxRateFreshness.test.ts`.
          onRefreshRate={handleRefreshRate}
          isRefreshingRate={isRefreshingRate}
          rateRefreshMessage={rateRefreshMessage}
          // §T173: the ONE Scan trigger, at both widths (the header's copy is gone). `lastPull` is
          // the `/api/scan/status` payload the app already polls, so the age line beside the button
          // words the server's own stamp through `describeLastPull()` — no new fetch, no new state.
          // Activating it closes the menu (`setIsMenuOpen(false)`, the same setter the scrim and
          // Escape use) *before* the scan starts, so §T142's history sync pops once.
          scanButton={(
            <ScanButton
              isScanning={scanProgress.isScanning}
              awaitingCaptcha={scanProgress.awaitingCaptcha !== null}
              lastPull={lastPull}
              onTriggerScan={() => {
                setIsMenuOpen(false);
                void handleTriggerScan();
              }}
            />
          )}
          // §T183 (owner, 2026-12-26): *"a button in burger for purge removed listings from
          // saved"*. It sits in the burger at every width, beside Scan, as its own `role="group"`
          // row. Two presses (a dry run, then the DELETE), and it reaches ONLY removed saves
          // past their 90-day window — an active save can never be touched (owner 2026-12-27:
          // *"only for non saved items"*).
          purgeRemoved={(
            <PurgeRemovedWatchlist
              purgeable={watchlistInfo.purgeable}
              retentionDays={watchlistInfo.removedRetentionDays}
              onAsk={() => void handlePurgeRemoved("ask")}
              onConfirm={() => void handlePurgeRemoved("confirm")}
              busy={purgeBusy}
              confirming={purgeConfirming}
              outcome={purgeOutcome}
            />
          )}
          // §T194: the two sign-outs and who is signed in. `onSignOut` /
          // `onSignOutEverywhere` are the gate's handlers (they call `POST /api/auth/logout`
          // and `/api/auth/logout-all` and then flip the auth state to signed-out, which
          // unmounts this whole component). "Sign out everywhere" asks first — see the
          // confirm strip inside `AppMenu`.
          onSignOut={() => {
            setIsMenuOpen(false);
            void onSignOut();
          }}
          onSignOutEverywhere={() => {
            setIsMenuOpen(false);
            void onSignOutEverywhere();
          }}
          signedInAs={user?.username}
        />
      )}

      {/* §T130 removed the where-am-I bar that stood here. It was ~36 px of chrome whose one job
          was to name the current view, one row below a header that already states the app's name —
          and the owner asked for the title and the telemetry to share the header instead: *"Maybe
          we can move it and the page title to the header?"* The name is now `#header-view-title`
          inside the `<header>`, sourced from the same `titleFor(selectedTab)`, and the row is gone.
          §T111b's rule still holds: the header states the view's NAME and no count — the pager
          prints the numbers, in the sentence that says what they count. */}

      {/* Main Container - Edge-to-edge layout with minimal side padding */}
      {/* T164: only the feed trims its top/bottom padding (4px phone / 8px sm); other pages
          keep §T156's existing 8px / 16px spacing. */}
      <main className={`w-full px-1.5 sm:px-3 ${selectedTab === DEFAULT_DESTINATION ? "py-1 sm:py-2" : "py-2 sm:py-4"}`}>
        {/* §T177: the ONE thing this app says about connectivity — and the ONE place it says it.
            It sits here, ABOVE the per-destination branches, rather than beside §T95/§T126 inside
            the feed, for a reason the card asks to be decided: those two banners are feed-only
            because a silent channel and a fallback price are statements about *the prices on this
            page*, and no other destination shows prices. Connectivity is not about a page — it is
            about the app. A failed write on Options, a brand pull on Brands and a scan from the
            burger menu all leave the device and all fail the same way, so a reader on Options
            needs the same sentence they would get on the feed. One mount, every destination; the
            card's phrase is "consider whether it belongs on every destination" and the answer is
            yes, because the causes are not page-local.
            Not dismissible, deliberately — see `OfflineBanner.tsx`'s header: the state ends by
            itself and a dismissed copy would hide the only explanation on screen. */}
        <OfflineBanner state={connectivity} />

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
            {/* §T179: ONE failed feed request, named, with the one manual retry. It sits BELOW
                §T177's banner (which is above the `selectedTab` branches and on every destination)
                and ABOVE the feed toolbar, for the two reasons its component's header argues:

                  - **Below §T177, and deferring to it.** When connectivity already explains the
                    failure — the browser reports no connection, or a request was caught failing —
                    this strip renders NOTHING (`describeFeedFailure()`'s deference rule, pinned by
                    `feedError.test.ts`), so one failure is never two sentences. When both could
                    speak, §T177's is the one the reader meets first.
                  - **Above the toolbar**, because the strip explains why the toolbar's page-size
                    select is greyed while a request is in flight (`pageSizeLoading={feedLoading}`)
                    — a reader staring at a dead control finds the sentence in the row above it,
                    not below the fold.
                  - **Feed-only**, unlike §T177: it names `/api/listings` and the page being turned,
                    which is a statement about *this feed*, not about the app.

                Dismissible for the session (§T95/§T126's shape, argued in the component's header):
                a failed request is an EVENT that ends when a retry succeeds, not a standing
                condition — and the dismissal is recorded against one monotonic `attempt`, so it
                can never hide a NEW failure. */}
            <FeedErrorStrip
              state={feedError}
              connectivity={connectivity}
              onRetry={retryFeed}
              onDismiss={dismissFeedError}
              retrying={feedLoading}
            />

            {/* §T183: the saved listings the rescan's removal rule marked gone are **reported**
                here instead of vanishing. It sits beside the other three feed banners — the
                watchlist is shown in the feed's Saved view and the star is on the cards, so the
                feed is the one surface both live on, and this card adds no new page. NOT
                dismissible, deliberately: it is news about the user's own list, and a ✕ would
                hide the only explanation the app gives. The words, labels and ids are
                `utils/watchlist.ts`'s, pinned by `watchlist.test.ts`. */}
            <WatchlistRemovedBanner
              payload={watchlistPayload}
              removalMisses={watchlistInfo.removalMisses}
              onResave={() => void handleRemovedWatchlist("resave")}
              onForget={() => void handleRemovedWatchlist("forget")}
              busy={watchlistRemovedBusy}
            />

            <ScanBanner
              progress={scanProgress}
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
              // §T120: `captchaPolicy` and `onToggleCaptchaPolicy` used to be passed here.
              // The toggle they fed is deleted, so the props went with it. `captchaPolicy`
              // is still held in state — it is the server's answer, adopted by the poll —
              // but nothing renders it as a control and nothing here may write it.
              blockedTargets={scanProgress.blockedTargets}
              // §T68/§T130/§T173: still passed — the stale strip in this banner is a sentence about
              // the feed below, worded from the same payload the menu's Scan age line reads
              // (`describeLastPull()`), so the two cannot disagree about one row.
              lastPull={lastPull}
              // §T130: `evidence` left this call — the chips they feed are rendered by
              // the filter panel (§T146) and, until §T173, the header. §T129 had already
              // removed `totalListings={listings.length}` (the `Indexed` chip's 600) and the two
              // page-shaped memos; nothing computed from the loaded rows may reach a count.
            />

            {/* Filter & Search Bar */}
            <FilterBar
              // §T142: the sheet's open/closed state is OURS now, so it can be a history layer.
              // One boolean, one setter, one panel — the same value the trigger, the click-outside
              // and Escape have always written; only its home moved.
              categoryMenuOpen={filtersOpen}
              onCategoryMenuOpenChange={setFiltersOpen}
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
              // §T181: the brand list's display language, from App state so the Options card's
              // radios change the option labels here without a reload.
              brandLanguage={brandLanguage}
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
              // §T144: the panel's four switches read the SAME four booleans the toolbar chips
              // already read, so the panel is a second VIEW of one state, never a second state.
              // §T153: `allTime` + `onToggleAllTime` are also the chip row's own pair (§T137's pair,
              // moved up), so chip, panel and the one writer (`setFeedAllTime`) cannot disagree.
              allTime={feedAllTime}
              onToggleAllTime={toggleFeedAllTime}
              // §T153 (ask 2): the age and retention ceiling the chip's tooltip composes — the
              // same two facts the pager toggle carried until this card moved it up here.
              windowAge={feedWindowAge}
              retentionDays={retentionDays}
              soldFilter={soldFilter}
              onToggleSoldFilter={toggleSoldFilterPref}
              // §T189: the `Sold last` display option - a switch beside the sold one, and an ORDER the
              // server applies (`?sold_last=true`), never a client comparator.
              soldLast={soldLast}
              onToggleSoldLast={toggleSoldLastPref}
              soldCount={soldCount}
              // §T146: the two counts the header used to carry, moved beside the switches they
              // produce. ONE producer (`filterCounts()` in `utils/bannerStats.ts`, off the same
              // `bannerEvidence` the old chips read) and ONE render site (the panel's two rows) —
              // the owner's *"just move it, not copy/dupilcate"*. `evidence` is no longer passed
              // to the header, so a count cannot be painted twice.
              filterCounts={filterCounts(bannerEvidence)}
              // §T151: restored for DESKTOP only (FilterBar's !compactOnly spans); the values are
              // the pre-§T144 ones -- unseen among loaded rows, seenIds the server's set (§T96).
              unseenCount={listings.filter(it => !isSeen(it, seenIds)).length}
              seenCount={seenIds.length}
              // §T157: the Mark-all-seen count and handler are **not passed to the toolbar any
              // more**. The toolbar's copy was removed so the pager frame's right edge is the
              // single `MarkAllSeenButton` render (`FooterSeenSlot`, fed by `feedPagerProps` — the
              // same `filteredListings.length` and `handleMarkAllSeen`).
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
              // §T143: the *rendered* view, not the choice — a phone pins compact — plus the
              // flag that disables the two buttons which cannot be reached below `PHONE_MAX_WIDTH`.
              viewMode={activeViewMode}
              chromeRows={chromeRows}
              compactOnly={compactOnly}
              onSelectViewMode={setViewMode}
              gridColumns={gridColumns}
              onGridColumnsChange={handleGridColumnsChange}
              compactColumns={compactColumns}
              onCompactColumnsChange={handleCompactColumnsChange}
              platformTotals={feedPlatformTotals}
              allTotal={feedAllTotal}
              platformScanStates={scanProgress.platforms}
              // §T161: the rows-per-page select's owner moves here — ONE control, in the
              // Display sheet in mobile chrome and beside the view controls in desktop chrome.
              // Same handler (`handleFeedPageSizeChange`, the one writer), same live width
              // (`windowWidth`, so the offered set follows a resize §T151), same loading
              // flag the pager select was disabled with. Nothing about paging changed.
              pageSize={feedPageSize}
              pageSizeViewportWidth={windowWidth}
              pageSizeLoading={feedLoading}
              onPageSizeChange={handleFeedPageSizeChange}
            />

            {/* The pager is ONE component rendered twice (§T41): the same bar sits above and
                below the listings grid, because a 600-row page is taller than any viewport
                and a control that only exists at the top cannot be reached from the bottom
                of the list. Both instances are fed by the single feedPage / feedPageSize /
                feedLoading state below, so they cannot disagree about the page.
                Page 1 at 600 rows is the pre-paging first paint; the size is a *page* size,
                not a cap on reachable listings (§T17, page size + platform scoping §T23). */}
            <FeedPager id="feed-pager" className="mb-2" pager={feedPagerProps} pageSizeViewportWidth={windowWidth} compactOnly={compactOnly} pageSizeInSheet={chromeRows.display} />

            {/* §T52 introduced this because the pill counted rows the grid dropped. §T70 fixed
                the cause (a spelling-insensitive, umbrella-aware brand filter), so what is left
                is paging: the window holds more rows than this page. The wording says that,
                because claiming otherwise would explain a true number with a false reason. */}
            {unlistedByBrandWindow > 0 && (
              <div
                id="brand-window-gap"
                className="mb-2 px-3 py-1.5 rounded-xl bg-amber-950/40 border border-amber-600/40 text-xs text-amber-200 flex items-start gap-2"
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

            {/* §T144: **the `Active filters:` row used to sit here, and it is deleted.**
                The owner, 2026-12-14: *"remove the footer pills entirely. Yes, only the count for
                those buttons."* and *"No we don&#39;t need the filters at the bottom as well. Only at
                the top. (this also goes for the Desktop version)"*.

                It is a DELETION, not a move: the four aggregate filters now live at the TOP of the
                filter dropdown at every width (`FilterBar.tsx`, §T144), so re-rendering them here
                would rebuild the row this card removed. **Three capabilities went with it, and all
                three are recorded in `docs/tasks/T144.md` rather than silently dropped:** each
                pill&#39;s `x` cleared exactly one filter from the bottom of the page (that control
                now exists only where the filter lives: the toolbar chip and the panel row); the
                row&#39;s `#btn-clear-all-filters` (`Reset all`) went with it, so there is no longer a
                single press that clears every filter; and the `Hiding Seen (n)` pill carried
                §T96&#39;s persistence sentence in its `title`, which no longer renders anywhere.
                What still does the job: each switch itself, the panel&#39;s own `Clear all` (the
                three field rows only) and the empty state&#39;s `Clear All Filters`.

                **Nothing else moved.** `handleMarkAllSeen`, the Undo offer (§T111), the seen set
                (§T96), `soldCount`&#39;s predicate and the `Hiding Sold` rule are untouched — the
                Undo lives on `MarkAllSeenButton` in the footer pager (§T157 removed the toolbar
                copy), which is why deleting these pills cannot take it with them. */}

            {/* §T132 (F4): the feed's skip target.
                A `tabIndex={-1}` wrapper around **every** feed state — loading, empty and
                populated — so the "Skip to the feed" link always lands on something real. If the
                id lived on the grid it would be absent exactly when the grid is empty, and a skip
                link into a missing id moves focus nowhere: worse than no link at all.
                `focus:outline-none` is deliberate and is NOT the "focus must be visible" defect in
                reverse: the *link* keeps its ring while it is focused, and this element only ever
                receives focus programmatically from that link (it is not in the tab order), so a
                ring on it would be a third focus indicator for one press. */}
            <div id="feed-results" tabIndex={-1} className="focus:outline-none">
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
                    // §T138: the same rule as "Reset all" above — a reset restores the default,
                    // and the default hides nothing. Two paths, one constant.
                    setHideNoCondition(DEFAULT_HIDE_NO_CONDITION);
                    setSoldFilter(DEFAULT_SOLD_FILTER);
                    // §T189: the clear-all reset restores the default order too (off).
                    setSoldLast(DEFAULT_SOLD_LAST);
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
                {activeViewMode === "compact" && (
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
                        onOpenDetail={handleOpenDetail}
                        isWatchlisted={isWatchlisted(item, watchlist)}
                        isRemoved={isRemovedWatchlisted(item, removedWatchlistKeysMemo)}
                        onToggleWatchlist={handleToggleWatchlist}
                        showSave={!compactOnly}
                      />
                    ))}
                  </div>
                )}

                {/* 2. Visual Grid View (Square image, action buttons, dynamic user-selected columns) */}
                {activeViewMode === "grid" && (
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
                        isRemoved={isRemovedWatchlisted(item, removedWatchlistKeysMemo)}
                        onToggleWatchlist={handleToggleWatchlist}
                        onOpenDetail={handleOpenDetail}
                        isSeen={isSeen(item, seenIds)}
                        onToggleSeen={handleToggleSeen}
                      />
                    ))}
                  </div>
                )}

                {/* 3. Dense List View */}
                {activeViewMode === "list" && (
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
                        isRemoved={isRemovedWatchlisted(item, removedWatchlistKeysMemo)}
                        onToggleWatchlist={handleToggleWatchlist}
                        onOpenDetail={handleOpenDetail}
                        isSeen={isSeen(item, seenIds)}
                        onToggleSeen={handleToggleSeen}
                      />
                    ))}
                  </div>
                )}
              </>
            )}
            </div>
            {/* /§T132 `#feed-results` */}

            {/* §T41: the SAME pager, below the grid. A 600-row page is taller than any
                viewport, so Next used to be reachable only by scrolling back to the top.
                Same `feedPagerProps` object as the top bar — same feedPage, same
                gotoFeedPage(), same disabled logic — so the two cannot disagree. Own DOM
                id (`feed-pager-bottom`) so `#feed-pager` still means the top bar. §T161:
                neither bar carries a rows-per-page select any more — the one control is
                `#select-feed-page-size` in `FilterBar` — so the footer's right edge is
                free for its Mark-all copy at every width. */}
            <FeedPager id="feed-pager-bottom" className="mt-4" pager={feedPagerProps} pageSizeViewportWidth={windowWidth} compactOnly={compactOnly} pageSizeInSheet={chromeRows.display} />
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
                {/* §T132 (F2): the Catalog page's filter was the last placeholder-only field in
                    the app — the same defect the critique measured on the feed, on a surface the
                    detector never scans (it reads one URL). §T127 fixed its *contrast*; this card
                    gives it a NAME. `sr-only`, so the box looks exactly as it did, and the
                    placeholder below stays as the hint. The id is new only because a label needs
                    something to point at, and the input had none. */}
                <label htmlFor="input-catalog-search" className="sr-only">
                  Filter brands
                </label>
                <input
                  type="text"
                  id="input-catalog-search"
                  placeholder="Filter brands (e.g. Yohji, Mihara Yasuhiro, Beautiful People)..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="w-full pl-9 pr-4 py-2 bg-[#141822] border border-[#232938] rounded-md text-sm text-slate-200 placeholder-slate-400 focus:outline-none focus:border-blue-500"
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
                              {/* §T127: this row's message ("the reason a row was refused") — raised to 11px. The
                                shade stays `slate-500`: it is a *secondary note* beside a row that
                                already states its state in colour, which is the "inactive/secondary
                                register" the brief says to leave. */}
                              {row.url && row.message && (
                                <p className="text-[11px] text-slate-500 mt-0.5">{row.message}</p>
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
                                  /* §T127: "last pulled" is a date a reader reads — 11px; shade stays slate-500
                                  (secondary note beside a row that already states its state). */
                                  className="text-[11px] text-slate-500 mt-0.5"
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
                                  /* §T127: the server's own sentence per non-idle pull state (a `role="status"`/`"alert"`
                                    line) — content, 11px. */
                                  className={`text-[11px] mt-0.5 break-words ${state === "failed" ? "text-rose-300" : "text-slate-400"}`}
                                >
                                  {pullLabel.detail || pullLabel.text}
                                </p>
                              )}
                              {state === "idle" && blocker && (
                                <p className="text-[11px] mt-0.5 text-slate-500 break-words">{blocker}</p>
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
          <Suspense fallback={<PageFallback label="Notifier" />}>
            {/* §T95: a save bumps `notifierHealthRevision`, so the banner and the badge clear
                the moment the credential is stored — no reload, and no stale warning. §T178
                only wrapped it: the prop and the view are unchanged, the CODE is deferred. */}
            <NotifierPanel onSettingsChanged={() => setNotifierHealthRevision((n) => n + 1)} />
          </Suspense>
        )}

        {/* ========================================================================= */}
        {/* VIEW: BRANDS (§T74) — the catalogue as a table the user owns. The list,   */}
        {/* the add form with the live per-platform URL preview, and a delete that    */}
        {/* states its counts. Editing and per-platform overrides are §T75.           */}
        {/* ========================================================================= */}
        {/* §T86: the page tells the feed's brand dropdown when it has written a brand, so the
                new one is in the menu without an app reload (acceptance c). */}
        {selectedTab === "brands" && (
          <Suspense fallback={<PageFallback label="Brands" />}>
            <BrandsPage onBrandsChanged={handleBrandsChanged} />
          </Suspense>
        )}

        {/* ========================================================================= */}
        {/* VIEW: TRACK AN ITEM (§T99) — the add-listing-by-URL form, as a page.      */}
        {/* It was a modal opened by a header button; the user asked for it to be a   */}
        {/* menu destination instead, so the form moved here and the button went.     */}
        {/* The five draft values and the submit handler are still `App.tsx`'s, so    */}
        {/* the behaviour is the dialog's — only the container changed.              */}
        {/* ========================================================================= */}
        {selectedTab === "track" && (
          <Suspense fallback={<PageFallback label="Track Item URL" />}>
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
          </Suspense>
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
        {/* §T178: Options is one of the four DEFERRED destinations. The guard is unchanged (§T51/
            §T142 own the routing), the page component is the one `App.tsx` lazy-loads, and the
            wait is drawn on the panel surface every card on this page already uses — copied from
            `options-appearance`'s own class string, not invented for this one screen. The state
            stays here: `theme`, `backendStatus`, the CAPTCHA fields and `showSolvePanel` are the
            app's, because the status poll writes them while the reader is on the feed (§T112's
            auto-open) and `applyTheme` runs on the app's theme. */}
        {selectedTab === "options" && (
          <Suspense fallback={<PageFallback label="Options" />}>
            <OptionsPage
              theme={theme}
              onSelectTheme={handleSelectTheme}
              // §T181: the brand list's display language — App owns the value, the page offers
              // the three radios, and the change reaches the feed with no reload (§T178's seam).
              brandLanguage={brandLanguage}
              onSelectBrandLanguage={handleSelectBrandLanguage}
              backendStatus={backendStatus}
              onCheckBackend={checkBackendConnection}
              scanProgress={scanProgress}
              captchaPolicy={captchaPolicy}
              captchaVncUrl={captchaVncUrl}
              captchaDisplay={captchaDisplay}
              showSolvePanel={showSolvePanel}
              onAckCaptcha={handleAckCaptcha}
              onCancelCaptcha={handleCancelCaptcha}
              onOpenSolvePanel={() => setShowSolvePanel(true)}
              onCloseSolvePanel={() => setShowSolvePanel(false)}
            />
          </Suspense>
        )}

      </main>

      {/* §T141 FAB stays removed; §T157 sticky header gone (§T160, owner ruling above). One #btn-app-menu in the plain header, no second trigger. */}

      {/* Item Detail Modal */}
      <ListingDetailModal
        item={selectedItemForDetail}
        currency={currency}
        exchangeRate={exchangeRate}
        // §T126: the modal is where a buyer decides, so the marker matters most here.
        rateKnown={rateInfo.rateKnown}
        isWatchlisted={selectedItemForDetail ? isWatchlisted(selectedItemForDetail, watchlist) : false}
        isRemoved={
          selectedItemForDetail
            ? isRemovedWatchlisted(selectedItemForDetail, removedWatchlistKeysMemo)
            : false
        }
        onToggleWatchlist={handleToggleWatchlist}
        isSeen={selectedItemForDetail ? isSeen(selectedItemForDetail, seenIds) : false}
        onToggleSeen={handleToggleSeen}
        onClose={() => setSelectedItemForDetail(null)}
      />

    </div>
  );
}
