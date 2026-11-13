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