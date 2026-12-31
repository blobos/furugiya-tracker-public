"""Relevance gate for Rakuten cards (TASKS.md section T6).

Reported symptom: "there's something wrong with one brand's filters. it's including
a lot of unrelated stuff especially in rakuten."

Cause: Rakuten does not treat a search term as a brand filter. A thin result set
is padded with other brands (a used-clothing search returns another label's denim,
a diffusion line's knit, a site's own house brand), and the scraper stored every card on the
page under the searched brand. Plus the page's own chrome ("すべてのジャンル",
"最強翌日配送とは") was parsed as a listing with price 0.

These tests pin the production rule (`filter_cards`) and the alias derivation, so
the gate cannot be loosened back into "everything matches" by accident.

Run from the repo root: `uv run pytest python_app/tests -q`
"""
from scrapers.base import brand_aliases, matches_brand_aliases
from scrapers.rakuten import (
    DROP_NAV,
    DROP_NO_PRICE,
    DROP_OFF_BRAND,
    filter_cards,
)

GROUNDY_ALIASES = brand_aliases(
    name="Ground Y",
    japanese_name="グラウンドワイ",
    keyword="groundy",
    extra="ground y, GRAUNDY, グランドワイ",
)

# One genuine card and the three kinds of row that used to survive.
CARDS = [
    {
        "item_key": "rakuten:2ndstreet:groundy-shirt",
        "title": "【中古】GROUNDY ストライプ ボウタイシャツ グレー サイズ：L 【220826】（グラウンドワイ）",
        "price": 5060,
        "item_url": "https://item.rakuten.co.jp/2ndstreet/abc123/",
    },
    {
        "item_key": "rakuten:ragtag:spaced",
        "title": "【中古】ground Yプリント長袖シャツ ホワイト サイズ：0【価格見直し】",
        "price": 4400,
        "item_url": "https://item.rakuten.co.jp/ragtag/def456/",
    },
    {
        # Rakuten's padding: a different brand entirely.
        "item_key": "rakuten:asty:other-brand",
        "title": "ディースクエアード メンズ デニムパンツ ボトムス Layered distressed jeans Blue",
        "price": 224800,
        "item_url": "https://item.rakuten.co.jp/asty-shop/e0-b946ys72zk-0387/",
    },
    {
        # Search-page chrome: a nav link, no price.
        "item_key": "rakuten:https://search.rakuten.co.jp/search/mall/groundy/",
        "title": "すべてのジャンル",
        "price": 0,
        "item_url": "https://search.rakuten.co.jp/search/mall/groundy/",
    },
    {
        # A real item page whose price never rendered.
        "item_key": "rakuten:shop:no-price",
        "title": "groundy カジュアルジャケット",
        "price": 0,
        "item_url": "https://item.rakuten.co.jp/shop/noprice/",
    },
]


def test_alias_derivation_covers_catalog_and_observed_spellings():
    assert "groundy" in GROUNDY_ALIASES
    assert "グラウンドワイ" in GROUNDY_ALIASES
    assert "groundy" in GROUNDY_ALIASES  # the separator-free spelling


def test_parenthetical_line_labels_are_not_aliases():
    aliases = brand_aliases(name="Yohji Yamamoto (All Lines)", japanese_name="ヨウジヤマモト")
    assert "yohjiyamamoto" in aliases
    assert "alllines" not in aliases  # nobody writes "(All Lines)" in a title
    # A three-word name also contributes its two-word form, because titles drop
    # the line suffix ("Yohji Yamamoto" for "Yohji Yamamoto POUR HOMME").
    assert "yohjiyamamoto" in brand_aliases(
        name="Yohji Yamamoto POUR HOMME", japanese_name="ヨウジヤマモト プールオム"
    )


def test_short_aliases_match_whole_tokens_only():
    # The RULE, not the catalogue: a hand-built two-kana alias inside longer words.
    aliases = brand_aliases(name="Ab", japanese_name="アブ")
    assert matches_brand_aliases("アブ 長袖シャツ メンズ", aliases)
    assert matches_brand_aliases("AB シャツ", aliases)
    assert not matches_brand_aliases("アブド シャツ メンズ", aliases)
    assert not matches_brand_aliases("トレーナー メンズ", aliases)


def test_empty_alias_list_passes_everything_through():
    # A target whose brand could not be resolved must never lose its whole page.
    kept, dropped = filter_cards(CARDS, None)
    assert len(kept) == 3  # everything except the two junk rows
    assert dropped == {DROP_NAV: 1, DROP_NO_PRICE: 1}


def test_filter_cards_keeps_only_genuine_cards():
    kept, dropped = filter_cards(CARDS, GROUNDY_ALIASES)

    titles = [c["title"] for c in kept]
    assert len(kept) == 2
    assert any("GROUNDY" in t for t in titles)
    assert any("ground Y" in t for t in titles)
    assert dropped == {DROP_OFF_BRAND: 1, DROP_NAV: 1, DROP_NO_PRICE: 1}


def test_filter_cards_never_keeps_search_page_urls():
    cards = [
        {
            "item_key": "rakuten:nav",
            "title": "groundy 検索結果",  # brand in the title, but not an item
            "price": 1000,
            "item_url": "https://search.rakuten.co.jp/search/mall/groundy/",
        }
    ]
    kept, dropped = filter_cards(cards, GROUNDY_ALIASES)
    assert kept == []
    assert dropped == {DROP_NAV: 1}