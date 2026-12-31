/**
 * Offline assertions for the header brand lockup (TASKS.md §T169).
 *
 * Same shape as `pageSize.test.ts` / `columns.test.ts` — pure data in, pure data out, no
 * DOM, no runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/brandLockup.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * **What it can and cannot see.** The image has no DOM harness, so three properties are
 * asserted at their nearest reachable seam:
 *
 * - *one roll per load* — the module is imported and `BRAND_LOCKUP` is read twice: a value
 *   that re-rolled per read would differ across the two reads, and it is also checked that
 *   `Math.random()` appears exactly once in the file, on the module-level constant;
 * - *the markup paints the pairing* — a source read of `App.tsx` (comments stripped, so this
 *   card's own note cannot satisfy it) showing both halves are rendered from the ONE record;
 * - *the wordmark is hidden at narrow width* — the class list carries `hidden` and a
 *   `min-[420px]:inline` release, which the browser probe in the card's Evidence table
 *   measured at 320/375/419/420 px. A suite that claimed to prove the pixel would be lying
 *   about its own reach. **§T187 RE-CUTS this**: the owner asked for the wordmark on phones
 *   too, so the pair is gone and the pin is now that the wordmark carries NO `hidden` and no
 *   breakpoint release — the browser probe re-measured the fit at 320 and 375 (overflow 0).
 *
 * **The failing-first proof.** `src/utils/brandLockup.ts` does not exist on the parent
 * (`acf6786`), so on the parent this file cannot import it at all — the red state. Mounting
 * the module on the parent image leaves the pure half green and the source-read half red,
 * because the parent's `App.tsx` still spells `古I` in a 44 px `w-11 h-11` tile, its
 * wordmark is `sr-only`, and its `index.html` loads no font at all.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BADGE_BOX_CLASSES,
  BRAND_LOCKUP,
  BRAND_PAIRING,
  LOCKUP_CONTAINER_CLASSES,
  LOCKUP_HEIGHT_CLASSES,
  LOCKUP_STACKS,
  PAIRING_THRESHOLD,
  WORDMARK_SHARED_CLASSES,
  lockupFor,
  pairingFor,
} from "./brandLockup";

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
// 1. The coin: both branches, and the boundary STATED rather than implied
// ---------------------------------------------------------------------------

equal("§T169 pairingFor(0) is Pair A", pairingFor(0), "A");
equal("§T169 pairingFor(0.1) is Pair A", pairingFor(0.1), "A");
equal("§T169 just-below-the-line (0.4999) is still Pair A", pairingFor(0.4999), "A");
equal(
  "§T169 exactly 0.5 belongs to Pair B (the boundary is stated: roll < 0.5 is A)",
  pairingFor(0.5),
  "B"
);
equal("§T169 pairingFor(0.9) is Pair B", pairingFor(0.9), "B");
equal("§T169 the threshold is 0.5", PAIRING_THRESHOLD, 0.5);
check(
  "§T169 a roll of 1 (impossible for Math.random, but not for a caller) is Pair B",
  pairingFor(1) === "B",
  "pairingFor must be total over [0, 1]"
);

// Both branches are reachable and neither is the default: over a coarse sweep of [0, 1)
// each pairing must take about half the values. This is what makes "one pairing per load"
// a coin and not a constant.
let rollsA = 0;
let rollsB = 0;
for (let i = 0; i < 100; i += 1) {
  if (pairingFor(i / 100) === "A") rollsA += 1;
  else rollsB += 1;
}
equal("§T169 a 100-step sweep of [0,1) splits 50/50 between the pairings", [rollsA, rollsB], [50, 50]);

// ---------------------------------------------------------------------------
// 2. The class strings: the right family and size per pairing, and one record drives both
// ---------------------------------------------------------------------------

const badgeOf = (p: "A" | "B") => lockupFor(p).badgeClasses;
const wordmarkOf = (p: "A" | "B") => lockupFor(p).wordmarkClasses;

// §T184 (owner, 2026-12-28): the lockup's FINAL sizes. The ×1.25 table's four sizes
// (20 / 25 / 18.75 / 23.75) are history now; these are the values the owner signed off on
// in a scratch Chromium mockup of the real lockup.
check(
  "§T184 Pair A badge is Dela Gothic One at 29px, font-normal",
  badgeOf("A").includes("font-['Dela_Gothic_One'") &&
    badgeOf("A").includes("text-[29px]") &&
    badgeOf("A").includes("font-normal"),
  `Pair A badge was: ${badgeOf("A")}`
);
check(
  "§T184 Pair A wordmark is Zilla Slab 700 at 31.5px",
  wordmarkOf("A").includes("font-['Zilla_Slab'") &&
    wordmarkOf("A").includes("text-[31.5px]") &&
    wordmarkOf("A").includes("font-bold"),
  `Pair A wordmark was: ${wordmarkOf("A")}`
);
check(
  "§T184 Pair B badge is Hachi Maru Pop at 25px, font-bold + the 1px stroke, NOT font-normal",
  badgeOf("B").includes("font-['Hachi_Maru_Pop'") &&
    badgeOf("B").includes("text-[25px]") &&
    badgeOf("B").includes("font-bold") &&
    !badgeOf("B").includes("font-normal") &&
    badgeOf("B").includes("badge-stroke"),
  `Pair B badge was: ${badgeOf("B")}`
);
check(
  "§T184 Pair B wordmark is Young Serif 400 at 27.25px, font-normal, NOT font-bold",
  wordmarkOf("B").includes("font-['Young_Serif'") &&
    wordmarkOf("B").includes("text-[27.25px]") &&
    wordmarkOf("B").includes("font-normal") &&
    !wordmarkOf("B").includes("font-bold"),
  `Pair B wordmark was: ${wordmarkOf("B")}`
);
// §T184: no `font-black`/900 to claim more weight — Hachi Maru Pop ships only a 400 face and
// Chromium renders 700, 800 and 900 pixel-identically (measured at 29 px: ink mass 300,653
// for all three), so the stroke is the only lever past 700 and a weight token above
// `font-bold` would be a claim nothing renders.
for (const pairing of ["A", "B"] as const) {
  check(
    `§T184 Pair ${pairing} does not claim more weight than font-bold (no font-black / font-extrabold)`,
    !badgeOf(pairing).includes("font-black") && !badgeOf(pairing).includes("font-extrabold"),
    `Pair ${pairing} badge claims a weight the face cannot render: ${badgeOf(pairing)}`
  );
}

// §T184: the per-pair optical bottom offsets. They are a translate on the BADGE (the bare
// 42.5px box is invisible, so moving it moves 古i and nothing visible else) and never on the
// wordmark — `align-items: baseline` was tried in the mockup and did not move this flex child.
check(
  "§T184 Pair A badge carries translate-y-[-2.25px], and its wordmark carries no translate",
  badgeOf("A").includes("translate-y-[-2.25px]") &&
    !wordmarkOf("A").includes("translate-y-"),
  `A badge: ${badgeOf("A")} / A wordmark: ${wordmarkOf("A")}`
);
check(
  "§T184 Pair B badge carries translate-y-[-2.15px], and its wordmark carries no translate",
  badgeOf("B").includes("translate-y-[-2.15px]") &&
    !wordmarkOf("B").includes("translate-y-"),
  `B badge: ${badgeOf("B")} / B wordmark: ${wordmarkOf("B")}`
);
check(
  "§T184 the offsets are PER PAIRING: A is not B's offset and B is not A's",
  badgeOf("A").includes("translate-y-[-2.25px]") &&
    !badgeOf("A").includes("translate-y-[-2.15px]") &&
    badgeOf("B").includes("translate-y-[-2.15px]") &&
    !badgeOf("B").includes("translate-y-[-2.25px]"),
  `A: ${badgeOf("A")} / B: ${badgeOf("B")}`
);

// The two halves CANNOT disagree: whatever the module rolled, the record it hands the
// markup names one pairing and both halves come from that pairing's stack.
check(
  "§T169 the live lockup's badge and wordmark come from the SAME pairing",
  BRAND_LOCKUP.badgeClasses === badgeOf(BRAND_PAIRING) &&
    BRAND_LOCKUP.wordmarkClasses === wordmarkOf(BRAND_PAIRING),
  `rolled ${BRAND_PAIRING}: badge ${BRAND_LOCKUP.badgeClasses} / wordmark ${BRAND_LOCKUP.wordmarkClasses}`
);
const otherPairing = BRAND_PAIRING === "A" ? "B" : "A";
check(
  "§T169 the live lockup names none of the OTHER pairing's families",
  [LOCKUP_STACKS[otherPairing].badge, LOCKUP_STACKS[otherPairing].wordmark].every(
    (stack) =>
      !BRAND_LOCKUP.badgeClasses.includes(stack) &&
      !BRAND_LOCKUP.wordmarkClasses.includes(stack)
  ),
  `rolled ${BRAND_PAIRING} but the record mentions ${otherPairing}'s stack`
);
check(
  "§T169 the lockup names exactly one pairing (a probe can log the roll once)",
  BRAND_LOCKUP.pairing === BRAND_PAIRING &&
    (BRAND_LOCKUP.pairing === "A" || BRAND_LOCKUP.pairing === "B"),
  `pairing was ${BRAND_LOCKUP.pairing}`
);
equal(
  "§T169 lockupFor is pure: the same pairing yields the same record",
  lockupFor(BRAND_PAIRING),
  BRAND_LOCKUP
);

// §T149's self-hosted CJK face is NOT dropped: it is the offline backstop for 古, so it is
// named in BOTH badge stacks — after the display face (which must win when it loads) and
// before the system JP faces and generic `serif` (which must lose when it does not).
for (const pairing of ["A", "B"] as const) {
  const badge = badgeOf(pairing);
  const display = pairing === "A" ? "Dela_Gothic_One" : "Hachi_Maru_Pop";
  check(
    `§T169 Pair ${pairing} badge keeps §T149's FuruIndexMonogram as the offline CJK backstop`,
    badge.includes("FuruIndexMonogram"),
    `Pair ${pairing} badge dropped the local subset: ${badge}`
  );
  check(
    `§T169 Pair ${pairing} names the display face first, FuruIndexMonogram second, generic serif last`,
    badge.indexOf(display) >= 0 &&
      badge.indexOf(display) < badge.indexOf("FuruIndexMonogram") &&
      badge.indexOf("FuruIndexMonogram") < badge.indexOf("serif"),
    `Pair ${pairing} stack order was: ${badge.slice(0, 220)}`
  );
}

// ---------------------------------------------------------------------------
const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = resolve(here, "..");
const repoRoot = resolve(here, "..", "..");

const stripComments = (source: string): string =>
  source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^[ \t]*\/\/.*$/gm, "");

const moduleSource = stripComments(readFileSync(resolve(here, "brandLockup.ts"), "utf8"));
const appJsx = stripComments(readFileSync(resolve(srcRoot, "App.tsx"), "utf8"));
const indexHtml = readFileSync(resolve(repoRoot, "index.html"), "utf8");
const indexCss = readFileSync(resolve(srcRoot, "index.css"), "utf8");

const homeButton = appJsx.match(/<button[^>]*id="btn-header-home"[\s\S]*?<\/button>/);
const homeMarkup = homeButton ? homeButton[0] : "";
const homeInner = homeMarkup.replace(/^<button[^>]*>/, "").replace(/<\/button>$/, "");
const homeOpenTag = homeMarkup.slice(0, homeMarkup.indexOf("<span"));

// 3. The owner's numbers x1.25: 42.5x42.5 badge, 12.5px gap, 15px before the Scan
//    button, shrink-0 — and the button carries no vertical padding
//
// The follow-up (owner, 2026-12-26) is "Make it Bigger by 25%, remove vertical padding in
// tile bar". Both halves are pinned here because they interact: with the old `p-1` the
// 42.5px badge would have made the lockup line 50.5px, and only `py-0` brings it back to the
// `min-h-12` floor. Asserting the badge size alone would let a later edit re-add the padding
// and silently push the bar outside the owner's 48-52px band.
// ---------------------------------------------------------------------------

check(
  "§T169+ the badge is a 42.5x42.5 box (34x1.25) with a 1px border and a centred flex",
  BADGE_BOX_CLASSES.includes("h-[42.5px]") &&
    BADGE_BOX_CLASSES.includes("w-[42.5px]") &&
    /\bborder\b/.test(BADGE_BOX_CLASSES) &&
    BADGE_BOX_CLASSES.includes("items-center") &&
    BADGE_BOX_CLASSES.includes("justify-center"),
  `badge box was: ${BADGE_BOX_CLASSES}`
);
check(
  "§T169+ the badge's corner radius is 7.5px (rounded-md's 6px x1.25)",
  BADGE_BOX_CLASSES.includes("rounded-[7.5px]") && !/\brounded-md\b/.test(BADGE_BOX_CLASSES),
  `badge box was: ${BADGE_BOX_CLASSES}`
);
check(
  "§T169 the badge is line-height 1 with -0.02em tracking, and cannot shrink",
  BADGE_BOX_CLASSES.includes("leading-none") &&
    BADGE_BOX_CLASSES.includes("tracking-[-0.02em]") &&
    BADGE_BOX_CLASSES.includes("shrink-0"),
  `badge box was: ${BADGE_BOX_CLASSES}`
);

// ---------------------------------------------------------------------------
// 3b. §T184 (owner, 2026-12-28) — the BARE monogram: no painted box.
//
// The owner's bare treatment is `border-color: transparent; background: none; box-shadow: none`
// and the 1px border WIDTH stays, so the 42.5px box still has a **40.5px content box** and the
// measured ink fits stay true (Dela 29 -> 37.95 x 24.00; Hachi 25 + 1px stroke -> 36.14 x 25.52).
// `border-0` would silently widen the content box to 42.5px, which is why the brief forbids it
// and why the pin below is `border` + `border-transparent` rather than "no border".
// ---------------------------------------------------------------------------
check(
  "§T184 the badge is BARE: the 42.5x42.5 footprint with a 1px transparent border (not border-0)",
  BADGE_BOX_CLASSES.includes("h-[42.5px]") &&
    BADGE_BOX_CLASSES.includes("w-[42.5px]") &&
    /\bborder\b/.test(BADGE_BOX_CLASSES) &&
    /\bborder-transparent\b/.test(BADGE_BOX_CLASSES) &&
    !/\bborder-0\b/.test(BADGE_BOX_CLASSES),
  `the bare tile lost its 1px border box (the 40.5px content box depends on it): ${BADGE_BOX_CLASSES}`
);
check(
  "§T184 the bare badge keeps the inert 7.5px radius and transition-colors (kept to avoid churn)",
  BADGE_BOX_CLASSES.includes("rounded-[7.5px]") &&
    BADGE_BOX_CLASSES.includes("transition-colors"),
  `badge box was: ${BADGE_BOX_CLASSES}`
);
check(
  "§T184 the painted box is GONE: no gradient, no slate-800/950 stops, no slate-700 border, no shadow",
  !BADGE_BOX_CLASSES.includes("bg-gradient") &&
    !BADGE_BOX_CLASSES.includes("from-slate-800") &&
    !BADGE_BOX_CLASSES.includes("to-slate-950") &&
    !BADGE_BOX_CLASSES.includes("border-slate-700/80") &&
    !/\bshadow-md\b/.test(BADGE_BOX_CLASSES),
  `a painted box is still around 古i: ${BADGE_BOX_CLASSES}`
);
check(
  "§T184 the badge no longer changes its border colour on hover (group-hover:border is a box cue)",
  !BADGE_BOX_CLASSES.includes("group-hover:border") &&
    !BADGE_BOX_CLASSES.includes("emerald-500/40"),
  `the badge still paints a hover border: ${BADGE_BOX_CLASSES}`
);

// The 1px stroke lives in `src/index.css` as a named class so the TypeScript stack names one
// token (`badge-stroke`) and the CSS owns the measurement. `paint-order: stroke fill` keeps the
// fill on top of the outline so the counters stay open.
//
// **Comments are stripped first** (§T51/§T112's rule, applied to a stylesheet): this card's own
// comment in `src/index.css` says the words *"No `font-synthesis: none` anywhere in this file"*
// while explaining why it is banned — so a plain substring search would fail on the explanation.
const indexCssCode = indexCss.replace(/\/\*[\s\S]*?\*\//g, "");
const badgeStrokeRule = (indexCssCode.match(/\.badge-stroke\s*\{[^}]*\}/) ?? [""])[0];
check(
  "§T184 src/index.css carries `.badge-stroke` with `-webkit-text-stroke: 1px currentColor`",
  badgeStrokeRule.includes("-webkit-text-stroke: 1px currentColor"),
  `no \`.badge-stroke\` rule with the 1px currentColor stroke was found: ${badgeStrokeRule || "(absent)"}`
);
check(
  "§T184 `.badge-stroke` keeps `paint-order: stroke fill` so the counters stay open",
  badgeStrokeRule.includes("paint-order: stroke fill"),
  `the .badge-stroke rule lost its paint-order: ${badgeStrokeRule || "(absent)"}`
);
check(
  "§T184 no `font-synthesis: none` anywhere in src/index.css (it would silently undo the bold)",
  !/font-synthesis\s*:\s*none/.test(indexCssCode),
  "font-synthesis: none disables the synthesised bold on Hachi Maru Pop's 400 face"
);
// And it stays out of the rest of the tree too: a `font-synthesis: none` in any stylesheet or
// in `index.html` would undo the bold just as silently as one in `src/index.css`.
check(
  "§T184 no `font-synthesis: none` in index.html either",
  !/font-synthesis\s*:\s*none/.test(indexHtml),
  "font-synthesis: none in index.html would disable the synthesised bold"
);
check(
  "§T169+ the badge->wordmark gap is 12.5px (10px x1.25) and the lockup never squishes",
  LOCKUP_CONTAINER_CLASSES.includes("gap-[12.5px]") &&
    LOCKUP_CONTAINER_CLASSES.includes("shrink-0"),
  `lockup container was: ${LOCKUP_CONTAINER_CLASSES}`
);
check(
  "§T169+ there are 15px (12px x1.25) between the wordmark and the Scan button, desktop only",
  LOCKUP_CONTAINER_CLASSES.includes("md:mr-[15px]"),
  `lockup container was: ${LOCKUP_CONTAINER_CLASSES}`
);
check(
  "§T169+ the button carries NO vertical padding (py-0), whatever horizontal padding it keeps",
  /\bpy-0\b/.test(homeOpenTag) &&
    !/\bp-1\b/.test(homeOpenTag) &&
    !/\bpy-(?:0\.[5-9]|1|2|3|4)\b/.test(homeOpenTag),
  `#btn-header-home still pads vertically, so the 42.5px badge pushes the line past 48px: ${homeOpenTag.slice(-200)}`
);
check(
  "§T169+ the button keeps its -my-1 so the 42.5px badge cannot raise the line above min-h-12",
  /(?:^|\s)-my-1\b/.test(homeOpenTag) && !/(?:^|\s)-m-1\b/.test(homeOpenTag),
  `#btn-header-home lost the negative vertical margin, so min-h-12 no longer clips the line: ${homeOpenTag.slice(-200)}`
);
check(
  "§T169 the wordmark is nowrap, line-height 1 and painted in a light token",
  WORDMARK_SHARED_CLASSES.includes("whitespace-nowrap") &&
    WORDMARK_SHARED_CLASSES.includes("leading-none") &&
    WORDMARK_SHARED_CLASSES.includes("text-slate-100"),
  `wordmark shared half was: ${WORDMARK_SHARED_CLASSES}`
);

// ---------------------------------------------------------------------------
// 4. §T187 RE-CUT: the wordmark is VISIBLE at EVERY width, phones included
//
// §T169 pinned the opposite pair — `hidden` + `min-[420px]:inline`, so `display: none`
// below 420 px and `display: inline` at and above it. The owner, 2026-12-29: *"add full
// wordmark next to the monogram, i think there's space even in the mobile vesion."* The
// release is DROPPED rather than lowered to another breakpoint, because the measurement
// says there is no width that needs one: on the built bundle at 320 px the row holds the
// lockup (211.28 px Pair A / 206.89 px Pair B including the button's `px-1`), the 8 px gap
// and the 42 px burger inside its 300 px inner width with 38.7 / 43.1 px of slack and
// `document.documentElement.scrollWidth - innerWidth` **0** (the card's Evidence table).
//
// So the pin is RE-CUT, not deleted: the class list must carry NO hiding class and NO
// breakpoint release, so a later edit cannot quietly put the wordmark back behind a
// breakpoint — and the badge keeps its own "never hidden" pin below (it always had it).
// ---------------------------------------------------------------------------
check(
  "§T187 the wordmark is NOT hidden at any width (no bare `hidden` — the 420px pin is re-cut)",
  !/(?:^|\s)hidden(?:\s|$)/.test(WORDMARK_SHARED_CLASSES),
  `the wordmark is hidden again below a breakpoint: ${WORDMARK_SHARED_CLASSES}`
);
check(
  "§T187 the wordmark carries NO breakpoint release (no min-[…]:inline anywhere in the list)",
  !/min-\[/.test(WORDMARK_SHARED_CLASSES) && !/(?:^|\s)(?:sm|md|lg|xl|2xl):inline(?:\s|$)/.test(WORDMARK_SHARED_CLASSES),
  `a breakpoint-gated display class is back on the wordmark: ${WORDMARK_SHARED_CLASSES}`
);
check(
  "§T187 the wordmark's two halves still render one span, and neither pairing adds a hiding class",
  (["A", "B"] as const).every(
    (pairing) =>
      !/(?:^|\s)hidden(?:\s|$)/.test(wordmarkOf(pairing)) &&
      !/min-\[|max-\[/.test(wordmarkOf(pairing))
  ),
  `a pairing's wordmark class list hides the wordmark: A=${wordmarkOf("A")} / B=${wordmarkOf("B")}`
);
check(
  "§T169 the badge is NOT hidden at any width (it stays reachable at 320px)",
  !/\bhidden\b/.test(BADGE_BOX_CLASSES) && !/max-\[/.test(BADGE_BOX_CLASSES),
  `the badge carries a hiding class: ${BADGE_BOX_CLASSES}`
);

// ---------------------------------------------------------------------------
// 5. One roll per load — no storage, no second Math.random()
// ---------------------------------------------------------------------------

equal(
  "§T169 Math.random() is called exactly once in the module",
  (moduleSource.match(/Math\.random\(\)/g) ?? []).length,
  1
);
check(
  "§T169 that one call is the module-level pairing constant, not a function body",
  /export const BRAND_PAIRING: BrandPairing = pairingFor\(Math\.random\(\)\);/.test(
    moduleSource
  ),
  "the roll is not the module-level BRAND_PAIRING constant"
);
check(
  "§T169 the roll is per page load only: no storage, no cookie, no fetch",
  !/localStorage|sessionStorage|document\.cookie|fetch\(|indexedDB/.test(moduleSource),
  "the pairing is persisted or fetched somewhere, and the owner asked for a per-load flip"
);

// Reading the constant twice must yield the same record: a value that re-rolled on read
// would differ here, which is exactly the bug a component-body Math.random() produces.
const firstRead = BRAND_LOCKUP;
const secondRead = BRAND_LOCKUP;
check(
  "§T169 the live lockup does not re-roll between reads",
  firstRead.badgeClasses === secondRead.badgeClasses &&
    firstRead.wordmarkClasses === secondRead.wordmarkClasses &&
    firstRead.pairing === secondRead.pairing,
  "BRAND_LOCKUP changed between two reads, so a re-render could flip the pairing"
);

// ---------------------------------------------------------------------------
// 6. The lockup as RENDERED (§T169): badge 古i + painted wordmark, one hit target
//
// Source reads, comments stripped (§T51/§T112's rule), because this card's own note beside
// the markup quotes the strings it wrote. `navigation.test.ts` re-cuts §T149's four pins on
// their own; these are the properties new to this card.
// ---------------------------------------------------------------------------

check(
  "§T169 the lockup is rendered inside #btn-header-home (one hit target)",
  homeInner.includes("BRAND_LOCKUP.containerClasses") ||
    homeInner.includes("LOCKUP_CONTAINER_CLASSES"),
  "the lockup container is not inside the home button"
);
check(
  "§T169 the monogram is 古i (lowercase i)",
  homeInner.includes("古i"),
  `the badge text is not 古i. Inner markup: ${homeInner.slice(0, 240)}`
);
check(
  "§T169 the wordmark reads FuruIndex and is PAINTED, not sr-only",
  /<span[^>]*>\s*FuruIndex\s*<\/span>/.test(homeInner) &&
    !/<span className="sr-only">FuruIndex<\/span>/.test(homeInner),
  "the wordmark is still sr-only, so the owner's painted wordmark did not ship"
);
check(
  "§T169 both halves read the ONE module record (badge, wordmark, container)",
  /className=\{BRAND_LOCKUP\.badgeClasses\}/.test(homeInner) &&
    /className=\{BRAND_LOCKUP\.wordmarkClasses\}/.test(homeInner) &&
    /className=\{BRAND_LOCKUP\.containerClasses\}/.test(homeInner),
  `a half builds its own class list instead of reading BRAND_LOCKUP. Inner: ${homeInner.slice(0, 400)}`
);
check(
  "§T169 nothing in App.tsx rolls the coin a second time",
  !/Math\.random\(\)/.test(appJsx),
  "App.tsx calls Math.random() itself, so a re-render can flip the pairing"
);
check(
  "§T169 the accessible name is stable: the aria-label stays, the painted text does not become the name",
  /aria-label="Go to the listings feed"/.test(homeMarkup) ||
    /aria-label="FuruIndex — go to the listings feed"/.test(homeMarkup),
  "the button lost its aria-label, so the name would now be the visible strings"
);

// ---------------------------------------------------------------------------
// 7. The fonts (§T169 A): four families, display=swap, and the §T149 guarantee INVERTED
//
// §T149 pinned `!fonts.gstatic.com` / `!fonts.googleapis.com` — the CDN was forbidden
// because a logo that needs the network to look broken is a defect. §T169 reverses that for
// the four display faces, on the owner's instruction, and this block pins the reversal so
// it is a RECORDED decision rather than a silent one. What is *not* given up is the glyph:
// the badge stack still names §T149's local subset for 古, which is why the @font-face
// below is still asserted to exist and still asserted to be local.
// ---------------------------------------------------------------------------
check(
  "§T169 index.html preconnects to both Google font hosts",
  /<link[^>]+rel="preconnect"[^>]+href="https:\/\/fonts\.googleapis\.com"/.test(indexHtml) &&
    /<link[^>]+rel="preconnect"[^>]+href="https:\/\/fonts\.gstatic\.com"[^>]*crossorigin/.test(
      indexHtml
    ),
  "index.html is missing one of the two preconnect tags"
);
const cssHref = (indexHtml.match(/https:\/\/fonts\.googleapis\.com\/css2\?[^"]+/) ?? [""])[0];
check(
  "§T169 index.html loads one stylesheet carrying all four families",
  ["Dela+Gothic+One", "Zilla+Slab:wght@700", "Hachi+Maru+Pop", "Young+Serif"].every(
    (family) => cssHref.includes(family)
  ) && /rel="stylesheet"/.test(indexHtml),
  `the Google stylesheet href is missing a family or the stylesheet link: ${cssHref}`
);
check(
  "§T169 the stylesheet asks for display=swap (a missing face shows fallback text, not nothing)",
  cssHref.includes("display=swap"),
  "display=swap is absent, so a slow or blocked face would hide the lockup instead of falling back"
);
check(
  "§T169 §T149's no-CDN guarantee is DELIBERATELY reversed (recorded, not silent)",
  /fonts\.googleapis\.com/.test(indexHtml),
  "index.html no longer reaches a font CDN, so this card's reversal was silently undone"
);
check(
  "§T169 the @font-face for 古 is still LOCAL — the offline backstop the reversal kept",
  /@font-face/.test(indexCss) &&
    indexCss.includes("FuruIndexMonogram") &&
    indexCss.includes("./fonts/furuindex-monogram.woff2") &&
    !/src:[^;]*fonts\.(gstatic|googleapis)\.com/.test(indexCss),
  "the local 古 subset was deleted or now resolves through a CDN, so the badge can paint tofu offline"
);
const fontFaceRange = (indexCss.match(/unicode-range:\s*([^;]+);/i) ?? ["", ""])[1].toLowerCase();
check(
  "§T169 the @font-face range still carries 古 (U+53e4)",
  fontFaceRange.includes("u+53e4"),
  `the @font-face no longer covers 古: ${fontFaceRange}`
);
check(
  "§T175 the range NOW carries the lowercase i (U+69): the badge is 古i, not 古I",
  // §T149's subset was built for 古I, so it held `I` (U+49) and not `i` (U+69), and §T169
  // left that alone: the CJK half came from the local file and the Latin half was the
  // display face, or — with the face blocked — whatever system Latin serif the OS has. That
  // was a shape difference, never tofu, but it meant the offline badge was two typefaces.
  // §T175 re-cut the file for 古 + i, so this check is §T169's inverted one turned back: it
  // now asserts U+69 IS present instead of asserting it is absent.
  /(^|,)\s*u\+69\s*(,|$)/.test(fontFaceRange),
  `the range still does not claim the lowercase i, so offline it falls back to a system serif: ${fontFaceRange}`
);
check(
  "§T175 the range no longer claims capital I (U+49): the badge renders 古i and nothing else",
  // The badge text is `古i` (src/App.tsx) and no other element names this face, so a glyph
  // for `I` is dead weight — measured, keeping it makes the file 1,144 bytes against 1,068.
  // Dropped deliberately, and pinned so it does not creep back in unnoticed.
  !/(^|,)\s*u\+49\s*(,|$)/.test(fontFaceRange),
  `the range claims U+49, which nothing renders in this face: ${fontFaceRange}`
);

// The @font-face range is an assertion about the stylesheet; the woff2's own cmap is an
// assertion about the FILE. §T169's defect was exactly that the two were allowed to describe
// different alphabets — the range said U+53E4 + U+49 while the badge painted 古i. So the
// file is read off disk and its bytes are pinned, and the range is checked as the duplicate
// declaration it is: the cmap of a woff2 is not readable without a font library (and this
// repo takes no new dependency for one), so the byte count and the source of the file are
// pinned here and the cmap itself is proved in the browser probe (the card's Evidence table)
// and by `fc-query src/fonts/furuindex-monogram.woff2` -> `20 69 53e4`.
const monogramBytes = readFileSync(resolve(srcRoot, "fonts", "furuindex-monogram.woff2"));
check(
  "§T175 the woff2 on disk is 1,068 bytes (T149's 1,056-glyph file re-cut, +12 bytes)",
  monogramBytes.byteLength === 1068,
  `src/fonts/furuindex-monogram.woff2 is ${monogramBytes.byteLength} bytes, not the 1,068 §T175 shipped`
);
check(
  "§T175 the woff2 is a real WOFF2 container (signature 'wOF2'), not an HTML error page",
  monogramBytes.subarray(0, 4).toString("latin1") === "wOF2",
  `the first four bytes were ${JSON.stringify(monogramBytes.subarray(0, 4).toString("latin1"))}`
);

// The check that would have caught §T169 in the first place, and the one §T175 exists to
// make green: read the badge's OWN painted text out of `App.tsx`, take every code point it
// contains, and require the @font-face range to cover all of them. Nothing is hardcoded —
// change the monogram to 古x and this goes red until the range and the file follow it — so
// the range can no longer describe a different alphabet from the one the badge paints.
//
// §T169's backstop property is asserted in the SAME breath, because the range is only half
// of it: a covered range is worthless if the face has fallen out of the stack. Both pairings
// must still name `FuruIndexMonogram` between the display face and generic `serif`.
const badgeText = (appJsx.match(/className=\{BRAND_LOCKUP\.badgeClasses\}>([^<]*)</) ?? ["", ""])[1].trim();
const badgeCodePoints = [...badgeText].map((ch) => ch.codePointAt(0) ?? 0);
const rangeCodePoints = new Set(
  (indexCss.match(/unicode-range:\s*([^;]+);/i) ?? ["", ""])[1]
    .split(",")
    .map((token) => token.trim().toUpperCase().replace(/^U\+/, ""))
    .map((hex) => Number.parseInt(hex, 16))
    .filter((n) => Number.isInteger(n))
);
check(
  "§T175 the badge's own text is 古i (read from App.tsx, not assumed)",
  badgeText === "古i" && badgeCodePoints.join(",") === "21476,105",
  `the badge rendered ${JSON.stringify(badgeText)} -> code points ${badgeCodePoints.join(",")}`
);
check(
  "§T175 EVERY code point the badge paints is inside the @font-face range (古 and i)",
  badgeCodePoints.length === 2 && badgeCodePoints.every((cp) => rangeCodePoints.has(cp)),
  `the range ${JSON.stringify([...rangeCodePoints].map((n) => "U+" + n.toString(16).toUpperCase()))} does not cover the badge's ${JSON.stringify(badgeCodePoints.map((n) => "U+" + n.toString(16).toUpperCase()))}`
);
// §T184: the bare design needs NO inner span. The badge is transparent, so translating the
// badge translates 古i and nothing visible else; a span inside it would be a second element
// that §T175's range check cannot see (it reads the badge's own text, and `<span>` would stop
// matching that regex — which is why this check is independent of the one above).
check(
  "§T184 the badge's text is still DIRECTLY inside the badge span (no inner span was added)",
  badgeText === "古i" && !/<span[^>]*>古i/.test(homeInner),
  `the badge wrapped 古i in another element, so the translate or the range check can drift: ${homeInner.slice(0, 260)}`
);
check(
  "§T175 both pairings still name FuruIndexMonogram between the display face and generic serif",
  (["A", "B"] as const).every((pairing) => {
    const stack = LOCKUP_STACKS[pairing].badge;
    const display = pairing === "A" ? "Dela_Gothic_One" : "Hachi_Maru_Pop";
    const displayAt = stack.indexOf(display);
    const monogramAt = stack.indexOf("FuruIndexMonogram");
    const serifAt = stack.indexOf("serif");
    return displayAt >= 0 && monogramAt >= 0 && serifAt >= 0 && displayAt < monogramAt && monogramAt < serifAt;
  }),
  "a badge stack no longer has display -> FuruIndexMonogram -> serif, so the offline backstop is unreachable"
);

// ---------------------------------------------------------------------------
// 8. The bar's height: the min-height literals, not the tile, decide it
//
// The badge shrank 44 -> 34 px, which changes the *button's* intrinsic height (34 + 2x4 px
// of padding = 42). Measured, that let the lockup line fall from 52 px to 44 px — *under* the
// owner's 48 px floor — so the button's own floor moved with the design: `min-h-11` (44 px)
// became `min-h-12` (48 px), which puts the line at 48 px exactly and leaves the header at
// 57/65 px, unchanged. The row's own `min-h-14 md:min-h-16` is the floor that keeps the
// bar. Neither is re-tuned here: the measured bar was 57 px at 320-639 and 65 px at 640+
// before this card and is the same after it, which the card's Evidence table records
// against the owner's 48-52 px target rather than claiming the target was met by this
// change. What the pins below forbid is a later edit "tidying" the floor away, which is
// the one way a 34 px badge could drag the row down.
// ---------------------------------------------------------------------------
const headerRow = appJsx.match(
  /className=\{`w-full px-2\.5 sm:px-4 \$\{selectedTab === DEFAULT_DESTINATION \? "[^"]+" : "[^"]+"\}/
);
check(
  "§T169 the header row keeps its min-height literals (min-h-14 md:min-h-16 on the feed)",
  headerRow !== null &&
    headerRow[0].includes('"min-h-14 md:min-h-16"') &&
    headerRow[0].includes('"min-h-16 md:min-h-20"'),
  `the header row's min-height literals moved: ${headerRow ? headerRow[0] : "not found"}`
);
check(
  "§T169 the home button declares the 48px floor the shrunken badge needs (min-h-12)",
  /\bmin-h-12\b/.test(homeOpenTag) && !/\bmin-h-11\b/.test(homeOpenTag),
  `#btn-header-home is not min-h-12, so the line is not held at the owner's 48px floor. Tag: ${homeOpenTag.slice(-220)}`
);
check(
  "§T169 the button's own gap no longer spaces the lockup's two halves",
  !/\bgap-4\b/.test(homeOpenTag),
  `the button still carries gap-4, which would override the 10px the owner asked for: ${homeOpenTag.slice(-220)}`
);

// ---------------------------------------------------------------------------
// 8b. §T187 (owner, 2026-12-29): the burger's height IS the monogram's height
//
// *"make the burger menu the heigh of the monogra text as well. it's off balance"*. The
// burger button took its height from `py-1.5` + a `w-4 h-4` icon and measured **30 px**
// against the **42.5 px** badge on the built bundle (icon-only at <640 and `Menu`-labelled
// at ≥640 alike), so the row read off balance. The fix is ONE constant, not two copies of
// 42.5 (§T140/§T143): `LOCKUP_HEIGHT_CLASSES` is what `BADGE_BOX_CLASSES` builds
// its `h-[42.5px]` from AND what `#btn-app-menu` renders, so
// the two cannot drift apart again. The pins below read both out of the SOURCE (and out of
// the class lists the module exports), which is the nearest seam this suite has: the suite
// cannot see a layout, and the card's Evidence table carries the probe that measured the
// rendered 42.5 px on both.
// ---------------------------------------------------------------------------
check(
  "§T187 the lockup's height is published as ONE token (h-[42.5px])",
  LOCKUP_HEIGHT_CLASSES === "h-[42.5px]",
  `LOCKUP_HEIGHT_CLASSES was ${JSON.stringify(LOCKUP_HEIGHT_CLASSES)}`
);
check(
  "§T187 the badge box builds its height from that token, not from a second literal",
  BADGE_BOX_CLASSES.includes(LOCKUP_HEIGHT_CLASSES) &&
    moduleSource.includes("`flex ${LOCKUP_HEIGHT_CLASSES}"),
  `the badge no longer reads LOCKUP_HEIGHT_CLASSES: ${BADGE_BOX_CLASSES}`
);
// Read the burger's own opening tag out of App.tsx (comments already stripped). The
// button is multi-line, so the tag is sliced from `id="btn-app-menu"` to the `<Menu` child.
const menuButton = appJsx.match(/<button[^>]*id="btn-app-menu"[\s\S]*?<\/button>/);
const menuMarkup = menuButton ? menuButton[0] : "";
const menuMenuIconAt = menuMarkup.indexOf("<Menu");
const menuOpenTag = menuMenuIconAt > 0 ? menuMarkup.slice(0, menuMenuIconAt) : "";
check(
  "§T187 the burger button renders the SAME height token as the badge (§T140/§T143 one source)",
  menuOpenTag.includes("${LOCKUP_HEIGHT_CLASSES}") &&
    /import \{[^}]*LOCKUP_HEIGHT_CLASSES[^}]*\} from "\.\/utils\/brandLockup"/.test(appJsx),
  `#btn-app-menu does not render LOCKUP_HEIGHT_CLASSES (or App.tsx does not import it): ${menuOpenTag.slice(-260)}`
);
check(
  "§T187 the burger no longer derives its height from py-1.5 (which measured 30px)",
  /(?:^|\s)py-1\.5(?:\s|`)/.test(menuOpenTag) === false,
  `#btn-app-menu still pads vertically, so its height is content-derived again: ${menuOpenTag.slice(-260)}`
);
// Both sides' rendered height, read off the strings the module hands the markup: the badge's
// `h-[…px]` and the burger's `LOCKUP_HEIGHT_CLASSES`. Equal for BOTH pairings, so a pairing
// that ever spoilt its height fails here.
for (const pairing of ["A", "B"] as const) {
  const badgeHeight = (badgeOf(pairing).match(/(?:^|\s)h-\[(\d+(?:\.\d+)?)px\]/) ?? ["", ""])[1];
  const burgerHeight = (LOCKUP_HEIGHT_CLASSES.match(/h-\[(\d+(?:\.\d+)?)px\]/) ?? ["", ""])[1];
  check(
    `§T187 Pair ${pairing}: the badge's height and the burger's height are the SAME number (${burgerHeight} px)`,
    badgeHeight !== "" && badgeHeight === burgerHeight && burgerHeight === "42.5",
    `badge=${badgeHeight || "(none)"} px vs burger=${burgerHeight || "(none)"} px (Pair ${pairing})`
  );
}
// The burger's other properties are NOT this card's to touch (Out of scope): its width, its
// horizontal padding, its border/colour, its `Menu` icon and its `hidden sm:inline` label all
// stay byte-identical, and the id/ARIA trio is pinned separately by `phoneLayout.test.ts`.
// The only padding utilities the burger may carry are its own `px-3`: a `py-*`/`p-*` back on
// the tag would re-derive the height the explicit token now owns (the `py-1.5` this card removed).
const menuPaddings = (menuOpenTag.match(/(?:^|\s)(p[xytb]?-\d+(?:\.\d+)?)/g) ?? []).map((s) => s.trim());
check(
  "§T187 the burger keeps px-3, rounded-lg, text-xs, font-semibold, border and transition-colors",
  ["px-3", "rounded-lg", "text-xs", "font-semibold", "border", "transition-colors"].every((token) =>
    menuOpenTag.includes(token)
  ),
  `the burger's own classes changed beyond its height: ${menuOpenTag.slice(-260)}`
);
check(
  "§T187 the burger's ONLY padding utility is px-3 (no py-*, no p-* — the height is the token)",
  menuPaddings.length === 1 && menuPaddings[0] === "px-3",
  `padding utilities on #btn-app-menu: ${JSON.stringify(menuPaddings)}`
);
// The header row must NOT grow. Measured without this margin: the compact wrapper's two
// stacked lines (title block + its 8 px `gap-2`) went 40 → 42.5 px and the header grew
// 57 → 59.5 px at 640–767 px only. `-my-1` pulls the button's margin box back to 40.5 px,
// the same 40 px floor the home button's own `-my-1` (§T169) already sets — so the pin is
// that the burger carries the SAME negative vertical margin, not a new number.
check(
  "§T187 the burger carries -my-1 (the §T169 precedent) so the header row does NOT grow",
  /(?:^|\s)-my-1(?:\s|`)/.test(menuOpenTag) &&
    /(?:^|\s)-my-1(?:\s|`)/.test(homeOpenTag),
  `the burger lost its -my-1, so the 640–767 px header grows 57 -> 59.5: ${menuOpenTag.slice(-260)}`
);
check(
  "§T187 the burger keeps its Menu icon (w-4 h-4) and its hidden sm:inline label",
  /<Menu className="w-4 h-4" \/>/.test(menuMarkup) &&
    /<span className="hidden sm:inline">Menu<\/span>/.test(menuMarkup),
  `the burger lost its icon or its label: ${menuMarkup.slice(0, 260)}`
);
check(
  "§T187 the burger keeps its id and its aria trio (no move, no rename)",
  menuMarkup.includes('id="btn-app-menu"') &&
    menuMarkup.includes('aria-haspopup="menu"') &&
    menuMarkup.includes("aria-expanded={isMenuOpen}") &&
    menuMarkup.includes('aria-controls="app-menu"'),
  "the trigger lost its id or one of aria-haspopup/expanded/controls"
);

// ---------------------------------------------------------------------------
// 9. One heading, one name — §T149's invariants that this card must NOT take
// ---------------------------------------------------------------------------
check(
  "§T169 exactly one <h1> in App.tsx", 
  (appJsx.match(/<h1[\s>]/g) ?? []).length === 1,
  "App.tsx no longer holds exactly one <h1>"
);
check(
  "§T169 the <h1> still carries aria-label=\"FuruIndex\"",
  /<h1[^>]*aria-label="FuruIndex"/.test(appJsx),
  "the page's one heading lost its name"
);

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} checks FAILED:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log(`brandLockup: ${checks} checks passed`);