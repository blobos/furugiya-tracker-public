import { ListingItem } from '../types';


/**
 * Offline / first-load seed. `App` falls back to this when localStorage holds no cached
 * feed yet (fresh browser, cleared storage) or when the Python backend is unreachable;
 * real rows come from `/api/listings`. Keep it small -- it is demo data, not inventory.
 */
// Demo rows, one per brand in the curated showcase catalogue. The titles are
// generic on purpose: this file is the first thing the app renders offline, so
// it should show the *shape* of a listing (platform, price, condition, size,
// category, source URL) without publishing anybody's inventory.
export const INITIAL_LISTINGS: ListingItem[] = [
  {
    id: 'lst-01',
    itemKey: 'mercari-m849201849',
    platform: 'mercari',
    brandName: 'Yohji Yamamoto POUR HOMME',
    title: 'Wool Gabardine Drawstring Balloon Trousers',
    japaneseTitle: 'ウールギャバジン ドローコード バルーンパンツ',
    price: 46800,
    originalPrice: 58000,
    itemUrl: 'https://jp.mercari.com/item/m849201849',
    imageUrl: 'https://images.unsplash.com/photo-1594938298603-c8148c4dae35?q=80&w=800&auto=format&fit=crop',
    condition: 'Rank A (Excellent Condition)',
    size: 'Size 3 (L)',
    category: 'pants',
    firstSeenAt: '2026-09-06T21:18:00Z', // ~20 min ago
    lastSeenAt: '2026-09-06T21:35:00Z',
    sellerName: 'TokyoArchive_99',
    notes: 'Drawstring hems intact. A men\'s-line cut, filed under the house.'
  },
  {
    id: 'lst-02',
    itemKey: 'rakuten-house-8172901',
    platform: 'rakuten',
    brandName: 'Yohji Yamamoto (All Lines)',
    title: 'Wool Overshirt with Asymmetric Front Panel',
    japaneseTitle: 'ウール オーバーシャツ アシンメトリー',
    price: 38500,
    itemUrl: 'https://item.rakuten.co.jp/example-store/8172901/',
    imageUrl: 'https://images.unsplash.com/photo-1551028719-00167b16eac5?q=80&w=800&auto=format&fit=crop',
    condition: 'Rank B+ (Very Good, Minor Pilling)',
    size: 'Size M',
    category: 'outerwear',
    firstSeenAt: '2026-09-06T20:45:00Z', // ~55 min ago
    lastSeenAt: '2026-09-06T21:30:00Z',
    sellerName: 'Official Store',
    storeLocation: 'Shibuya Flagship',
    notes: 'A diffusion-line piece: one house, several labels, one search term.'
  },
  {
    id: 'lst-03',
    itemKey: '2ndst-10928374',
    platform: '2ndstreet',
    brandName: 'Comme des Garçons (Multi)',
    title: 'Deconstructed Tailored Blazer in Bonded Wool',
    japaneseTitle: '切替 テーラードジャケット 縮絨ウール',
    price: 52000,
    originalPrice: 62000,
    itemUrl: 'https://www.2ndstreet.jp/goods/detail/goodsId/10928374',
    imageUrl: 'https://images.unsplash.com/photo-1507679799987-c73779587ccf?q=80&w=800&auto=format&fit=crop',
    condition: 'Rank A (Near Mint with tags)',
    size: 'Size S',
    category: 'outerwear',
    firstSeenAt: '2026-09-06T18:50:00Z',
    lastSeenAt: '2026-09-06T21:00:00Z',
    sellerName: '2nd Street Harajuku',
    storeLocation: 'Tokyo / Harajuku',
    notes: 'A multi-line group: the catalogue row stands for every diffusion line under it.'
  },
  {
    id: 'lst-04',
    itemKey: 'kindal-kd89218',
    platform: 'kindal',
    brandName: 'Beautiful People',
    title: 'Raw Edge Cut-Off Wool Trousers with Silk Lining',
    japaneseTitle: '裁ち切り ウールスラックス 裏地シルク',
    price: 21800,
    originalPrice: 28600,
    itemUrl: 'https://shop.kind.co.jp/products/kd89218',
    imageUrl: 'https://images.unsplash.com/photo-1517445312882-bc9910d016b7?q=80&w=800&auto=format&fit=crop',
    condition: 'Rank A (Worn twice)',
    size: 'Size M',
    category: 'pants',
    firstSeenAt: '2026-09-06T17:15:00Z',
    lastSeenAt: '2026-09-06T20:50:00Z',
    sellerName: 'Kindal Shinjuku Annex',
    notes: 'A Japanese label the catalogue searches in Latin script.'
  },
  {
    id: 'lst-05',
    itemKey: 'rakuten-brandoff-77281',
    platform: 'rakuten',
    brandName: 'Mihara Yasuhiro',
    title: 'Docking Cotton Hoodie in Washed Charcoal',
    japaneseTitle: 'ドッキング プルオーバー パーカー チャコール',
    price: 24500,
    originalPrice: 32000,
    itemUrl: 'https://item.rakuten.co.jp/example-store/77281/',
    imageUrl: 'https://images.unsplash.com/photo-1556905055-8f358a7a47b2?q=80&w=800&auto=format&fit=crop',
    condition: 'Rank A (Clean, no flaws)',
    size: 'Size 48 (L)',
    category: 'tops',
    firstSeenAt: '2026-09-06T16:40:00Z',
    lastSeenAt: '2026-09-06T20:40:00Z',
    sellerName: 'archive_closet_jp',
    notes: 'The catalogue carries an `exclude` list for this one: its store search pads with sneakers.'
  },
  {
    id: 'lst-06',
    itemKey: 'mercari-m592817293',
    platform: 'mercari',
    brandName: 'Vivienne Westwood MAN',
    title: 'Checked Wool Blazer with Padded Shoulders',
    japaneseTitle: 'チェック ウール ジャケット パデッドショルダー',
    price: 32000,
    itemUrl: 'https://jp.mercari.com/item/m592817293',
    imageUrl: 'https://images.unsplash.com/photo-1596755094514-f87e34085b2c?q=80&w=800&auto=format&fit=crop',
    condition: 'Rank S (Unused New Stock with tags)',
    size: 'Size 48',
    category: 'outerwear',
    firstSeenAt: '2026-09-06T15:20:00Z',
    lastSeenAt: '2026-09-06T20:10:00Z',
    sellerName: 'ModArchive_Tokyo',
    notes: 'An English house with a men\'s line: a brand facet target, no keyword padding.'
  }
];