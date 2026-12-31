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
// §T143: the one sentence a disabled `Grid` / `List` button says, composed beside the rule that
// disables it (`isCompactOnlyViewport()`, imported by `App`) so the words and the threshold cannot
// drift apart.
import { COMPACT_ONLY_TITLE } from '../utils/compactOnly';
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
// §T181: the brand list's display language — the three-value preference `App.tsx` owns. It is a
// prop here so the option labels change the moment the Options radios do, with no reload.
import { BrandLanguage, DEFAULT_BRAND_LANGUAGE } from '../utils/brandLanguage';
import { SORT_OPTIONS, sortOption, toFeedSortKey } from '../utils/sortOptions';
// §T134: the sort scope's words and its full sentence. `whole feed` was internal shorthand for
// "sorted across every matching listing" — the owner's *"Can you explain what whole feed 541/1193
// mean?"* — so the label said the scope and the tooltip kept the sentence. The words live in a pure
// module so `feedLabels.test.ts` can pin them without a DOM (the `toolbarLayout.ts` shape).
//
// §T137: the *label* is gone — the owner, reading it, said the row had too many stats that were not
// worth reading position. `SORT_SCOPE_LABEL` is deleted with it; what remains here is the sentence,
// which now shares the Sort `<select>`'s `title` with the dated counter's sentence
// (`sortControlTitle`). Nothing became unreachable: it was already `title`-backed.
import { sortControlTitle } from '../utils/feedLabels';
// §T161: the rows-per-page options, from the one module that owns the offered set
// (§T151: six on desktop, four on a phone, a held legal value always present).
import { pageSizeOptions } from '../utils/pageSize';
// §T153 (ask 2): the all-time chip's own words — the same pure pair the pager toggle printed
// until this card moved it up here. One label function, one tooltip function, no literal.
import { describeWindowTooltip, windowToggleLabel } from '../utils/feedWindowAge';
import type { FeedWindowAge } from '../utils/feedWindowAge';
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
// §T189: the `Sold last` display option - an ORDER, not a hide and not a sort-menu entry. Its
// words, glyph and persistence live in one pure module, the way §T54's sold chip does.
import { SOLD_LAST_CHIP_ID, soldLastGlyph, soldLastHint, soldLastLabel } from '../utils/soldLast';
// §T71: the footer renders the same control, so the button is one component rather than
// two copies of this markup that would drift on the scope and the disabled rule. §T157 removed
// the toolbar copy, so this component no longer renders a `MarkAllSeenButton` at all — the
// single render lives in the pager bar (`FooterSeenSlot` in `App.tsx`).
// §T81/§T128: the row's ARRANGEMENT (the chips beside the one dropdown group on the right edge)
// and its wording, as pure data — pinned by
// `toolbarLayout.test.ts`. §T128 added the row's own classes and the panel's anchor side, so the
// three positions the owner asked for are constants a test can read rather than literals that
// only a screenshot could check.
// T139: the condition chip's words. T137 fixed the adjacent window toggle the same way (the face
// states the state, the tooltip states the action); this module is the last chip on the row that
// still named its action, and the owner picked the label pair on 2026-12-11 (option A). The
// `id`, `aria-pressed`, `onClick` and class strings are untouched -- a rename must not be a
// behaviour change, and `conditionFilter.test.ts` asserts the wiring is byte-identical.
import { conditionFilterGlyph, conditionFilterHint, conditionFilterLabel } from "../utils/conditionFilter";
// §T144: the four aggregate filters — new / price drop / detailed only / showing all time — as the
// panel's TOP section, at every width. Their two faces, their tooltip and their glyph are all
// functions of one boolean in `aggregateFilter.ts`, so a render here can never invent a label the
// suite has not pinned (§T139's rule, applied to four controls at once).
// §T156: the four switches' PANEL rows are gone (they duplicated the chips at both widths), so
// this file no longer imports the panel-row renderer pieces (`AGGREGATE_FILTERS`, the group label,
// the glyph, the panel ids). What stays is `aggregateFilterHint`, because the two counted chips
// below use it to explain their number (`filterCountTitle`).
import { aggregateFilterHint } from "../utils/aggregateFilter";
// §T146: the two counts the header used to carry now sit beside the switches that produce them.
// `filterCounts()` is the ONE producer (`bannerStats.ts`); this file only prints what it is handed
// and never calls `newTodayChip()` / `priceDropsChip()` itself — the owner's *"just move it, not
// copy/dupilcate"*, made a property a test can read.
import {
  filterCountBadge,
  filterCountTitle,
  type FilterCounts,
} from "../utils/bannerStats";
import {
  CONDITION_ALL_LABEL,
  DROPDOWN_PANEL_LABEL,
  DROPDOWN_PANEL_POSITION_CLASSES,
  DROPDOWN_PANEL_WIDTH_CLASSES,
  SIZE_ALL_LABEL,
  TOOLBAR_FILTER_GROUP_CLASSES,
  TOOLBAR_ROW_CLASSES,
  TOOLBAR_DROPDOWN_WRAP_NARROW_CLASSES,
  TOOLBAR_FILTER_GROUP_NARROW_CLASSES,
  TOOLBAR_PANEL_SHEET_CLASSES,
  TOOLBAR_ROOT_CLASSES,
  TOOLBAR_SEARCH_ROW_CLASSES,
  TOOLBAR_TRIGGER_BREAKPOINT_CLASSES,
  PHONE_CONTROLS_ROW_CLASSES,
  PHONE_DISPLAY_LABEL,
  PHONE_DISPLAY_PANEL_ID,
  PHONE_DISPLAY_TRIGGER_ID,
  PHONE_SEARCH_COLLAPSE_ID,
  PHONE_SEARCH_EXPAND_ID,
  PHONE_SEARCH_OVERLAY_CLASSES,
  PHONE_SEARCH_ROW_CLASSES,
  SEARCH_SLOT_CLASSES,
  dropdownRowsFor,
  dropdownShortLabel,
  dropdownSummary,
} from '../utils/toolbarLayout';
// §T145: the platform row is ONE dropdown now, not seven scrolling pills. Every word, id, count
// rule and the close key are data in `platformSelect.ts`, so the trigger and its options cannot
// invent a label or a `0` the suite has not pinned — the `toolbarLayout.ts` shape (§T81).
// §T172: the per-row chrome record. `CHROME_ROW_ATTRIBUTE` is the one attribute a measured row
// carries, so the row that decides a shape and the row `App` measures cannot be two different
// boxes: the key is written where the row is rendered, and nowhere else.
import {
  CHROME_ROW_FLAGS_OFF,
  CHROME_ROW_LATCHES_OFF,
  ChromeRowFlags,
  chromeRowFlags,
} from '../utils/feedChrome';
// §T174: the search slot's three states (`collapsed` / `typing` / `open`) are ONE pure machine, so
// the overlay-versus-in-flow rule is a tested transition table rather than a boolean pair derived at
// two call sites. This component dispatches events and renders from the answer; it decides nothing.
import {
  initialSearchMode,
  nextSearchMode,
  normalizeSearchMode,
  searchSlotInFlow,
  searchSlotMounted,
  type SearchMode,
  type SearchSlotEvent,
} from '../utils/searchMode';
import {
  PLATFORM_LIST_LABEL,
  PLATFORM_SELECT_PANEL_ID,
  PLATFORM_SELECT_PANEL_POSITION_CLASSES,
  PLATFORM_SELECT_TRIGGER_CLASSES,
  PLATFORM_PILL_ROW_CLASSES,
  PLATFORM_SELECT_TRIGGER_ID,
  platformControlShape,
  platformSelectCloses,
  platformSelectOpens,
  platformSelectOptions,
  platformSelectTrigger,
  type PlatformSelectInput,
} from '../utils/platformSelect';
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
  ChevronDown,
  X
} from 'lucide-react';

interface FilterBarProps {
  /**
   * §T142: the Categories·Conditions·Sizes sheet's open/closed state, **lifted into `App`**.
   *
   * It used to be this component's own `useState`. That was fine while the panel was just a
   * disclosure, but the panel is one of the three things a phone's Back button must be able to
   * close, and a layer `App` cannot see is a layer it cannot put in the history. So the value is
   * owned by `App` and travels in here — **one boolean for one panel**, with the trigger, the
   * click-outside handler and Escape all writing through the same setter they always effectively
   * did. There is no second copy: `categoryMenuOpen` is `false` only when the panel is shut.
   */
  categoryMenuOpen: boolean;
  /** Open or close that one sheet. The trigger toggles; the two close paths set `false`. */
  onCategoryMenuOpenChange: (open: boolean) => void;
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
   * §T181: how the brand option labels are written — `bilingual` (default, today's behaviour),
   * `english` or `japanese`. It changes the label and nothing else: `value` stays the API
   * spelling, so the filter, `selectedBrand` and `withSelectedBrand()` are unaffected.
   */
  brandLanguage?: BrandLanguage;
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
  /**
   * §T146: **the two counts the header used to carry**, moved here beside the switches that
   * produce them.
   *
   * The owner: *"The header is too cramped, add the count of new and price drop to the filter price
   * drops."* … *"3. just move it, not copy/dupilcate."* So this component receives the counts as
   * **data** (`filterCounts()` in `utils/bannerStats.ts`, built from the server's
   * `/api/listings/count` numbers) and never derives one: the badge is `filterCountBadge(count)`
   * and the row's `title` is `filterCountTitle(count, hint)`. One producer, one render site.
   *
   * A `null` count prints **no badge** — not a `0`, which would claim the switch serves nothing.
   */
  filterCounts: FilterCounts;
  watchlistOnly: boolean;
  onToggleWatchlistOnly: () => void;
  hideViewed: boolean;
  onToggleHideViewed: () => void;
  hideNoCondition: boolean;
  onToggleHideNoCondition: () => void;
  /**
   * §T144: the retention window — `true` is `days=all`, `false` is the last 30 days.
   *
   * It is **§T137's boolean**, read and written by the chip row's own toggle
   * (`#btn-window-toggle`, §T153 — it lived in the pager as `${pagerId}-window-toggle` until
   * §T153 moved it up beside the other state chips). The panel's `all_time` row is a **second
   * view of the same state**, not a second state: `App` passes `feedAllTime` and the same
   * `toggleFeedAllTime` to both, so the controls cannot disagree and there is one writer
   * (`setFeedAllTime`) in the whole app.
   */
  allTime: boolean;
  /** §T144/§T153: press the `all_time` row or the chip — the one handler, wired to the same boolean. */
  onToggleAllTime: () => void;
  /**
   * §T153 (ask 2): the age of the retained inventory and the retention ceiling, for the chip's
   * tooltip — the same two facts the pager toggle composed its `title` from until it moved up
   * here. `null` means "not answered yet", which suppresses the claim (§T59).
   */
  windowAge: FeedWindowAge | null;
  /** §T59: `LISTING_RETENTION_DAYS` as the server resolved it; `null` when it did not say. */
  retentionDays: number | null;
  /**
   * §T54: how the feed treats **sold** rows. `'show'` (the default) keeps them — the user
   * asked for exactly that, because a past price is useful for comparing against — and
   * `'hide'` narrows the feed to live stock. This is the only narrowing the card adds; the
   * sold/not-sold *labelling* happens on every card, regardless of this setting.
   */
  soldFilter: SoldFilter;
  onToggleSoldFilter: () => void;
  /**
   * §T189: the `Sold last` display option - `true` when sold rows are listed after the live ones.
   * A **display** switch beside `soldFilter` (which HIDES sold rows): this one orders them, and the
   * order is the SERVER's over the whole filtered window (`?sold_last=true` on `/api/listings`), so
   * it holds across pages. Nothing is filtered here - `soldCount` and the sold badge are untouched.
   */
  soldLast: boolean;
  onToggleSoldLast: () => void;
  /** How many of the loaded rows the SOLD badge marks — shown on the toggle, never a guess.
   *  §T151: restored for desktop only (`!compactOnly`); a phone renders no count. */
  soldCount: number;
  /** Unseen rows among the *loaded* rows — the "Hide Seen" chip's badge (§T71), not the button.
   *  §T151: restored for desktop only (`!compactOnly`); a phone renders no count. */
  unseenCount: number;
  /**
   * How many rows are marked seen — the **server's** set (`viewed_items`, §T96), so it is the
   * same number in every browser. §T151: restored for desktop only (`!compactOnly`).
   */
  seenCount: number;
  /**
   * §T157: the `pageCount` / `onMarkAllAsViewed` / `undo` / `onUndoMarkAllSeen` props are **gone**
   * from the toolbar. They were read only by the toolbar's `MarkAllSeenButton`, which the owner
   * asked to move into the pager frame's right edge; the pager's copy (`FooterSeenSlot`) already
   * carries the same `pageCount` and handler through `FeedPagerState`. A prop with no reader is the
   * §T126 defect class, so they are deleted rather than left declared.
   */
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
  /**
   * §T143: the view **actually on screen**, not the raw choice — `App` derives it with
   * `effectiveViewMode(viewMode, windowWidth)`, so on a phone this is always `'compact'` and the
   * active highlight follows what the grid below is drawing.
   */
  viewMode: ViewMode;
  onSelectViewMode: (mode: ViewMode) => void;
  /**
   * §T143: below `PHONE_MAX_WIDTH` (640) compact is the only view, so `Grid` and `List` are
   * **disabled with a reason** rather than hidden: the owner's *"for mobile only allow compact
   * mode"*. A disabled button that explains itself is a rule; a button that looks live and does
   * nothing is the §T129 defect class, and a button that silently disappears looks like a bug.
   *
   * The flag is passed in rather than read from `window` here, because this component is rendered
   * by the showcase's `App.tsx` too and a second `window.innerWidth` reader would be a second
   * breakpoint in everything but name — `isCompactOnlyViewport()` is the one rule, in `App`.
   */
  compactOnly?: boolean;
  /**
   * §T172: **the per-row chrome record** — `chromeRows.platform` is the PLATFORM row's own
   * answer, `chromeRows.filters` the filter row's, and so on. Every placement decision below reads
   * the one row it belongs to; there is no bar-wide boolean any more (§T167's `mobileChrome` is
   * deleted, not parked — see `utils/feedChrome.ts`).
   *
   * A row decides its own shape and nothing else, which is the owner's ask, 2026-12-23: *"a row
   * that wraps should compact only itself (its platform pills stay pills, only that row's
   * controls shrink), so the platform control stops moving into the filter row just because a
   * different row wrapped."*
   *
   * The default is derived from `compactOnly` so a caller that passes only the 640 px flag (as
   * every caller did before this card) keeps its previous behaviour: on a phone every row is
   * compact.
   */
  chromeRows?: ChromeRowFlags;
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
  /**
   * §T161: the rows-per-page select, **moved here from `FeedPager`** at both widths.
   *
   * The owner: *"Move # of items per page from footer to display drop-down"* — and the
   * alternative (keep a pager copy on desktop) was refused on purpose: a second control
   * for one state is the §T99/§T121/§T141 defect class, and the pager select is what
   * stopped the footer row fitting §T157's Mark-all guard. So there is ONE select, hoisted
   * exactly like §T156's `viewModeControl`: one literal `id`, mounted in the `Display`
   * sheet (when the `display` row is compact) or beside the view controls in a wide
   * `display` row — never both, so never two DOM ids.
   *
   * `onPageSizeChange` is `App`'s `handleFeedPageSizeChange` (the one writer, §T23);
   * `pageSizeViewportWidth` is `App`'s live `windowWidth`, so the offered set follows a
   * resize (§T151) while a held value is never re-defaulted; `pageSizeLoading` is the
   * flag the pager select was disabled with. All three are optional with inert defaults
   * so the showcase's `App.tsx` (and any other caller) keeps compiling; `App` passes all.
   */
  pageSize?: number;
  pageSizeViewportWidth?: number;
  pageSizeLoading?: boolean;
  onPageSizeChange?: (next: number) => void;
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
  // §T142: lifted into `App` so the sheet can be one of the history layers Back closes.
  categoryMenuOpen,
  onCategoryMenuOpenChange,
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
  brandLanguage = DEFAULT_BRAND_LANGUAGE,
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
  // §T146: the two counts the header used to carry — data, never derived here.
  filterCounts,
  watchlistOnly,
  onToggleWatchlistOnly,
  hideViewed,
  onToggleHideViewed,
  hideNoCondition,
  onToggleHideNoCondition,
  // §T144: the panel's `all_time` row reads and writes the pager's own boolean.
  allTime,
  onToggleAllTime,
  // §T153 (ask 2): the chip's tooltip facts, threaded from `App` (see the props doc above).
  windowAge,
  retentionDays,
  soldFilter,
  onToggleSoldFilter,
  soldLast,
  onToggleSoldLast,
  // §T151: the three counts are props again, read only inside !compactOnly branches below.
  // §T157: pageCount / onMarkAllAsViewed / undo / onUndoMarkAllSeen went with the toolbar's
  // Mark-all-seen copy (the pager renders the single one).
  soldCount,
  unseenCount,
  seenCount,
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
  // §T143: false/absent on a desktop, true below `PHONE_MAX_WIDTH`. Defaulted so the showcase's
  // `App.tsx` and any other caller keep compiling unchanged (a desktop, which is the
  // conservative direction: nothing is disabled that used to work).
  compactOnly = false,
  // §T172: the one record every placement below reads. A caller that passes only `compactOnly`
  // (as every caller did before this card) gets every row compact, i.e. the old phone behaviour;
  // `App` passes the measured record so each row can answer for itself.
  chromeRows = chromeRowFlags(compactOnly, CHROME_ROW_LATCHES_OFF),
  gridColumns,
  onGridColumnsChange,
  compactColumns,
  onCompactColumnsChange,
  platformTotals,
  allTotal,
  platformScanStates = [],
  // §T161: defaults keep a caller that does not pass them compiling; `App` passes all three.
  pageSize = 600,
  pageSizeViewportWidth = 1200,
  pageSizeLoading = false,
  onPageSizeChange = (_next: number) => {},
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

  /* §T145: the platform dropdown's own open/closed value, its ref and the two resolved halves.
   *
   * **The state is LOCAL, and that is a decision with a reason.** `categoryMenuOpen` is `App`'s
   * because §T142 made that panel one of the three history layers a phone's Back button closes.
   * The platform list is not: it is a *choice* control one press from being re-opened, it holds no
   * half-made edit (unlike the category panel's checkbox set), and making it a fourth history layer
   * would need an `App` prop, a `historyNav` layer and three more tests for a list a user closes by
   * picking from it. What it DOES keep is the part the card names: Escape closes it, a click
   * outside closes it, and `aria-expanded` says which state it is in — the contract §T142 established
   * for the sheet, at the scope this control actually needs.
   *
   * Everything the trigger and the rows *say* is `platformSelect.ts`'s: this file resolves the
   * inputs once and renders two functions' output, so no count, label or scan word is typed here. */
  const [platformMenuOpen, setPlatformMenuOpen] = useState(false);
  const platformMenuRef = useRef<HTMLDivElement | null>(null);

  const platformSelectInput: PlatformSelectInput = {
    platforms,
    selectedPlatform,
    platformTotals,
    allTotal,
    scanStates: scanStatesByPlatform,
  };
  const platformOptions = platformSelectOptions(platformSelectInput);
  const platformTrigger = platformSelectTrigger(platformSelectInput);

  useEffect(() => {
    if (!platformMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (platformMenuRef.current && !platformMenuRef.current.contains(event.target as Node)) {
        setPlatformMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (platformSelectCloses(event.key)) setPlatformMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [platformMenuOpen]);

  /**
   * §T156: the phone's `Display` sheet — local state, for §T145's reason: it is a choice
   * control one press from being re-opened, it holds no half-made edit, and making it a history
   * layer would need an `App` prop for a sheet a user closes by picking from it. It keeps the
   * three contracts the platform list keeps: Escape closes it, a click outside closes it, and
   * `aria-expanded` says which state it is in.
   */
  const [displayMenuOpen, setDisplayMenuOpen] = useState(false);
  const displayMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!displayMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (displayMenuRef.current && !displayMenuRef.current.contains(event.target as Node)) {
        setDisplayMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDisplayMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [displayMenuOpen]);

  /**
   * §T156: the search box collapses to a magnifier button and expands on a press — at BOTH
   * widths (*"for both: search expands on click"*).
   *
   * It is MOUNTED whenever the box holds a term, so a search that is filtering the feed can never be
   * hidden behind a collapsed button (§T81's *"a hidden filter that still filters"* rule). The
   * press path is `#btn-search-expand` → `#input-listings-search`; the input keeps its id, so
   * every probe written before this card still finds the field, one press later.
   *
   * §T174: the slot has **three** states, not two — `collapsed` (the magnifier), `typing` (the field,
   * floating over the row) and `open` (the field, in the row, filling the space up to the brand/sort
   * group). The rule lives in `utils/searchMode.ts` and is walked there by a suite; this component
   * only dispatches events into it. The owner's sentence that split the third state out of §T171's
   * single boolean (2026-12-23): *"after clicking away regardless if anything as been searched,
   * don't have it overlay anymore. only overlay when it is active for typing."*
   *
   * `searchState` is DERIVED on every render from `(searchMode, searchTerm)` rather than trusted from
   * the handlers, because the one invariant that must never break — a term keeps the field visible
   * and in the row (§T81) — has to hold even if a handler and this render disagree for a tick.
   *
   * §T180: the FIRST PAINT is width-dependent. Below `PHONE_MAX_WIDTH` the row cannot hold the field
   * and the brand select at once (the phone's `PHONE_SEARCH_ROW_CLASSES` is one ~360 px `flex-row`
   * with the brand group in it), so the slot starts `collapsed` — the `#btn-search-expand` magnifier,
   * whose press is `typing`, the overlay the owner asked for. At/above the boundary §T174's `open`
   * in-flow field is **unchanged**. `initialSearchMode(viewportWidth)` is that rule as a pure
   * function, and it is given the viewport prop this component already receives
   * (`pageSizeViewportWidth`, `App`'s live `windowWidth`) rather than a literal in the initialiser or
   * a second `window.innerWidth` read — §T140/§T143's one-breakpoint rule.
   */
  const [searchMode, setSearchMode] = useState<SearchMode>(() =>
    initialSearchMode(pageSizeViewportWidth)
  );
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchState = normalizeSearchMode(searchMode, searchTerm);
  const searchOpen = searchSlotMounted(searchState);
  /**
   * §T174: is the field a member of the row, growing toward the brand/sort group? Only `open`.
   *
   * The brand group gives up its own `flex-1` while this is true: both flexing would split the row
   * 50/50 and the field would stop half-way across a row that has room to spare. With the group at
   * its natural width and the field `flex-1 min-w-0`, the field takes **everything the group does not
   * need** — the owner's *"take up the remaining space between it and all listings"* — and when the
   * row is tight it is the field that shrinks, never the selects that leave the row.
   */
  const searchInFlow = searchSlotInFlow(searchState);

  /**
   * The ONE way the slot changes state. Every handler below (the press, focus, blur, Escape, the
   * collapse handle) calls this and none of them writes the state directly — a `setSearchMode(...)`
   * at a call site is how the third state would be lost again, and `searchMode.test.ts` asserts the
   * component has no such call.
   */
  const applySearchEvent = (event: SearchSlotEvent) =>
    setSearchMode((mode) => nextSearchMode(normalizeSearchMode(mode, searchTerm), event));

  useEffect(() => {
    if (searchState === 'typing') searchInputRef.current?.focus();
  }, [searchState]);

  // §T53: the category menu. `selectedCategories` is the filter (owned by App); `categoryMenuOpen`
  // is the panel's open/closed value, and `menuRef` is what lets a click outside or Escape shut it
  // — the same contract the §T51 burger menu uses.
  //
  // §T142: the open/closed value is a PROP now (it is `App`'s `filtersOpen`), because the panel is
  // one of the three things a phone's Back button closes. `setCategoryMenuOpen` below is only a
  // local alias for the setter `App` passed in, so the three close paths in this file — the trigger,
  // the click outside, Escape — keep their exact bodies and still write to ONE value. Nothing here
  // calls `history.back()`: that would double-pop against the `popstate` it causes, which is the
  // loop §T142's card names, and `historyNav.test.ts` asserts this file has no such call.
  const setCategoryMenuOpen = onCategoryMenuOpenChange;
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
  }, [categoryMenuOpen, setCategoryMenuOpen]);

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
    () => withSelectedBrand(brandFilterOptions(brandRows, brandSource, brandLanguage), selectedBrand),
    // §T181: `brandLanguage` is a dependency — without it a language change would not re-render the
    // option labels, because none of the other three inputs has moved.
    [brandRows, brandSource, selectedBrand, brandLanguage]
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

  /**
   * §T156: the two §T146 counts, now printed on their CHIPS rather than on the panel rows
   * that carried them. `filterCountBadge()` is still the one formatter and `filterCounts` is still
   * the one producer (§T146's *"one producer, one render site"* is kept — the site moved).
   */
  const newCountBadge = filterCountBadge(filterCounts.new);
  const priceDropCountBadge = filterCountBadge(filterCounts.priceDrops);

  /**
   * §T156: the search slot — collapsed to a magnifier, expanded by a press, at BOTH widths.
   *
   * One element, rendered in one slot, so `#input-listings-search` still occurs exactly once in this
   * file and the field keeps the id, the `<label>`, the placeholder and the classes §T127/§T132
   * pinned. What changed is only WHEN it is mounted.
   */
  const searchControl = searchOpen ? (
    <div
      className={SEARCH_SLOT_CLASSES}
      /* §T174: the settled box is part of the row, so leaving it settles it there — blur is answered
         on the wrapper (a press on `Clear` / the ✕ handle blurs the FIELD, and that must not be read
         as "the user left the search": `insideSlot` carries where focus went to the machine rather
         than re-implementing the containment test here).

         §T174 follow-up: `onFocus` is on the FIELD, not on this wrapper. On the wrapper it fired for
         the `Clear` button too, which promoted a settled box to `typing` **between mousedown and
         mouseup** — the box jumped back over the row, the geometry changed under the pointer, and the
         press the owner made was thrown away: *"click clear when not active doesn't clear it, it
         expands and i have to click clear again"*. Focus arriving in the input is the only thing that
         legitimately starts typing. */
      onBlur={(event) => {
        const next = event.relatedTarget as Node | null;
        applySearchEvent({
          kind: 'blur',
          term: searchTerm,
          insideSlot: Boolean(next && event.currentTarget.contains(next)),
        });
      }}
    >
      <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
      {/* §T132 (F2): the field's NAME, which a placeholder cannot be.
          The §T127 critique measured `searchHasLabel: false` here: `#input-listings-search`
          carried a `placeholder` and no `aria-label`, no `aria-labelledby` and no wrapping
          `<label>`, so it was the one control in the toolbar with no programmatic name. A
          placeholder is a HINT — it vanishes the moment the first character is typed, so a
          screen-reader user loses the field's purpose mid-entry. That is WCAG 2.1 AA 3.3.2
          ("Labels or Instructions"), not a style preference.

          The label names the field's JOB in the app's own words and is `sr-only`, because the
          card's promise is **zero visible change**. `sr-only` is Tailwind's own static utility
          (`position:absolute; width:1px; height:1px; margin:-1px; overflow:hidden;
          clip-path:inset(50%); white-space:nowrap; border-width:0`), grepped from the built
          stylesheet rather than assumed: a class that compiles to nothing would paint a
          visible label, which is the opposite of what this card says it does.

          The placeholder below STAYS, unchanged, as the hint it is — §T127's contrast fix
          (`placeholder-slate-400`) is untouched, and the label is ADDED rather than swapped
          in. The text is short because "Search listings" is the name; the sentence about
          every page and Japanese keywords is the hint's job, and it is still there. */}
      <label htmlFor="input-listings-search" className="sr-only">
        Search listings
      </label>
      <input
        ref={searchInputRef}
        type="text"
        id="input-listings-search"
        value={searchTerm}
        onChange={(e) => onSearchChange(e.target.value)}
        /* §T174: focus landing in the FIELD is the one thing that makes the slot `typing` (and so
           the one thing that floats it). It sits here rather than on the wrapper above so that
           focusing `Clear` or the ✕ handle never promotes the box mid-press. */
        onFocus={() => applySearchEvent({ kind: 'focus' })}
        onKeyDown={(e) => {
          // §T156: Escape collapses an EMPTY box again; a box holding a term stays open,
          // because collapsing it would hide a term the feed is still filtered by.
          if (e.key === 'Escape' && searchTerm.trim() === '') {
            e.preventDefault();
            applySearchEvent({ kind: 'collapse' });
          }
        }}
        /* §T83: the search is the SERVER's now — it reaches every page, not just the
           loaded one — so the placeholder promises what actually happens: a title /
           Japanese-title substring over the whole retained window, composed with the
           brand and platform pills below. */
        placeholder="Search every page by title or Japanese keyword..."
        /* §T127: `placeholder-slate-500` resolved to `#62748e`, which is 3.76:1 on this
           input's `#131722` and 4.10:1 on the page's `#0b0c10` — both under the 4.5:1 that
           body text needs, and a placeholder is the one sentence telling a first-time reader
           what the box searches. `slate-400` is `#90a1b9`, measured at 6.80:1 and 7.43:1 on
           those same two backgrounds. The class moved shade; no hex was hand-written and the
           palette is untouched. */
        className="w-full pl-10 pr-14 py-2 sm:py-2.5 bg-[#131722] border border-[#232a3b] rounded-xl text-sm text-slate-100 placeholder-slate-400 focus:outline-none focus:border-blue-500 transition-colors"
      />
      {searchTerm ? (
        <button
          type="button"
          id="btn-clear-search"
          /* §T174 follow-up: ONE press clears the term AND settles the box into the row. Before this
             the clear only emptied the field, so a settled box behind a term became an empty box
             still treated as the typing target — the visible row did not change until a second press
             (`nextSearchMode`'s `clear` edge is what makes this a state transition, not a side
             effect). The term is emptied by the same handler that settles, so the two cannot drift. */
          onClick={() => {
            onSearchChange('');
            applySearchEvent({ kind: 'clear' });
          }}
          className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-slate-400 hover:text-slate-200"
        >
          Clear
        </button>
      ) : (
        /* §T156: the collapse handle exists only on an EMPTY box — see `onKeyDown`. */
        <button
          type="button"
          id={PHONE_SEARCH_COLLAPSE_ID}
          onClick={() => applySearchEvent({ kind: 'collapse' })}
          aria-label="Collapse search"
          title="Collapse the search box"
          className="absolute right-2.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-100 transition-colors"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      )}
      {/* §T83: while the box is ahead of the request (mid-debounce) say so, instead of
          letting the previous result set look like the answer to what has been typed. */}
      {searchBasis !== undefined && searchBasis !== searchTerm.trim() && (
        <span
          id="search-status"
          /* §T127: `searching…` / `search cleared` is a STATE a reader must be able to see —
             it is the only thing that stops the previous result set looking like the answer to
             what has been typed (§T83). 10px slate-500 was both too small and too dim, so it
             is raised to 11px and slate-400. */
          className="absolute -bottom-4 left-1 text-[11px] text-slate-400"
        >
          {searchTerm.trim() ? 'searching…' : 'search cleared'}
        </span>
      )}
    </div>

  ) : (
    <button
      type="button"
      id={PHONE_SEARCH_EXPAND_ID}
      onClick={() => applySearchEvent({ kind: 'expand' })}
      aria-label="Search listings"
      title="Search every page by title or Japanese keyword"
      className="shrink-0 inline-flex items-center justify-center w-10 h-10 rounded-xl bg-[#131722] border border-[#232a3b] text-slate-300 hover:text-slate-100 hover:border-slate-500 transition-colors"
    >
      <Search className="w-4 h-4" aria-hidden="true" />
    </button>
  );

  /**
   * §T156 (Option B): **the view-mode buttons and the column stepper**, as one element each,
   * rendered in ONE of two slots — the toolbar at desktop chrome widths, or inside the mobile
   * `Display` sheet (when the `showing` row is compact).
   *
   * Hoisted rather than written twice because an id must occur once in this file AND once in the
   * DOM: `#btn-view-grid`, `#btn-view-compact`, `#btn-view-list`, `#input-grid-columns` and
   * `#input-compact-columns` are the same five ids §T143/§T46 pinned, and a second literal
   * copy is how a probe ends up reaching a control nobody is looking at.
   *
   * `viewModeControl` keeps §T143's rule exactly: on a phone `compactOnly` disables `Grid` and
   * `List` with their reason in the `title`, it never hides them — a disabled button that
   * explains itself is a rule, a missing button looks like a bug.
   */
  const viewModeControl = (
    <div className="flex shrink-0 items-center rounded-xl bg-[#131722] border border-[#232a3b] p-0.5">
      {/* §T143: below `PHONE_MAX_WIDTH` this button is DISABLED, not hidden and not silently
          ignored — a full card grid in a ~170 px column is a view the device cannot render
          well, and the owner's rule is *"for mobile only allow compact mode"*. The title
          swaps to the sentence that says why, because a disabled control that cannot
          explain itself is the §T129 defect class. `disabled:opacity-40` keeps it legible
          (a greyed label still reads) and pointer events stay on so the title is
          reachable — `disabled:pointer-events-none` would make the reason unreadable. */}
      <button
        type="button"
        id="btn-view-grid"
        onClick={() => onSelectViewMode('grid')}
        disabled={compactOnly}
        className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed ${viewMode === 'grid' ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-400 hover:text-slate-200'}`}
        title={compactOnly ? COMPACT_ONLY_TITLE : "Full Card Grid (With English title & action buttons)"}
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
      {/* §T143: the same rule as the grid button above, and the same reason: a list row's own
          measured width is 1224 px (§T128), so a 375 px screen shows it wrapped into
          unreadability. Disabled with its reason, never gone. */}
      <button
        type="button"
        id="btn-view-list"
        onClick={() => onSelectViewMode('list')}
        disabled={compactOnly}
        className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed ${viewMode === 'list' ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-400 hover:text-slate-200'}`}
        title={compactOnly ? COMPACT_ONLY_TITLE : "Dense List View"}
      >
        <List className="w-3.5 h-3.5" />
        <span className="hidden sm:inline">List</span>
      </button>
    </div>

  );

  /** §T156: the column stepper — absent in List view, for the reason it always was. */

  /**
   * §T161: **the rows-per-page select for mobile chrome**, rendered inside the `Display`
   * sheet beside the view-mode buttons and the column stepper. In a wide `display` row,
   * `FeedPager` renders the rows-per-page select right after `Next › |`
   * (top bar claims `#select-feed-page-size`), so this element never mounts on desktop and
   * `#select-feed-page-size` never duplicates in the DOM.
   */
  const pageSizeControl = (
    <select
      id="select-feed-page-size"
      aria-label="Rows per page"
      value={pageSize}
      onChange={(e) => onPageSizeChange(Number(e.target.value))}
      disabled={pageSizeLoading}
      title="Rows per page. Every size still walks the whole retained window. A phone starts at 200 rows and a desktop at 600; 2,000 is still the API's largest page."
      className="px-1.5 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 disabled:opacity-40 border border-slate-700 font-mono text-xs text-slate-200 cursor-pointer focus:outline-none focus:border-blue-500"
    >
      {/* §T143/§T151: `pageSizeOptions(pageSize, pageSizeViewportWidth)`, not the bare
          constant — a browser that still holds a pre-T143 `1200` or `2000` must see that
          value as a selected option, or the `<select>` renders its first entry while the
          state says something else (§T129). */}
      {pageSizeOptions(pageSize, pageSizeViewportWidth).map(size => (
        <option key={size} value={size}>
          {size.toLocaleString()} / page
        </option>
      ))}
    </select>
  );
  const columnControl = viewMode === 'list' ? null : (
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
              className="relative w-5 h-5 rounded flex items-center justify-center bg-[#1c2231] hover:bg-[#283247] text-slate-300 hover:text-white disabled:opacity-25 disabled:pointer-events-none font-bold text-xs before:absolute before:content-[''] before:-inset-1"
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
              className="relative w-5 h-5 rounded flex items-center justify-center bg-[#1c2231] hover:bg-[#283247] text-slate-300 hover:text-white disabled:opacity-25 disabled:pointer-events-none font-bold text-xs before:absolute before:content-[''] before:-inset-1"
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
              className="relative w-5 h-5 rounded flex items-center justify-center bg-[#1c2231] hover:bg-[#283247] text-slate-300 hover:text-white disabled:opacity-25 disabled:pointer-events-none font-bold text-xs before:absolute before:content-[''] before:-inset-1"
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
              className="relative w-5 h-5 rounded flex items-center justify-center bg-[#1c2231] hover:bg-[#283247] text-slate-300 hover:text-white disabled:opacity-25 disabled:pointer-events-none font-bold text-xs before:absolute before:content-[''] before:-inset-1"
              title="More columns (smaller cards)"
            >
              +
            </button>
          </div>
        )}
      </div>
  );

  /**
   * §T156 (Option B): **the "showing" chips** — `Hide Seen`, the condition chip, the sold chip,
   * `Price Drops`, `New (24h)`, `Saved Watchlist` and the all-time chip — as ONE element, rendered
   * either in the desktop chip row (when the `showing` row is wide) or inside the `Display`
   * sheet (when it is compact).
   *
   * The owner, 2026-12-21: *"mvoe the showing filtesr to the display new drop down from B"*. They
   * are the SAME buttons with the SAME ids and handlers — nothing about a filter's meaning moved,
   * and each id still occurs exactly once in this file. What moved is where they mount: on a phone
   * they leave row 4, so the rows above the first listing card drop from five to three.
   */
  const showingChips = (
    <>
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
        {/* §T151: restored in desktop chrome only. §T144 removed the count at every width; the
            owner, 2026-12-14: *"hide seen, sold shown in desktop should still show stats."*
            The guard is the same chrome mode used by the toolbar layout, not a CSS
            `hidden sm:inline` that can disagree with the control placement. Wording and
            classes are the pre-§T144 span, unchanged: this is a restore, not a redesign. */}
        {!chromeRows.showing && (
          <span className="px-1.5 py-0.2 rounded bg-purple-900/60 text-purple-300 text-[12px] font-mono font-semibold">
            {hideViewed ? `${unseenCount} unseen` : `${seenCount} seen`}
          </span>
        )}
      </button>

      {/* The condition chip (§T81 report 2: always on screen, never behind a reveal toggle;
          §T139: it now states its STATE). It used to read `Only Detailed` in both states, so at
          rest — `aria-pressed="false"`, nothing hidden — it named a hiding the feed was not
          doing, which is the §T129 defect class. §T137 fixed the same thing one control over
          (`Showing all time` / `Showing last 30 days`); this is the last chip on the row that
          still named its action.

          The owner picked option **A** on 2026-12-11: `Showing all rows` at rest,
          `Detailed only` when pressed — the grammar §T54's sold chip beside it already uses
          (`Sold shown` / `Hide sold`), glyph included, so the state is legible without colour
          (§T33). All of it lives in `utils/conditionFilter.ts` and is pinned by that suite.

          **The wiring is deliberately byte-identical**: same `id`, same `aria-pressed`, same
          `onClick`, same two class strings. Only the face and the `title` are functions of the
          state now — the predicate (`onlyDetailedHides()`) and the `false` default (§T22/
          §T138) are untouched, because a rename that moved either would be the old bug wearing
          a new label. */}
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
        title={conditionFilterHint(hideNoCondition)}
      >
        <Filter className="w-3.5 h-3.5 text-slate-400" />
        {/* §T139: the glyph is the second signal §T54's sold chip uses in this same row. */}
        <span aria-hidden="true" className="font-mono text-[11px] leading-none text-slate-400">
          {conditionFilterGlyph(hideNoCondition)}
        </span>
        <span>{conditionFilterLabel(hideNoCondition)}</span>
      </button>

      {/* §T54: Sold. The DEFAULT is "showing", so the resting state has to look like a
          state rather than an invitation to press something: the label says `Sold shown`,
          while the *pressed* state says `Hide sold`. The wording comes from
          `utils/soldState.ts` so the tooltip and the predicate can never drift apart, and
          both states are words — never colour alone.

          §T144: **the badge used to carry `${soldCount} sold` and no longer does** — the
          owner's *"remove the count of seen/sold items … in the filter pill buttons"*. The
          counts that replaced it (a count per state, inside the panel) are §T146's, which is
          why the `soldCount` prop is deleted here rather than parked: nothing on this row has
          a reader for it any more. `countSoldListings()`, `matchesSoldFilter()` and the SOLD
          badge on each card are untouched. */}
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
        {/* §T151: the sold count returns in a wide `showing` row only, behind the same !chromeRows.showing
            guard as the Hide Seen span above -- never a CSS-only hidden spelling. */}
        {!chromeRows.showing && soldCount > 0 && (
          <span className="px-1.5 py-0.2 rounded bg-black/40 text-slate-300 text-[12px] font-mono font-semibold">
            {soldCount} sold
          </span>
        )}
      </button>

      {/* §T189: the `Sold last` display option. It sits BESIDE the sold chip and answers a
          different question: `Hide sold` HIDES sold rows (`matchesSoldFilter()` in
          `utils/soldState.ts`), this one ORDERS them last and hides nothing. The order is the
          server's over the whole filtered window (`?sold_last=true` -> one leading `ORDER BY`
          term in `database.get_recent_listings()`), because a comparator here would re-sort only
          the page the browser holds - the defect §T93 and §T124 each deleted once.

          The face states its STATE (§T139's lesson): `Sold in place` at rest, `Sold last` when
          pressed, both from `utils/soldLast.ts`, with `○`/`⊘` as the second, non-colour signal
          (§T33) taken from the two chips beside it. `id` + `aria-pressed` so a probe can read
          which way the switch is set; **no count badge** - it counts nothing (§T144 removed the
          chips' counts, and this option has no number to state). */}
      <button
        type="button"
        id={SOLD_LAST_CHIP_ID}
        onClick={onToggleSoldLast}
        aria-pressed={soldLast}
        className={`px-2.5 py-1 rounded-md text-xs font-medium border flex items-center gap-1.5 transition-colors ${
          soldLast
            ? 'bg-slate-800/80 border-slate-400/70 text-slate-100 ring-1 ring-slate-400/30'
            : 'bg-[#141824] border-[#232b3d] text-slate-400 hover:text-slate-200'
        }`}
        title={soldLastHint(soldLast)}
      >
        <span aria-hidden="true" className="font-mono text-[11px] leading-none text-slate-400">
          {soldLastGlyph(soldLast)}
        </span>
        <span>{soldLastLabel(soldLast)}</span>
      </button>

      <button
        type="button"
        id="btn-filter-price-drop"
        onClick={onTogglePriceDrop}
        aria-pressed={priceDropOnly}
        title={filterCountTitle(
          filterCounts.priceDrops,
          aggregateFilterHint('price_drop', priceDropOnly)
        )}
        className={`px-2.5 py-1 rounded-md text-xs font-medium border flex items-center gap-1.5 transition-colors ${
          priceDropOnly 
            ? 'bg-emerald-950/70 border-emerald-500/50 text-emerald-300' 
            : 'bg-[#141824] border-[#232b3d] text-slate-400 hover:text-slate-200'
        }`}
      >
        <TrendingDown className="w-3.5 h-3.5 text-emerald-400" />
        <span>Price Drops</span>
        {/* §T156: the count §T146 printed in the panel row now prints HERE — the panel's
            four switches are deleted, and the owner's reason for deleting them was that the chips
            already are the same four booleans. `filterCountBadge()` prints `""` for a `null`
            count, so an un-reported number leaves no badge rather than a `0`. */}
        {priceDropCountBadge !== '' && (
          <span
            id="btn-filter-price-drop-count"
            className="px-1.5 py-0.2 rounded bg-black/40 text-slate-300 text-[12px] font-mono font-semibold"
          >
            {priceDropCountBadge}
          </span>
        )}
      </button>

      <button
        type="button"
        id="btn-filter-new-only"
        onClick={onToggleNewOnly}
        aria-pressed={newOnly}
        title={filterCountTitle(filterCounts.new, aggregateFilterHint('new', newOnly))}
        className={`px-2.5 py-1 rounded-md text-xs font-medium border flex items-center gap-1.5 transition-colors ${
          newOnly 
            ? 'bg-blue-950/70 border-blue-500/50 text-blue-300' 
            : 'bg-[#141824] border-[#232b3d] text-slate-400 hover:text-slate-200'
        }`}
      >
        <Sparkles className="w-3.5 h-3.5 text-blue-400" />
        <span>New (24h)</span>
        {/* §T156: the other §T146 count, moved the same way. */}
        {newCountBadge !== '' && (
          <span
            id="btn-filter-new-only-count"
            className="px-1.5 py-0.2 rounded bg-black/40 text-slate-300 text-[12px] font-mono font-semibold"
          >
            {newCountBadge}
          </span>
        )}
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

      {/* §T153 (ask 2): the all-time toggle, moved up out of the pager. The owner,
          2026-12-14: *"move showing all time up to the other stuff like showing all rows,
          sold shown etc."* It was `#${pagerId}-window-toggle` — two controls, one per
          pager instance — and is now exactly ONE chip here, at both widths (§T144 already
          groups the four state switches at every width, so a width-split copy would be two
          controls for one boolean). Stable id `#btn-window-toggle` (recorded as
          `aggregateFilterFor("all_time").id`), `aria-pressed` kept (§T137: it is a toggle,
          not a button), face from `windowToggleLabel`, tooltip from
          `describeWindowTooltip` — the age/collapse/delta sentences moved with it, word
          for word. The panel's `all_time` row above stays the second VIEW (§T144). */}
      <button
        type="button"
        id="btn-window-toggle"
        onClick={onToggleAllTime}
        aria-pressed={allTime}
        className={`px-2.5 py-1 rounded-md text-xs font-medium border flex items-center gap-1.5 transition-colors ${
          allTime
            ? 'bg-slate-800/80 border-slate-500/60 text-slate-200 ring-1 ring-slate-500/30'
            : 'bg-[#141824] border-[#232b3d] text-slate-400 hover:text-slate-200'
        }`}
        title={describeWindowTooltip(allTime, windowAge, retentionDays)}
      >
        <span>{windowToggleLabel(allTime)}</span>
      </button>
    </>
  );

  const sortSelect = (
    <select
      id="select-sort-filter"
      value={sortBy}
      onChange={(e) => {
        // Same validation the persisted value gets (`toFeedSortKey`), so an unknown
        // DOM value can never reach `sortBy` -- it falls through to the current mode.
        const next = toFeedSortKey(e.target.value);
        if (next) onSortChange(next);
      }}
      title={sortControlTitle(sortBy, listedDateCoverage, sortOption(sortBy)?.hint)}
      className={
        // §T172: the size belongs to the CONTROL'S OWN row (the `display` row on desktop, the
        // `filters` row once that row dissolves), never to the bar: the sort select is small when
        // the row it sits in is compact, which is what the owner asked for.
        chromeRows.display || chromeRows.filters
          ? "bg-[#131722] border border-[#232a3b] text-slate-200 text-xs rounded-md px-1.5 py-1 min-w-0 max-w-full focus:outline-none focus:border-blue-500 cursor-pointer"
          : "bg-[#131722] border border-[#232a3b] text-slate-200 text-xs rounded-xl px-3.5 py-2 sm:py-2.5 min-w-0 max-w-full focus:outline-none focus:border-blue-500 cursor-pointer font-mono"
      }
    >
      {SORT_OPTIONS.map((option) => (
        // `title` on the <option> is the per-mode half of the tooltip: hovering the
        // menu item explains what that mode sorts on before it is chosen.
        <option key={option.key} value={option.key} title={option.hint}>
          {option.label}
        </option>
      ))}
    </select>
  );

  return (
    <div className={TOOLBAR_ROOT_CLASSES}>
      {/* Top Search & Controls Bar.
          §T46: `min-w-0` on both this row and the control group below is load-bearing.
          A flex item's default `min-width: auto` is its *intrinsic* width, so a group
          holding two `<select>`s (393px + 252px) as `flex-nowrap` refuses to shrink and
          paints past its parent's border — which is exactly the report: at 1024x600 the
          Cols control ended at x=1317 in a panel ending at x=1012, and at 375x600 half
          the toolbar was off-canvas. `min-w-0` lets the row shrink to the panel and
          `flex-wrap` lets the children fall to a second line instead of overflowing. */}
      {/* §T172: **the `search` row measures itself.** This is the row `App` keys as `search`;
          when IT wraps (and only then) the phone's single-line shape is used. A wrap in the
          platform row or the filter row reaches this row nowhere. */}
      <div data-chrome-row={chromeRows.search ? undefined : 'search'} className={chromeRows.search ? PHONE_SEARCH_ROW_CLASSES : TOOLBAR_SEARCH_ROW_CLASSES}>
        {/* §T171: **ONE search slot, both widths.** The owner, 2026-12-23: *"Make the desktop search
            behavior like the mobile one, overlays rather than exanding."* — the phone's shape (§T165)
            was already the proven one, so it is not re-invented for the desktop: the slot holds the
            trigger's own box with an inert `<div aria-hidden="true">` and paints `searchControl` over
            the row with `PHONE_SEARCH_OVERLAY_CLASSES` (`absolute inset-x-0 … z-20`), which adds
            nothing to the row's height and moves no neighbour.

            It is ONE expression because the two branches had nothing left to differ on. Sharing it is
            also what keeps the next card honest: a second copy of an overlay in this file is exactly
            the duplication §T83/§T113/§T121 exist to delete, and a second copy is how the phone's and
            the desktop's open states would drift. `chromeRows.search` still chooses the ROW
            (`PHONE_SEARCH_ROW_CLASSES` vs `TOOLBAR_SEARCH_ROW_CLASSES`) — the chrome rule is §T167's
            and is untouched — but the slot inside it is the same slot.

            §T174: **three states, not two.** §T171 floated the box whenever it was open, so a box
            holding a term could not stop floating; the owner, 2026-12-23: *"after clicking away
            regardless if anything as been searched, don't have it overlay anymore. only overlay when
            it is active for typing."* The slot is now `collapsed` (the magnifier, in the row),
            `typing` (the field, floating — §T171's layer, unchanged) or `open` (the field, back IN
            the row as a `flex-1 min-w-0` member, growing into the gap up to the brand/sort group).
            `searchState` above is the pure answer (`utils/searchMode.ts`), and this is the whole of
            the branch that renders it: one overlay wrapper, one bare control, no second copy.

            Every open/close rule is unchanged and stays here, on `searchControl`: expand on press,
            focus the field, collapse an EMPTY box on blur (the phone's `onBlur`), Escape an empty
            box, and never collapse a box holding a term (§T81 — a hidden filter must never still be
            filtering). `searchOpen` above is `searchSlotMounted(searchState)`, so a term still keeps
            the field mounted. */}
        {searchState === 'typing' ? (
          <>
            <div aria-hidden="true" className="shrink-0 w-10 h-10" />
            <div className={PHONE_SEARCH_OVERLAY_CLASSES}>{searchControl}</div>
          </>
        ) : (
          searchControl
        )}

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
        {/* §T172: the brand select stays in the `search` row (it is that row's left-hand
            control and moving it would be a second change nobody asked for); everything to its
            right is the `display` row's, and it is that row's key that moves the sort, the
            currency toggle and the view/column controls.
            It is a real wrapper element — never a fragment — because a `display: contents`
            wrapper cannot be measured (it has no box and no client rects), so `App` would never
            see the `display` row wrap at all. */}
        <div
          data-chrome-row={chromeRows.display ? undefined : 'display'}
          /* §T174: on the phone's row this group takes the slack (`flex-1` + `justify-end` is what
             right-aligns the selects under the shortened search slot). It **releases** that `flex-1`
             while the search is `open`, because two `flex-1` siblings would split the row in half and
             the field would stop mid-row with room still to its right. With the group at its natural
             width the field takes every pixel the group does not need, and a tight row shrinks the
             field (`min-w-0`) instead of pushing the selects out (§T46/§T115b). */
          className={`flex flex-wrap lg:flex-nowrap items-center justify-end gap-2 min-w-0 ${chromeRows.search && !searchInFlow ? 'flex-1' : ''}`}
        >
          {/* §T182: the brand list reads RIGHT-aligned. The owner, 2026-12-26: *"1. Align brands
              in brand list to the right"* — and then, seeing only the closed control move:
              *"i meant all the listings inside the list not just the litname."*
              So the alignment is spelled in TWO places on purpose: `text-right` on the `<select>`
              (the closed control's label) AND `text-right` on every `<option>` (the rows of the
              open popup). `text-align` is inherited, so the select's class alone reaches the
              closed label — but the native popup is drawn by the browser/OS, and an engine that
              paints its own list does not always inherit the select's alignment into the rows
              (the owner's browser did not; Chromium 159 on Linux did — see the §T182 card). The
              option-level class is the fix the brief pre-authorized for exactly this case.
              Nothing about the box moved — no width, no padding, no radius — so the row's geometry
              and §T46's wrap rule are untouched, and this one `<select>` is the control both the
              phone's row and the desktop's row render. */}
          <select
            id="select-brand-filter"
            value={selectedBrand}
            onChange={(e) => onSelectBrand(e.target.value)}
            className="bg-[#131722] border border-[#232a3b] text-slate-200 text-xs text-right rounded-xl px-3.5 py-2 sm:py-2.5 min-w-0 max-w-full focus:outline-none focus:border-blue-500 cursor-pointer"
          >
            {/*
              §T86: "All Designer Brands (51)" is now "All listings". The old label named a
              list the control does not own and carried `MASTER_CATALOG.length` — a count that
              disagreed with the database the options come from the moment they diverged. No
              count is rendered: the options ARE the count, and the only honest source for one
              would be the same list that is already on screen.
            */}
            <option className="text-right" value={BRAND_FILTER_ALL_VALUE}>{BRAND_FILTER_ALL_LABEL}</option>
            {brandOptionList.map((b) => (
              // `disabled` only on a placeholder (loading / failed / empty): a filter can never
              // be set to a message, and `value` is always the brand's own spelling otherwise.
              // §T182: `text-right` on the OPTION as well as on the `<select>` — the rows of the
              // native popup are what the owner meant by *"all the listings inside the list"*.
              <option key={b.id} className="text-right" value={b.value} {...disabledProps(b)}>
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
              /* §T127: this sentence is §T86's "a failed read is VISIBLE, not a silently short menu"
              — content a reader must read. Raised to 11px. The *slate-500* branch is kept
              deliberately: it only paints while the read is healthy (a loading/ok note), i.e. it
              is the "not an error" register the card says to leave alone, and 11px + the
              contrast of slate-500 on `#0b0c10` (4.10:1) is a borderline case the owner's own
              rule for this file resolves as "inactive/healthy, not content". The error branch,
              which IS content, is rose-300 and always was. */
              className={`text-[11px] whitespace-nowrap max-w-[16rem] truncate ${
                brandSource.status === 'error' ? 'text-rose-300' : 'text-slate-500'
              }`}
            >
              {brandSourceSentence}
            </span>
          )}

          {/* Sort By Dropdown — on desktop it sits beside the brand select; on mobile (`compactOnly`)
              it moves into the All Platforms / Filters / Display row below. */}
          {!chromeRows.display && sortSelect}

          {/* §T137: `#sort-scope` (`all pages`) and `#listed-date-coverage` (`n/m dated`) are
              GONE from this row. The owner, 2026-12-11: *"there's too many stats on the page that
              aren't important. all pages / n/m dated … see if you can find an appropriate thing for
              tooltip, if not, just remove them."*

              Both sentences moved into **this `<select>`'s `title`** (`sortControlTitle()`), which
              is the one control they are both about:
                - §T93 part 3 / §T124's scope sentence — the order is applied by the server over
                  every listing the filters match, not just this page (`sortScopeTitle()`);
                - §T20 acceptance (b)'s dated fact — and **only while `listed-desc` is chosen**,
                  because a tooltip that states a fact about the current mode has to be correct in
                  every mode. Every other mode says where that count lives instead, so the sentence
                  is reachable WITHOUT changing the sort first.

              Nothing became unreachable: both were already `title`-backed (§T33), and the tooltip
              keeps §T127's size decision out of it entirely — a `title` has no font size.
              §T134's `SORT_SCOPE_LABEL` (`all pages`) is deleted, not left exported: a dead
              export is how a later card mistakes a removed thing for a live one. */}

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
          {/* §T156: **hidden when the `display` row is compact.** When that row is compact the
              one currency control is the burger menu's `<select>` (`#select-menu-currency-target`,
              now "Select currency" with JPY in its list — see `currencyPairs.ts`). A wide
              `display` row keeps this button unchanged.
              §T172: the guard is the row's own key, not a bar-wide mode — a wrap in the platform
              row no longer hides this control. */}
          {!chromeRows.display && (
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
              {/* §T127: `→ JPY` names which currency the button switches TO — functional, so
                  11px minimum; and slate-400 rather than slate-500 (the §T127 contrast fix). The
                  `hidden xl:inline` breakpoint is untouched: this is a size/shade change only. */}
              <span className="text-[11px] text-slate-400 hidden xl:inline">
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
          )}
          {!chromeRows.display && viewModeControl}
          {!chromeRows.display && columnControl}
        </div>
      </div>

      {/* Row 2 (§T145, scoped by §T152): ONE platform list, two renderings.
          The owner, 2026-12-14: *"platform should be a drop down list instead of scrolling"*
          — and then *"the platform drop down was suppose to be only for mobile not for
          desktop."* `platformControlShape(chromeRows.platform)` selects exactly one rendering
          of the shared platform options.

          §T172: **this row now answers for itself, and only for itself.** Until this card the
          argument was the bar-wide `mobileChrome`, so a wrap anywhere above the listings turned
          these pills into a dropdown and dropped the trigger into the filters row — the owner:
          *"the platform control stops moving into the filter row just because a different row
          wrapped."* `chromeRows.platform` is this row's own latch, and the row below carries
          `data-chrome-row="platform"` only while it is DRAWN as pills, i.e. only while it has a
          shape that can wrap.

          Both branches render the SAME `platformOptions`: every word, id, count rule and
          the Escape key live in `utils/platformSelect.ts`, so neither width can disagree
          about a label, a count or a scan word. Counts and scan-state words are kept on
          both — §T28's "how many rows exist" and §T30's "did we ever look" are different
          claims, and neither rendering may lose either one. Both paths keep
          `id={option.elementId}` (`tab-platform-<id>`), the id probes reach. */}
      {/* §T172: the row box is a real flex row only when at least one of the three controls it can
          hold is compact; otherwise it is `contents` and each control lives in its own row above.
          It WRAPS when the platform row is wide, so a wrapping FILTERS row cannot squeeze the pill
          row into a nowrap line — squeezed, the pills would genuinely wrap and latch the
          platform row too, which is the cascade this card exists to remove. */}
      <div
        className={
          chromeRows.platform || chromeRows.filters || chromeRows.display
            ? `${PHONE_CONTROLS_ROW_CLASSES} ${chromeRows.platform ? "" : "flex-wrap"}`
            : "contents"
        }
      >
        {/* §T172: the `Display` sheet is the one home the toolbar's right-hand controls have when
          their own row cannot hold them, so its guard is the union of exactly the three keys whose
          controls it can hold — `display` (view mode, columns, page size), `showing` (the chips)
          and `filters` (whose chips travel with it). It is never the bar.
          The per-control guards INSIDE it are the individual rows', so a sheet opened because the
          filters row wrapped does not also take the view controls away from a wide display row. */}
        {(chromeRows.display || chromeRows.showing || chromeRows.filters) && (
          <div className="relative shrink-0" ref={displayMenuRef}>
            <button
              type="button"
              id={PHONE_DISPLAY_TRIGGER_ID}
              onClick={() => setDisplayMenuOpen((open) => !open)}
              aria-haspopup="true"
              aria-expanded={displayMenuOpen}
              aria-controls={PHONE_DISPLAY_PANEL_ID}
              aria-label={PHONE_DISPLAY_LABEL}
              title={`${PHONE_DISPLAY_LABEL}: view mode, columns and the showing switches`}
              className={`px-2 sm:px-3 py-1 rounded-md text-xs font-medium transition-colors flex items-center gap-1 sm:gap-1.5 border ${
                displayMenuOpen
                  ? 'bg-blue-950/60 border-blue-500/50 text-blue-200'
                  : 'bg-[#141824] border-transparent text-slate-300 hover:text-slate-100 hover:bg-[#1c2233]'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5 shrink-0 text-slate-400" aria-hidden="true" />
              <span>{PHONE_DISPLAY_LABEL}</span>
              <ChevronDown
                className={`w-3 h-3 transition-transform ${displayMenuOpen ? 'rotate-180' : ''}`}
                aria-hidden="true"
              />
            </button>
            {displayMenuOpen && (
              <div
                id={PHONE_DISPLAY_PANEL_ID}
                role="group"
                aria-label={PHONE_DISPLAY_LABEL}
                className={`absolute z-30 ${TOOLBAR_PANEL_SHEET_CLASSES} ${DROPDOWN_PANEL_POSITION_CLASSES} ${DROPDOWN_PANEL_WIDTH_CLASSES} rounded-xl bg-[#131722] border border-[#283247] shadow-xl p-2 space-y-2`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  {chromeRows.display && viewModeControl}
                  {chromeRows.display && columnControl}
                  {chromeRows.display && pageSizeControl}
                </div>
                {chromeRows.showing && (
                  <div className="flex items-center gap-2 flex-wrap">{showingChips}</div>
                )}
              </div>
            )}
          </div>
        )}

      {platformControlShape(chromeRows.platform) === "dropdown" ? (
      <div className="relative flex items-center gap-1.5 mt-1 sm:mt-2" ref={platformMenuRef}>
        <button
          type="button"
          id={PLATFORM_SELECT_TRIGGER_ID}
          onClick={() => setPlatformMenuOpen(!platformMenuOpen)}
          onKeyDown={(e) => {
            // Enter / Space already fire `click` on a <button>; ArrowDown is the one open key a
            // native button ignores, so it is handled here. Escape is handled on the panel below
            // — a dropdown a keyboard user cannot dismiss is a regression against the sheet
            // pattern the toolbar already ships.
            if (platformSelectOpens(e.key)) {
              e.preventDefault();
              setPlatformMenuOpen(true);
            }
          }}
          aria-haspopup="listbox"
          aria-expanded={platformMenuOpen}
          aria-controls={PLATFORM_SELECT_PANEL_ID}
          aria-label={platformTrigger.ariaLabel}
          title={platformTrigger.title}
          className={`${PLATFORM_SELECT_TRIGGER_CLASSES} ${
            platformMenuOpen || selectedPlatform !== 'all'
              ? 'bg-blue-950/60 border-blue-500/50 text-blue-200'
              : 'bg-[#141824] border-transparent text-slate-300 hover:text-slate-100 hover:bg-[#1c2233]'
          }`}
        >
          {/* §T127's raised-number rule: the trigger's count is the number a reader compares
              between platforms, so it is 12px, not the 11px floor. */}
          <span className="whitespace-nowrap">{platformTrigger.label}</span>
          {platformTrigger.countText !== '' && (
          <span
            id={`${PLATFORM_SELECT_TRIGGER_ID}-count`}
            className={`px-1.5 py-0.2 rounded text-[12px] font-mono ${
              platformMenuOpen || selectedPlatform !== 'all'
                ? 'bg-blue-500/30 text-blue-200'
                : 'bg-black/30 text-slate-300'
            }`}
          >
            {platformTrigger.countText}
          </span>
          )}
          {/* §T99/§T30: the tag renders only when it has something to SAY. `yielding`'s short
              label is empty on purpose (`Mercari 23,525` already means scanned), so a healthy
              platform shows its count and nothing else; `never scanned` and `scanned · 0 rows`
              keep their untruncated words — §T29's regression guard, moved not loosened. */}
          {platformTrigger.scanShort !== '' && (
            <span
              id={`${PLATFORM_SELECT_TRIGGER_ID}-scan`}
              aria-label={`Scan state: ${platformTrigger.scanShort}`}
              className="px-1.5 py-0.2 rounded text-[11px] font-mono border border-slate-600 bg-slate-700/30 text-slate-400 whitespace-nowrap"
            >
              {platformTrigger.scanShort}
            </span>
          )}
          <ChevronDown
            className={`w-3 h-3 shrink-0 transition-transform ${platformMenuOpen ? 'rotate-180' : ''}`}
            aria-hidden="true"
          />
        </button>

        {platformMenuOpen && (
          /* The sheet below `sm`, an anchored panel at `sm`+ — the SAME
             `TOOLBAR_PANEL_SHEET_CLASSES` its two sibling dropdowns use (§T133b), so all three
             panels are one treatment. Only the anchor differs (`sm:left-0`), because this trigger
             is at the row's LEFT edge: §T128's right anchor exists for a trigger on the right.
             `role="listbox"` + `role="option"` (not the burger's `menu`) is the single choice this
             card makes, and it is the one a selected value describes — a menu item is a command,
             an option is a choice. Escape is caught here, and also globally below, so it closes
             whether focus is on a row or still on the trigger. */
          <div
            id={PLATFORM_SELECT_PANEL_ID}
            role="listbox"
            aria-label={PLATFORM_LIST_LABEL}
            onKeyDown={(e) => {
              if (platformSelectCloses(e.key)) {
                e.preventDefault();
                setPlatformMenuOpen(false);
              }
            }}
            className={`absolute z-30 ${TOOLBAR_PANEL_SHEET_CLASSES} ${PLATFORM_SELECT_PANEL_POSITION_CLASSES} ${DROPDOWN_PANEL_WIDTH_CLASSES} rounded-xl bg-[#131722] border border-[#283247] shadow-xl p-2 space-y-1`}
          >
            {platformOptions.map((option) => (
              <button
                key={option.id}
                type="button"
                role="option"
                aria-selected={option.selected}
                id={option.elementId}
                title={option.title}
                aria-label={option.ariaLabel}
                onClick={() => {
                  onSelectPlatform(option.id);
                  setPlatformMenuOpen(false);
                }}
                className={`w-full px-2.5 py-1.5 rounded-lg text-xs font-medium border flex items-center gap-2 text-left transition-colors ${
                  option.selected
                    ? 'bg-blue-600/20 border-blue-500/50 text-blue-300'
                    : 'bg-[#141824] border-[#232b3d] text-slate-400 hover:text-slate-200 hover:border-slate-600'
                }`}
              >
                <span className="truncate">{option.label}</span>
                {/* §T28/§T127: the count, at 12px, and `?` — never a `0` — until the request
                    answers. The id is kept so the probes that read the pills' numbers still
                    read the same element by the same name. */}
                <span
                  id={option.countId}
                  className={`ml-auto px-1.5 py-0.2 rounded text-[12px] font-mono tabular-nums ${
                    option.selected
                      ? 'bg-blue-500/30 text-blue-200'
                      : 'bg-black/30 text-slate-300'
                  }`}
                >
                  {option.dropdownCountText}
                </span>
                {/* §T30: the scan-state WORDS, in the colours the pills already used. This is the
                    §T29 distinction — "never scanned" vs "scanned · 0 rows" — in the same words
                    and the same non-colour signals (a glyph, a dashed border). It is not
                    decoration and it did not move to a tooltip in the swap. */}
                {option.scanShort !== '' && (
                  <span
                    aria-label={`Scan state: ${option.scanShort}`}
                    className={`px-1.5 py-0.2 rounded text-[11px] font-mono border flex items-center gap-1 whitespace-nowrap ${
                      option.needsAttention
                        ? 'border-dashed border-rose-500/60 bg-rose-500/10 text-rose-300'
                        : 'border-slate-600 bg-slate-700/30 text-slate-400'
                    }`}
                  >
                    {option.needsAttention && (
                      <AlertTriangle className="w-2.5 h-2.5" aria-hidden="true" />
                    )}
                    {option.scanShort}
                  </span>
                )}
              </button>
            ))}
          </div>
        )}
      </div>
      ) : (
      /* §T152 (desktop): the pill row again — the pre-§T145 shape (`6ae1a9e`), restored
          verbatim in classes and order, but rendered from the SAME `platformOptions`
          the phone dropdown reads, so a count or scan word cannot differ by width.
          Each pill keeps `id={option.elementId}` (`tab-platform-<id>`) — the id the
          dropdown's `role="option"` rows carry today — and its count span keeps
          `id={option.countId}`. `onSelectPlatform(option.id)` is the one handler. */
      <div
        data-chrome-row="platform"
        className={`${PLATFORM_PILL_ROW_CLASSES} ${chromeRows.platform ? "" : "w-full"}`}
      >
        {platformOptions.map((option) => (
          <button
            key={option.id}
            type="button"
            id={option.elementId}
            onClick={() => onSelectPlatform(option.id)}
            title={option.title}
            aria-label={option.ariaLabel}
            aria-pressed={option.selected}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-all flex items-center gap-2 border ${
              option.selected
                ? 'bg-blue-600/20 border-blue-500/50 text-blue-300 shadow-sm'
                : 'bg-[#131722] border-[#222a3b] text-slate-400 hover:text-slate-200 hover:border-slate-600'
            }`}
          >
            <span>{option.label}</span>
            {option.countText !== '' && (
            <span
              id={option.countId}
              className={`px-1.5 py-0.2 rounded text-[12px] font-mono ${
                option.selected ? 'bg-blue-500/30 text-blue-200' : 'bg-black/30 text-slate-300'
              }`}
            >
              {option.countText}
            </span>
            )}
            {option.scanShort !== '' && (
              <span
                aria-label={`Scan state: ${option.scanShort}`}
                className={`px-1.5 py-0.2 rounded text-[11px] font-mono border flex items-center gap-1 ${
                  option.needsAttention
                    ? 'border-dashed border-rose-500/60 bg-rose-500/10 text-rose-300'
                    : 'border-slate-600 bg-slate-700/30 text-slate-400'
                }`}
              >
                {option.needsAttention && (
                  <AlertTriangle className="w-2.5 h-2.5" aria-hidden="true" />
                )}
                {option.scanShort}
              </span>
            )}
          </button>
        ))}
      </div>
      )}

      {/* Row 3 (§T81, re-cut by §T128, action removed by §T157): the filter chips on the LEFT
          edge and the ONE dropdown group on the RIGHT edge.

          §T157 removed the toolbar's bulk-action group — the owner asked for `Mark all N in page`
          to be the rightmost item of the pager frame (*"move the 'mark all' to the rightmost item
          in the same pill frame as the page chooser"*), and the footer pager already renders it
          there (`FooterSeenSlot` in `App.tsx`). So the two children below are the ones
          `TOOLBAR_GROUPS` names (`["chips", "dropdowns"]`). The row keeps `justify-between` and
          the CHIPS keep `mr-auto`, so the two groups stay pinned to the edges.

          **No filter's meaning moved.** The chips and the panel call exactly the handlers they
          called before; the category set (§T53), the two single values and the "hidden when no
          listing provides the field" rule are all unchanged, and `toolbarLayout.test.ts` pins
          the rule, the arrangement and the set algebra. */}
      {/* §T172: **the `filters` row.** Outer box: the row itself when it is wide, `contents` when it
          is compact (so its trigger is claimed by the `Display` row above it). Inner box: the
          chips' group when the row is wide, `contents` when it is compact (so the `showing` chips
          get a line of their own to be measured on). The key sits on the ROOT when the row is
          wide and on the chips' group when it is compact, so every reading is taken from a box
          that is actually laid out — `display: contents` has no client rects and could never be
          measured. */}
      <div
        data-chrome-row={chromeRows.filters ? undefined : 'filters'}
        className={chromeRows.filters ? "contents" : `${TOOLBAR_ROW_CLASSES} mt-1 sm:mt-2`}
      >
        {/* ---- Group 1: the filter chips, ALWAYS rendered ---- */}
        {/* §T81 report 2. There is no reveal toggle and there never was one on this row
            (measured: 0 hits for a "visible filters" control in `src/`), so nothing had to be
            deleted — but "Only Detailed" was the chip the user meant, and the guarantee is
            now explicit: the chips are rendered unconditionally and the group WRAPS when it
            does not fit instead of hiding a control that still filters when it is out of
            sight. `TOOLBAR_FILTER_GROUP_CLASSES` carries the `flex-wrap`. */}
        {/* §T133: `TOOLBAR_FILTER_GROUP_NARROW_CLASSES` is EMPTY on purpose — see its docstring. A
            `basis-0 grow` here gave the chips a zero basis below `sm`, and the measured result was
            a **195px** box at 375px with every chip on its own line: **6** lines where the row had
            **3**. That trades the wrap rule (§T46/§T115b) for an alignment, so it was not shipped.
            The seam stays composed so a future card changes one constant, not this JSX. */}
        {/* §T172: the chips ARE the `showing` row, and they answer for themselves. They leave for
            the `Display` sheet when the SHOWING row wraps and for no other reason — a wrap in the
            filters row above them dissolves that row (§T172: `contents`), which hands these chips
            their own line to be measured on, and that is all it does. */}
        {!chromeRows.showing && (
          <div data-chrome-row="showing" className={`${TOOLBAR_FILTER_GROUP_CLASSES} ${TOOLBAR_FILTER_GROUP_NARROW_CLASSES}`}>
            {showingChips}
          </div>
        )}

        {/* ---- Group 2: Categories · Conditions · Sizes, one dropdown ---- */}
        {/* The design, chosen and justified: ONE combined panel, not three `<select>`s side by
            side. Three side-by-side selects would still read as three separate controls (the
            user's words name a single "drop down menu"), could not hold the §T53 category
            CHECKBOX SET at all (a `<select multiple>` is a different interaction from the
            one §T53 shipped), and would keep the row three widgets wide at 375px. One panel
            puts all three under one trigger, keeps each row's existing widget, and is still
            one widget wide when collapsed. */}
        {/* §T133: `TOOLBAR_DROPDOWN_WRAP_NARROW_CLASSES` is EMPTY on purpose. `order-last` alone does
            not move a flex LINE (it painted the trigger last on the *chips'* line), and every
            variant that did move it cost the chips their wrap — the table is in the constant's
            docstring. Composed anyway so the panel's anchor and the trigger's order can never be
            varied independently by a later edit. */}
        <div
          className={`relative shrink-0 ${TOOLBAR_DROPDOWN_WRAP_NARROW_CLASSES}`}
          ref={categoryMenuRef}
        >
          <button
            type="button"
            id="btn-dropdown-filters"
            onClick={() => onCategoryMenuOpenChange(!categoryMenuOpen)}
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
            className={`px-2 sm:px-3 py-1 rounded-md text-xs font-medium transition-colors flex items-center gap-1 sm:gap-1.5 border ${
              filteredDropdowns.activeCount > 0
                ? 'bg-blue-950/60 border-blue-500/50 text-blue-200'
                : 'bg-[#141824] border-transparent text-slate-300 hover:text-slate-100 hover:bg-[#1c2233]'
            }`}
          >
            <Filter className="w-3.5 h-3.5 shrink-0 text-slate-400" aria-hidden="true" />
            {/*
              §T133: TWO labels, and only the CSS chooses between them.

              §T128 measured that the three groups in this row need a 1224px viewport, so below
              that the categories trigger could never reach the row's right edge. The owner chose
              to shorten its words rather than accept a left-aligned dropdown on a phone.

              **The short one comes FIRST in the DOM.** That is not cosmetic: DOM order is reading
              order, so a phone — and a screen reader — meets the short words first, and the full
              sentence is the *second* thing in the button. Written the other way round (the
              classic "add the mobile label above/below whichever was edited last" mistake) the
              full 42-character summary would lead on the very viewport it does not fit in, and
              the truncation would eat it anyway — which is exactly the `max-w-[16rem] truncate`
              limb it used to sit on.

              The short label is `aria-hidden`: it is a PIXEL budget, not a second accessible
              name. The button's own `aria-label` (above) still carries `DROPDOWN_PANEL_LABEL` plus
              the full `dropdownSummary().label`, so a screen reader hears all three rows at every
              width and never the word "Filters" on its own.

              §T33 words, not colour: the button says WHAT is narrowed even before the
              amber-and-blue state is read. A hidden row is never named (see `dropdownSummary`).
            */}
            <span
              id="dropdown-filters-short-label"
              className={`max-[420px]:hidden ${TOOLBAR_TRIGGER_BREAKPOINT_CLASSES} whitespace-nowrap`}
              aria-hidden="true"
            >
              {dropdownShortLabel(filteredDropdowns.activeCount)}
            </span>
            <span id="dropdown-filters-label" className="hidden sm:inline max-w-[16rem] truncate">
              {filteredDropdowns.label}
            </span>
            {filteredDropdowns.activeCount > 0 && (
              /* §T133: desktop only — below `sm` the short label already carries this number,
                 and showing both would print it twice in a button whose whole problem is width. */
              <span
                className="hidden sm:inline font-mono text-[12px] px-1.5 py-0.2 rounded bg-black/30 text-slate-200"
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
            /* §T128: anchored to the trigger's RIGHT edge. The panel is 288px (`w-72`); with the
               trigger now pinned to the row's right edge, a `left-0` panel would open past the
               viewport's right side at 375px. It grows leftwards instead — measured OPEN at
               375x700: left 6, right 294, innerWidth 375. */
            <div
              id="dropdown-filters-menu"
              role="group"
              aria-label={DROPDOWN_PANEL_LABEL}
              className={`absolute z-30 ${TOOLBAR_PANEL_SHEET_CLASSES} ${DROPDOWN_PANEL_POSITION_CLASSES} ${DROPDOWN_PANEL_WIDTH_CLASSES} rounded-xl bg-[#131722] border border-[#283247] shadow-xl p-2 space-y-1`}
            >
              {/* ---- §T156: the four switches that used to sit here are GONE ----
                  §T144 put four toggles at the top of this panel at every width. The owner,
                  2026-12-21: *"it's already on the chips, so right now it's duplicated in the filters.
                  the filter ones need to be removed."* They are the same four booleans the chip row
                  already renders (`#btn-filter-new-only`, `#btn-filter-price-drop`,
                  `#btn-filter-hide-no-condition`, `#btn-window-toggle`) — on a phone those chips
                  live in the `Display` sheet instead of the row — so this panel keeps the three
                  FIELD rows only: Categories, Conditions, Sizes. `DROPDOWN_PANEL_LABEL` says so.

                  What did NOT leave with them: the two counts (§T146). `New` and `Price drop` are
                  the only two that carried one, and they now print on the two chips. */}

              {/* ---- Categories: the §T53 checkbox SET, unchanged ---- */}
              {dropdownRows.some((row) => row.key === 'categories') && (
                <div role="group" aria-labelledby="dropdown-row-categories">
                  <div className="flex items-center justify-between px-2 pt-1 pb-1 border-b border-[#232a3b] mb-1">
                    {/* §T127: the rule names "decorative letterspaced micro-labels" as still functional,
                        and this one NAMES the control group below it — so it is raised to 11px,
                        not exempted. The counter beside it is a number a reader compares. */}
                    <span id="dropdown-row-categories" className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                      Categories
                    </span>
                    <span className="text-[12px] font-mono text-slate-400">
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
                    <span className="ml-auto text-[12px] font-mono text-slate-400">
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
                          <span className="ml-auto text-[11px] font-mono text-slate-400">none</span>
                        )}
                      </label>
                    );
                  })}
                </div>
              )}

              {/* ---- Conditions / Sizes: the same two single `<select>`s, each in its own
                  labelled section and only when a listing in the feed provides the field. ---- */}
              {/* §T156: with the four switches gone from this panel, `DROPDOWN_ROWS` holds the
                  three FIELD rows only, so this map excludes just the categories row (which is
                  the checkbox set above). The `control !== 'toggle'` half §T144 added is
                  deleted rather than left in: `DropdownRowKey` no longer contains a `'toggle'`
                  member, so keeping the comparison would be a check tsc rejects as unreachable. */}
              {dropdownRows
                .filter((row) => row.key !== 'categories')
                .map((row) => {
                  const isCondition = row.key === 'conditions';
                  const allLabel = isCondition ? CONDITION_ALL_LABEL : SIZE_ALL_LABEL;
                  return (
                    <div key={row.key} role="group" aria-labelledby={`dropdown-row-${row.key}`}>
                      <div className="flex items-center justify-between px-2 pt-1.5 pb-1 border-b border-[#232a3b] mb-1">
                        {/* §T127: same treatment as the Categories label above — it names the row it
                          sits above, and `any` / `narrowed` is a state a reader reads. */}
                        <span id={`dropdown-row-${row.key}`} className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                          {row.label}
                        </span>
                        <span className="text-[11px] font-mono text-slate-400">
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
                  /* §T144: **the title no longer claims "every row of this panel", because it no
                     longer clears every row.** Four switches now sit above these three, and this
                     button deliberately does not touch them: two of the four (`detailed_only`,
                     `all_time`) are *narrowing-state* controls whose "off" is not a clear — §T138
                     already had to fix one reset that switched a hiding filter ON — and one
                     (`all_time`) is the pager's own window preference, which survives a filter
                     clear on purpose (§T137 persists it in `localStorage`). So the words name the
                     three rows it acts on, and nothing more. The page-wide reset is
                     `#btn-clear-all-filters` on the pager, which does clear all four. */
                  title="Clear the three rows below: all categories, All Conditions, All Sizes. The four switches above are not touched — the pager's Reset all clears those."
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


        {/* §T172: the sort control is one of the `display` row's own controls, so its single
            home is decided by that one key and never by two: the `display` row above when it is
            wide, this row when it is compact. Deliberately NOT `chromeRows.filters` — `filters`
            and `display` are independent now, so guarding on two keys could mount
            `#select-sort-filter` twice, which is the duplicate-id defect §T161 was written to
            avoid. */}
        {chromeRows.display && sortSelect}

      </div>
      </div>
    </div>
  );
};
