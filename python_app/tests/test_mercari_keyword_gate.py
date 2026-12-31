"""The brand gate on Mercari's keyword targets (TASKS.md §T49).

Reported symptom (user, 2026-11-11): *"one brand's search on rakuten includes books,
i'm not sure if it's a rakuten problem or a filtering problem, and the same on
mercari"*.
Measured against the live table the same day: Rakuten was nearly clean because it
has the gate; **Mercari had none** — 313 of that brand's 577 rows contain no form of
the brand at all (`デュエルマスターズ 黒神龍ベルザローグ`, `GU バンドカラー…`,
`ZARA パフスリーブ トップス…`).

That brand's Mercari target is a **keyword** search (`?keyword=<brand>`), and
Mercari pads a keyword result set with loosely-related items — the same behaviour
§T6 measured on Rakuten. A **facet** target (`brand_id=…`) is the store's own brand
filter and cannot leak a different brand, so it stays exactly as it was.

These tests pin:
- the target-kind helper (`mercari_target_is_keyword`) on the real target URLs,
- the extraction-time gate (`filter_keyword_cards`) as a pure function,
- and the effect on `scrape_mercari()` itself: what a keyword target returns, what
  an empty alias list does, and that a facet target never consults the gate.

No network: the page is a fake that answers the search XHR (the shape
`tests/test_pagination.py` uses) or renders cards for the DOM reader.
"""
import asyncio
import json

import pytest

from scrapers import base
from scrapers import mercari as mercari_scraper

# The two target kinds, verbatim from the live `targets` table (2026-11-11).
KEYWORD_URL = "https://jp.mercari.com/search?keyword=beautiful%20people&sort=created_time&order=desc"
FACET_URL = "https://jp.mercari.com/search?brand_id=23288&sort=created_time&order=desc"
class _FakeRequest:
    def __init__(self, headers, post_data):
        self._headers = headers
        self.post_data = post_data

    async def all_headers(self):
        return dict(self._headers)


class _FakeResponse:
    def __init__(self, url, payload, post_data):
        self.url = url
        self._payload = payload
        self.request = _FakeRequest({"dpop": "proof"}, post_data)

    async def json(self):
        return self._payload


class _Page:
    """A page that answers the search XHR on load, or renders `cards` for the DOM."""

    def __init__(self, page1=None, cards=None):
        self.page1 = page1
        self.cards = cards
        self.listeners = []
        self.visited = []
        self.url = ""
        self.mouse = self

    # navigation -------------------------------------------------------------
    async def goto(self, url, wait_until=None, timeout=None):
        self.url = url
        self.visited.append(url)
        if self.page1 is None:
            return
        response = _FakeResponse(
            mercari_scraper.MERCARI_SEARCH_API,
            self.page1,
            json.dumps({"pageSize": 120, "pageToken": "", "searchCondition": {}}),
        )
        for handler in self.listeners:
            handler(response)

    def on(self, event, handler):
        if event == "response":
            self.listeners.append(handler)

    # page surface -----------------------------------------------------------
    async def evaluate(self, script, arg=None):
        if script == mercari_scraper.MERCARI_FETCH_SEARCH_JS:
            return {"status": 401, "body": None}  # no later batches here
        if script == mercari_scraper.DOM_EXTRACT_JS:
            return list(self.cards or [])
        return ""

    async def wait_for_selector(self, selector, timeout=None):
        return None

    async def wait_for_function(self, script, arg=None, timeout=None, polling=None):
        return None

    async def wheel(self, x, y):
        return None

    async def close(self):
        return None


class _Context:
    def __init__(self, page):
        self.page = page

    async def new_page(self):
        return self.page


def _api_item(item_id, name, **overrides):
    raw = {
        "id": item_id,
        "name": name,
        "price": "15000",
        "status": "ITEM_STATUS_ON_SALE",
        "created": "1760000000",
        "thumbnails": [f"https://static.mercdn.net/thumb/item/webp/{item_id}_1.jpg"],
    }
    raw.update(overrides)
    return raw


def _page(items):
    return {"meta": {"numFound": str(len(items)), "nextPageToken": ""}, "items": items}


def _patch(monkeypatch):
    async def _sleep(*_args, **_kwargs):
        return None

    async def _ok(_page, _platform, _url):
        return base.OK

    monkeypatch.setattr(base, "polite_sleep", _sleep)
    monkeypatch.setattr(base, "ensure_page_ok", _ok)
    monkeypatch.setattr(mercari_scraper, "MERCARI_FETCH_DETAILS", False)
    monkeypatch.setattr(mercari_scraper, "API_CAPTURE_TIMEOUT_MS", 50)


def _titles(items):
    return [it["title"] for it in items]

# `aliases_for_target()` output for the `Beautiful People` catalog row
# (`name='Beautiful People'`, `japanese_name='ビューティフルピープル'`,
# `keyword='Beautiful People'`) -- one Latin form and one kana form.
BEAUTIFUL_ALIASES = ["beautifulpeople", "ビューティフルピープル"]
# ---------------------------------------------------------------------------
# The target-kind helper
# ---------------------------------------------------------------------------
def test_a_keyword_target_is_gated_and_a_facet_target_is_not():
    """`brand_id=` is the store's own brand filter; `keyword=` is a padded search."""
    assert mercari_scraper.mercari_target_is_keyword(KEYWORD_URL) is True
    assert mercari_scraper.mercari_target_is_keyword(FACET_URL) is False
    # An empty `keyword=` (bookmarks_parser writes `?keyword=&brand_id=…`) is a facet.
    assert mercari_scraper.mercari_target_is_keyword(
        "https://jp.mercari.com/search?keyword=&brand_id=4059%2C24353&sort=created_time"
    ) is False
    # Both spellings appear in the shipped seed list.
    assert mercari_scraper.mercari_target_is_keyword(
        "https://jp.mercari.com/search?keyword=mihara%20yasuhiro&brand_id=16517&status=on_sale"
    ) is True
    # Nothing to search on is not a keyword target.
    assert mercari_scraper.mercari_target_is_keyword("https://jp.mercari.com/search") is False
    assert mercari_scraper.mercari_target_is_keyword("") is False


# ---------------------------------------------------------------------------
# The extraction-time gate, as a pure function
# ---------------------------------------------------------------------------
def test_a_keyword_target_drops_a_card_that_names_another_brand():
    """A padded card ('ZARA パフスリーブ トップス') must not survive a keyword target."""
    cards = [
        {"title": "ZARA パフスリーブ トップス ホワイト", "price": 1200},
        {"title": "デュエルマスターズ 黒神龍ベルザローグ", "price": 800},
        {"title": "ビューティフルピープル カットソー サイズ2", "price": 9000},
    ]

    kept, dropped = mercari_scraper.filter_keyword_cards(cards, BEAUTIFUL_ALIASES)

    assert _titles(kept) == ["ビューティフルピープル カットソー サイズ2"]
    assert dropped == 2


def test_a_keyword_target_keeps_a_card_naming_the_brand():
    cards = [
        {"title": "BEAUTIFUL PEOPLE ウール テーラードジャケット 46", "price": 22000},
        {"title": "beautiful people ニット ベスト ブラック", "price": 8000},
    ]

    kept, dropped = mercari_scraper.filter_keyword_cards(cards, BEAUTIFUL_ALIASES)

    assert _titles(kept) == [c["title"] for c in cards]
    assert dropped == 0


def test_a_keyword_target_keeps_the_katakana_spelling():
    """The brand is written in kana as often as in Latin; both must pass."""
    cards = [{"title": "ビューティフルピープル シャツ 白", "price": 7000}]

    kept, dropped = mercari_scraper.filter_keyword_cards(cards, BEAUTIFUL_ALIASES)

    assert _titles(kept) == ["ビューティフルピープル シャツ 白"]
    assert dropped == 0


def test_an_empty_alias_list_gates_nothing():
    """A target whose brand could not be resolved must not lose its whole page."""
    cards = [{"title": "ZARA パフスリーブ トップス", "price": 1200}]

    kept, dropped = mercari_scraper.filter_keyword_cards(cards, [])

    assert _titles(kept) == ["ZARA パフスリーブ トップス"]
    assert dropped == 0


# ---------------------------------------------------------------------------
# The effect on scrape_mercari()
# ---------------------------------------------------------------------------
def test_a_keyword_target_drops_a_padded_card_before_it_is_stored(monkeypatch):
    _patch(monkeypatch)
    page = _Page(page1=_page([
        _api_item("z1", "ZARA パフスリーブ トップス ホワイト"),
        _api_item("m1", "ビューティフルピープル カットソー サイズ2"),
    ]))

    items = asyncio.run(
        mercari_scraper.scrape_mercari(
            _Context(page), KEYWORD_URL, brand_name="Beautiful People",
            brand_aliases=BEAUTIFUL_ALIASES,
        )
    )

    assert [it["item_key"] for it in items] == ["mercari:m1"]
    # The `[PAGE] … items=` line reports what survives, so a thin target says why.
    assert base.get_page_stops()[-1]["items"] == 1


def test_a_keyword_target_gates_the_dom_fallback_too(monkeypatch):
    """The gate runs on extraction, not on one reader: the DOM path is gated too."""
    _patch(monkeypatch)
    page = _Page(page1=None, cards=[
        {"id": "d1", "title": "GU バンドカラースリットロングシャツ", "price": 1500,
         "url": "https://jp.mercari.com/item/d1", "image": "", "is_sold": 0},
        {"id": "d2", "title": "BEAUTIFUL PEOPLE シャツ", "price": 9000,
         "url": "https://jp.mercari.com/item/d2", "image": "", "is_sold": 0},
    ])

    items = asyncio.run(
        mercari_scraper.scrape_mercari(
            _Context(page), KEYWORD_URL, brand_name="Beautiful People",
            brand_aliases=BEAUTIFUL_ALIASES,
        )
    )

    assert [it["item_key"] for it in items] == ["mercari:d2"]


def test_a_facet_target_is_not_gated(monkeypatch):
    """A `brand_id=` target returns exactly what the page gave, gate never consulted."""
    _patch(monkeypatch)
    consulted = []

    def _explode(*args, **_kwargs):
        consulted.append(args)
        raise AssertionError("the brand gate must not be consulted for a facet target")

    monkeypatch.setattr(mercari_scraper, "matches_brand_aliases", _explode)

    # A facet page carries the store's own brand: these titles name no brand at
    # all (the seller left it as 「その他」), and every one of them must survive.
    page = _page([
        _api_item("f1", "ウール テーラードジャケット 46"),
        _api_item("f2", "ニット ベスト ブラック"),
    ])

    items = asyncio.run(
        mercari_scraper.scrape_mercari(
            _Context(_Page(page1=page)), FACET_URL, brand_name="Mihara Yasuhiro",
            brand_aliases=["miharayasuhiro", "ミハラヤスヒロ"],
        )
    )

    assert [it["item_key"] for it in items] == ["mercari:f1", "mercari:f2"]
    assert consulted == []
    # And the `[PAGE]` line is the one a facet target printed before §T49: no
    # cards/advertised measurement, because this reader has no gate to measure.
    entry = base.get_page_stops()[-1]
    assert "cards" not in entry and "advertised" not in entry and "examined" not in entry


@pytest.fixture(autouse=True)
def _reset_page_telemetry():
    base.reset_page_stops()
    yield
    base.reset_page_stops()