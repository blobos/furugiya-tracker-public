/**
 * A **brand umbrella**: catalogue brands that are sublabels of one house, which a user picks as
 * one brand (TASKS.md §T70).
 *
 * The report behind this: one house filed under several of its own lines showed *nothing* when
 * a single line's pill was picked. Two separate defects produced it, and this table is the half
 * that is a *display decision* rather than a spelling one:
 *
 * - a stored spelling the catalogue does not carry used to be filtered out by an exact string
 *   compare — that is `utils/brandMatch.ts`'s job;
 * - and a house's lines are one brand to a shopper but separate catalogue rows, so picking one
 *   hid the other's rows.
 *
 * **Nothing here changes what is stored.** `listings.brand_name` and the `brands` table keep
 * their own spellings and their own rows — the umbrella is applied when a row is *matched and
 * grouped in the feed*, and (since §T88) a parent/child *link* may also be stored on the brand
 * row. This table is the display grouping; the link is the stored relationship.
 *
 * The map is explicit on purpose — a derived rule ("take the first two words") is exactly how a
 * short fragment became a spelling of an unrelated line. If a house gains a line, add one line
 * here.
 */
export interface BrandUmbrella {
  /** What the picker shows and what a row groups under. Matches a catalogue `name` exactly. */
  umbrella: string;
  /** Catalogue `name`s folded into it. The umbrella's own name may appear here too, harmlessly. */
  members: string[];
}

/**
 * The houses whose lines are one brand to a shopper.
 *
 * Every member is a **real catalogue row** (`MASTER_CATALOG`); coverage lives in
 * `src/utils/brandMatch.test.ts` §8, which fails if a member stops existing. Adding a member
 * that is not in the catalogue would silently do nothing, which is why it is asserted.
 */
export const BRAND_UMBRELLAS: BrandUmbrella[] = [
  {
    umbrella: 'Yohji Yamamoto (All Lines)',
    members: ['Yohji Yamamoto (All Lines)', 'Yohji Yamamoto POUR HOMME'],
  },
  {
    umbrella: 'Comme des Garçons (Multi)',
    // Only one CDG row exists in the catalogue today. Keeping the table entry explicit means
    // any HOMME / SHIRT / NOIR line added later is one comma away from joining, rather than
    // silently becoming a rival pill — the defect this card is about.
    members: ['Comme des Garçons (Multi)'],
  },
  {
    umbrella: 'Beautiful People',
    members: ['Beautiful People'],
  },
  {
    umbrella: 'Mihara Yasuhiro',
    members: ['Mihara Yasuhiro'],
  },
];

export interface BrandEntry {
  id: string;
  name: string;
  japaneseName: string;
  mercariBrandIds: string;
  defaultCategoryId?: string;
  keyword?: string;
  exclude?: string;
  /** Extra spellings a listing title may use (comma-separated). Mirrors
   *  `brands.aliases` in SQLite; the Rakuten scraper gates cards on these. */
  aliases?: string;
  notes?: string;
}

/**
 * The catalogue is a *list of brands to track*, and in this public mirror it is a
 * curated demo set of five — enough to show the shape of the data (a line name, a
 * multi-line group, a Japanese-first label, an archive name, an English house)
 * without publishing anybody's own watchlist.
 *
 * To use this for real, replace the five rows below with your own. `id` must be
 * unique and is what `brands.id` refers to; everything the scrapers need comes
 * from the fields beside it, so adding a row is the whole change:
 *
 *   name               the catalogue spelling — this is what `?brand=` matches
 *   japaneseName       the Japanese spelling, used as an alias for gating
 *   mercariBrandIds    comma-separated Mercari brand facets
 *   defaultCategoryId  Mercari category id, when the brand needs narrowing
 *   keyword            the store search term, when a facet alone is too broad
 *   exclude            store-side `exclude_keyword` padding
 *   aliases            extra title spellings a gate should accept
 */
export const MASTER_CATALOG: BrandEntry[] = [
  { id: "1", name: "Yohji Yamamoto POUR HOMME", japaneseName: "ヨウジヤマモト プールオム", mercariBrandIds: "51232", defaultCategoryId: "2", notes: "Main men's line" },
  { id: "2", name: "Yohji Yamamoto (All Lines)", japaneseName: "ヨウジヤマモト", mercariBrandIds: "51232,7361,51233,7486,6887,7562,1253,16258,46010,53500", defaultCategoryId: "2", aliases: "ground y, グラウンドワイ", notes: "All Yohji diffusion lines" },
  { id: "3", name: "Comme des Garçons (Multi)", japaneseName: "コムデギャルソン", mercariBrandIds: "563,7319,7320,7321,29860,7812,7831,17687,7322,11605", defaultCategoryId: "2", exclude: "play", aliases: "commedesgarcons, commedesgarcon", notes: "Homme Plus, Shirt, Noir, etc." },
  { id: "4", name: "Beautiful People", japaneseName: "ビューティフルピープル", mercariBrandIds: "5185", defaultCategoryId: "3088", keyword: "Beautiful People", exclude: "GU, バッグ", notes: "Exclude bags/GU" },
  { id: "5", name: "Mihara Yasuhiro", japaneseName: "ミハラヤスヒロ", mercariBrandIds: "1888,13164", keyword: "Mihara Yasuhiro", exclude: "gu, スニーカー, ハンク, Blakey, peterson, ピーターソン, ブレイキー, BAKE", notes: "Exclude sneakers/GU/Blakey" },
  { id: "6", name: "Vivienne Westwood MAN", japaneseName: "ヴィヴィアンウエストウッドマン", mercariBrandIds: "7554", defaultCategoryId: "2", notes: "Category 2" }
];

export function buildMercariUrl(b: BrandEntry, sort: "date" | "price" = "date"): string {
  const params = new URLSearchParams();
  if (b.mercariBrandIds) params.set("brand_id", b.mercariBrandIds);
  if (b.defaultCategoryId) params.set("category_id", b.defaultCategoryId);
  if (b.keyword) params.set("keyword", b.keyword);
  if (b.exclude) params.set("exclude_keyword", b.exclude);

  if (sort === "price") {
    params.set("sort", "price");
    params.set("order", "asc");
  } else {
    params.set("sort", "created_time");
    params.set("order", "desc");
  }
  return `https://jp.mercari.com/search?${params.toString()}`;
}

export function buildRakutenUrl(b: BrandEntry, sort: "date" | "price" = "date"): string {
  const query = b.keyword || b.name;
  const encoded = encodeURIComponent(`"${query}"`);
  const sortCode = sort === "price" ? "2" : "4";
  return `https://search.rakuten.co.jp/search/mall/${encoded}/551177/?s=${sortCode}`;
}