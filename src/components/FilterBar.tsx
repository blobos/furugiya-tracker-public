import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  PlatformType,
  ProductCategory,
  ListingCategory,
  ViewMode,
  Currency,
  FeedSortKey,
  PlatformScanState,
} from '../types';
import { PLATFORM_SCAN_STATE_LABELS, describePlatformScanState } from '../utils/scanStatus';
import { PLATFORM_CONFIGS } from '../data/platforms';
import { MASTER_CATALOG } from '../data/catalog';
import { SORT_OPTIONS, sortOption, toFeedSortKey } from '../utils/sortOptions';
import {
  PRODUCT_CATEGORIES,
  PRODUCT_CATEGORY_LABELS,
  describeCategorySelection,
  isAllCategoriesChecked,
  toggleAllCategories,
  toggleCategory,
} from '../utils/productCategories';
import { CURRENCY_LABELS, CURRENCY_OPTIONS, CURRENCY_SYMBOLS } from '../utils/currencyPairs';
// §T54: the toggle's label and tooltip live in one pure module with the rest of the sold-state
// rules, so the wording the user reads and the predicate that acts on it cannot drift.
import { SoldFilter, soldFilterHint, soldFilterLabel } from '../utils/soldState';
// §T57: the rate's age and provenance, in one tested place (`src/utils/fxFreshness.test.ts`).
import {
  describeRateFreshness,
  formatRateAge,
  isRateLive,
  rateFreshness,
  rateFreshnessBadge,
} from '../utils/fxFreshness';
import {
  GRID_COLUMN_MIN,
  GRID_COLUMN_MAX,
  COMPACT_COLUMN_MIN,
  COMPACT_COLUMN_MAX,
  clampColumns,
} from '../utils/columns';
import { 
  Search, 
  SlidersHorizontal, 
  TrendingDown, 
  Sparkles, 
  Bookmark, 
  LayoutGrid, 
  List,
  Grid2X2,
  DollarSign,
  Columns3,
  Eye,
  EyeOff,
  Filter,
  CheckCheck,
  RefreshCw,
  AlertTriangle,
  ChevronDown
} from 'lucide-react';

interface FilterBarProps {
  searchTerm: string;
  onSearchChange: (value: string) => void;
  selectedPlatform: PlatformType | 'all';
  onSelectPlatform: (platform: PlatformType | 'all') => void;
  selectedBrand: string;
  onSelectBrand: (brand: string) => void;
  /**
   * §T53: the category filter is a **set**, not one value. An empty array means no
   * category constraint (what `'all'` used to mean), and the *All Items* checkbox's state
   * is **derived** from it with `isAllCategoriesChecked()` — never stored, so the box can
   * never disagree with the ticks underneath it.
   */
  selectedCategories: ProductCategory[];
  onSelectCategories: (categories: ProductCategory[]) => void;
  // The concrete categories present in the current results. A bucket that is missing gets
  // a muted "none" beside its checkbox instead of looking broken — it is still tickable.
  availableCategories: ListingCategory[];
  selectedCondition: string;
  onSelectCondition: (value: string) => void;
  availableConditions: string[];
  selectedSize: string;
  onSelectSize: (value: string) => void;
  availableSizes: string[];
  sortBy: FeedSortKey;
  onSortChange: (sort: FeedSortKey) => void;
  /**
   * §T20: of the rows currently on screen, how many carry a real marketplace listing date
   * (`posted_at`) versus how many there are. The `listed-desc` sort falls back to
   * `firstSeenAt` on the rest, and this is what lets the UI say so out loud instead of
   * letting a blank date look like a real one. `total: 0` (nothing loaded yet) hides it.
   */
  listedDateCoverage: { dated: number; total: number };
  priceDropOnly: boolean;
  onTogglePriceDrop: () => void;
  newOnly: boolean;
  onToggleNewOnly: () => void;
  watchlistOnly: boolean;
  onToggleWatchlistOnly: () => void;
  hideViewed: boolean;
  onToggleHideViewed: () => void;
  hideNoCondition: boolean;
  onToggleHideNoCondition: () => void;
  /**
   * §T54: how the feed treats **sold** rows. `'show'` (the default) keeps them — the user
   * asked for exactly that, because a past price is useful for comparing against — and
   * `'hide'` narrows the feed to live stock. This is the only narrowing the card adds; the
   * sold/not-sold *labelling* happens on every card, regardless of this setting.
   */
  soldFilter: SoldFilter;
  onToggleSoldFilter: () => void;
  /** How many of the loaded rows the SOLD badge marks — shown on the toggle, never a guess. */
  soldCount: number;
  unseenCount: number;
  seenCount: number;
  onMarkAllAsViewed: () => void;
  /**
   * §T53: the currency being VIEWED in — JPY (the unconverted base) or the target. The
   * pair itself is `{ base: 'JPY', target: currencyTarget }`, always.
   */
  currency: Currency;
  /** One click: switches to the next currency in the cycle (§T53). */
  onToggleCurrency: () => void;
  /**
   * The **setting** — which currency the pair converts into. JPY stays the base (prices are
   * stored in JPY); this is the other side, chosen here or in Options → Currency.
   */
  currencyTarget: Currency;
  onSelectCurrencyTarget: (target: Currency) => void;
  /** The rate for the CURRENT pair: `1 JPY = exchangeRate <target>`. */
  exchangeRate?: number;
  onRefreshExchangeRate?: () => void;
  isFetchingRate?: boolean;
  /**
   * §T57: how old the rate is and where it came from. The rate used to be a bare number, so
   * an hour-old figure looked identical to one fetched a second ago and a fallback constant
   * looked like a market rate. `rateSource` is the store's own word (`open.er-api`,
   * `cache`, `fallback`, `base`), `rateAgeSeconds` is computed from the stored fetch time,
   * `rateStale` is the server's verdict, and `rateError` says why the last pull failed.
   */
  rateSource?: string | null;
  rateAgeSeconds?: number | null;
  rateStale?: boolean;
  rateError?: string | null;
  viewMode: ViewMode;
  onSelectViewMode: (mode: ViewMode) => void;
  gridColumns: number;
  onGridColumnsChange: (cols: number) => void;
  compactColumns: number;
  onCompactColumnsChange: (cols: number) => void;
  /**
   * §T28: the platform pills' numbers, straight from `/api/listings/count` ->
   * `by_platform` / `all_total`. They cover the whole brand+days window and ignore the
   * selected platform, so the pills do not move when one is clicked. `null` means "the
   * count has not arrived yet" and renders `?` -- never a 0 that looks like real data.
   */
  platformTotals: Record<string, number>;
  allTotal: number | null;
  /**
   * §T30: each platform's scan state, classified once in `utils/scanStatus.ts`.
   * Rendered as a word-only tag next to the pill label (`never scanned`,
   * `scanned · 0 rows`) plus an icon, so the state survives greyscale and does not
   * depend on colour. **This never touches `count`** — the pill number stays the
   * §T28 server total, which is the whole point of separating the two: "how many
   * rows exist" and "did we ever look" are different questions.
   */
  platformScanStates?: PlatformScanState[];
}

/**
 * Typed column count (TASKS.md §T21).
 *
 * The `-` / `+` buttons already exist; the middle element used to be a 2..18
 * `<select>`, so saying "4" meant opening a 17-option dropdown. This one shared
 * numeric field serves both grid and compact density so the two cannot drift: it
 * keeps a local draft while typing, commits on Enter/blur through `clampColumns()`
 * (so "", "0" and "99" all land inside `[min, max]`), and Escape reverts.
 */
const ColumnCountInput: React.FC<{
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}> = ({ id, label, value, min, max, onChange }) => {
  const [draft, setDraft] = useState<string>(String(value));
  // Set while Escape unwinds a bad entry: the blur that follows must not commit it.
  const reverting = useRef(false);

  // `value` also moves when the - / + buttons or the persisted count change it.
  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  const commit = () => {
    if (reverting.current) {
      reverting.current = false;
      setDraft(String(value));
      return;
    }
    const next = clampColumns(Number.parseInt(draft, 10), min, max);
    setDraft(String(next));
    if (next !== value) onChange(next);
  };

  return (
    <input
      id={id}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      aria-label={label}
      value={draft}
      onChange={(e) => setDraft(e.target.value.replace(/[^0-9]/g, ''))}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
          e.currentTarget.blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          reverting.current = true;
          setDraft(String(value));
          e.currentTarget.blur();
        }
      }}
      title={`${label} (${min}-${max}) — type a number, then Enter or click away`}
      className="w-12 bg-[#1c2231] border border-[#283247] rounded text-slate-200 text-[11px] font-mono text-center px-0.5 py-0.5 focus:outline-none focus:border-blue-500"
    />
  );
};

export const FilterBar: React.FC<FilterBarProps> = ({
  searchTerm,
  onSearchChange,
  selectedPlatform,
  onSelectPlatform,
  selectedBrand,
  onSelectBrand,
  selectedCategories,
  onSelectCategories,
  availableCategories,
  selectedCondition,
  onSelectCondition,
  availableConditions,
  selectedSize,
  onSelectSize,
  availableSizes,
  sortBy,
  onSortChange,
  listedDateCoverage,
  priceDropOnly,
  onTogglePriceDrop,
  newOnly,
  onToggleNewOnly,
  watchlistOnly,
  onToggleWatchlistOnly,
  hideViewed,
  onToggleHideViewed,
  hideNoCondition,
  onToggleHideNoCondition,
  soldFilter,
  onToggleSoldFilter,
  soldCount,
  unseenCount,
  seenCount,
  onMarkAllAsViewed,
  currency,
  onToggleCurrency,
  currencyTarget,
  onSelectCurrencyTarget,
  exchangeRate,
  onRefreshExchangeRate,
  isFetchingRate,
  rateSource,
  rateAgeSeconds,
  rateStale,
  rateError,
  viewMode,
  onSelectViewMode,
  gridColumns,
  onGridColumnsChange,
  compactColumns,
  onCompactColumnsChange,
  platformTotals,
  allTotal,
  platformScanStates = []
}) => {
  // §T30: platform id -> scan state. Built once here so a pill never has to scan
  // the array, and a platform the backend did not report simply has no tag (the
  // absence of a claim is not a claim).
  const scanStatesByPlatform = useMemo(() => {
    const map: Record<string, PlatformScanState> = {};
    platformScanStates.forEach((state) => {
      if (state.platform) map[state.platform] = state;
    });
    return map;
  }, [platformScanStates]);

  const platforms: { id: PlatformType | 'all'; label: string }[] = [
    { id: 'all', label: 'All Platforms' },
    { id: 'mercari', label: 'Mercari' },
    { id: 'rakuten', label: 'Rakuten' },
    { id: 'kindal', label: 'Kindal' },
    { id: 'trefac', label: 'Trefac Style' },
    { id: 'vector_park', label: 'Vector Park' },
    { id: 'bazzstore', label: 'Bazzstore' },
  ];

  // §T53: the category menu's own state. `selectedCategories` is the filter (owned by
  // App); `menuOpen` is purely local UI, and `menuRef` is what lets a click outside or
  // Escape shut it — the same contract the §T51 burger menu uses.
  const [categoryMenuOpen, setCategoryMenuOpen] = useState(false);
  const categoryMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!categoryMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (categoryMenuRef.current && !categoryMenuRef.current.contains(event.target as Node)) {
        setCategoryMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setCategoryMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [categoryMenuOpen]);

  // The *All Items* checkbox's state is DERIVED, never stored: `selectedCategories` is the
  // single source of truth, so "all five ticked" and "All Items ticked" are the same fact
  // by construction. `src/utils/productCategories.test.ts` pins the equivalence.
  const allCategoriesChecked = isAllCategoriesChecked(selectedCategories);
  const categoryLabels = PRODUCT_CATEGORY_LABELS;

  // Clicking *All Items* ticks every category, then clears them all (§T53). The box's
  // `checked` comes from the set, so the second click is the untick branch.
  const handleToggleAllCategories = () => onSelectCategories(toggleAllCategories(!allCategoriesChecked) as ProductCategory[]);
  const handleToggleCategory = (category: string) =>
    onSelectCategories(toggleCategory(selectedCategories, category) as ProductCategory[]);
  const categoryMenuLabel = describeCategorySelection(selectedCategories);

  // Brand catalog sorted alphabetically by display name.
  const sortedBrands = [...MASTER_CATALOG].sort((a, b) => a.name.localeCompare(b.name));

  // §T57: one sentence and one compact age line, from `utils/fxFreshness.ts` (so the wording
  // is tested under `tsx` and the control cannot invent its own). "every pull" is named
  // explicitly, because the refresh happens in the worker's sweep, not on this render.
  const rateTitle = describeRateFreshness(rateSource, rateAgeSeconds, rateStale, 'updated on every scan');
  const rateAgeText = isRateLive(rateSource)
    ? formatRateAge(rateAgeSeconds)
    : rateSource === 'base'
      ? 'base'
      : 'no live rate';
  const rateFreshnessClass =
    rateFreshness(rateSource, rateAgeSeconds, rateStale) === 'fresh'
      ? 'text-emerald-300'
      : rateFreshness(rateSource, rateAgeSeconds, rateStale) === 'aging'
        ? 'text-amber-300'
        : 'text-rose-300';

  return (
    <div className="space-y-4 mb-6">
      {/* Top Search & Controls Bar.
          §T46: `min-w-0` on both this row and the control group below is load-bearing.
          A flex item's default `min-width: auto` is its *intrinsic* width, so a group
          holding two `<select>`s (393px + 252px) as `flex-nowrap` refuses to shrink and
          paints past its parent's border — which is exactly the report: at 1024x600 the
          Cols control ended at x=1317 in a panel ending at x=1012, and at 375x600 half
          the toolbar was off-canvas. `min-w-0` lets the row shrink to the panel and
          `flex-wrap` lets the children fall to a second line instead of overflowing. */}
      <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3 min-w-0">
        {/* Search Input */}
        <div className="relative flex-1">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
          <input
            type="text"
            id="input-listings-search"
            value={searchTerm}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search unified listings by title, Japanese keyword, category..."
            className="w-full pl-10 pr-4 py-2.5 bg-[#131722] border border-[#232a3b] rounded-xl text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-blue-500 transition-colors"
          />
          {searchTerm && (
            <button
              type="button"
              id="btn-clear-search"
              onClick={() => onSearchChange('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-slate-400 hover:text-slate-200"
            >
              Clear
            </button>
          )}
        </div>

        {/* Brand Selector Dropdown.
            §T46: this group is the one that painted outside the panel. Three fixes, all
            of them the minimum needed and none of them a redesign:
            1. `min-w-0` — without it the group's `min-width: auto` is its intrinsic
               1,346px, so it could not shrink below the panel and overflowed it.
            2. `flex-wrap` — when it still does not fit on one line (narrow windows,
               where the toggle + Cols control together exceed the pane) its children
               wrap onto a second line *inside* the panel instead of hanging off the
               right edge. This is what keeps the view toggle and the Cols control
               fully inside the card border at 375/768/1024 (§T46 acceptance b).
            3. `justify-end` — the group is right-aligned in the wide layout already
               (the parent is `justify-between`), and keeping it right-aligned when it
               wraps preserves the desktop look at full width (§T46 acceptance c).
            The two `<select>`s then get `min-w-0`/`max-w-full` so the *selects* are
            what gives way first; the toggle and the Cols control stay at their natural
            size because a 5px-wide `+` button is not a control. */}
        <div className="flex flex-wrap lg:flex-nowrap items-center justify-end gap-2 min-w-0">
          <select
            id="select-brand-filter"
            value={selectedBrand}
            onChange={(e) => onSelectBrand(e.target.value)}
            className="bg-[#131722] border border-[#232a3b] text-slate-200 text-xs rounded-xl px-3.5 py-2.5 min-w-0 max-w-full focus:outline-none focus:border-blue-500 cursor-pointer"
          >
            <option value="all">All Designer Brands ({MASTER_CATALOG.length})</option>
            {sortedBrands.map((b) => (
              <option key={b.id} value={b.name}>
                {b.name} ({b.japaneseName})
              </option>
            ))}
          </select>

          {/* Sort By Dropdown — options and tooltips come from SORT_OPTIONS (§T20) */}
          <select
            id="select-sort-filter"
            value={sortBy}
            onChange={(e) => {
              // Same validation the persisted value gets (`toFeedSortKey`), so an unknown
              // DOM value can never reach `sortBy` -- it falls through to the current mode.
              const next = toFeedSortKey(e.target.value);
              if (next) onSortChange(next);
            }}
            title={sortOption(sortBy)?.hint ?? 'Choose how the feed is ordered'}
            className="bg-[#131722] border border-[#232a3b] text-slate-200 text-xs rounded-xl px-3.5 py-2.5 min-w-0 max-w-full focus:outline-none focus:border-blue-500 cursor-pointer font-mono"
          >
            {SORT_OPTIONS.map((option) => (
              // `title` on the <option> is the per-mode half of the tooltip: hovering the
              // menu item explains what that mode sorts on before it is chosen.
              <option key={option.key} value={option.key} title={option.hint}>
                {option.label}
              </option>
            ))}
          </select>

          {/* §T20 acceptance (b): when the listed-date sort is active, say out loud how much
              of what is on screen actually has a published date. A blank `posted_at` falls
              back to `firstSeenAt`, and this counter is what stops that fallback being
              silent -- the user can see whether the order is real recency or discovery time. */}
          {sortBy === 'listed-desc' && listedDateCoverage.total > 0 && (
            <span
              id="listed-date-coverage"
              className="text-[10px] font-mono text-slate-500 whitespace-nowrap"
              title={
                listedDateCoverage.dated === listedDateCoverage.total
                  ? 'Every row on this page carries the marketplace listing date.'
                  : `${listedDateCoverage.total - listedDateCoverage.dated} row(s) here have no published ` +
                    'listing date (Rakuten / consignment cards expose none, and Mercari rows captured ' +
                    'before 2026-10-28 predate the capture). Those sort by when the scanner first ' +
                    'found them — never by a guessed date.'
              }
            >
              {listedDateCoverage.dated}/{listedDateCoverage.total} dated
            </span>
          )}

          {/* §T53: ONE currency control, not two.
              Before this card the pair rendered as two adjacent chips (`¥ JPY` / `HK$ HKD`)
              plus a second `0.0496 HKD` button, which read as two duplicated widgets. Now:
              one clickable element that states, in a single glance, which currency the
              prices are in AND at what rate — `HK$ HKD @ 0.0496` — and one click switches.
              The target currency (the non-JPY side of the pair — JPY stays the base, because
              that is what prices are stored in) is the `<select>` beside it, which is the same
              setting as Options → Currency.
              §T46: this group keeps its default shrink — that is what gives the control
              row its slack at 1440px. */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              id="btn-toggle-currency"
              onClick={onToggleCurrency}
              className="px-2.5 py-2 rounded-xl bg-[#131722] border border-[#232a3b] text-xs font-mono font-medium text-slate-200 hover:border-slate-500 transition-colors flex items-center gap-1.5 whitespace-nowrap"
              title={
                currency === 'JPY'
                  ? `Prices are in ¥ JPY (the stored base). 1 JPY = ${(exchangeRate ?? 1).toFixed(4)} ${currencyTarget}. Click to show ${currencyTarget} prices.`
                  : `Prices are in ${CURRENCY_SYMBOLS[currency]} ${currency} — 1 JPY = ${(exchangeRate ?? 1).toFixed(4)} ${currencyTarget}. Click to switch back to ¥ JPY.`
              }
              aria-label={
                currency === 'JPY'
                  ? `Showing Japanese Yen. Click to show ${currencyTarget} prices.`
                  : `Showing ${currencyTarget} at ${(exchangeRate ?? 1).toFixed(4)} per yen. Click to switch currency.`
              }
            >
              <span
                className={
                  currency !== 'JPY' ? 'text-emerald-300 font-bold' : 'text-blue-400 font-bold'
                }
              >
                {CURRENCY_SYMBOLS[currency]} {currency}
              </span>
              {currency !== 'JPY' && (
                <>
                  <span className="text-slate-500">@</span>
                  <span className="text-emerald-300">{(exchangeRate ?? 1).toFixed(4)}</span>
                  <span className="text-slate-500">/¥</span>
                  {/* §T57: the number alone cannot say whether it is live or hours old. */}
                  <span
                    id="fx-rate-freshness"
                    className={`text-[10px] ${rateFreshnessClass}`}
                    title={rateTitle}
                  >
                    {rateFreshnessBadge(rateSource, rateAgeSeconds, rateStale)}
                  </span>
                </>
              )}
              <span className="text-[10px] text-slate-500 hidden xl:inline">
                {currency === 'JPY' ? `→ ${currencyTarget}` : '→ JPY'}
              </span>
              <RefreshCw
                className={`w-3 h-3 text-slate-500 ${isFetchingRate ? 'animate-spin text-blue-400' : ''}`}
                aria-hidden="true"
              />
            </button>

            {/* The target currency — the setting, not the toggle. */}
            <select
              id="select-currency-target"
              value={currencyTarget}
              onChange={(e) => onSelectCurrencyTarget(e.target.value as Currency)}
              title="Currency to convert Japanese prices into (JPY stays the base). Same setting as Options → Currency."
              aria-label="Convert prices to"
              className="bg-[#131722] border border-[#232a3b] text-slate-300 text-[11px] font-mono rounded-xl px-1.5 py-2 max-w-[5.5rem] focus:outline-none focus:border-blue-500 cursor-pointer"
            >
              {CURRENCY_OPTIONS.map((code) => (
                <option key={code} value={code} title={CURRENCY_LABELS[code]}>
                  {CURRENCY_SYMBOLS[code]} {code}
                </option>
              ))}
            </select>

            {/* §T57: how old the rate is, and where it came from, in words.
                This replaces the former `#btn-refresh-fx` pill, which drew a green pulse that
                said "live" regardless of the number's age -- the refresh moved to a click on
                the pair control above, and the age is now always on screen instead of being
                implied by a dot. `pull` names the refresh path so the claim is checkable. */}
            {exchangeRate !== undefined && (
              <button
                type="button"
                id="btn-refresh-fx"
                onClick={onRefreshExchangeRate}
                disabled={isFetchingRate}
                className={`text-[10px] font-mono whitespace-nowrap rounded-lg border border-[#232a3b] bg-[#10141e] px-1.5 py-1 hover:border-blue-500/50 transition-all ${rateFreshnessClass}`}
                title={`${rateTitle}\nClick to re-read the stored rate (the worker refreshes it on every scan).`}
                aria-label={`Rate age: ${rateAgeText}. Click to re-read the stored JPY to ${currencyTarget} exchange rate.`}
              >
                {rateAgeText}
              </button>
            )}
          </div>

          {/* View Mode Toggle: Grid, Compact (Overlay), List.
              §T46: `shrink-0` so wrapping happens *before* this control is squeezed —
              the toggle is 108-217px of labels and must never be compressed into
              unreadable slivers to keep two `<select>`s wide. */}
          <div className="flex shrink-0 items-center rounded-xl bg-[#131722] border border-[#232a3b] p-0.5">
            <button
              type="button"
              id="btn-view-grid"
              onClick={() => onSelectViewMode('grid')}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 ${viewMode === 'grid' ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-400 hover:text-slate-200'}`}
              title="Full Card Grid (With English title & action buttons)"
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Grid</span>
            </button>
            <button
              type="button"
              id="btn-view-compact"
              onClick={() => onSelectViewMode('compact')}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 ${viewMode === 'compact' ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-400 hover:text-slate-200'}`}
              title="Compact Mode (Image Overlay, Japanese description, direct click link)"
            >
              <Grid2X2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Compact</span>
            </button>
            <button
              type="button"
              id="btn-view-list"
              onClick={() => onSelectViewMode('list')}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 ${viewMode === 'list' ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-400 hover:text-slate-200'}`}
              title="Dense List View"
            >
              <List className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">List</span>
            </button>
          </div>

          {/* Column Resize Control (Grid & Compact Modes) */}
          {viewMode !== 'list' && (
            <div className="flex shrink-0 items-center rounded-xl bg-[#131722] border border-[#232a3b] px-2 py-1 gap-1.5 text-xs">
              <span className="text-slate-400 font-medium text-[11px] flex items-center gap-1 shrink-0">
                <Columns3 className="w-3.5 h-3.5 text-slate-400" />
                <span className="hidden md:inline">Cols:</span>
              </span>

              {viewMode === 'grid' ? (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onGridColumnsChange(gridColumns - 1)}
                    disabled={gridColumns <= GRID_COLUMN_MIN}
                    className="w-5 h-5 rounded flex items-center justify-center bg-[#1c2231] hover:bg-[#283247] text-slate-300 hover:text-white disabled:opacity-25 disabled:pointer-events-none font-bold text-xs"
                    title="Fewer columns (larger cards)"
                  >
                    -
                  </button>
                  <ColumnCountInput
                    id="input-grid-columns"
                    label="Grid columns"
                    value={gridColumns}
                    min={GRID_COLUMN_MIN}
                    max={GRID_COLUMN_MAX}
                    onChange={onGridColumnsChange}
                  />
                  <button
                    type="button"
                    onClick={() => onGridColumnsChange(gridColumns + 1)}
                    disabled={gridColumns >= GRID_COLUMN_MAX}
                    className="w-5 h-5 rounded flex items-center justify-center bg-[#1c2231] hover:bg-[#283247] text-slate-300 hover:text-white disabled:opacity-25 disabled:pointer-events-none font-bold text-xs"
                    title="More columns (smaller cards)"
                  >
                    +
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onCompactColumnsChange(compactColumns - 1)}
                    disabled={compactColumns <= COMPACT_COLUMN_MIN}
                    className="w-5 h-5 rounded flex items-center justify-center bg-[#1c2231] hover:bg-[#283247] text-slate-300 hover:text-white disabled:opacity-25 disabled:pointer-events-none font-bold text-xs"
                    title="Fewer columns (larger cards)"
                  >
                    -
                  </button>
                  <ColumnCountInput
                    id="input-compact-columns"
                    label="Compact columns"
                    value={compactColumns}
                    min={COMPACT_COLUMN_MIN}
                    max={COMPACT_COLUMN_MAX}
                    onChange={onCompactColumnsChange}
                  />
                  <button
                    type="button"
                    onClick={() => onCompactColumnsChange(compactColumns + 1)}
                    disabled={compactColumns >= COMPACT_COLUMN_MAX}
                    className="w-5 h-5 rounded flex items-center justify-center bg-[#1c2231] hover:bg-[#283247] text-slate-300 hover:text-white disabled:opacity-25 disabled:pointer-events-none font-bold text-xs"
                    title="More columns (smaller cards)"
                  >
                    +
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Row 2: Platform Filter Tabs with Counts */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-thin">
        {platforms.map((p) => {
          // §T28: "how much exists per platform" -- the server's platform-agnostic totals,
          // never the loaded page. Counting `dedupedListings` here made every unselected
          // pill read 0 after a platform switch (the page then holds one platform's rows)
          // and made "All Platforms" shrink to the size of that page.
          // `allTotal === null` means the count request has not answered yet: show `?`
          // rather than a made-up 0. Once it has, a platform missing from the map really
          // has no rows in this brand+days window, and 0 is the honest number.
          const answered = allTotal !== null;
          const count: number | null =
            p.id === 'all' ? allTotal : platformTotals[p.id] ?? (answered ? 0 : null);
          const isSelected = selectedPlatform === p.id;
          // §T30: the scan state sits *next to* the label, in words. The `count`
          // above is untouched -- "0 rows" and "never scanned" are different claims
          // and one must never overwrite the other.
          const scanState = p.id === 'all' ? undefined : scanStatesByPlatform[p.id];
          const scanLabel = scanState
            ? PLATFORM_SCAN_STATE_LABELS[scanState.kind]
            : undefined;
          const needsAttention =
            scanState?.kind === 'never_scanned' || scanState?.kind === 'empty';
          return (
            <button
              key={p.id}
              type="button"
              id={`tab-platform-${p.id}`}
              onClick={() => onSelectPlatform(p.id)}
              title={
                scanState
                  ? `${p.label} — ${describePlatformScanState(scanState)}\n${scanLabel?.hint ?? ''}`
                  : undefined
              }
              className={`px-3.5 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-all flex items-center gap-2 border ${
                isSelected
                  ? 'bg-blue-600/20 border-blue-500/50 text-blue-300 shadow-sm'
                  : 'bg-[#131722] border-[#222a3b] text-slate-400 hover:text-slate-200 hover:border-slate-600'
              }`}
            >
              <span>{p.label}</span>
              <span className={`px-1.5 py-0.2 rounded text-[10px] font-mono ${isSelected ? 'bg-blue-500/30 text-blue-200' : 'bg-black/30 text-slate-400'}`}>
                {count ?? '?'}
              </span>
              {/* Words, then colour: the tag is readable without the hue, and the
                  icon/dashed border merely reinforces it (§T30 acceptance c). */}
              {scanLabel && (
                <span
                  aria-label={`Scan state: ${scanLabel.short}`}
                  className={`px-1.5 py-0.2 rounded text-[10px] font-mono border flex items-center gap-1 ${
                    needsAttention
                      ? 'border-dashed border-rose-500/60 bg-rose-500/10 text-rose-300'
                      : scanState?.kind === 'yielding'
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                        : 'border-slate-600 bg-slate-700/30 text-slate-400'
                  }`}
                >
                  {scanState?.kind === 'never_scanned' && (
                    <AlertTriangle className="w-2.5 h-2.5" aria-hidden="true" />
                  )}
                  {scanLabel.short}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Row 3: Category checkbox menu & Feature Filters */}
      <div className="flex items-center justify-between gap-3 flex-wrap pt-1">
        {/* §T53: Category checkbox menu.
            One collapsed control that says WHAT is selected (`All Items` / `2 of 5` keeps
            the width predictable at 375px, and the full list is in the tooltip and the
            panel), expanding into one checkbox per bucket. The five single-select pills it
            replaced could express exactly one category; the user asked for checkboxes.
            The *All Items* box is checked **iff every** bucket is checked — its state is
            derived from `selectedCategories` (`isAllCategoriesChecked`), so the two can
            never disagree. */}
        <div className="relative" ref={categoryMenuRef}>
          <button
            type="button"
            id="btn-category-menu"
            onClick={() => setCategoryMenuOpen((open) => !open)}
            aria-haspopup="true"
            aria-expanded={categoryMenuOpen}
            aria-controls="category-menu"
            title={
              `Categories: ${selectedCategories.length === 0 ? 'none selected' : describeCategorySelection(selectedCategories)}` +
              ' — open to tick any combination'
            }
            className={`px-3 py-1 rounded-md text-xs font-medium transition-colors flex items-center gap-1.5 border ${
              selectedCategories.length > 0 && !allCategoriesChecked
                ? 'bg-blue-950/60 border-blue-500/50 text-blue-200'
                : 'bg-[#141824] border-transparent text-slate-300 hover:text-slate-100 hover:bg-[#1c2233]'
            }`}
          >
            <Filter className="w-3.5 h-3.5 shrink-0 text-slate-400" aria-hidden="true" />
            <span className="text-[11px] text-slate-400">Category:</span>
            <span id="category-menu-label" className="max-w-[11rem] truncate">
              {categoryMenuLabel}
            </span>
            <span className="font-mono text-[10px] px-1.5 py-0.2 rounded bg-black/30 text-slate-300">
              {selectedCategories.length}/{PRODUCT_CATEGORIES.length}
            </span>
            <ChevronDown
              className={`w-3 h-3 transition-transform ${categoryMenuOpen ? 'rotate-180' : ''}`}
              aria-hidden="true"
            />
          </button>

          {categoryMenuOpen && (
            <div
              id="category-menu"
              role="group"
              aria-label="Category filter"
              className="absolute z-30 mt-1.5 w-64 rounded-xl bg-[#131722] border border-[#283247] shadow-xl p-2 space-y-0.5"
            >
              {/* All Items: ticks every bucket, then clears them all. */}
              <label
                className="flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-[#1c2233] cursor-pointer border-b border-[#232a3b] mb-1"
                title="All Items is checked exactly when every category is checked"
              >
                <input
                  type="checkbox"
                  id="checkbox-cat-all"
                  checked={allCategoriesChecked}
                  onChange={handleToggleAllCategories}
                  className="accent-blue-500 w-3.5 h-3.5"
                />
                <span className="text-xs font-semibold text-slate-100">All Items</span>
                <span className="ml-auto text-[10px] font-mono text-slate-500">
                  {PRODUCT_CATEGORIES.length}/{PRODUCT_CATEGORIES.length}
                </span>
              </label>

              {PRODUCT_CATEGORIES.map((cat) => {
                const present = availableCategories.includes(cat);
                return (
                  <label
                    key={cat}
                    className={`flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-[#1c2233] cursor-pointer ${present ? '' : 'opacity-60'}`}
                    title={
                      present
                        ? PRODUCT_CATEGORY_LABELS[cat]
                        : `${PRODUCT_CATEGORY_LABELS[cat]} — no rows in the current window`
                    }
                  >
                    <input
                      type="checkbox"
                      id={`checkbox-cat-${cat}`}
                      checked={selectedCategories.includes(cat)}
                      onChange={() => handleToggleCategory(cat)}
                      className="accent-blue-500 w-3.5 h-3.5"
                    />
                    <span className="text-xs text-slate-200">{PRODUCT_CATEGORY_LABELS[cat]}</span>
                    {!present && (
                      <span className="ml-auto text-[10px] font-mono text-slate-500">none</span>
                    )}
                  </label>
                );
              })}

              <div className="flex items-center justify-between pt-1.5 mt-1 border-t border-[#232a3b]">
                <button
                  type="button"
                  id="btn-category-clear"
                  onClick={() => onSelectCategories([])}
                  className="text-[11px] text-slate-400 hover:text-slate-200 px-2 py-1"
                >
                  Clear
                </button>
                <button
                  type="button"
                  id="btn-category-close"
                  onClick={() => setCategoryMenuOpen(false)}
                  className="text-[11px] text-blue-300 hover:text-blue-200 px-2 py-1"
                >
                  Done
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {/* Condition & Size filters — only shown when at least one listing
              actually provides these fields (e.g. Mercari cards don't, so they
              stay hidden until consignment data with condition/size exists). */}
          {availableConditions.length > 0 && (
            <select
              id="select-condition-filter"
              value={selectedCondition}
              onChange={(e) => onSelectCondition(e.target.value)}
              className="bg-[#131722] border border-[#232a3b] text-slate-200 text-xs rounded-xl px-3 py-1.5 focus:outline-none focus:border-blue-500 cursor-pointer"
            >
              <option value="all">All Conditions</option>
              {availableConditions.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          )}

          {availableSizes.length > 0 && (
            <select
              id="select-size-filter"
              value={selectedSize}
              onChange={(e) => onSelectSize(e.target.value)}
              className="bg-[#131722] border border-[#232a3b] text-slate-200 text-xs rounded-xl px-3 py-1.5 focus:outline-none focus:border-blue-500 cursor-pointer"
            >
              <option value="all">All Sizes</option>
              {availableSizes.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          )}
        </div>

        {/* Quick Toggles: Price Drops, New Arrivals, Watchlist, Hide Seen */}
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            id="btn-filter-hide-seen"
            onClick={onToggleHideViewed}
            className={`px-2.5 py-1 rounded-md text-xs font-medium border flex items-center gap-1.5 transition-colors ${
              hideViewed 
                ? 'bg-purple-950/80 border-purple-500/60 text-purple-200 ring-1 ring-purple-500/30' 
                : 'bg-[#141824] border-[#232b3d] text-slate-400 hover:text-slate-200'
            }`}
            title="Hide items you've already viewed or clicked"
          >
            <EyeOff className="w-3.5 h-3.5 text-purple-400" />
            <span>Hide Seen</span>
            <span className="px-1.5 py-0.2 rounded bg-purple-900/60 text-purple-300 text-[10px] font-mono font-semibold">
              {hideViewed ? `${unseenCount} unseen` : `${seenCount} seen`}
            </span>
          </button>

          <button
            type="button"
            id="btn-filter-hide-no-condition"
            onClick={onToggleHideNoCondition}
            className={`px-2.5 py-1 rounded-md text-xs font-medium border flex items-center gap-1.5 transition-colors ${
              hideNoCondition 
                ? 'bg-slate-800/80 border-slate-500/60 text-slate-200 ring-1 ring-slate-500/30' 
                : 'bg-[#141824] border-[#232b3d] text-slate-400 hover:text-slate-200'
            }`}
            title="Hide items that have no condition/detail info — Mercari/Rakuten rows are exempt, because their search cards never carry a condition (§T22)"
          >
            <Filter className="w-3.5 h-3.5 text-slate-400" />
            <span>Only Detailed</span>
          </button>

          {/* §T54: Sold. The DEFAULT is "showing", so the resting state has to look like a
              state rather than an invitation to press something: the label says `Sold shown`
              and the badge carries the count, while the *pressed* state says `Hide sold`.
              The wording comes from `utils/soldState.ts` so the tooltip and the predicate can
              never drift apart, and both states are words — never colour alone. */}
          <button
            type="button"
            id="btn-filter-hide-sold"
            onClick={onToggleSoldFilter}
            aria-pressed={soldFilter === "hide"}
            className={`px-2.5 py-1 rounded-md text-xs font-medium border flex items-center gap-1.5 transition-colors ${
              soldFilter === "hide"
                ? 'bg-slate-800/80 border-slate-400/70 text-slate-100 ring-1 ring-slate-400/30'
                : 'bg-[#141824] border-[#232b3d] text-slate-400 hover:text-slate-200'
            }`}
            title={soldFilterHint(soldFilter)}
          >
            {/* A struck-through tag mirrors the badge's meaning without relying on its hue. */}
            <span aria-hidden="true" className="font-mono text-[11px] leading-none text-slate-400">
              {soldFilter === "hide" ? '⊘' : '○'}
            </span>
            <span>{soldFilterLabel(soldFilter)}</span>
            {soldCount > 0 && (
              <span className="px-1.5 py-0.2 rounded bg-black/40 text-slate-300 text-[10px] font-mono font-semibold">
                {soldCount} sold
              </span>
            )}
          </button>

          {unseenCount > 0 && (
            <button
              type="button"
              id="btn-mark-all-seen"
              onClick={onMarkAllAsViewed}
              className="px-2 py-1 rounded-md text-xs font-medium bg-[#141824] hover:bg-slate-800 border border-[#232b3d] text-slate-400 hover:text-slate-200 flex items-center gap-1 transition-colors"
              title="Mark all current items as seen"
            >
              <CheckCheck className="w-3.5 h-3.5 text-slate-400" />
              <span>Mark All Seen</span>
            </button>
          )}

          <button
            type="button"
            id="btn-filter-price-drop"
            onClick={onTogglePriceDrop}
            className={`px-2.5 py-1 rounded-md text-xs font-medium border flex items-center gap-1.5 transition-colors ${
              priceDropOnly 
                ? 'bg-emerald-950/70 border-emerald-500/50 text-emerald-300' 
                : 'bg-[#141824] border-[#232b3d] text-slate-400 hover:text-slate-200'
            }`}
          >
            <TrendingDown className="w-3.5 h-3.5 text-emerald-400" />
            <span>Price Drops</span>
          </button>

          <button
            type="button"
            id="btn-filter-new-only"
            onClick={onToggleNewOnly}
            className={`px-2.5 py-1 rounded-md text-xs font-medium border flex items-center gap-1.5 transition-colors ${
              newOnly 
                ? 'bg-blue-950/70 border-blue-500/50 text-blue-300' 
                : 'bg-[#141824] border-[#232b3d] text-slate-400 hover:text-slate-200'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5 text-blue-400" />
            <span>New (24h)</span>
          </button>

          <button
            type="button"
            id="btn-filter-watchlist"
            onClick={onToggleWatchlistOnly}
            className={`px-2.5 py-1 rounded-md text-xs font-medium border flex items-center gap-1.5 transition-colors ${
              watchlistOnly 
                ? 'bg-amber-950/70 border-amber-500/50 text-amber-300' 
                : 'bg-[#141824] border-[#232b3d] text-slate-400 hover:text-slate-200'
            }`}
          >
            <Bookmark className="w-3.5 h-3.5 text-amber-400" />
            <span>Saved Watchlist</span>
          </button>
        </div>
      </div>
    </div>
  );
};
