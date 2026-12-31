import { ListingItem } from "../types";

/**
 * Brand round-robin ordering for a single-platform feed view (TASKS.md §T23).
 *
 * Why this exists: `first_seen_at` is *scan-batch* time, and one scan target is one
 * burst (Mercari's Yohji target wrote 100 rows in 35 s on 2026-10-20). Recency order
 * therefore puts an entire brand first, so a platform view looked like "mercari only
 * shows yohji" even once the view really queried the platform. No recency signal can
 * fix that until §T20's `posted_at` sweep lands, so the *order* has to share the page.
 *
 * The rule: the newest row of every brand, then the second newest of every brand, and
 * so on. Brands are led by their freshest row (not by name or row count), so a quiet
 * brand with one recent listing still leads the page. Every row is kept exactly once --
 * this is a reordering, never a filter -- and the result is deterministic for a given
 * input, which is what the pager's `OFFSET` walk needs.
 *
 * The *composition* of a page (who is on it at all) is decided by
 * `database.get_recent_listings()`: the single-platform branch ranks rows per brand for
 * the same reason. A comparator alone cannot stop one brand owning a page -- sorting
 * only permutes the rows the page already holds.
 *
 * **What is deliberately NOT in this module: an `unseen-first` comparator (§T124).** There used
 * to be one, inline in `App.tsx`, sorting the current page by `isSeen()` then `firstSeenAt`. It
 * was the defect the owner reported — *"the unseen items are per page only rather than pushed
 * all froward to the 1st pages"* — precisely because a comparator **cannot** reach a row the
 * page does not hold, which is the same argument the brand round-robin above makes about page
 * *composition*. §T124 made the order the server's (`?sort=unseen-first`, joined against
 * `viewed_items`) and deleted the comparator, so nothing here answers that key and nothing here
 * should: a second, private definition of "unseen" is how the two would drift apart.
 */
export type BrandInterleavable = { brandName?: string; firstSeenAt?: string };

/** `""`/whitespace brand names are grouped under one bucket instead of being dropped. */
const brandKey = (item: BrandInterleavable): string =>
  (item.brandName || "").trim().toLowerCase() || "\u0000unbranded";

/** Epoch ms, with an unparseable date pinned to the epoch so the order stays total. */
const seenAt = (item: BrandInterleavable): number => {
  const t = new Date(item.firstSeenAt || "").getTime();
  return Number.isFinite(t) ? t : 0;
};

const newestFirst = (a: BrandInterleavable, b: BrandInterleavable): number => seenAt(b) - seenAt(a);

/**
 * The newest row of each brand, then the next row of each brand, ...
 *
 * Rows inside a brand keep `firstSeenAt` desc order (ties keep their input order, so
 * the function is stable). Returns a new array; the input is never mutated.
 */
export const interleaveByBrand = <T extends BrandInterleavable>(
  items: T[],
  /**
   * §T70: how a row's brand is *keyed* for bucketing. Defaults to the raw spelling, which is
   * the pre-§T70 behaviour and wrong for the same reason the brand filter was: `commedesgarcons`,
   * `コムデギャルソン` and `Comme des Garçons (Multi)` are one brand to a user, so three buckets
   * meant the round-robin shared the page with ghosts of brands that are already on it. A caller
   * that knows the catalogue passes `(item) => umbrellaLabel(item.brandName, …)` and one house
   * becomes one queue.
   */
  keyOf?: (item: T) => string
): T[] => {
  if (items.length < 2) return items.slice();

  // 1. Bucket by brand, remembering each brand's first appearance for tie-breaking.
  const buckets = new Map<string, { item: T; index: number }[]>();
  items.forEach((item, index) => {
    const key = keyOf ? keyOf(item).trim().toLowerCase() || '\u0000unbranded' : brandKey(item);
    const bucket = buckets.get(key);
    if (bucket) bucket.push({ item, index });
    else buckets.set(key, [{ item, index }]);
  });

  // 2. Each brand newest-first. `index` breaks timestamp ties so two brands that share
  //    a scan batch keep a stable relative order instead of flickering between renders.
  const queues = Array.from(buckets.values()).map(bucket =>
    bucket.slice().sort((a, b) => newestFirst(a.item, b.item) || a.index - b.index).map(entry => entry.item)
  );

  // 3. Lead with the brand whose freshest row is the most recent.
  queues.sort((a, b) => newestFirst(a[0], b[0]));

  // 4. Round-robin: rank 0 of every brand, then rank 1, ...
  const out: T[] = [];
  const longest = queues.reduce((max, queue) => Math.max(max, queue.length), 0);
  for (let rank = 0; rank < longest; rank++) {
    for (const queue of queues) {
      const item = queue[rank];
      if (item !== undefined) out.push(item);
    }
  }
  return out;
};

/**
 * Listed-date ordering ("Listed: Newest first", TASKS.md §T20).
 *
 * `posted_at` is the marketplace's own listing date (Mercari's `created` epoch, overridden
 * by the item page's 出品日). It is **blank on most rows**: the value shipped on 2026-10-28,
 * so every row captured before that has no date, and Rakuten / the consignment stores never
 * expose one on their cards at all.
 *
 * The rule here is the honest one: a row with no posted date sorts by `firstSeenAt`
 * (discovery time) — its position is neither the head nor the tail of the feed, and no
 * fabricated date is invented for it. That is why the option is labelled as a *listed* sort
 * while `date-desc` stays "Newest found": the two answer different questions
 * ("what was listed last" vs "what did the scanner find last"). Backfilling the blank rows
 * would cost one item-page load each (~5,200 mercari rows measured on 2026-10-28) and is
 * deliberately out of scope.
 */
export type ListedSortable = { postedAt?: string; firstSeenAt?: string };

/** A full ISO 8601 timestamp with an explicit zone: `Date.parse()` reads it correctly. */
const ISO_WITH_ZONE =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(z|[+-]\d{2}:?\d{2})$/i;

/** A leading calendar day, in either the stored `YYYY/MM/DD` or an `YYYY-MM-DD` prefix. */
const CALENDAR_DAY = /^(\d{4})[/\-年](\d{1,2})[/\-月](\d{1,2})/;

/**
 * Epoch ms of a posted date, or `null` when the row has none worth sorting on.
 *
 * Three stored shapes are accepted, because the capture paths write different ones:
 * - `YYYY/MM/DD` (JST calendar day) — `_posted_at_from_epoch()` and the 出品日 reader;
 * - `YYYY-MM-DD`, optionally followed by a time (`2024-10-24 07:00`);
 * - a full ISO 8601 timestamp with an explicit zone, parsed by `Date.parse()`.
 *
 * A bare calendar day has no time of day, so it is anchored at **UTC midnight** rather than
 * local midnight: the order is then identical for every viewer and cannot shift across a DST
 * boundary. The detail reader keeps the rest of its line (`出品日: 2024/10/24 更新`), so a
 * trailing label is ignored rather than rejected — but a trailing *time* is honoured, so a
 * timestamp is never silently truncated to midnight.
 */
export const postedAtMs = (item: ListedSortable): number | null => {
  const raw = (item.postedAt || "").trim();
  if (!raw) return null;

  // An explicit zone means a real instant: hand it to the platform parser.
  if (ISO_WITH_ZONE.test(raw)) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
    return null;
  }

  const calendar = raw.match(CALENDAR_DAY);
  if (!calendar) {
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : null;
  }

  const [, year, month, day] = calendar;
  // `2024-10-24 07:00` / `2024-10-24T07:00` -> the time is part of the value, in UTC like
  // the calendar branch below. Anything else after the day ("更新", " 12:00 更新" handled
  // above) is a label and is ignored.
  const time = raw.slice(calendar[0].length).match(/^[T\s](\d{1,2}):(\d{2})/);
  const t = time
    ? Date.UTC(Number(year), Number(month) - 1, Number(day), Number(time[1]), Number(time[2]))
    : Date.UTC(Number(year), Number(month) - 1, Number(day));
  return Number.isFinite(t) ? t : null;
};

/**
 * The sort key for "Listed: Newest first": the posted date when the row has one, else
 * `firstSeenAt`. A blank date is therefore *not* treated as ancient (epoch) or as brand new
 * (now) — it simply ranks where the row was found.
 */
const listedMs = (item: ListedSortable): number => postedAtMs(item) ?? seenAt(item);

/**
 * Newest-listed-first, with a blank `postedAt` falling back to `firstSeenAt`.
 *
 * Total and stable: posted-date ties (and equal fallbacks) break on `firstSeenAt` desc, so a
 * Mercari batch that shares one 出品日 does not flicker between renders. Rows whose date is
 * unparseable sink to the bottom of their tie group instead of throwing.
 */
export const compareListedDesc = (a: ListedSortable, b: ListedSortable): number =>
  listedMs(b) - listedMs(a) || seenAt(b) - seenAt(a);

/** True when the row carries a real marketplace date (i.e. the sort is not guessing). */
export const hasPostedDate = (item: ListedSortable): boolean => postedAtMs(item) !== null;

/**
 * `dated` of `total` rows carry a real posted date — the number behind the `N/M dated`
 * counter next to the sort control (§T20 acceptance b).
 *
 * The fallback is only honest if it is visible: with every row dated the listed sort *is*
 * real recency, and the UI can say so; with none it is a re-labelled "Newest found". Counts
 * over the rows the user is looking at, so it never claims coverage the page does not have.
 */
export const countListedDates = (items: ListedSortable[]): { dated: number; total: number } => ({
  dated: items.reduce((count, item) => (hasPostedDate(item) ? count + 1 : count), 0),
  total: items.length,
});

/** How many distinct brands a page holds (the §T23 acceptance metric). */
export const distinctBrandCount = (items: BrandInterleavable[]): number =>
  new Set(items.map(brandKey)).size;

/** Rows belonging to the most-represented brand on a page (the §T23 acceptance metric). */
export const topBrandCount = (items: BrandInterleavable[]): number => {
  const counts = new Map<string, number>();
  let top = 0;
  for (const item of items) {
    const key = brandKey(item);
    const next = (counts.get(key) || 0) + 1;
    counts.set(key, next);
    if (next > top) top = next;
  }
  return top;
};

/**
 * True when no brand owns more of the page than an even split allows:
 * `top <= ceil(rows / distinctBrands)`.
 *
 * Pages that sit past the deepest rank of the smaller brands cannot satisfy this --
 * the tail of a finite platform window holds the leftovers of the biggest brands, and
 * every row still has to be served exactly once -- so this is exported for the tests
 * and the docs, not as a runtime gate.
 */
export const isPageBalanced = (items: BrandInterleavable[]): boolean => {
  const brands = distinctBrandCount(items);
  if (brands === 0) return true;
  return topBrandCount(items) <= Math.ceil(items.length / brands);
};

/** Convenience for callers that hold full `ListingItem`s (keeps the generic at the edge). */
export const interleaveListingsByBrand = (items: ListingItem[]): ListingItem[] => interleaveByBrand(items);