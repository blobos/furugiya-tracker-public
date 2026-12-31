# What the feed's labels mean

A glossary of every label the feed's toolbar, its pager and its header put in front of you, in the
order the page reads them. Written for the question that started it (2026-12-10):

> **"Can you explain what whole feed 541/1193 mean?"**

Short version: **`541/1193` is not a page number and nothing is missing.** `541` rows are in your
browser right now; `1193` listings match your filters. The rest are on other pages of the same
result. The word `whole feed` described the *sort order*, not a count.

Everything below cites the line of code that produces it, so a claim here can be checked against the
tree rather than trusted.

> **The row is shorter than it was, and this document says so.** §T134 shipped `all pages` and
> `Loaded X of Y in this view` as labels **printed on the toolbar and the pager**. The owner read
> them on 2026-12-11 and said the row carried too many numbers that were not worth reading position.
> §T137 deleted **five** visible things — `all pages`, `N/M dated`, `Loaded X of Y in this view`,
> `Data: N days` and the two window sentences — and moved every one of them into the `title` of the
> control it explains. So where a section below says "a tooltip now", that is the whole of where it
> lives: nothing that was on screen before this card is now unavailable, and nothing here documents a
> label that §T137 removed.

---

## The short answer to "why are there three different counts near the toolbar?"

They count three different things at three different moments: the platform pills and the `New (24h)` / `Price Drops` numbers on the filter rows are the server's totals for the whole filtered view, `Page N of M` is arithmetic on that same total and your page size, and the loaded count in that label's tooltip is how much of the total the browser is holding right now — so a difference between them is the page you are on, never a missing row.

---

## 1. One Scan trigger, in the burger menu, and two counts on the filters

**`Last pull` sits in the same row as the Scan button, to its right, in the burger menu, at both
widths** (`#scan-last-pull`). The owner's first brief put it under the button; he corrected the side
the same day — *"show last pulled time in same row to the right of the scan button"* — so the row is
one `flex flex-wrap` line (it wraps only when the 22 rem panel genuinely cannot hold both).
§T173 put it there on the owner's words — *"the last scanned data is missing, show it in the burger
menu next to scan listings. I think for desktop just make the same as mobile, i.e. unify the
behavior"* — and the menu's Scan row is now the app's **only** Scan trigger: the header's copy (and
its `TelemetryChips` wrapper) is deleted, so there is exactly one `#btn-scan-marketplaces` at every
width. Scanning is therefore two clicks on desktop (open the menu, press Scan); that is the accepted
cost of the unification.

The line reads `Last pull: 2 hours ago` — the **age**, worded by `describeLastPull()` in
`src/utils/lastPull.ts`, which is the same module that words the stale strip under the header. It
prints `Last pull: never` when no pull has finished and `Last pull: unknown` when the history cannot
be read, and the **exact time is its tooltip**. The button's own label is still exactly
`Scan listings`, and its own tooltip still says only why it may be disabled — the time sits beside
the button, never inside it.

> **§T162 had removed this time, and §T173 is a recorded reversal of that.** What §T162 deleted and
> §T173 deliberately does **not** restore: `src/utils/lastPullDisplay.ts`, the
> `fi_last_pull_display` storage key and the Options "Last-pull display" card, i.e. the
> age-versus-exact preference. If you are looking for that toggle, it is not here and it was not
> asked for — the owner asked for the time to be *shown*, not for a choice of face.

**`Last pull is stale`** is the strip under the feed header (`ScanBanner`), not a second time: the
server's own verdict (26 h) that no pull has finished while the daemon pulls daily, in words because
a colour alone is not a state (§T33). The age line above turns the same rose, and the strip says why
— *"the listings below are the last ones fetched"*. §T173 does not touch it.

**`New (24h)` and `Price Drops` left the header on 2026-12-14.** The owner's words: *"The header is
too cramped, add the count of new and price drop to the filter price drops."* … *"3. just move it,
not copy/dupilcate."* §T146 first printed them on the two switches in the filter dropdown; **since
§T156 they print on the two CHIPS themselves** (`#btn-filter-new-only-count`,
`#btn-filter-price-drop-count`), because the panel's four switch rows were deleted as duplicates of
the chips. Same server counts, same formatter (`filterCountBadge`), one render site each.

| Label | What it means | Where |
| --- | --- | --- |
| **`New (24h)`** | How many listings in the whole filtered view were first seen in the last 24 hours. The server counts it; it is the same 24-hour window the `New` switch beside it narrows to, so the number and the rows are the same set. | `src/components/FilterBar.tsx:1521-1528` (rendered), `src/utils/bannerStats.ts:176-181` (produced), `src/utils/bannerStats.ts:106-124` (worded) |
| **`Price Drops`** | How many listings in the whole filtered view cost less than their original price. Same predicate as the `Price drop` switch beside it. | `src/components/FilterBar.tsx:1521-1528`, `src/utils/bannerStats.ts:135-151` |
| **`Last pull`** | How long ago the scanner last finished a run, from the server's own timestamp. Since §T173 it is the **age line to the right of the Scan button, same row, in the burger menu**, at both widths: `Last pull: 2 hours ago`, or the honest `Last pull: never` / `Last pull: unknown`. The age is `describeLastPull().chip`; the exact time and the whole sentence are that line's tooltip. The Scan button's own label stays `Scan listings`. | `src/components/ScanBanner.tsx` (`ScanButton`, `#scan-last-pull`), `src/utils/lastPull.ts` |

Both counted chips are **server counts over the whole view**, not counts of the rows in the browser.
Their tooltips say so, and the tooltip adds an honesty clause only when the page can support one
("all of them are on this page" / "none of them are on this page") — `src/utils/bannerStats.ts:88-94`.

> **A count with no server answer prints NOTHING.** Not a `0` — which would claim the switch narrows
> to no rows — and never a page count. `filterCountBadge()` returns `""` for a `null` count and the
> row's tooltip says the backend did not report it (`src/utils/bannerStats.ts:190-201`).

> **There is no `Indexed` chip any more.** It printed `listings.length` — the rows the browser had
> fetched, 600 by default — under a word that read as "everything in the library". §T129 removed it
> (`src/utils/bannerStats.ts:1-33`), and the pager's `Loaded … in this view` is where a
> how-much-is-here number belongs. If you remember an `Indexed` number, that was the page, not the
> index.

---

## 2. `Sort menu tooltip` — where `all pages` and `N/M dated` went

**Both of those words used to be printed on the row. They are now one tooltip on the Sort menu, and
neither is a count you have to read.**

The Sort menu (`src/components/FilterBar.tsx:652`) chooses how the feed is ordered. Hover it and its
`title` (`sortControlTitle()`, `src/utils/feedLabels.ts:118-134`, rendered at
`src/components/FilterBar.tsx:666`) carries three sentences in reading order:

1. **what the mode sorts on** — the per-mode hint from `SORT_OPTIONS`
   (`src/utils/sortOptions.ts:26-66`);
2. **what the order applies to** — *"Sorted by the server across every listing the filters match —
   not just this page."* (`sortScopeTitle()`, `src/utils/feedLabels.ts:66-73`). The order is applied
   by the server to every listing your filters match, *before* the result is cut into pages, so the
   cheapest / newest / most unseen row is first whichever page it happens to live on. With
   `Unseen First` chosen the sentence is longer, because your seen flags live on the server and are
   joined into the feed query — which is why an unseen row on a later page can be served on page 1.
   It exists because the opposite used to be true: the feed once sorted only the rows it had already
   loaded (§T93 part 3, §T124);
3. **how much of this page has a real listing date** — *only while `Listed: Newest first` is
   chosen*, e.g. *"165 of 600 rows on this page carry a marketplace listing date. The other 435 have
   none (Rakuten / consignment cards expose none, and Mercari rows captured before 2026-10-28
   predate the capture), so they sort by when the scanner first found them — never by a guessed
   date."* (`describeListedDateCoverage()`, `src/utils/feedLabels.ts:95-113`). In **every other
   mode** the same third clause says where that count lives instead of claiming one — because a
   tooltip that states a fact about the current mode has to be correct in every mode.

> **What was removed, and why it is not lost.** §T134 shipped the visible words `all pages` (a
> `<span id="sort-scope">`) and `12/40 dated` (`<span id="listed-date-coverage">`). The owner read
> them on 2026-12-11 and said the row carried too many stats that were not worth reading position:
> *"there's too many stats on the page that aren't important. all pages / n/m dated … see if you can
> find an appropriate thing for tooltip, if not, just remove them."* §T137 deleted both spans and
> put their sentences on this one `title`, which is reachable **without changing the sort first**.
> Before §T134 the same slot said `whole feed` — internal shorthand for the same sentence, recorded
> in `docs/reviews/impeccable-critique-2026-12-09.md:187-190`.

**What it is not:** a statement about retention. `Showing all time` / `Showing last 30 days` is a
*different* control, and it decides which rows exist at all. **Since §T153 it sits in the
toolbar's chip row** (`#btn-window-toggle`, after `Saved Watchlist`), beside `Showing all rows` /
sold / `Price Drops` / `New (24h)` — the owner's *"move showing all time up to the other stuff"* —
rendered **once, at both widths**; the pager no longer carries a copy. ● **§T156 deleted the panel's
four aggregate switch rows**, `all_time` among them: the owner, 2026-12-21 — *"it's already on the
chips, so right now it's duplicated in the filters. the filter ones need to be removed."* The chip
is the only render of the boolean again, at both widths (on a phone the chips live in the `Display`
sheet, `#btn-phone-display`).

---

## 4. The pager — `541/1193`, the part the question was about

The pager bar prints four things in a row, and they are all about *different* sets.

### `Page N of M` (phone: `N/M`)

Which page you are on (`N`) out of how many the current result fills (`M`) at the current page size.
Below `PHONE_MAX_WIDTH` the visible label is the compact `N/M` (`1/168`) via `compactPagerLabel()`
(§T157), while the full `Page N of M` sentence stays in its `title` at both widths.

- `M` is `ceil(total ÷ rows-per-page)`, computed by `searchPagerLabel()` /
  `compactPagerLabel()` (`src/utils/feedSearch.ts`) and rendered at `src/App.tsx`.
- **With a search applied, `M` is the number of matches** — a narrow search really does read
  `Page 1 of 1`, which is the "putting it into 1 page" the search work was asked to fix (§T83).
- It is **not** a fraction of the total. `Page 1 of 2` does not mean "you have seen half the feed";
  it means there are two pages of this result at this page size.

### `Loaded X of Y in this view` — now a tooltip on `Page N of M`

**This counter is no longer printed on the row. Its whole sentence is the `Page N of M` label's
`title`, and both numbers are still in it.** Read it as **"X rows are here, out of Y that match"**.

| Half | What it is | Source |
| --- | --- | --- |
| `X` = `541` | The rows the **browser** is holding right now — after de-duplication and after parked platforms are dropped. | `loadedCount: dedupedListings.length`, `src/App.tsx:3575` |
| `Y` = `1193` | The listings that **match your filters** inside the retained window, counted by the server with the same brand / platform / search / day filters the rows were fetched with. | `windowTotal: feedTotal`, `src/App.tsx:3576`, from `GET /api/listings/count` (`src/App.tsx:3046`) |

**Why they differ, and why that is normal.** A page is smaller than the view it pages through. The
page size is **600** by default, or 1,200 / 2,000 from the `N / page` menu
(`src/App.tsx:367`, `src/App.tsx:1170-1185`) — every option is a *page* size, never a cap on what
the feed can reach. So `Loaded 541 of 1193` means: this page fetched 541 rows (fewer than 600
because the filters' long tail ran out), and 1,193 listings match them in total. **Nothing is
missing and nothing is broken** — the remaining 652 are on the next page, reachable with `Next ›`.

`X` can also be smaller than the page size for a second, honest reason: de-duplication collapses the
same product listed on two marketplaces into one card, and parked platforms are dropped before the
count (`src/App.tsx:3450`, `src/App.tsx:2277-2280`).

The word after the numbers used to be **`in window`**. `window` is the code's word for "everything
the filters match inside retention" — it is used throughout `App.tsx` (`feedWindowAge`,
`refreshFeedWindowCount`, `windowsCollapse`) — but the screen never introduced that set. §T134 made
it say `in this view`, the same word the page already uses for it in the `Price Drops` tooltip
("*…in this view are cheaper than their original price*", `src/utils/bannerStats.ts:141`).

> **§T137 moved it, and the numbers moved with it.** The owner, 2026-12-11: *"there's too many stats
> on the page that aren't important … loaded x of y in this view … maybe tooltip for page u of w for
> the latter."* The `<span>` that printed `Loaded 598 of 51,403 in this view` is deleted; the
> `Page N of M` label above Prev/Next now carries the whole sentence as its `title`
> (`pagerCountTitle()`, `src/utils/feedLabels.ts:137-184`, rendered at `src/App.tsx:550-568`), e.g.
> **"Page 3 of 86 · 598 of 51,403 matching listings are loaded in this browser; the rest are on
> other pages. … The loaded half is smaller because rows arrive one page at a time (the size is the
> Rows-per-page menu beside Next) — it is not a missing row."** Both numbers, what each counts and
> why they differ are all still there; what left is the reading position.

### `<platform> X/Y` — and, since §T153, `<platform> X/Y (phone)` (desktop width only)

The small monospace chips after the counter — `mercari 412/26601`. `X` rows from that platform are
on **this page**; `Y` exist for it in the **whole filtered view** (`src/App.tsx:611-624`). A leading
`?` means none of that platform's rows are on this page — it is deliberately not a `0`, because a
`0` beside a 36,601 pill reads as if the pill is the broken number (§T28).

**Since §T153 (2026-12-14) the chips render only at desktop width** (at/above 640 px, the one
`PHONE_MAX_WIDTH` seam via `compactOnly`). The owner asked for them hidden on the phone —
*"the green stuff can be hidden in mobile view"* — and the trade is recorded here rather than
passed over: **this strip is the only surface where §T28's loaded-of-available claim is made**
(§T99 deleted the banner's copy of it), so on a phone that one fact is deliberately not shown;
on a desktop the chips and their `title`s are unchanged. Measured on the built bundles (§T153's
card): at 375 px the strip renders **0** spans (was 12, two pagers × six platforms) and each
pager drops **160 px → 78 px**; at 1280 px it renders **12** spans, unchanged.

**Since §T155 (2026-12-14) the chips render in the TOP pager only.** The owner called the
footer out — *"hide these stats at the footer, taking up too much space"* — so the bottom bar
(`#feed-pager-bottom`) no longer repeats the per-platform chips. It prints one condensed line
instead, `N of M rows this page` (the same `loadedCount` / `windowTotal` pair), whose `title`
carries the per-platform breakdown in the chips' own sentences. The top bar's chips and titles
are unchanged, so §T28's claim keeps its visible home at the top.

### `Showing all time` / `Showing last 30 days` — one toggle, four facts in its tooltip

**The button's face states the mode it is in, and its `title` states everything else.** The toggle
is the retention filter: everything kept, or only rows first seen in the last 30 days
(`src/App.tsx:659-669`; the request carries `days=all` or `days=30` through `feedDaysParam()`, `src/App.tsx:3050` and `:3148`).

| state | the button reads | its `title` begins |
| --- | --- | --- |
| `days=all` | **`Showing all time`** | *"Switch to last 30 days: hide rows the scanner first found before then."* |
| `days=30` | **`Showing last 30 days`** | *"Switch to all time: show every row retention still holds."* |

`windowToggleLabel()` (`src/utils/feedWindowAge.ts:168-175`) is the face; `windowToggleTitle()` is the
action. A toggle labelled with its *action* lies about one of its two states — it would read
`Showing all time` while the feed served 30 days — which is why the owner's phrase is the all-time
branch and the 30-day branch uses the same grammar, so the pair reads as one control
(`feedWindowAge.test.ts` pins both strings so nobody "simplifies" them into a constant).

**The tooltip carries four things, joined with ` · `** (`describeWindowTooltip()`,
`src/utils/feedWindowAge.ts:184-220`):

1. **what a press will do** (`windowToggleTitle()`, above);
2. **the age of the retained inventory** — *"Retained inventory: 42 days"* (`windowAgePhrase()`).
   It is not a row count and not the size of the window; when the age cannot be read it says
   `age unknown`, and when there is no summary at all it says nothing;
3. **either the collapse reason or the row delta** — never both, because they are disjoint:
   - the modes **cannot** differ (the table is younger than 30 days, or retention itself is shorter
     than 30 days): *"All 52,223 rows are from the last 13 days, so both windows contain the same
     items."* — this is §T59's honesty mechanism, the sentence that stops two identical views
     reading as a broken button;
   - the modes **do** differ: *"48,138 rows are older than 30 days — \"All time\" shows them."*

> **§T137 removed three elements from the row and kept every word.** The owner, 2026-12-11: *"there's
> too many stats on the page that aren't important … data: 42 days. a rows are older than 30 days.
> (add to tooltip of all time/30days toggle) rename that button to showing all time."* So
> `<span id="*-window-age">` (`Data: N days`), `<span id="*-window-collapse">` (`same rows — …`) and
> `<span id="*-window-delta">` (`N rows are older than 30 days …`) are **all deleted**, and the age,
> the collapse reason and the delta are clauses 2 and 3 of this tooltip. Both pager bars — the top
> `#feed-pager` and the footer `#feed-pager-bottom` — render the same `FeedPager` component from one
> `feedPagerProps` object (§T41), so they cannot drift.

> **§T138: a fresh browser now lands in the `days=all` state, so the button reads `Showing all time`
> on first paint.** The owner, 2026-12-11: *"show all time by default"*. The state's initialiser is
> what the **first** `/api/listings` request reads, so that is the only place the default lives —
> `feedAllTimePreferenceOrDefault()` at `src/App.tsx:1237` (`src/utils/feedDefaults.ts`), never a
> second request that widens the window after 30 days has already been painted. A browser whose
> owner deliberately pressed the toggle still wins: the stored `jdf_feed_all_time="0"` keeps
> `Showing last 30 days` across reloads, and only an absent or corrupt value falls back to all time
> (`feedDefaults.test.ts` pins all four cases). **"All time" means all of what retention keeps** —
> `LISTING_RETENTION_DAYS`, §T59 — and this default does not change the retention window itself;
> measured on the live table 2026-12-11, `days=30` held 51,473 rows and `days=all` 100,578, so the
> default roughly doubles what a cold load asks for, and `Page 1 of 168` (100,578 ÷ 600) is the new
> first paint.
>
> **The sibling default — `Only Detailed` — was already right, and stays OFF.** The same message
> said *"show regardless if have condition info by default"*; `hideNoCondition` is a *hiding* filter,
> so its `false` default **is** "show regardless", and §T138 changed no predicate and no chip. It did
> add a guard (`feedDefaults.test.ts`) because §T22 exists precisely because that key once defaulted
> to `true` and hid every one of the ~4.9k Mercari rows. The remaining wart is the chip's **label**,
> `Only Detailed`, which names the hiding action rather than the state — §T139 fixes that below.

### `○ Showing all rows` / `⊘ Detailed only` — the condition chip states its state (§T139)

**The chip's face says which set you are looking at, and its `title` says what a press will do.** It
used to read `Only Detailed` in **both** states, so at rest — `aria-pressed="false"`, nothing hidden
— it named a hiding the feed was not doing: the §T129 defect class (a label naming a set the code is
not using), one control away from the `All time` → `Showing all time` fix.

| state | the chip reads | its `title` begins |
| --- | --- | --- |
| `hideNoCondition = false` (the default, §T138) | **`○ Showing all rows`** | *"Hide items that have no condition/detail info…"* |
| `hideNoCondition = true` | **`⊘ Detailed only`** | *"Show every row again, including the ones with no condition/detail info…"* |

The pair was chosen by the owner on **2026-12-11 (option A)** over the alternatives *"All conditions"*
and *"Detailed or not"*, because it copies the **neighbour on the same row**: §T54's sold chip renders
`Sold shown 34 sold` at rest and `Hide sold` when pressed, glyph included — so the toolbar reads as
one grammar rather than six unrelated switches, and the state is legible without relying on colour
(§T33). §T81's audited exemption sentence (*"Mercari/Rakuten rows are exempt, because their search
cards never carry a condition"*) is kept **word for word** in both branches: it is the only
explanation of the §T22 exemptions anywhere in the UI.

**The predicate did not move.** `onlyDetailedHides()`, the two exemptions and the `false` default are
untouched; `id`, `aria-pressed`, `onClick` and the chip's two class strings are byte-identical, and
`conditionFilter.test.ts` asserts all of it — a rename that changed behaviour would be the §T22
defect wearing a new label.

**Why the pager owes it a sentence.** This is the **one** filter in the toolbar that runs in the
browser rather than on the server: pressing it drops rows from `filteredListings`, so at 100,578
retained rows page 1 goes from **600 to 574 cards** while `Page 1 of 168` — and the
`100,578 listings match these filters` clause in its tooltip — stay exactly where they were (§T28's
rule has one unannounced exception). So while the chip is on, `Page N of M`'s `title` gains a final
clause (`describeClientSideNarrowing()`): *"`Detailed only` is on, so some rows on this page are not
drawn — that filter runs in the browser over the rows already fetched, so the count above still
describes every row these filters match, not only the ones you can see."* It is **not** printed at
rest, it never repeats the count, and no new element joins the row (§T137 emptied it on purpose).

### `○ Sold in place` / `⊘ Sold last` — where the sold rows sit (§T189)

**A display option, not a sort-menu entry.** The owner, 2026-12-30, verbatim:

> *"is it possible to add a display option move sold listings under the non solds listings? I know
> it's an sorting option, but I'm not talking about adding sorting to the osrting list"*

So the chip sits on the toolbar's chip row beside `Sold shown` / `Hide sold`, and `SORT_OPTIONS` is
untouched (still six keys, none of them about sold).

| state | the chip reads | where the sold rows are |
| --- | --- | --- |
| off (the default) | **`○ Sold in place`** | their own place in the chosen sort |
| on | **`⊘ Sold last`** | after every live row, on every page |

**The two rules are separate, and they compose.** `Hide sold` *hides* sold rows in the browser
(`matchesSoldFilter()`); this option only *orders* them and hides nothing — the SOLD badge, the
struck price and `is_sold`'s meaning are all untouched. With `Sold shown` + `Sold last` sold rows sit
at the bottom of every page; with `Hide sold` on there is nothing left to sink.

**Why the order is the server's and not the page's.** The browser holds one page of an
already-globally-ordered feed, so a comparator here would re-order that page alone — the defect
§T93 and §T124 each deleted once (*"it seems to sort within in shown listings page and not
overall"*; *"the unseen items are per page only rather than pushed all froward to the 1st pages"*).
The switch sends `?sold_last=true` to `/api/listings`, and the route prepends one `ORDER BY` term to
the composed order over the whole filtered window, before `LIMIT`/`OFFSET` — so a sold row on page 4
moves below the live rows of page 1. `/api/listings/count` takes no `sold_last`: a count is
order-independent.

**An unknown `is_sold` lands with the unsold rows.** `listings.is_sold` can be NULL, and
`matchesSoldFilter()`'s rule is that unknown is *not* sold (under `'hide'` only a row positively
marked sold is dropped). The server's term is therefore `CASE WHEN is_sold = 1 THEN 1 ELSE 0 END`,
which maps `0` and `NULL` to the live group and only `1` to the sold group — a bare `is_sold ASC`
(SQLite sorts NULL first) would have lifted the unknowns above the live rows.

### `N / page`

How many rows one page holds. Changing it re-pages the same result; it does not change which
listings match, and it cannot hide any.

**On desktop it sits in both pagers right after `Next › |`; on a phone it lives in the `Display`
sheet.** §T161 moved the rows-per-page select off the phone's footer pager into the `Display`
sheet (`#btn-phone-display` → `#dropdown-display-menu`, beside the view-mode buttons and the
column stepper) so the phone footer had room for Mark-all on one row. On desktop (`>= 640 px`)
it sits in both `#feed-pager` and `#feed-pager-bottom` immediately after `Next › |` (removed
from the desktop toolbar row) — top pager `#select-feed-page-size`, `aria-label="Rows per page"`,
still writing through `handleFeedPageSizeChange` and offering
`pageSizeOptions(pageSize, viewportWidth)`.

**The sizes changed on 2026-12-14 (§T143), and so did the number a fresh browser starts from.**
The owner asked for two things in one message:

> ***"allow option for less listings 100, 200, 400. default being 600 for desktop, 200 for
> mobile."***

So the menu offers **100, 200, 400 and 600** rows per page on a phone, and all six —
**100, 200, 400, 600, 1,200 and 2,000** (`FEED_PAGE_SIZES`, `src/utils/pageSize.ts`) — on a
desktop. §T151 restored `1,200` and `2,000` for desktop after §T143's reading replaced the old
`600 / 1,200 / 2,000` list instead of adding to it; the phone keeps §T143's short list. And a
browser with **no saved choice** now starts at **200 rows on a phone** (below 640 px) and **600
on a desktop** — the same 640 px boundary §T140 uses for the column density, because both read
`PHONE_MAX_WIDTH` (`src/utils/columns.ts`). 600 is still the desktop default and still an option.

**A saved choice always wins.** If you ever changed this menu — or if your browser still holds a
pre-T143 `1,200` or `2,000` — that number is what the app asks for, on any screen, and it is
listed in the menu as its own option so the control cannot show a different value from the one in
use. Nothing here is clamped to the screen's default: `readStoredPageSize()` decides a *starting
point*, never a limit (§T46, §T143).

A smaller page is **more** pages, not fewer rows: `Page 1 of 168` at 600 rows becomes
`Page 1 of 504` at 200, because `M` is `ceil(total ÷ rows-per-page)`
(`searchPagerLabel()`, `src/utils/feedSearch.ts:336-345`). Every size still walks the whole
retained view; 2,000 is still legal and is still the API's largest page.

### `Grid` / `Compact` / `List` — compact is the only view on a phone (§T143)

**Below 640 px `Grid` and `List` are disabled, and their `title` says why** — *"Compact is the only
view on a phone — the grid and list views need a screen at least 640 px wide."* The owner,
2026-12-14: *"for mobile only allow compact mode."*

They are **disabled rather than hidden**: a control that vanishes without a word reads as a bug,
and a control that looks live and does nothing is worse (§T129). The 640 px boundary is the same
`PHONE_MAX_WIDTH` §T140 uses for the column density — one breakpoint, three readers.

Two things are deliberately unchanged. **The density control stays put** — the `-` / `+` buttons
with the column count live beside `Compact`, which is the view a phone keeps, so they are exactly
as reachable as before. **Your choice is not erased**: pick `Grid` at a desktop width and it is
still `Grid` if you narrow the window and widen it again; the state is untouched and only the
*rendered* view is pinned. The choice is not persisted (`jdf_view_mode` has no hits in `src/`), so
a fresh phone starts in compact anyway.
