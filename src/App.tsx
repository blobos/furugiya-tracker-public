/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo, useRef } from "react";
import { 
  MASTER_CATALOG, 
  BrandEntry, 
  buildMercariUrl, 
  buildRakutenUrl 
} from "./data/catalog";
import { INITIAL_LISTINGS } from "./data/seedListings";
import { hydrateDisabledPlatforms, isPlatformDisabled } from "./data/platformPolicy";
import { PLATFORM_CONFIGS } from "./data/platforms";
import { ListingItem, PlatformType, ProductCategory, ListingCategory, ScanProgress, ScanStatusPayload, PlatformScanStatus, ViewMode, Currency, FeedSortKey, FeedWindowCount } from "./types";
import { compareListedDesc, countListedDates, interleaveByBrand } from "./utils/interleave";
import { toFeedSortKey } from "./utils/sortOptions";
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
import { RetentionSettings } from "./components/RetentionSettings";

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
import { calculateDiscount } from "./utils/formatters";
import {
  queryLiveExchangeRate,
  getCachedExchangeRate,
  nextCurrencyInCycle,
  readTargetCurrency,
  saveTargetCurrency,
  secondsSince,
  type LiveRateResult,
} from "./utils/exchangeRate";
import { describeCategorySelection, matchesCategoryFilter } from "./utils/productCategories";
import { CURRENCY_LABELS, CURRENCY_OPTIONS } from "./utils/currencyPairs";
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
import {
  AppDestination,
  DEFAULT_DESTINATION,
  destinationFor,
  destinationsInGroup,
  MENU_GROUPS,
  selectedMenuEntry,
  titleFor,
} from "./utils/navigation";
import { 
  Search, 
  ExternalLink, 
  Copy, 
  Check, 
  Terminal, 
  Layers, 
  ShoppingBag, 
  SlidersHorizontal,
  ArrowUpRight,
  Sparkles,
  RefreshCw,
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
  AlertTriangle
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
        <span className="font-mono px-1">
          Page {page + 1}
          {totalPages !== null ? ` of ${totalPages}` : ""}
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
 * The icon each destination carries in the burger menu (§T51).
 *
 * Same icons the tabs used, so the menu reads as the tab bar re-homed rather than
 * as a new surface. Kept here, not in `navigation.ts`, because that module is the
 * data half the test suite imports and this is JSX.
 */
const DESTINATION_ICONS: Record<AppDestination, React.ReactNode> = {
  feed: <Sparkles className="w-4 h-4" />,
  catalog: <ShoppingBag className="w-4 h-4" />,
  builder: <SlidersHorizontal className="w-4 h-4" />,
  targets: <Layers className="w-4 h-4" />,
  notifier: <Bell className="w-4 h-4" />,
  python: <Terminal className="w-4 h-4" />,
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
   * version (re-check, and the local-setup jump) lives in Options (§T51), so the
   * footer answers "is this a stand-alone build?" without offering a control the
   * user did not open the menu for.
   */
  backendConnected: boolean;
  backendChecking: boolean;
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
                    {isCurrent && <CurrentTag />}
                  </button>
                );
              })}
            </div>
          );
        })}

        {/* The moved backend chip's *information*, minus its controls (§T51):
            re-checking and the local-setup jump are in Options. */}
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

  // Watchlist State
  const [watchlist, setWatchlist] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem("jdf_watchlist");
      return saved ? JSON.parse(saved) : ["lst-01", "lst-03"];
    } catch {
      return ["lst-01", "lst-03"];
    }
  });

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
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedPlatform, setSelectedPlatform] = useState<PlatformType | "all">("all");
  const [selectedBrand, setSelectedBrand] = useState("all");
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
  // JPY); `currencyTarget` is the setting for the other side (Options → Currency, or the
  // select beside the toolbar control) and `currency` is what is being viewed in right now.
  // `readTargetCurrency()`/`saveTargetCurrency()` own the persistence and the migration of
  // the pre-§T53 `jdf_currency` view toggle.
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
  const rateAgeSeconds = secondsSince(rateInfo.updatedAt);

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

  // Track Previously Viewed / Seen Items (Stored in localStorage and synced)
  const [seenIds, setSeenIds] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem("jdf_seen_items");
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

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

  // Persist seen items & hide viewed preference
  useEffect(() => {
    localStorage.setItem("jdf_seen_items", JSON.stringify(seenIds));
  }, [seenIds]);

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

  // Mark / Toggle an item as seen
  const handleToggleSeen = (id: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setSeenIds(prev => {
      const isAlreadySeen = prev.includes(id);
      return isAlreadySeen ? prev.filter(item => item !== id) : [...prev, id];
    });

    // Notify backend if available
    fetch(`${API_BASE}/api/items/${id}/view`, { method: "POST" }).catch(() => {});
  };

  // Mark all current visible items as viewed
  const handleMarkAllSeen = () => {
    const visibleIds = filteredListings.map(it => it.id);
    setSeenIds(prev => {
      const combined = new Set([...prev, ...visibleIds]);
      return Array.from(combined);
    });
  };

  // Clear viewed history
  const handleClearSeen = () => {
    setSeenIds([]);
    localStorage.removeItem("jdf_seen_items");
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
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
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
  // Real timestamp of the last time listings were pulled from the marketplaces.
  // Null means we don't know yet (e.g. backend not connected / no scan recorded).
  const [lastPulledAt, setLastPulledAt] = useState<Date | null>(null);

  // Query Builder State
  const [qbPlatform, setQbPlatform] = useState<"mercari" | "rakuten">("mercari");
  const [qbBrandName, setQbBrandName] = useState("Mihara Yasuhiro");
  const [qbBrandIds, setQbBrandIds] = useState("16517");
  const [qbCategory, setQbCategory] = useState("3088");
  const [qbKeyword, setQbKeyword] = useState("Mihara Yasuhiro");
  const [qbExclude, setQbExclude] = useState("裸石, ラフシモンズ, ブローチ, タイピン, リング, todayful, hugo");
  const [qbSort, setQbSort] = useState<"date" | "price">("date");
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  // Sync with LocalStorage
  useEffect(() => {
    localStorage.setItem("jdf_watchlist", JSON.stringify(watchlist));
  }, [watchlist]);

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

  const handleToggleWatchlist = (id: string) => {
    setWatchlist(prev => 
      prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
    );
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

  // §T52: does this brand+platform window promise rows the grid cannot show?
  //
  // `feedPlatformTotals` is the pill count (server-side, over the whole window);
  // `dedupedListings` is what the page actually holds. A row filed under a
  // `brand_name` the catalogue filter does not expect -- a store's own spelling
  // ("commedesgarcons", "コムデギャルソン") -- is *counted* by the pill and then
  // filtered out client-side, which is exactly the 2026-11-11 report: "number
  // shown, no listings". The write path now files canonical labels; this is the
  // honest read for the rows already stored, until the backfill card runs.
  const unlistedByBrandWindow = useMemo(() => {
    if (selectedBrand === "all") return 0;
    const counted =
      selectedPlatform === "all" ? feedAllTotal : feedPlatformTotals[selectedPlatform];
    if (typeof counted !== "number") return 0;
    return Math.max(0, counted - dedupedListings.length);
  }, [selectedBrand, selectedPlatform, feedAllTotal, feedPlatformTotals, dedupedListings]);

  // Filter & Sort listings
  const filteredListings = useMemo(() => {
    const term = searchTerm.toLowerCase().trim();
    const now = new Date().getTime();

    const rows = dedupedListings.filter(item => {
      // Platform filter
      if (selectedPlatform !== "all" && item.platform !== selectedPlatform) {
        return false;
      }

      // Brand filter
      if (selectedBrand !== "all" && item.brandName !== selectedBrand) {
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

      // Watchlist filter
      if (watchlistOnly && !watchlist.includes(item.id)) {
        return false;
      }

      // Hide already seen/viewed items
      if (hideViewed && seenIds.includes(item.id)) {
        return false;
      }

      // §T54 sold filter. Default is `'show'`, under which this keeps EVERY row — sold
      // listings are price history the user asked to keep. `'hide'` drops only rows the
      // source positively reported as sold; an unknown `isSold` survives, because hiding
      // something we cannot prove is sold would shrink the feed for no reason.
      if (!matchesSoldFilter(item, soldFilter)) {
        return false;
      }

      // Search term
      if (term) {
        const matchesTitle = item.title.toLowerCase().includes(term);
        const matchesBrand = item.brandName.toLowerCase().includes(term);
        const matchesJp = item.japaneseTitle?.toLowerCase().includes(term);
        const matchesSeller = item.sellerName?.toLowerCase().includes(term);
        const matchesNotes = item.notes?.toLowerCase().includes(term);
        if (!matchesTitle && !matchesBrand && !matchesJp && !matchesSeller && !matchesNotes) {
          return false;
        }
      }

      return true;
    });

    // §T23 brand round-robin: "the newest row of each brand, then the next of each".
    // It is a reordering, not a pairwise comparator, so it cannot live in the `.sort()`
    // below -- and it is the only thing that spreads a scan batch across the page, since
    // `first_seen_at` is discovery time (one target = one burst). The page *composition*
    // comes from `get_recent_listings()`, which ranks rows per brand for the same reason.
    if (sortBy === "brand-roundrobin") {
      return interleaveByBrand(rows);
    }

    // §T20 "Listed: Newest first": the marketplace's own posted date, falling back to
    // `firstSeenAt` on rows that have none (most rows today -- the value shipped
    // 2026-10-28, and Rakuten / consignment cards never expose one). The fallback keeps the
    // order total and honest: a blank `postedAt` is neither ancient nor brand new, it just
    // ranks where the scan found it. Comparator lives in `utils/interleave.ts` with the
    // rest of the feed orderings so it can be unit-tested without a DOM.
    if (sortBy === "listed-desc") {
      return rows.sort(compareListedDesc);
    }

    return rows.sort((a, b) => {
      if (sortBy === "date-desc") {
        // "Newest found": discovery time only. Kept separate from `listed-desc` on purpose
        // -- after §T20 there are two honest answers to "what is new", and merging them
        // would hide which one the user is looking at.
        return new Date(b.firstSeenAt).getTime() - new Date(a.firstSeenAt).getTime();
      }
      if (sortBy === "unseen-first") {
        const aSeen = seenIds.includes(a.id) ? 1 : 0;
        const bSeen = seenIds.includes(b.id) ? 1 : 0;
        if (aSeen !== bSeen) return aSeen - bSeen; // unseen (0) floats to top
        return new Date(b.firstSeenAt).getTime() - new Date(a.firstSeenAt).getTime();
      }
      if (sortBy === "price-asc") {
        return a.price - b.price;
      }
      if (sortBy === "price-desc") {
        return b.price - a.price;
      }
      if (sortBy === "discount-desc") {
        const discA = calculateDiscount(a.originalPrice, a.price) || 0;
        const discB = calculateDiscount(b.originalPrice, b.price) || 0;
        return discB - discA;
      }
      return 0;
    });
  }, [dedupedListings, searchTerm, selectedPlatform, selectedBrand, selectedCategories, selectedCondition, selectedSize, priceDropOnly, newOnly, watchlistOnly, hideViewed, hideNoCondition, soldFilter, seenIds, sortBy, watchlist]);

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
  const handleTriggerScan = async () => {
    if (scanProgress.isScanning) return;

    // Refresh real-time exchange rate on each check/scan
    refreshExchangeRate();

    const BASE = API_BASE;
    const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

    setScanProgress({
      isScanning: true,
      currentPlatform: "Contacting local Python backend...",
      progressPercent: 5,
      itemsFound: listings.length,
      newCount: newTodayCount,
      priceDropCount: priceDropsCount
    });

    // 1. Kick off the scan.
    try {
      // Ask for the headed, human-solvable browser when CAPTCHA help is on: a
      // headless browser shows the human nothing, so a challenge could only be
      // skipped. The backend launches it onto CAPTCHA_DISPLAY (Xvfb via vnc.sh).
      const scanParams = new URLSearchParams();
      if (captchaPolicy) {
        scanParams.set("allow_captcha", "true");
        scanParams.set("headed", "true");
      }
      const scanUrl = scanParams.toString()
        ? `${BASE}/api/scan?${scanParams.toString()}`
        : `${BASE}/api/scan`;
      const res = await fetch(scanUrl, { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (res.status === 409 || body.status === "busy") {
        setScanProgress(p => ({ ...p, isScanning: false, currentPlatform: "Backend: scan already running." }));
        return;
      }
      if (res.status === 200 && body.status === "started") {
        // scan started — fall through to polling
      } else {
        throw new Error(body?.message || `HTTP ${res.status}`);
      }
    } catch (err: any) {
      setScanProgress(p => ({
        ...p,
        isScanning: false,
        currentPlatform: `Backend not reachable (start python_app): ${err?.message ?? err}`
      }));
      return;
    }

    // 2. Poll backend progress until it finishes, or until the safety cap trips.
    //    A full scan takes 35-85 minutes (258 targets, most of it inside a browser),
    //    so the old 10-minute cap fired mid-scan and then reported "Completed"
    //    while the backend was still working.
    const deadline = Date.now() + 180 * 60 * 1000;
    let finished = false;
    while (Date.now() < deadline) {
      await sleep(1500);
      try {
        const st: ScanStatusPayload | null = await (await fetch(`${BASE}/api/scan/status`)).json();
        // Same mapper as the persistent mount poll (src/utils/scanStatus.ts) so a
        // browser refresh can never disagree with this loop. §T30: the interim
        // per-platform source is passed in, and `mapScanStatus` only uses it when the
        // backend does not report `platforms` itself.
        if (st) lastScanStatusRef.current = st;
        if (st?.progress) setScanProgress(p => mapScanStatus(st, p.itemsFound, scanFallbackRef.current));
        if (!st?.is_running) {
          finished = true;
          break;
        }
      } catch {
        // backend briefly unreachable while scanning — keep polling
      }
    }

    // 3. Reload the freshly-scanned real listings from the backend. §T30: a sweep is
    //    exactly when `last_scanned_at` and the row counts move, so re-read the
    //    per-platform evidence too — otherwise the coverage strip would keep saying
    //    "never scanned" about a platform this very scan just visited.
    await syncListingsFromBackend(selectedBrand);
    await refreshScanFallbackPlatforms();
    setScanProgress(p => ({
      ...p,
      // Only claim completion when the backend actually stopped running.
      isScanning: !finished,
      currentPlatform: finished
        ? "Completed"
        : "Backend scan still running — press the refresh button to pull new listings"
    }));
    setLastPulledAt(new Date());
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

    const syncScanStatus = async () => {
      try {
        const st: ScanStatusPayload | null = await (await fetch(`${BASE}/api/scan/status`)).json();
        if (cancelled || !st) return;
        lastScanStatusRef.current = st;
        if (typeof st.captcha_policy === "boolean") setCaptchaPolicy(st.captcha_policy);
        if (typeof st.vnc_url === "string") setCaptchaVncUrl(st.vnc_url);
        if (typeof st.display === "string") setCaptchaDisplay(st.display);
        const prog = st.progress;
        // §T30: a backend that reports `platforms` but no `progress` still gets its
        // coverage rendered — the two fields are independent.
        if (prog || Array.isArray(st.platforms)) {
          // is_running stays false for a challenge raised by a separate worker.py
          // process, so this cannot fake a scan — it only surfaces the challenge.
          // §T30: same fallback argument as the trigger loop, so the two polls can
          // only differ by their sample time (T14's rule).
          setScanProgress(p => mapScanStatus(st, p.itemsFound, scanFallbackRef.current));
          const pending = prog.awaiting_captcha;
          if (pending?.token && autoOpenedCaptchaRef.current !== pending.token) {
            autoOpenedCaptchaRef.current = pending.token;
            setShowSolvePanel(true);
          }
        }
      } catch {
        // backend down — keep the last known state
      }
    };

    syncScanStatus();
    const timer = window.setInterval(syncScanStatus, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  // On mount, and whenever the brand or platform selection changes, (re)load the feed
  // from the local Python backend. §T23: the platform is part of the query now, so the
  // pill no longer filters a mixed page client-side.
  useEffect(() => {
    syncListingsFromBackend(selectedBrand, { page: 0, append: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedBrand, selectedPlatform]);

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
    try {
      const [targetsRes, countRes] = await Promise.all([
        fetch(`${API_BASE}/api/targets`),
        fetch(`${API_BASE}/api/listings/count?days=all`),
      ]);
      if (!targetsRes.ok || !countRes.ok) return;
      const targets = await targetsRes.json();
      const counts = await countRes.json();
      if (!Array.isArray(targets)) return;
      scanFallbackRef.current = platformScanStatesFromTargets(
        targets as Array<{ platform?: string | null; last_scanned_at?: string | null }>,
        (counts as FeedWindowCount | null)?.by_platform ?? {},
        lastScanStatusRef.current?.progress?.blocked_targets
      );
      // Re-run the *existing* mapper so this path cannot classify on its own.
      const last = lastScanStatusRef.current;
      if (last) setScanProgress(p => mapScanStatus(last, p.itemsFound, scanFallbackRef.current));
    } catch {
      // Backend briefly unreachable — keep the last known platform states.
    }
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
        // Show the time the most recent successful scan completed (from the
        // backend's scan_runs telemetry), so the banner reflects real history.
        const lastRun = (stats as any)?.last_run;
        if (lastRun?.completed_at) {
          setLastPulledAt(new Date(lastRun.completed_at));
        } else if (lastRun?.started_at) {
          setLastPulledAt(new Date(lastRun.started_at));
        }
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
    platform: PlatformType | "all" = selectedPlatform
  ) => {
    try {
      const params = new URLSearchParams({ days: allTime ? "all" : "30" });
      if (brand !== "all") params.set("brand", brand);
      // §T23: the pager pages the *view*, not the mixed feed. With a platform selected
      // this is that platform's own total (mercari -> 7,171 -> "Page X of 12"), which is
      // what makes "loaded / available" honest in a single-platform view.
      if (platform !== "all") params.set("platform", platform);
      const res = await fetch(`${API_BASE}/api/listings/count?${params.toString()}`);
      if (!res.ok) return;
      const data: Partial<FeedWindowCount> = await res.json();
      if (typeof data?.total === "number") setFeedTotal(data.total);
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
    } = {}
  ) => {
    const page = Math.max(0, opts.page ?? 0);
    const allTime = opts.allTime ?? feedAllTime;
    const append = opts.append ?? false;
    const pageSize = opts.pageSize ?? feedPageSize;
    const platform = opts.platform ?? selectedPlatform;
    try {
      setBackendStatus(prev => ({ ...prev, checking: true }));
      setFeedLoading(true);
      // T17: page through the whole retained window instead of one capped slice.
      // `per_platform_limit=0` lifts the per-platform cap, `offset` walks the fair
      // union (page 2 is disjoint from page 1) and `days=all` reaches the 180-day
      // retention window. 600 stays the default page size, so the first paint is
      // unchanged; §T23 lets the user pick 1,200 / 2,000 instead.
      const params = new URLSearchParams({
        days: allTime ? "all" : "30",
        limit: String(pageSize),
        offset: String(page * pageSize),
        per_platform_limit: "0",
      });
      if (brand !== "all") params.set("brand", brand);
      // §T23: the pill used to be a client-side filter over the 600 rows already in
      // memory (120 of them mercari), so a platform view could never see more than one
      // page of that platform. Ask the backend for the platform instead; the server
      // ranks rows per brand, so one brand cannot own the page either.
      if (platform !== "all") params.set("platform", platform);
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
        }
        await refreshFeedWindowCount(brand, allTime, platform);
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
    setIsAddModalOpen(false);
    setNewCustomUrl("");
    setNewCustomTitle("");
  };

  const handleCopy = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedUrl(text);
    setTimeout(() => setCopiedUrl(null), 2000);
  };

  const handlePresetSelect = (brandName: string) => {
    const b = MASTER_CATALOG.find(x => x.name === brandName);
    if (!b) return;
    setQbBrandName(b.name);
    setQbBrandIds(b.mercariBrandIds || "");
    setQbCategory(b.defaultCategoryId || "");
    setQbKeyword(b.keyword || "");
    setQbExclude(b.exclude || "");
  };

  const generateBuilderUrl = () => {
    if (qbPlatform === "mercari") {
      const params = new URLSearchParams();
      if (qbBrandIds) params.set("brand_id", qbBrandIds);
      if (qbCategory) params.set("category_id", qbCategory);
      if (qbKeyword) params.set("keyword", qbKeyword);
      if (qbExclude) params.set("exclude_keyword", qbExclude);
      if (qbSort === "price") {
        params.set("sort", "price");
        params.set("order", "asc");
      } else {
        params.set("sort", "created_time");
        params.set("order", "desc");
      }
      return `https://jp.mercari.com/search?${params.toString()}`;
    } else {
      const q = qbKeyword || qbBrandName;
      const encoded = encodeURIComponent(`"${q}"`);
      const s = qbSort === "price" ? "2" : "4";
      const cat = qbCategory || "551177";
      return `https://search.rakuten.co.jp/search/mall/${encoded}/${cat}/?s=${s}`;
    }
  };

  const filteredBrands = MASTER_CATALOG.filter(b => {
    const term = searchTerm.toLowerCase();
    return (
      b.name.toLowerCase().includes(term) ||
      b.japaneseName.includes(term) ||
      (b.mercariBrandIds && b.mercariBrandIds.includes(term)) ||
      (b.defaultCategoryId && b.defaultCategoryId.includes(term)) ||
      (b.notes && b.notes.toLowerCase().includes(term))
    );
  });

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
  };

  return (
    <div id="app-root" className="min-h-screen bg-[#0b0c10] text-[#f1f5f9] font-sans antialiased selection:bg-blue-600 selection:text-white">
      {/* Sticky App Header */}
      <header className="border-b border-[#1f2430] bg-[#11141b]/90 backdrop-blur-md">
        <div className="w-full px-2.5 sm:px-4 h-16 sm:h-20 flex items-center justify-between">
          <div className="flex items-center gap-4">
            <div className="w-11 h-11 rounded-xl bg-gradient-to-br from-slate-800 to-slate-950 border border-slate-700/80 flex items-center justify-center font-serif text-lg font-bold tracking-widest text-slate-100 shadow-md">
              JDF
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="font-serif text-lg md:text-xl font-bold tracking-wider text-slate-100">
                  JAPANESE DESIGNER TRACKER
                </h1>
                <span className="text-[10px] px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 font-mono font-medium tracking-wide">
                  Unified Multi-Platform
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Picture, Price, Direct Link & Date Added across Mercari, Rakuten & Consignment
              </p>
            </div>
          </div>

          {/* Header actions (§T51).
              The pink box this card removed held three unrelated controls in one
              row: a backend status chip, "Track Item URL", and "Local Venv Setup".
              Of the three, only the second is a per-session user action, so it is
              the only one left here — and it keeps its exact behaviour
              (`setIsAddModalOpen(true)`), its id and its plus icon. The backend
              chip and the venv jump moved to Options, which the menu reaches; the
              chip is also still one hover away in the menu footer's status dot. */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              id="btn-add-custom-listing"
              onClick={() => setIsAddModalOpen(true)}
              title="Add a single listing by URL to the unified feed"
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-[#181e2b] hover:bg-[#232b3d] border border-[#2b354c] text-slate-200 transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Track Item URL</span>
              <span className="sm:hidden">Track</span>
            </button>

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
        />
      )}

      {/* Where-am-I bar. §T51 replaced a 44px tab bar with this ~36px line, which
          still answers "which view is this?" when the menu is shut — the one thing
          the tabs did that a burger menu cannot do by existing. The feed's pill
          count is kept (it is the live row count the tab printed); the other views
          print their label only. */}
      <div className="border-b border-[#1f2430] bg-[#0e1118]/80 backdrop-blur-md">
        <div className="w-full px-2.5 sm:px-4 py-2 flex items-center gap-2 min-w-0">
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
          {selectedTab === "feed" && (
            <span className="px-2 py-0.5 text-[11px] font-mono rounded-full bg-blue-500/20 text-blue-300 shrink-0">
              {filteredListings.length}
            </span>
          )}
          {selectedTab === "catalog" && (
            <span className="px-2 py-0.5 text-[11px] font-mono rounded-full bg-slate-700/40 text-slate-300 shrink-0">
              {MASTER_CATALOG.length}
            </span>
          )}
        </div>
      </div>

      {/* Main Container - Edge-to-edge layout with minimal side padding */}
      <main className="w-full px-1.5 sm:px-3 py-4">
        {/* ========================================================================= */}
        {/* PRIMARY VIEW: UNIFIED LISTINGS FEED (Photo, Price, Link, Date Added)      */}
        {/* ========================================================================= */}
        {selectedTab === "feed" && (
          <div id="unified-feed-view">
            {/* Live Scan & Telemetry Banner */}
            {/* In-UI solve surface: the live (noVNC) view of the scan's own browser, so
                the human solves the challenge on the very session the scan is using. */}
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

            <ScanBanner
              progress={scanProgress}
              onTriggerScan={handleTriggerScan}
              onAckCaptcha={handleAckCaptcha}
              awaitingCaptcha={scanProgress.awaitingCaptcha}
              onOpenSolve={() => setShowSolvePanel(true)}
              captchaPolicy={captchaPolicy}
              onToggleCaptchaPolicy={handleToggleCaptchaPolicy}
              blockedTargets={scanProgress.blockedTargets}
              totalListings={listings.length}
              newCount={newTodayCount}
              priceDropCount={priceDropsCount}
              lastPulledAt={lastPulledAt}
              exchangeRate={exchangeRate}
            />

            {/* Filter & Search Bar */}
            <FilterBar
              searchTerm={searchTerm}
              onSearchChange={setSearchTerm}
              selectedPlatform={selectedPlatform}
              onSelectPlatform={setSelectedPlatform}
              selectedBrand={selectedBrand}
              onSelectBrand={setSelectedBrand}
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
              unseenCount={listings.filter(it => !seenIds.includes(it.id)).length}
              seenCount={seenIds.length}
              onMarkAllAsViewed={handleMarkAllSeen}
              currency={currency}
              onToggleCurrency={handleToggleCurrency}
              currencyTarget={currencyTarget}
              onSelectCurrencyTarget={handleSelectCurrencyTarget}
              exchangeRate={exchangeRate}
              onRefreshExchangeRate={refreshExchangeRate}
              isFetchingRate={isFetchingRate}
              rateSource={rateInfo.source}
              rateAgeSeconds={rateAgeSeconds}
              rateStale={rateInfo.stale}
              rateError={rateInfo.error ?? null}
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

            {/* §T52: the window's count and the grid disagree. The pill is honest (the
                rows exist) but they are filed under a spelling the catalogue does not
                list, so this view drops them. Say it, instead of leaving "number shown,
                no listings" to be diagnosed from scratch again. */}
            {unlistedByBrandWindow > 0 && (
              <div
                id="brand-window-gap"
                className="mb-4 px-3 py-2 rounded-xl bg-amber-950/40 border border-amber-600/40 text-xs text-amber-200 flex items-start gap-2"
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  {unlistedByBrandWindow.toLocaleString()} listing
                  {unlistedByBrandWindow === 1 ? " is" : "s are"} counted for{" "}
                  <strong>{selectedBrand}</strong> but filed under a store's own spelling of the
                  brand, so they are not shown here. New scans file the catalogue spelling; the
                  stored rows are a separate backfill (§T52).
                </span>
              </div>
            )}

            {/* Active Filter Indicators if any */}
            {(selectedPlatform !== "all" || selectedBrand !== "all" || selectedCategories.length > 0 || selectedCondition !== "all" || selectedSize !== "all" || priceDropOnly || newOnly || watchlistOnly || hideViewed || hideNoCondition || searchTerm) && (
              <div className="flex items-center gap-2 mb-4 text-xs text-slate-400 flex-wrap">
                <span>Active filters:</span>
                {hideViewed && (
                  <span className="px-2 py-0.5 rounded bg-purple-950/80 border border-purple-500/50 text-purple-200 flex items-center gap-1">
                    <span>Hiding Seen ({seenIds.length})</span>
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
                {watchlistOnly && (
                  <span className="px-2 py-0.5 rounded bg-amber-950/70 border border-amber-500/40 text-amber-300">
                    Watchlist Only
                  </span>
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
                    setSearchTerm("");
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
                  {hideViewed && seenIds.length > 0
                    ? `You have hidden ${seenIds.length} seen items. Turn off "Hide Seen" to view them again.`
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
                    setSearchTerm("");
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
                        isSeen={seenIds.includes(item.id)}
                        onToggleSeen={handleToggleSeen}
                        onOpenDetail={(it) => {
                          setSelectedItemForDetail(it);
                          if (!seenIds.includes(it.id)) {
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
                        isWatchlisted={watchlist.includes(item.id)}
                        onToggleWatchlist={handleToggleWatchlist}
                        onOpenDetail={(it) => {
                          setSelectedItemForDetail(it);
                          if (!seenIds.includes(it.id)) {
                            handleToggleSeen(it.id);
                          }
                        }}
                        isSeen={seenIds.includes(item.id)}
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
                        isWatchlisted={watchlist.includes(item.id)}
                        onToggleWatchlist={handleToggleWatchlist}
                        onOpenDetail={(it) => {
                          setSelectedItemForDetail(it);
                          if (!seenIds.includes(it.id)) {
                            handleToggleSeen(it.id);
                          }
                        }}
                        isSeen={seenIds.includes(item.id)}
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
          <div>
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

              <div className="text-xs text-slate-400">
                All Mercari links enforce <span className="text-slate-200 font-mono">sort=created_time&order=desc</span> (Newest Arrivals)
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredBrands.map((brand) => {
                const mercariLink = buildMercariUrl(brand, "date");
                const rakutenLink = buildRakutenUrl(brand, "date");

                return (
                  <div
                    key={brand.id}
                    className="p-5 rounded-lg bg-[#141822] border border-[#232938] hover:border-slate-600 transition-all flex flex-col justify-between gap-4"
                  >
                    <div>
                      <div className="flex items-start justify-between">
                        <div>
                          <h3 className="font-semibold text-base text-slate-100">
                            {brand.name}
                          </h3>
                          <p className="text-xs text-slate-400 mt-0.5 font-jp">
                            {brand.japaneseName}
                          </p>
                        </div>
                        {brand.defaultCategoryId && (
                          <span className="text-[11px] px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono">
                            Cat {brand.defaultCategoryId}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap gap-1.5 mt-3">
                        {brand.mercariBrandIds && (
                          <span className="text-[11px] px-2 py-0.5 rounded bg-blue-500/10 border border-blue-500/20 text-blue-300 font-mono">
                            ID: {brand.mercariBrandIds}
                          </span>
                        )}
                        {brand.keyword && (
                          <span className="text-[11px] px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/20 text-emerald-300 font-mono">
                            KW: {brand.keyword}
                          </span>
                        )}
                        {brand.exclude && (
                          <span className="text-[11px] px-2 py-0.5 rounded bg-rose-500/10 border border-rose-500/20 text-rose-300 font-mono">
                            Excl: {brand.exclude}
                          </span>
                        )}
                      </div>

                      {brand.notes && (
                        <p className="text-xs text-slate-400 mt-2 italic">
                          {brand.notes}
                        </p>
                      )}
                    </div>

                    <div className="pt-3 border-t border-[#1f2430] flex items-center gap-2">
                      <a
                        href={mercariLink}
                        target="_blank"
                        rel="noreferrer"
                        className="flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 px-3 rounded bg-[#e11d48] hover:bg-[#be123c] text-white text-xs font-semibold transition-colors"
                      >
                        Mercari Newest
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </a>
                      <a
                        href={rakutenLink}
                        target="_blank"
                        rel="noreferrer"
                        className="flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 px-3 rounded bg-[#bf1722] hover:bg-[#991b1b] text-white text-xs font-semibold transition-colors"
                      >
                        Rakuten (Used)
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </a>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ========================================================================= */}
        {/* TAB 3: QUERY BUILDER                                                      */}
        {/* ========================================================================= */}
        {selectedTab === "builder" && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
            <div className="p-6 rounded-lg bg-[#141822] border border-[#232938]">
              <h2 className="text-lg font-bold text-slate-100 mb-1 flex items-center gap-2">
                <SlidersHorizontal className="w-5 h-5 text-blue-400" />
                Query Generator
              </h2>
              <p className="text-xs text-slate-400 mb-6">
                Assemble compliant search query URLs with exact parameter encoding.
              </p>

              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                    Target Marketplace
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      onClick={() => setQbPlatform("mercari")}
                      className={`py-2 px-3 rounded text-xs font-semibold border ${
                        qbPlatform === "mercari"
                          ? "bg-rose-600/20 border-rose-500 text-rose-300"
                          : "bg-[#1a202c] border-[#2d3748] text-slate-400"
                      }`}
                    >
                      Mercari Japan
                    </button>
                    <button
                      onClick={() => setQbPlatform("rakuten")}
                      className={`py-2 px-3 rounded text-xs font-semibold border ${
                        qbPlatform === "rakuten"
                          ? "bg-red-600/20 border-red-500 text-red-300"
                          : "bg-[#1a202c] border-[#2d3748] text-slate-400"
                      }`}
                    >
                      Rakuten Japan (Cat 551177)
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                    Load Catalog Preset
                  </label>
                  <select
                    onChange={(e) => handlePresetSelect(e.target.value)}
                    className="w-full py-2 px-3 bg-[#1a202c] border border-[#2d3748] rounded text-sm text-slate-200 focus:outline-none focus:border-blue-500"
                  >
                    <option value="">-- Select from 50 Brands --</option>
                    {MASTER_CATALOG.map(b => (
                      <option key={b.id} value={b.name}>{b.name} ({b.japaneseName})</option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">Brand Name</label>
                    <input
                      type="text"
                      value={qbBrandName}
                      onChange={(e) => setQbBrandName(e.target.value)}
                      className="w-full py-2 px-3 bg-[#1a202c] border border-[#2d3748] rounded text-xs text-slate-200"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">Category ID</label>
                    <input
                      type="text"
                      value={qbCategory}
                      onChange={(e) => setQbCategory(e.target.value)}
                      className="w-full py-2 px-3 bg-[#1a202c] border border-[#2d3748] rounded text-xs text-slate-200 font-mono"
                    />
                  </div>
                </div>

                {qbPlatform === "mercari" && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">Mercari Brand IDs (comma separated)</label>
                    <input
                      type="text"
                      value={qbBrandIds}
                      onChange={(e) => setQbBrandIds(e.target.value)}
                      className="w-full py-2 px-3 bg-[#1a202c] border border-[#2d3748] rounded text-xs text-slate-200 font-mono"
                    />
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">Search Keyword</label>
                  <input
                    type="text"
                    value={qbKeyword}
                    onChange={(e) => setQbKeyword(e.target.value)}
                    className="w-full py-2 px-3 bg-[#1a202c] border border-[#2d3748] rounded text-xs text-slate-200"
                  />
                </div>

                {qbPlatform === "mercari" && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">Negative / Exclude Keywords</label>
                    <input
                      type="text"
                      value={qbExclude}
                      onChange={(e) => setQbExclude(e.target.value)}
                      className="w-full py-2 px-3 bg-[#1a202c] border border-[#2d3748] rounded text-xs text-slate-200"
                    />
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">Sort Mode</label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      onClick={() => setQbSort("date")}
                      className={`py-1.5 px-3 rounded text-xs font-medium border ${
                        qbSort === "date"
                          ? "bg-blue-600/20 border-blue-500 text-blue-300"
                          : "bg-[#1a202c] border-[#2d3748] text-slate-400"
                      }`}
                    >
                      Newest Arrivals
                    </button>
                    <button
                      onClick={() => setQbSort("price")}
                      className={`py-1.5 px-3 rounded text-xs font-medium border ${
                        qbSort === "price"
                          ? "bg-blue-600/20 border-blue-500 text-blue-300"
                          : "bg-[#1a202c] border-[#2d3748] text-slate-400"
                      }`}
                    >
                      Price: Low to High
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Generated Output */}
            <div className="p-6 rounded-lg bg-[#141822] border border-[#232938] flex flex-col justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-200 mb-2">Compiled Search URL</h3>
                <div className="p-4 bg-[#0c0d10] border border-[#232938] rounded font-mono text-xs text-blue-300 break-all leading-relaxed">
                  {generateBuilderUrl()}
                </div>
              </div>

              <div className="pt-6 border-t border-[#1f2430] flex gap-3">
                <button
                  onClick={() => handleCopy(generateBuilderUrl())}
                  className="flex-1 py-2.5 px-4 rounded bg-[#1f293d] hover:bg-[#28354f] text-slate-200 text-xs font-semibold flex items-center justify-center gap-2 border border-[#334155]"
                >
                  {copiedUrl === generateBuilderUrl() ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
                  <span>{copiedUrl === generateBuilderUrl() ? "Copied!" : "Copy Generated URL"}</span>
                </button>
                <a
                  href={generateBuilderUrl()}
                  target="_blank"
                  rel="noreferrer"
                  className="flex-1 py-2.5 px-4 rounded bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center justify-center gap-2"
                >
                  <span>Open in Browser</span>
                  <ExternalLink className="w-4 h-4" />
                </a>
              </div>
            </div>
          </div>
        )}

        {/* ========================================================================= */}
        {/* TAB 4: TARGETS OVERVIEW                                                   */}
        {/* ========================================================================= */}
        {selectedTab === "targets" && (
          <div className="space-y-6">
            <div className="p-6 rounded-lg bg-[#141822] border border-[#232938]">
              <h2 className="text-lg font-bold text-slate-100 mb-1 flex items-center gap-2">
                <Layers className="w-5 h-5 text-purple-400" />
                Ingested Targets Partition (221 Bookmarks)
              </h2>
              <p className="text-xs text-slate-400 mb-6">
                All 221 search bookmark links extracted from your browser bookmarks partition into the target database.
              </p>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="p-4 rounded bg-[#0c0d10] border border-[#232938]">
                  <h3 className="text-xs font-bold text-rose-400 uppercase tracking-wider mb-2">Mercari Japan (142)</h3>
                  <p className="text-xs text-slate-400 mb-3">
                    Filtered by brand IDs, category constraints (3088, 2, 394), and strict exclusion rules.
                  </p>
                  <div className="text-[11px] font-mono text-slate-400 space-y-1">
                    <div>• Yohji Yamamoto (10 lines)</div>
                    <div>• Comme des Garçons (10 lines)</div>
                    <div>• Beautiful People, Vivienne Westwood MAN, Mihara Yasuhiro</div>
                  </div>
                </div>

                <div className="p-4 rounded bg-[#0c0d10] border border-[#232938]">
                  <h3 className="text-xs font-bold text-red-400 uppercase tracking-wider mb-2">Rakuten (Used 551177) (48)</h3>
                  <p className="text-xs text-slate-400 mb-3">
                    Targeted directly at Rakuten used fashion stores and certified consignment merchants.
                  </p>
                  <div className="text-[11px] font-mono text-slate-400 space-y-1">
                    <div>• Category 551177 enforced</div>
                    <div>• Exact phrase quoted matches</div>
                    <div>• Sort order = 4 (Newest)</div>
                  </div>
                </div>

                <div className="p-4 rounded bg-[#0c0d10] border border-[#232938]">
                  <h3 className="text-xs font-bold text-purple-400 uppercase tracking-wider mb-2">Consignment Stores (31)</h3>
                  <p className="text-xs text-slate-400 mb-3">
                    Specialty archival shops: Kindal, Trefac Style, Vector Park, Bazzstore. 2nd Street and RAGTAG are parked until the T1 egress work lands.
                  </p>
                  <div className="text-[11px] font-mono text-slate-400 space-y-1">
                    <div>• kindal.com / tf-style.com</div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ========================================================================= */}
        {/* TAB 5: NOTIFIER (TASKS.md §T19 — channels, trigger matrix, dispatch log)   */}
        {/* ========================================================================= */}
        {selectedTab === "notifier" && <NotifierPanel />}

        {/* ========================================================================= */}
        {/* VIEW: OPTIONS (§T51) — the pink box's diagnostics given their own page.    */}
        {/* Backend status and Local Venv Setup were header buttons, on screen and    */}
        {/* competing with the feed for attention, for information a user checks     */}
        {/* occasionally. They live here now, one menu click away. "Track Item URL"   */}
        {/* stayed in the header because it is a per-session action — see §T51.       */}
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

            <div className="p-5 rounded-xl bg-[#141824] border border-[#232a3b] space-y-3">
              <h3 className="text-xs font-bold text-slate-300 uppercase tracking-wider font-mono">
                Local setup
              </h3>
              <p className="text-xs text-slate-400 max-w-3xl">
                How the React dashboard and the Python/Playwright crawler fit together, and the
                step-by-step walkthrough for running the backend on this machine.
              </p>
              <button
                type="button"
                id="btn-options-local-setup"
                onClick={() => setSelectedTab("python")}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white transition-colors shadow-sm"
              >
                <Terminal className="w-3.5 h-3.5" />
                Local Venv Setup
              </button>
            </div>

            {/* §T53: the currency the toolbar's pair control converts INTO. JPY stays the
                base because that is what prices are stored in, so only the other side of
                the pair is a setting. Same state as `#select-currency-target` in the
                filter bar — one setting, two places to reach it. */}
            <div className="p-5 rounded-xl bg-[#141824] border border-[#232a3b] space-y-3">
              <h3 className="text-xs font-bold text-slate-300 uppercase tracking-wider font-mono">
                Currency
              </h3>
              <p className="text-xs text-slate-400 max-w-3xl">
                Prices are stored in Japanese Yen (JPY) and converted for display. Pick the
                currency to convert INTO; the toolbar button then switches between ¥ JPY and
                that currency in one click, showing the live rate for the pair.
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <label htmlFor="select-options-currency-target" className="text-xs text-slate-300">
                  Convert JPY to
                </label>
                <select
                  id="select-options-currency-target"
                  value={currencyTarget}
                  onChange={(e) => handleSelectCurrencyTarget(e.target.value as Currency)}
                  className="bg-[#131722] border border-[#232a3b] text-slate-200 text-xs rounded-xl px-3 py-1.5 focus:outline-none focus:border-blue-500 cursor-pointer"
                >
                  {CURRENCY_OPTIONS.filter((code) => code !== "JPY").map((code) => (
                    <option key={code} value={code}>
                      {CURRENCY_LABELS[code]}
                    </option>
                  ))}
                </select>
                <span className="text-[11px] font-mono text-emerald-300">
                  1 JPY = {exchangeRate.toFixed(4)} {currencyTarget}
                </span>
              </div>
              <p className="text-[11px] text-slate-500">
                Rates are queried from the local backend, then open.er-api.com, and cached per
                currency pair — so switching currencies never shows the previous pair's rate.
              </p>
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

        {/* ========================================================================= */}
        {/* TAB 6: PYTHON PLAYWRIGHT VENV SUITE & LOCAL SETUP WALKTHROUGH              */}
        {/* ========================================================================= */}
        {selectedTab === "python" && (
          <div className="space-y-6">
            {/* Architecture Overview Card */}
            <div className="p-6 rounded-xl bg-[#141824] border border-[#232a3b]">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[#21283b] pb-5 mb-5">
                <div>
                  <h2 className="text-lg font-bold text-slate-100 flex items-center gap-2">
                    <Terminal className="w-5 h-5 text-emerald-400" />
                    Local Python Backend &amp; Playwright Crawler Walkthrough
                  </h2>
                  <p className="text-xs text-slate-400 mt-1 max-w-2xl">
                    Understand how the modern React dashboard and the Python/FastAPI automated crawler connect, and follow the step-by-step guide to run everything on your local machine.
                  </p>
                </div>

                {/* Connection Status Badge */}
                <div className="flex items-center gap-2">
                  <div className={`px-3 py-1.5 rounded-lg border text-xs font-mono flex items-center gap-2 ${
                    backendStatus.connected 
                      ? 'bg-emerald-950/80 border-emerald-500/50 text-emerald-300' 
                      : 'bg-slate-900/80 border-slate-700 text-slate-300'
                  }`}>
                    <span className={`w-2 h-2 rounded-full ${backendStatus.connected ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'}`} />
                    <span>{backendStatus.connected ? "FastAPI Online (:8080)" : "Local Backend Offline"}</span>
                  </div>

                  <button
                    type="button"
                    onClick={checkBackendConnection}
                    disabled={backendStatus.checking}
                    className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium flex items-center gap-1.5 shadow-sm transition-colors"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${backendStatus.checking ? 'animate-spin' : ''}`} />
                    <span>Test Ping</span>
                  </button>
                </div>
              </div>

              {/* Architecture Explainer Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
                <div className="p-4 rounded-lg bg-[#0d1017] border border-[#1f2638]">
                  <div className="flex items-center gap-2 text-xs font-bold text-blue-400 uppercase tracking-wider mb-2">
                    <Sparkles className="w-4 h-4" />
                    <span>1. Modern Frontend (React + Vite)</span>
                  </div>
                  <p className="text-xs text-slate-300 leading-relaxed">
                    Provides the visual interface you are currently viewing: unified picture cards, condition descriptions, compact image-overlay mode, multi-platform filtering (Mercari, Rakuten, Consignment), and currency conversion. It consumes data from the local FastAPI REST API or local storage.
                  </p>
                </div>

                <div className="p-4 rounded-lg bg-[#0d1017] border border-[#1f2638]">
                  <div className="flex items-center gap-2 text-xs font-bold text-emerald-400 uppercase tracking-wider mb-2">
                    <Terminal className="w-4 h-4" />
                    <span>2. Python Backend (FastAPI + Playwright + SQLite)</span>
                  </div>
                  <p className="text-xs text-slate-300 leading-relaxed">
                    Lives in <span className="font-mono text-emerald-300">python_app/</span>. Runs headless Playwright browser automation to scrape dynamic JS rendered pages from Mercari and Rakuten, persists deduplicated listings and price drop history to SQLite (<span className="font-mono text-slate-300">data/tracker.db</span>), and serves REST endpoints on port 8080.
                  </p>
                </div>
              </div>

              {/* Live Backend Controls if online */}
              {backendStatus.connected && (
                <div className="p-4 rounded-xl bg-emerald-950/30 border border-emerald-500/40 mb-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                  <div>
                    <h4 className="text-xs font-bold text-emerald-300 flex items-center gap-2">
                      <Check className="w-4 h-4 text-emerald-400" />
                      Live Python Server Detected at {API_BASE || window.location.origin}
                    </h4>
                    <p className="text-xs text-emerald-200/80 mt-0.5 font-mono">
                      SQLite Records: {backendStatus.stats?.total_listings || 0} listings | {backendStatus.stats?.price_drops || 0} price drops | {backendStatus.stats?.total_brands || 50} brands
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => syncListingsFromBackend(selectedBrand)}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm transition-colors"
                    >
                      Sync Listings with SQLite DB
                    </button>
                    <a
                      href={`${API_BASE}/docs`}
                      target="_blank"
                      rel="noreferrer"
                      className="px-3 py-1.5 rounded-lg bg-[#1a2333] hover:bg-[#25324a] text-slate-200 text-xs font-medium border border-emerald-500/30 flex items-center gap-1"
                    >
                      <span>FastAPI Docs</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                </div>
              )}

              {/* Step-by-Step Setup Guide */}
              <div className="space-y-5">
                <h3 className="text-sm font-bold text-slate-100 flex items-center gap-2">
                  <span className="w-5 h-5 rounded-full bg-blue-600 text-white text-xs flex items-center justify-center font-mono">✓</span>
                  Step-by-Step Local Setup &amp; Backend Verification Guide
                </h3>

                {/* Step 1 */}
                <div className="p-4 rounded-lg bg-[#0d1017] border border-[#202738] space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-blue-400 uppercase tracking-wider font-mono">
                      Step 1: Open Terminal in the Python App Directory
                    </span>
                  </div>
                  <p className="text-xs text-slate-400">
                    Navigate into the project&apos;s <span className="font-mono text-slate-200">python_app</span> folder:
                  </p>
                  <div className="p-3 bg-black/60 border border-[#232a3b] rounded-lg font-mono text-xs text-emerald-300 flex justify-between items-center">
                    <code>cd python_app</code>
                    <button onClick={() => handleCopy("cd python_app")} className="p-1 text-slate-400 hover:text-white">
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Step 2 */}
                <div className="p-4 rounded-lg bg-[#0d1017] border border-[#202738] space-y-3">
                  <span className="text-xs font-bold text-blue-400 uppercase tracking-wider font-mono">
                    Step 2: Create and Activate Virtual Environment (venv)
                  </span>
                  <p className="text-xs text-slate-400">
                    A dedicated virtual environment isolates all packages cleanly:
                  </p>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <span className="text-[11px] text-slate-400 font-semibold">macOS / Linux:</span>
                      <div className="p-2.5 bg-black/60 border border-[#232a3b] rounded font-mono text-xs text-slate-300">
                        <code>python3 -m venv venv<br />source venv/bin/activate</code>
                      </div>
                    </div>
                    <div className="space-y-1">
                      <span className="text-[11px] text-slate-400 font-semibold">Windows (PowerShell / CMD):</span>
                      <div className="p-2.5 bg-black/60 border border-[#232a3b] rounded font-mono text-xs text-slate-300">
                        <code>python -m venv venv<br />venv\Scripts\activate</code>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Step 3 */}
                <div className="p-4 rounded-lg bg-[#0d1017] border border-[#202738] space-y-2">
                  <span className="text-xs font-bold text-blue-400 uppercase tracking-wider font-mono">
                    Step 3: Install Dependencies &amp; Playwright Chromium
                  </span>
                  <p className="text-xs text-slate-400">
                    Installs FastAPI, Uvicorn, Playwright, and downloads the headless browser binary:
                  </p>
                  <div className="p-3 bg-black/60 border border-[#232a3b] rounded-lg font-mono text-xs text-emerald-300 flex justify-between items-center">
                    <code>pip install -r requirements.txt &amp;&amp; playwright install chromium</code>
                    <button onClick={() => handleCopy("pip install -r requirements.txt && playwright install chromium")} className="p-1 text-slate-400 hover:text-white">
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Step 4 */}
                <div className="p-4 rounded-lg bg-[#0d1017] border border-[#202738] space-y-3">
                  <span className="text-xs font-bold text-blue-400 uppercase tracking-wider font-mono">
                    Step 4: Launch the Backend Server
                  </span>
                  <p className="text-xs text-slate-400">
                    You can either run the one-click startup script or start FastAPI directly:
                  </p>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="p-3 bg-black/60 border border-[#232a3b] rounded font-mono text-xs text-slate-300 flex justify-between items-center">
                      <div>
                        <div className="text-[10px] text-slate-400 font-sans mb-0.5">Automated script (macOS/Linux):</div>
                        <code className="text-emerald-300">bash run.sh</code>
                      </div>
                      <button onClick={() => handleCopy("bash run.sh")} className="p-1 text-slate-400 hover:text-white">
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="p-3 bg-black/60 border border-[#232a3b] rounded font-mono text-xs text-slate-300 flex justify-between items-center">
                      <div>
                        <div className="text-[10px] text-slate-400 font-sans mb-0.5">Direct Python execution:</div>
                        <code className="text-emerald-300">python app.py</code>
                      </div>
                      <button onClick={() => handleCopy("python app.py")} className="p-1 text-slate-400 hover:text-white">
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>

                {/* Step 5: How to Verify */}
                <div className="p-5 rounded-lg bg-blue-950/20 border border-blue-500/30 space-y-3">
                  <h4 className="text-xs font-bold text-blue-300 uppercase tracking-wider font-mono flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-blue-400" />
                    Step 5: How to Verify Everything is Working
                  </h4>
                  <div className="space-y-2 text-xs text-slate-300 leading-relaxed">
                    <p>
                      <strong>1. Browser API Test:</strong> Open <a href={`${API_BASE}/api/stats`} target="_blank" rel="noreferrer" className="text-blue-400 underline font-mono">{API_BASE || window.location.origin}/api/stats</a> or <a href={`${API_BASE}/docs`} target="_blank" rel="noreferrer" className="text-blue-400 underline font-mono">{API_BASE || window.location.origin}/docs</a>. If you see JSON or the interactive Swagger API docs, the backend is running!
                    </p>
                    <p>
                      <strong>2. Terminal Scrape Test:</strong> In another terminal window inside <span className="font-mono text-slate-200">python_app</span>, run:
                    </p>
                    <div className="p-2.5 bg-black/70 border border-[#232a3b] rounded font-mono text-xs text-emerald-300 flex justify-between items-center">
                      <code>python worker.py --brand &quot;Mihara Yasuhiro&quot;</code>
                      <button onClick={() => handleCopy('python worker.py --brand "Mihara Yasuhiro"')} className="p-1 text-slate-400 hover:text-white">
                        <Copy className="w-3 h-3" />
                      </button>
                    </div>
                    <p className="text-slate-400">
                      Playwright will launch in the background, navigate to Mercari &amp; Rakuten, extract picture URLs, prices, conditions, and save them into <span className="font-mono text-slate-200">data/tracker.db</span>.
                    </p>
                    <p>
                      <strong>3. Frontend Connection:</strong> Click the <span className="text-emerald-400 font-semibold">&quot;Test Ping&quot;</span> button above. The React frontend will immediately detect your local FastAPI server and allow 1-click syncing of real scraped data.
                    </p>
                  </div>
                </div>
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
        isWatchlisted={selectedItemForDetail ? watchlist.includes(selectedItemForDetail.id) : false}
        onToggleWatchlist={handleToggleWatchlist}
        isSeen={selectedItemForDetail ? seenIds.includes(selectedItemForDetail.id) : false}
        onToggleSeen={handleToggleSeen}
        onClose={() => setSelectedItemForDetail(null)}
      />

      {/* Track Custom URL Modal */}
      {isAddModalOpen && (
        <div 
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm"
          onClick={() => setIsAddModalOpen(false)}
        >
          <div 
            className="bg-[#11141d] border border-[#262f44] rounded-2xl max-w-lg w-full p-6 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-100 flex items-center gap-2">
                <Plus className="w-4 h-4 text-blue-400" />
                Track Custom Listing URL
              </h3>
              <button 
                onClick={() => setIsAddModalOpen(false)}
                className="p-1 rounded text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-400">
              Paste any Mercari, Rakuten, or Consignment item URL to track its price in your unified feed.
            </p>

            <form onSubmit={handleAddCustomListing} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Listing URL</label>
                <input
                  type="url"
                  required
                  placeholder="https://jp.mercari.com/item/m..."
                  value={newCustomUrl}
                  onChange={(e) => setNewCustomUrl(e.target.value)}
                  className="w-full px-3 py-2 bg-[#171b26] border border-[#273146] rounded-lg text-xs text-slate-100 focus:outline-none focus:border-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Item Title / Description</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. 19AW Draped Gabardine Coat"
                  value={newCustomTitle}
                  onChange={(e) => setNewCustomTitle(e.target.value)}
                  className="w-full px-3 py-2 bg-[#171b26] border border-[#273146] rounded-lg text-xs text-slate-100 focus:outline-none focus:border-blue-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">Platform</label>
                  <select
                    value={newCustomPlatform}
                    onChange={(e) => setNewCustomPlatform(e.target.value as PlatformType)}
                    className="w-full px-3 py-2 bg-[#171b26] border border-[#273146] rounded-lg text-xs text-slate-100"
                  >
                    <option value="mercari">Mercari Japan</option>
                    <option value="rakuten">Rakuten Used</option>
                    <option value="kindal">Kindal</option>
                    <option value="trefac">Trefac Style</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">Price (¥ JPY)</label>
                  <input
                    type="number"
                    value={newCustomPrice}
                    onChange={(e) => setNewCustomPrice(e.target.value)}
                    className="w-full px-3 py-2 bg-[#171b26] border border-[#273146] rounded-lg text-xs text-slate-100 font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Brand</label>
                <select
                  value={newCustomBrand}
                  onChange={(e) => setNewCustomBrand(e.target.value)}
                  className="w-full px-3 py-2 bg-[#171b26] border border-[#273146] rounded-lg text-xs text-slate-100"
                >
                  {MASTER_CATALOG.map(b => (
                    <option key={b.id} value={b.name}>{b.name}</option>
                  ))}
                </select>
              </div>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsAddModalOpen(false)}
                  className="px-4 py-2 rounded-lg bg-[#1a202e] hover:bg-[#252d40] text-slate-300 text-xs font-medium"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow-md"
                >
                  Add to Unified Feed
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
