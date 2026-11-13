"""Consignment relevance gate (TASKS.md section T13.3).

Reported symptom: *"vector park/trefac/bazzstore is pulling in a bunch of random
stuff"*. `vector_park`, `trefac` and `bazzstore` are **multi-brand** stores: a search
for one brand returns whatever their catalogue holds, and all three scrapers stamped
every card with the *target's* brand. Five another house's shoes were filed as Mihara
Yasuhiro via vector-park.jp; ASICS / New Balance / Hard Rock Cafe were filed as Comme
des Garçons via bazzstore (230 of 555 rows, 41%). `item_key` is UNIQUE, so the first
brand to scan a product owned its label forever.

The fix has two halves, both pinned here:

- `scrapers/base.py`: `resolve_card_brand()` (the card's own brand decides, the
  title alias gate is the fallback) + `gate_consignment_rows()` (drops the rest,
  sets `brand_name`, removes the `card_brand` marker).
- The three scrapers now publish what the card says instead of the target's label.

No network: the scrapers are driven through a fake page whose `evaluate()` returns
what the in-page reader would have returned.

Run from the repo root: `uv run pytest python_app/tests -q`
"""
import asyncio

import pytest

import scrapers.base as base
import scrapers.bazzstore as bazzstore
import scrapers.trefac as trefac
import scrapers.vector_park as vector_park
from scrapers.base import brand_aliases

MIHARA = brand_aliases(name="Mihara Yasuhiro", japanese_name="ミハラヤスヒロ", keyword="Mihara Yasuhiro")


# ---------------------------------------------------------------------------
# resolve_card_brand — whose brand is this card?
# ---------------------------------------------------------------------------

def test_a_card_brand_that_matches_the_alias_wins():
    # Vector Park prints 【ミハラヤスヒロ Mihara Yasuhiro】 -- a spelling the catalogue carries.
    resolved = base.resolve_card_brand("ミハラヤスヒロ Mihara Yasuhiro", "…", MIHARA)

    assert resolved in MIHARA  # whichever alias matched; never the raw card string


def test_a_collaboration_card_still_resolves_to_the_searched_brand():
    # kindal's vendor field arrives as `asics×miharayasuhiro`; the row belongs to Mihara Yasuhiro.
    assert base.resolve_card_brand("asics×miharayasuhiro", "…", MIHARA) in MIHARA


def test_another_brands_card_is_rejected_even_if_the_title_mentions_ours():
    # The card names another house, so the title cannot rescue the row: that is exactly
    # how the 5 vector-park shoes kept being filed as Mihara Yasuhiro.
    assert base.resolve_card_brand("トリーバーチ TORY BURCH", "ミハラヤスヒロ シューズ", MIHARA) == ""


def test_without_a_card_brand_the_title_decides():
    # bazzstore's Searchanise tiles carry no vendor element at all.
    assert base.resolve_card_brand("", "ミハラヤスヒロ Mihara Yasuhiro FISH TIE メンズ", MIHARA) in MIHARA
    assert base.resolve_card_brand("", "アシックス ASICS GEL-QUANTUM 360", MIHARA) == ""


def test_an_empty_alias_list_proves_nothing_and_drops_nothing():
    # A target with no catalog row must still store what it finds.
    assert base.resolve_card_brand("Anything at all", "…", []) == "Anything at all"
    assert base.resolve_card_brand("", "Some title", []) == ""  # a title is not a brand


# ---------------------------------------------------------------------------
# gate_consignment_rows — what reaches the worker
# ---------------------------------------------------------------------------

def _row(**overrides):
    row = {
        "item_key": "vector_park:1",
        "platform": "vector_park",
        "card_brand": "",
        "title": "ミハラヤスヒロ Mihara Yasuhiro SHIRT",
        "price": 12000,
    }
    row.update(overrides)
    return row


def test_kept_rows_carry_the_card_brand_and_lose_the_marker():
    kept, dropped = base.gate_consignment_rows(
        [_row(card_brand="ミハラヤスヒロ Mihara Yasuhiro")], MIHARA, default_brand="Mihara Yasuhiro"
    )

    assert dropped == {}
    assert len(kept) == 1
    assert kept[0]["brand_name"] in MIHARA
    assert base.CARD_BRAND_FIELD not in kept[0]
    assert kept[0]["item_key"] == "vector_park:1"


def test_off_brand_rows_are_dropped_and_counted():
    rows = [
        _row(card_brand="ミハラヤスヒロ Mihara Yasuhiro"),
        _row(card_brand="トリーバーチ TORY BURCH", title="トリーバーチ TORY BURCH フラットシューズ"),
        _row(card_brand="トッズ TOD'S", title="トッズ TOD'S デニム ローファー"),
    ]

    kept, dropped = base.gate_consignment_rows(rows, MIHARA)

    assert [r["brand_name"] for r in kept] == [kept[0]["brand_name"]]
    assert kept[0]["brand_name"] in MIHARA
    assert dropped == {base.DROP_OFF_BRAND: 2}


def test_a_priceless_card_is_dropped_as_no_price():
    kept, dropped = base.gate_consignment_rows([_row(price=0)], MIHARA)

    assert kept == []
    assert dropped == {base.DROP_NO_PRICE: 1}


def test_without_aliases_every_row_is_kept_under_the_default_brand():
    rows = [_row(card_brand=""), _row(card_brand="誰でも")]

    kept, dropped = base.gate_consignment_rows(rows, [], default_brand="Mihara Yasuhiro")

    assert len(kept) == 2
    assert dropped == {}
    assert [r["brand_name"] for r in kept] == ["Mihara Yasuhiro", "誰でも"]


# ---------------------------------------------------------------------------
# The three scrapers: the card decides, not the target
# ---------------------------------------------------------------------------

class _FakePage:
    """Enough of a Playwright page for a one-page offline walk."""

    def __init__(self, cards):
        self._cards = cards
        self.url = ""
        self.visited = []

    async def evaluate(self, _script, *_args):
        return self._cards

    async def goto(self, url, wait_until=None, timeout=None):
        self.url = url
        self.visited.append(url)

    async def content(self):
        return "<html></html>"

    async def close(self):
        return None


class _FakeContext:
    def __init__(self, cards):
        self.page = _FakePage(cards)

    async def new_page(self):
        return self.page


@pytest.fixture()
def _offline_walk(monkeypatch):
    """Patch the paginator's browser-facing helpers: no network, no sleeps."""
    async def _sleep(*_args, **_kwargs):
        return None

    async def _ok(*_args, **_kwargs):
        return base.OK

    async def _grid(*_args, **_kwargs):
        return True

    async def _count(*_args, **_kwargs):
        return 1

    monkeypatch.setattr(base, "polite_sleep", _sleep)
    monkeypatch.setattr(base, "ensure_page_ok", _ok)
    monkeypatch.setattr(base, "wait_for_any", _grid)
    monkeypatch.setattr(base, "count_selector", _count)
    base.reset_page_stops()


def _vp_card(item_id, title, brand, price=12000):
    return {
        "id": item_id, "title": title, "price": price,
        "url": f"https://vector-park.jp/item/{item_id}/",
        "image": "https://vector-park.jp/img.jpg", "brand": brand,
        "condition": "Used", "is_new": 0, "is_price_drop": 0,
    }


def test_vector_park_files_each_card_under_the_brand_it_prints(_offline_walk, capsys):
    cards = [
        _vp_card("140-1", "ミハラヤスヒロ Mihara Yasuhiro 刺繍シャツ", "ミハラヤスヒロ Mihara Yasuhiro"),
        _vp_card("140-2", "トリーバーチ TORY BURCH フラットシューズ", "トリーバーチ TORY BURCH"),
    ]

    items = asyncio.run(
        vector_park.scrape_vector_park(
            _FakeContext(cards), "https://vector-park.jp/list/?bd[]=miharayasuhiro",
            brand_name="Mihara Yasuhiro", brand_aliases=MIHARA,
        )
    )

    # The TORY BURCH card is gone (it used to be stamped "Mihara Yasuhiro"), and the kept
    # row carries the card's own spelling rather than the target's label.
    assert [it["item_key"] for it in items] == ["vector_park:140-1"]
    assert items[0]["brand_name"] in MIHARA
    assert base.CARD_BRAND_FIELD not in items[0]
    out = capsys.readouterr().out
    assert "[VECTOR_PARK] Mihara Yasuhiro: kept 1, dropped {'off_brand': 1}" in out


def _trefac_card(item_id, title, brand):
    return {
        "id": item_id, "title": title, "price": 9800,
        "url": f"https://www.trefac.jp/store/{item_id}/c1/",
        "image": "https://www.trefac.jp/img.jpg", "size": "M", "brand": brand,
        "condition": "Used", "is_sold": 0, "is_new": 0, "is_price_drop": 0,
    }


def test_trefac_promotes_the_printed_brand_and_drops_the_rest(_offline_walk):
    cards = [
        _trefac_card("3115", "miharayasuhiroミハラヤスヒロ）の古着「MONOGRAM JQ KNIT VEST」", "miharayasuhiro"),
        _trefac_card("9999", "COACHコーチ）の古着「キャンベル レザー ホーボー」", "COACH"),
    ]

    items = asyncio.run(
        trefac.scrape_trefac(
            _FakeContext(cards), "https://www.trefac.jp/store/search_result.html?srchword=miharayasuhiro",
            brand_name="Yohji Yamamoto", brand_aliases=MIHARA,
        )
    )

    assert [it["item_key"] for it in items] == ["trefac:3115"]
    assert items[0]["brand_name"] in MIHARA


def _bazz_card(item_id, title):
    return {
        "id": item_id, "title": title, "price": 15000,
        "url": f"https://ec.bazzstore.com/products/{item_id}",
        "image": "https://cdn.shopify.com/x.jpg", "original_price": None,
    }


def test_bazzstore_gates_on_the_title_because_its_tiles_have_no_brand(_offline_walk, capsys):
    cards = [
        _bazz_card("1144", "ミハラヤスヒロ Mihara Yasuhiro FISH TIE メンズ"),
        _bazz_card("1145", "アシックス ASICS GEL-QUANTUM 360 I AMP ゲレメンズ"),
    ]

    items = asyncio.run(
        bazzstore.scrape_bazzstore(
            _FakeContext(cards), "https://ec.bazzstore.com/search?q=miharayasuhiro",
            brand_name="Mihara Yasuhiro", brand_aliases=MIHARA,
        )
    )

    assert [it["item_key"] for it in items] == ["bazzstore:1144"]
    assert items[0]["brand_name"] in MIHARA
    out = capsys.readouterr().out
    assert "[BAZZSTORE] Mihara Yasuhiro: kept 1, dropped {'off_brand': 1}" in out