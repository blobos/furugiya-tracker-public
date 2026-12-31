"""Bazzstore JSON fallback (TASKS.md section T5).

Reported symptom: *"bazzstore doesn't work"*. The store's grid is a Searchanise
widget; `scrape_bazzstore()` polled up to 45 s for `li.snize-product` and returned
nothing when it did not appear, and the sweep still reported `completed` — the
silent-zero shape §T0 warns about (5 targets -> 19 rows across 2 brands).

Bazzstore is a Shopify storefront whose search results come from Searchanise, so
the same product data is reachable without the widget. The scraper keeps the
widget as the **primary** path and degrades to the feed the widget itself reads
(`searchserverapi.com/getresults?api_key=…&q=…&startIndex=…`) when the widget
produces nothing.

Pinned here:

- the fallback runs when the widget renders nothing, and **never** when it does;
- its rows go through `gate_consignment_rows()` exactly like widget rows, so an
  off-brand hit is dropped and `brand_name` comes from the title alias;
- a refused feed is reported as a stop reason, not as an empty result;
- the row shape (key/url/price/original price) matches the widget reader's.

No network and no browser: the fake context answers `request.get()` with canned
Searchanise JSON and the fake page answers `evaluate()`/`content()` with what the
widget would render.

Run from the repo root: `docker run --rm furugiya-test`
"""
import asyncio
import json
from urllib.parse import parse_qs, urlsplit

import pytest

import scrapers.base as base
import scrapers.bazzstore as bazzstore
from scrapers.base import brand_aliases

MIHARA = brand_aliases(name="Mihara Yasuhiro", japanese_name="ミハラヤスヒロ", keyword="Mihara Yasuhiro")
SEARCH_URL = "https://ec.bazzstore.com/pages/search-results-page?q=miharayasuhiro"

# The widget's own script tag: the fallback reads its key off the live page.
PAGE_HTML = (
    '<html><head><script src="https://searchanise-ef84.kxcdn.com/widgets/'
    'shopify/init.js?a=TESTKEY1234&shop=bazzstore-reinc.myshopify.com"></script>'
    '</head><body><div class="snize-search-results"></div></body></html>'
)


def _feed_item(handle, title, price="15000.0000", list_price="15000.0000", image=""):
    return {
        "title": title,
        "link": f"/products/{handle}",
        "price": price,
        "list_price": list_price,
        "image_link": image,
        "vendor": "千歳烏山南口店",
        "product_code": handle,
    }


# A feed with one Mihara Yasuhiro hit and one off-brand (ASICS) hit.
FEED_PAGES = {
    0: {"totalItems": 2, "itemsPerPage": 10, "startIndex": 0, "items": [
        _feed_item("1144", "ミハラヤスヒロ Mihara Yasuhiro FISH TIE メンズ"),
        _feed_item("1145", "アシックス ASICS GEL-QUANTUM 360 ゲレメンズ"),
    ]},
}


class FakeApiResponse:
    def __init__(self, payload, status=200):
        self.status = status
        self._payload = payload

    async def text(self):
        return self._payload if isinstance(self._payload, str) else json.dumps(self._payload)


class FakeRequest:
    """`context.request` — records every feed URL it was asked for."""

    def __init__(self, pages=None, status=200):
        self.pages = pages if pages is not None else FEED_PAGES
        self.status = status
        self.calls = []

    async def get(self, url, timeout=None):
        self.calls.append(url)
        params = parse_qs(urlsplit(url).query)
        start = int((params.get("startIndex") or ["0"])[0])
        page = self.pages.get(start)
        if page is None:
            return FakeApiResponse({"totalItems": 0, "items": []}, status=self.status)
        return FakeApiResponse(page, status=self.status)


class FakePage:
    """Playwright-ish page: the widget renders `cards`, or nothing at all."""

    def __init__(self, cards=None, html=PAGE_HTML):
        self.cards = cards or []
        self.html = html
        self.visited = []
        self.url = ""

    async def goto(self, url, wait_until=None, timeout=None):
        self.url = url
        self.visited.append(url)

    async def evaluate(self, _script, *_args, **_kwargs):
        return self.cards

    async def content(self):
        return self.html

    async def close(self):
        return None


class FakeContext:
    def __init__(self, page, request=None):
        self.page = page
        self.request = request if request is not None else FakeRequest()

    async def new_page(self):
        return self.page


@pytest.fixture(autouse=True)
def _offline(monkeypatch):
    """No network, no sleeps, no WAF round trip, no 45 s wait for a widget."""

    async def _sleep(*_args, **_kwargs):
        return None

    async def _ok(*_args, **_kwargs):
        return base.OK

    async def _grid(page, *_args, **_kwargs):
        # "The widget appeared" == the page has tiles to read, which is exactly
        # what the fake page carries. No cards -> the widget never rendered.
        return bool(getattr(page, "cards", None))

    async def _count(page, *_args, **_kwargs):
        return len(getattr(page, "cards", None) or [])

    monkeypatch.setattr(base, "polite_sleep", _sleep)
    monkeypatch.setattr(base, "ensure_page_ok", _ok)
    monkeypatch.setattr(base, "wait_for_any", _grid)
    monkeypatch.setattr(base, "count_selector", _count)
    base.reset_page_stops()
    yield
    base.reset_page_stops()


def _scrape(context):
    return asyncio.run(
        bazzstore.scrape_bazzstore(
            context, SEARCH_URL, brand_name="Mihara Yasuhiro", brand_aliases=MIHARA
        )
    )


# ---------------------------------------------------------------------------
# (a) the fallback runs only when the widget does not appear
# ---------------------------------------------------------------------------

def test_the_fallback_runs_when_the_widget_does_not_appear():
    context = FakeContext(FakePage(cards=[]))

    items = _scrape(context)

    # The widget rendered nothing, so the feed was asked — for the target's own
    # `q=` term, with the key read off the live page.
    assert context.request.calls, "the JSON fallback was never used"
    params = parse_qs(urlsplit(context.request.calls[0]).query)
    assert params["q"] == ["miharayasuhiro"]
    assert params["api_key"] == ["TESTKEY1234"]
    # ... and the rows are the feed's, gated down to the one Mihara Yasuhiro hit.
    assert [it["item_key"] for it in items] == ["bazzstore:1144"]


def test_the_fallback_is_not_used_when_the_widget_renders():
    cards = [
        {"id": "1144", "title": "ミハラヤスヒロ Mihara Yasuhiro FISH TIE メンズ", "price": 15000,
         "url": "https://ec.bazzstore.com/products/1144",
         "image": "https://cdn.shopify.com/x.jpg", "original_price": None},
    ]
    context = FakeContext(FakePage(cards=cards))

    items = _scrape(context)

    assert [it["item_key"] for it in items] == ["bazzstore:1144"]
    assert context.request.calls == [], "the fallback must not run when the widget worked"


def test_the_fallback_is_logged_so_a_zero_cannot_look_like_a_complete_read(capsys):
    _scrape(FakeContext(FakePage(cards=[])))

    out = capsys.readouterr().out
    assert "falling back to the search feed for 'miharayasuhiro'" in out
    assert "source=json" in out


def test_a_widget_win_is_logged_as_the_widget_source(capsys):
    cards = [
        {"id": "1144", "title": "ミハラヤスヒロ Mihara Yasuhiro FISH TIE", "price": 15000,
         "url": "https://ec.bazzstore.com/products/1144",
         "image": "", "original_price": None},
    ]
    _scrape(FakeContext(FakePage(cards=cards)))

    assert "source=widget" in capsys.readouterr().out


# ---------------------------------------------------------------------------
# (b) fallback rows go through the same brand gate as widget rows
# ---------------------------------------------------------------------------

def test_fallback_rows_pass_the_brand_gate_like_widget_rows(capsys):
    items = _scrape(FakeContext(FakePage(cards=[])))

    # The feed offered ASICS as well; the title alias gate dropped it, exactly as
    # it drops an off-brand Searchanise tile.
    assert [it["item_key"] for it in items] == ["bazzstore:1144"]
    assert items[0]["brand_name"] in MIHARA
    assert base.CARD_BRAND_FIELD not in items[0]
    assert "kept 1, dropped {'off_brand': 1}" in capsys.readouterr().out


def test_the_feed_vendor_is_never_taken_as_the_card_brand():
    """The feed's `vendor` is the *branch* ("千歳烏山南口店"), never a brand.

    Publishing it would hand `resolve_card_brand()` a card brand that cannot
    match an alias, and every fallback row would be dropped as off-brand.
    """
    rows = bazzstore.fallback_rows(FEED_PAGES[0]["items"])

    assert [r["card_brand"] for r in rows] == ["", ""]


def test_fallback_rows_mirror_the_widget_row_shape():
    rows = bazzstore.fallback_rows(
        [
            _feed_item("1144", "ミハラヤスヒロ Mihara Yasuhiro FISH TIE メンズ",
                       price="12090.0000", list_price="19990.0000",
                       image="https://cdn.shopify.com/a.jpg"),
            # A full-price item: the feed repeats the price in `list_price`.
            _feed_item("1145", "ミハラヤスヒロ Mihara Yasuhiro TEE",
                       price="4390.0000", list_price="4390.0000"),
        ]
    )

    first = rows[0]
    assert first["item_key"] == "bazzstore:1144"
    assert first["platform"] == "bazzstore"
    assert first["item_url"] == "https://ec.bazzstore.com/products/1144"
    assert first["price"] == 12090
    assert first["original_price"] == 19990  # a *different* list price
    assert first["image_url"] == "https://cdn.shopify.com/a.jpg"
    assert first["is_sold"] == 0
    # The feed repeats the current price in `list_price` on full-price items:
    # that is not a sale, so it must not read as an original price.
    assert rows[1]["original_price"] is None


def test_a_linkless_or_priceless_feed_item_is_not_invented():
    rows = bazzstore.fallback_rows(
        [
            {"title": "no link", "price": "100"},
            {"title": "", "link": "/products/1", "price": "100"},
            {"title": "no price", "link": "/products/2", "price": ""},
            "not a dict",
        ]
    )

    # A missing link/title has no key to store, so it is skipped here. A price-less
    # item keeps price 0 and is dropped by the gate as `no_price` -- that is the
    # gate's job, not the mapper's.
    assert [r["item_key"] for r in rows] == ["bazzstore:2"]
    kept, dropped = base.gate_consignment_rows(rows, MIHARA)
    assert kept == []
    assert dropped == {base.DROP_NO_PRICE: 1}


# ---------------------------------------------------------------------------
# A refused feed is a stop reason, never a silent zero
# ---------------------------------------------------------------------------

def _request_answering(monkeypatch, payload, status=200):
    """A `FakeRequest` whose every GET answers `payload` with `status`."""
    request = FakeRequest(pages={})
    response = FakeApiResponse(payload, status=status)

    async def _get(url, timeout=None):
        request.calls.append(url)
        return response

    monkeypatch.setattr(request, "get", _get)
    return request


def test_a_refused_feed_is_reported_not_silently_zero(capsys, monkeypatch):
    # What `/search/suggest.json` answers on this store; the feed's own error
    # envelope is read the same way.
    request = _request_answering(
        monkeypatch,
        {"status": 417, "message": "Expectation Failed",
         "description": "Unsupported buyer locale"},
    )

    items = _scrape(FakeContext(FakePage(cards=[]), request=request))

    assert items == []
    out = capsys.readouterr().out
    # The refusal is named, and the stop reason is recorded instead of the walk
    # reporting end_of_results on a page it never read.
    assert "JSON fallback refused (bad_answer)" in out
    assert "json_stop=api_unavailable" in out


def test_a_blocked_feed_is_reported_as_blocked(capsys, monkeypatch):
    request = _request_answering(
        monkeypatch, "<html><body>Access Denied</body></html>", status=403
    )

    _scrape(FakeContext(FakePage(cards=[]), request=request))

    assert "json_stop=blocked" in capsys.readouterr().out


def test_a_feed_that_raises_leaves_the_widget_result_alone(capsys, monkeypatch):
    request = FakeRequest(pages={})

    async def _boom(url, timeout=None):
        raise RuntimeError("connection reset")

    monkeypatch.setattr(request, "get", _boom)

    items = _scrape(FakeContext(FakePage(cards=[]), request=request))

    assert items == []
    assert "JSON fallback refused (request_failed" in capsys.readouterr().out


# ---------------------------------------------------------------------------
# The feed helpers
# ---------------------------------------------------------------------------

def test_search_term_reads_the_targets_own_query():
    assert bazzstore.search_term(SEARCH_URL) == "miharayasuhiro"
    assert bazzstore.search_term(
        "https://ec.bazzstore.com/search?q=%E3%83%9F%E3%83%8F%E3%83%A9%E3%83%A4%E3%82%B9%E3%83%92%E3%83%AD"
    ) == "ミハラヤスヒロ"
    assert bazzstore.search_term("https://ec.bazzstore.com/collections/all") == ""


def test_search_api_url_pages_by_start_index():
    url = bazzstore.search_api_url("KEY", "miharayasuhiro", 20)

    params = parse_qs(urlsplit(url).query)
    assert url.startswith(bazzstore.SEARCH_API_BASE)
    assert params["q"] == ["miharayasuhiro"]
    assert params["api_key"] == ["KEY"]
    assert params["startIndex"] == ["20"]
    assert params["itemsPerPage"] == [str(bazzstore.SEARCH_ITEMS_PER_PAGE)]


def test_the_api_key_is_read_off_the_page_not_hard_coded():
    assert asyncio.run(bazzstore._read_api_key(FakePage(html=PAGE_HTML))) == "TESTKEY1234"


def test_a_page_with_no_widget_script_falls_back_to_the_captured_key():
    page = FakePage(html="<html><body>nothing here</body></html>")

    assert asyncio.run(bazzstore._read_api_key(page)) == bazzstore.SEARCH_API_KEY_FALLBACK


def test_the_walk_pages_the_feed_until_total_items_is_reached():
    """`startIndex` is a cursor: page 2 is asked for only while items remain."""
    pages = {
        0: {"totalItems": 12, "items": [
            _feed_item(str(1000 + i), f"ミハラヤスヒロ Mihara Yasuhiro item {i}") for i in range(10)
        ]},
        10: {"totalItems": 12, "items": [
            _feed_item("2000", "ミハラヤスヒロ Mihara Yasuhiro last a"),
            _feed_item("2001", "ミハラヤスヒロ Mihara Yasuhiro last b"),
        ]},
    }
    request = FakeRequest(pages=pages)

    items = _scrape(FakeContext(FakePage(cards=[]), request=request))

    assert len(items) == 12
    starts = [parse_qs(urlsplit(u).query)["startIndex"][0] for u in request.calls]
    assert starts == ["0", "10"]  # totalItems reached: no third request


def test_the_probe_switch_takes_the_widget_out_of_the_way(monkeypatch, capsys):
    """`BAZZSTORE_FORCE_JSON` is how acceptance (c) forces the widget absent."""
    import config

    monkeypatch.setattr(config, "BAZZSTORE_FORCE_JSON", True)
    # Cards present, so the widget *would* have worked: the switch must win.
    cards = [
        {"id": "9999", "title": "ミハラヤスヒロ Mihara Yasuhiro WIDGET ONLY", "price": 15000,
         "url": "https://ec.bazzstore.com/products/9999",
         "image": "", "original_price": None},
    ]
    context = FakeContext(FakePage(cards=cards))

    items = _scrape(context)

    assert context.request.calls, "forced JSON must still read the feed"
    assert [it["item_key"] for it in items] == ["bazzstore:1144"]
    out = capsys.readouterr().out
    assert "widget_stop=forced_json" in out
    assert "[ERROR]" not in out  # a deliberate switch is not a failure


def test_a_target_with_no_query_is_left_to_the_widget(capsys):
    context = FakeContext(FakePage(cards=[]))

    items = asyncio.run(
        bazzstore.scrape_bazzstore(
            context,
            "https://ec.bazzstore.com/pages/search-results-page",
            brand_name="Mihara Yasuhiro",
            brand_aliases=MIHARA,
        )
    )

    assert items == []
    assert context.request.calls == []
    assert "no search term" in capsys.readouterr().out