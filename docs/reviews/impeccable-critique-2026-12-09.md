# Design critique — Furugiya Index feed (`http://127.0.0.1:8080/`)

**Date:** 2026-12-09 · **Card:** §T127 (Part C) · **Nature of this document: READ-ONLY ANALYSIS**

> ⚠️ **DEGRADED: single-context (no sub-agent tool exposed in this session)**
>
> The playbook requires Assessment A (design review) and Assessment B (detector + browser
> evidence) to run as two isolated sub-agents. This session exposes no sub-agent/Task tool, so
> the playbook's own fallback applies: **read `critique-rubric.md` and run Assessment A inline,
> then Assessment B, then synthesise** (`critique.md` § "Assessment Orchestration", the
> *"If and only if sub-agents are unavailable"* clause). A and B were therefore not isolated;
> A was finished and scored **before** B's detector output was read, which is the closest the
> single-context path can get to the isolation the rule wants.
>
> Also degraded, and for a different reason: `impeccable` is **not signed in**
> (`impeccable status` → `Not signed in`), so the account-gated commands (`health`, `journeys`,
> Pro rules) refuse. None of them were needed: every number below comes from the detector's
> free tier, `foundations`, and a real browser.
>
> **Nothing in this document was acted on.** No code changed as a result of it. Every item is a
> candidate follow-up card.

---

## What was actually run (reproducible)

| Step | Command | Result |
| --- | --- | --- |
| Detector, live page | `~/.impeccable/bin/0.1.36/impeccable detect http://127.0.0.1:8080/` | **0 findings**, exit 0 |
| Detector, control | `~/.impeccable/bin/0.1.36/impeccable detect http://127.0.0.1:8080/legacy` | **4 findings** (proves the scan works) |
| Foundations | `~/.impeccable/bin/0.1.36/impeccable foundations .` | **6 of 17** in place |
| Browser | Playwright 1.62 driving Chromium 1255 at **375×700** and **1280×900** | see measurements below |

The detector's 0 is genuine and is *not* a clean bill of health for layout: the tool's own text
says it does not judge layout, and it reads only the page you point it at. `/legacy` was scanned
to prove the binary still detects (it reports `#ffffff on #d97706` 3.2:1, an overused font, and a
1.1:1 pixel-contrast layer there). `/` is clean **because of this card's legibility pass**, which
is why the before/after is 30 → 0.

---

## Design Health Score

| # | Heuristic | Score | Key issue → the fix that earns the next point |
| --- | --- | --- | --- |
| 1 | Visibility of System Status | 4 | Every async thing says something: pager `Loaded N of M in window`, `Data: 40 days`, per-platform `mercari 412/36601` chips, scan progress with platform name, §T123 rate-refresh outcome in words. Nothing observed silent. |
| 2 | Match System / Real World | 3 | `Data: 40 days` is data-speak; `whole feed` and `Indexed` are internal register. The search placeholder ("title or Japanese keyword") is honest. **F6 → 4** |
| 3 | User Control and Freedom | 4 | Escape closes the menu and the modal; `Clear` in search; `Clear all` in the filter panel; the §T111 Undo beside Mark-all-seen; wrap-not-hide on the chips. |
| 4 | Consistency and Standards | 3 | One currency control (§T113), one filter dropdown (§T81), one Mark-all-seen component (§T71). But the platform pill row scrolls horizontally while §T115b decided *wrap* for the Brands page pill row. **F3 → 4** |
| 5 | Error Prevention | 3 | Disabled states are honest; the search debounce says `searching…`; §T126 marks a built-in fallback rate instead of inventing one. Nothing destructive is one click. |
| 6 | Recognition Rather Than Recall | 2 | **Ten** controls in the feed toolbar at one decision point, plus **six** toggle chips; the currency setting lives in the burger menu, a different surface from the currency button that reads it. **F2, F5 → 3+** |
| 7 | Flexibility and Efficiency | 3 | Bulk mark-seen, page sizes to 2,000, keyboard Escape, per-platform filters. No keyboard shortcut for the two things a power user does constantly (search focus, jump to page). **F10 → 4** |
| 8 | Aesthetic and Minimalist Design | 4 | The above-the-fold area is banner + toolbar + feed with no hero title and no third title (§T51/§T112 history). No decorative clutter found. |
| 9 | Error Recovery | 3 | Errors are plain and local: `row.message`, `role="alert"` on failure, §T105's per-row pull outcome. The one gap is the `ErrorBoundary` copy. |
| 10 | Help and Documentation | 1 | No help surface at all. Tooltips exist and are unusually good, but a tooltip is not documentation: a first-timer cannot find out what "Only Detailed" *means* without hovering. **F9 → 2** |
| **Total** | | **30/40** | **Good** (75%) |

Cognitive load: **3 of 8 checklist items fail** → *moderate* (address soon).
- ✗ **Minimal choices** — 10 toolbar controls and 6 chips at one decision point (>4).
- ✗ **Chunking** — the toolbar groups search · brand · sort · scope · coverage · currency · view · cols in one band; only the filter chips and the bulk action are visually separated.
- ✗ **Progressive disclosure** — every filter is always on screen by an explicit owner decision
  (§T81: *"Don't need to toggle hiding active filters, always show them"*). Recorded, not faulted:
  the checklist and §T81 disagree, and §T81 wins.

---

## Design Specificity Verdict

**Assessment A.** This is a *specific* interface, not a category-interchangeable one. Three things
could not be lifted into another product unchanged: the **JPY-base currency pair** with its
explicit rate (`HK$ HKD @ 0.0487 /¥`) and its built-in-fallback marking; the **per-platform
`loaded/window` chips** that keep "this page" and "this window" as two separate numbers; and the
**sold-state grammar** — struck price, no badge on the grid, badge only where there is no photo
to cover (§T61). The dark, low-chrome surface is the weakest part of the identity: it is a
competent dark dashboard and it would survive being dropped into a different aggregator.

**Assessment B (deterministic).** Before this card: 30 findings, 3 rules — 25 ×
`undersized-ui-text`, 3 × `low-contrast` (`#62748e` = Tailwind `slate-500`, 3.76:1 on `#131722`
and 4.10:1 on `#0b0c10`), 2 × `tiny-text`. After: **0**. The detector's own limits matter here —
it flagged nothing about the six-chip row, the 10-control toolbar, the single `h1`, or the
unlabelled search field; those came from the browser probe, not the tool.

---

## Overall Impression

The feed's *information design* is well above average for a personal aggregator: every number is
attributed to a scope, states are stated in words before colour, and the cards distinguish "this
page" from "everything matching". The single biggest opportunity is **not visual** — it is that
the machine-readable layer (link names, the search field's label, a 16px-tall real button) has
not kept up with the visible layer, which is unusually thoughtful.

## What's Working

1. **Scope honesty.** `Loaded 600 of 52,474 in window` next to `mercari 412/36601` never lets a
   page-scoped number masquerade as a total. Most dashboards fail this.
2. **Words before colour.** The sold chip, the scan-state tag (`never scanned` / `scanned · 0 rows`),
   the stale-pull sentence, and the §T126 fallback marking all state the claim in text. A
   colour-blind or greyscale reader loses nothing.
3. **One control per setting.** The §T113/§T121/§T51 history removed duplicate currency controls,
   duplicate rate statements, and duplicate bulk actions. The toolbar is dense but not redundant.

---

## Priority Issues

**[F1 · P1] The only route back to the feed is a 16 px-tall button.**
*Measured:* `#btn-header-home` computes to **113 × 16 px** — the `<h1>` constrains the button's
box; the 44×44 JDF tile inside it is `aria-hidden`. The button does have an accessible name
(`aria-label="Go to the listings feed"`, plus `title`), so a screen reader is not lost. A
keyboard/motor user aiming at a 113×16 strip, and a touch user at 375 px, both are.
*Fix:* let the button own its height (`h-11` on the button, `contents`/`min-w-0` on the `<h1>`).
The box changes; the name does not.
*Suggested command:* `/impeccable harden`

**[F2 · P1] The search field has no label — a placeholder is its only name.**
*Measured:* `searchHasLabel: false`; `#input-listings-search` carries `placeholder` and no
`aria-label`, `aria-labelledby`, or wrapping `<label>`. It is the one control in the toolbar with
no programmatic name.
*Why it matters:* the placeholder vanishes the moment a character is typed, so a screen-reader
user loses the field's purpose mid-entry; placeholder-only labelling fails "Labels or
Instructions" (WCAG 2.1 AA 3.3.2).
*Fix:* an `sr-only` `<label for="input-listings-search">`, leaving the placeholder as the hint it
is. Zero visible change.
*Suggested command:* `/impeccable harden`

**[F3 · P1] The platform pill row hides 594 px behind an invisible scrollbar.**
*Measured at 375×700:* the container is `overflow-x: auto`, `scrollWidth 957` vs `clientWidth 363`
→ **594 px hidden**, and `scrollbarWidth 0` (no visible bar). Seven pills; two or three visible.
*Why it matters:* this contradicts the owner's own §T115b ruling (*"can we add have it wrap
around instead of horizontal scroll bar"*) made for the Brands page pill row in this same app. A
user at 375 px cannot tell that Bazzstore and Vector Park are reachable at all — an out-of-sight
control is the "hidden filter" §T81 was written to abolish.
*Fix:* the §T115b treatment (wrap) applied to `#tab-platform-*`. **This is a layout change and
needs the owner's ruling** — it is listed here, not done.
*Suggested command:* `/impeccable layout`

**[F4 · P2] Tab order starts below the toolbar.**
*Measured:* the first six Tab stops from the top of the document are `Next ›` → page-size select
→ `Last 30 days` → feed card link → card link → card link. The header, the search box and the
toolbar are all reached *after* the pager and the cards. There is no skip link (`skipLink: 0`).
*Why it matters:* a keyboard user must Tab through the feed to reach search.
*Fix:* a `Skip to search` / `Skip to the feed` pair of skip links. The cheap, zero-layout half.
*Suggested command:* `/impeccable harden`

**[F5 · P2] Ten controls at one decision point, and the currency setting is on another surface.**
*Measured:* `toolbarControls: 10` in the row that holds search; plus `platformPills: 7`; plus
`chipCount: 6` in the toggle row below (`Hide Seen`, `Only Detailed`, `Sold shown`,
`Price Drops`, `New (24h)`, `Saved Watchlist`).
*Why it matters:* Cowan's revised working-memory limit is 4. Ten is a scan, not a decision. The
currency *target* is set in the burger menu while the currency *toggle* reads it in the toolbar —
two surfaces for one value.
*Fix:* group the four view controls (view mode, columns, sort scope, coverage) under one trigger,
the way §T81 already did for categories/conditions/sizes. **Layout change — needs an owner
ruling.** Moving the currency control back is explicitly NOT proposed (§T113 chose the menu).
*Suggested command:* `/impeccable layout`

---

## Persona Red Flags

**Sam (accessibility-dependent: screen reader + keyboard).** Tabs six times before reaching the
toolbar (F4). Reaches the search box and hears an unnamed text field (F2). Meets a 113×16 button
as the only route back to the feed (F1). The two sibling toggle chips expose their state
differently: `#btn-filter-hide-no-condition` and `#btn-filter-hide-sold` carry `aria-pressed`,
while `#btn-filter-price-drop` does not — same gesture, different announcement. Every control
probed has a visible focus indicator (`outline-style: auto` on 6 of 7); the exception is
`#input-listings-search`, whose computed `outline-style` is `none` and which signals focus only by
changing its border colour.

**Alex (impatient power user).** No keyboard shortcut reaches search or the next page; Escape works
on the menu and the listing modal. Page sizes to 2,000 exist, which is the real power feature. The
`+` / `-` column buttons are **20 × 20 px** and `#input-compact-columns` is **48 × 21 px** — under
the 24×24 WCAG 2.2 target minimum.

**Casey (distracted mobile, 375×700).** The page is **28,454 px tall** at the default 600 rows per
page, so an interruption costs a scroll position unless the browser restores it. Primary
navigation (the burger) is top-right, outside the thumb zone. The platform filter row hides 594 px
(F3). The bulk action IS in the footer as well as the toolbar (§T71), so that half is solved.

---

## Minor Observations

1. **`Data: 40 days`** (now 12 px) is the only place the app says "Data:" — its own tooltip says
   `Retained inventory`. Two registers for one fact.
2. **`whole feed`** (now 11 px) is internal shorthand for "sorted across every matching listing".
   The tooltip says it properly; the label does not.
3. **`Indexed` / `New Today` / `Price Drops` / `Last pull`** in the stat row (11 px) are clear; the
   numbers beside them carry the colour. Nothing to change.
4. **Only one `<h1>` on the whole page** — the header wordmark. The feed, the cards, the Brands page
   and the Notifier panel add no `h2`. A screen-reader heading list is one item long, so there is no
   way to jump between sections.
5. **`#input-compact-columns` is 48×21 px** and the `+`/`-` buttons are 20×20 px — under the WCAG
   2.2 24×24 target minimum.
6. **`/nope-not-a-route` returns `{"detail":"Not Found"}`** — FastAPI's JSON default, not a page.
   That is the `not-found-page` foundations gap, observed rather than inferred.
7. **Foundations: 6 of 17.** In place: no secrets, a README that runs, design tokens, reduced
   motion, only real packages, infrastructure as code. Missing: `no-generic-ai-patterns`,
   `not-found-page`, `app-icons`, `social-previews`, `legal-pages`, `ci-runs-tests`,
   `dependency-scanning`, `error-tracking`, `no-giant-files`, `current-dependencies`.
   (The brief quoted `5 of 16` for 0.1.36; this run measured **6 of 17** — the catalog has since
   gained the two dependency rules and `no-secrets` passes.)

---

## Where this critique disagrees with the detector, and where it defers to the owner

- **The detector's `low-contrast` and `tiny-text` findings were real and are fixed** (§T127 Part A).
  No false positives there.
- **The detector under-reports.** It found nothing about F1–F5 because those are DOM/ARIA and layout
  facts, not text-size or colour facts. Treat a 0 as "no text-size or contrast defects", not as
  "no defects".
- **Decisions this critique does NOT propose reverting.** The findings are recorded; the owner has
  already chosen otherwise:
  - §T106's menu name; §T113's currency control *in the menu* (F5 records the distance as a cost, it
    does not ask for the control to move back); §T115b's wrap-don't-scroll (F3 asks for it to be
    **applied** to the pill row, not undone); §T120's CAPTCHA stance; §T121's pill removal.
  - §T81's *"always show the filters"* is why the cognitive-load checklist fails "progressive
    disclosure". The checklist and §T81 disagree; **§T81 is the decision** and the checklist item is
    recorded as overruled.
  - §T46's measured control-row geometry and §T115's capped sticky bar are treated as constraints,
    not as findings.

---

## What I would do next, in priority order

1. **Give the search field a real label** (F2). `sr-only` `<label>`, no visible change. P1, no owner
   decision required. Pin it in the §T127 suite, which already reads this file.
2. **Fix the header button's box, not its claim** (F1). 113×16 → ≥44 px tall; the word stays. P1,
   no owner decision required (it changes the box, not the identity).
3. **Apply §T115b's wrap to the platform pill row** (F3). P1, **needs the owner's ruling** because it
   reflows a row §T46 measured.
4. **Add skip links, and say why the tab order starts at the pager** (F4). P2, no owner decision.
5. **Group the four view controls under one trigger** (F5). P2, **needs an owner ruling** — a layout
   change to a toolbar the owner has edited by hand five times.
6. **One heading per section** (Minor 4). P3, no owner decision.
7. **Enlarge the 20×20 and 48×21 targets** (Minor 5). P3, no owner decision.
8. **The 8 missing foundations, each its own card**: `not-found-page` (seen live at
   `/nope-not-a-route`), `ci-runs-tests`, `error-tracking`, `dependency-scanning`, `app-icons`,
   `social-previews`, `legal-pages`, `no-generic-ai-patterns`. Real, but each is a separate decision
   with its own blast radius; none blocks closing §T127.

**Do not** turn 1–8 into one card. The whole reason §T127 is (A)+(C) is that the fix and the
critique stay separable: this document proposes, and nothing in it is applied.