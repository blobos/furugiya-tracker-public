/**
 * Offline assertions for the compact card's restored save button (TASKS.md §T159).
 *
 * Same shape as `footerPager.test.ts` — pure reads of the JSX files, no DOM:
 *
 *     npm run test:utils        # npx tsx src/utils/compactSaveButton.test.ts
 *
 * ## The owner's words (verbatim)
 *
 * > "the save listings button are missing from the listing thumbnails, okay to
 * > not have in mobile. but need in desktop."
 *
 * ## The failing-first proof
 *
 * On the parent (`main` @ `fc51f94`) `ListingCompactCard` has no watchlist prop at
 * all (props end at `onOpenDetail`), its root is a single `<a>` covering the whole
 * tile, and `App.tsx` threads nothing watchlist-related into it — the button that
 * `0dae09b` deleted (`id={`btn-compact-watch-${item.id}`}`) is gone from the default
 * view while Grid (`btn-watch-`) and List (Bookmark) keep theirs. Every restored-
 * behaviour check below is red there.
 *
 * ## What the card became, pinned here
 *
 * 1. Desktop-only restore: `App` passes `showSave={!compactOnly}` (the one §T143
 *    seam) plus `isWatchlisted` / `onToggleWatchlist` to the compact card ONLY —
 *    never to ListingCard / ListingRow, which already render their buttons at
 *    every width.
 * 2. Structural fix for the button-inside-an-anchor trap: the card root is a
 *    `<div>` (keeping `compact-card-<id>` and every surface class), the clickable
 *    area is a sibling inset `<a className="absolute inset-0">` under the chips /
 *    overlay, and the save `<button>` is a sibling AFTER that anchor at `z-20`.
 *    No interactive content is nested in a link (invalid HTML), and clicking save
 *    cannot navigate or open the detail modal — the anchor is not an ancestor.
 * 3. The button copies `ListingCard`'s shape: `w-8 h-8` (32 px, above WCAG 2.5.8's
 *    24 px floor), `aria-label` flips Save to / Remove from watchlist (state is
 *    never carried by colour alone), `Bookmark` filled when saved.
 * 4. Scope lock: no seen toggle is (re)added to the compact card, no other
 *    control; `btn-compact-watch-` renders exactly once.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = resolve(here, "..");

let checks = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail = "") => {
  checks += 1;
  if (!condition) failures.push(`${label}${detail ? ` -- ${detail}` : ""}`);
};

const blankKeepingNewlines = (text: string): string => text.replace(/[^\n]/g, "");
const stripComments = (source: string): string =>
  source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, blankKeepingNewlines)
    .replace(/\/\*[\s\S]*?\*\//g, blankKeepingNewlines)
    .replace(/^[ \t]*\/\/.*$/gm, "");

const card = stripComments(
  readFileSync(resolve(srcRoot, "components/ListingCompactCard.tsx"), "utf8")
);
const app = stripComments(readFileSync(resolve(srcRoot, "App.tsx"), "utf8"));
check("T159 both sources were read", card.length > 1000 && app.length > 1000, "a source file is missing");

const countOccurrences = (source: string, needle: string): number =>
  source.split(needle).length - 1;

// ---------------------------------------------------------------------------
// 1. The restored button: inside the showSave guard, bound to onToggleWatchlist
// ---------------------------------------------------------------------------

const btnAt = card.indexOf("btn-compact-watch-");
const guardAt = card.indexOf("{showSave && (");
const btnBlock = btnAt < 0 ? "" : card.slice(Math.max(0, btnAt - 900), btnAt + 1400);

check(
  "T159 §1 the save button exists under the restored pre-deletion id",
  btnAt > 0 && /id=\{`btn-compact-watch-\$\{item\.id\}`\}/.test(card),
  "no btn-compact-watch-<id> render in ListingCompactCard"
);
check(
  "T159 §1 ...and it renders exactly once",
  countOccurrences(card, "btn-compact-watch-") === 1,
  `found ${countOccurrences(card, "btn-compact-watch-")} renders`
);
check(
  "T159 §1 the button is inside the showSave guard (a phone renders no button)",
  guardAt >= 0 && guardAt < btnAt && card.includes("onToggleWatchlist(item.id)"),
  "the button is not guarded by showSave or not bound to onToggleWatchlist(item.id)"
);
check(
  "T159 §1 the three props are declared (the ListingCard shape)",
  /isWatchlisted: boolean/.test(card) &&
    /onToggleWatchlist: \(id: string\) => void/.test(card) &&
    /showSave: boolean/.test(card) &&
    /isWatchlisted,/.test(card) &&
    /onToggleWatchlist,/.test(card) &&
    /showSave/.test(card.slice(card.indexOf("export const ListingCompactCard"), card.indexOf("}) => {"))),
  "isWatchlisted / onToggleWatchlist / showSave prop(s) missing or not destructured"
);
check(
  "T159 §1 clicking save toggles the watchlist and opens nothing else",
  /const handleWatchlistClick = \(e: React\.MouseEvent\) => \{[\s\S]{0,300}onToggleWatchlist\(item\.id\);/.test(card) &&
    btnBlock.includes("onClick={handleWatchlistClick}"),
  "the button's handler does not call onToggleWatchlist(item.id)"
);


// ---------------------------------------------------------------------------
// 2. Structural shape: button is NOT nested inside the anchor
// ---------------------------------------------------------------------------

const anchorAt = card.indexOf("<a");
const anchorTagEnd = card.indexOf(">", anchorAt);
const anchorTag = anchorAt < 0 ? "" : card.slice(anchorAt, anchorTagEnd + 1);
const anchorCloseAt = card.indexOf("</a>", anchorAt);

check(
  "T159 §2 the card root is a <div> keeping the compact-card-<id> hook",
  /return \(\s*<div[\s\S]{0,600}id=\{`compact-card-\$\{item\.id\}`\}/.test(card),
  "the root is still the single <a> (or lost its compact-card id)"
);
check(
  "T159 §2 the clickable area is a sibling inset anchor",
  anchorAt > 0 && anchorTag.includes('className="absolute inset-0"'),
  "no <a className=\"absolute inset-0\"> sibling anchor"
);
check(
  "T159 §2 the button is not nested inside that anchor (no interactive-in-link)",
  anchorCloseAt > anchorAt && btnAt > anchorCloseAt && !anchorTag.includes("btn-compact-watch"),
  "the save button sits between <a> and </a> or inside the anchor tag"
);
check(
  "T159 §2 the inset anchor keeps the tile's link behaviour",
  anchorTag.includes("href={item.itemUrl}") &&
    anchorTag.includes('target="_blank"') &&
    anchorTag.includes("onClick={handleCardClick}") &&
    anchorTag.includes("onAuxClick={handleCardAuxClick}"),
  "the sibling anchor lost href/target/click handling"
);
check(
  "T159 §2 the save button rides above the anchor at z-20",
  /absolute[\s\S]{0,80}z-20/.test(btnBlock) || /z-20/.test(btnBlock),
  "the button is not positioned at z-20 over the inset anchor"
);

// ---------------------------------------------------------------------------
// 3. The button's face: ListingCard's wording, a >=24px hit box, state in words
// ---------------------------------------------------------------------------

check(
  "T159 §3 the aria-label flips between Save to / Remove from watchlist",
  btnBlock.includes('isWatchlisted ? "Remove from watchlist" : "Save to watchlist"'),
  "the accessible name does not flip with the saved state"
);
check(
  "T159 §3 the title carries the same wording (ListingRow's pair)",
  btnBlock.includes('title={isWatchlisted ? "Remove from watchlist" : "Save to watchlist"}'),
  "the title wording drifted from the other two views"
);
check(
  "T159 §3 the icon is ListingCard's Bookmark, filled only when saved",
  btnBlock.includes("<Bookmark") && btnBlock.includes("isWatchlisted ? 'fill-current' : ''"),
  "the Bookmark icon / fill-current state is gone"
);
check(
  "T159 §3 the hit box is ListingCard's w-8 h-8 (32px, above the 24px WCAG floor)",
  btnBlock.includes("w-8 h-8") && btnBlock.includes("rounded-full"),
  "the button shrank below the sibling card's 32px box"
);

// ---------------------------------------------------------------------------
// 4. App wiring: showSave={!compactOnly} to the compact card and no other
// ---------------------------------------------------------------------------

const compactAt = app.indexOf("<ListingCompactCard");
const compactBlock = compactAt < 0 ? "" : app.slice(compactAt, app.indexOf("/>", compactAt));
const gridAt = app.indexOf("<ListingCard");
const gridBlock = gridAt < 0 ? "" : app.slice(gridAt, app.indexOf("/>", gridAt));
const rowAt = app.indexOf("<ListingRow");
const rowBlock = rowAt < 0 ? "" : app.slice(rowAt, app.indexOf("/>", rowAt));

check(
  "T159 §4 App passes all three props to the compact card, showSave from compactOnly",
  compactBlock.includes("isWatchlisted={isWatchlisted(item, watchlist)}") &&
    compactBlock.includes("onToggleWatchlist={handleToggleWatchlist}") &&
    compactBlock.includes("showSave={!compactOnly}"),
  "the compact render site is missing a watchlist prop"
);
check(
  "T159 §4 showSave is passed exactly once in App (to the compact card only)",
  countOccurrences(app, "showSave={!compactOnly}") === 1 &&
    countOccurrences(app, "showSave=") === 1 &&
    !gridBlock.includes("showSave") &&
    !rowBlock.includes("showSave"),
  "showSave leaked to ListingCard/ListingRow or the compact site dropped it"
);
check(
  "T159 §4 the other two views keep their own watchlist wiring untouched",
  gridBlock.includes("isWatchlisted={isWatchlisted(item, watchlist)}") &&
    gridBlock.includes("onToggleWatchlist={handleToggleWatchlist}") &&
    rowBlock.includes("isWatchlisted={isWatchlisted(item, watchlist)}") &&
    rowBlock.includes("onToggleWatchlist={handleToggleWatchlist}"),
  "ListingCard/ListingRow lost their watchlist props"
);

// ---------------------------------------------------------------------------
// 5. Scope lock: save only — no seen toggle or other control returns
// ---------------------------------------------------------------------------

check(
  "T159 §5 no seen/quick button is (re)added to the compact card",
  !card.includes("btn-compact-seen") && !/btn-compact-[a-z]*seen/.test(card),
  "a seen button came back with the save button"
);
check(
  "T159 §5 the photograph and the decorative chips/overlay let pointer events through to the anchor",
  countOccurrences(card.replace(/pointer-events-none/g, ""), "pointer-events-none") === 0 &&
    (card.match(/pointer-events-none/g) || []).length >= 4,
  "a sibling painted over the inset anchor is swallowing the tile's clicks"
);
check(
  "T159 §5 the compact card renders exactly one button (the save one)",
  countOccurrences(card, "<button") === 1,
  `the compact card renders ${countOccurrences(card, "<button")} buttons, expected the one save button`
);

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`compactSaveButton: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} compactSaveButton assertion(s) failed`);
}

console.log(`compactSaveButton: ${checks} checks passed`);
