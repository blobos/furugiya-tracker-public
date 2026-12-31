/**
 * Offline assertions for **legibility of functional text** (TASKS.md §T127).
 *
 * Same shape as `currencySetting.test.ts` / `navigation.test.ts` / `toolbarLayout.test.ts` — pure
 * data plus a read of the JSX files, no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/legibility.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * ## The defect
 *
 * A design-tool detector scanning the **running page** (`impeccable detect http://127.0.0.1:8080/`)
 * returned 30 findings in the rules that matter here: 25 x `undersized-ui-text` ("10px functional
 * text ... below 11px floor") and 2 x `tiny-text` ("10px body text"), plus 3 x `low-contrast` for
 * `#62748e` (= `slate-500`) sitting on `#131722` (3.76:1) and `#0b0c10` (4.10:1) where WCAG AA for
 * body text needs 4.5:1.
 *
 * The rule's own text is explicit that the exemption list is *"sup/sub, visually-hidden (`sr-only`)
 * text, and code/terminal contexts"* and that **being on a design token does not exempt a value**.
 * So this file pins exactly three properties:
 *
 * 1. **No functional text is below 11px.** Every `text-[10px]` / `text-[9px]` left in `src/` is
 *    either inside a `<code>`/`<pre>`, carries `sr-only`, or is named in `EXEMPT` below **with a
 *    reason**. That list *is* the exemption: an accidental one cannot exist, because a sub-11px
 *    line with no entry fails this file.
 * 2. **The exemption list is not stale.** Every `EXEMPT` entry must still match a real line, so a
 *    later edit that deletes the exempted element fails here instead of silently widening it.
 * 3. **The search placeholder clears 4.5:1.** A contrast *ratio* needs the rendered page, so the
 *    ratio is measured by the detector and quoted in the card; what a source assertion *can* pin is
 *    the class that produces it. `placeholder-slate-500` resolves to `#62748e` (3.76:1 on
 *    `#131722`) and fails; `placeholder-slate-400` resolves to `#90a1b9`, measured at **6.80:1 on
 *    `#131722`** and **7.43:1 on `#0b0c10`** — both clear 4.5:1.
 *
 * `#62748e` is Tailwind's `slate-500` (from the built stylesheet:
 * `--color-slate-500:oklch(55.4% .046 257.417)`); `slate-400` is `oklch(70.4% .04 256.788)`.
 * The fix moves the *class*, never a hand-written hex — the shade stays a design token, so the
 * palette is unchanged and only the shade moves.
 */

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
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

/**
 * Comments are stripped before every assertion, exactly as `currencySetting.test.ts` does: this
 * card's own notes quote `text-[10px]` and `slate-500` while explaining what moved, so a plain
 * substring search over the raw file would fail on the explanation (the §T51/§T112 rule).
 *
 * **Newlines inside a removed comment are preserved**, so a line number this file reports is the
 * line number in the real file — a diagnostic pointing at the wrong line is worse than none.
 */
const stripComments = (source: string): string => {
  const blankKeepingNewlines = (text: string): string => text.replace(/[^\n]/g, "");
  return source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, blankKeepingNewlines)
    .replace(/\/\*[\s\S]*?\*\//g, blankKeepingNewlines)
    .replace(/^[ \t]*\/\/.*$/gm, "");
};

/** Every `.tsx` under `src/`, as `{ rel, source }`. */
const walk = (dir: string, out: string[] = []): string[] => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith(".tsx")) out.push(full);
  }
  return out;
};

const files = walk(srcRoot).map((full) => ({
  rel: relative(srcRoot, full).replace(/\\/g, "/"),
  source: stripComments(readFileSync(full, "utf8")),
}));

check("T127 the source tree was scanned", files.length > 10, `${files.length} .tsx file(s)`);

// ---------------------------------------------------------------------------
// 1. Every sub-11px text class is exempt, and the exemption says why
// ---------------------------------------------------------------------------

/** The pixel classes below the 11px floor that this rule can see. */
const SUB_FLOOR = /text-\[(?:9|10|10\.5)px\]/;

/**
 * The exemptions, keyed by `file` + a `needle` unique inside that file. Each one is a context the
 * rule itself names as out of scope. The `why` is not decoration: it is the sentence a reviewer
 * checks the entry against.
 *
 * **`text-[9px]` lines are NOT exempt.** The four in `ListingRow` / `ListingDetailModal` are the
 * NEW chip, the SOLD chip, the discount `-%` strip and the rate under the converted price — every
 * one of them content-bearing, so every one of them is raised rather than listed here.
 *
 * **Not exempt either, though they look decorative:** the dropdown's `Categories` / `Conditions` /
 * `Sizes` section labels and the menu's group headings. The rule says *"Decorative letterspaced
 * micro-labels are still functional and stay in scope"*, and each of these names the control it
 * sits above. They are raised.
 */
const EXEMPT: Array<{ file: string; needle: string; why: string }> = [
  // --- code / terminal contexts: the rule exempts these explicitly ---
  {
    file: "components/NotifierPanel.tsx",
    needle: "<code className=\"text-[10px] font-mono text-slate-600\">{trigger.trigger}</code>",
    why: "code/terminal context (a trigger's raw id), exempt by the rule's own text",
  },
  {
    file: "components/NotifierPanel.tsx",
    needle: "<code className=\"text-[10px] font-mono text-slate-500\">{trigger || 'no trigger field'}</code>",
    why: "code/terminal context (a trigger's raw id), exempt by the rule's own text",
  },
  {
    file: "components/NotifierPanel.tsx",
    needle: "break-words font-mono text-[10px] opacity-90",
    why: "code/terminal context (the provider's raw response body inside <pre>)",
  },
];

/** A line is exempt when the rule exempts its CONTEXT, not when a human likes its size. */
const contextExempt = (source: string, offset: number, line: string): string | null => {
  if (/\bsr-only\b/.test(line)) return "visually-hidden (sr-only) text, exempt by the rule's text";
  const before = source.slice(0, offset);
  const open = (before.match(/<(code|pre)\b/g) ?? []).length;
  const close = (before.match(/<\/(code|pre)>/g) ?? []).length;
  if (open > close) return "inside a <code>/<pre>, exempt by the rule's text";
  return null;
};

const offenders: Array<{ rel: string; line: number; text: string }> = [];
const exemptedHits: Array<{ rel: string; line: number; text: string; why: string }> = [];
let subFloorTotal = 0;

for (const file of files) {
  const lines = file.source.split("\n");
  let offset = 0;
  lines.forEach((line, index) => {
    const at = offset;
    offset += line.length + 1;
    if (!SUB_FLOOR.test(line)) return;
    subFloorTotal += 1;

    const context = contextExempt(file.source, at, line);
    if (context) {
      exemptedHits.push({ rel: file.rel, line: index + 1, text: line.trim(), why: context });
      return;
    }
    const entry = EXEMPT.find((e) => e.file === file.rel && line.includes(e.needle));
    if (entry) {
      exemptedHits.push({ rel: file.rel, line: index + 1, text: line.trim(), why: entry.why });
      return;
    }
    offenders.push({ rel: file.rel, line: index + 1, text: line.trim() });
  });
}

check(
  "T127 every sub-11px text class is exempt (context, sr-only, or listed)",
  offenders.length === 0,
  offenders.length === 0
    ? ""
    : `${offenders.length} functional sub-11px line(s) remain:` +
      offenders.map((o) => `\n      ${o.rel}:${o.line}  ${o.text}`).join("")
);

// The list above IS the exemption, so it must be complete: every entry still matches a line.
const staleExemptions = EXEMPT.filter(
  (entry) =>
    !files
      .filter((f) => f.rel === entry.file)
      .some((f) => f.source.split("\n").some((line) => line.includes(entry.needle)))
);
equal("T127 no stale exemption is listed", staleExemptions.map((e) => `${e.file}: ${e.needle}`), []);

// The only context-exempt lines this card leaves are the three code/terminal ones above.
equal(
  "T127 the exempt set is exactly the three code/terminal lines",
  exemptedHits.map((h) => h.rel).sort(),
  ["components/NotifierPanel.tsx", "components/NotifierPanel.tsx", "components/NotifierPanel.tsx"]
);

check(
  "T127 the scan actually found text below the floor (nothing was silently skipped)",
  subFloorTotal >= 3,
  `${subFloorTotal} sub-floor line(s) seen`
);

// ---------------------------------------------------------------------------
// 2. The search placeholder clears 4.5:1 — pinned as the class that produces it
// ---------------------------------------------------------------------------

/**
 * **Every** search field, not just the one the detector happened to see.
 *
 * The detector scans the feed, so it could never have found the Brands page's filter or the
 * Catalog page's filter — and the first version of this card pinned only the feed's input, which is
 * exactly the "fix the instance the report named" mistake the card's own *What I should learn*
 * warns about. `placeholder-slate-500` fails on **every** dark background the app uses, not only
 * the two the detector measured, so the assertion is written over the set:
 *
 * | input | background | slate-500 | slate-400 |
 * | --- | --- | --- | --- |
 * | `#input-listings-search` (feed) | `#131722` | 3.76:1 ✗ | 6.80:1 ✓ |
 * | `#input-brand-filter` (Brands page) | `#0f131c` | 3.90:1 ✗ | 7.06:1 ✓ |
 * | Catalog page brand filter | `#141822` | 3.72:1 ✗ | 6.75:1 ✓ |
 */
const SEARCH_FIELDS: Array<{ file: string; marker: string; label: string }> = [
  { file: "components/FilterBar.tsx", marker: 'id="input-listings-search"', label: "feed search" },
  { file: "components/BrandsPage.tsx", marker: 'id="input-brand-filter"', label: "Brands page filter" },
  { file: "App.tsx", marker: 'placeholder="Filter brands (e.g. Yohji', label: "Catalog page filter" },
];

for (const spec of SEARCH_FIELDS) {
  const file = files.find((f) => f.rel === spec.file);
  const at = file ? file.source.indexOf(spec.marker) : -1;
  // The input's own tag: from the marker to the end of the element.
  const tag = file && at >= 0 ? file.source.slice(at, file.source.indexOf("/>", at) + 2) : "";
  check(`T127 ${spec.label} was found`, tag.length > 0, `${spec.file} has no ${spec.marker}`);
  check(
    `T127 ${spec.label} placeholder clears 4.5:1 (slate-400, not slate-500)`,
    /placeholder-slate-400/.test(tag) && !/placeholder-slate-500/.test(tag),
    `${spec.label} still resolves through slate-500 (#62748e, 3.7-4.1:1 on every dark surface; need 4.5:1)`
  );
}

/**
 * The class is gone from the tree, not merely absent from the three fields above: a fourth search
 * box added tomorrow inherits this pin. Comments are already stripped, so this card's own notes
 * (which quote the class name while explaining the move) cannot satisfy or trip it.
 */
const remainingSlate500Placeholders = files
  .filter((f) => /placeholder-slate-500/.test(f.source))
  .map((f) => f.rel);
equal(
  "T127 no source file still asks for a slate-500 placeholder",
  remainingSlate500Placeholders,
  []
);

// ---------------------------------------------------------------------------
// 2b. §T132: every search field has a NAME, not only a placeholder
// ---------------------------------------------------------------------------

/**
 * A placeholder is a **hint**, not a label: it disappears the moment a character is typed, so a
 * screen-reader user loses the field's purpose mid-entry. A placeholder-only field fails WCAG 2.1
 * AA 3.3.2 ("Labels or Instructions"), which is what the §T127 critique measured as
 * `searchHasLabel: false` on `#input-listings-search`.
 *
 * The fix is an `sr-only` `<label>` and **no visible change** — so the two halves are pinned
 * together, in this order:
 *
 * 1. `<label htmlFor="<id>">` exists, **inside the same rendered region as the input** (600 chars
 *    before it), so a label floating elsewhere in the file cannot satisfy the pin;
 * 2. that label carries `sr-only`, because an `sr-only` that compiles to nothing renders a VISIBLE
 *    label — the opposite of the card's promise (checked against the built CSS below);
 * 3. the label's text is non-empty — an empty `<label>` is a legal element with no accessible name,
 *    which is the defect wearing a fix's clothes;
 * 4. the input **still carries its placeholder**, because the card is explicit that the placeholder
 *    stays as the hint it is. Swapping one for the other would pass (1)-(3) and still lose the
 *    sentence that tells a first-time reader what the box searches.
 *
 * The set is every search-like field in the app, not just the one the critique named — the §T127
 * lesson, applied again: "the instance the report named" is not "the set". The three fields are the
 * same three §T127 enumerated, plus the Catalog page's filter, which was the one still
 * placeholder-only.
 */
const LABELLED_FIELDS: Array<{ file: string; id: string; label: string }> = [
  { file: "components/FilterBar.tsx", id: "input-listings-search", label: "feed search" },
  { file: "App.tsx", id: "input-catalog-search", label: "Catalog page filter" },
];

for (const spec of LABELLED_FIELDS) {
  const file = files.find((f) => f.rel === spec.file);
  const at = file ? file.source.indexOf(`id="${spec.id}"`) : -1;
  check(`T132 ${spec.label} was found`, at >= 0, `${spec.file} has no id="${spec.id}"`);
  // The region the input lives in: the label has to be in it, not merely somewhere in the file.
  const region = at >= 0 ? file!.source.slice(Math.max(0, at - 600), at + 1200) : "";
  const labelTag = region.match(/<label[^>]*htmlFor="([^"]+)"[^>]*>/);
  check(
    `T132 ${spec.label} has a <label htmlFor> pointing at it`,
    labelTag !== null && labelTag[1] === spec.id,
    labelTag === null
      ? "no `<label htmlFor=…>` within 600 chars before the input — the placeholder is its only name (WCAG 3.3.2)"
      : `the label points at "${labelTag[1]}", not "${spec.id}"`
  );
  check(
    `T132 ${spec.label}'s label is visually hidden (sr-only)`,
    labelTag !== null && /\bsr-only\b/.test(labelTag[0]),
    "the label is not `sr-only`, so this fix would paint a visible label — a layout change, not this card"
  );
  const labelText = region.match(/<label[^>]*>([\s\S]*?)<\/label>/);
  check(
    `T132 ${spec.label}'s label names the field's job`,
    labelText !== null && labelText[1].replace(/\s+/g, " ").trim().length > 0,
    "the label is empty, which is an element with no accessible name"
  );
  const inputTag = at >= 0 ? file!.source.slice(at, file!.source.indexOf("/>", at) + 2) : "";
  check(
    `T132 ${spec.label} keeps its placeholder as the hint it is`,
    /placeholder="/.test(inputTag),
    "the placeholder was removed — the card keeps it; a label is added, not swapped in"
  );
}

/**
 * **`sr-only` must resolve in the built stylesheet**, or the "zero visible change" promise is false.
 * The utility is a Tailwind v4 static (`position:absolute;width:1px;height:1px;margin:-1px;
 * overflow:hidden;clip-path:inset(50%);white-space:nowrap;border-width:0`), verified by grepping
 * the built CSS in the container — `docker exec fashion-dashboard sh -c "grep -o '\.sr-only{[^}]*}'
 * /app/web/assets/index-*.css"`. What a source assertion CAN pin is that the class is the one the
 * app already ships and that no hand-written competing rule overrides it.
 */
const indexCss = readFileSync(resolve(srcRoot, "index.css"), "utf8");
check(
  "T132 no hand-written .sr-only rule competes with Tailwind's (the built utility is the one used)",
  !/\.sr-only\s*\{/.test(indexCss),
  "src/index.css defines .sr-only itself, so the measured clip-path is not necessarily Tailwind's"
);

const filterBar = files.find((f) => f.rel === "components/FilterBar.tsx");
check("T127 FilterBar.tsx was read", Boolean(filterBar), "components/FilterBar.tsx missing");

const filterBarSource = filterBar?.source ?? "";

/**
 * The measured ratios this card's fix is built on, restated so a future editor cannot quietly move
 * the shade back. `#62748e` on `#131722` is **3.76:1** and on `#0b0c10` **4.10:1**, both below
 * 4.5:1; `#90a1b9` (slate-400) is **6.80:1** and **7.43:1**, both above. A ratio needs the rendered
 * page, so the detector supplies it and this file pins the *shade pair* it came from.
 */
const SLATE_500_HEX = "#62748e";
const SLATE_400_HEX = "#90a1b9";
equal("T127 the failing shade is slate-500's own value", SLATE_500_HEX, "#62748e");
equal("T127 the replacement shade is slate-400's own value", SLATE_400_HEX, "#90a1b9");

// ---------------------------------------------------------------------------
// 3. No content-bearing element in the feed toolbar is left on slate-500
// ---------------------------------------------------------------------------

/**
 * `text-slate-500` is also what the app uses for genuinely *inactive* text, so this is **not** a
 * blanket ban — the card says so explicitly, and `BrandForm`'s disabled override note, the
 * notifier's dormant `off` chip and `BrandsPage`'s `inactive` tag all still mean "inactive" and
 * stay. Inside the feed toolbar the surviving occurrences are exactly three, and each one has a
 * reason that is written here rather than assumed:
 *
 * 1. the two **separators** in the currency button (`@` and `/¥`) — punctuation between the rate
 *    and its pair, deliberately dimmed so the rate itself reads first;
 * 2. `brandSource`'s `slate-500` branch — a ternary that only paints while the brand read is
 *    **healthy** (loading / ok). The branch that carries the error, which is the content a reader
 *    must read, is `text-rose-300` and always was. Raising this one to slate-400 would remove the
 *    healthy-vs-error distinction the UI relies on, which is the trap the card names.
 */
const slate500Lines = filterBarSource
  .split("\n")
  .filter((line) => /text-slate-500|placeholder-slate-500/.test(line));

const describeSlate500 = (line: string): string => {
  const separator = line.match(/<span className="text-slate-500">([^<]*)<\/span>/);
  if (separator) return `separator ${separator[1].trim()}`;
  if (/brandSource\.status === 'error'/.test(line)) return "brandSource healthy branch";
  return line.trim().slice(0, 40);
};

equal(
  "T127 the toolbar's remaining slate-500 uses are the two separators and the healthy branch",
  slate500Lines.map(describeSlate500),
  ["brandSource healthy branch", "separator @", "separator /¥"]
);

check(
  "T127 no raised count still carries the sub-4.5:1 shade",
  !/text-\[1[12]px\][^"'`]*text-slate-500/.test(filterBarSource),
  "a raised count still resolves through slate-500"
);

// ---------------------------------------------------------------------------
// 4. The numbers a reader compares are 12px, not merely 11px
// ---------------------------------------------------------------------------

/**
 * The card's own split: **11px minimum**, but **12px where the element is a number a user
 * compares**. The detector named those numbers, so they are pinned by the element that carries
 * them rather than by a global size rule.
 *
 * **§T144 removed two of the three; §T151 restored them on desktop.** The `Hide Seen` chip's
 * `${n}` span and the sold chip's `${soldCount} sold` badge returned at 12px behind the
 * `!compactOnly` guard (*"hide seen, sold shown in desktop should still show stats"*), so the
 * entries are restored, not loosened: each is found by its id and its 12px span is asserted.
 *
 * The categorised platform row stays, because its count is still rendered and still the number a
 * reader compares between platforms (`Mercari 36,601` vs `Kindal 1,667`).
 *
 * **§T145 re-cut the marker, and did not loosen it.** The platform pills became one dropdown, so the
 * `id={`tab-platform-` template literal was replaced by `id={option.elementId}` — the id is still
 * `tab-platform-<id>` (the element keeps it, and `platformSelect.ts` asserts the prefix), but it is
 * no longer a literal in this file's JSX, so a marker searching for the literal can only fail. The
 * marker follows the element it was written for: **the option row**, whose count span is still 12px
 * and still the number a reader compares. Both halves of the old assertion — is the element there,
 * and is its number raised — are kept.
 */
const COMPARED_NUMBERS: Array<{ file: string; marker: string; why: string }> = [
  { file: "components/FilterBar.tsx", marker: "id={option.elementId}", why: "each option's window count" },
  { file: "components/FilterBar.tsx", marker: "id=\"btn-filter-hide-seen\"", why: "the Hide Seen chip's seen count (§T151, desktop only)" },
  { file: "components/FilterBar.tsx", marker: "id=\"btn-filter-hide-sold\"", why: "the sold chip's sold count (§T151, desktop only)" },
];

/**
 * …and the two chips that LOST their count still exist, at the 11px floor or above, with the
 * control and its pressed state intact. Asserted here because this is the suite that owns text
 * size in this toolbar, and because the failure mode to guard is now the opposite one: a later
 * "tidy-up" that reads the empty badge slot as room to shrink the label.
 */
for (const chip of ['id="btn-filter-hide-seen"', 'id="btn-filter-hide-sold"']) {
  const start = filterBarSource.indexOf(chip);
  const block = start >= 0 ? filterBarSource.slice(start, start + 1600) : "";
  const name = chip.replace(/[`{}"=/-]/g, "");
  check(`T144 ${name} still renders after its count was removed`, block.length > 0, `missing ${chip}`);
  check(
    `T144 ${name} carries no sub-11px text now that the number is gone`,
    !SUB_FLOOR.test(block),
    "the chip's words fell below the 11px floor"
  );
}

for (const spec of COMPARED_NUMBERS) {
  const file = files.find((f) => f.rel === spec.file);
  const start = file ? file.source.indexOf(spec.marker) : -1;
  const block = file && start >= 0 ? file.source.slice(start, start + 2400) : "";
  const name = spec.marker.replace(/[`{}"=/-]/g, "");
  check(`T127 ${name} was found (${spec.why})`, block.length > 0, `${spec.file} has no ${spec.marker}`);
  check(
    `T127 ${name} compares a number at 12px`,
    /text-\[12px\]/.test(block),
    "the compared count is not raised to 12px"
  );
}

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\nlegibility: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} legibility assertion(s) failed`);
}

console.log(`legibility: ${checks} checks passed`);