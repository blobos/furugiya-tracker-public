"""Kindal relevance gate (TASKS.md section T16).

Reported symptom: *"kindal is pulling in a bunch of stock that is not the searched
brand, under that brand name"* — e.g. `shop.kind.co.jp/products/8039001785052`, a
DSQUARED2 denim pant filed as Mihara Yasuhiro.

Cause: `kindal.py` read the DOM card grid, which on a Kindal search page is the
store-wide newest-16 block (identical for a real search and a nonsense query),
and stamped every row with the *target's* brand. `kindal:{handle}` is UNIQUE, so
the first brand to scan a product owned its label forever.

These tests pin the production reader (`parse_search_result`), the schema guard,
and the vendor-first gate (`filter_products`) against two live captures:

- `kindal_search_mihara-yasuhiro.html` — 24 correctly filtered hits (vendors
  `miharayasuhiro`, `MIHARA YASUHIRO`, `asics×miharayasuhiro`, …), while the same
  page DOM grid holds 16 unrelated cards.
- `kindal_search_nohit.html` — the store's zero-hit best-seller fallback
  (Supreme / HUMAN MADE / CHROME HEARTS), which must persist **0** rows.

Run from the repo root: `uv run pytest python_app/tests -q`
"""
import asyncio
from pathlib import Path

import pytest

import scrapers.base as base
import scrapers.kindal as kindal
from scrapers.base import brand_aliases, matches_brand_aliases

FIXTURES = Path(__file__).parent / "fixtures"
MIHARA_HTML = (FIXTURES / "kindal_search_mihara-yasuhiro.html").read_text(encoding="utf-8")
NOHIT_HTML = (FIXTURES / "kindal_search_nohit.html").read_text(encoding="utf-8")

SEARCH_URL = "https://shop.kind.co.jp/search?q=miharayasuhiro&sort=number-extra-sort1-descending"

MIHARA_ALIASES = brand_aliases(
    name="Mihara Yasuhiro", japanese_name="ミハラヤスヒロ", keyword="Mihara Yasuhiro"
)


# ---------------------------------------------------------------------------
# The payload is the search result
# ---------------------------------------------------------------------------

def test_the_payload_yields_the_24_search_hits():
    rows = kindal.parse_search_result(MIHARA_HTML)

    assert len(rows) == 24
    assert all(r["item_key"] == f"kindal:{r['handle']}" for r in rows)
    assert all(matches_brand_aliases(r["vendor"], MIHARA_ALIASES) for r in rows)


def test_prices_are_stored_in_whole_yen():
    rows = kindal.parse_search_result(MIHARA_HTML)
    prices = [r["price"] for r in rows]

    # The payload's money fields are in the minor unit (¥20,460 arrives as
    # 2046000); the DB holds whole yen.
    assert all(1000 <= p <= 500000 for p in prices)
    assert max(prices) == 66660


def test_urls_and_images_are_absolute():
    rows = kindal.parse_search_result(MIHARA_HTML)

    assert all(r["item_url"].startswith("https://shop.kind.co.jp/products/") for r in rows)
    assert all(r["image_url"].startswith("https://shop.kind.co.jp/cdn/") for r in rows)


def test_a_zero_hit_query_returns_the_fallback_list_which_the_gate_rejects():
    rows = kindal.parse_search_result(NOHIT_HTML)

    assert len(rows) == 24  # the store always returns something...
    assert not any(matches_brand_aliases(r["vendor"], MIHARA_ALIASES) for r in rows)

    kept, dropped = kindal.filter_products(rows, MIHARA_ALIASES)

    assert kept == []  # ...but none of it belongs to the searched brand
    assert dropped == {kindal.DROP_OFF_BRAND: 24}


# ---------------------------------------------------------------------------
# Schema guard
# ---------------------------------------------------------------------------

def test_a_truncated_payload_is_rejected_whole():
    truncated = MIHARA_HTML[: MIHARA_HTML.rindex("searchResult.push(") + 200]

    assert kindal.parse_search_result(truncated) == []


def test_an_object_missing_a_required_field_is_rejected_whole():
    broken = MIHARA_HTML.replace('"vendor":"miharayasuhiro"', '"vendor":""', 1)

    assert kindal.parse_search_result(broken) == []


def test_a_page_without_the_payload_returns_nothing():
    assert kindal.parse_search_result("<html><body>no results</body></html>") == []
    assert kindal.parse_search_result("") == []


# ---------------------------------------------------------------------------
# Brand comes from the product
# ---------------------------------------------------------------------------

def _product(**overrides):
    row = {
        "item_key": "kindal:x",
        "platform": "kindal",
        "handle": "x",
        "title": "miharayasuhiro テーラードジャケット",
        "vendor": "",
        "brand_tags": [],
        "brand": "",
        "price": 20000,
        "compare_at_price": None,
        "available": True,
        "item_url": "https://shop.kind.co.jp/products/x",
        "image_url": "",
        "posted_at": "",
        "condition": "",
        "size": "",
        "is_sold": 0,
        "source": "json",
    }
    row.update(overrides)
    return row


def test_collaboration_vendor_resolves_to_the_searched_brand():
    kept, dropped = kindal.filter_products([_product(vendor="asics×miharayasuhiro")], MIHARA_ALIASES)

    assert [r["brand"] for r in kept] == ["miharayasuhiro"]
    assert dropped == {}


def test_upper_case_vendor_resolves_to_the_catalog_alias():
    kept, _ = kindal.filter_products([_product(vendor="MIHARA YASUHIRO")], MIHARA_ALIASES)

    assert kept[0]["brand"] == "miharayasuhiro"


def test_a_missing_vendor_falls_back_to_the_brand_tag():
    kept, _ = kindal.filter_products(
        [_product(brand_tags=[("miharayasuhiro", "ミハラヤスヒロ")])], MIHARA_ALIASES
    )

    assert kept[0]["brand"] == "miharayasuhiro"


def test_a_row_with_neither_vendor_nor_brand_tag_is_dropped():
    kept, dropped = kindal.filter_products([_product()], MIHARA_ALIASES)

    assert kept == []
    assert dropped == {kindal.DROP_OFF_BRAND: 1}


def test_an_off_brand_vendor_is_dropped():
    kept, dropped = kindal.filter_products([_product(vendor="DSQUARED2")], MIHARA_ALIASES)

    assert kept == []
    assert dropped == {kindal.DROP_OFF_BRAND: 1}


def test_without_aliases_the_product_vendor_is_kept():
    """An unresolved target (no catalog row) must still be able to store rows."""
    kept, _ = kindal.filter_products([_product(vendor="RAGTAG")], None)

    assert kept[0]["brand"] == "RAGTAG"


# ---------------------------------------------------------------------------
# The scrape itself: which reader ran, and what reaches the worker
# ---------------------------------------------------------------------------

class _FakePage:
    """Enough of a Playwright page for an offline one-page walk."""

    def __init__(self, html):
        self._html = html
        self.url = ""
        self.visited = []

    async def goto(self, url, wait_until=None, timeout=None):
        self.url = url
        self.visited.append(url)

    async def content(self):
        return self._html

    async def close(self):
        return None


class _FakeContext:
    def __init__(self, html):
        self.page = _FakePage(html)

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
        return 16

    monkeypatch.setattr(base, "polite_sleep", _sleep)
    monkeypatch.setattr(base, "ensure_page_ok", _ok)
    monkeypatch.setattr(base, "wait_for_any", _grid)
    monkeypatch.setattr(base, "count_selector", _count)
    base.reset_page_stops()


def test_scrape_reads_the_payload_and_logs_its_source(_offline_walk, capsys):
    items = asyncio.run(
        kindal.scrape_kindal(
            _FakeContext(MIHARA_HTML), SEARCH_URL,
            brand_name="Mihara Yasuhiro", brand_aliases=MIHARA_ALIASES,
        )
    )

    assert len(items) == 24
    assert {it["brand_name"] for it in items} == {"miharayasuhiro"}
    out = capsys.readouterr().out
    # The fake page serves the same HTML for every page number, so the walk stops
    # on the second read with no new item_key; what matters here is the source.
    assert "[PAGE] kindal pages=2 items=24 stop=no_new_items source=json" in out


def test_a_broken_payload_falls_back_to_the_dom_reader(_offline_walk, monkeypatch, capsys):
    broken = MIHARA_HTML[: MIHARA_HTML.rindex("searchResult.push(") + 200]
    assert kindal.parse_search_result(broken) == []

    async def _fake_dom(page):
        return [_product(item_key="kindal:8083000203604", handle="8083000203604", vendor="miharayasuhiro")]

    monkeypatch.setattr(kindal, "_read_dom_rows", _fake_dom)

    items = asyncio.run(
        kindal.scrape_kindal(
            _FakeContext(broken), SEARCH_URL,
            brand_name="Mihara Yasuhiro", brand_aliases=MIHARA_ALIASES,
        )
    )

    assert [it["item_key"] for it in items] == ["kindal:8083000203604"]
    out = capsys.readouterr().out
    assert "[WARN] kindal: searchResult schema changed" in out
    assert "source=dom" in out


def test_a_zero_hit_brand_stores_nothing(_offline_walk, monkeypatch, capsys):
    async def _no_dom(page):
        raise AssertionError("the DOM grid must never rescue a zero-hit query")

    monkeypatch.setattr(kindal, "_read_dom_rows", _no_dom)

    items = asyncio.run(
        kindal.scrape_kindal(
            _FakeContext(NOHIT_HTML), SEARCH_URL,
            brand_name="Mihara Yasuhiro", brand_aliases=MIHARA_ALIASES,
        )
    )

    assert items == []
    out = capsys.readouterr().out
    assert "best-seller fallback" in out
    assert "source=json" in out