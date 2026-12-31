/**
 * The **platform selector** — one trigger, one list — as data (TASKS.md §T145).
 *
 * The owner, 2026-12-14, verbatim:
 *
 *   > *"platform should be a drop down list instead of scrolling."*
 *
 * Measured on `feat/mobile-pass` @ `a1200eb`: the platform row was
 * `src/components/FilterBar.tsx:1049`, `<div className="flex items-center gap-1.5 overflow-x-auto
 * pb-1 scrollbar-thin">`, holding seven pills (`#tab-platform-all`, `…-mercari`, …). At **375×700**
 * the row's `scrollWidth` was **957** against a `clientWidth` of **363** — **594 px of the row,
 * including Bazzstore and Vector Park, sat behind an invisible scrollbar** (the §T127 critique's
 * F3, and the one row in the toolbar that ignored §T115b's *"wrap around instead of horizontal
 * scroll bar"*). A phone could not tell that two platforms were reachable at all; that is the
 * "hidden filter" §T81 was written to abolish.
 *
 * So the row becomes **one control**: a trigger that names the selected platform, and a list that
 * holds every option — each keeping **its count** and **its scan-state words**, because an option
 * that lost either would be a worse pill, not a list row (§T28/§T30: "how many rows exist" and
 * "did we ever look" are different claims and neither may overwrite the other).
 *
 * ## What this module decides, and what it does not
 *
 * It decides **words, ids and the collapse rule**. Nothing about filtering moves:
 * `onSelectPlatform`, `selectedPlatform` and `/api/listings/count` are untouched — this is a
 * **control swap**, not a behaviour change. `FilterBar.tsx` still owns the seven-entry list
 * (§T28's `platforms` array) and `App.tsx` still owns the state, so the options and their totals
 * are handed in exactly as the pills read them before.
 *
 * Pure data in, data out — no DOM, no React, no fetch — so `platformSelect.test.ts` pins every
 * word inside `docker build --target check .`, which has no DOM harness (the `toolbarLayout.ts`
 * shape, §T81).
 *
 * ## The trigger's wording, chosen and asserted
 *
 * | selected | trigger says | count |
 * | --- | --- | --- |
 * | `all` | `All platforms` | **nothing visible** (§T162) — `allTotal` survives only in the opened dropdown and in `aria-label`/`title` |
 * | a platform | that platform's own label (`Mercari`) | its own total, `0` after it answers, `?` before |
 *
 * **There is no `Mercari +2` form, and that is a decision rather than an omission.** The card
 * allowed one, but `onSelectPlatform(platform: PlatformType | 'all')` is a **single value**: no
 * arrangement of this control can have a platform selected *plus two others*, so a "+N" summary
 * would print a number that names no state. It is the §T139 defect (a control naming a state it is
 * not in) in a new place, and this module exists partly to refuse it.
 *
 * The visible label is **not** the accessible name: `platformSelectTrigger().ariaLabel` adds the
 * count and the scan-state words, so a screen-reader user hears what the row's `title` says. The
 * trigger's own words stay short because the row it sits in is the 363 px one this card exists to
 * un-scroll.
 */

import type { PlatformScanState, PlatformType } from "../types";
import { PLATFORM_SCAN_STATE_LABELS, describePlatformScanState } from "./scanStatus";

/* ---------------------------------------------------------------------------
 * 1. ids — every historical probe keeps its element
 * -------------------------------------------------------------------------*/

/**
 * The trigger's id. **New**, because it is a new element: before this card there was no trigger,
 * and the seven `#tab-platform-<id>` ids belonged to seven pills that are now list rows.
 */
export const PLATFORM_SELECT_TRIGGER_ID = "select-platform";

/** The panel's id — the trigger's `aria-controls`, and the listbox's own id. */
export const PLATFORM_SELECT_PANEL_ID = "select-platform-listbox";

/**
 * The **kept** prefix. `#tab-platform-<id>` is reached by existing probes and tours (and by
 * `legibility.test.ts`'s compared-number check), so the option elements keep that exact id — one
 * option per platform, `#tab-platform-all` included. A rename would have to list and update every
 * probe that uses them; keeping the ids costs nothing and is asserted both here and against the
 * component's source.
 */
export const PLATFORM_OPTION_ID_PREFIX = "tab-platform-";

/** The full id an option element carries, e.g. `tab-platform-vector_park`. */
export const platformOptionId = (id: PlatformType | "all"): string =>
  `${PLATFORM_OPTION_ID_PREFIX}${id}`;

/* ---------------------------------------------------------------------------
 * 2. The words
 * -------------------------------------------------------------------------*/

/** The trigger's resting words when nothing is narrowed — the old first pill's own label. */
export const PLATFORM_ALL_LABEL = "All platforms";

/**
 * What the closed trigger is called. It is the row's own word, not "Marketplace": the owner says
 * *"platform"*, the API says `platform`, and `types.ts` says `PlatformType`.
 */
export const PLATFORM_SELECT_LABEL = "Platform";

/** The listbox's accessible name. */
export const PLATFORM_LIST_LABEL = "Choose a platform";

/**
 * The words a count that has **not arrived** prints. Never `0`: §T28's rule, asserted here at this
 * new surface because the moved control must not resurrect the `0`-that-looks-like-data defect.
 */
export const PLATFORM_COUNT_UNKNOWN = "?";

/** The sentence an unanswered count gets in a `title` / `aria-label`. Says *not yet*, never `0`. */
export const PLATFORM_COUNT_UNKNOWN_WORDS = "count not reported yet";

/* ---------------------------------------------------------------------------
 * 3. The panel's anchor
 * -------------------------------------------------------------------------*/

/**
 * Where the list hangs off its trigger, at `sm` and up: **`sm:left-0`**.
 *
 * This is deliberately **not** §T128's `DROPDOWN_PANEL_POSITION_CLASSES` (`sm:right-0`). That one is
 * right for the Categories trigger, which sits on the toolbar's right edge; the platform trigger sits
 * at the **left** edge of its own row, so a right-anchored 288 px panel would grow leftwards past the
 * screen — exactly the −4.3 px / −184.4 px measurement §T128 and §T133 report for the other trigger,
 * in the opposite direction. The *sheet* half IS shared (`TOOLBAR_PANEL_SHEET_CLASSES`), because
 * below `sm` both panels are `fixed inset-x-2 bottom-2` and the anchor does not exist at all.
 */
export const PLATFORM_SELECT_PANEL_POSITION_CLASSES = "sm:left-0" as const;

/** The trigger's own box: the same chip weight as the sibling triggers, one widget wide. */
export const PLATFORM_SELECT_TRIGGER_CLASSES =
  "px-2 py-1 rounded-md text-xs font-medium transition-colors flex items-center gap-1 border max-w-full" as const;

/**
 * §T152 — which rendering of the ONE platform list this width gets.
 *
 * The owner, 2026-12-14: *"the platform drop down was suppose to be only for mobile
 * not for desktop."* §T145 shipped the dropdown at every width; this card scopes it
 * back to the phone it was written for. Below `PHONE_MAX_WIDTH` the trigger +
 * listbox stands unchanged; at/above it the pre-§T145 pill row returns — every
 * platform plus `All`, each with its count and scan-state words, on the row's own
 * `overflow-x-auto` (the `6ae1a9e` shape: `scrollWidth 957` vs `clientWidth 363`
 * was a *phone* measurement, and a desktop row has room to scroll).
 *
 * **One source of truth, in both directions.** The breakpoint is `compactOnly` —
 * `isCompactOnlyViewport(windowWidth)` in `App`, fed to `FilterBar` as the prop
 * §T143 established — never a second literal here or in the component. And both
 * renderings read `platformSelectOptions(input)`, so the two widths cannot disagree
 * about a label, a count, a scan word or an id: §11 of `platformSelect.test.ts`
 * asserts the same ids/labels/counts/scan words appear on each path.
 */
export type PlatformControlShape = "dropdown" | "pills";

export const platformControlShape = (compactOnly: boolean): PlatformControlShape =>
  compactOnly ? "dropdown" : "pills";

/**
 * §T157: the desktop pill row **wraps instead of scrolling** — the owner: *"i don't want any
 * horizontal scroll bars, i'd rather it wrap."* §T152 restored the pre-§T145 classes verbatim
 * (`6ae1a9e:FilterBar.tsx:909`), whose `overflow-x-auto pb-1 scrollbar-thin` hid platforms behind
 * an invisible horizontal scrollbar on a narrow desktop; dropping the scroller and adding
 * `flex-wrap` keeps every pill visible and lets the row grow taller instead.
 */
export const PLATFORM_PILL_ROW_CLASSES =
  "flex items-center gap-1.5 flex-wrap pb-1" as const;

/* ---------------------------------------------------------------------------
 * 4. The options
 * -------------------------------------------------------------------------*/

/** One entry of the list, as `FilterBar.tsx` builds it today — nothing new, nothing derived. */
export interface PlatformSelectSource {
  id: PlatformType | "all";
  label: string;
}

export interface PlatformSelectInput {
  /** The seven rows, in their existing order (`all` first, then the six platforms). */
  platforms: ReadonlyArray<PlatformSelectSource>;
  selectedPlatform: PlatformType | "all";
  /** §T28: the server's per-platform totals for the whole brand+days window. */
  platformTotals: Record<string, number>;
  /** §T28: the same request's `all_total`; `null` until it answers. */
  allTotal: number | null;
  /** §T30: platform id -> classified scan state, as `FilterBar` already builds it. */
  scanStates: Record<string, PlatformScanState>;
}

/** One row of the list — everything the option needs, resolved here so the JSX decides nothing. */
export interface PlatformSelectOption {
  id: PlatformType | "all";
  /** The platform's own label (`All platforms`, `Mercari`, `Trefac Style`, …). */
  label: string;
  /** The element's kept id: `tab-platform-<id>`. */
  elementId: string;
  /** The count span's id: `tab-platform-<id>-count`. */
  countId: string;
  selected: boolean;
  /**
   * §T28's resolved count: `allTotal` for `all`, the platform's total otherwise, `0` only once the
   * count request has answered, and `null` while it has not.
   */
  count: number | null;
  /**
   * What the pill/trigger count span prints: the number, or `?` — **never** `0` for an
   * unanswered request — and `""` for the `all` entry (§T162: the owner asked not to list
   * the All-platforms count on the pill/trigger; the number stays available below).
   */
  countText: string;
  /**
   * §T162: what the **opened dropdown's** option row prints. Identical to `countText` for
   * every platform; for `all` it keeps the number (`?` until answered), because the owner
   * allowed it there ("can show in dropdown"). Callers that render a closed pill/trigger
   * must use `countText`; only the listbox rows use this.
   */
  dropdownCountText: string;
  /** §T30's short tag (`never scanned`, `scanned · 0 rows`), or `""` when the state has no words. */
  scanShort: string;
  /** §T30's sentence for the tooltip, or `""` when the platform has no reported state. */
  scanHint: string;
  /** §T30/§T29: `never scanned` and `scanned · 0 rows` are the two states that need attention. */
  needsAttention: boolean;
  /** The option's `title`: the state sentence, or the label when there is no state. */
  title: string;
  /** The option's accessible name — label, count and scan words. */
  ariaLabel: string;
}

/** `1296` -> `1,296`; the same `en-US` grouping the banner and the pills use (§T30). */
const formatCount = (value: number): string => value.toLocaleString("en-US");

/** §T28's rule, in one place: answered -> the map's value or a real `0`; unanswered -> `null`. */
const resolvedCount = (input: PlatformSelectInput, id: PlatformType | "all"): number | null => {
  if (id === "all") return input.allTotal;
  const answered = input.allTotal !== null;
  const value = input.platformTotals[id];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return answered ? 0 : null;
};

/** `Mercari — Scanned — rows stored: 12,204 rows\nAt least one target has…`, or the bare label. */
const optionTitle = (
  label: string,
  state: PlatformScanState | undefined,
  scanHint: string
): string => (state ? `${label} — ${describePlatformScanState(state)}\n${scanHint}` : label);

/**
 * The list: an entry for `'all'` plus **every** entry `platforms` builds, in that order.
 *
 * Nothing is filtered out. A platform with no rows in this window still gets a row reading `0`
 * (once the count has answered) and its scan-state words — that is §T29's whole distinction, and a
 * list that dropped empty platforms would rebuild the defect the pills were fixed to prevent.
 */
export const platformSelectOptions = (
  input: PlatformSelectInput
): PlatformSelectOption[] =>
  input.platforms.map((platform) => {
    const isAll = platform.id === "all";
    const count = resolvedCount(input, platform.id);
    const state = isAll ? undefined : input.scanStates[platform.id];
    const words = state ? PLATFORM_SCAN_STATE_LABELS[state.kind] : undefined;
    const scanShort = words?.short ?? "";
    const scanHint = words?.hint ?? "";
    /**
     * `'all'` takes `PLATFORM_ALL_LABEL` rather than the row's own `All Platforms`. The two are the
     * same fact, and the source list is the one string this card is allowed to touch — sentence case
     * is chosen because the label sits mid-sentence in the trigger's `title` and because every other
     * control in this toolbar says its label that way (`All categories`, `All Conditions`). Pinned by
     * `platformSelect.test.ts`, so the row's capitalisation cannot come back through the list.
     */
    const label = isAll ? PLATFORM_ALL_LABEL : platform.label;
    const dropdownCountText = count === null ? PLATFORM_COUNT_UNKNOWN : formatCount(count);
    const countText = isAll ? "" : dropdownCountText;
    const countWords =
      count === null ? PLATFORM_COUNT_UNKNOWN_WORDS : `${dropdownCountText} listings`;
    return {
      id: platform.id,
      label,
      elementId: platformOptionId(platform.id),
      countId: `${platformOptionId(platform.id)}-count`,
      selected: input.selectedPlatform === platform.id,
      count,
      countText,
      dropdownCountText,
      scanShort,
      scanHint,
      needsAttention: state?.kind === "never_scanned" || state?.kind === "empty",
      title: optionTitle(label, state, scanHint),
      ariaLabel:
        `${PLATFORM_SELECT_LABEL}: ${label}, ${countWords}` +
        (scanShort ? `. Scan state: ${scanShort}` : ""),
    };
  });

/* ---------------------------------------------------------------------------
 * 5. The closed trigger
 * -------------------------------------------------------------------------*/

export interface PlatformSelectTrigger {
  /** The visible words: `All platforms`, or the selected platform's own label. */
  label: string;
  /** The selected row, or `undefined` if no row is selected at all. */
  option: PlatformSelectOption | undefined;
  /** The visible count text (`36,601`, `0`, `?`). */
  countText: string;
  /** §T30's short tag beside the label, or `""`. */
  scanShort: string;
  /** The trigger's `title`. */
  title: string;
  /** The trigger's accessible name — the same sentence its matching option carries. */
  ariaLabel: string;
}

/** The `title` for a closed control: the option's own sentence plus what a press will do. */
const triggerTitle = (option: PlatformSelectOption | undefined): string => {
  if (!option) return `${PLATFORM_ALL_LABEL}. Open for the other platforms.`;
  const head =
    option.scanHint !== ""
      ? option.title
      : `${option.label} — ${
          option.count === null
            ? PLATFORM_COUNT_UNKNOWN_WORDS
            : `${option.dropdownCountText} listings`
        }`;
  return `${head}\nOpen for the other platforms.`;
};

/**
 * What the closed control says. The selected option's own words, reused rather than re-derived, so
 * the trigger and the checked row can never disagree about what is selected.
 *
 * An id the list does not hold falls back to the `all` row's words rather than printing a bare
 * `undefined`: `selectedPlatform` is `App`'s state and the list is this component's, and a control
 * that can print nothing is the §T129 defect class.
 */
export const platformSelectTrigger = (
  input: PlatformSelectInput
): PlatformSelectTrigger => {
  const options = platformSelectOptions(input);
  const option =
    options.find((candidate) => candidate.selected) ??
    options.find((candidate) => candidate.id === "all");
  const label = option?.label ?? PLATFORM_ALL_LABEL;
  const countText = option?.countText ?? PLATFORM_COUNT_UNKNOWN;
  const scanShort = option?.scanShort ?? "";
  const ariaLabel = option
    ? option.ariaLabel
    : `${PLATFORM_SELECT_LABEL}: ${label}, ${PLATFORM_COUNT_UNKNOWN_WORDS}`;
  return { label, option, countText, scanShort, title: triggerTitle(option), ariaLabel };
};

/* ---------------------------------------------------------------------------
 * 6. The keys the control answers
 * -------------------------------------------------------------------------*/

/**
 * The key names the trigger and the list react to, as data so the contract is readable without a
 * DOM. **Escape closes the list** (the `TOOLBAR_PANEL_SHEET_CLASSES` pattern the toolbar already
 * ships, and the one thing the card calls a regression if it is missing); **Enter / Space /
 * ArrowDown open it** from the closed trigger; **Enter / Space choose** the focused row.
 */
export const PLATFORM_SELECT_CLOSE_KEY = "Escape" as const;
export const PLATFORM_SELECT_OPEN_KEYS = ["Enter", " ", "ArrowDown"] as const;

/** Whether a key on the CLOSED trigger should open the list. */
export const platformSelectOpens = (key: string): boolean =>
  (PLATFORM_SELECT_OPEN_KEYS as readonly string[]).includes(key);

/** Whether a key on the OPEN list should close it. */
export const platformSelectCloses = (key: string): boolean =>
  key === PLATFORM_SELECT_CLOSE_KEY;