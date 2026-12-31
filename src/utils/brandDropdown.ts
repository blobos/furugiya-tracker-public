/**
 * The feed's **brand dropdown**, built from `GET /api/brands` (TASKS.md §T86).
 *
 * The report (2026-11-20): *"also brands added via the brand page aren't listed in the brands
 * drop down menu. I guess we should rename the dropdown list from 'All Designer brands' to
 * just 'All listings'"*.
 *
 * Measured before this module existed:
 *
 * | Probe | Result |
 * | --- | --- |
 * | `src/components/FilterBar.tsx` brand `<option>`s | built from `MASTER_CATALOG` — a TypeScript array in `src/data/catalog.ts`, i.e. **compiled into the bundle at build time** |
 * | `GET /api/brands` on the live stack | `200`, **51 active** rows, including `姫森ルーナ` |
 * | `grep -c '姫森' src/data/catalog.ts` | **0** |
 * | the no-constraint label | `All Designer Brands ({MASTER_CATALOG.length})` — a count that is a lie the moment the two lists diverge |
 *
 * So a brand created through the Brands page (§T74/T75) wrote to `brands` and changed nothing
 * here. This is the mirror of §T70: that card fixed **matching** a stored row to a catalogue
 * brand; this one is about the catalogue itself being stale.
 *
 * **What this module is.** Pure data in, pure data out — no React, no `apiUrl()` — so
 * `brandDropdown.test.ts` can pin it under `tsx` inside `docker build --target check .`
 * (the repo has no DOM harness in the image). `fetchBrandSource()` takes the HTTP call as a
 * parameter for exactly that reason: the component passes the **existing** `notifierApi`
 * `call()` helper (§T19's one fetch client), so there is no second HTTP client, no second base
 * URL and no second cache.
 *
 * Three rules it exists to keep:
 *
 * 1. **A compiled list is never an option source.** Nothing here imports `MASTER_CATALOG`.
 *    It stays what §T73 made it — the **seed** a fresh install is seeded from, and the subject
 *    of §T70's matcher — never a source of live dropdown options.
 * 2. **An empty successful answer is authoritative (§T22).** An empty `brands` table is a real
 *    answer and renders "the catalogue is empty"; a *failed* request is not, and says so.
 * 3. **§T70 is the only brand-identity rule.** The umbrella fold (`Yohji Yamamoto POUR HOMME`
 *    gets no option of its own) and the "does this row match what the user picked" test both
 *    call `utils/brandMatch.ts` rather than re-deciding either question here. §T70 has landed,
 *    so the dropdown uses `matchesBrandInUmbrella()`; the value stored in `selectedBrand` is
 *    unchanged (`'all'`, or the brand's own spelling).
 */

import { BRAND_UMBRELLAS } from '../data/catalog';
import { BrandIdentifiable, foldBrandName, matchesBrandInUmbrella } from './brandMatch';
// §T181: the option's label words are the language preference's business, so the rule lives in
// `utils/brandLanguage.ts` (`brandLabelFor`) and this file only hands it the row.
import {
  BrandLanguage,
  DEFAULT_BRAND_LANGUAGE,
  brandLabelFor,
} from './brandLanguage';

/* ---------------------------------------------------------------------------
 * The shape `GET /api/brands` serves
 * -------------------------------------------------------------------------*/

/**
 * One row of `GET /api/brands`, as much of it as the dropdown reads.
 *
 * Structurally a subset of `brandsPage.ts`'s `BrandRow` and `brandPicker.ts`'s
 * `BrandCatalogueRow` — declared here so this module imports no HTTP client and no page.
 * Every key is optional: an older backend may omit any of them, and a missing name is a row
 * to skip, never a crash.
 */
export interface BrandDropdownRow {
  id?: number | string | null;
  name?: string | null;
  japanese_name?: string | null;
  is_active?: boolean | number | string | null;
}

/** `GET /api/brands`'s answer shape — an array of rows. */
export type BrandDropdownPayload = BrandDropdownRow[];

const text = (value: unknown): string =>
  value === null || value === undefined ? '' : String(value).trim();

/**
 * The no-constraint option. **"All listings"**, because that is what it does: it is the feed
 * with no brand narrowing, not the catalogue's header line. It carries no count — a number
 * here would have to come from the same list the options already come from, so it would add
 * nothing, and a compiled one (`MASTER_CATALOG.length`) is a lie the moment the two diverge.
 *
 * `BRAND_FILTER_ALL_VALUE` is still the literal `'all'`: `selectedBrand`'s meaning is
 * untouched (§T86's constraint), and every predicate in `App.tsx` and the server's `?brand=`
 * treat `'all'` as "no constraint".
 */
export const BRAND_FILTER_ALL_LABEL = 'All listings';
export const BRAND_FILTER_ALL_VALUE = 'all';

/** The value that carries a failure message. Unselectable, so it can never become a filter. */
export const BRAND_FILTER_ERROR_VALUE = '__brand-list-error__';
/** The value that carries the in-flight state. Unselectable, same reason. */
export const BRAND_FILTER_LOADING_VALUE = '__brand-list-loading__';

export const BRAND_FILTER_ERROR_PREFIX = 'Brand list could not be loaded: ';
export const BRAND_FILTER_LOADING_HINT = 'Loading brands\u2026';
export const BRAND_FILTER_EMPTY_OPTION = 'No brands in the catalogue yet';

/** Whether a `selectedBrand` value is a brand rather than the no-constraint sentinel. */
export const isSpecificBrand = (brand: unknown): boolean => {
  const value = text(brand);
  return Boolean(value) && value !== BRAND_FILTER_ALL_VALUE;
};

/* ---------------------------------------------------------------------------
 * Active rows, and the umbrella hull §T70 already decided
 * -------------------------------------------------------------------------*/

/**
 * The rows a dropdown may offer.
 *
 * `is_active` is read the way SQLite stores it — `1`/`true` or **absent** means active,
 * `0`/`false`/`'0'` means retired. An absent flag is active on purpose: the column is nullable
 * (pre-§T73 rows carry `NULL`), and a backend that does not serve the field at all must not
 * empty the dropdown.
 */
export const activeBrandRows = (rows: BrandDropdownPayload | null | undefined): BrandDropdownRow[] => {
  const list = Array.isArray(rows) ? rows : [];
  return list.filter((row) => {
    const flag = row?.is_active;
    if (flag === 0 || flag === false) return false;
    if (typeof flag === 'string') {
      const value = flag.trim().toLowerCase();
      return value !== '0' && value !== 'false';
    }
    return true;
  });
};

/**
 * The rows that can be a brand at all — **active and named**.
 *
 * `brandFilterOptions()` uses this to decide between a real list and the empty placeholder, so
 * a payload of nameless rows ("no brands") can never read as a list with a blank option in it.
 */
export const namedActiveBrandRows = (
  rows: BrandDropdownPayload | null | undefined
): BrandDropdownRow[] => activeBrandRows(rows).filter((row) => Boolean(text(row?.name)));

/**
 * The rows that get an option of their own — §T70's umbrella rule, applied to server rows.
 *
 * A row whose name is a **sublabel** of a house (`Yohji Yamamoto POUR HOMME`) gets no option:
 * picking it would select a pill whose rows `matchesBrandInUmbrella()` has already given to the
 * umbrella, so two options would answer to the same set and neither word would be true. The
 * umbrella itself (`Yohji Yamamoto (All Lines)`) keeps its option and shows every line's rows.
 *
 * Names are compared case-insensitively (the §T40 lesson — `Mihara Yasuhiro` and `mihara
 * yasuhiro` are one brand to a user), and the user's `BRAND_UMBRELLAS` list is the only copy
 * of the rule: nothing here re-writes it.
 */
export const brandHouseRows = (rows: BrandDropdownPayload | null | undefined): BrandDropdownRow[] => {
  const umbrellaOwners = new Set(BRAND_UMBRELLAS.map((entry) => foldBrandName(entry.umbrella)));
  const sublabels = new Set(
    BRAND_UMBRELLAS.flatMap((entry) =>
      entry.members
        .filter((member) => member !== entry.umbrella)
        .map((member) => foldBrandName(member))
    )
  );
  return activeBrandRows(rows).filter((row) => {
    const folded = foldBrandName(row?.name);
    if (!folded) return false;
    return umbrellaOwners.has(folded) || !sublabels.has(folded);
  });
};

/* ---------------------------------------------------------------------------
 * The option list
 * -------------------------------------------------------------------------*/

/** What the component's last read produced. */
export type BrandSourceStatus = 'loading' | 'ok' | 'error';

export interface BrandSourceState {
  status: BrandSourceStatus;
  rows: BrandDropdownPayload;
  /** Empty unless `status === 'error'`; already worded by `fetchBrandSource()`. */
  error: string;
}

/** One `<option>`. `value` is what `selectedBrand` holds if it is chosen. */
export interface BrandFilterOption {
  /** Stable React key: `brand-<id>`, so two rows can never share one. */
  id: string;
  /** The value put on the `<option>` — the brand's own spelling, or a placeholder value. */
  value: string;
  /** The words on the option: `Brand (カナ)`, or the placeholder sentence. */
  label: string;
  /** The catalogue's Japanese spelling, when it has one. */
  japanese: string;
  /** `true` for a placeholder: a loading, failed or empty list is never a choosable brand. */
  disabled: boolean;
}

/**
 * `disabled` as a JSX-safe prop.
 *
 * `disabled={false}` is a **type error** in React 19's typings (`boolean | undefined`), so the
 * component spreads this rather than passing the boolean through. Kept here so "only a
 * placeholder is disabled" is asserted in the suite.
 */
export const disabledProps = (option: BrandFilterOption): { disabled?: true } =>
  option.disabled ? { disabled: true } : {};

/**
 * The brand options: **the API payload**, sorted, de-duped, one per brand house.
 *
 * `state` is the component's own read state, and it decides the *empty* renders:
 *
 * - `loading` → one disabled `Loading brands…` option. **No stale list** — a compiled or
 *   previous list must not be painted while a read is in flight;
 * - `error` → one disabled option carrying `state.error`. A failed request must never render as
 *   an empty dropdown (which reads as "you have no brands") and must never fall back to a
 *   bundled list (which reads as "this brand does not exist");
 * - `ok` with rows → those rows, and nothing else;
 * - `ok` with no rows → one disabled `No brands in the catalogue yet` (§T22: an empty
 *   successful answer is authoritative, so it is said out loud rather than left blank);
 * - `state` omitted → identical to `ok`, so a caller that already has rows needs no ceremony.
 *
 * **§T181: `language` decides the label and nothing else.** It is a third positional argument
 * with `DEFAULT_BRAND_LANGUAGE` (`'bilingual'`) as its default, so every existing call is
 * byte-identical and the placeholder states are untouched. The words come from
 * `brandLabelFor()` in `utils/brandLanguage.ts` — the one place the rule lives — and `value`
 * stays the API spelling in every language so filtering and `withSelectedBrand()` keep working.
 */
export const brandFilterOptions = (
  rows: BrandDropdownPayload | null | undefined,
  state?: { status: BrandSourceStatus; error?: string } | null,
  language: BrandLanguage = DEFAULT_BRAND_LANGUAGE
): BrandFilterOption[] => {
  const status: BrandSourceStatus = state?.status ?? 'ok';

  if (status === 'loading') {
    return [
      {
        id: 'brand-list-loading',
        value: BRAND_FILTER_LOADING_VALUE,
        label: BRAND_FILTER_LOADING_HINT,
        japanese: '',
        disabled: true,
      },
    ];
  }

  if (status === 'error') {
    return [
      {
        id: 'brand-list-error',
        value: BRAND_FILTER_ERROR_VALUE,
        label: text(state?.error) || `${BRAND_FILTER_ERROR_PREFIX}the request failed`,
        japanese: '',
        disabled: true,
      },
    ];
  }

  const seen = new Set<string>();
  const options: BrandFilterOption[] = [];
  brandHouseRows(rows).forEach((row) => {
    const value = text(row?.name);
    const folded = value.toLowerCase();
    if (!value || seen.has(folded)) return;
    seen.add(folded);
    const japanese = text(row?.japanese_name);
    options.push({
      id: row?.id === null || row?.id === undefined ? `brand-name-${folded}` : `brand-${row.id}`,
      value,
      // §T181: the label is the language preference's rule, never a second copy of it here.
      // `value` above is untouched, so the filter still matches the API spelling.
      label: brandLabelFor({ name: value, japanese_name: japanese }, language),
      japanese,
      disabled: false,
    });
  });

  options.sort((a, b) => a.value.localeCompare(b.value, 'en', { sensitivity: 'base' }));

  if (options.length === 0) {
    return [
      {
        id: 'brand-list-empty',
        value: BRAND_FILTER_ALL_VALUE,
        label: BRAND_FILTER_EMPTY_OPTION,
        japanese: '',
        disabled: true,
      },
    ];
  }

  return options;
};

/** The values a user can actually pick — never a placeholder, so a filter is never a message. */
export const brandFilterSelectableValues = (options: BrandFilterOption[]): string[] =>
  options.filter((option) => !option.disabled).map((option) => option.value);

/**
 * The row holds the brand the user picked — decided by §T70's matcher, which folds case,
 * spacing, punctuation and Japanese, and folds a sublabel into its house.
 *
 * **The catalogue §T70 matches against is the `rows` argument** — the server's answer, not
 * `src/data/catalog.ts`. That is the whole point of this card: a brand the API serves but the
 * compiled list never heard of (`姫森ルーナ`) must be a first-class spelling, and a brand the
 * compiled list carries but the API does not (say, one deleted a moment ago) must not be.
 * Passing `rows` also lets §T70's own tie rule work — an umbrella and its sublabel are both in
 * the list, so the umbrella fold resolves instead of falling back to plain equality.
 *
 * Used by the component for two decisions: whether a row already answers to `selectedBrand`
 * (so it is not duplicated), and — the case a `<select>` cannot handle alone — whether
 * `selectedBrand` is a brand the server no longer serves. That one is **kept** rather than
 * dropped, because a controlled `<select>` whose value has no `<option>` renders blank, which
 * would read as "no brand filter" while the feed is still narrowed to that brand.
 */
export const matchesBrandRowName = (
  row: BrandDropdownRow | null | undefined,
  wanted: string,
  rows?: BrandDropdownPayload | null | undefined
): boolean => {
  const selected = text(wanted);
  const name = text(row?.name);
  if (!selected || !name) return false;
  // An empty payload is "no catalogue", not "fall back to the compiled one": the row still
  // answers to its own spelling, which is what §T70's matcher does with no catalogue.
  const catalogue: BrandIdentifiable[] = (Array.isArray(rows) ? activeBrandRows(rows) : []).map(
    (entry) => ({ name: text(entry?.name), japaneseName: text(entry?.japanese_name) })
  );
  // The **stored spelling** is `row.name` — `matchesBrand` folds a spelling against a catalogue,
  // so handing it the row object would compare a JSON-ish string and match nothing.
  return matchesBrandInUmbrella(name, selected, catalogue, BRAND_UMBRELLAS);
};

/** The comparison form of a name, for callers that need the same folding. */
export const unfoldBrandName = (value: unknown): string => foldBrandName(text(value));

/** "This brand is no longer in the catalogue, but it is still the selected filter." */
export const missingBrandOption = (brand: string): BrandFilterOption => ({
  id: `brand-missing-${foldBrandName(brand) || 'empty'}`,
  value: brand,
  label: `${brand} (not in the catalogue)`,
  japanese: '',
  disabled: false,
});

/**
 * The option list plus the still-selected brand the catalogue no longer carries, if any.
 *
 * A controlled `<select>` whose `value` matches no `<option>` renders **blank**, and a blank
 * brand selector beside a feed that is still narrowed to that brand is the §T55 shape of a
 * silent lie. So the stale value is shown, named, and can be chosen again or replaced.
 */
export const withSelectedBrand = (
  options: BrandFilterOption[],
  selectedBrand: string
): BrandFilterOption[] => {
  const selected = text(selectedBrand);
  if (!isSpecificBrand(selected)) return options;
  if (options.some((option) => option.value === selected)) return options;
  return [missingBrandOption(selected), ...options];
};

/* ---------------------------------------------------------------------------
 * The read
 * -------------------------------------------------------------------------*/

/** The shape `notifierApi`'s `call()` answers with (declared structurally, never imported). */
export interface BrandListAnswer<T> {
  data: T | null;
  /** Our API's status. `null` on a transport failure. */
  status: number | null;
  /** Non-empty when the backend could not be reached at all. */
  networkError: string;
}

/** Whether a state holds a real catalogue read. */
export const isBrandFetchSuccess = (state: BrandSourceState | null | undefined): boolean =>
  state?.status === 'ok';

/**
 * Turn one `GET /api/brands` answer into the state the component renders.
 *
 * `status === null` is "the backend answered nothing" (DNS, refused, CORS) and `>= 400` is "the
 * backend refused": two sentences, kept distinct because the fixes differ. A 2xx whose body is
 * **not an array** is also a failure — reading it as "zero brands" would turn a broken route
 * into a confident, wrong "no brands in the catalogue".
 *
 * A `throw` from the transport is caught here rather than propagated: the caller is a render
 * effect, and an exception there is the §T84 white-screen shape. An **aborted** call reports
 * `loading` — its answer is not the truth about anything, and the caller discards it anyway.
 */
export const fetchBrandSource = async <T>(
  callBrands: (signal?: AbortSignal) => Promise<BrandListAnswer<T>>,
  signal?: AbortSignal
): Promise<BrandSourceState> => {
  let answer: BrandListAnswer<T>;
  try {
    answer = await callBrands(signal);
  } catch (err) {
    if (signal?.aborted) return { status: 'loading', rows: [], error: '' };
    const message = err instanceof Error ? err.message : 'request failed';
    return { status: 'error', rows: [], error: `${BRAND_FILTER_ERROR_PREFIX}${message}` };
  }

  if (signal?.aborted) return { status: 'loading', rows: [], error: '' };

  if (answer.networkError) {
    return {
      status: 'error',
      rows: [],
      error: `${BRAND_FILTER_ERROR_PREFIX}could not reach the backend (${answer.networkError})`,
    };
  }
  if (answer.status === null) {
    return { status: 'error', rows: [], error: `${BRAND_FILTER_ERROR_PREFIX}no response` };
  }
  if (answer.status >= 400) {
    return {
      status: 'error',
      rows: [],
      error:
        answer.status === 404
          ? `${BRAND_FILTER_ERROR_PREFIX}this backend has no /api/brands route (it predates the brand catalogue)`
          : `${BRAND_FILTER_ERROR_PREFIX}HTTP ${answer.status}`,
    };
  }
  if (!Array.isArray(answer.data)) {
    return {
      status: 'error',
      rows: [],
      error: `${BRAND_FILTER_ERROR_PREFIX}the answer was not a list of brands`,
    };
  }
  return { status: 'ok', rows: answer.data as BrandDropdownPayload, error: '' };
};

/** The sentence for a successful read that served no brands at all. */
export const BRAND_FILTER_EMPTY_HINT =
  'The brand catalogue is empty. Add a brand on the Brands page and it appears here.';

/**
 * The one sentence under the select, because a dropdown cannot say *why* it is short.
 *
 * `null` means "say nothing": a successful read that served brands needs no explanation — the
 * options are the answer. Loading, failure and an authoritative empty answer each get their
 * own words, so a short menu is never silent (acceptance d) and an empty table is never
 * mistaken for a failed request.
 */
export const describeBrandSource = (state: BrandSourceState | null | undefined): string | null => {
  if (!state) return null;
  if (state.status === 'loading') return BRAND_FILTER_LOADING_HINT;
  if (state.status === 'error') {
    return text(state.error) || `${BRAND_FILTER_ERROR_PREFIX}the request failed`;
  }
  return namedActiveBrandRows(state.rows).length > 0 ? null : BRAND_FILTER_EMPTY_HINT;
};