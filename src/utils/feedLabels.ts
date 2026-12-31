/**
 * The feed's labels, in words a reader can act on (TASKS.md §T134, re-cut by §T137).
 *
 * ## The defect §T134 fixed
 *
 * The owner, 2026-12-10, looking at the feed:
 *
 * > "Can you explain what whole feed 541/1193 mean?"
 *
 * Two adjacent strings, and the reader could not tell what either counts. Both were internal
 * shorthand for something the page never said out loud:
 *
 * - **`whole feed`** (rendered after the Sort `<select>`) comments only on the *order*. It never
 *   meant "the whole database": it means the sort key is applied by the server over every listing
 *   the filters match, **before** `LIMIT`/`OFFSET`, so the globally cheapest / newest / most-unseen
 *   row is first whichever page it lives on.
 * - **`in window`** (the pager's `Loaded X of Y`) is the denominator: `X` is what the browser holds
 *   and `Y` is the server's `total` for the same filters. `Y` being larger than `X` is the normal
 *   state of a paged list, not a missing row.
 *
 * ## The defect §T137 fixes
 *
 * The owner, 2026-12-11, reading the result:
 *
 * > "there's too many stats on the page that aren't important. all pages / n/m dated, loaded x of y
 * > in this view … see if you can find an appropriate thing for tooltip, if not, just remove them.
 * > maybe tooltip for page u of w for the latter."
 *
 * §T134 made the words *honest*; it did not ask whether they were worth a position on the row. So
 * this module lost three things and kept every sentence:
 *
 * | was a rendered element | is now |
 * | --- | --- |
 * | `#sort-scope` → `all pages` | the Sort `<select>`'s `title` (`sortControlTitle`) |
 * | `#listed-date-coverage` → `n/m dated` | the same `title` (`describeListedDateCoverage`) |
 * | `Loaded X of Y in this view` | the page label's `title` (`pagerCountTitle`) |
 *
 * **Nothing became unreachable.** Every removed string is a `title` attribute on a control the
 * reader already hovers or focuses, which is §T33 read one notch tighter: a compressed phrase is
 * backed by a full sentence — and here the phrase itself was the compression that could go.
 *
 * ## What this module is NOT
 *
 * It is not a widget, a badge, a legend or a second verdict beside the first (§T121/§T127's standing
 * rule). It is **text for elements that already exist**, plus the data the glossary is checked
 * against. Nothing here is fetched, derived or counted: every number the feed shows still comes from
 * where it came from (`loadedCount` from `dedupedListings.length`, `windowTotal` from
 * `/api/listings/count`), so this card cannot move one.
 *
 * ## Why the wording lives in a module at all
 *
 * Same reason `toolbarLayout.ts` keeps the trigger's words and `bannerStats.ts` keeps the chips':
 * the repo's gate runs `tsx` over `src/utils/*.test.ts` in an image with no DOM and no `docs/`, so a
 * pure-data module is the only place a test can pin wording. `feedLabels.test.ts` reads this file,
 * `FilterBar.tsx` / `App.tsx` render it, and `docs/reference/feed-labels.md` uses the same
 * vocabulary — the test fails if the three drift apart.
 */

/**
 * The sort scope's full sentence — §T93 part 3 / §T124 wrote it, §T134 reused it verbatim, and
 * §T137 moved it from a `<span>`'s `title` onto the Sort `<select>`'s `title`.
 *
 * Two branches, because `unseen-first` is ordered by a server-side join onto the seen table and the
 * reason a later page's row can appear on page 1 is worth saying there. The sentence is *not*
 * reworded by §T137: the argument for keeping it word for word is that a card which moves text must
 * not also change what the text claims.
 */
export const sortScopeTitle = (sortBy: string): string =>
  sortBy === "unseen-first"
    ? "'Unseen First' is ordered by the server across every listing the filters match: your seen flags live on the server (§T96, joined into the feed query by §T124), so an unseen row on a later page is served on page 1."
    : "Sorted by the server across every listing the filters match — not just this page.";

/**
 * The toolbar's dated counter, as one sentence — `""` when it has nothing to say.
 *
 * §T20 acceptance (b) put `12/40 dated` on the row because a blank `posted_at` falls back to
 * `firstSeenAt`, and the counter is what stopped that fallback being silent. §T137 removed the
 * *counter* (a second, unrelated-looking fraction beside the pager's own) and kept the fact on the
 * Sort control's `title`, which is where a reader looks when the sort order is the thing in doubt.
 *
 * **The mode rule is the whole point of the parameter.** A tooltip that states a fact about the
 * current mode has to be correct in *every* mode, so:
 *
 * - `listed-desc` → the number, because the page is genuinely sorted by that date;
 * - every other mode → where the number lives, with no number, because this page is **not** sorted
 *   by the listing date and a `165 of 600 dated` beside `Price: Low to High` would be a claim about
 *   an order the reader is not looking at.
 *
 * The alternative — keep the sentence only in `listed-desc` — would have made it unreachable
 * without changing the sort first, which is the §T137 requirement it must satisfy.
 */
export const describeListedDateCoverage = (
  sortBy: string,
  coverage: { dated: number; total: number }
): string => {
  const isListedSort = sortBy === "listed-desc" || sortBy === "listed-asc";
  if (isListedSort && coverage.total > 0) {
    if (coverage.dated === coverage.total) {
      return "Every row on this page carries the marketplace listing date.";
    }
    return (
      `${coverage.dated} of ${coverage.total} rows on this page carry a marketplace listing date. ` +
      `The other ${coverage.total - coverage.dated} have none (Rakuten / consignment cards expose ` +
      `none, and Mercari rows captured before 2026-10-28 predate the capture), so they sort by when ` +
      `the scanner first found them — never by a guessed date.`
    );
  }
  if (isListedSort) {
    // The mode is chosen but this page is empty: nothing honest to count, so say where it lives.
    return "Switching to `Newest first` counts how many rows on the page carry a marketplace listing date.";
  }
  return "Choosing `Newest first` sorts by the marketplace listing date and says how many rows on the page have one.";
};

/**
 * The Sort control's whole `title`: the mode's own hint, the scope sentence, then the dated
 * sentence.
 *
 * It is composed here rather than in the JSX for three reasons: the suite can assert every part
 * without a DOM; the two removed elements' words are **one string on one element**, so neither can
 * quietly vanish while the other survives; and the order is a reading order — what this mode sorts
 * on, then what the order covers, then what that order can and cannot see.
 */
export const sortControlTitle = (
  sortBy: string,
  coverage: { dated: number; total: number },
  hint?: string
): string => {
  const parts = [
    hint && hint.trim().length > 0 ? hint.trim() : "Choose how the feed is ordered",
    sortScopeTitle(sortBy),
    describeListedDateCoverage(sortBy, coverage),
  ];
  return parts.join(" ");
};

/** `51,403` — the pager's totals are read by humans, so they get separators. */
const formatCount = (n: number): string => Math.round(n).toLocaleString("en-US");

/**
 * The pager's one tooltip: **both numbers, what each counts, why they differ — and the page**.
 *
 * §T134 wrote this sentence for the counter's own `title`. §T137 deleted the counter at rest (the
 * owner: *"maybe tooltip for page u of w for the latter"*) and moved its whole sentence onto the
 * `Page N of M` label beside Prev/Next, which is the number the reader actually navigates with.
 *
 * **Both numbers survive, which is the acceptance condition.** §T134's point was that `Loaded`,
 * `of` and `in this view` stop being jargon; saying the same words in a tooltip is fine, deleting
 * the loaded count is not. So the sentence still prints `loaded` and `total`, still explains the
 * mundane reason they differ, and now also names the page it is attached to — one hover answers
 * *"how much is here, out of how much, and where am I"*.
 *
 * Three cases, each of which a later "simplification" would break:
 *
 * - **the server has not answered** → `?`, and the tooltip says so rather than implying a total;
 * - **this page holds everything** → no promise of "other pages", because there are none (a
 *   tooltip that says *the rest are on other pages* when `loaded === total` is a new lie);
 * - **otherwise** → the page-size explanation, which is the reason the halves differ at all.
 *
 * `pageLabel` is optional so the function still answers for a caller that has no page in hand (the
 * expressions in the suite), but `App.tsx` always passes it — the suite pins that it does.
 */
export const pagerCountTitle = (
  loaded: number,
  total: number | null,
  pageLabel?: string,
  /**
   * §T139: an optional trailing clause about a filter this tooltip cannot see. `""` / absent
   * changes nothing. It exists because **one** filter in the toolbar runs in the browser rather
   * than on the server — pressing it drops rows from the page while this denominator, correctly,
   * does not move — and a reader watches `Page 1 of 168` sit still and concludes the button is
   * broken (§T59's lesson). The clause is composed by its own module and appended here, so the
   * count, what it counts and the caveat are one hover, and **no new element joins the row**
   * (§T137 emptied it on purpose).
   */
  note?: string
): string => {
  const page = pageLabel && pageLabel.trim().length > 0 ? pageLabel.trim() : `Page`;
  const tail = note && note.trim().length > 0 ? ` ${note.trim()}` : "";
  if (total === null || typeof total !== "number" || !Number.isFinite(total)) {
    return (
      `${page} · ${loaded} rows are loaded in this browser. The server has not answered the count ` +
      `for these filters yet, so how many listings match is not known — the second number is a ?` +
      tail
    );
  }
  const denominator = `${formatCount(total)} listings match these filters right now`;
  if (loaded >= total) {
    return (
      `${page} · ${loaded} of ${formatCount(total)} matching listings are loaded in this browser — ` +
      `every one of them is here, so there is no next page to fetch. ${denominator}.` +
      tail
    );
  }
  return (
    `${page} · ${loaded} of ${formatCount(total)} matching listings are loaded in this browser; ` +
    `the rest are on other pages. ${denominator}. The loaded half is smaller because rows arrive ` +
    `one page at a time (the size is the Rows-per-page menu beside Next on desktop, or in Display on a phone) — it is not a missing row.` +
    tail
  );
};

/**
 * One line of the glossary.
 *
 * `anchor` is a literal the code must still contain and `file` is the file it must be in, so the
 * suite fails if a documented label stops being rendered where the document says it is. It is a
 * **substring of the source with, deliberately, no comment stripping** — the anchor is a call shape
 * (`pagerCountTitle(`), never a phrase the card's own notes could satisfy by accident. It is
 * deliberately not a line number: a line number in a document is stale the first time anybody edits
 * the file above it.
 */
export interface FeedLabel {
  /** What the reader sees, in the shape the glossary documents it (`X` / `N` are the numbers). */
  label: string;
  /** The DOM id the label renders in (or the nearest stable id on its container). */
  id: string;
  /** Which element it belongs to, in the reader's terms. */
  where: string;
  /** What the label counts or claims — one sentence, no jargon. */
  means: string;
  /** A literal the code must still contain. */
  anchor: string;
  /** The `src/`-relative file that must contain `anchor`. */
  file: string;
}

/**
 * **Every label the feed's toolbar and its pager put in front of the reader**, in reading order.
 *
 * §T137 removed three of the ten §T134 listed — `all pages` (`#sort-scope`), `N/M dated`
 * (`#listed-date-coverage`) and `Loaded X of Y in this view` — because the owner said the row
 * carried too many numbers that were not worth reading position. **Their words did not leave the
 * product**: the first two are one `title` on the Sort control, the third is the `title` on
 * `Page N of M`. So the table lists the two *controls* that now carry those sentences, not the
 * three spans that used to print them — which keeps this list honest about what a reader can see
 * and hover, which is the only thing a glossary is for.
 *
 * **`Indexed` is deliberately absent.** §T129 deleted it (it printed `listings.length` — the loaded
 * page — under a word that claimed the library) and §T130 moved what survived into the app header.
 */
export const FEED_LABELS: readonly FeedLabel[] = [
  /**
   * **§T156 moved these two rows again — from the panel rows to the chips.** The panel's four
   * switches were deleted as duplicates of the chips (*"it's already on the chips, so right now it's
   * duplicated in the filters"*), so the count lives on `#btn-filter-new-only-count` /
   * `#btn-filter-price-drop-count`; the `anchor` is unchanged because `filterCountBadge(` is still
   * the one formatter.
   *
   * **§T146 moved the first two rows, and moved their anchors with them.** §T130 put the two
   * counted chips in the app header; the owner then said the header was too cramped and asked for
   * the counts *on the filters*, and for them to be **moved, not copied**. So the `where` is the
   * filter panel, the `id` is the panel row's own count span, and the `anchor` follows the render —
   * `filterCountBadge(` is the one function that prints a count, in `FilterBar.tsx`.
   *
   * A glossary that kept pointing at `ScanBanner.tsx` would be documenting a label the screen no
   * longer shows there, which is the §T118 defect the glossary exists to prevent.
   */
  {
    label: "New (24h)",
    id: "btn-filter-new-only-count",
    where: "the `New (24h)` chip, on its right (inside the phone's `Display` sheet below 640px)",
    means:
      "How many listings in the whole filtered view were first seen in the last 24 hours — the " +
      "server's count, not the page's. It is the number the `New` switch beside it narrows to.",
    anchor: "filterCountBadge(",
    file: "components/FilterBar.tsx",
  },
  {
    label: "Price Drops",
    id: "btn-filter-price-drop-count",
    where: "the `Price Drops` chip, on its right (inside the phone's `Display` sheet below 640px)",
    means:
      "How many listings in the whole filtered view cost less than their original price — the " +
      "count the `Price drop` switch beside it narrows to.",
    anchor: "filterCountBadge(",
    file: "components/FilterBar.tsx",
  },
  {
    /**
     * **§T173 put the words back; §T162 had taken them away.** §T162 removed the last-scan time
     * from the header, the button's label and its tooltip; §T173 restores the *time* — as an age
     * line to the right of the Scan button, on the same row, in the **burger menu**, at both widths — while keeping the label
     * `Scan listings`. So this row now documents a label a reader can actually see, and the `id` is
     * the one the age line carries (`#scan-last-pull`); the `anchor` stays
     * `btn-scan-marketplaces` because the button is still the thing the row is about and it is
     * still rendered in this file.
     *
     * A glossary that kept saying "no last-scan time is displayed" would be documenting the
     * screen §T173 removed — the §T118 defect this document exists to prevent.
     */
    label: "Last pull is stale",
    id: "scan-last-pull",
    where:
      "in the same row as the Scan button, to its right, in the burger menu, at both widths: " +
      "`Last pull: 2 hours ago` " +
      "(`#scan-last-pull`); the stale-warning strip below the feed header is the same verdict in words",
    means:
      "How long ago the scanner last finished a run, worded by `describeLastPull()` from the " +
      "server's own timestamp — the age (`2 hours ago`), or the honest `never` (no pull has " +
      "finished) / `unknown` (the history is unreadable). The exact time is its tooltip. When no " +
      "pull has finished in over 26 h the line turns rose and the strip under the header says why: " +
      "the listings below are the last ones fetched. The Scan button's own tooltip never states a " +
      "time — it states only why it may be disabled.",
    anchor: "btn-scan-marketplaces",
    file: "components/ScanBanner.tsx",
  },
  {
    label: "Sort menu tooltip",
    id: "select-sort-filter",
    where: "the toolbar — hover the Sort menu",
    means:
      "Three sentences in one: what the chosen mode sorts on, that the order is applied by the " +
      "server to every listing the filters match (not just this page), and — only while " +
      "`Newest first` is chosen — how many rows on this page carry a marketplace listing " +
      "date. In every other mode the third sentence says where that count lives instead of " +
      "claiming one.",
    anchor: "sortControlTitle(",
    file: "components/FilterBar.tsx",
  },
  {
    label: "Showing all rows",
    id: "btn-filter-hide-no-condition",
    where: "the toolbar's filter chips, after Hide Seen",
    means:
      "What the condition filter is doing, stated as the state it is in: every row (the default, " +
      "§T138), or only rows that carry condition/detail info. Mercari and Rakuten are exempt from " +
      "the predicate — their search cards never carry a condition (§T22) — so the tooltip names " +
      "both. Unlike every other filter here it runs in the browser, so `Page N of M` still counts " +
      "the rows the server sent; the label's tooltip says so while the filter is on (§T139).",
    anchor: "conditionFilterLabel(",
    file: "components/FilterBar.tsx",
  },
  {
    label: "Sold in place",
    id: "btn-filter-sold-last",
    where: "the toolbar's filter chips, beside `Sold shown` / `Hide sold`",
    means:
      "Where the sold rows sit in the feed, stated as the state it is: in their own sort place " +
      "(the default, §T189), or after every live row. It is an ORDER and not a hide — the `Hide " +
      "sold` chip beside it is the one that removes rows — and the order is applied by the SERVER " +
      "over the whole filtered window (`?sold_last=true`), so a sold row on page 4 moves below the " +
      "live rows of page 1 instead of only being re-sorted inside the page (§T93/§T124).",
    anchor: "soldLastLabel(soldLast)",
    file: "components/FilterBar.tsx",
  },
  {
    label: "Showing all time",
    id: "btn-window-toggle",
    where: "the toolbar's filter chips, after Saved Watchlist",
    means:
      "Which retention window the rows are drawn from, stated as the state it is in: everything " +
      "kept, or only rows first seen in the last 30 days. Its tooltip carries the age of the " +
      "retained inventory and, when the two modes cannot differ, the reason. §T153 moved it " +
      "from the pager up beside the other state chips; it is one control at every width.",
    anchor: "windowToggleLabel(allTime)",
    file: "components/FilterBar.tsx",
  },
  {
    label: "<platform> X/Y (phone)",
    id: "feed-pager",
    where: "hidden on a phone — the chip is not rendered below 640 px (§T153)",
    means:
      "On a phone this claim is deliberately not made: the per-platform loaded-of-available " +
      "chips (§T28) render only at desktop width, so the phone trades that one fact for the " +
      "space. On a desktop the chips and their titles are unchanged.",
    anchor: 'id === "feed-pager"',
    file: "App.tsx",
  },
  {
    label: "<platform> X/Y",
    id: "feed-pager",
    where: "the top pager only, after Prev / Next (§T155 — the footer bar prints the condensed line instead)",
    means:
      "X rows from that platform are on this page; Y exist for it in the whole filtered view. A " +
      "leading ? means none are on this page — it is not a zero.",
    anchor: "loadedPlatformCounts",
    file: "App.tsx",
  },
  {
    label: "Page N of M",
    id: "feed-pager-page",
    where: "the pager, between Prev and Next",
    means:
      "Which page you are on, out of how many the current result set fills at the current page " +
      "size. With a search applied, M is the number of matches. Its tooltip carries the loaded " +
      "count — X rows in this browser out of Y that match. Below PHONE_MAX_WIDTH the visible " +
      "form is the compact `x/y` (`1/168`), while the full `Page x of y` sentence stays in the " +
      "tooltip at both widths (§T157).",
    anchor: "searchPagerLabel({ total: windowTotal, pageSize }, page + 1)",
    file: "App.tsx",
  },
  {
    label: "N / page",
    id: "select-feed-page-size",
    where: "the pager, after Next › | on desktop; the Display sheet on a phone",
    means:
      "How many rows one page holds — 100, 200, 400, 600, 1,200 or 2,000 on a desktop; the phone " +
      "keeps 100, 200, 400 or 600. Every size still walks the whole retained view. A browser with " +
      "no saved choice starts at 200 rows on a phone and 600 on a desktop (T143, T151).",
    anchor: "pageSizeOptions(pageSize, pageSizeViewportWidth)",
    file: "App.tsx",
  },
];

/**
 * The one-sentence answer to *"why are there three different counts near the toolbar?"*
 *
 * Published by `docs/reference/feed-labels.md` and pinned here, so the document cannot answer the
 * owner's question with a sentence the code's own vocabulary does not support. §T137 re-worded the
 * third clause only: the loaded count is a tooltip now, so the sentence has to say so.
 *
 * **§T146 re-worded the first clause.** It said "the header's chips", and the owner moved two of
 * the three counts out of the header and onto the filters. The sentence is still one sentence about
 * three *different* counts, which is the question it exists to answer — but it now names where each
 * one can actually be found, because a glossary that points at a header holding one chip while
 * saying "chips" is the drift this constant is here to prevent.
 */
export const THREE_COUNTS_ANSWER =
  "They count three different things at three different moments: the platform pills and the " +
  "`New (24h)` / `Price Drops` numbers on the filter rows are the server's totals for the whole " +
  "filtered view, `Page N of M` is arithmetic on that same total and your page size, and the " +
  "loaded count in that label's tooltip is how much of the total the browser is holding right " +
  "now — so a difference between them is the page you are on, never a missing row.";