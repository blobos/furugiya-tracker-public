/**
 * Offline assertions for the feed's label wording (TASKS.md §T134, re-cut by §T137).
 *
 * Same shape as `legibility.test.ts` / `bannerStats.test.ts` — pure data plus a read of the JSX
 * files, no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/feedLabels.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * ## §T134 wrote this file; §T137 re-cut it
 *
 * §T134 changed the *words* of two labels the owner could not read (`whole feed` → `all pages`,
 * `in window` → `in this view`). §T137 is the owner reading the result and saying the row carries
 * too much: `all pages` and `N/M dated` lose their pixels (their sentences move onto the Sort
 * control's `title`), and `Loaded X of Y in this view` folds into `Page N of M`'s tooltip.
 *
 * So the assertions that pinned the two now-deleted *elements* are re-cut onto the elements that
 * carry the same facts, not deleted: the property §T134 existed to protect — **no reader is left
 * without the sentence that explains a number** — is what §T137 pins, one level down the DOM.
 *
 * ## What this file can and cannot see
 *
 * The repo's image has no DOM and — because `docs/` is `.dockerignore`d — no `docs/` either. So:
 *
 * 1. **wording is asserted on the source files**, with comments stripped exactly as
 *    `legibility.test.ts` does it (both cards' notes quote the strings they moved, so a raw
 *    substring search would fail on the explanation — the §T51/§T112 rule);
 * 2. **the glossary is checked from the host only**, against `docs/reference/feed-labels.md`, and
 *    says so out loud when the directory is absent rather than passing silently.
 *
 * ## The failing-first proof (§T137)
 *
 * On `main` (`582a701`) the §T137 block below is red: `FilterBar.tsx` still renders
 * `id="sort-scope"` and `id="listed-date-coverage"`; `App.tsx` still renders `${id}-window-age`,
 * `${id}-window-collapse` and `${id}-window-delta`; and `sortControlTitle` /
 * `describeListedDateCoverage` do not exist while `PAGER_LOADED_LABEL` /
 * `PAGER_COUNT_SCOPE_LABEL` / `SORT_SCOPE_LABEL` still do (so the import fails to resolve).
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FEED_LABELS,
  THREE_COUNTS_ANSWER,
  describeListedDateCoverage,
  pagerCountTitle,
  sortControlTitle,
  sortScopeTitle,
} from "./feedLabels";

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
const repoRoot = resolve(srcRoot, "..");

/**
 * Comments are stripped before every assertion, exactly as `legibility.test.ts` does: this card's
 * own notes quote the labels it removed, so a plain substring search over the raw file would fail
 * on the explanation. Newlines inside a removed comment are preserved, so a reported line number
 * still points at the real line.
 */
const stripComments = (source: string): string => {
  const blankKeepingNewlines = (text: string): string => text.replace(/[^\n]/g, "");
  return source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, blankKeepingNewlines)
    .replace(/\/\*[\s\S]*?\*\//g, blankKeepingNewlines)
    .replace(/^[ \t]*\/\/.*$/gm, "");
};

const readSource = (rel: string): string =>
  stripComments(readFileSync(resolve(srcRoot, rel), "utf8"));

const filterBar = readSource("components/FilterBar.tsx");
const app = readSource("App.tsx");
const labelsModule = readSource("utils/feedLabels.ts");

check("T134 FilterBar.tsx was read", filterBar.length > 1000, "components/FilterBar.tsx missing");
check("T134 App.tsx was read", app.length > 1000, "App.tsx missing");

/**
 * The Sort `<select>`'s opening tag, as rendered. The slice is bounded by the file's next `/>`-free
 * `<select` boundary rather than by the first `>`, because the tag carries inline handlers
 * (`onChange={(e) => {`) whose arrow contains a `>` — the §T137 lesson that a source assertion which
 * cuts at the first `>` silently reads half a tag and then blames the code.
 */
const sortSelectTag = (() => {
  const idAt = filterBar.indexOf('id="select-sort-filter"');
  if (idAt < 0) return "";
  const open = filterBar.lastIndexOf("<select", idAt);
  if (open < 0) return "";
  const close = filterBar.indexOf(">", filterBar.indexOf("className=", open));
  return close < 0 ? "" : filterBar.slice(open, close + 1);
})();

/**
 * The pager's page label `<span id={`${id}-page`}>`, as rendered. It is where §T137 puts the tooltip
 * that replaced the `Loaded X of Y in this view` element, so the visible label and the `title` are
 * read off the same element.
 */
const pageLabelTag = (() => {
  const at = app.indexOf("id={`${id}-page`}");
  if (at < 0) return "";
  const open = app.lastIndexOf("<span", at);
  const close = app.indexOf("</span>", at);
  return open < 0 || close < 0 ? "" : app.slice(open, close + "</span>".length);
})();

// ---------------------------------------------------------------------------
// 1. §T137 asks 1 + 2: two elements lose their pixels, their sentences do not
// ---------------------------------------------------------------------------

check(
  "T137 (a) the Sort control is still the one functional element here",
  sortSelectTag.length > 0,
  'components/FilterBar.tsx no longer renders id="select-sort-filter"'
);

check(
  "T137 (a) FilterBar.tsx no longer renders the `all pages` span",
  !/id="sort-scope"/.test(filterBar),
  'id="sort-scope" is still rendered -- the owner called this row\'s volume the problem'
);

check(
  "T137 (a) FilterBar.tsx no longer renders the `n/m dated` span",
  !/id="listed-date-coverage"/.test(filterBar),
  'id="listed-date-coverage" is still rendered -- a second fraction beside the pager\'s own'
);

/**
 * **The move, not the loss.** Both sentences that lived on those two spans now hang off the Sort
 * `<select>`'s own `title`, which is reachable in **every** sort mode — so a reader who has never
 * chosen `Newest first` can still read what the counter means (the §T137 requirement).
 */
check(
  "T137 (a) the Sort select's title now carries both sentences",
  sortSelectTag.includes("sortControlTitle(") && sortSelectTag.includes("listedDateCoverage"),
  sortSelectTag.length === 0
    ? "the Sort select was not found"
    : `the sort tooltip is not composed from the scope + the dated coverage: ${sortSelectTag}`
);

check(
  "T137 (a) the Sort select still says what the current mode sorts on",
  sortSelectTag.includes("sortOption(sortBy)?.hint"),
  "the per-mode hint was dropped while appending the scope sentence"
);

equal(
  "T137 (a) the scope sentence is still the one §T93 part 3 / §T124 wrote",
  sortScopeTitle("newest"),
  "Sorted by the server across every listing the filters match — not just this page."
);
check(
  "T137 (a) the unseen-first scope sentence still names the server-side seen join",
  /seen flags live on the server/.test(sortScopeTitle("unseen-first")) &&
    /page 1/.test(sortScopeTitle("unseen-first")),
  sortScopeTitle("unseen-first")
);

/**
 * **The dated sentence, in both directions.** It may claim a number **only** in the mode where the
 * number is about the screen (`listed-desc`). In every other mode it says where that fact lives, so
 * the sentence is reachable without switching the sort first — and it never claims a dated count
 * the current mode is not showing.
 */
const listedCoverage = { dated: 165, total: 600 };
check(
  "T137 (a) the dated sentence is claimed while the listing-date sort is chosen",
  describeListedDateCoverage("listed-desc", listedCoverage).includes("165 of 600 rows on this page"),
  describeListedDateCoverage("listed-desc", listedCoverage)
);
check(
  "T137 (a) the dated sentence names the reasons a row has no date",
  /Rakuten/.test(describeListedDateCoverage("listed-desc", listedCoverage)) &&
    /2026-10-28/.test(describeListedDateCoverage("listed-desc", listedCoverage)),
  "the explanation of the fallback lost its causes"
);
check(
  "T137 (a) a fully dated page says so instead of printing `600 of 600`",
  describeListedDateCoverage("listed-desc", { dated: 600, total: 600 }) ===
    "Every row on this page carries the marketplace listing date.",
  describeListedDateCoverage("listed-desc", { dated: 600, total: 600 })
);
for (const mode of ["price-asc", "price-desc", "unseen-first", "brand-roundrobin"]) {
  check(
    `T137 (a) \`${mode}\` does not claim the page's dated count`,
    !/\d+ of \d+ rows on this page/.test(describeListedDateCoverage(mode, listedCoverage)),
    describeListedDateCoverage(mode, listedCoverage)
  );
  check(
    `T137 (a) \`${mode}\` still says where that fact lives`,
    /Newest first/.test(describeListedDateCoverage(mode, listedCoverage)),
    `nothing on the Sort control mentions the dated count in \`${mode}\``
  );
  check(
    `T137 (a) \`${mode}\`'s tooltip still carries the scope sentence`,
    sortControlTitle(mode, listedCoverage).includes(sortScopeTitle(mode)),
    sortControlTitle(mode, listedCoverage)
  );
}

// ---------------------------------------------------------------------------
// 2. §T137 asks 3 + 4: one visible fraction, both numbers in its tooltip
// ---------------------------------------------------------------------------

check(
  "T137 (b) the pager still renders its `Page N of M` label",
  /searchPagerLabel\(\{\s*total:\s*windowTotal,\s*pageSize\s*\},\s*page\s*\+\s*1\s*\)/.test(app),
  "`Page N of M` was hand-built instead of delegated to the tested helper (§T28/§T83)"
);

check(
  "T137 (b) the page label's tooltip is the counter's sentence",
  pageLabelTag.includes("title={pagerCountTitle("),
  pageLabelTag.length === 0
    ? "App.tsx no longer renders the page label span"
    : "the page label carries no tooltip, so the loaded count has no home"
);

/**
 * §T155 re-cut: the brief's condensed bottom-bar line (`<loadedCount> of <windowTotal> rows
 * this page`) prints `loadedCount` at rest **once**, bottom bar only, by the id check — the
 * direct successor to this pin, replacing the chips the footer no longer repeats. §T137's
 * property survives in its intent: no *second* at-rest counter, and the count's home is still
 * the `Page N of M` tooltip above (both bars). Pinned as: the only `{loadedCount}` print is
 * inside the `feed-pager-bottom` branch, and it happens exactly once.
 */
check(
  "T155 the only at-rest loadedCount print is the bottom bar's condensed line",
  (() => {
    const prints = app.match(/\$\{loadedCount\}/g) ?? [];
    const at = app.indexOf("${loadedCount}");
    const guarded = app.slice(Math.max(0, at - 2600), at).includes('id === "feed-pager-bottom"');
    return prints.length === 1 && guarded;
  })(),
  "a loaded counter prints at rest outside the bottom bar's condensed line — §T137 moved it into the tooltip"
);

/**
 * **Both numbers survive in the tooltip**, and the page too: §T137's whole point is that the tooltip
 * states *both* halves plus which page the reader is on, in one sentence, so that a narrower
 * reading (`just show the page number`) cannot silently delete the loaded count.
 */
const pagerTitle = pagerCountTitle(598, 51403, "Page 3 of 86");
check(
  "T137 (b) the pager tooltip carries BOTH numbers",
  /\b598\b/.test(pagerTitle) && /51,?403/.test(pagerTitle),
  pagerTitle
);
check("T137 (b) the pager tooltip carries the page", /\bPage 3 of 86\b/.test(pagerTitle), pagerTitle);
check(
  "T137 (b) the pager tooltip says what each half counts",
  /browser/i.test(pagerTitle) && /other pages/i.test(pagerTitle),
  "the tooltip states two numbers without saying what either is"
);
check(
  "T137 (b) the pager tooltip does not use the code's word for the set",
  !/window/i.test(pagerTitle),
  `${JSON.stringify(pagerTitle)} says "window" -- the word §T134 took off the screen`
);
check(
  "T137 (b) the pager tooltip is honest when the server has not answered",
  /\?/.test(pagerCountTitle(12, null)) && /has not answered/.test(pagerCountTitle(12, null)),
  pagerCountTitle(12, null)
);
check(
  "T137 (b) a page that holds the whole result does not promise other pages",
  !/other pages/.test(pagerCountTitle(541, 541, "Page 1 of 1")),
  pagerCountTitle(541, 541, "Page 1 of 1")
);
/**
 * §T134's answer to *"why do the halves differ"* is not rewritten while the label moves: the
 * mundane reason (a page is smaller than the view it pages) is the whole point of the sentence.
 */
check(
  "T137 (b) the loaded half keeps §T134's answer to `why do the halves differ`",
  /one page at a time/.test(pagerCountTitle(541, 1193)),
  pagerCountTitle(541, 1193)
);

// ---------------------------------------------------------------------------
// 3. §T137 ask 4: no dead export left behind for a later card to mistake for live
// ---------------------------------------------------------------------------

for (const dead of ["PAGER_LOADED_LABEL", "PAGER_COUNT_SCOPE_LABEL", "SORT_SCOPE_LABEL"]) {
  check(
    `T137 (d) \`${dead}\` is gone from utils/feedLabels.ts`,
    !new RegExp(`\\b${dead}\\b`).test(labelsModule),
    `${dead} is still exported -- a dead export is how a later card mistakes a removed thing for a live one`
  );
  check(
    `T137 (d) \`${dead}\` is imported nowhere`,
    !new RegExp(`\\b${dead}\\b`).test(filterBar) && !new RegExp(`\\b${dead}\\b`).test(app),
    `${dead} is still imported by a rendered file`
  );
}

/**
 * The words the deleted constants carried are still reachable, in the tooltip that replaced them:
 * `Loaded`, `in this view`'s replacement `in this browser`, and the two numbers.
 */
check(
  "T137 (d) the words that replaced the constants are still reachable, in the tooltip",
  /in this browser/.test(pagerCountTitle(541, 1193)) && /oaded/.test(pagerCountTitle(541, 1193)),
  pagerCountTitle(541, 1193)
);

// ---------------------------------------------------------------------------
// 4. The glossary exists, and every label it names is still rendered
// ---------------------------------------------------------------------------

/**
 * **This half needs the host, and says which mode it is in.** `docs/` is `.dockerignore`d — the
 * Dockerfile's own comment gives the reason: the card bodies quote private brand evidence and never
 * enter the image — so inside `docker build --target check` the directory is genuinely absent.
 *
 * - **no `docs/` directory at all** -> this is the image; the glossary cannot be read here, so the
 *   suite prints `SKIPPED` and counts nothing. Failing would be a gate nobody can turn green from
 *   inside the image, which is how a gate gets switched off (§T109's own argument).
 * - **`docs/` present but `feed-labels.md` missing** -> somebody deleted the deliverable; that
 *   fails, and it is the case this card is actually asserting.
 */
const docsDir = resolve(repoRoot, "docs");
const glossaryPath = resolve(docsDir, "reference", "feed-labels.md");
const canSeeDocs = existsSync(docsDir);
const glossaryExists = existsSync(glossaryPath);
const glossary = glossaryExists ? readFileSync(glossaryPath, "utf8") : "";

if (canSeeDocs) {
  check(
    "T134 (e) docs/reference/feed-labels.md exists",
    glossaryExists,
    "no glossary at docs/reference/feed-labels.md — the owner asked for an explanation, not only a label edit"
  );
}

if (glossaryExists) {
  /**
   * Every label the toolbar and the pager actually render is named in the glossary. The list is
   * `FEED_LABELS`, so a label added to the code and not to the document fails here — which is the
   * drift that actually happens, in the direction it happens.
   */
  const unnamed = FEED_LABELS.filter((entry) => !glossary.includes(entry.label)).map(
    (entry) => entry.label
  );
  equal("T134 (e) the glossary names every label the toolbar and pager render", unnamed, []);

  /**
   * And the reverse: the glossary does not document a label the code has stopped rendering. That is
   * the §T137 defect in the document — §T134's glossary documented `all pages` and
   * `Loaded … in this view` as **visible** labels, and this card made them tooltips.
   */
  const missingAnchor = FEED_LABELS.filter(
    (entry) => !readFileSync(resolve(srcRoot, entry.file), "utf8").includes(entry.anchor)
  ).map((entry) => `${entry.label} -> ${entry.file}`);
  equal("T134 (e) every documented label's anchor is still in the code", missingAnchor, []);

  /**
   * **§T130's re-cut, checked instead of assumed.** The document may *explain* a deletion but may
   * not list the deleted thing as live — which is why this looks for a live-label shape
   * (`| \`Indexed\` |`) rather than the bare word.
   */
  check(
    "T134 (e) the glossary does not list the deleted `Indexed` chip as a live label",
    !FEED_LABELS.some((entry) => entry.label === "Indexed") && !/\|\s*`Indexed`\s*\|/.test(glossary),
    "the glossary documents a chip §T129 deleted"
  );

  check(
    "T134 (e) the glossary states, in words, what the header shows now",
    /New \(24h\)/.test(glossary) && /Price Drops/.test(glossary) && /Last pull/.test(glossary),
    "the glossary does not describe the three chips the header actually renders after §T130"
  );

  check(
    "T134 (e) the glossary answers the three-counts question in the code's own sentence",
    glossary.includes(THREE_COUNTS_ANSWER),
    "the glossary's one-sentence answer drifted from THREE_COUNTS_ANSWER"
  );

  check(
    "T134 (e) the glossary says why loaded < total is normal",
    /page size/i.test(glossary) && /normal|expected|not a missing row/i.test(glossary),
    "the glossary does not explain the mundane reason the two halves differ"
  );

  check(
    "T134 (e) the glossary gives a file:line for its claims",
    /`?src\/(App\.tsx|components\/FilterBar\.tsx):\d+/.test(glossary),
    "no file:line citation found — every claim in the glossary needs one"
  );

  /**
   * **§T137's own document check.** A glossary that still describes `all pages` and
   * `Loaded … in this view` as things printed on the row is the defect §T118 found in the README: a
   * document that disagrees with the screen. The phrases may still be *explained* — they are the
   * history of the wording — but the document must describe the row §T137 left.
   */
  check(
    "T137 (e) the glossary describes the row as §T137 left it",
    /Showing all time/.test(glossary) && /Showing last 30 days/.test(glossary),
    "the glossary does not name the toggle's two labels as §T137 worded them"
  );
  check(
    "T137 (e) the glossary does not list `all pages` as a visible label",
    !/\|\s*\**`?all pages`?\**\s*\|/.test(glossary),
    "the glossary still has an `all pages` row — that span is gone from the toolbar"
  );
  check(
    "T137 (e) the glossary says the loaded count is in a tooltip now",
    /tooltip/i.test(glossary) && /Page N of M/.test(glossary),
    "the glossary does not say where the loaded count went"
  );
}

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`feedLabels: ${failures.length} of ${checks} check(s) FAILED\n`);
  for (const failure of failures) console.error(`  - ${failure}`);
  console.error(
    `\n(glossary half: ${
      glossaryExists
        ? "checked against docs/reference/feed-labels.md"
        : "SKIPPED -- docs/ is not in this image"
    })`
  );
  process.exit(1);
}

console.log(`feedLabels: ${checks} checks passed`);
console.log(
  `  glossary half: ${
    glossaryExists
      ? "checked against docs/reference/feed-labels.md"
      : "SKIPPED -- docs/ is dockerignored, so this run cannot see it"
  }`
);