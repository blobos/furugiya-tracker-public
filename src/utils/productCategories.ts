/**
 * The category filter's set algebra (TASKS.md §T53).
 *
 * Before §T53 the category filter was a row of six single-select pills driven by
 * `selectedCategory: ProductCategory` (`'all' | 'outerwear' | …`). The user asked for
 * checkboxes instead — *"just expandable menu with check boxes (make sure logic for all
 * items equal to all items pressed etc.)"* — which makes the filter a **set** of
 * categories rather than one value. Every rule about that set lives here, as pure
 * functions, so the checkbox menu in `FilterBar.tsx` and the predicate in `App.tsx`
 * cannot disagree about what "all items" means.
 *
 * The one rule the user spelled out, stated exactly:
 *
 * > *All Items* is checked **iff** every category is checked. Ticking every category
 * > individually checks *All Items*; unticking one unticks it. Clicking *All Items*
 * > ticks every category; clicking it again clears them all.
 *
 * `isAllCategoriesChecked()` and `toggleAllCategories()` are that sentence, and
 * `src/utils/productCategories.test.ts` pins both directions of it.
 *
 * Only the *selection* moved here. What a category **means** (§T13.3's buckets), how a
 * listing is filed, and the fact that the filter is client-side, are all untouched —
 * `/api/listings` still takes no category parameter.
 */

/**
 * The concrete per-listing buckets, in display order. This is the list the checkbox
 * menu renders and the list `isAllCategoriesChecked()` measures against, so "every
 * category" has exactly one definition.
 */
export const PRODUCT_CATEGORIES = [
  'outerwear',
  'tops',
  'pants',
  'footwear',
  'accessories',
] as const;

/** Display labels for the buckets (the menu's checkbox rows). */
export const PRODUCT_CATEGORY_LABELS: Record<string, string> = {
  outerwear: 'Outerwear & Coats',
  tops: 'Tops & Shirts',
  pants: 'Trousers & Pants',
  footwear: 'Footwear & Shoes',
  accessories: 'Accessories & Belts',
};

/** Normalise a selection: known categories only, de-duplicated, in display order. */
export function normalizeCategories(selection: readonly string[]): string[] {
  const wanted = new Set(selection);
  return PRODUCT_CATEGORIES.filter((category) => wanted.has(category));
}

/** Are **every** category selected? The definition of the *All Items* checkbox. */
export function isAllCategoriesChecked(selection: readonly string[]): boolean {
  const chosen = new Set(selection);
  return PRODUCT_CATEGORIES.every((category) => chosen.has(category));
}

/**
 * The *All Items* checkbox's own click, as one function.
 *
 * `checked` is the state the box is **about to be in** — exactly what a checkbox's
 * `onChange` knows. Ticking it selects every category; unticking it clears every
 * category. Because the box's state is derived (`isAllCategoriesChecked`), the second
 * click on an already-ticked box is the "untick" branch, which is the user's
 * *"clicking it again clears all"*.
 */
export function toggleAllCategories(checked: boolean): string[] {
  return checked ? [...PRODUCT_CATEGORIES] : [];
}

/** One category's checkbox click: tick adds it, untick removes it. Order-independent. */
export function toggleCategory(selection: readonly string[], category: string): string[] {
  const chosen = new Set(normalizeCategories(selection));
  if (chosen.has(category)) chosen.delete(category);
  else chosen.add(category);
  return normalizeCategories([...chosen]);
}

/**
 * Does a listing pass the category filter?
 *
 * An empty selection means no category constraint at all — the same thing `'all'` used
 * to mean, and the same fallback as the old `selectedCategory !== 'all'` predicate. Rows
 * with **no** category (`''`, e.g. a Mercari search card) are only hidden when at least
 * one category is chosen: they were never selectable, so they cannot be the reason one
 * is absent.
 */
export function matchesCategoryFilter(
  itemCategory: string,
  selection: readonly string[]
): boolean {
  const wanted = normalizeCategories(selection);
  if (wanted.length === 0) return true;
  if (!itemCategory) return false;
  return wanted.includes(itemCategory);
}

/**
 * What the collapsed menu says about the current selection.
 *
 * - every category ticked (including an explicit "all") → `All Items`
 * - nothing ticked → `No categories` (the filter is inert, but say so)
 * - one ticked → that category's label (`Tops & Shirts`)
 * - otherwise → the labels, comma-joined, truncated to three plus `+N more`
 *   (`Tops & Shirts, Trousers & Pants, +1 more`)
 *
 * A full selection therefore reads as `All Items` whether it arrived through the
 * *All Items* box or through five individual ticks — the equivalence, visible.
 */
export function describeCategorySelection(selection: readonly string[]): string {
  const wanted = normalizeCategories(selection);
  if (wanted.length === 0) return 'No categories';
  if (isAllCategoriesChecked(wanted)) return 'All Items';
  const labels = wanted.map((category) => PRODUCT_CATEGORY_LABELS[category] ?? category);
  if (labels.length <= 3) return labels.join(', ');
  return `${labels.slice(0, 3).join(', ')}, +${labels.length - 3} more`;
}