/**
 * Offline assertions for **where the currency target is set** (TASKS.md §T113).
 *
 * Same shape as `navigation.test.ts` / `toolbarLayout.test.ts` — pure data plus a read of the
 * two JSX files, no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/currencySetting.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * The defect: `currencyTarget` — the one setting behind the `JPY -> target` pair — had **two**
 * controls. `FilterBar.tsx` rendered `<select id="select-currency-target">` beside the view
 * toggle, and `App.tsx`'s Options view rendered `<select id="select-options-currency-target">`
 * in a second "Currency" card. Two controls for one value is a drift bug wearing a
 * convenience's clothes: whichever one the user last touched, the other one is a lie.
 *
 * So this file pins the three things that make "one control" true rather than merely intended:
 *
 * 1. **the setting is never the base.** `TARGET_CURRENCY_OPTIONS` excludes JPY, and a stored
 *    `JPY` target can never survive a read. Without that, the surviving control could sit on a
 *    value that makes the `JPY <-> target` toggle a no-op — the two would *look* consistent and
 *    behave differently, which is the exact failure mode this card exists to remove;
 * 2. **one writer.** `App.tsx` has exactly one `saveTargetCurrency(...)` call site and exactly
 *    one `setCurrencyTarget(...)` writer, and the menu's `<select>` is wired to the same
 *    `onSelectCurrencyTarget` handler the toolbar used to get. No second setter, no second
 *    localStorage key;
 * 3. **the control lives in the MENU and not in `DESTINATIONS`.** The owner was explicit —
 *    *"move the currency drop down menu directly to the menu (not a new page in the menu)"* —
 *    so the pin is that the select is inside `AppMenu` and that the destination list gained no
 *    row. `navigation.test.ts` already pins that list and its order; this file must not need
 *    to touch it, and the card's acceptance criterion is that its diff stays empty.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CURRENCY_LABELS,
  CURRENCY_OPTIONS,
  CURRENCY_SYMBOLS,
  DEFAULT_TARGET_CURRENCY,
  TARGET_CURRENCY_OPTIONS,
  currencyCycle,
  isTargetCurrency,
  nextCurrencyInCycle,
  readTargetCurrency,
  saveTargetCurrency,
  // §T156: the mobile-chrome list / label / value helpers.
  CURRENCY_SELECT_LABEL,
  CURRENCY_TARGET_LABEL,
  currencySelectLabel,
  currencySelectOptions,
  currencySelectValue,
} from "./currencyPairs";
import { DESTINATIONS } from "./navigation";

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

/** A localStorage stand-in: the same interface `exchangeRate.test.ts` stubs. */
const withStorage = (body: (store: Record<string, string>) => void) => {
  const g = globalThis as unknown as { localStorage?: unknown };
  const had = Object.prototype.hasOwnProperty.call(g, "localStorage");
  const previous = g.localStorage;
  const store: Record<string, string> = {};
  g.localStorage = {
    getItem: (key: string) => (key in store ? store[key] : null),
    setItem: (key: string, value: string) => {
      store[key] = String(value);
    },
    removeItem: (key: string) => {
      delete store[key];
    },
    clear: () => {
      for (const key of Object.keys(store)) delete store[key];
    },
  } as unknown;
  try {
    body(store);
  } finally {
    if (had) g.localStorage = previous;
    else delete g.localStorage;
  }
};

// ---------------------------------------------------------------------------
// 1. The setting is a TARGET, never the base — the invariant one control needs
// ---------------------------------------------------------------------------

/**
 * JPY is what prices are *stored* in (§T53). "Convert JPY into JPY" is not a setting, it is
 * "do not convert" — and it is a state the deleted toolbar `<select>` could reach, because it
 * offered `CURRENCY_OPTIONS` unfiltered. Reaching it made `#btn-toggle-currency` inert
 * (`currencyCycle('JPY')` is the one-element cycle `['JPY']`) while the select still showed a
 * value: the two controls **disagreed**, silently. The surviving control offers targets only,
 * so that state is unreachable by construction, and a value already stored by the old select
 * is normalised away on read rather than rendered as a blank `<select>`.
 */
equal(
  "T113 the target list is the options minus the base",
  TARGET_CURRENCY_OPTIONS,
  CURRENCY_OPTIONS.filter((code) => code !== "JPY")
);
equal(
  "T113 the target list is the seven convertible currencies",
  TARGET_CURRENCY_OPTIONS,
  ["HKD", "USD", "EUR", "GBP", "CNY", "KRW", "TWD"]
);
check("T113 JPY is not a target", !isTargetCurrency("JPY"));
equal(
  "T113 every offered target is a target",
  TARGET_CURRENCY_OPTIONS.filter((code) => !isTargetCurrency(code)),
  []
);
equal(
  "T113 every offered target has a symbol and a label",
  TARGET_CURRENCY_OPTIONS.filter((code) => !CURRENCY_SYMBOLS[code] || !CURRENCY_LABELS[code]),
  []
);
check("T113 an unknown value is not a target", !isTargetCurrency("XXX"));
check("T113 a non-string is not a target", !isTargetCurrency(null));
check(
  "T113 the default target is one of the offered ones",
  isTargetCurrency(DEFAULT_TARGET_CURRENCY),
  DEFAULT_TARGET_CURRENCY
);

withStorage((store) => {
  store["fi_fx_target_v2"] = "JPY";
  equal("T113 a stored JPY target normalises to the default on read", readTargetCurrency(), "HKD");
  equal(
    "... and the unreadable value is replaced, so a reload does not re-read it",
    store["fi_fx_target_v2"],
    "HKD"
  );
});
withStorage((store) => {
  saveTargetCurrency("JPY");
  equal("T113 saving the base as a target writes nothing", store["fi_fx_target_v2"], undefined);
  equal("... so the read still reports the default", readTargetCurrency(), "HKD");
});
withStorage((store) => {
  saveTargetCurrency("USD");
  equal("T113 a real target is still persisted", store["fi_fx_target_v2"], "USD");
  equal("... and read back", readTargetCurrency(), "USD");
});

// The legacy pre-§T53 key keeps working: this control is the only writer now, so if the
// migration had broken, every upgrading browser would silently lose its choice.
withStorage((store) => {
  store["fi_currency"] = "HKD";
  equal("T113 the legacy fi_currency key still seeds the target", readTargetCurrency(), "HKD");
  equal("... and is still deleted after one read", store["fi_currency"], undefined);
  equal("... leaving the versioned key as the only record", store["fi_fx_target_v2"], undefined);
});

// ---------------------------------------------------------------------------
// 2. One writer: one setter, one key, and the toggle cannot disagree
// ---------------------------------------------------------------------------

/**
 * The trap the card names. With one control the menu `<select>` and `#btn-toggle-currency`
 * are *two views of one value*, so they can only agree if the cycle the toggle walks always
 * contains the value the select shows. That is now a property of `currencyCycle`, checked for
 * every offered target rather than for HKD alone:
 *
 *   - the cycle is exactly `['JPY', target]`, so one click always flips between the stored
 *     base and whatever the menu is set to;
 *   - clicking from JPY lands on the target, and clicking again lands back on JPY — a
 *     round trip, so the toggle can never leave the select showing a value it is not on.
 */
for (const target of TARGET_CURRENCY_OPTIONS) {
  equal(
    `T113 the ${target} cycle is exactly JPY <-> ${target}`,
    currencyCycle(target),
    ["JPY", target]
  );
  equal(`T113 one click from JPY lands on ${target}`, nextCurrencyInCycle("JPY", target), target);
  equal(`T113 one click from ${target} lands back on JPY`, nextCurrencyInCycle(target, target), "JPY");
}
// The state the deleted toolbar select could reach, written out as the regression it was.
equal("T113 a JPY target has no cycle to walk (the defect)", currencyCycle("JPY"), ["JPY"]);
equal(
  "T113 ... which is why the base is not offered as a target",
  TARGET_CURRENCY_OPTIONS.includes("JPY"),
  false
);

// ---------------------------------------------------------------------------
// 3. The rendered controls: one select, in the menu, not a destination
// ---------------------------------------------------------------------------

const here = dirname(fileURLToPath(import.meta.url));
const read = (...parts: string[]): string => readFileSync(resolve(here, "..", ...parts), "utf8");

/**
 * Comments are stripped before every assertion. Each removal is *explained* in the code beside
 * it (`#select-currency-target` is named in the note that says it is gone), so a plain
 * substring search over the raw file would fail on the card's own note — the §T51/§T112 rule.
 */
const stripComments = (source: string): string =>
  source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/^[ \t]*\/\/.*$/gm, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");

const appSource = read("App.tsx");
const filterBarSource = read("components", "FilterBar.tsx");
const appRender = stripComments(appSource);
const filterBarRender = stripComments(filterBarSource);

/** Every `<select …>` opening tag in a source string. */
const selectsIn = (source: string): string[] => source.match(/<select\b[^>]*>/g) ?? [];

/** The `AppMenu` component: from its declaration to the `App` component that renders it. */
const menuStart = appSource.indexOf("const AppMenu");
const menuEnd = appSource.indexOf("export default function App");
const menuSource =
  menuStart >= 0 && menuEnd > menuStart ? appSource.slice(menuStart, menuEnd) : "";
const menuRender = stripComments(menuSource);

/** The Options view, sliced out by its own `selectedTab` guard. */
const optionsStart = appRender.indexOf('{selectedTab === "options" && (');
const optionsEnd = optionsStart >= 0 ? appRender.indexOf("</main>", optionsStart) : -1;
const optionsRender =
  optionsStart >= 0 && optionsEnd > optionsStart ? appRender.slice(optionsStart, optionsEnd) : "";

check("T113 the AppMenu component was found", menuSource.length > 0, `${menuSource.length} chars`);
check("T113 the Options view was found", optionsRender.length > 0, `${optionsRender.length} chars`);

// --- (a) exactly one control sets the setting ---------------------------------------------
{
  const allSelects = [
    ...selectsIn(appRender).map((tag) => ["App.tsx", tag] as const),
    ...selectsIn(filterBarRender).map((tag) => ["FilterBar.tsx", tag] as const),
  ].filter(([, tag]) => /currency|-target/.test(tag));
  equal(
    "T113 (a) the app renders exactly ONE currency-target select",
    allSelects.length,
    1
  );
  equal(
    "T113 (a) ... and it is the menu's",
    allSelects.map(([file]) => file),
    ["App.tsx"]
  );
  check(
    "T113 (a) ... carrying the menu id",
    allSelects.length === 1 && /id="select-menu-currency-target"/.test(allSelects[0][1]),
    allSelects.map(([, tag]) => tag).join(" | ")
  );
}
check(
  "T113 (a) FilterBar no longer renders a currency select",
  !/select-currency-target/.test(filterBarRender),
  "the toolbar's duplicate control is still rendered"
);
check(
  "T113 (a) the Options view no longer renders a select at all",
  !/<select\b/.test(optionsRender),
  "a select is still rendered inside the Options view"
);
check(
  "T113 (a) the Options currency CARD is gone, not merely its select",
  !/>\s*Currency\s*</.test(optionsRender) && !/Convert JPY to/.test(optionsRender),
  "the Options panel still carries currency heading copy with no control to justify it"
);
check(
  "T113 (a) FilterBar no longer receives the setter at all",
  !/onSelectCurrencyTarget/.test(filterBarSource),
  "a dead `onSelectCurrencyTarget` prop is still declared or destructured"
);
/**
 * **§T121 re-cut this assertion.** It used to require `#fx-rate-freshness` (the §T57 word badge) to
 * survive in `FilterBar`, because removing the toolbar `<select>` was the edit that could have taken
 * its neighbour with it. §T121 then deleted that badge on purpose — the owner's *"no need pill next to
 * active currency/yen swap/toggle"*, since §T119 had put the age in the menu — so the assertion now
 * pins what must survive *instead*: the toggle itself, and the RATE NUMBER it states. The risk the
 * original check guarded against (a removal taking the rate away entirely) is unchanged, and so is the
 * check's shape: it names the thing that must still render.
 */
check(
  "T113 (a) FilterBar keeps the view toggle and the rate NUMBER",
  /id="btn-toggle-currency"/.test(filterBarRender) &&
    /\{\(exchangeRate \?\? 1\)\.toFixed\(4\)\}/.test(filterBarRender),
  "the toggle or the rate it prints went with the removed select"
);
check(
  "T121 the toolbar no longer restates the rate's verdict beside the number",
  !/id="fx-rate-freshness"/.test(filterBarRender),
  "the §T57 badge is back in the toolbar, i.e. the rate is stated twice again"
);
check(
  "T113 (a) the removed select took its now-unused imports with it",
  !/CURRENCY_OPTIONS/.test(filterBarRender) && !/CURRENCY_LABELS/.test(filterBarRender),
  "FilterBar still imports option metadata only the deleted select used"
);

// --- (b) the control is IN the menu, and DESTINATIONS gained nothing ----------------------
{
  /**
   * The menu control's own block: from the select's `id` to the end of its `</select>`.
   * Bounded by the closing tag rather than a character count, so the assertion is about *this
   * control* and cannot be satisfied by a neighbour drifting into a fixed-width window.
   */
  const at = menuRender.indexOf('id="select-menu-currency-target"');
  const close = at < 0 ? -1 : menuRender.indexOf("</select>", at);
  const block = at < 0 || close < 0 ? "" : menuRender.slice(at, close);
  check(
    "T113 (b) the currency select is rendered inside AppMenu",
    at >= 0,
    'no `id="select-menu-currency-target"` between `const AppMenu` and `App`'
  );
  check(
    "T113 (b) its onChange writes through the SAME setter prop",
    /onChange=\{\(e\) => onSelectCurrencyTarget\(/.test(block),
    "the menu select does not call `onSelectCurrencyTarget`, so it would need a second setter"
  );
  /**
   * §T156 re-cut this pair: the value is now chosen by `currencySelectValue()` because while the
   * `display` row is compact the select shows the currency being VIEWED IN (`currency`) and in a
   * wide row the stored target (`currencyTarget`). §T172 re-cut the ARGUMENT only — it is that
   * row's own key now. The property the §T113 check protected is unchanged — the value
   * is read from state at render time, never captured — so the assertion now pins the helper AND
   * that the helper is fed the two state values. `currencySelectValue` itself is pinned by value
   * in the §T156 block at the foot of this file.
   */
  check(
    "T113/T156 (b) its value is read from state, not captured at render time",
    /value=\{currencySelectValue\(chromeDisplayCompact, currency, currencyTarget\)\}/.test(block),
    "the select's value is not read from `currency` / `currencyTarget`, so it could show a stale choice"
  );
  check(
    "T113 (b) changing it does NOT close the menu",
    at >= 0 && !/setIsMenuOpen|onClose/.test(block),
    "the menu's onChange closes the panel the control sits in"
  );
  /**
   * §T156 re-cut this one too: the list is `currencySelectOptions(chromeDisplayCompact)` — §T113's
   * target-only list in a wide `display` row, and `CURRENCY_OPTIONS` (JPY included) when that row is
   * compact, because there the select is the only currency control (§T172 re-cut the argument). What the §T113 check protected — one list, chosen
   * by the component rather than typed twice — is asserted here, and the two lists' contents are
   * asserted by value in the §T156 block below.
   */
  check(
    "T156 (b) the menu control's option list comes from the one helper",
    /currencySelectOptions\(chromeDisplayCompact\)\.map/.test(block),
    "the menu select maps a list other than `currencySelectOptions(chromeDisplayCompact)`"
  );

  // The owner's words: "not a new page in the menu". A destination row would be one.
  equal("T113 (b) DESTINATIONS still has six rows", DESTINATIONS.length, 6);
  equal(
    "T113 (b) no destination is a currency setting",
    DESTINATIONS.filter((spec) =>
      /currenc|fx|rate/i.test(`${spec.id} ${spec.label} ${spec.hint ?? ""}`)
    ).map((spec) => spec.id),
    []
  );
  check(
    "T113 (b) the menu control's id is not an entry-point id",
    DESTINATIONS.every((spec) => spec.buttonId !== "select-menu-currency-target"),
    "the control was promoted to a menu destination"
  );
  check(
    "T113 (b) the menu still builds its rows from DESTINATIONS",
    /destinationsInGroup\(/.test(menuRender) && /DESTINATION_ICONS/.test(menuRender),
    "the menu no longer builds its rows from `DESTINATIONS`"
  );
}

// --- (c) one setter: the menu and the toggle cannot disagree ------------------------------
{
  const saveCalls = appRender.match(/saveTargetCurrency\s*\(/g) ?? [];
  equal("T113 (c) App.tsx writes the setting in exactly ONE place", saveCalls.length, 1);
  // `setCurrencyTarget(` is a *call*, so the `useState` destructuring that declares it is not a
  // match. Exactly one call is the property: a second would be a second source of truth, and it
  // is the difference between "the menu writes the state" and "the menu writes its own copy".
  const targetWriters = appRender.match(/setCurrencyTarget\s*\(/g) ?? [];
  equal("T113 (c) App.tsx has ONE `setCurrencyTarget` call site", targetWriters.length, 1);
  check(
    "T113 (c) ... inside the handler the menu is wired to",
    // §T156: the window is 1600 rather than 400 because the handler now opens with the
    // mobile chrome's view-only branch (`if (mobileChrome) { … JPY … return; }`) before the ONE
    // `setCurrencyTarget(target)` writer. The claim is unchanged — the writer is inside the
    // handler the menu is wired to — and the `setCurrencyTarget` call-site count above still
    // proves there is exactly one of them in the file.
    /handleSelectCurrencyTarget = \(target: Currency\) => \{[\s\S]{0,1600}setCurrencyTarget\(target\)/.test(
      appRender
    ),
    "the one writer is not `handleSelectCurrencyTarget`, so the menu would need its own setter"
  );
  check(
    "T113 (c) the menu and the toolbar are fed by the same handler",
    /onSelectCurrencyTarget=\{handleSelectCurrencyTarget\}/.test(appRender.replace(/\s+/g, " ")),
    "the menu's select is not wired to `handleSelectCurrencyTarget`"
  );
  /**
   * The *other* value — the currency being viewed in — must keep both of its props. Removing the
   * setting's control from the toolbar is the edit that could strand the toggle beside it, and a
   * toggle with no `onToggleCurrency` is a button that looks live and does nothing.
   */
  check(
    "T113 (c) the view toggle is still fed, so removing the select stranded nothing",
    /currency=\{currency\}/.test(appRender.replace(/\s+/g, " ")) &&
      /onToggleCurrency=\{handleToggleCurrency\}/.test(appRender.replace(/\s+/g, " ")),
    "`currency` / `onToggleCurrency` no longer reach FilterBar, so #btn-toggle-currency is dead"
  );
  const storageKeys = appRender.match(/fi_fx_target_v2|fi_currency/g) ?? [];
  equal("T113 (c) App.tsx names no storage key of its own", storageKeys.length, 0);
  check(
    "T113 (c) ... so persistence lives in currencyPairs.ts alone",
    storageKeys.length === 0,
    `App.tsx mentions ${storageKeys.join(", ")}`
  );
}

// ---------------------------------------------------------------------------
// §T156 — mobile chrome's select offers JPY; desktop chrome still does not
// ---------------------------------------------------------------------------

/**
 * The owner, 2026-12-21: *"remove the currency. don't call it convert jpy, just select currency and
 * add jpy to the list"* — and *"currency toggle only moved on mobile version to the burger menu,
 * not the desktop."* So the two widths keep two lists, and `isTargetCurrency()` is untouched: a
 * mobile chrome's `JPY` pick is a VIEW choice, never a stored target.
 */
equal(
  "§T156 mobile chrome's list is CURRENCY_OPTIONS — JPY included",
  currencySelectOptions(true),
  CURRENCY_OPTIONS
);
check(
  "§T156 ...so JPY is offered in mobile chrome",
  currencySelectOptions(true).includes("JPY"),
  JSON.stringify(currencySelectOptions(true))
);
equal(
  "§T156 the desktop's list is still §T113's target-only one",
  currencySelectOptions(false),
  TARGET_CURRENCY_OPTIONS
);
check(
  "§T156 ...so JPY is NOT offered at a desktop",
  !currencySelectOptions(false).includes("JPY"),
  JSON.stringify(currencySelectOptions(false))
);
check(
  "§T156 the stored target still refuses JPY at BOTH widths",
  !isTargetCurrency("JPY"),
  "isTargetCurrency accepted JPY, which would let a desktop load repair away the viewed JPY choice"
);
equal(
  "§T156 mobile chrome's label is `Select currency`, desktop chrome's is unchanged",
  [currencySelectLabel(true), currencySelectLabel(false)],
  [CURRENCY_SELECT_LABEL, CURRENCY_TARGET_LABEL]
);
equal(
  "§T156 the desktop label is still §T113's words, by value",
  CURRENCY_TARGET_LABEL,
  "Convert JPY to"
);
equal(
  "§T156 mobile chrome shows the viewed currency, desktop chrome shows the target",
  [currencySelectValue(true, "JPY", "HKD"), currencySelectValue(false, "JPY", "HKD")],
  ["JPY", "HKD"]
);

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\ncurrencySetting: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} currencySetting assertion(s) failed`);
}

console.log(`currencySetting: ${checks} checks passed`);
