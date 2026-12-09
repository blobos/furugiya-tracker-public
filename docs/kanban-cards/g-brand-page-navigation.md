# Card G — Brand Links & Pulls is one long scroll with no way back to the top

**STATUS:** CONSUMED BY T115 — built and closed 2026-12-03 on branch `feat/t115-brand-page-navigation`. The card is `docs/tasks/T115.md`; read it with `python3 scripts/task-log.py --show T115`. This file stays where it is (the `TASKS.md` references to its path are the audit trail; see `README.md`), and it is no longer a brief.

**PRE-ASSIGNED NUMBER:** T115 (allocated by the Kanban agent per `CONTRIBUTING.md` §10; the §3 row was written at closure, per §T107)

**PRIORITY:** P3 (frontend only: one sticky bar, one fixed button, one pure module + its suite)

**TASK TYPE:** FRONTEND (navigation inside one page — **no behaviour change, no new endpoint, no
`python_app/` file**)

**FOLLOWS:** §T106 (which named the page `Brand Links & Pulls` and is the card that found this),
§T100 (the six-rows-per-brand rebuild that made the page long), §T86 / §T73 (the `GET /api/brands`
read the pills must reuse, never a compiled list), §T81 (the last card to move feed chrome — the
pattern for *toolbar vs. bulk action*, reused here), §T46 (the wrap-don't-overflow rule at 375px),
§T41 (one component rendered twice, the precedent for a control that exists at both ends of a list).

---

## What is wrong, measured

After §T100 every brand on the page is a card of **six platform rows**, and after §T106 the page is
called **Brand Links & Pulls**. The list is `GET /api/brands` filtered to `is_active`, i.e. the live
catalogue — **51 active brands** as last measured (`TASKS.md:10142`: `GET /api/brands` → `200`, **51
active** rows), and §T86's whole point is that the number grows whenever the user adds a brand.

So the page is **~51 cards × 6 rows = ~306 rows** of dense, two-line-each markup
(`src/App.tsx:3591-3597`: `px-4 py-2 flex flex-col sm:flex-row`). Two measured consequences:

1. **There is no way to jump to a brand.** The only narrowing control is a free-text filter
   (`src/App.tsx:3472-3478`) — useful when you know the spelling, useless when you want to *browse*
   the catalogue, and it **unmounts** every card it does not match, so you cannot even flick through
   the list at speed.
2. **There is no way back to the top.** The page's own controls — the filter box
   (`src/App.tsx:3469`) and the explanatory line at `:3481` — are at the top and **nothing is
   `sticky`**: `grep -n 'sticky' src/App.tsx` → **0 hits**, and the `<header>` at `src/App.tsx:2874`
   is not sticky either, so once you have scrolled to `bazzstore` on the 40th brand the burger menu
   is off-screen and the way back to *any* control is a manual scroll of the whole page.

**Neither complaint is a correctness bug** — every control that exists still works, and the rows are
right. What is wrong is that a 300-row page ships no navigation, so the two things a user does most
often on it (reach a brand; go back up) are the two things it does not offer.

**The user's own words, 2026-11-30:** *"in the brand direct links, i'm thinking either collapsible
brands or a pills that scroll to brand and a button to scroll back to top that's always in frame.
I'm leaning towards the latter, of course when new brands are added it'll have to appear here too."*

## The decision is already made — build the second option

| candidate | verdict |
| --- | --- |
| **collapsible brand cards** | **REJECTED.** Collapsing is a *second* thing that unmounts rows, on top of the filter box that already does; it does not help you *find* a brand (you still read 51 headers), and six rows per card is not enough content to be worth hiding. It also fights §T85/§T104's pull state: a collapsed card would have to say *out loud* that a platform pull is running inside it, i.e. a new badge and a new failure mode. |
| **a scroll-to-brand pill row + a scroll-back-to-top button** | **CHOSEN — the user's own lean ("I'm leaning towards the latter").** A pill is a one-click jump, it doubles as an index of what the catalogue *contains*, and the list is already fetched. |

**Do not re-open this.** The user picked option two on 2026-11-30; the card exists to implement it,
not to re-argue it. What this card *must* get right is the constraint the user attached to it:
**"when new brands are added it'll have to appear here too."**

## "New brands have to appear here too" — already true, if you do not break it

This is the one hard constraint, and it is why the pills must be **derived**, never stored:

- The page already lists the **live catalogue**: `catalogBrands` (`src/App.tsx:2706-2713`) is
  `brandSource.rows` — one read of `GET /api/brands` (§T86) — filtered to `is_active`, narrowed by the
  filter box. `brandSource` is refetched on **entering the page** and again after a successful
  Brands-page write via `brandsRevision` (`src/App.tsx:2753-2760`), which is how a brand added on the
  Brands page appears here without a reload today.
- So if the pills are built from **`catalogBrands`**, a new brand appears on the next render — no new
  fetch, no cache, no list to keep co-ordinated.
- The failure mode to avoid is a **second** source of brands: a `MASTER_CATALOG` import, a compiled
  array, a `localStorage` snapshot, or a pill list built once in a `useState` initialiser. Any of those
  reproduces §T86's defect on the very page §T86 was written for (`MASTER_CATALOG` was a compiled
  array the server outgrew; `grep -c '姫森' src/data/catalog.ts` → **0**).
- A brand whose `id` is absent or non-numeric already has **no stable DOM anchor**
  (`src/App.tsx:3552-3553` falls back to `catalog-brand-${brandIndex}`). A pill must be **skipped** for
  it, or the pill points at an id that changes the moment another brand is added.

**Decide and write down: are the pills filtered by the same box as the cards?** Recommended **yes** —
built from `catalogBrands`, so pills and cards can never disagree and every pill targets an `id` that
is actually on screen. A pill for a card the filter unmounted would scroll nowhere. One list, one
predicate.

## What to build

Three pieces, and the first is where the evidence lives.

### 1. A pure module: `src/utils/brandPageNav.ts` (+ `brandPageNav.test.ts`)

The page has **no DOM test runner** — `package.json` has no jsdom, vitest or testing-library; the
`check` gate is `tsc --noEmit` plus 26 `tsx` suites that assert pure data. So everything decidable
without a browser must be decided here, and `App.tsx` must only glue.

| export | why it exists |
| --- | --- |
| `brandAnchorId(brand)` | the one place `catalog-brand-<id>` is spelled. Returns `null` for a brand with no usable id, which is what lets a pill be skipped instead of pointing at a positional fallback. `App.tsx:3552-3553` must then call it, so pill and card cannot drift |
| `brandNavEntries(brands)` | the pill list: `{ id, anchorId, label, japaneseName }` per brand with a stable anchor, in the order the page renders the cards — **not** alphabetical, because the cards are not sorted and a pill that jumps "somewhere" is worse than none. The label falls back to `(unnamed brand)`, matching `App.tsx:3545` so pill and card header read the same |
| `hasDuplicateLabels(entries)` | 51 brands over 116 stored spellings (§T37/§T52) means two rows *can* read the same; a row of two identical pills is confusing. The pure predicate that says whether disambiguation is needed |
| `pillDisambiguator(entry, entries)` | the suffix decision — `''` when the label is unique, the Japanese name (or `#<id>` when that is empty) when it is not |
| `scrollTarget(anchorId)` | `null` for an empty id, so the call site has no branch to get wrong |
| `TOP_ANCHOR_ID` | the page top's DOM id, one constant shared by the scroll-to-top control and the leading pill |
| `scrollBehaviour(reducedMotion)` | `'smooth'`, or `'auto'` when the user asked for reduced motion — a **function**, so the decision is testable (see the note below) |
| `describePillRow(count)` | the row's accessible name (`Jump to one of 51 brands`), so a strip of 51 buttons is not a screen-reader dead zone |

**Reuse, do not re-decide:** the brand label fallback (`App.tsx:3545`), the platform label map
(`PLATFORM_LABELS`, `src/utils/brandPlatformRows.ts`) and the filter predicate (`catalogBrands`)
already exist. This module adds navigation *data*, not a second notion of a brand.

### 2. The sticky pill row, in `src/App.tsx`

- Rendered **above the cards**: inside `selectedTab === "catalog"` (`:3467`), after the filter box
  block (ends `:3485`), before `<div className="space-y-4">` (`:3537`).
- `position: sticky; top-0` with the page's own palette (`bg-[#11141b]/95` + `backdrop-blur-md`
  mirrors the header at `:2874`) and `overflow-x-auto` + `scrollbar-thin` — the **exact** treatment
  `FilterBar.tsx:850` already uses for a pill row, so this is the second instance of an existing
  pattern, not a new one.
- Each pill is a real `<button type="button">` (`id={`catalog-pill-<id>`}`), because Enter/Space then
  work with no key handler (§T79's lesson), and it calls the scroll helper with `brandAnchorId()`.
- **It must not cover the thing it jumps to.** A sticky bar is ~40px tall, so the card anchors need
  `scroll-mt-14` (or an equivalent offset in one place). Without it every jump lands with the brand's
  own header hidden behind the bar — a nav control that makes its target unreadable.
- **Reduced motion:** `grep -rn 'prefers-reduced-motion' src/` → **0 hits**, so there is no existing
  convention to follow. The control must pass `behavior: 'auto'` when
  `window.matchMedia('(prefers-reduced-motion: reduce)').matches`, because a 300-row smooth scroll is
  exactly the motion that setting exists to stop. Hence `scrollBehaviour()` is a function in the pure
  module — the decision is testable without a DOM.
- **Empty / loading / failed / filtered-to-nothing:** the bar renders **nothing**, because the page
  already has a sentence for each state (`:3491` loading, `:3494` failed, `:3504` empty/no match) and a
  pill row for zero brands would be a second, contradictory answer. The sole exception is the leading
  **Top** control, which is useful on any non-empty page.

### 3. Scroll back to top, "always in frame"

The user asked for *"a button to scroll back to top that's always in frame"*. Two honest shapes:

| shape | cost | note |
| --- | --- | --- |
| **leading `Top` pill in the sticky row** | free — no new fixed element, no z-index fight | it is `sticky`, so it is in frame for the whole page below the filter box. Correct, and the cheapest option |
| **a `fixed bottom-right` button** appearing after N px | one more `fixed` element and a scroll listener | `src/App.tsx:693` and `:701` are the only two `fixed z-50` elements (the menu and its backdrop), so a third needs care with the open-menu state and with a 375px viewport |

**Recommended: the leading `Top` pill**, and add the `fixed` button only if a browser check shows the
sticky bar genuinely scrolling out of frame in the real layout. Do **not** build both by default —
two "go up" controls on one page is the duplicate-affordance defect §T99 and §T102 spent two cards
deleting. Whichever is chosen must be **stated in the evidence with its reason**.

Whichever it is: it must not render while the burger menu is open (a competing `fixed` control under a
`z-50` backdrop reads as broken), it must be keyboard reachable, and it must be named
(`aria-label="Back to the top of the brand list"`).

## Tests — write them first, and they are all pure

`brandPageNav.test.ts` (wire it into `npm run test:utils`; the gate is `docker build --target check .`).
Every one must be **red on the parent**, because the module does not exist there — that is this card's
failing-first evidence, exactly as §T103's `brandsPage` block and §T84's `scanRequest` suite were:

1. **a brand with a usable id yields its anchor; a brand without one is skipped** — `brandNavEntries`
   over a list mixing `{id: 12}` with `{id: null}` / `{}` / `{id: 'x'}`; the second group yields no
   pill. *This is the constraint that keeps a new brand from breaking the row.*
2. **order is the render order, not alphabetical** — ids that sort differently from names; entries
   must follow input order, because a pill must jump to where the card **is**.
3. **a newly added brand appears with no extra input** — run on a 51-row list and again on that list
   plus a 52nd brand; the count, the last entry and its anchor all move. That is the user's *"of course
   when new brands are added it'll have to appear here too"* pinned as an assertion, not a promise.
4. **`brandAnchorId` and the card's own `id` cannot drift** — assert the card's `id` attribute in
   `App.tsx` is produced by the helper (a source read, the technique `navigation.test.ts` already uses
   on `App.tsx`, §T51's precedent). If the card starts spelling its anchor inline again, this fails.
5. **duplicate labels get a disambiguator, unique ones do not** — two rows under the same displayed
   name yield two pills whose accessible names differ; a single row gains no suffix.
6. **`scrollTarget('')` is `null`** — the call site has no branch to get wrong.
7. **reduced motion turns smooth scrolling off** — `scrollBehaviour(true) === 'auto'`,
   `scrollBehaviour(false) === 'smooth'`.
8. **the pill row is named for its size** — `describePillRow(51)` mentions the number; `describePillRow(0)`
   says "render nothing" (assert whatever contract is chosen — but assert it).
9. **a narrowed list yields fewer pills and never stale ones** — pass a filtered list, get a filtered
   row; no cached state anywhere in the module.

**Browser check (not a gate, but required evidence).** There is no DOM runner, so the sticky behaviour,
the `scroll-mt` offset and the reduced-motion path must be proven in a real browser against the built
bundle with a stubbed `GET /api/brands` (the §T41/§T51/§T54 precedent: 23/23, 21/21, 7/7 assertions).
Minimum: a pill per brand; jumping to the 40th pill leaves that brand's header **fully visible below**
the bar; the up control is reachable at both ends.

## Acceptance — the evidence table to fill in

| # | Criterion | Evidence |
| --- | --- | --- |
| (a) | a pill per brand, and clicking one lands that brand's card **below** the sticky bar | browser check measuring the card header's top edge against the bar's bottom edge |
| (b) | the row is **derived from `catalogBrands`**, not a second brand source | the new module imports no catalogue; `grep` for `MASTER_CATALOG` in the catalog block is unchanged |
| (c) | a brand added while the page is open appears in the pills | §T86's refetch path (`brandsRevision`) drives cards **and** pills; proven in the browser |
| (d) | a brand with no stable id gets no pill, and no card loses its anchor | pure test 1 + test 4 (`App.tsx` now calls `brandAnchorId()`) |
| (e) | "back to top" is always in frame, is **one** control (not two), and is named | browser check at 375 / 768 / 1440 + the `aria-label` in the source |
| (f) | reduced motion is honoured | pure test 7 + a browser run with the OS setting on |
| (g) | `docker build --target check .` green, **count UP**, new checks red on the parent | both counts pasted; `tsc --noEmit` clean |
| (h) | `scripts/sync-showcase.sh --no-push --dry-run` exit **0** | pasted. `src/utils/brandPageNav.ts` is a **new private file** — confirm it carries no brand term, or add an `OVERLAYS` entry the way §T108 did for `notifierApi.ts` |
| (i) | no behaviour change | `git diff src/App.tsx` touches only the catalog view's markup and one anchor-helper call: no fetch, no route, no `python_app/` file |

**(g) is the opposite of §T106's.** That card was a rename and a **flat** count was correct. This card
*adds* controls and decision logic, so `CONTRIBUTING.md` §5 item 5 and §7's *"a behaviour change moved
the count UP"* apply in full: the count **must rise**, and the new checks must be shown **red on the
parent**.

## Out of scope

- **Collapsing the brand cards.** Rejected above, by the user's own lean. Do not add it "as well".
- **Sorting, grouping or re-ordering the brand list.** The pills mirror the render order; making either
  alphabetical is its own card with its own decision.
- **The page's filter box.** Unchanged — the pills narrow *with* it, they do not replace it.
- **Per-platform last-pulled ages** — that is card **`b`**.
- **Pull state on a pill** (a dot for "a pull is running on this brand"). Tempting, out of scope: it
  re-renders §T85/§T104's four states in a 40px pill, and `catalogPulls` is keyed by
  `(brand, platform)`, not by brand.
- **Any `python_app/` file, route or schema change.** None is needed: the list and the ids are already
  served.
- **Sticky-ing the page header or the filter box.** One sticky element is a decision; two stacked ones
  eat a 375px viewport.

## Ordering and numbering

- **Depends on:** §T100 (merged) and §T106 (merged — this card was found by it). Nothing else.
- **Independent of:** card `b`, card `d`, cards `e`/`f`. If `b` lands first it edits the **rows**; this
  card edits the **column above them**, so the merge is mechanical but not free.
- **The number is the Kanban agent's to allocate**, per `CONTRIBUTING.md` §10 and the rule in
  `docs/kanban-cards/README.md`: run `python3 scripts/number-registry.py --check` **before** cutting
  the branch, take `max + 1` over `TASKS.md` §3, and grep the candidate across `TASKS.md`,
  `CONTRIBUTING.md`, `README.md`, `RUNNING.md`, `.clinerules`, `docs/` and `git log --all`. **Do not
  assume `max + 1` alone:** §3's highest row is **T101** while **T100** has no §3 row (the standing
  `WARN §3 gap: T100`), and `T102`–`T109` all landed *above* that row — so `max + 1` over §3 names a
  number that is already taken. Read §2 and §4 as well, or trust the board's `PRE-ASSIGNED NUMBER`
  line.