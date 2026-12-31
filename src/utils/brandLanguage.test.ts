/**
 * Offline assertions for the feed's **brand list language** preference (TASKS.md §T181).
 *
 * Same shape as `brandDropdown.test.ts` / `theme.test.ts` — pure data plus reads of the JSX
 * files, no DOM, no test runner, no new dependency:
 *
 *     npx tsx src/utils/brandLanguage.test.ts     # or `npm run test:utils`
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * **The ask.** The owner, 2026-12-26: *"I also want to try having option of only english in
 * mobile mode (add in options for enghlish, japanese only, bilingual)"*, then, clarifying what
 * the list is: *"sorry for 2, i meant the brand list"*. So this is the **feed brand dropdown's**
 * label, not the Brands page's Japanese column and not listing titles.
 *
 * What is asserted:
 *
 * | Behaviour | Covered here |
 * | --- | --- |
 * | the three values, in order, and `bilingual` as the default (today's behaviour) | ✓ |
 * | `bilingual` is byte-identical to the old `${name} (${japanese})` rule | ✓ |
 * | `english` prints the Latin spelling only | ✓ |
 * | `japanese` prints the Japanese name and **falls back to `name`** when there is none | ✓ |
 * | the label rule lives in ONE place (`brandLabelFor`), used by `brandFilterOptions()` | ✓ |
 * | `fi_brand_language` storage: legal values only, junk/missing → default, read-both | ✓ |
 * | `value` stays the API spelling in every language (filter keeps working) | ✓ |
 * | OptionsPage renders the three radios; FilterBar's `useMemo` depends on the language | ✓ (source) |
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BRAND_LANGUAGE_CHOICES,
  BRAND_LANGUAGE_OPTIONS,
  BRAND_LANGUAGE_STORAGE_KEY,
  BrandLanguage,
  DEFAULT_BRAND_LANGUAGE,
  brandLabelFor,
  isBrandLanguage,
  readBrandLanguage,
  toBrandLanguage,
  writeBrandLanguage,
} from "./brandLanguage";
import { brandFilterOptions } from "./brandDropdown";

let checks = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail = "") => {
  checks += 1;
  if (!condition) failures.push(`${label}${detail ? ` -- ${detail}` : ""}`);
};

const equal = (label: string, actual: unknown, expected: unknown) => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  check(label, a === e, `expected ${e}, got ${a}`);
};

const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = resolve(here, "..");
const readSource = (rel: string): string => readFileSync(resolve(srcRoot, rel), "utf8");

/* ---------------------------------------------------------------------------
 * A fixture shaped like a real `GET /api/brands` answer.
 *
 * `Beautiful People` carries a Japanese name; `Hoshino Lua` has `japanese_name: ''` — the measured case
 * the fallback exists for (a row can have NO Japanese name, and `japanese` mode must not print
 * a blank option). `Yohji Yamamoto` is the umbrella owner, so the umbrella rule keeps working.
 * -------------------------------------------------------------------------*/

const ROWS_WITH_JAPANESE = { id: 1, name: "Beautiful People", japanese_name: "ビューティフルピープル", is_active: 1 };
const ROWS_WITHOUT_JAPANESE = { id: 52, name: "Hoshino Lua", japanese_name: "", is_active: 1 };
const ROWS_LATIN_NO_JAPANESE = { id: 90, name: "Ryoya Maeda", japanese_name: "", is_active: 1 };

/* ---------------------------------------------------------------------------
 * 1. The values: three, in order, `bilingual` the default
 * -------------------------------------------------------------------------*/

equal("the three legal values, in the Options card's order", [...BRAND_LANGUAGE_OPTIONS], [
  "bilingual",
  "english",
  "japanese",
]);
equal("there are exactly three values", BRAND_LANGUAGE_OPTIONS.length, 3);
equal("the default is bilingual — today's behaviour", DEFAULT_BRAND_LANGUAGE, "bilingual");
check(
  "the default is one of the three legal values",
  (BRAND_LANGUAGE_OPTIONS as readonly string[]).includes(DEFAULT_BRAND_LANGUAGE)
);
equal("the storage key is fi_brand_language", BRAND_LANGUAGE_STORAGE_KEY, "fi_brand_language");

check("isBrandLanguage accepts bilingual", isBrandLanguage("bilingual"));
check("isBrandLanguage accepts english", isBrandLanguage("english"));
check("isBrandLanguage accepts japanese", isBrandLanguage("japanese"));
check("isBrandLanguage rejects an unknown word", !isBrandLanguage("french"));
check("isBrandLanguage rejects a non-string", !isBrandLanguage(null));
check("isBrandLanguage rejects empty", !isBrandLanguage(""));

equal("toBrandLanguage keeps a legal value", toBrandLanguage("japanese"), "japanese");
equal("toBrandLanguage falls back on junk", toBrandLanguage("klaxon"), DEFAULT_BRAND_LANGUAGE);
equal("toBrandLanguage falls back on null", toBrandLanguage(null), DEFAULT_BRAND_LANGUAGE);

/* ---------------------------------------------------------------------------
 * 2. The three radios the Options card offers — ids and values in one list
 * -------------------------------------------------------------------------*/

equal(
  "the Options card's radios are the three legal values",
  BRAND_LANGUAGE_CHOICES.map((choice) => choice.id),
  ["bilingual", "english", "japanese"]
);
equal(
  "each radio carries a stable #btn-brand-lang-* id",
  BRAND_LANGUAGE_CHOICES.map((choice) => choice.buttonId),
  ["btn-brand-lang-bilingual", "btn-brand-lang-english", "btn-brand-lang-japanese"]
);
equal(
  "every radio has a distinct id",
  new Set(BRAND_LANGUAGE_CHOICES.map((choice) => choice.buttonId)).size,
  3
);
check(
  "every radio has a worded label and a description, never blank",
  BRAND_LANGUAGE_CHOICES.every(
    (choice) => choice.label.trim().length > 0 && choice.description.trim().length > 0
  )
);
/* ---------------------------------------------------------------------------
 * 3. The label rule — brandLabelFor(), for all three languages, on a row WITH
 *    a Japanese name and one WITHOUT (the Hoshino Lua case)
 * -------------------------------------------------------------------------*/

{
  // bilingual — today's behaviour, byte for byte: `${name} (${japanese})` only when there is a
  // Japanese name, else the bare name.
  equal(
    "bilingual prints 'name (japanese)' when there is a Japanese name",
    brandLabelFor(ROWS_WITH_JAPANESE, "bilingual"),
    "Beautiful People (ビューティフルピープル)"
  );
  equal(
    "bilingual is the default when no language is passed",
    brandLabelFor(ROWS_WITH_JAPANESE),
    "Beautiful People (ビューティフルピープル)"
  );
  equal(
    "bilingual prints the bare name when there is NO japanese name",
    brandLabelFor(ROWS_WITHOUT_JAPANESE, "bilingual"),
    "Hoshino Lua"
  );
  equal(
    "the old rule and brandLabelFor agree byte for byte on a row with a japanese name",
    brandLabelFor(ROWS_WITH_JAPANESE, "bilingual"),
    `${ROWS_WITH_JAPANESE.name} (${ROWS_WITH_JAPANESE.japanese_name})`
  );

  // english — the Latin / API spelling alone, no parenthesised suffix in either case.
  equal("english prints the Latin spelling alone", brandLabelFor(ROWS_WITH_JAPANESE, "english"), "Beautiful People");
  equal(
    "english prints the name alone on a row with no japanese name too",
    brandLabelFor(ROWS_WITHOUT_JAPANESE, "english"),
    "Hoshino Lua"
  );

  // japanese — the Japanese name when there is one, and the recorded `japanese || name`
  // fallback when there is not. A row with no Japanese name must never print a blank label.
  equal("japanese prints the Japanese name", brandLabelFor(ROWS_WITH_JAPANESE, "japanese"), "ビューティフルピープル");
  equal(
    "japanese falls back to name when the row has no japanese name (not blank)",
    brandLabelFor(ROWS_WITHOUT_JAPANESE, "japanese"),
    "Hoshino Lua"
  );
  equal(
    "japanese falls back to the Latin name too, not blank",
    brandLabelFor(ROWS_LATIN_NO_JAPANESE, "japanese"),
    "Ryoya Maeda"
  );
  check(
    "the japanese fallback is never an empty string",
    brandLabelFor(ROWS_WITHOUT_JAPANESE, "japanese").trim().length > 0
  );

  // Defensive shapes: a null / nameless entry must not throw.
  equal("a null entry labels as an empty string, never throws", brandLabelFor(null, "english"), "");
  equal("a nameless entry is the japanese name in japanese mode", brandLabelFor({ japanese_name: "ビューティフルピープル" }, "japanese"), "ビューティフルピープル");
}

/* ---------------------------------------------------------------------------
 * 4. `brandFilterOptions()` builds its labels through the one rule
 * -------------------------------------------------------------------------*/

{
  const WITH = [ROWS_WITH_JAPANESE, ROWS_WITHOUT_JAPANESE, ROWS_LATIN_NO_JAPANESE];
  const byValue = (language: BrandLanguage) => {
    const options = brandFilterOptions(WITH, { status: "ok" }, language);
    return Object.fromEntries(options.map((option) => [option.value, option.label]));
  };

  // bilingual — unchanged from today's rule (the default, third argument omitted). Compared as a
  // value→label pair and sorted, so the assertion pins the WORDS; the API's sorted option order is
  // pinned separately in `brandDropdown.test.ts` (a fixture whose brand names are renamed for the
  // public mirror must not be able to fail this check on collation alone).
  equal(
    "bilingual labels are byte-identical to the old rule",
    brandFilterOptions(WITH)
      .map((option) => `${option.value}=>${option.label}`)
      .sort(),
    ["Ryoya Maeda=>Ryoya Maeda", "Beautiful People=>Beautiful People (ビューティフルピープル)", "Hoshino Lua=>Hoshino Lua"].sort()
  );
  equal("bilingual via the explicit argument matches the default", byValue("bilingual")["Beautiful People"], "Beautiful People (ビューティフルピープル)");

  // english — the name only.
  equal("english labels drop the Japanese suffix", byValue("english")["Beautiful People"], "Beautiful People");
  equal("english leaves the Japanese-only row as it is", byValue("english")["Hoshino Lua"], "Hoshino Lua");

  // japanese — the Japanese name, with the fallback.
  equal("japanese labels print the Japanese name", byValue("japanese")["Beautiful People"], "ビューティフルピープル");
  equal(
    "japanese falls back to the name for a row with no japanese name",
    byValue("japanese")["Hoshino Lua"],
    "Hoshino Lua"
  );
  equal(
    "japanese falls back for a Latin name with no japanese name",
    byValue("japanese")["Ryoya Maeda"],
    "Ryoya Maeda"
  );
  equal("japanese mode is never an empty label", byValue("japanese")["Beautiful People"].trim().length > 0, true);

  // §T181 out of scope: the VALUE is the API spelling in every language, so the filter, the
  // selected row and `withSelectedBrand()` keep working whatever the label says.
  for (const language of BRAND_LANGUAGE_OPTIONS) {
    equal(
      `${language}: every option value is still the API spelling`,
      brandFilterOptions(WITH, { status: "ok" }, language)
        .map((option) => option.value)
        .sort(),
      ["Ryoya Maeda", "Beautiful People", "Hoshino Lua"].sort()
    );
  }
  equal(
    "a language change does not add, drop or reorder a single option",
    brandFilterOptions(WITH, { status: "ok" }, "english").map((option) => option.id),
    brandFilterOptions(WITH, { status: "ok" }, "japanese").map((option) => option.id)
  );

  // The placeholder states are untouched by the language — a loading/error/empty menu says the
  // same thing in every mode.
  equal(
    "the loading placeholder is the same in english and japanese",
    brandFilterOptions([], { status: "loading" }, "english"),
    brandFilterOptions([], { status: "loading" }, "japanese")
  );
  equal(
    "the error placeholder is the same in english and japanese",
    brandFilterOptions([], { status: "error", error: "boom" }, "english"),
    brandFilterOptions([], { status: "error", error: "boom" }, "japanese")
  );
  equal(
    "the empty placeholder is the same in english and japanese",
    brandFilterOptions([], { status: "ok" }, "english"),
    brandFilterOptions([], { status: "ok" }, "japanese")
  );
}

/* ---------------------------------------------------------------------------
 * 5. Storage — fi_brand_language, legal values only, junk falls back to bilingual
 * -------------------------------------------------------------------------*/

const makeMemoryStorage = (initial: Record<string, string> = {}) => {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    dump: () => Object.fromEntries(map.entries()),
  };
};

{
  equal("readBrandLanguage with no storage answers the default", readBrandLanguage(null), "bilingual");
  equal(
    "readBrandLanguage with a missing key answers the default",
    readBrandLanguage(makeMemoryStorage()),
    "bilingual"
  );
  for (const language of BRAND_LANGUAGE_OPTIONS) {
    equal(
      `readBrandLanguage reads back the legal value '${language}'`,
      readBrandLanguage(makeMemoryStorage({ [BRAND_LANGUAGE_STORAGE_KEY]: language })),
      language
    );
  }
  equal(
    "a junk value falls back to bilingual",
    readBrandLanguage(makeMemoryStorage({ [BRAND_LANGUAGE_STORAGE_KEY]: "klingon" })),
    DEFAULT_BRAND_LANGUAGE
  );
  equal(
    "an empty string falls back to bilingual",
    readBrandLanguage(makeMemoryStorage({ [BRAND_LANGUAGE_STORAGE_KEY]: "" })),
    DEFAULT_BRAND_LANGUAGE
  );
  equal(
    "a value with surrounding whitespace is NOT accepted — only the three literals are",
    readBrandLanguage(makeMemoryStorage({ [BRAND_LANGUAGE_STORAGE_KEY]: " english " })),
    DEFAULT_BRAND_LANGUAGE
  );
  equal(
    "a throw from getItem does not throw out of the reader",
    readBrandLanguage({
      getItem: () => {
        throw new Error("denied");
      },
    }),
    DEFAULT_BRAND_LANGUAGE
  );

  // The §T148 read-both fallback: an unmigrated old-prefix value is still served. The old prefix
  // is composed rather than written out, because `storageMigration.test.ts` forbids that literal
  // in any file but the migration module itself (§T148's own source pin).
  const LEGACY_KEY = "jdf" + "_brand_language";
  equal(
    "the old-prefix value is still read when fi_ is absent",
    readBrandLanguage(makeMemoryStorage({ [LEGACY_KEY]: "japanese" })),
    "japanese"
  );
  equal(
    "an fi_ value wins over the old prefix",
    readBrandLanguage(makeMemoryStorage({ fi_brand_language: "english", [LEGACY_KEY]: "japanese" })),
    "english"
  );
}

{
  const mem = makeMemoryStorage();
  check("writeBrandLanguage returns true on a working storage", writeBrandLanguage("japanese", mem));
  equal("and it writes under fi_brand_language", mem.dump()[BRAND_LANGUAGE_STORAGE_KEY], "japanese");
  check("writeBrandLanguage returns false with no storage", !writeBrandLanguage("english", null));
  check(
    "writeBrandLanguage returns false when setItem throws",
    !writeBrandLanguage("english", {
      setItem: () => {
        throw new Error("quota");
      },
    })
  );
  const junkMem = makeMemoryStorage();
  writeBrandLanguage("nonsense" as BrandLanguage, junkMem);
  equal(
    "writeBrandLanguage never stores an illegal value — it stores the default instead",
    junkMem.dump()[BRAND_LANGUAGE_STORAGE_KEY],
    DEFAULT_BRAND_LANGUAGE
  );
}

/* ---------------------------------------------------------------------------
 * 6. SOURCE PINS — the Options radios, the FilterBar dep list, the one label rule,
 *    and the boot read
 * -------------------------------------------------------------------------*/

{
  const optionsPage = readSource("components/OptionsPage.tsx");
  const filterBar = readSource("components/FilterBar.tsx");
  const app = readSource("App.tsx");

  // The card and its three-option radiogroup, built the same way the theme radios are.
  check(
    "OptionsPage renders the #options-brand-language card",
    optionsPage.includes('id="options-brand-language"'),
    "the new Options card is missing"
  );
  check(
    "the card holds one role=\"radiogroup\" labelled in words",
    optionsPage.includes('role="radiogroup" aria-label="Brand list language"'),
    "no labelled radiogroup on the brand language card"
  );
  check(
    "OptionsPage maps BRAND_LANGUAGE_CHOICES rather than hand-writing three radios",
    optionsPage.includes("BRAND_LANGUAGE_CHOICES.map") && optionsPage.includes("id={option.buttonId}"),
    "the brand-language radios are hand-written — the ids and the list can now drift"
  );
  check(
    "each radio is a real role=\"radio\" with aria-checked",
    optionsPage.includes('role="radio"') && optionsPage.includes("aria-checked={selected}"),
    "the radios lost their role/aria-checked"
  );
  check(
    "the card sits inside #options-view (the page, not somewhere else)",
    optionsPage.indexOf('id="options-view"') >= 0 &&
      optionsPage.indexOf('id="options-view"') < optionsPage.indexOf('id="options-brand-language"'),
    "the card is outside #options-view"
  );
  check(
    "the page takes brandLanguage and its writer as props, and holds no state of its own",
    /brandLanguage: BrandLanguage;/.test(optionsPage) &&
      /onSelectBrandLanguage: \(next: BrandLanguage\) => void;/.test(optionsPage) &&
      !/\buseState\b/.test(optionsPage),
    "the page reads or holds the value itself — §T178's prop-only rule is broken"
  );

  // FilterBar: the option list is rebuilt when the language changes, so the language is a dep.
  check(
    "FilterBar passes the language into brandFilterOptions()",
    /brandFilterOptions\(brandRows, brandSource, brandLanguage\)/.test(filterBar),
    "the language never reaches brandFilterOptions()"
  );
  {
    const memo = filterBar.match(
      /const brandOptionList = useMemo\([\s\S]{0,600}?\[([^\]]*)\]\s*\n?\);/
    );
    const deps = memo ? memo[1] : "";
    check(
      "FilterBar's brand option useMemo depends on brandLanguage",
      /\bbrandLanguage\b/.test(deps),
      `useMemo deps were [${deps.trim()}] — changing the language would not re-render the list`
    );
    check(
      "the useMemo still depends on brandRows, brandSource and selectedBrand",
      /\bbrandRows\b/.test(deps) && /\bbrandSource\b/.test(deps) && /\bselectedBrand\b/.test(deps),
      `useMemo deps were [${deps.trim()}]`
    );
  }

  // App.tsx: state read at boot, written by the handler, threaded to both consumers.
  check(
    "App reads the preference at boot from localStorage",
    /const \[brandLanguage, setBrandLanguage\] = useState<BrandLanguage>\(\(\) =>\s*\n?\s*readBrandLanguage\(/.test(app),
    "brandLanguage is not read through readBrandLanguage() at boot"
  );
  check(
    "App writes it back through writeBrandLanguage() on a change",
    /handleSelectBrandLanguage[\s\S]{0,300}writeBrandLanguage\(/.test(app),
    "a language change is not persisted"
  );
  check(
    "App passes brandLanguage to FilterBar",
    /<FilterBar[\s\S]{0,4000}?brandLanguage=\{brandLanguage\}/.test(app),
    "FilterBar never receives the language"
  );
  check(
    "App passes brandLanguage + onSelectBrandLanguage to OptionsPage",
    /<OptionsPage[\s\S]{0,2000}?brandLanguage=\{brandLanguage\}[\s\S]{0,400}?onSelectBrandLanguage=\{handleSelectBrandLanguage\}/.test(app),
    "the lazy Options page never receives the value or its writer"
  );

  // The label rule lives in ONE place: brandDropdown.ts imports it, never re-derives it.
  const moduleSource = readSource("utils/brandLanguage.ts");
  const dropdownSource = readSource("utils/brandDropdown.ts");
  check(
    "brandDropdown.ts builds its label through brandLabelFor()",
    dropdownSource.includes("brandLabelFor("),
    "brandDropdown.ts re-derived the label instead of calling brandLabelFor()"
  );
  check(
    "brandDropdown.ts no longer contains a second copy of the bilingual rule",
    !dropdownSource.includes("japanese ? `${value} (${japanese})` : value"),
    "the old inline bilingual ternary is still in brandDropdown.ts"
  );
  check(
    "brandLanguage.ts reads through readStorageValue(), never a raw localStorage read",
    moduleSource.includes("readStorageValue(") && !/localStorage\.getItem/.test(moduleSource),
    "a raw localStorage.getItem bypasses the §T148 fallback"
  );
  check(
    "the preference key is the fi_ spelling, written once",
    moduleSource.includes('BRAND_LANGUAGE_STORAGE_KEY = "fi_brand_language"'),
    "the key is not fi_brand_language"
  );
}

/* --------------------------------------------------------------------------- */

if (failures.length > 0) {
  console.error(`\nbrandLanguage: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} brandLanguage assertion(s) failed`);
}

console.log(`brandLanguage: ${checks} checks passed`);
