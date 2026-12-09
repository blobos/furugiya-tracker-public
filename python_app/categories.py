"""
Category resolution for marketplace listings.

Mercari search-result payloads (DOM path) do not expose a stable per-listing
category, and Rakuten / consignment cards provide none at all. So we resolve a
coarse product category in priority order:

  1. A known top-level Mercari category ID passed from the target search URL,
  2. Category-style keywords found in the listing title (any platform),
  3. Otherwise an empty string (unknown) so the frontend can hide it instead of
     inventing a fake category.

The returned value is one of the frontend's coarse buckets:
  `` (unknown), 'outerwear', 'tops', 'pants', 'footwear', 'accessories'
"""
from typing import Optional

# Top-level apparel category IDs on jp.mercari.com (see /search?category_id=...).
# 1 = Ladies (レディース), 2 = Men's (メンズ). Nested subcategory IDs below are
# the well-known ones these top levels branch into.
MERCARI_CATEGORY_MAP = {
    # Tops
    "11": "tops",    # Ladies トップス
    "21": "tops",    # Men's トップス
    "1143": "tops",  # Ladies ニット/セーター (sub-grouping)
    # Outerwear / jackets & coats
    "12": "outerwear",  # Ladies ジャケット/アウター
    "22": "outerwear",  # Men's ジャケット/アウター
    # Pants / trousers
    "13": "pants",   # Ladies パンツ
    "23": "pants",   # Men's パンツ
    # Footwear (靴)
    "16": "footwear",  # Ladies 靴
    "24": "footwear",  # Men's 靴
    # Accessories (bags / hats / small leather goods / accessories)
    "18": "accessories",  # Ladies バッグ
    "19": "accessories",  # Ladies 帽子
    "20": "accessories",  # Ladies アクセサリー
    "25": "accessories",  # Men's バッグ
    "26": "accessories",  # Men's 小物
}

# Keyword fallback, ordered by specificity. First category whose keyword matches
# the (lower-cased) title wins. Runs regardless of platform.
KEYWORD_CATEGORY_RULES = [
    ("footwear", ["スニーカー", "ブーツ", "sneaker", "sneakers", "boots",
                  "loafer", "loafers", "靴", "シューズ", "サンダル", "sandals"]),
    ("outerwear", ["コート", "ジャケット", "アウター", "ブルゾン", "ダウン",
                   "パーカー", "カーディガン", "jacket", "jackets", "coat",
                   "coats", "parka", "parkas", "blazer", "blazers", "down"]),
    ("pants", ["パンツ", "トラウザー", "スラックス", "ジーンズ", "デニム",
               "trouser", "trousers", "pants", "jeans", "denim", "chino",
               "chinos", "パンツ類"]),
    ("accessories", ["バッグ", "ベルト", "ウォレット", "財布", "帽子", "ハット",
                     "キャップ", "サングラス", "グラス", "ネックレス", "リング",
                     "時計", "マフラー", "スカーフ", "ウォッチ", "bag", "belt",
                     "wallet", "hat", "cap", "sunglasses", "glasses",
                     "necklace", "ring", "watch", "scarf", "頭"]),
    ("tops", ["シャツ", "トップス", "ニット", "カットソー", "t-shirt", "tshirt",
              "shirt", "shirts", "sweater", "sweaters", "knit", "polo",
              "blouse", "blouses", "tee "]),
]


def resolve_category(title: str,
                     platform: str = "",
                     category_id: Optional[str] = None) -> str:
    """Resolve a coarse category bucket for a listing.

    Args:
        title: Listing title (used for keyword fallback).
        platform: Source platform, e.g. 'mercari'.
        category_id: Optional Mercari category ID from the target URL.

    Returns:
        One of '', 'outerwear', 'tops', 'pants', 'footwear', 'accessories'.
    """
    # 1. Known Mercari category ID (most reliable when available).
    if platform == "mercari" and category_id:
        bucket = MERCARI_CATEGORY_MAP.get(str(category_id).strip())
        if bucket:
            return bucket

    # 2. Keyword fallback in the title.
    if not title:
        return ""
    normalized = title.lower().replace("_", " ").replace("-", " ")
    for bucket, keywords in KEYWORD_CATEGORY_RULES:
        for kw in keywords:
            if kw in normalized:
                return bucket

    return ""