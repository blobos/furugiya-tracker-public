/**
 * Offline assertions for the feed's **brand list text alignment** (TASKS.md §T182).
 *
 * Same shape as `desktopSearchOverlay.test.ts` / `brandLanguage.test.ts` — pure reads of the JSX
 * file, no DOM, no test runner, no new dependency:
 *
 *     npx tsx src/utils/brandSelectAlign.test.ts   # or `npm run test:utils`
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * **The ask.** The owner, 2026-12-26, verbatim: *"1. Align brands in brand list to the right"*.
 * The brand list is `#select-brand-filter` in the toolbar (`components/FilterBar.tsx`).
 *
 * **What is measured here.** `text-align` is a CSS property, so the *rendered* alignment is a fact
 * about a laid-out page and is recorded in the card's Evidence table (a Chromium probe of the
 * closed control AND of the open popup, at 375 and 1280). What is pinned here is the SHAPE the
 * component renders from — the class list on the one `<select>`, and that nothing about the
 * control's identity or its box moved with it.
 *
 * **The failing-first proof** (the parent is `main` @ `4f1f974`). On that tree the brand
 * `<select>`'s class list is
 *
 *     bg-[#131722] border border-[#232a3b] text-slate-200 text-xs rounded-xl px-3.5 py-2
 *     sm:py-2.5 min-w-0 max-w-full focus:outline-none focus:border-blue-500 cursor-pointer
 *
 * — no `text-align` utility at all, so the control and its options take the UA default (`left`).
 * Every alignment check below is red there; the identity and box checks are green on both trees
 * and are the guard that says this card moved the TEXT and nothing else.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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

/** Blank a comment but keep its newlines, so a `file:line` in a failure still points at code. */
const blankKeepingNewlines = (text: string): string => text.replace(/[^\n]/g, "");

/**
 * Comments are stripped, never trusted: the prose in this repo quotes the markup it describes
 * (this file's header does), and a pin that matched a docstring would pass on a broken tree.
 */
const stripComments = (source: string): string =>
  source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, blankKeepingNewlines)
    .replace(/\/\*[\s\S]*?\*\//g, blankKeepingNewlines)
    .replace(/^[ \t]*\/\/.*$/gm, "");

const filterBar = stripComments(readFileSync(resolve(srcRoot, "components/FilterBar.tsx"), "utf8"));
const countOccurrences = (source: string, needle: string): number =>
  source.split(needle).length - 1;

check("§T182 components/FilterBar.tsx was read", filterBar.length > 1000, "FilterBar.tsx missing");

/* ---------------------------------------------------------------------------
 * The brand select's own opening tag, sliced out of the component.
 *
 * The slice starts at the `<select` that opens the element carrying the id and ends at the `>`
 * that closes that tag — not at the next `>` in the file, which could belong to a nested
 * expression. Everything below reads THIS slice, so a pin cannot accidentally measure the sort
 * select beside it.
 * -------------------------------------------------------------------------*/

const anchor = filterBar.indexOf('id="select-brand-filter"');
const openStart = anchor < 0 ? -1 : filterBar.lastIndexOf("<select", anchor);
const classNameAt = anchor < 0 ? -1 : filterBar.indexOf("className=", anchor);
const openEnd = classNameAt < 0 ? -1 : filterBar.indexOf(">", classNameAt);
const selectTag =
  anchor < 0 || openStart < 0 || classNameAt < 0 || openEnd < 0
    ? ""
    : filterBar.slice(openStart, openEnd + 1);

check(
  "§T182 the brand select's opening tag was located",
  selectTag.startsWith("<select") && selectTag.endsWith(">"),
  selectTag ? `read ${JSON.stringify(selectTag.slice(0, 80))}` : "no `#select-brand-filter` element"
);
equal(
  "§T182 `#select-brand-filter` is still rendered exactly once",
  countOccurrences(filterBar, 'id="select-brand-filter"'),
  1
);

const classMatch = selectTag.match(/className="([^"]*)"/);
const classList = classMatch ? classMatch[1].trim() : "";
const classes = classList ? classList.split(/\s+/) : [];
const hasClass = (name: string): boolean => classes.includes(name);

/* ---------------------------------------------------------------------------
 * 1. The alignment: the ONE change this card makes
 * -------------------------------------------------------------------------*/

check(
  "§T182 the brand select's class list carries `text-right`",
  hasClass("text-right"),
  `class list was ${JSON.stringify(classList)}`
);
check(
  "§T182 it carries no competing alignment utility (`text-left` / `text-center` / `text-justify`)",
  !hasClass("text-left") && !hasClass("text-center") && !hasClass("text-justify"),
  `class list was ${JSON.stringify(classList)}`
);
check(
  "§T182 the alignment utility is a whole token, not a prefix of another class",
  /(^|\s)text-right(\s|$)/.test(classList),
  `class list was ${JSON.stringify(classList)}`
);

/**
 * **The class list, exactly.** A token added or removed anywhere else in this string is a change
 * to a control this card was told not to move — a width, a padding, a radius. Pinning the whole
 * list is what makes "text alignment only" checkable rather than a promise in a commit message.
 */
equal(
  "§T182 the brand select's class list is the parent's, plus `text-right` and nothing else",
  classes.slice().sort(),
  [
    "bg-[#131722]",
    "border",
    "border-[#232a3b]",
    "text-slate-200",
    "text-xs",
    "text-right",
    "rounded-xl",
    "px-3.5",
    "py-2",
    "sm:py-2.5",
    "min-w-0",
    "max-w-full",
    "focus:outline-none",
    "focus:border-blue-500",
    "cursor-pointer",
  ].sort()
);

/* ---------------------------------------------------------------------------
 * 2. The control's identity and box are untouched
 * -------------------------------------------------------------------------*/

check(
  "§T182 the id is the same element's (`select-brand-filter`)",
  selectTag.includes('id="select-brand-filter"'),
  "the id moved off the select this card edited"
);
check(
  "§T182 `value={selectedBrand}` is unchanged",
  selectTag.includes("value={selectedBrand}"),
  "the controlled value was re-wired"
);
check(
  "§T182 `onChange` is unchanged",
  selectTag.includes("onChange={(e) => onSelectBrand(e.target.value)}"),
  "the change handler was re-wired"
);
for (const boxClass of ["min-w-0", "max-w-full", "px-3.5", "py-2", "sm:py-2.5", "rounded-xl"]) {
  check(
    `§T182 the box class \`${boxClass}\` is still on the select`,
    hasClass(boxClass),
    `class list was ${JSON.stringify(classList)}`
  );
}
check(
  "§T182 no width, basis, grow or shrink utility was added to the select",
  !classes.some((name) => /^(?:w|h|basis|grow|shrink|flex)-/.test(name)),
  `class list was ${JSON.stringify(classList)}`
);

/* ---------------------------------------------------------------------------
 * 3. The option list is the same list, in the same place
 * -------------------------------------------------------------------------*/

check(
  "§T182 the option list is still built from `brandOptionList` inside this select",
  filterBar.indexOf("{brandOptionList.map((b) => (") > anchor && anchor >= 0,
  "the brand options no longer come from brandOptionList inside this select"
);
check(
  "§T182 the `All listings` option is still the first option",
  /<option\b[^>]*value=\{BRAND_FILTER_ALL_VALUE\}[^>]*>\{BRAND_FILTER_ALL_LABEL\}<\/option>/.test(filterBar),
  "the no-constraint option was re-wired"
);

/**
 * **The alignment is on the `<select>` AND on every `<option>`.**
 *
 * The first pass put `text-right` on the `<select>` alone, on the inheritance argument: `text-align`
 * is an inherited property and Chromium 159 inherited it into the popup (measured). The owner then
 * reported the rows of the OPEN LIST still reading left — *"i meant all the listings inside the list
 * not just the litname"* — so the alignment is now spelled on the options too. That is the fix the
 * brief pre-authorized: *"If the popup does not follow the select's alignment in the engine you
 * test, add the alignment on the `<option>`s too and say so."*
 *
 * So these pins are source reads of BOTH levels, and the `<option>` count is asserted against the
 * two render sites in the file (the `All listings` option and the `brandOptionList` map) so a third
 * option site added later cannot skip the class.
 */
check(
  "§T182 the alignment is on the `<select>`'s own class list (the closed control's label)",
  /<select[\s\S]{0,400}className="[^"]*\btext-right\b/.test(filterBar),
  "the alignment sits somewhere other than the select's own class list"
);
{
  // Both option render sites: the no-constraint option and the mapped brand rows.
  const allOption = filterBar.match(/<option\b[^>]*BRAND_FILTER_ALL_VALUE[^>]*>/);
  const brandOption = filterBar.match(/<option\b[^>]*\{\.\.\.disabledProps\(b\)\}[^>]*>/);
  check(
    "§T182 the `All listings` <option> carries `text-right`",
    !!allOption && /\bclassName="[^"]*\btext-right\b/.test(allOption[0]),
    allOption ? `the option tag was ${JSON.stringify(allOption[0])}` : "no `All listings` option found"
  );
  check(
    "§T182 the mapped brand <option> carries `text-right`",
    !!brandOption && /\bclassName="[^"]*\btext-right\b/.test(brandOption[0]),
    brandOption
      ? `the option tag was ${JSON.stringify(brandOption[0])}`
      : "no `brandOptionList` option found"
  );
  // The <option> tag count inside the brand select is 2 (all + map); every one of them aligned.
  const region = filterBar.slice(anchor, filterBar.indexOf("</select>", anchor));
  const optionTags = region.match(/<option\b[^>]*>/g) ?? [];
  check(
    "§T182 every `<option>` render site in the brand select carries `text-right`",
    optionTags.length >= 2 && optionTags.every((tag) => /\bclassName="[^"]*\btext-right\b/.test(tag)),
    `found ${optionTags.length} option tag(s): ${JSON.stringify(optionTags)}`
  );
  check(
    "§T182 the options still carry no other class (alignment only)",
    optionTags.every((tag) => /className="text-right"/.test(tag)),
    `option tags were ${JSON.stringify(optionTags)}`
  );
}

/* ---------------------------------------------------------------------------
 * 4. One select, both rows
 *
 * The brief asks that the phone row (`PHONE_SEARCH_ROW_CLASSES`) and the desktop row be checked.
 * They render the SAME `<select>`: the row is chosen by `chromeRows.search`, and the control
 * inside it is not branched. That is what makes one class change serve both widths, and it is
 * pinned so a future card cannot fork the control and let the two rows drift apart.
 * -------------------------------------------------------------------------*/

const rowOpen = filterBar.indexOf(
  "className={chromeRows.search ? PHONE_SEARCH_ROW_CLASSES : TOOLBAR_SEARCH_ROW_CLASSES}"
);
check(
  "§T182 the row holding the brand select still chooses the phone row or the desktop row",
  rowOpen >= 0,
  "the shared search row expression was rewritten"
);
check(
  "§T182 the brand select is rendered inside that shared row (both widths, one control)",
  rowOpen >= 0 && rowOpen < anchor,
  "the brand select is no longer inside the shared search row"
);
check(
  "§T182 no second `<select>` is rendered behind a chrome-width branch",
  !/<select[^>]*id="select-brand-filter"[^>]*>[\s\S]*?chromeRows\.search\s*\?[\s\S]{0,80}<select/.test(filterBar) &&
    countOccurrences(filterBar, 'id="select-brand-filter"') === 1,
  "a width branch now renders a second brand select"
);

/* --------------------------------------------------------------------------- */

if (failures.length > 0) {
  console.error(`\nbrandSelectAlign: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} brandSelectAlign assertion(s) failed`);
}

console.log(`brandSelectAlign: ${checks} checks passed`);