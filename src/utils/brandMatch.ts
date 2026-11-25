/**
 * One brand, however the stores spell it — the feed's **read-path** brand identity
 * (TASKS.md §T70).
 *
 * The reported problem (2026-11-17): *"vector park, kindal, bazzstore are not displaying items
 * when i click into them"*, then *"comme des garcon is very common, but nothing shown in
 * anything … a bunch of other brands with problems like this"*.
 *
 * The cause is one line in `App.tsx`:
 *
 * ```ts
 * if (selectedBrand !== "all" && item.brandName !== selectedBrand) return false;
 * ```
 *
 * An **exact** string compare, against a picker built from `src/data/catalog.ts`. The pill's
 * number, however, comes from the server (`_brand_clause()` → `brand_name LIKE '%<brand>%'`),
 * which does *not* care about case or spacing. So a row filed under a store's own spelling is
 * counted by the pill and then filtered out of the grid: **the brand predicate, not the pager**.
 * Measured on the live DB, 2026-11-17:
 *
 * | | |
 * | --- | --- |
 * | distinct `brand_name` values in `listings` | **117** |
 * | spellings the catalogue carries | **50** |
 * | spellings that are not a catalogue spelling | **67** (5,883 rows) |
 *
 * Comme des Garçons alone is filed under five spellings — `Comme des Garçons` 3,911 ·
 * `コムデギャルソン` 843 · `commedesgarcons` 334 · `commedesgarons` 3 · `commedes` 1 — and only
 * the first is reachable through the picker.
 *
 * This is §T52's twin. §T52 fixed how new rows are **stored** (`brand_name_for_row()` files the
 * catalogue spelling); nothing fixed how existing rows are **matched** when read, and the 5,883
 * rows were never rewritten (that backfill is a separate card).
 *
 * **The scheme is reused, not invented.** The normalisation is the one already shared by the
 * other two layers:
 *
 * - `python_app/scrapers/base.py` → `normalize_match_text()`: NFKC, lower-case, drop everything
 *   that is not `[0-9a-zぁ-ヿ一-鿿]`;
 * - `src/utils/brandPicker.ts` → `folded`: the lower-cased catalogue spelling the notifier's
 *   picker compares on;
 * - `python_app/database.py` → `_brand_clause()`: the `LIKE` the pill's number is counted with.
 *
 * Two behaviours of that scheme are load-bearing and therefore kept: spaces, punctuation
 * (a dotted initial, `A.B. Homme`), full-width/half-width and case are **not** part of a brand's identity, and a
 * Japanese spelling is a first-class spelling (the catalogue's own `japaneseName`).
 *
 * What is deliberately **not** here: fuzzy matching. `commedesgarons` (one `r` missing, 1 row)
 * is *not* turned into Comme des Garçons by edit distance — §T52's rule is resolve-or-say-so,
 * and a guess is how a row ends up under a brand that is not its own. It gets its own visible
 * group instead (see {@link resolveBrand}).
 */

const text = (value: unknown): string => (value === null || value === undefined ? '' : String(value));

/**
 * The parts of a catalogue row this module reads.
 *
 * Structurally what `src/data/catalog.ts`'s `BrandEntry` already is, so the feed passes
 * `MASTER_CATALOG` straight in — and so does the notifier's `BrandCatalogueRow` (which carries
 * `name`/`japanese_name`) once it is mapped by the caller. No catalogue is imported here: the
 * caller decides which list is authoritative, which is the same shape §T52 used on the backend.
 */
export interface BrandIdentifiable {
  name?: string | null;
  japaneseName?: string | null;
  /** Extra comma-separated spellings, as `src/data/catalog.ts` stores them. */
  aliases?: string | null;
}

/**
 * §T52's `UNRESOLVED_BRAND`, mirrored on the read path.
 *
 * The write side files a row it cannot name under this label so it is still listed and still
 * counted. The read side cannot rewrite a stored value (the backfill is a separate card), so it
 * uses the same label as a **display/group bucket**: a row whose `brand_name` maps to no
 * catalogue brand keeps its own spelling as its group, and an *empty* one becomes this.
 * Deliberately not a second concept with a second spelling.
 */
export const UNRESOLVED_BRAND = 'Unresolved';

/**
 * Everything that is **not** part of a brand's identity: whitespace, punctuation, symbols —
 * spaces in a three-word name, the dots in a dotted initial, the hyphen in a hyphenated one,
 * the full-width brackets in an umbrella's `(Multi)` line.
 *
 * The character classes are `base.py`'s `_NON_MATCH_CHARS` (`[^0-9a-z\u3040-\u30ff\u4e00-\u9fff]+`)
 * written in a JS regex: hiragana, katakana, kanji and ASCII digits/small letters survive.
 */
const NON_BRAND_CHARS = /[^0-9a-z\u3040-\u30fa\u30fc-\u30ff\u4e00-\u9fff]+/g;

/**
 * Anything that opens a parenthetical suffix: `(` `（` and the CJK bracket forms `〔〕【】`.
 * `base.py`'s `_PARENTHETICAL` is `[\(（][^\)）]*[\)）]`; widening the opener to the two CJK
 * bracket pairs is the only deviation, and it only ever removes a *suffix* (`（Multi）`), which a
 * brand name never needs to keep to be recognised.
 */
const PARENTHETICAL = /[(\uFF08\u3014\u3010][^)\uFF09\u3015\u3011]*[)\uFF09\u3015\u3011]/g;

/**
 * Every code point that ends a parenthetical, as a lookahead — `)` `）` `〕` `】`.
 *
 * Used to *shorten* a trailing parenthetical whose opener was matched but whose closer was not
 * (see `stripParenthetical()`), so the pattern has to name the closers without being able to
 * eat one. Written as escaped code points, never as literal CJK glyphs: `】` and `’` share their
 * last UTF-8 byte, so pasting one into a source file and later editing it around a `\u` escape is
 * how a regex quietly loses a character. Code-point escapes have no such tail.
 */
const PARENTHETICAL_CLOSER = /(?=[)\uFF09\u3015\u3011])/;

/**
 * A spelling that is bare kana / kanji — Japanese, no Latin letters, no digits.
 * Mirrors `base.py`'s `_has_japanese()`: such a spelling is Japanese by nature, so the rules
 * below that protect Latin spellings from over-matching do not apply to it.
 */
const isJapaneseOnly = (value: string): boolean => /^[\u3040-\u30ff\u4e00-\u9fff]+$/.test(value);

/**
 * The comparison form of a brand spelling — the frontend's half of
 * `base.normalize_match_text()`.
 *
 * `NFKC` first (so `ＬＯＷＥＲ` and `①`-style width variants fold), then lower-case, then every
 * non-brand character dropped. `'Comme des Garçons (Multi)'` → `'commedesgarconsmulti'`,
 * `'commedesgarcons'` → `'commedesgarcons'`, `'コムデギャルソン'` → `'コムデギャルソン'`.
 *
 * Note the catalogue's **parenthetical suffix is kept**: `(Multi)` / `(All Lines)` are labels of
 * a *line*, and `base.py` offers the stripped form as an additional alias rather than replacing
 * the name. This module does the same — see {@link brandSpellings}.
 */
export const foldBrandName = (value: unknown): string =>
  // `toLowerCase()`, not `toLocaleLowerCase()`: the identity of a brand must not depend on the
  // viewer's locale. (It also means a Turkish viewer's `I` folds to `i`, matching the server.)
  text(value)
    .normalize('NFKC')
    .toLowerCase()
    .replace(NON_BRAND_CHARS, '');

/**
 * The spelling with any parenthetical suffix removed — `'Comme des Garçons (Multi)'` →
 * `'Comme des Garçons'`. `''` when the whole value is parenthetical.
 *
 * A suffix whose opener has no closer (`'Brand (Multi'`) is cut at the opener instead of being
 * kept: the fold would otherwise carry a stray `Multi` into the comparison and match nothing.
 */
const stripParenthetical = (value: string): string => {
  let out = value.replace(PARENTHETICAL, ' ');
  const opened = out.search(/[(\uFF08\u3014\u3010]/);
  if (opened !== -1) out = out.slice(0, opened);
  return out.trim();
};

/** `'a, b、c'` → the three trimmed spellings, blanks dropped. Mirrors `base.py`'s `re.split('[,\u3001]')`. */
const splitAliases = (aliases: unknown): string[] =>
  text(aliases)
    .split(/[,\u3001]/)
    .map((part) => part.trim())
    .filter(Boolean);

/**
 * Every spelling one catalogue row answers to, folded — `base.brand_aliases()`'s list, derived
 * the same way:
 *
 * 1. the name, and the name without a parenthetical suffix (nobody writes `(Multi)`);
 * 2. the Japanese name, and that without one likewise;
 * 3. each comma-separated `aliases` entry — the catalogue's documented spellings, which is how
 *    `johnlawrencesullivan` and `commedesgarcons` are declared rather than guessed;
 * 4. a three-or-more-word **Latin** name's first two words (`base.py` does this because
 *    marketplace titles drop the line: `Yohji Yamamoto` for `Yohji Yamamoto POUR HOMME`);
 *
 * and **not** `keyword`: a keyword is a store search term, which §T52 measured is sometimes a
 * category (`ベルト`) rather than a brand. `src/data/catalog.ts` has no separate keyword field on
 * `BrandIdentifiable` for exactly that reason.
 *
 * Two details are not cosmetic — both were caught by running the real `base.py` matcher against
 * this one instead of eyeballing them:
 *
 * - the stripped form is added **only when it differs**. `(Multi)` sits after a space, so
 *   `'Comme des Garçons (Multi)'` strips to the name itself; adding it again is harmless, but
 *   a *Japanese* name of the shape `「カナ / Latin Name」` strips to `「カナ」`, and a
 *   **short** Latin fragment would then answer to an umbrella's kana... which is exactly the
 *   over-match that made a glued umbrella spelling resolve to the umbrella by accident;
 * - the two-word short form is Latin-only, mirroring `base.brand_aliases()`'s
 *   `if keyword and not _has_japanese(keyword)` guard: a `「カナ / Latin Name」` spelling must
 *   never contribute a bare `「カナ」` that belongs to no line.
 */
export const brandSpellings = (brand: BrandIdentifiable): string[] => {
  const candidates: string[] = [];
  [brand.name, brand.japaneseName].forEach((value) => {
    const raw = text(value).trim();
    if (!raw) return;
    candidates.push(raw);
    const stripped = stripParenthetical(raw);
    if (stripped && stripped !== raw) candidates.push(stripped);
  });
  candidates.push(...splitAliases(brand.aliases));
  // 4. A three-or-more-word name's first two words -- but only for a name that is **entirely
  //    Latin**. A `「カナ / Latin Name」` string is four "words" and not Japanese-only, so the
  //    old rule produced one Latin word as a spelling, which then matched nothing sensible and
  //    made unrelated text resolve to that line. Requiring every word to be Latin keeps the
  //    rule to what `base.py` uses it for (an umbrella's first two words).
  const name = text(brand.name).trim();
  const words = name.split(/\s+/).filter(Boolean);
  const allLatin = words.length >= 3 && words.every((word) => /^[a-z0-9.&'-]+$/i.test(word));
  if (allLatin) candidates.push(words.slice(0, 2).join(' '));

  const spellings: string[] = [];
  candidates.forEach((candidate) => {
    const folded = foldBrandName(candidate);
    if (folded && !spellings.includes(folded)) spellings.push(folded);
  });
  return spellings;
};

/**
 * Catalogue brand name → its row, the lookup the predicate resolves a picker value through.
 *
 * Keyed by the **catalogue's own spelling** (what the `<select>` submits and what §T52 files a
 * row under), holding the row itself so a caller can read its `japaneseName` for a chip. The
 * spelling table that actually decides identity is {@link brandSpellings}; this is the index
 * from a selected value to the row it names, built once per render instead of once per row.
 */
export function catalogueBrandRecord<T extends BrandIdentifiable>(
  catalogue: readonly T[] | null | undefined
): Record<string, T> {
  const record: Record<string, T> = {};
  (Array.isArray(catalogue) ? catalogue : []).forEach((entry) => {
    const name = text(entry?.name).trim();
    if (!name) return;
    record[name] = entry;
  });
  return record;
}

/** Which catalogue rows a stored brand spelling could be: 0, 1, or several (a tie). */
const candidatesFor = <T extends BrandIdentifiable>(
  stored: unknown,
  catalogue: readonly T[] | null | undefined
): T[] => {
  const wanted = foldBrandName(stored);
  const rows = (Array.isArray(catalogue) ? catalogue : []).filter(
    (entry) => text(entry?.name).trim()
  );
  if (!wanted) return [];

  // 1. The catalogue's **declared** spellings first: its `name`, its `japaneseName`, and every
  //    `aliases` entry. Those are statements about identity, so they win outright — and two
  //    *different* rows carrying the same declared spelling is a tie, not a first-wins pick.
  const declared = rows.filter((entry) => {
    const name = foldBrandName(entry.name);
    const japanese = text(entry.japaneseName).trim() ? foldBrandName(entry.japaneseName) : '';
    const aliases = splitAliases(entry.aliases).map(foldBrandName);
    return wanted === name || wanted === japanese || aliases.includes(wanted);
  });
  if (declared.length > 0) return declared;

  // 2. The derivable spellings `brand_aliases()` adds — a parenthetical suffix dropped, a
  //    three-word name's first two words. Weaker evidence, so only consulted when no catalogue
  //    row declares the spelling. Two rows *deriving* the same spelling is still a tie:
  //    `yohjiyamamoto` is the first two words of `Yohji Yamamoto POUR HOMME` and the whole of
  //    `Yohji Yamamoto (All Lines)`, and picking one of them would file the other line's rows
  //    under the wrong label.
  return rows.filter((entry) => brandSpellings(entry).includes(wanted));
};

/**
 * The catalogue brand a stored `brand_name` belongs to — or the stored spelling back (acceptance
 * d: an unmappable row keeps its *own* visible group; it is never dropped and never merged).
 *
 * The one place a stored spelling becomes a brand. Used by the feed's brand predicate and by the
 * brand round-robin's bucketing, so the two cannot disagree about what "one brand" means — the
 * same consolidation §T47 performed on the backend matcher.
 *
 * Resolution order, most specific first:
 *
 * 1. **a catalogue row answers to this spelling exactly (folded)** — every measured spelling:
 *    `commedesgarcons`, `コムデギャルソン`, `johnlawrencesullivan`, `yohjiyamamoto`. If two rows
 *    answer, it is a tie, and a tie resolves to nothing;
 * 2. else the stored spelling is returned unchanged (`commedesgarons`, `Discontinued Label`);
 * 3. a blank spelling is {@link UNRESOLVED_BRAND} — the same bucket §T52's write path uses for a
 *    row nothing can name, so the UI has one word for "no brand", not two.
 */
export const resolveBrand = <T extends BrandIdentifiable>(
  stored: unknown,
  catalogue: readonly T[] | null | undefined
): string => {
  const label = text(stored).trim();
  if (!label) return UNRESOLVED_BRAND;
  const candidates = candidatesFor(label, catalogue);
  return candidates.length === 1 ? text(candidates[0].name).trim() : label;
};

/** `true` for the §T52 bucket, in any case a store or the server may have written it. */
export function isUnresolvedBrand(stored: unknown): boolean {
  const folded = foldBrandName(stored);
  return !folded || folded === foldBrandName(UNRESOLVED_BRAND);
}

/**
 * The feed's brand predicate: *does this row belong in the view `selected` asks for?*
 *
 * This is the replacement for `item.brandName !== selectedBrand`. Both sides are taken to their
 * catalogue brand first, so:
 *
 * - `(stored 'commedesgarcons', selected 'Comme des Garçons (Multi)')` → the same brand → **true**;
 * - `(stored 'A Three Word Name', selected 'athreewordname')` → **true** — true whichever
 *   side is "stored", because the two are interchangeable;
 * - `(stored 'Discontinued Label', selected 'Comme des Garçons (Multi)')` → its own label vs a real
 *   brand → **false** (a brand constraint really does exclude it — the Unresolved bucket is how it
 *   is reached on its own);
 * - `(stored 'Discontinued Label', selected 'all')` → **true**: an unfiltered view keeps every
 *   row, which is acceptance (d)'s "unmappable brands stay visible";
 * - `(stored 'Discontinued Label', selected 'Unresolved')` → **true**, so the rows nothing could
 *   name can be looked at on their own rather than merely co-existing with the rest.
 *
 * The catalogue is the **only** input besides the two strings: there is deliberately no
 * pre-built index parameter. Two sources of truth for "which catalogue brand is this" is how a
 * predicate starts disagreeing with the grouping that consumes it, and the catalogue is 50 rows
 * -- walked per row, which is what §T23's round-robin already does.
 */
// Declared as a `function` (not a `const` arrow) so `matchesBrand` can call `brandLabel`, which
// is declared below it: a `const` arrow is in its temporal dead zone until its own line executes,
// and that trap made every brand selection match nothing at import time.
export function matchesBrand<T extends BrandIdentifiable>(
  stored: unknown,
  selected: unknown,
  catalogue: readonly T[] | null | undefined
): boolean {
  const wanted = text(selected).trim();
  // "All Designer Brands" is no constraint at all -- acceptance (d): every row stays visible,
  // including the ones no catalogue brand claims.
  if (!wanted || wanted.toLowerCase() === 'all') return true;
  // The read-side twin of §T52's Unresolved bucket: selectable on its own.
  if (isUnresolvedBrand(wanted)) return isUnresolvedBrand(stored);
  // A spelling copies across on its own: `johnlawrencesullivan` selected, `John Lawrence
  // Sullivan` stored (or the reverse) is the *same* string once folded, so it never needs the
  // catalogue to answer. This is the reported case (acceptance c).
  if (foldBrandName(stored) === foldBrandName(wanted)) return true;
  // Otherwise both sides go through the one resolver, so `commedesgarcons`, `コムデギャルソン`
  // and `Comme des Garçons (Multi)` land on the same catalogue label.
  return brandLabel(stored, catalogue) === brandLabel(wanted, catalogue) &&
    resolveBrand(wanted, catalogue) === brandLabel(wanted, catalogue);
}

/**
 * What a row's brand is *called* in the UI (a group heading, a chip).
 *
 * The catalogue's spelling when the row maps, the row's own spelling when it does not, and
 * {@link UNRESOLVED_BRAND} for a blank — never a store's slug on a row we can name.
 */
export function brandLabel<T extends BrandIdentifiable>(
  stored: unknown,
  catalogue: readonly T[] | null | undefined
): string {
  return isUnresolvedBrand(stored) ? UNRESOLVED_BRAND : resolveBrand(stored, catalogue);
}

/* ---------------------------------------------------------------------------
 * Brand umbrellas (§T70, user decision 2026-11-18)
 * ------------------------------------------------------------------------- */

/** The shape of `src/data/catalog.ts`'s `BRAND_UMBRELLAS`, restated so this module stays pure. */
export interface Umbrella {
  umbrella: string;
  members: string[];
}

/**
 * Which umbrella a catalogue brand belongs to, folded — `'Yohji Yamamoto POUR HOMME'` →
 * `'yohji yamamoto (all lines)'`. A brand in no umbrella maps to itself, so a caller can use
 * this unconditionally.
 *
 * Built from **catalogue names**, not from spellings: the umbrellas are a statement about the
 * catalogue, and a stored spelling reaches them through {@link resolveBrand} first. That
 * ordering is what keeps one rule ("a row is its catalogue brand, or itself") instead of two.
 */
export function umbrellaFor<T extends BrandIdentifiable>(
  brand: unknown,
  umbrellas: readonly Umbrella[] | null | undefined
): string {
  const label = text(brand).trim();
  if (!label) return UNRESOLVED_BRAND;
  const folded = foldBrandName(label);
  for (const entry of Array.isArray(umbrellas) ? umbrellas : []) {
    const owner = text(entry?.umbrella).trim();
    if (!owner) continue;
    if (entry.members?.some((member) => foldBrandName(member) === folded) || foldBrandName(owner) === folded) {
      return owner;
    }
  }
  return label;
}

/**
 * The umbrella a **stored** `brand_name` is displayed under: spelling → catalogue brand →
 * umbrella. `'commedesgarcons'`, `'コムデギャルソン'` and `'Comme des Garçons (Multi)'` all give
 * `'Comme des Garçons (Multi)'`; `'Yohji Yamamoto POUR HOMME'` gives
 * `'Yohji Yamamoto (All Lines)'`; a spelling nothing claims keeps its own label (acceptance d).
 */
export function umbrellaLabel<T extends BrandIdentifiable>(
  stored: unknown,
  catalogue: readonly T[] | null | undefined,
  umbrellas: readonly Umbrella[] | null | undefined
): string {
  // A spelling that is a **tie** between two rows of the SAME house has a perfectly good
  // umbrella answer. Resolving that in one place (`housesForSpelling`) keeps the spelling rule
  // strict — §T52's "a tie is not an answer" — while making the row reachable, which is the
  // whole point of the umbrella.
  const house = housesForSpelling(stored, catalogue, umbrellas);
  if (house) return house;
  return umbrellaFor(brandLabel(stored, catalogue), umbrellas);
}

/**
 * The one house a **stored spelling** names, when that spelling is shared by several catalogue
 * rows that all belong to it; `''` otherwise.
 *
 * This is the tie-breaking rule the umbrella exists for, factored out so it can be asserted on
 * its own: a spelling two rows of one house both spell (`yohjiyamamoto` for an all-lines row and
 * a single-line row) is a tie at the spelling level and no tie at all once the *house* is the
 * unit. A spelling two **different** houses share returns `''` — picking one would file the
 * other house's rows under it, which is the defect the umbrella removes.
 */
export function housesForSpelling<T extends BrandIdentifiable>(
  stored: unknown,
  catalogue: readonly T[] | null | undefined,
  umbrellas: readonly Umbrella[] | null | undefined
): string {
  const spelled = text(stored).trim();
  const folded = foldBrandName(spelled);
  if (!folded || isUnresolvedBrand(spelled)) return '';
  const tied = (Array.isArray(catalogue) ? catalogue : []).filter((row) =>
    brandSpellings(row).includes(folded)
  );
  if (tied.length < 2) return '';
  const houses = new Set(tied.map((row) => umbrellaFor(text(row.name).trim(), umbrellas)));
  // One house, one answer; more than one stays unresolved.
  return houses.size === 1 ? Array.from(houses)[0] : '';
}

/**
 * The umbrella the **picker's selection** is, or `''` when the selection is not a catalogue brand
 * (an unknown free-text value, or a tie). `''` means "no umbrella can answer for this", and
 * {@link matchesBrandInUmbrella} then falls back to plain spelling equality — which is how a
 * selection can never accidentally claim a whole house.
 */
export function selectedUmbrella<T extends BrandIdentifiable>(
  selected: unknown,
  catalogue: readonly T[] | null | undefined,
  umbrellas: readonly Umbrella[] | null | undefined
): string {
  const wanted = text(selected).trim();
  if (!wanted || isUnresolvedBrand(wanted)) return '';
  const brand = resolveBrand(wanted, catalogue);
  // Only a selection that *is* a catalogue brand has an umbrella; an unknown label does not.
  if (brand === wanted && !(Array.isArray(catalogue) ? catalogue : []).some((row) => text(row?.name).trim() === wanted)) {
    return '';
  }
  return umbrellaFor(brand, umbrellas);
}

/**
 * The full brand predicate the feed uses: spelling-insensitive **and** umbrella-aware.
 *
 * `matchesBrand` answers "is this the same brand?"; this answers "is this the same *house*?",
 * which is the question a picker built from umbrellas actually asks. With no umbrellas passed it
 * degrades exactly to {@link matchesBrand}, so a caller that does not care cannot get a different
 * answer by forgetting the argument.
 *
 * - `(stored 'Yohji Yamamoto POUR HOMME', selected 'Yohji Yamamoto (All Lines)')` → **true**
 * - `(stored 'commedesgarcons', selected 'Comme des Garçons (Multi)')` → **true**
 * - `(stored 'Unresolved'/blank, selected 'all')` → **true**, an unfiltered view keeps every row
 * - `(stored 'Unresolved'/blank, selected 'Unresolved')` → **true**, selectable on its own
 * - `(stored <anything>, selected 'Some Typo')` → spelling equality only, never a whole house
 */
export function matchesBrandInUmbrella<T extends BrandIdentifiable>(
  stored: unknown,
  selected: unknown,
  catalogue: readonly T[] | null | undefined,
  umbrellas: readonly Umbrella[] | null | undefined
): boolean {
  const wanted = text(selected).trim();
  if (!wanted || wanted.toLowerCase() === 'all') return true;
  if (isUnresolvedBrand(wanted)) return isUnresolvedBrand(stored);
  if (matchesBrand(stored, wanted, catalogue)) return true;
  const target = selectedUmbrella(wanted, catalogue, umbrellas);
  if (!target) return false;
  return umbrellaLabel(stored, catalogue, umbrellas) === target;
}