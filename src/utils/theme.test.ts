/**
 * Offline assertions for theme preferences and CSS coverage (`src/utils/theme.ts`,
 * `src/index.css`, `index.html`, `src/App.tsx`).
 *
 *     npm run test:utils        # npx tsx src/utils/theme.test.ts
 */

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_THEME,
  THEME_CHROME_COLORS,
  THEME_OPTIONS,
  THEME_STORAGE_KEY,
  applyTheme,
  isThemeMode,
  readTheme,
  saveTheme,
  toThemeMode,
} from "./theme";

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

// ---------------------------------------------------------------------------
// 1. Pure helpers: THEME_OPTIONS, isThemeMode, toThemeMode, readTheme, saveTheme, applyTheme
// ---------------------------------------------------------------------------

equal("DEFAULT_THEME is dark", DEFAULT_THEME, "dark");
equal("THEME_STORAGE_KEY is fi_theme", THEME_STORAGE_KEY, "fi_theme");
equal(
  "THEME_OPTIONS lists light, dark, oled in order",
  THEME_OPTIONS.map((o) => o.id),
  ["light", "dark", "oled"]
);
equal(
  "THEME_OPTIONS buttonIds match expected ids",
  THEME_OPTIONS.map((o) => o.buttonId),
  ["btn-theme-light", "btn-theme-dark", "btn-theme-oled"]
);

check("isThemeMode accepts light", isThemeMode("light"));
check("isThemeMode accepts dark", isThemeMode("dark"));
check("isThemeMode accepts oled", isThemeMode("oled"));
check("isThemeMode rejects unknown string", !isThemeMode("sepia"));
check("isThemeMode rejects non-string", !isThemeMode(null));

equal("toThemeMode keeps valid values", toThemeMode("oled"), "oled");
equal("toThemeMode falls back to DEFAULT_THEME on invalid", toThemeMode("invalid"), DEFAULT_THEME);
equal("toThemeMode falls back to DEFAULT_THEME on null", toThemeMode(null), DEFAULT_THEME);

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

equal("readTheme returns DEFAULT_THEME when storage is null", readTheme(null), "dark");
equal("readTheme returns DEFAULT_THEME when key missing", readTheme(makeMemoryStorage()), "dark");
equal(
  "readTheme returns stored valid theme",
  readTheme(makeMemoryStorage({ [THEME_STORAGE_KEY]: "light" })),
  "light"
);
equal(
  "readTheme falls back when stored value is invalid",
  readTheme(makeMemoryStorage({ [THEME_STORAGE_KEY]: "neon" })),
  "dark"
);
equal(
  "readTheme falls back when storage throws",
  readTheme({
    getItem: () => {
      throw new Error("denied");
    },
  }),
  "dark"
);

{
  const mem = makeMemoryStorage();
  check("saveTheme returns true on valid storage", saveTheme("oled", mem));
  equal("saveTheme writes under fi_theme", mem.dump()[THEME_STORAGE_KEY], "oled");
}
check("saveTheme returns false when storage is null", !saveTheme("light", null));
check(
  "saveTheme returns false when setItem throws",
  !saveTheme("light", {
    setItem: () => {
      throw new Error("quota");
    },
  })
);

{
  const fakeDoc = { documentElement: { dataset: {} as Record<string, string | undefined> } };
  applyTheme("oled", fakeDoc);
  equal("applyTheme sets dataset.theme", fakeDoc.documentElement.dataset.theme, "oled");
  applyTheme("light", fakeDoc);
  equal("applyTheme updates dataset.theme", fakeDoc.documentElement.dataset.theme, "light");
}

// ---------------------------------------------------------------------------
// 1b. §T176: applyTheme keeps the address-bar colour in step with the theme
// ---------------------------------------------------------------------------
// A manifest can carry exactly ONE `theme_color`, so the colour the installed window's
// chrome actually wears while it is open comes from the `theme-color` meta tag. That tag
// has to follow the in-app toggle, which means `applyTheme` -- the one function every
// theme change goes through -- has to write it. Without this, a reader who switches to
// OLED keeps the dark chrome colour until the next reload.

equal(
  "§T176 three chrome colours, one per theme",
  Object.keys(THEME_CHROME_COLORS).sort(),
  ["dark", "light", "oled"]
);
equal(
  "§T176 the dark chrome colour is #10131a (the header's own surface)",
  THEME_CHROME_COLORS.dark,
  "#10131a"
);
equal("§T176 OLED chrome is true black", THEME_CHROME_COLORS.oled, "#000000");
check(
  "§T176 the three chrome colours are all distinct",
  new Set(Object.values(THEME_CHROME_COLORS)).size === 3
);

{
  const writes: string[] = [];
  let matchedSelector = "";
  const fakeDoc = {
    documentElement: { dataset: {} as Record<string, string | undefined> },
    querySelector: (selector: string) => {
      matchedSelector = selector;
      return { setAttribute: (name: string, value: string) => writes.push(`${name}=${value}`) };
    },
  };
  applyTheme("oled", fakeDoc);
  equal("§T176 applyTheme writes the chrome meta", writes, ["content=#000000"]);
  equal("§T176 applyTheme finds the tag by name", matchedSelector, 'meta[name="theme-color"]');
  applyTheme("light", fakeDoc);
  equal("§T176 a second change overwrites it", writes, ["content=#000000", "content=#fefeff"]);
  equal("§T176 and the dataset still moves", fakeDoc.documentElement.dataset.theme, "light");
}

{
  // A document-shaped object with NO `querySelector` (the old fake, or a server render)
  // must not throw: a missing meta tag is not a theme-change failure.
  const noQuery = { documentElement: { dataset: {} as Record<string, string | undefined> } };
  let threw = false;
  try {
    applyTheme("dark", noQuery);
  } catch {
    threw = true;
  }
  check("§T176 a document without querySelector does not throw", !threw);
  equal("§T176 and the theme still applies", noQuery.documentElement.dataset.theme, "dark");
}

{
  // A document whose `querySelector` finds nothing (no meta tag in the page at all).
  let threw = false;
  const noTag = {
    documentElement: { dataset: {} as Record<string, string | undefined> },
    querySelector: () => null,
  };
  try {
    applyTheme("dark", noTag);
  } catch {
    threw = true;
  }
  check("§T176 a page with no theme-color tag does not throw", !threw);
}

// ---------------------------------------------------------------------------
// 2. CSS coverage: every arbitrary hex class in src/**/*.tsx is overridden in oled & light
// ---------------------------------------------------------------------------

const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = resolve(here, "..");
const repoRoot = resolve(srcRoot, "..");

const walkTsx = (dir: string, out: string[] = []): string[] => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkTsx(full, out);
    else if (entry.name.endsWith(".tsx")) out.push(full);
  }
  return out;
};

const HEX_CLASS_RE =
  /([a-z0-9-]+:)*(bg|border|text|from|to|via|ring|ring-offset|divide|shadow|placeholder)-\[#[0-9a-fA-F]{3,8}\](\/[0-9]+)?/g;

const hexClasses = new Set<string>();
for (const file of walkTsx(srcRoot)) {
  const content = readFileSync(file, "utf8");
  const matches = content.match(HEX_CLASS_RE) ?? [];
  for (const m of matches) hexClasses.add(m);
}

check("found arbitrary hex classes in src/**/*.tsx", hexClasses.size > 0, `${hexClasses.size} classes`);

const indexCss = readFileSync(resolve(srcRoot, "index.css"), "utf8");
const lightMarker = indexCss.indexOf('html[data-theme="light"]');
const oledMarker = indexCss.indexOf('html[data-theme="oled"]');
check("index.css defines oled section", oledMarker >= 0);
check("index.css defines light section", lightMarker >= 0);

const oledSection = oledMarker >= 0 && lightMarker > oledMarker ? indexCss.slice(oledMarker, lightMarker) : "";
const lightSection = lightMarker >= 0 ? indexCss.slice(lightMarker) : "";

const escapeCssClass = (cls: string): string =>
  "." + cls.replace(/[:[\]#/]/g, (ch) => "\\" + ch);

for (const cls of hexClasses) {
  const escaped = escapeCssClass(cls);
  check(`oled CSS overrides ${cls}`, oledSection.includes(escaped), `missing ${escaped} in oled section`);
  check(`light CSS overrides ${cls}`, lightSection.includes(escaped), `missing ${escaped} in light section`);
}

// ---------------------------------------------------------------------------
// 3. App.tsx Options integration & index.html FOUC script
// ---------------------------------------------------------------------------

/**
 * **§T178 re-cut these two pins; it did not delete them.** The Options page is its own module now
 * (`components/OptionsPage.tsx`) so it can be a `React.lazy()` chunk, and the theme radios moved
 * with it — the app still owns the VALUE (`theme` state, `applyTheme`, `saveTheme`), but it no
 * longer renders the control. The property both pins protect is unchanged: **the theme picker is
 * reachable on the Options page, and it is `THEME_OPTIONS`' buttons rather than three hand-written
 * ones** — so the slice follows the markup to the file that draws it.
 *
 * The lazy mount is checked from the other side, in `App.tsx`: the page is loaded and rendered by
 * the `selectedTab === "options"` guard, so a reader still reaches it the same way.
 */
const appTsx = readFileSync(resolve(srcRoot, "App.tsx"), "utf8");
const optionsPageTsx = readFileSync(resolve(srcRoot, "components", "OptionsPage.tsx"), "utf8");
const optionsStart = optionsPageTsx.indexOf('id="options-view"');
const optionsSlice = optionsStart >= 0 ? optionsPageTsx.slice(optionsStart, optionsStart + 3500) : "";

check(
  "OptionsPage.tsx renders #options-appearance inside #options-view",
  optionsSlice.includes('id="options-appearance"')
);
check(
  "OptionsPage.tsx renders THEME_OPTIONS buttons inside #options-appearance",
  optionsSlice.includes("THEME_OPTIONS.map") && optionsSlice.includes("option.buttonId")
);
check(
  "§T178 App.tsx mounts the lazy Options page under its guard",
  /selectedTab === "options" && \([\s\S]{0,400}<OptionsPage/.test(appTsx) &&
    /const OptionsPage = lazy\(/.test(appTsx),
  "the lazy Options page is not mounted by the options guard, so the theme picker is unreachable"
);

const indexHtml = readFileSync(resolve(repoRoot, "index.html"), "utf8");
check("index.html includes early fi_theme script", indexHtml.includes('localStorage.getItem("fi_theme")'));

if (failures.length > 0) {
  console.error(`\ntheme: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((f) => console.error(`  - ${f}`));
  throw new Error(`${failures.length} theme assertion(s) failed`);
}

console.log(`theme: ${checks} checks passed`);
