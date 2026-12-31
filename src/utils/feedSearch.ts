/**
 * The feed search's client-side half (TASKS.md §T83).
 *
 * The user report: *"When searching, it only searches within the page rather than all the
 * pages, and putting it into 1 page."* Two defects, one sentence:
 *
 * 1. the filter ran over `dedupedListings` — the 600/1,200/2,000 rows of the **current
 *    page** (§T23) — so a word on page 4 was unfindable from page 1;
 * 2. "1 page" is the workaround: a search should compress the result set to the matches.
 *
 * The server owns both now. `/api/listings?q=` returns the matches out of the whole
 * window and `/api/listings/count?q=` counts them, so the pager's denominator is the
 * number of matches and a narrow search reads `Page 1 of 1`. This module is the wiring
 * that makes those two requests, and it is pure so the wiring can be pinned without a DOM:
 *
 * - `searchDebounceMs()` / the `SEARCH_DEBOUNCE_*` band — typing must not fire a query per
 *   keystroke, and must not feel laggy while typing. Clearing is always immediate.
 * - `searchQueryParams()` — `q` rides the same request as `brand` / `platform` / `limit` /
 *   `offset` / `days`, so a search inside a platform view searches **that platform**
 *   (§T83 acceptance c). A blank term sends no `q` at all, which is what restores the
 *   unsearched feed when the box is cleared.
 * - `searchPageAfter()` — a new term restarts the walk at page 1; `null` means "keep the
 *   page you are on" (the term did not really change).
 * - `reconcileSearchRows()` — **the server wins.** The client predicate is kept as a
 *   defence (a row the server sent that cannot carry the term is refused), but it may
 *   never add a row the server did not send, and an empty successful answer is
 *   authoritative (§T22): no stale row survives it.
 * - `searchWindowCount()` — which parts of `/api/listings/count` a search scopes, and
 *   which it must not (`data` answers *how much history exists*, §T59 — a search term does
 *   not change that).
 * - `searchPagerLabel()` — the sentence the pager prints; `Page 1 of 1` for a narrow search.
 */

import type { FeedWindowAge } from "./feedWindowAge";
// §T135: the saved-items clause rides all three count requests through the SAME helper the rows'
// request uses, so the pager's denominator can never describe a different feed from the rows.
import { watchlistQueryParams } from "./watchlist";

/** Fast enough not to feel laggy, slow enough that a 6-keystroke word is one query. */
export const DEFAULT_SEARCH_DEBOUNCE_MS = 300;

/**
 * The band the card allows (250-400 ms), stated once. A caller may pass its own number to
 * `searchDebounceMs()`, and the test pins that it still lands inside this band.
 */
export const SEARCH_DEBOUNCE_MIN_MS = 250;
export const SEARCH_DEBOUNCE_MAX_MS = 400;

/** The box's raw value, trimmed: `null` means "no search" (absent, empty or whitespace). */
export function normaliseSearchTerm(raw: string | null | undefined): string | null {
  const term = (raw ?? "").trim();
  return term ? term : null;
}

/**
 * How long to wait before asking the server about `term`.
 *
 * `0` (immediately, no timer) when there is no term to type — clearing must feel instant —
 * or when the caller is clearing on purpose. Otherwise the default, clamped into the
 * card's band so a careless caller cannot turn the search into a query per keystroke.
 */
export function searchDebounceMs(term: string | null | undefined, clearing = false): number {
  if (clearing || normaliseSearchTerm(term) === null) return 0;
  const wait = DEFAULT_SEARCH_DEBOUNCE_MS;
  return Math.min(SEARCH_DEBOUNCE_MAX_MS, Math.max(SEARCH_DEBOUNCE_MIN_MS, wait));
}

export interface SearchQueryInput {
  q: string | null | undefined;
  brand?: string;
  platform?: string;
  limit?: number;
  offset?: number;
  days?: string;
  perPlatformLimit?: number;
  /** §T93: the server order (`price-asc`, ...); absent = the server's own composition. */
  sort?: string | null;
  /**
   * §T129: the `New (24h)` filter and the `Price Drops` filter, as the SAME query string the
   * banner's chips count with. `/api/listings?new_hours=24` serves exactly the rows
   * `/api/listings/count?new_hours=24` counts as `new`, and `?price_drop=true` serves exactly the
   * rows its `total` counts — which is the card's acceptance test: a chip cannot state a number the
   * filter beside it cannot produce.
   *
   * `newHours` is `null` / absent when the filter is off; `priceDropOnly` is `false` / absent then.
   */
  newHours?: number | null;
  priceDropOnly?: boolean;
  /**
   * §T189: the `Sold last` **display option** — an ORDER, not a filter and not a seventh `sort`
   * key. `true` sends `?sold_last=true`, which the route threads to
   * `database.get_recent_listings(sold_last=…)`: one leading `ORDER BY` term over the whole filtered
   * window, so it holds across pages (§T93 part 3 / §T124's rule that the order is the server's).
   * `false` / absent sends nothing, so a browser that never touched the switch has a byte-identical
   * query string to the parent's.
   */
  soldLast?: boolean;
}

/**
 * The query string for `/api/listings` **and** `/api/listings/count` — the same one, so the
 * rows and their denominator cannot describe two different filters (the §T28 rule).
 *
 * `brand` / `platform` are omitted when they mean "all" (`'all'`, `''`, absent), exactly as
 * before this card; `q` is omitted when it is blank. Everything else is passed through, so
 * `q` composes with the page walk instead of replacing it.
 */
export function searchQueryParams(input: SearchQueryInput): URLSearchParams {
  const params = new URLSearchParams();
  if (input.days) params.set("days", input.days);
  if (typeof input.limit === "number") params.set("limit", String(input.limit));
  if (typeof input.offset === "number") params.set("offset", String(input.offset));
  if (typeof input.perPlatformLimit === "number") {
    params.set("per_platform_limit", String(input.perPlatformLimit));
  }
  if (input.brand && input.brand !== "all") params.set("brand", input.brand);
  if (input.platform && input.platform !== "all") params.set("platform", input.platform);
  const term = normaliseSearchTerm(input.q);
  if (term) params.set("q", term);
  // §T93 part 3: the ORDER BY rides the same query string as the filters, so the rows served
  // are ordered by the server over the whole window. Absent = the default composition, and
  // `brand-roundrobin` is never sent (it is that composition, not an order).
  if (input.sort) params.set("sort", input.sort);
  // §T129: the two filters that also have a banner chip. Same helper, same shape, so the rows and
  // the count that describes them are built from one query string rather than two.
  if (typeof input.newHours === "number" && input.newHours > 0) {
    params.set("new_hours", String(input.newHours));
  }
  if (input.priceDropOnly) params.set("price_drop", "true");
  // §T189: the `Sold last` display option. It rides the ROWS' query string only, and only when
  // the switch is on (absent = the default order, byte-identical to the parent). It is an ORDER,
  // so it deliberately does NOT reach `/api/listings/count` — a count is order-independent
  // (§T93), and `feedCountRequests()` below builds those three from a `SearchQueryInput` that
  // never carries this key, which `soldLast.test.ts` pins as an equality.
  if (input.soldLast) params.set("sold_last", "true");
  return params;
}

/**
 * Every question the feed asks `/api/listings/count` — **one request per number** (§T135).
 *
 * ## The defect this exists to make impossible
 *
 * `/api/listings/count` answers several numbers at once (`total`, `by_platform`, `all_total`,
 * `new`, `data`) and it takes the same filter predicate as `/api/listings`. §T129 needed the banner's
 * `New (24h)` chip to print the **24-hour** count, so it took the pager's own request, cloned it, and
 * forced `new_hours=24` onto the clone — then read `total` from that answer as the pager's
 * denominator. But `total` under `new_hours` *is* the 24-hour count (51381 → 1094, measured
 * 2026-12-10), so `Page 1 of 86` became `Page 1 of 2`. The owner: *"so why is there only onyl 2
 * pages, when there used to be 86"*.
 *
 * A single request can answer one question. These three each carry the predicate their own number is
 * true under, and the caller writes each number from its own answer only:
 *
 * - `window` — the **pager's denominator**: the SAME predicate as the rows it pages, so `new_hours`
 *   rides it only when the `New (24h)` filter is on (§T28). With the filter on it genuinely counts
 *   the filtered rows, which is what makes `Page 1 of 2` correct *there*.
 * - `newChip` — the banner's chip: **always** `new_hours`, whatever the filter is doing, because the
 *   chip describes the index rather than the current view. It carries no paging keys and no sort: it
 *   counts, it does not page, and `/api/listings/count` takes no `sort` at all (§T93).
 * - `priceDrops` — the `Price Drops` chip, built the same way §T129 built it: the pager's predicate
 *   plus `price_drop=true`, so the chip's number is exactly what that filter would serve.
 *
 * ### The fixes this shape rules out
 *
 * - **Dropping `new_hours` from the chip's request** (§T129's first attempt) puts the chip back to
 *   printing 51381 under the words "first seen in the last 24 hours" — a substituted number, which is
 *   worse than none.
 * - **Changing the server** to ignore `new_hours` for `total` breaks `Page 1 of 1` when the filter is
 *   on, because the denominator would then describe rows the feed is not serving.
 * - **Clamping the pager** to whatever number arrives next makes the 1,094 permanent and silent.
 */
export interface FeedCountRequestInput {
  /** §T83: the committed search term — the same one the rows' request carries. */
  q: string | null | undefined;
  brand?: string;
  platform?: string;
  /** `"30"` or `"all"` — the window toggle. */
  days?: string;
  /** §T82: the saved-items filter, the same predicate the rows' request carries. */
  watchlistOnly?: boolean;
  /** §T129: whether the toolbar's `New (24h)` filter is on — the **rows'** predicate. */
  newOnly?: boolean;
  /**
   * The chip's window, in hours. Required, not defaulted: a caller that cannot name the window it
   * is counting has not decided what the chip means, and defaulting it here is how the chip and the
   * filter drift into two slightly different windows (§T129 read one constant for both).
   */
  newWindowHours: number;
}

/** The three query strings, named for the ONE number each is allowed to supply. */
export interface FeedCountRequests {
  /** The pager's denominator, `by_platform`, `all_total` and the window age. */
  window: URLSearchParams;
  /** The banner's `New (24h)` chip: read `new` from this answer and nothing else. */
  newChip: URLSearchParams;
  /** The banner's `Price Drops` chip: read `total` from this answer and nothing else. */
  priceDrops: URLSearchParams;
}

/**
 * Build the three count requests. Pure — no fetch, no state — so the wiring can be pinned by a test
 * that never touches the network, which is precisely what §T135 lacked.
 *
 * Every request is built from `searchQueryParams()` + `watchlistQueryParams()`, the same two helpers
 * the rows' request uses, so a filter added to one is a filter added to all three and the pager can
 * never describe a different feed from the rows under it.
 */
export function feedCountRequests(input: FeedCountRequestInput): FeedCountRequests {
  // `q` is required on `SearchQueryInput`; the three requests differ only in the two chip/filter
  // predicates, so that is all `extra` is allowed to carry and `q` is supplied once, below.
  const shared = (
    extra: Pick<SearchQueryInput, "newHours" | "priceDropOnly"> = {}
  ): URLSearchParams =>
    watchlistQueryParams(
      searchQueryParams({
        q: input.q,
        brand: input.brand,
        platform: input.platform,
        days: input.days,
        ...extra,
      }),
      input.watchlistOnly === true
    );

  const newOnly = input.newOnly === true;
  return {
    // The rows' predicate, and nothing else. `new_hours` only when the filter is on.
    window: shared({ newHours: newOnly ? input.newWindowHours : null }),
    // The chip's own question: always the window, never paged, never sorted.
    newChip: shared({ newHours: input.newWindowHours }),
    // The drops chip: the rows' predicate plus the predicate that makes its number true.
    priceDrops: shared({
      newHours: newOnly ? input.newWindowHours : null,
      priceDropOnly: true,
    }),
  };
}

/**
 * Which page the walk restarts on after the term changes — `null` means "stay where you are".
 *
 * A search is a new result set, so it starts at page 1; so does clearing it (page 1 of the
 * unsearched feed). A term that differs only by surrounding whitespace is the same search,
 * so a keystroke that only adds a trailing space does not yank the reader back to page 1.
 */
export function searchPageAfter(previous: string | null | undefined, next: string | null | undefined): number | null {
  return normaliseSearchTerm(previous) === normaliseSearchTerm(next) ? null : 0;
}

/** The row shape both the reconciliation and the pager need — nothing platform-specific. */
export interface SearchableRow {
  itemKey: string;
  title: string;
  japaneseTitle?: string;
}

export interface ReconcileInput<T extends SearchableRow> {
  /** What the server sent, already mapped. */
  rows: T[];
  /** What the box holds. Blank = no search, so every row survives. */
  term: string | null | undefined;
  /** `true` when the request succeeded and answered `[]` — the §T22 authority. */
  serverAnsweredEmpty?: boolean;
  /** What the previous render held; accepted so a caller can pass it, never rendered. */
  previous?: T[];
}

/**
 * Reconcile a server answer with the client-side predicate. **The server wins.**
 *
 * - An empty, *successful* answer is the answer: `[]`, whatever was on screen before
 *   (§T22, acceptance e).
 * - With a term, the rows that survive are the ones whose `title` / `japaneseTitle` carry
 *   it — the same two fields the server searches, compared case-insensitively. This can
 *   only ever *narrow* the server's answer: a row the server did not send cannot appear
 *   here, which is what makes the server authoritative rather than advisory.
 * - With no term, every row survives — the unsearched feed (acceptance d).
 */
export function reconcileSearchRows<T extends SearchableRow>(input: ReconcileInput<T>): T[] {
  if (input.serverAnsweredEmpty) return [];
  const term = normaliseSearchTerm(input.term);
  if (!term) return input.rows;
  const needle = term.toLowerCase();
  return input.rows.filter(row => {
    const title = (row.title ?? "").toLowerCase();
    const japanese = (row.japaneseTitle ?? "").toLowerCase();
    return title.includes(needle) || japanese.includes(needle);
  });
}

/** The parts of `/api/listings/count` a search scopes. `null` = "the server did not say". */
export interface SearchScopedWindow {
  total: number | null;
  by_platform: Record<string, number> | null;
  all_total: number | null;
  /**
   * §T129: rows first seen inside the `?new_hours=` window, over the whole filtered feed — the
   * banner's `New (24h)` chip. It is **scoped by the same filters** (`brand`, `platform`, `days`,
   * `q`, `watchlist`) as everything above, because the filter it names is: the chip and the rows
   * must agree (§T129's acceptance test). `null` when the backend did not send it, which the banner
   * renders as "not reported" — never as a page count.
   */
  new: number | null;
  /** §T59's age-of-inventory block. Filter- and search-independent — passed through as is. */
  data: Partial<FeedWindowAge> | null;
}

/**
 * What to keep out of a `/api/listings/count` answer.
 *
 * The counts are search-scoped server-side already; this function exists to state
 * **which** of them move and to refuse to invent one that is missing — a missing `total`
 * keeps the previous denominator (`null` here, and the caller leaves its state alone)
 * rather than printing `Page 1 of 0`. `data` is deliberately not search-scoped.
 */
export function searchWindowCount(body: Partial<{
  total: number;
  by_platform: Record<string, number>;
  all_total: number;
  /** §T129 — the newest-window count; absent on a backend older than that card. */
  new: number;
  data: unknown;
}> | null | undefined): SearchScopedWindow {
  const b = body ?? {};
  // `null`/absent is "the server did not say"; a present object — **including `{}`**, which a
  // search that matches nothing now legitimately answers — is passed through unchanged.
  const byPlatform =
    b.by_platform && typeof b.by_platform === "object" ? (b.by_platform as Record<string, number>) : null;
  return {
    total: typeof b.total === "number" ? b.total : null,
    by_platform: byPlatform,
    all_total: typeof b.all_total === "number" ? b.all_total : null,
    // §T129: passed through on the same terms as the rest — never invented. A backend older than
    // §T129 sends no `new`, and the banner then says it was not reported rather than guessing.
    new: typeof b.new === "number" && Number.isFinite(b.new) ? b.new : null,
    data: (b.data as Partial<FeedWindowAge> | null | undefined) ?? null,
  };
}

/**
 * The pager's sentence. `Page N of M`, where `M` is the number of **pages the current
 * result set has** — with a search applied that is the match count, which is why a narrow
 * search reads `Page 1 of 1` (the user's "putting it into 1 page").
 *
 * Zero matches still reads `Page 1 of 1`, not `Page 1 of 0`: there is a page, it is empty.
 * An unanswered or unreadable count prints the page alone, exactly as the pager did before
 * §T17's count existed.
 */
export function searchPagerLabel(input: { total: number | null; pageSize: number }, page = 1): string {
  const { total } = input;
  if (total === null || typeof total !== "number" || !Number.isFinite(total)) {
    return `Page ${page}`;
  }
  return `Page ${page} of ${pagerTotalPages(input)}`;
}

/**
 * §T157: the **compact** pager label for a phone — `1/168` instead of `Page 1 of 168` (owner:
 * *"in mobile call it x/y instead of page x of y."*).
 *
 * It shares `pagerTotalPages()` with `searchPagerLabel()`, so the two widths can never disagree
 * about `M`: a narrow search reads `1/1`, zero matches reads `1/1` (there is an empty page), and a
 * zero page size cannot divide by zero. An unanswered count prints the page alone (`1`) — never a
 * dangling `1/` with nothing after the slash. The full sentence still lives on the label's
 * `title` (`pagerCountTitle` receives `searchPagerLabel(...)` at both widths), so nothing becomes
 * unreachable below `PHONE_MAX_WIDTH`.
 */
export function compactPagerLabel(input: { total: number | null; pageSize: number }, page = 1): string {
  const { total } = input;
  if (total === null || typeof total !== "number" || !Number.isFinite(total)) {
    return `${page}`;
  }
  return `${page}/${pagerTotalPages(input)}`;
}

/**
 * `M` — the page count both labels share. A non-positive page size cannot be divided by, so it is
 * treated as "all of it fits on one page" rather than silently substituting a size nobody asked
 * for; zero matches still yield 1 (an empty page), never 0.
 */
function pagerTotalPages(input: { total: number | null; pageSize: number }): number {
  const { total, pageSize } = input;
  const safeTotal = total === null || typeof total !== "number" || !Number.isFinite(total) ? 0 : total;
  return pageSize > 0 ? Math.max(1, Math.ceil(Math.max(0, safeTotal) / pageSize)) : 1;
}

/** Clearing the box — the one way back to the unsearched feed and its denominator. */
export function clearSearch(_term?: string | null): string {
  return "";
}