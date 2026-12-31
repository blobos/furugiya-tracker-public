/**
 * The **brand list's display language** — a three-value preference (TASKS.md §T181).
 *
 * The owner, 2026-12-26: *"I also want to try having option of only english in mobile mode (add
 * in options for enghlish, japanese only, bilingual)"*, then, clarifying what the list is:
 * *"sorry for 2, i meant the brand list"*.
 *
 * So this is **the feed's brand dropdown's label**, and nothing else. The Brands page's own
 * Japanese column and listing titles are other surfaces and are deliberately out of scope.
 *
 * | value | label the option prints | which is |
 * | --- | --- | --- |
 * | `bilingual` (default) | `${name} (${japanese_name})`, or `name` when there is no Japanese name | **today's behaviour**, byte for byte |
 * | `english` | `name` | the Latin / API spelling alone |
 * | `japanese` | `japanese_name` if present, else `name` | the Japanese name, **falling back to `name`** |
 *
 * **The `japanese || name` fallback is a decision, not an accident.** A `brands` row can carry
 * an empty `japanese_name` (the suite's fixture has one, and so does the live table), and a row
 * with no Japanese name cannot be left blank or the `<option>` is unclickable and unnamed. So
 * `japanese` mode shows the Japanese name where there is one and the Latin spelling where there
 * is not — never an empty string.
 *
 * **The value is never touched.** `BrandFilterOption.value` stays the API spelling in every
 * language, so filtering, `selectedBrand` and `withSelectedBrand()` keep working whatever the
 * label says.
 *
 * The preference is stored under `fi_brand_language` and read through `readStorageValue()` — the
 * §T148 read-both helper — so the old-prefix fallback applies and a junk value falls back to
 * `bilingual` without throwing. Same shape as `utils/theme.ts` (key, legal set, default, reader,
 * writer), which is the preference module this one copies.
 */

import { readStorageValue } from "./storageMigration";

/** The three legal values, in the order the Options card offers them. */
export const BRAND_LANGUAGE_OPTIONS = ["bilingual", "english", "japanese"] as const;

export type BrandLanguage = (typeof BRAND_LANGUAGE_OPTIONS)[number];

export const BRAND_LANGUAGE_STORAGE_KEY = "fi_brand_language";

/** Today's behaviour, so a reader who never touches the setting sees no change at all. */
export const DEFAULT_BRAND_LANGUAGE: BrandLanguage = "bilingual";

/** One radio of the Options card: the value, its words and its id (§T181). */
export interface BrandLanguageChoice {
  id: BrandLanguage;
  label: string;
  description: string;
  buttonId: string;
}

/**
 * The Options card's three radios, ids included — the `THEME_OPTIONS` shape, so the page maps
 * over this list instead of hand-writing three buttons and the ids and the values cannot drift.
 */
export const BRAND_LANGUAGE_CHOICES: readonly BrandLanguageChoice[] = [
  {
    id: "bilingual",
    label: "Bilingual",
    description: "Latin name and Japanese name — the list as it is today",
    buttonId: "btn-brand-lang-bilingual",
  },
  {
    id: "english",
    label: "English only",
    description: "The Latin / API spelling alone",
    buttonId: "btn-brand-lang-english",
  },
  {
    id: "japanese",
    label: "Japanese only",
    description: "The Japanese name when the brand has one, else the Latin spelling",
    buttonId: "btn-brand-lang-japanese",
  },
];

/** Guard: only the three legal literals are accepted. */
export function isBrandLanguage(value: unknown): value is BrandLanguage {
  return value === "bilingual" || value === "english" || value === "japanese";
}

/** Junk falls back to `DEFAULT_BRAND_LANGUAGE` — never throws, never stores a surprise. */
export function toBrandLanguage(value: unknown): BrandLanguage {
  return isBrandLanguage(value) ? value : DEFAULT_BRAND_LANGUAGE;
}

/**
 * Read the stored preference. `fi_brand_language` through `readStorageValue()` (the §T148
 * read-both helper), so a browser the boot migration never reached still serves its value.
 * A missing key, an unreadable storage or a junk value all answer `bilingual`.
 */
export function readBrandLanguage(
  storage?: { getItem(key: string): string | null } | null
): BrandLanguage {
  return toBrandLanguage(readStorageValue(storage, BRAND_LANGUAGE_STORAGE_KEY));
}

/**
 * Write the preference under `fi_brand_language`. Returns `false` when there is no storage or
 * `setItem` throws (private mode, quota) — the caller already holds the in-memory value, so a
 * failed write costs a reload, not the session.
 */
export function writeBrandLanguage(
  language: BrandLanguage,
  storage?: { setItem(key: string, value: string): void } | null
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(BRAND_LANGUAGE_STORAGE_KEY, toBrandLanguage(language));
    return true;
  } catch {
    return false;
  }
}

/** The row shape the label rule reads — a subset of what `GET /api/brands` serves. */
export interface BrandNameEntry {
  name?: string | null;
  japanese_name?: string | null;
}

const text = (value: unknown): string =>
  value === null || value === undefined ? "" : String(value).trim();

/**
 * The label for one brand, in one language. **The one place the rule lives**, so
 * `brandFilterOptions()` and the component can never disagree about what a language means.
 *
 * - `bilingual` → `${name} (${japanese})` when there is a Japanese name, else `name` —
 *   byte-identical to what the list printed before this preference existed;
 * - `english` → `name` only;
 * - `japanese` → `japanese || name` — the recorded fallback, so a row with no Japanese name
 *   still shows a clickable, non-empty label.
 */
export function brandLabelFor(
  entry: BrandNameEntry | null | undefined,
  language: BrandLanguage = DEFAULT_BRAND_LANGUAGE
): string {
  const name = text(entry?.name);
  const japanese = text(entry?.japanese_name);
  const chosen = toBrandLanguage(language);
  if (chosen === "english") return name;
  if (chosen === "japanese") return japanese || name;
  return japanese ? `${name} (${japanese})` : name;
}