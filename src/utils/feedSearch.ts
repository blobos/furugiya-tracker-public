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
  return params;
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
  const { total, pageSize } = input;
  if (total === null || typeof total !== "number" || !Number.isFinite(total)) {
    return `Page ${page}`;
  }
  // A non-positive page size cannot be divided by; treat it as "all of it fits on one page"
  // rather than silently substituting a size the caller never asked for.
  const pages = pageSize > 0 ? Math.max(1, Math.ceil(Math.max(0, total) / pageSize)) : 1;
  return `Page ${page} of ${pages}`;
}

/** Clearing the box — the one way back to the unsearched feed and its denominator. */
export function clearSearch(_term?: string | null): string {
  return "";
}