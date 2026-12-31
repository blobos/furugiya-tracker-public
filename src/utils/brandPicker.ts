/**
 * The `new_brand_item` rule's **brand picker** (TASKS.md §T55).
 *
 * The reported problem: *"i'm getting notification through test, but not getting real
 * notifications, specifically new item in brands"*. The real path was working — rule 4 had
 * fired (notifier_log 851, `sent`, 204) and `_brand_selected()` in `alerts/rules.py` already
 * folds both sides, so `Mihara Yasuhiro` and `mihara yasuhiro` are one brand to it. What
 * was broken is the
 * **input**: a free-text field makes it trivial to type a spelling that silently matches
 * nothing, and nothing tells the user until days of silence later.
 *
 * So the brands knob becomes a checkbox list of the brands that actually exist, and this
 * module is its pure half — no React, no fetch, so `npm run test:utils` can pin it:
 *
 * - {@link brandOptionsFromCatalogue} — `GET /api/brands` rows → the picker's entries;
 * - {@link filterBrandOptions} — the search box inside it;
 * - {@link selectedBrandEntries} / {@link missingBrandNames} — which selected values are
 *   **unknown**, so a rule referencing a brand the catalogue no longer carries is shown
 *   struck through instead of quietly disappearing (acceptance d);
 * - {@link setBrandSelected} / {@link brandsFromPicker} — tick/untick, and the one rule for
 *   what an empty selection is stored as (the §T48 shape: an absent knob).
 *
 * Two invariants worth stating because they are easy to break:
 *
 * 1. **Nothing is transformed.** What the picker selects is what the knob stores, and the
 *    label is the catalogue's own spelling (which, since §T52, is also the spelling a row is
 *    filed under). Matching is case-insensitive server-side, so lower-casing here would only
 *    make the stored rule disagree with the database it is read from.
 * 2. **A value the catalogue does not know is kept.** The free-text escape hatch (acceptance
 *    c) has to survive a Refresh, or it is not an escape hatch.
 */

/** One row of `GET /api/brands`, as much of it as the picker reads. */
export interface BrandCatalogueRow {
  name?: string | null;
  japanese_name?: string | null;
  is_active?: boolean | number | null;
}

/** One checkbox in the picker. */
export interface BrandOption {
  /** The catalogue's spelling — the label a user ticks and the value that is stored. */
  value: string;
  /** The Japanese spelling, shown beside the label when the catalogue has one. */
  japanese?: string;
  /** Lower-cased `value`, precomputed: the search box compares against it. */
  folded: string;
}

/** One entry in the "selected brands" area: a catalogue brand, or a value we cannot place. */
export interface SelectedBrand {
  value: string;
  /** Selector-safe view of what is stored — an id is built from it. */
  slug: string;
  /** `true` when no catalogue row carries this name — it will never match (acceptance d). */
  unknown: boolean;
}

const text = (value: unknown): string =>
  value === null || value === undefined ? '' : String(value).trim();

/** A DOM-id fragment for an arbitrary stored value. Stable, and safe inside a selector. */
export const brandSlug = (value: unknown): string =>
  text(value)
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    // A leading digit is a valid id but not a valid *selector* fragment; a leading
    // `_` keeps ids valid without moving any other character.
    .replace(/^(\d)/, '_$1');

/**
 * `GET /api/brands` → the picker's options, sorted case-insensitively, de-duped
 * case-insensitively (the §T40 lesson: `Mihara Yasuhiro` and `mihara yasuhiro` are one
 * brand to a user).
 *
 * A row whose `is_active` is explicitly `0`/`false` is **kept**: hiding it would make a
 * selection silently vanish, and the picker has a search box — one disabled brand among
 * ninety is not a scrolling problem.
 */
export const brandOptionsFromCatalogue = (
  rows: BrandCatalogueRow[] | null | undefined
): BrandOption[] => {
  const seen = new Set<string>();
  const options: BrandOption[] = [];
  (Array.isArray(rows) ? rows : []).forEach((row) => {
    const value = text(row?.name);
    if (!value) return;
    const folded = value.toLowerCase();
    if (seen.has(folded)) return;
    seen.add(folded);
    const japanese = text(row?.japanese_name);
    options.push(japanese ? { value, japanese, folded } : { value, folded });
  });
  return options.sort((a, b) => a.value.localeCompare(b.value, 'en', { sensitivity: 'base' }));
};

/** The search box: blank shows everything; otherwise either spelling must contain `query`. */
export const filterBrandOptions = (options: BrandOption[], query: string): BrandOption[] => {
  const needle = text(query).toLowerCase();
  if (!needle) return options;
  return options.filter(
    (option) => option.folded.includes(needle) || text(option.japanese).toLowerCase().includes(needle)
  );
};

/**
 * The selected values as entries, in stored order, each marked known or unknown.
 *
 * An unknown entry is not an error to reject — it is the **escape hatch** (acceptance c) for
 * a brand that is in the catalogue-to-be but not scraped yet, and the reason acceptance (d)
 * asks for it to be *shown*: a brand the catalogue has dropped will never match, and dropping
 * it from the rule as well would hide that.
 */
export const selectedBrandEntries = (
  selected: unknown,
  options: BrandOption[]
): SelectedBrand[] => {
  const known = new Set(options.map((option) => option.folded));
  const list = Array.isArray(selected) ? selected : typeof selected === 'string' ? [selected] : [];
  const seen = new Set<string>();
  const entries: SelectedBrand[] = [];
  list.forEach((raw) => {
    const value = text(raw);
    if (!value) return;
    const folded = value.toLowerCase();
    if (seen.has(folded)) return;
    seen.add(folded);
    entries.push({ value, slug: brandSlug(value), unknown: !known.has(folded) });
  });
  return entries;
};

/** The selected values no catalogue row carries — what acceptance (d) counts. */
export const missingBrandNames = (selected: unknown, options: BrandOption[]): string[] =>
  selectedBrandEntries(selected, options)
    .filter((entry) => entry.unknown)
    .map((entry) => entry.value);

/**
 * Tick or untick one brand, returning the values to store.
 *
 * Case-insensitive on both sides, like `_brand_selected()`: ticking `Mihara Yasuhiro`
 * when `mihara yasuhiro` is already selected does not add a second entry, and unticking
 * `MIHARA YASUHIRO` removes it.
 */
export const setBrandSelected = (
  selected: unknown,
  value: unknown,
  on: boolean
): string[] => {
  const current = selectedBrandEntries(selected, []).map((entry) => entry.value);
  const target = text(value);
  if (!target) return current;
  const folded = target.toLowerCase();
  const without = current.filter((entry) => entry.toLowerCase() !== folded);
  if (!on) return without;
  return [...without, target];
};

/**
 * What the knob stores for a selection.
 *
 * `null` — not `[]` — for "nothing selected", because that is the shape §T48 already
 * established: `updateKnob()` deletes a knob whose value is `''`/`null`/`undefined`, and an
 * **absent** `brands` knob is "every brand" to `_brand_selected()`. Storing `[]` would round
 * trip as `[]`, which reads as a deliberate empty filter to anyone looking at the row.
 */
export const brandsFromPicker = (selected: unknown): string[] | null => {
  const values = selectedBrandEntries(selected, []).map((entry) => entry.value);
  return values.length > 0 ? values : null;
};

/**
 * The line a matrix row shows under its picker — what *will* match, in words.
 *
 * `Every brand` is the honest reading of an empty knob (see `brandsFromPicker`). Unknown
 * entries are **named, not counted**, because "1 brand is not in the catalogue" without
 * saying which is exactly the silent failure this card exists to remove.
 *
 * The wording is careful about one measured fact (`python_app/tests/test_notifier_brand_picker.py`):
 * `_brand_selected()` compares the *stored string*, not the catalogue, so an unknown entry
 * is not inert — if a row is ever filed under that exact name, the rule fires. What is
 * true is that no such row exists today, so the entry matches nothing yet. Saying "will
 * never match" would be a lie the first time somebody stores that brand.
 */
export const describeBrandSelection = (selected: unknown, options: BrandOption[]): string => {
  const entries = selectedBrandEntries(selected, options);
  if (entries.length === 0) return 'Every brand (no brand filter)';
  const unknown = entries.filter((entry) => entry.unknown).map((entry) => entry.value);
  const known = entries.length - unknown.length;
  if (unknown.length === 0) return `${known} brand${known === 1 ? '' : 's'} selected`;
  const named = unknown.join(', ');
  return known === 0
    ? `${named} is not in the catalogue, so nothing is filed under it yet.`
    : `${known} brand${known === 1 ? '' : 's'} selected · not in the catalogue (matches nothing yet): ${named}`;
};