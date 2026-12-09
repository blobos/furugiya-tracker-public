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
// §T86: the brand dropdown's option list comes from `GET /api/brands` (passed in as
// `brandRows`), never from `MASTER_CATALOG` — a compiled array cannot know about a brand added
// on the Brands page. The pure half lives in `utils/brandDropdown.ts`.
import {
  BRAND_FILTER_ALL_LABEL,
  BRAND_FILTER_ALL_VALUE,
  BrandDropdownPayload,
  BrandSourceState,
  brandFilterOptions,
  describeBrandSource,
  disabledProps,
  withSelectedBrand,
} from '../utils/brandDropdown';
import { SORT_OPTIONS, sortOption, toFeedSortKey } from '../utils/sortOptions';
import {
  PRODUCT_CATEGORIES,
  PRODUCT_CATEGORY_LABELS,
  describeCategorySelection,
  isAllCategoriesChecked,
  toggleAllCategories,
  toggleCategory,
} from '../utils/productCategories';
// §T113: only the SYMBOL table is still needed here — the toolbar renders the currency it is
// showing. `CURRENCY_OPTIONS` / `CURRENCY_LABELS` went with the `<select>`'s option list, which
// now lives in the menu and offers `TARGET_CURRENCY_OPTIONS`.
import { CURRENCY_SYMBOLS } from '../utils/currencyPairs';
// §T54: the toggle's label and tooltip live in one pure module with the rest of the sold-state
// rules, so the wording the user reads and the predicate that acts on it cannot drift.
import { SoldFilter, soldFilterHint, soldFilterLabel } from '../utils/soldState';
// §T71: the footer renders the same control, so the button is one component rather than
// two copies of this markup that would drift on the scope and the disabled rule.
import { MarkAllSeenButton } from './MarkAllSeenButton';
// §T111: the Undo offer's shape lives in the pure module with its rules, so this component only
// passes it through — it never decides what is undoable.
import type { SeenUndoOffer } from '../utils/seenUndo';
// §T81: the row's ARRANGEMENT (one dropdown group, chips, then the bulk action in a group of
// its own) and its wording, as pure data — pinned by `toolbarLayout.test.ts`.
import {
  CONDITION_ALL_LABEL,
  DROPDOWN_PANEL_LABEL,
  ONLY_DETAILED_HINT,
  SIZE_ALL_LABEL,
  TOOLBAR_ACTION_GROUP_CLASSES,
  TOOLBAR_ACTION_HINT,
  TOOLBAR_FILTER_GROUP_CLASSES,
  dropdownRowsFor,
  dropdownSummary,
} from '../utils/toolbarLayout';
// §T121: this file no longer imports anything from `fxFreshness`. All five helpers it used to
// take (`describeRateFreshness`, `formatRateAge`, `isRateLive`, `rateFreshness`,
// `rateFreshnessBadge`) served the two deleted elements. The rule itself is untouched and still
// tested in `fxFreshness.test.ts`; its one remaining consumer is `App.tsx`'s `#fx-rate-updated-at`.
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
  AlertTriangle,
  ChevronDown
} from 'lucide-react';

interface FilterBarProps {
  searchTerm: string;
  onSearchChange: (value: string) => void;
  /**
   * §T83: the term the feed was **actually fetched with** — the committed one, not what is
   * currently being typed. `undefined` (or equal to `searchTerm`) means the box and the
   * request agree. When they differ the box is mid-debounce, and printing the typed text as
   * if it were the applied search would claim rows the feed has not been asked for yet.
   */
  searchBasis?: string;
  selectedPlatform: PlatformType | 'all';
  onSelectPlatform: (platform: PlatformType | 'all') => void;
  selectedBrand: string;
  onSelectBrand: (brand: string) => void;
  /**
   * §T86: the brand options, straight from `GET /api/brands` — the rows themselves, not a
   * `string[]`, so this component decides the labels and the umbrellas through the tested
   * helper instead of a second copy of either rule.
   *
   * Read in `App.tsx` and passed down: one reader of the route, refetched on a view change and
   * after the Brands page writes, so a brand added there appears here with no app reload.
   */
  brandRows: BrandDropdownPayload;
  /** Whether that read is in flight, done, or failed — the three honest renders (§T86 d). */
  brandSource: BrandSourceState;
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
  /**
   * §T93 part 2: how many listings **this page** is showing. It is the Mark-all-seen
   * button's count *and* the size of the write it performs — the label says "in page"
   * (§T111 shortened the rest), so the number and the words describe one set, and the reader
   * can check both against the rows in front of them.
   */
  pageCount: number;
  /** Unseen rows among the *loaded* rows — the "Hide Seen" chip's badge (§T71), not the button. */
  unseenCount: number;
  /**
   * How many rows are marked seen — the **server's** set (`viewed_items`, §T96), so it is the
   * same number in every browser. It used to be "how many rows this browser has marked seen".
   */
  seenCount: number;
  onMarkAllAsViewed: () => void;
  /**
   * §T111: the Undo offer for the press that just happened, or `null`. Passed straight through to
   * `MarkAllSeenButton`, which renders the transient control — the FilterBar instance and the
   * footer instance therefore offer the **same** undo, from the same `App` state, rather than two
   * copies of it (the §T41/§T71 rule this whole area follows).
   */
  undo: SeenUndoOffer | null;
  /** §T111: press Undo — `App` replays `unmarkItemViewed()` over `undo.keys`. */
  onUndoMarkAllSeen: () => void;
  /**
   * §T53: the currency being VIEWED in — JPY (the unconverted base) or the target. The
   * pair itself is `{ base: 'JPY', target: currencyTarget }`, always.
   */
  currency: Currency;
  /** One click: switches to the next currency in the cycle (§T53). */
  onToggleCurrency: () => void;
  /**
   * The **setting** — which currency the pair converts into. JPY stays the base (prices are
   * stored in JPY); this is the other side. §T113 made it **read-only here**: the control
   * that sets it is the one in the burger menu (`#select-menu-currency-target`), because the
   * `<select>` beside this toolbar and the one in Options → Currency were two widgets for one
   * value. The toolbar still RENDERS the target (in the toggle's label and its titles), so it
   * keeps the value and no longer needs the setter.
   */
  currencyTarget: Currency;
  /** The rate for the CURRENT pair: `1 JPY = exchangeRate <target>`. */
  exchangeRate?: number;
  /**
   * §T126: **the three either/or-else-delete props are gone.** `rateSource`, `rateStale` and
   * `rateError` were declared here and destructured below and read by nothing in the render body
   * (`grep -n 'rateSource\|rateStale\|rateError' src/components/FilterBar.tsx | awk -F: '$1>353'`
   * → **0 lines**), the leftover of §T121's deletion of the `#fx-rate-freshness` badge. A prop with
   * no reader is the §T112 defect class: `App` paid to compute and pass three facts about the rate
   * and the toolbar could not tell the user any of them, which is *why* the feed was silent.
   *
   * They are **deleted**, not given a reader, because the reader §T126 added is the
   * `FxRateFallbackBanner` above the feed — a separate component, with its own rule in
   * `utils/fxRefresh.ts` (`fxFallbackNotice()`), and placing it here would have put a
   * whole-feed statement inside a filter toolbar.
   *
   * **`rateAgeSeconds` went too, and this card's own test found it.** The card's `grep -c
   * 'rateSource\|rateStale\|rateError'` counted **8**, but `rateAgeSeconds` had exactly the same
   * shape: declared (here) and destructured (below) and rendered by nothing. `App` *does* read a
   * `rateAgeSeconds`, but through `AppMenu`'s age line (`describeRateUpdatedAt()`, a different
   * component that re-declares the prop) — never through this one. `FxRateFallbackBanner`'s suite
   * (`src/utils/fxFallbackNotice.test.ts`, section 11) asserts the general property for every rate
   * prop, which is how the fourth one surfaced: **the fix for a class of defect has to be a test
   * for the class, not three deletions.**
   */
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
  searchBasis,
  selectedPlatform,
  onSelectPlatform,
  selectedBrand,
  onSelectBrand,
  // §T86: the brand options and the state of the read that produced them.
  brandRows,
  brandSource,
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
  pageCount,
  unseenCount,
  seenCount,
  onMarkAllAsViewed,
  undo,
  onUndoMarkAllSeen,
  currency,
  onToggleCurrency,
  currencyTarget,
  exchangeRate,
  // §T126: `rateSource` / `rateStale` / `rateError` / `rateAgeSeconds` are no longer
  // destructured — none of them is declared any more. The feed's caveat is
  // `FxRateFallbackBanner`'s, and the rate's AGE belongs to `AppMenu`'s line, which is the
  // component that renders it (§T119's `#fx-rate-updated-at`). This toolbar shows the RATE.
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

  /**
   * §T81: Categories, Conditions and Sizes are ONE dropdown group, and this is its collapsed
   * trigger. It is built from exactly the three states the three old controls already read —
   * the §T53 category **set**, and the two single values where `'all'` means "no constraint" —
   * so nothing about what either filter selects has moved. `dropdownRowsFor` keeps the old
   * visibility rule: a field no listing in the feed provides gets no row at all.
   */
  const dropdownAvailable = {
    conditions: availableConditions.length > 0,
    sizes: availableSizes.length > 0,
  };
  const dropdownRows = dropdownRowsFor(dropdownAvailable);
  const filteredDropdowns = useMemo(
    () =>
      dropdownSummary({
        categories: selectedCategories,
        categorySummary: describeCategorySelection(selectedCategories),
        condition: selectedCondition,
        size: selectedSize,
        available: dropdownAvailable,
      }),
    // `dropdownAvailable` is rebuilt each render; its two booleans are the real inputs.
    [selectedCategories, selectedCondition, selectedSize, availableConditions.length, availableSizes.length]
  );

  /**
   * §T86: the brand options come from `GET /api/brands`, **not** from `MASTER_CATALOG`.
   *
   * The report: *"also brands added via the brand page aren't listed in the brands drop down
   * menu."* The old list was a TypeScript array compiled into the bundle, so a brand created on
   * the Brands page (§T74/T75) wrote to `brands` and changed nothing here — the dropdown, its
   * count and the catalogue could all disagree. This is the mirror of §T70.
   *
   * The list is **passed in** (`brandRows`, read once in `App.tsx`) rather than fetched here,
   * so there is one reader of `GET /api/brands` and the refetch is tied to the app's own view
   * change and to the Brands page's writes — not to this component's mount. One fetch, one
   * cache: the §T22-shaped rule §T74 already follows.
   *
   * `brandSourceStatus` keeps the three honest states apart, and all of them are rendered by
   * `brandFilterOptions()`/`describeBrandSource()` in `utils/brandDropdown.ts`, where they are
   * pinned under `tsx`: a read in flight shows no compiled list, a failed read says it failed,
   * and an **empty successful** read says the catalogue is empty (§T22).
   *
   * §T70's umbrella rule is unchanged in effect — the sublabel's own option is still withdrawn
   * — but it now runs on the server's rows inside `brandFilterOptions()`.
   */
  const brandOptionList = useMemo(
    () => withSelectedBrand(brandFilterOptions(brandRows, brandSource), selectedBrand),
    [brandRows, brandSource, selectedBrand]
  );
  /**
   * The one sentence under the select. `null` for a healthy read — the options are the answer —
   * and words for loading, failed and emptily-successful, so a short menu is never silent.
   */
  const brandSourceSentence = describeBrandSource(brandSource);

  // §T121: `rateTitle`, `rateAgeText` and `rateFreshnessClass` were computed here for the two
  // deleted elements (`#btn-refresh-fx` and `#fx-rate-freshness`). The same facts are now read in
  // `App.tsx` for `#fx-rate-updated-at` in the menu, through the same `fxFreshness.ts` helpers —
  // so the rule still lives in one tested place; it just has one consumer instead of two.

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
            /* §T83: the search is the SERVER's now — it reaches every page, not just the
               loaded one — so the placeholder promises what actually happens: a title /
               Japanese-title substring over the whole retained window, composed with the
               brand and platform pills below. */
            placeholder="Search every page by title or Japanese keyword..."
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
          {/* §T83: while the box is ahead of the request (mid-debounce) say so, instead of
              letting the previous result set look like the answer to what has been typed. */}
          {searchBasis !== undefined && searchBasis !== searchTerm.trim() && (
            <span
              id="search-status"
              className="absolute -bottom-4 left-1 text-[10px] text-slate-500"
            >
              {searchTerm.trim() ? 'searching…' : 'search cleared'}
            </span>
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
            {/*
              §T86: "All Designer Brands (51)" is now "All listings". The old label named a
              list the control does not own and carried `MASTER_CATALOG.length` — a count that
              disagreed with the database the options come from the moment they diverged. No
              count is rendered: the options ARE the count, and the only honest source for one
              would be the same list that is already on screen.
            */}
            <option value={BRAND_FILTER_ALL_VALUE}>{BRAND_FILTER_ALL_LABEL}</option>
            {brandOptionList.map((b) => (
              // `disabled` only on a placeholder (loading / failed / empty): a filter can never
              // be set to a message, and `value` is always the brand's own spelling otherwise.
              <option key={b.id} value={b.value} {...disabledProps(b)}>
                {b.label}
              </option>
            ))}
          </select>

          {/* §T86 acceptance (d): a failed or still-loading read is VISIBLE, not a silently
              short menu. The same sentence the pure suite pins (`describeBrandSource`). */}
          {brandSourceSentence && (
            <span
              id="brand-source-status"
              role={brandSource.status === 'error' ? 'alert' : 'status'}
              title={brandSourceSentence}
              className={`text-[10px] whitespace-nowrap max-w-[16rem] truncate ${
                brandSource.status === 'error' ? 'text-rose-300' : 'text-slate-500'
              }`}
            >
              {brandSourceSentence}
            </span>
          )}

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

          {/* §T93 part 3 / §T124: say WHICH scope the order has. **Every** mode is now the
              server's order over the whole filtered window — the report was that it sorted only
              the shown page — so the reader is told the number they see is in global order.
              `unseen-first` used to be the one exception ("page only") because the feed query
              did not join the seen set; §T124 joined it, so the exception and its sentence are
              both gone rather than left as a stale claim. */}
          <span
            id="sort-scope"
            className="text-[10px] font-mono text-slate-500 whitespace-nowrap"
            title={
              sortBy === 'unseen-first'
                ? "'Unseen First' is ordered by the server across every listing the filters match: your seen flags live on the server (§T96, joined into the feed query by §T124), so an unseen row on a later page is served on page 1."
                : 'Sorted by the server across every listing the filters match — not just this page.'
            }
          >
            whole feed
          </span>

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
                  {/* §T121: the `#fx-rate-freshness` word badge used to sit here ("live" /
                      "aging" / "stale" / "fallback"). It is deleted: the rate's age and its
                      provenance now live with the control that selects the rate (the menu's
                      currency dropdown, `#fx-rate-updated-at`), and a second verdict a few
                      centimetres from the number was the duplication the owner pointed at.
                      What stays is the NUMBER and the pair it belongs to — `HK$ HKD @ 0.0487
                      /¥` — which is the fact a reader needs, with no adjective attached. */}
                  <span className="text-slate-500">@</span>
                  <span className="text-emerald-300">{(exchangeRate ?? 1).toFixed(4)}</span>
                  <span className="text-slate-500">/¥</span>
                </>
              )}
              <span className="text-[10px] text-slate-500 hidden xl:inline">
                {currency === 'JPY' ? `→ ${currencyTarget}` : '→ JPY'}
              </span>
              {/* §T121: the spinning `RefreshCw` went with `#btn-refresh-fx`. `isFetchingRate` is
                  set only by the refresh handler that pill's click called, so once the pill is
                  gone the icon could never spin — a static arrow that implies a refresh is
                  available. The refresh path itself is §T121-pending (see the card); when it
                  lands, its affordance belongs beside the age in the menu, not here. */}
            </button>

            {/* §T113: the target currency's `<select>` is NOT here any more.
                It used to sit right here, and an identical control sat in
                Options → Currency: two widgets for one setting, so whichever one
                the user had last touched, the other was a lie. The owner asked for
                it *in the menu* — "move the currency drop down menu directly to the
                menu (not a new page in the menu)" — so it is now one control inside
                the burger menu (`#select-menu-currency-target`). Keeping it here as
                well would have made the duplication worse, not better.
                What stays is what was never duplicated: the `¥ JPY -> HK$ HKD @ rate`
                toggle above (a different value — the currency being VIEWED in) and
                the §T57 freshness badge beside it. The rate belongs here, next to
                the thing it converts. */}

            {/* §T121: the `#btn-refresh-fx` age pill that used to sit here is DELETED.
                The owner, 2026-12-03: *"if last refresh in burger, then no need pill next to
                active currency/yen swap/toggle"* — and §T119 had just put `Updated 4h 58m ago`
                under the currency dropdown in the menu. Two renderings of one timestamp, one of
                them a button, is the §T113 duplication this area was already cleaned of once.

                **What the deletion cost, and why nothing is stranded.** The pill's click called
                `refreshExchangeRate()`, which re-READ `/api/exchange-rate` — it never sent
                `force_refresh=true` (`grep -rn 'force_refresh' src/` was **0** before this card),
                so with the scanner idle it could not make the number newer: it re-rendered the
                same age it was already showing. The age it displayed still exists, in the menu,
                with the same colour rule. What is genuinely gone is the *re-read*, and the
                replacement for that is the card this deletion is part of — see the card for
                whether it should become a real fetch.
                The record survives because the rate itself is still on the toggle above
                (`HK$ HKD @ 0.0487 /¥ live`) and the age is still in the menu. */}

            {/* §T121: `#fx-rate-freshness` — the word-only badge ("live" / "aging" / "stale" /
                "fallback") — is deleted from the token row *below*, for the same reason: it is a
                second statement about the same rate, a few centimetres from the number, and the
                owner's sentence names the pill and the badge together as the group that should go
                once the age lives in the menu. */}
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
                  icon/dashed border merely reinforces it (§T30 acceptance c).

                  §T99: the tag only renders when it has something to SAY. `yielding`'s
                  short label is deliberately empty ("Mercari 23,525" already means
                  scanned), so a healthy pill shows its count and nothing else; `empty`
                  ('scanned · 0 rows') and `never_scanned` ('never scanned') keep their
                  untruncated words — that distinction is §T29's regression guard. */}
              {scanLabel && scanLabel.short && (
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

      {/* Row 3 (§T81): ONE dropdown group, then the filter chips, then the bulk action in a
          group of its own.

          Before this card the row held three unrelated things in two columns: the §T53
          category button, the two condition/size `<select>`s beside it, and a chip row in
          which "Mark all seen" sat shoulder to shoulder with the filter toggles — which is
          the user's first complaint (*"Move 'Mark As Seen' so it's not mixed with the
          filters"*). The three dropdown-style filters are now one control with three
          labelled sections, and the bulk action is a separate, labelled group.

          **No filter's meaning moved.** The chips and the panel call exactly the handlers
          they called before; the category set (§T53), the two single values and the
          "hidden when no listing provides the field" rule are all unchanged, and
          `toolbarLayout.test.ts` pins the rule and the set algebra. */}
      <div className="flex items-start justify-between gap-x-4 gap-y-2 flex-wrap pt-1">
        {/* ---- Group 1: Categories · Conditions · Sizes, one dropdown ---- */}
        {/* The design, chosen and justified: ONE combined panel, not three `<select>`s side by
            side. Three side-by-side selects would still read as three separate controls (the
            user's words name a single "drop down menu"), could not hold the §T53 category
            CHECKBOX SET at all (a `<select multiple>` is a different interaction from the
            one §T53 shipped), and would keep the row three widgets wide at 375px. One panel
            puts all three under one trigger, keeps each row's existing widget, and is still
            one widget wide when collapsed. */}
        <div className="relative" ref={categoryMenuRef}>
          <button
            type="button"
            id="btn-dropdown-filters"
            onClick={() => setCategoryMenuOpen((open) => !open)}
            aria-haspopup="true"
            aria-expanded={categoryMenuOpen}
            aria-controls="dropdown-filters-menu"
            aria-label={`${DROPDOWN_PANEL_LABEL}: ${filteredDropdowns.label}`}
            title={
              `${DROPDOWN_PANEL_LABEL}: ${filteredDropdowns.label}` +
              (filteredDropdowns.activeCount > 0
                ? ` — narrowing on: ${filteredDropdowns.narrowed.join(', ')}`
                : ' — nothing narrowed') +
              '. Open to choose categories, condition and size.'
            }
            className={`px-3 py-1 rounded-md text-xs font-medium transition-colors flex items-center gap-1.5 border ${
              filteredDropdowns.activeCount > 0
                ? 'bg-blue-950/60 border-blue-500/50 text-blue-200'
                : 'bg-[#141824] border-transparent text-slate-300 hover:text-slate-100 hover:bg-[#1c2233]'
            }`}
          >
            <Filter className="w-3.5 h-3.5 shrink-0 text-slate-400" aria-hidden="true" />
            {/* §T33 words, not colour: the button says WHAT is narrowed even before the
                amber-and-blue state is read. A hidden row is never named (see
                `dropdownSummary`). */}
            <span id="dropdown-filters-label" className="max-w-[16rem] truncate">
              {filteredDropdowns.label}
            </span>
            {filteredDropdowns.activeCount > 0 && (
              <span
                className="font-mono text-[10px] px-1.5 py-0.2 rounded bg-black/30 text-slate-200"
                aria-hidden="true"
              >
                {filteredDropdowns.activeCount}
              </span>
            )}
            <ChevronDown
              className={`w-3 h-3 transition-transform ${categoryMenuOpen ? 'rotate-180' : ''}`}
              aria-hidden="true"
            />
          </button>

          {categoryMenuOpen && (
            <div
              id="dropdown-filters-menu"
              role="group"
              aria-label={DROPDOWN_PANEL_LABEL}
              className="absolute z-30 mt-1.5 left-0 w-72 rounded-xl bg-[#131722] border border-[#283247] shadow-xl p-2 space-y-1"
            >
              {/* ---- Categories: the §T53 checkbox SET, unchanged ---- */}
              {dropdownRows.some((row) => row.key === 'categories') && (
                <div role="group" aria-labelledby="dropdown-row-categories">
                  <div className="flex items-center justify-between px-2 pt-1 pb-1 border-b border-[#232a3b] mb-1">
                    <span id="dropdown-row-categories" className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                      Categories
                    </span>
                    <span className="text-[10px] font-mono text-slate-500">
                      {selectedCategories.length}/{PRODUCT_CATEGORIES.length}
                    </span>
                  </div>
                  {/* All Items: ticks every bucket, then clears them all. Its `checked` is the
                      DERIVED `isAllCategoriesChecked` state (§T53), never stored. */}
                  <label
                    className="flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-[#1c2233] cursor-pointer"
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
                </div>
              )}

              {/* ---- Conditions / Sizes: the same two single `<select>`s, each in its own
                  labelled section and only when a listing in the feed provides the field. ---- */}
              {dropdownRows
                .filter((row) => row.key !== 'categories')
                .map((row) => {
                  const isCondition = row.key === 'conditions';
                  const allLabel = isCondition ? CONDITION_ALL_LABEL : SIZE_ALL_LABEL;
                  return (
                    <div key={row.key} role="group" aria-labelledby={`dropdown-row-${row.key}`}>
                      <div className="flex items-center justify-between px-2 pt-1.5 pb-1 border-b border-[#232a3b] mb-1">
                        <span id={`dropdown-row-${row.key}`} className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                          {row.label}
                        </span>
                        <span className="text-[10px] font-mono text-slate-500">
                          {(isCondition ? selectedCondition : selectedSize) === 'all' ? 'any' : 'narrowed'}
                        </span>
                      </div>
                      <select
                        id={isCondition ? 'select-condition-filter' : 'select-size-filter'}
                        value={isCondition ? selectedCondition : selectedSize}
                        onChange={(e) =>
                          isCondition ? onSelectCondition(e.target.value) : onSelectSize(e.target.value)
                        }
                        aria-label={row.label}
                        className="w-full bg-[#10141e] border border-[#232a3b] text-slate-200 text-xs rounded-lg px-2 py-1.5 focus:outline-none focus:border-blue-500 cursor-pointer"
                      >
                        <option value="all">{allLabel}</option>
                        {(isCondition ? availableConditions : availableSizes).map((value) => (
                          <option key={value} value={value}>{value}</option>
                        ))}
                      </select>
                    </div>
                  );
                })}

              <div className="flex items-center justify-between pt-1.5 mt-1 border-t border-[#232a3b]">
                <button
                  type="button"
                  id="btn-category-clear"
                  onClick={() => {
                    onSelectCategories([]);
                    if (dropdownAvailable.conditions) onSelectCondition('all');
                    if (dropdownAvailable.sizes) onSelectSize('all');
                  }}
                  title="Clear every row of this panel: all categories, All Conditions, All Sizes"
                  className="text-[11px] text-slate-400 hover:text-slate-200 px-2 py-1"
                >
                  Clear all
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

        {/* ---- Group 2: the filter chips, ALWAYS rendered ---- */}
        {/* §T81 report 2. There is no reveal toggle and there never was one on this row
            (measured: 0 hits for a "visible filters" control in `src/`), so nothing had to be
            deleted — but "Only Detailed" was the chip the user meant, and the guarantee is
            now explicit: the chips are rendered unconditionally and the group WRAPS when it
            does not fit instead of hiding a control that still filters when it is out of
            sight. `TOOLBAR_FILTER_GROUP_CLASSES` carries the `flex-wrap`. */}
        <div className={TOOLBAR_FILTER_GROUP_CLASSES}>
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

          {/* "Only Detailed" (§T81 report 2): a filter CHIP, always on screen, never behind a
              toggle. Its predicate and wording are unchanged — `ONLY_DETAILED_HINT` is
              `main`'s tooltip word for word, and what it hides is pinned by
              `onlyDetailedHides()` in `toolbarLayout.test.ts`. */}
          <button
            type="button"
            id="btn-filter-hide-no-condition"
            onClick={onToggleHideNoCondition}
            aria-pressed={hideNoCondition}
            className={`px-2.5 py-1 rounded-md text-xs font-medium border flex items-center gap-1.5 transition-colors ${
              hideNoCondition 
                ? 'bg-slate-800/80 border-slate-500/60 text-slate-200 ring-1 ring-slate-500/30' 
                : 'bg-[#141824] border-[#232b3d] text-slate-400 hover:text-slate-200'
            }`}
            title={ONLY_DETAILED_HINT}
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

          <button
            type="button"
            id="btn-filter-price-drop"
            onClick={onTogglePriceDrop}
            aria-pressed={priceDropOnly}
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
            aria-pressed={newOnly}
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
            aria-pressed={watchlistOnly}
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

        {/* ---- Group 3: the bulk ACTION, in a group of its own (§T81 report 1) ---- */}
        {/* The user's words: *"Move 'Mark As Seen' so it's not mixed with the filters."* §T71
            already gave the button a treatment that is not a chip's (outlined amber, a counted
            label — `SEEN_ACTION_CLASSES`); what it could not fix was that it was rendered
            INSIDE the chips' `<div>`. It is now its own group with a left rule and a wider gap,
            so the row reads as *filters | action*.

            §T111 removed the visible `Bulk action` heading that used to sit here — the user's
            *"bulk action does not need to shown since there's only 1 bulk action"* — and kept
            the group's NAME for the §T33 reason: the left rule is a cue only for a reader who
            can see it, so `role="group"` + `aria-label={TOOLBAR_ACTION_HINT}` names the region
            for a screen reader. A visible label goes; an accessible name stays.

            The component, the `#btn-mark-all-seen` id and the `onMarkAllAsViewed` handler are
            §T71's. The count is §T93's: `pageCount` — the rows this page is showing — because
            that is the set the handler writes. §T81's card explicitly leaves the footer instance
            to §T71. §T111 added the Undo offer beside it (see `MarkAllSeenButton`). */}
        <div
          className={TOOLBAR_ACTION_GROUP_CLASSES}
          title={TOOLBAR_ACTION_HINT}
          role="group"
          aria-label={TOOLBAR_ACTION_HINT}
        >
          <MarkAllSeenButton
            id="btn-mark-all-seen"
            pageCount={pageCount}
            onMarkAllSeen={onMarkAllAsViewed}
            undo={undo}
            onUndo={onUndoMarkAllSeen}
          />
        </div>
      </div>
    </div>
  );
};
