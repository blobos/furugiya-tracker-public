"""Pagination behaviour of the shared scraper paginator (TASKS.md section T3).

No network and no browser: `paginate()` is driven against a fake page plus a fake
card reader, so the page walk, the de-duplication rule and every stop reason are
exercised deterministically. `polite_sleep` and `ensure_page_ok` are patched out
(real sleeps would make the suite slow; a real WAF check needs a live browser).
"""
import asyncio
import json
import re
from pathlib import Path

import pytest

from scrapers import base
from scrapers import mercari as mercari_scraper

FIXTURES = Path(__file__).parent / "fixtures"
SEARCH_URL = "https://shop.kind.co.jp/search?q=miharayasuhiro"


class FakePage:
    """Playwright-ish page that records where it was navigated to."""

    def __init__(self, detections=None, fail_urls=None, cards=None, advertised_text=None):
        self.visited = []
        self.url = ""
        self.detected = detections or {}
        self.fail_urls = set(fail_urls or [])
        # TASKS.md §T13.2 probes: how many cards the grid matches, and the text the
        # page advertises its result count with (None = the store states no count).
        # A page whose `goto` raised is gone, so the probes answer "cannot measure".
        self.cards = cards
        self.advertised_text = advertised_text

    async def goto(self, url, wait_until=None, timeout=None):
        if url in self.fail_urls:
            raise RuntimeError(f"navigation failed for {url}")
        self.url = url
        self.visited.append(url)

    async def evaluate_cards(self, script, arg=None):
        return self.cards

    async def evaluate_advertised(self, script, expressions=None):
        return self.advertised_text

    async def evaluate(self, script, arg=None):
        # Only detect_page_param() calls this without a stub attached in these tests.
        return self.detected.get(tuple(arg or []), "")


@pytest.fixture(autouse=True)
def _reset_page_telemetry():
    base.reset_page_stops()
    yield
    base.reset_page_stops()


def _patch_sleep(monkeypatch):
    async def _sleep(*_args, **_kwargs):
        return None

    monkeypatch.setattr(base, "polite_sleep", _sleep)


def _parse_advertised(text):
    """The production `advertised_count()` parse rule, without the DOM read."""
    if not isinstance(text, str):
        return None
    for line in text.splitlines():
        for pattern in base._ADVERTISED_PATTERNS:
            match = pattern.search(line)
            if match:
                try:
                    return int(match.group(1).replace(",", ""))
                except ValueError:
                    continue
    return None


def _patch_probes(monkeypatch, cards=None, advertised=None):
    """Answer the §T13.2 grid/count probes with the given values.

    The probes are `page.evaluate()` JS in production; a stub page cannot run them,
    so these patches return constants instead. That keeps the tests about the
    paginator's decisions rather than about DOM emulation, and `None` keeps meaning
    "not measurable" exactly as it does on a real page with no grid.
    """

    async def _count_cards(_page, _selector):
        return cards

    async def _advertised_count(_page):
        return _parse_advertised(advertised)

    monkeypatch.setattr(base, "count_cards", _count_cards)
    monkeypatch.setattr(base, "advertised_count", _advertised_count)


def _reader(pages):
    """A `read_page` callback serving `pages` by page number, plus its call log."""
    calls = []

    async def read_page(page, page_number):
        calls.append(page_number)
        return list(pages.get(page_number, []))

    return read_page, calls


def test_page_url_appends_and_replaces_the_pager_param():
    assert base.page_url(SEARCH_URL, "page", 1) == SEARCH_URL
    assert base.page_url(SEARCH_URL, "page", 3) == SEARCH_URL + "&page=3"
    assert base.page_url(SEARCH_URL + "&page=2", "page", 4) == SEARCH_URL + "&page=4"
    assert base.page_url(SEARCH_URL, "", 3) == SEARCH_URL


def test_paginate_walks_until_a_page_repeats(monkeypatch):
    _patch_sleep(monkeypatch)
    page = FakePage()
    read_page, calls = _reader({
        1: [{"item_key": "k1"}, {"item_key": "k2"}],
        2: [{"item_key": "k3"}, {"item_key": "k3"}],
        # Kindal clamps an out-of-range page to the last one, so page 3 repeats it.
        3: [{"item_key": "k3"}, {"item_key": "k3"}],
    })

    items, stop = asyncio.run(
        base.paginate(page, "kindal", SEARCH_URL, read_page, page_param="page")
    )

    assert [it["item_key"] for it in items] == ["k1", "k2", "k3"]
    assert stop == base.STOP_NO_NEW_ITEMS
    assert calls == [1, 2, 3]
    assert page.visited == [
        SEARCH_URL,
        SEARCH_URL + "&page=2",
        SEARCH_URL + "&page=3",
    ]


def test_paginate_token_walk_visits_callback_pages_and_stops_when_it_returns_none(monkeypatch):
    """T13.1: a cursor pager has no page URLs, so `next_page` drives the walk."""
    _patch_sleep(monkeypatch)
    page = FakePage()
    read_page, calls = _reader({
        1: [{"item_key": "k1"}],
        2: [{"item_key": "k2"}],
        3: [{"item_key": "k3"}],
    })
    steps = []

    async def next_page(pg, page_number):
        steps.append(page_number)
        if page_number > 3:
            return None
        return f"{SEARCH_URL}#page_token={page_number - 1}"

    items, stop = asyncio.run(
        base.paginate(
            page, "mercari", SEARCH_URL, read_page, page_param="", next_page=next_page
        )
    )

    assert [it["item_key"] for it in items] == ["k1", "k2", "k3"]
    assert stop == base.STOP_END_OF_RESULTS
    assert calls == [1, 2, 3]
    assert steps == [2, 3, 4], "the callback is asked once per later page, then once to stop"
    # Only page 1 is a navigation; every later batch is the callback's own work.
    assert page.visited == [SEARCH_URL]
    assert base.get_page_stops()[-1]["pages"] == 3


def test_paginate_token_walk_dedupes_a_repeated_batch(monkeypatch):
    _patch_sleep(monkeypatch)
    page = FakePage()
    read_page, calls = _reader({
        1: [{"item_key": "k1"}, {"item_key": "k2"}],
        # A token the site does not validate can re-serve page 1 verbatim.
        2: [{"item_key": "k1"}, {"item_key": "k2"}],
    })

    async def next_page(pg, page_number):
        return f"{SEARCH_URL}#page_token={page_number - 1}"

    items, stop = asyncio.run(
        base.paginate(
            page, "mercari", SEARCH_URL, read_page, page_param="", next_page=next_page
        )
    )

    assert [it["item_key"] for it in items] == ["k1", "k2"]
    assert stop == base.STOP_NO_NEW_ITEMS
    assert calls == [1, 2]


def test_paginate_token_walk_stops_at_the_page_cap(monkeypatch):
    _patch_sleep(monkeypatch)
    page = FakePage()
    read_page, calls = _reader({n: [{"item_key": f"k{n}"}] for n in range(1, 6)})

    async def next_page(pg, page_number):
        return f"{SEARCH_URL}#page_token={page_number - 1}"

    items, stop = asyncio.run(
        base.paginate(
            page,
            "mercari",
            SEARCH_URL,
            read_page,
            page_param="",
            next_page=next_page,
            max_pages=3,
        )
    )

    assert stop == base.STOP_MAX_PAGES
    assert calls == [1, 2, 3]
    assert len(items) == 3
    assert base.get_page_stops()[-1]["pages"] == 3


def test_paginate_token_walk_stops_when_the_waf_blocks_a_later_batch(monkeypatch):
    _patch_sleep(monkeypatch)
    page = FakePage()
    read_page, _calls = _reader({n: [{"item_key": f"k{n}"}] for n in range(1, 4)})
    checked = []

    async def _blocked_after_first_page(pg, platform, url):
        checked.append(url)
        return base.OK if len(checked) == 1 else base.ACCESS_DENIED

    monkeypatch.setattr(base, "ensure_page_ok", _blocked_after_first_page)

    async def next_page(pg, page_number):
        return f"{SEARCH_URL}#page_token={page_number - 1}"

    items, stop = asyncio.run(
        base.paginate(
            page, "mercari", SEARCH_URL, read_page, page_param="", next_page=next_page
        )
    )

    assert [it["item_key"] for it in items] == ["k1"]
    assert stop == base.STOP_BLOCKED


def test_paginate_token_walk_honours_a_reason_from_the_callback(monkeypatch):
    """A missing cursor is `api_unavailable`, not a silent `end_of_results`."""
    _patch_sleep(monkeypatch)
    page = FakePage()
    read_page, calls = _reader({1: [{"item_key": "k1"}]})

    async def next_page(pg, page_number):
        return (None, base.STOP_API_UNAVAILABLE)

    items, stop = asyncio.run(
        base.paginate(
            page, "mercari", SEARCH_URL, read_page, page_param="", next_page=next_page
        )
    )

    assert [it["item_key"] for it in items] == ["k1"]
    assert stop == base.STOP_API_UNAVAILABLE
    assert calls == [1]
    assert len(base.get_page_stops()) == 1
    assert base.get_page_stops()[-1]["reason"] == base.STOP_API_UNAVAILABLE

    _patch_sleep(monkeypatch)
    page = FakePage()
    read_page, calls = _reader({n: [{"item_key": f"k{n}"}] for n in range(1, 6)})

    items, stop = asyncio.run(
        base.paginate(
            page, "kindal", SEARCH_URL, read_page, page_param="page", max_pages=2
        )
    )

    assert stop == base.STOP_MAX_PAGES
    assert calls == [1, 2]
    assert [it["item_key"] for it in items] == ["k1", "k2"]
    assert base.get_page_stops()[-1]["reason"] == base.STOP_MAX_PAGES


def test_paginate_stops_when_the_grid_disappears(monkeypatch):
    _patch_sleep(monkeypatch)
    page = FakePage()
    read_page, calls = _reader({1: [{"item_key": "k1"}]})

    items, stop = asyncio.run(
        base.paginate(page, "trefac", SEARCH_URL, read_page, page_param="p")
    )

    assert [it["item_key"] for it in items] == ["k1"]
    assert stop == base.STOP_END_OF_RESULTS
    assert calls == [1, 2]


def test_paginate_keeps_earlier_pages_when_a_later_navigation_fails(monkeypatch):
    _patch_sleep(monkeypatch)
    page = FakePage(fail_urls={SEARCH_URL + "&p=3"})
    read_page, calls = _reader({n: [{"item_key": f"k{n}"}] for n in range(1, 4)})

    items, stop = asyncio.run(
        base.paginate(page, "trefac", SEARCH_URL, read_page, page_param="p")
    )

    assert [it["item_key"] for it in items] == ["k1", "k2"]
    assert stop == base.STOP_NAV_ERROR
    assert calls == [1, 2]


def test_paginate_stops_when_the_waf_blocks_a_later_page(monkeypatch):
    _patch_sleep(monkeypatch)
    page = FakePage()
    read_page, _calls = _reader({n: [{"item_key": f"k{n}"}] for n in range(1, 5)})
    checked = []

    async def _blocked_after_first_page(pg, platform, url):
        checked.append(url)
        return base.OK if len(checked) == 1 else base.ACCESS_DENIED

    monkeypatch.setattr(base, "ensure_page_ok", _blocked_after_first_page)

    items, stop = asyncio.run(
        base.paginate(page, "bazzstore", SEARCH_URL, read_page, page_param="page")
    )

    assert [it["item_key"] for it in items] == ["k1"]
    assert stop == base.STOP_BLOCKED
    assert len(page.visited) == 2  # the blocked page is never read


def test_paginate_uses_the_page_parameter_its_own_pager_links_advertise(monkeypatch):
    _patch_sleep(monkeypatch)
    page = FakePage(detections={("p", "page", "pg"): "pg"})
    read_page, _calls = _reader({1: [{"item_key": "k1"}], 2: [{"item_key": "k2"}]})

    items, stop = asyncio.run(
        base.paginate(
            page, "rakuten", SEARCH_URL, read_page, page_param=("p", "page", "pg")
        )
    )

    assert [it["item_key"] for it in items] == ["k1", "k2"]
    assert page.visited[1] == SEARCH_URL + "&pg=2"
    assert stop == base.STOP_END_OF_RESULTS


def test_kindal_fixture_pages_repeat_and_dedupe(monkeypatch):
    """Saved Kindal captures: page 2 repeats page 1, so the walk must not duplicate.

    Live evidence (2026-10-14, headless Chromium): Kindal's grid is rendered by the
    Boost search app. `&page=2` is not a link on the page at all, and clicking the
    pager's "2" button moves the active number to 2 while re-rendering the *same* 16
    cards (0 new item hrefs). Both captures therefore hold the same three handles, and
    the walk must emit each card once and stop on `no_new_items` instead of looping.
    """
    _patch_sleep(monkeypatch)
    page_one = (FIXTURES / "kindal_search_page1.html").read_text(encoding="utf-8")
    page_two = (FIXTURES / "kindal_search_page2.html").read_text(encoding="utf-8")
    handles_one = re.findall(r'handle="([^"]+)"', page_one)
    handles_two = re.findall(r'handle="([^"]+)"', page_two)

    assert len(handles_one) == len(handles_two) == 3
    assert handles_one == handles_two, "captures are a page-1 repeat by design"

    page = FakePage()
    read_page, calls = _reader({
        1: [{"item_key": f"kindal:{h}"} for h in handles_one],
        2: [{"item_key": f"kindal:{h}"} for h in handles_two],
    })

    items, stop = asyncio.run(
        base.paginate(page, "kindal", SEARCH_URL, read_page, page_param="page")
    )

    keys = [it["item_key"] for it in items]
    assert keys == list(dict.fromkeys(keys)), "a card was emitted twice"
    assert set(keys) == {f"kindal:{h}" for h in set(handles_one) | set(handles_two)}
    assert keys == [f"kindal:{h}" for h in handles_one]
    assert calls == [1, 2], "the repeat page must stop the walk"
    assert stop == base.STOP_NO_NEW_ITEMS

# ---------------------------------------------------------------------------
# T13.1 -- Mercari's token pager
# ---------------------------------------------------------------------------
# The live site (probed 2026-10-28) serves each batch of 120 cards from its own
# `POST api.mercari.jp/v2/entities:search`. Page 1 is captured off the wire; every
# later batch is that same POST replayed with the previous `meta.nextPageToken`.
# These tests run the production code against a page that answers both.
MERCARI_URL = "https://jp.mercari.com/search?brand_id=23288&sort=created_time&order=desc"


class _FakeRequest:
    def __init__(self, headers, post_data):
        self._headers = headers
        self.post_data = post_data

    async def all_headers(self):
        return dict(self._headers)


class _FakeResponse:
    def __init__(self, url, payload, headers, post_data):
        self.url = url
        self._payload = payload
        self.request = _FakeRequest(headers, post_data)

    async def json(self):
        return self._payload


class MercariFakePage(FakePage):
    """FakePage plus Mercari's search XHR: page-1 capture and token replays."""

    def __init__(self, page1=None, api_pages=None):
        super().__init__()
        self.page1 = page1
        self.api_pages = api_pages or {}
        self.listeners = {}
        self.fetched_tokens = []

    def on(self, event, handler):
        self.listeners.setdefault(event, []).append(handler)

    async def goto(self, url, wait_until=None, timeout=None):
        await super().goto(url, wait_until=wait_until, timeout=timeout)
        if self.page1 is None:
            return  # the XHR never fires: the DOM fallback must take over
        response = _FakeResponse(
            mercari_scraper.MERCARI_SEARCH_API,
            self.page1,
            {
                "dpop": "proof",
                ":authority": "api.mercari.jp",
                "origin": "https://jp.mercari.com",
                "content-type": "application/json",
            },
            json.dumps({"pageSize": 120, "pageToken": "", "searchCondition": {"keyword": "x"}}),
        )
        for handler in self.listeners.get("response", []):
            handler(response)

    async def evaluate(self, script, arg=None):
        if script == mercari_scraper.MERCARI_FETCH_SEARCH_JS:
            token = arg["body"]["pageToken"]
            self.fetched_tokens.append(token)
            payload = self.api_pages.get(token)
            if payload is None:
                return {"status": 401, "body": None}
            return {"status": 200, "body": payload}
        return await super().evaluate(script, arg)

    async def close(self):
        return None


class _FakeContext:
    def __init__(self, page):
        self.page = page
        self.pages_opened = 0

    async def new_page(self):
        self.pages_opened += 1
        return self.page


def _api_item(item_id, **overrides):
    raw = {
        "id": item_id,
        "name": f"miharayasuhiro tee {item_id}",
        "price": "15000",
        "status": "ITEM_STATUS_ON_SALE",
        "created": "1793158089",
        "thumbnails": [
            f"https://static.mercdn.net/thumb/item/webp/{item_id}_1.jpg?1793158089"
        ],
        "itemSize": {"id": "2", "name": "S"},
        "itemBrand": {"id": "23288", "name": "miharayasuhiro"},
    }
    raw.update(overrides)
    return raw


def _api_page(items, next_token=""):
    return {"meta": {"numFound": "603", "nextPageToken": next_token}, "items": items}


def _patch_mercan(monkeypatch, details=False, capture_ms=None):
    async def _ok(_page, _platform, _url):
        return base.OK

    monkeypatch.setattr(base, "ensure_page_ok", _ok)
    monkeypatch.setattr(mercari_scraper, "MERCARI_FETCH_DETAILS", details)
    if capture_ms is not None:
        monkeypatch.setattr(mercari_scraper, "API_CAPTURE_TIMEOUT_MS", capture_ms)


def test_mercari_api_payload_maps_to_listing_rows():
    payload = _api_page([
        _api_item("m1"),
        _api_item("m2", status="ITEM_STATUS_SOLD_OUT", price="9,800", itemSize=None, created="0"),
        _api_item("m3", status="ITEM_STATUS_TRADING"),
        _api_item("m4", price="0"),  # price-less cell: a banner, not a listing
        {"id": "m5", "name": "no price at all", "price": None},
    ])

    items = mercari_scraper._items_from_api(payload, "miharayasuhiro", "")

    assert [it["item_key"] for it in items] == ["mercari:m1", "mercari:m2", "mercari:m3"]
    first = items[0]
    assert first["platform"] == "mercari"
    assert first["brand_name"] == "miharayasuhiro"
    assert first["title"] == "miharayasuhiro tee m1"
    assert first["price"] == 15000
    assert first["item_url"] == "https://jp.mercari.com/item/m1"
    assert first["image_url"].startswith("https://static.mercdn.net/thumb/item/webp/")
    assert first["size"] == "S"
    assert first["is_sold"] == 0
    assert first["posted_at"] == "2026/10/28"  # 1793158089 is JST 2026-10-28
    assert items[1]["price"] == 9800
    assert items[1]["size"] == ""
    assert items[1]["posted_at"] == ""
    assert items[1]["is_sold"] == 1
    assert items[2]["is_sold"] == 1


def test_mercari_api_mapping_drops_excluded_titles():
    payload = _api_page([
        _api_item("keep1"),
        _api_item("junk1", name="miharayasuhiro tee (junk print)"),
    ])

    items = mercari_scraper._items_from_api(payload, "miharayasuhiro", "junk")

    assert [it["item_key"] for it in items] == ["mercari:keep1"]


def test_mercari_token_walk_reads_three_api_batches(monkeypatch):
    _patch_sleep(monkeypatch)
    _patch_mercan(monkeypatch, details=False)

    page = MercariFakePage(
        page1=_api_page([_api_item("a1"), _api_item("a2")], "v1:1"),
        api_pages={
            "v1:1": _api_page([_api_item("b1"), _api_item("b2")], "v1:2"),
            "v1:2": _api_page([_api_item("c1")], ""),
        },
    )

    items = asyncio.run(mercari_scraper.scrape_mercari(_FakeContext(page), MERCARI_URL))

    assert [it["item_key"] for it in items] == [
        "mercari:a1",
        "mercari:a2",
        "mercari:b1",
        "mercari:b2",
        "mercari:c1",
    ]
    assert page.fetched_tokens == ["v1:1", "v1:2"]
    assert page.visited == [MERCARI_URL], "later batches must not re-navigate the page"
    entry = base.get_page_stops()[-1]
    assert (entry["platform"], entry["pages"], entry["items"]) == ("mercari", 3, 5)
    assert entry["reason"] == base.STOP_END_OF_RESULTS


def test_mercari_without_the_search_xhr_falls_back_to_dom_and_says_api_unavailable(monkeypatch):
    _patch_sleep(monkeypatch)
    _patch_mercan(monkeypatch, details=False, capture_ms=50)

    async def _dom(_page, _url, brand_name, _exclude_keywords):
        return [{
            "item_key": "mercari:dom1",
            "platform": "mercari",
            "brand_name": brand_name,
            "title": "miharayasuhiro tee",
            "price": 1000,
        }]

    monkeypatch.setattr(mercari_scraper, "_read_dom_items", _dom)

    page = MercariFakePage(page1=None)
    items = asyncio.run(mercari_scraper.scrape_mercari(_FakeContext(page), MERCARI_URL))

    assert [it["item_key"] for it in items] == ["mercari:dom1"]
    entry = base.get_page_stops()[-1]
    assert (entry["pages"], entry["items"]) == (1, 1)
    assert entry["reason"] == base.STOP_API_UNAVAILABLE


def test_mercari_detail_enrichment_stays_capped_at_five_per_target(monkeypatch):
    _patch_sleep(monkeypatch)
    _patch_mercan(monkeypatch, details=True)
    enriched = []

    async def _fake_enrich(_context, item):
        enriched.append(item["item_key"])

    monkeypatch.setattr(mercari_scraper, "_enrich_item_detail", _fake_enrich)

    page = MercariFakePage(
        page1=_api_page([_api_item(f"x{i}") for i in range(120)], "v1:1"),
        api_pages={
            "v1:1": _api_page([_api_item(f"y{i}") for i in range(120)], "v1:2"),
            "v1:2": _api_page([_api_item(f"z{i}") for i in range(60)], ""),
        },
    )

    items = asyncio.run(mercari_scraper.scrape_mercari(_FakeContext(page), MERCARI_URL))

    assert len(items) == 300, "three batches of 120/120/60 must all survive"
    # The hard constraint: enrichment is per target, never per page.
    assert enriched == [f"mercari:x{i}" for i in range(5)]



# ---------------------------------------------------------------------------
# T13.2 / T13.5 -- depth, parity and the incremental stop
# ---------------------------------------------------------------------------
# The stores that are not Mercari were read one page deep (or five) while their own
# pages advertised hundreds of matches, bazzstore rendered 223 cards of which the
# parser kept 6, and every repeat sweep paid full price again. These tests pin the
# walk's side of that work: a real per-platform page budget, a keep-rate stop, a
# per-target budget, and the known-key stop -- plus the parity numbers the `[PAGE]`
# line (and therefore `tools/triage.py`) reports.


def test_per_platform_page_budget_reaches_past_the_old_five_page_cap(monkeypatch):
    """Rakuten used to stop at 5 pages while a live target advertised ~19."""
    from config import max_pages_for

    monkeypatch.setattr(base, "max_pages_for", max_pages_for)
    monkeypatch.delenv("MAX_PAGES_RAKUTEN", raising=False)
    monkeypatch.delenv("MAX_PAGES_KINDAL", raising=False)
    _patch_sleep(monkeypatch)
    _patch_probes(monkeypatch)

    page = FakePage()
    # 20 pages of one new card each: the old cap would stop at 5 with max_pages.
    read_page, calls = _reader({n: [{"item_key": f"r{n}"}] for n in range(1, 26)})

    items, stop = asyncio.run(
        base.paginate(page, "rakuten", "https://search.rakuten.co.jp/search/mall/?p=1", read_page)
    )

    assert len(items) == 20, "Rakuten must walk its own 20-page budget, not 5"
    assert stop == base.STOP_MAX_PAGES
    assert calls[-1] == 20
    # Every other store keeps the shared default, so a sweep does not balloon.
    assert max_pages_for("kindal") == 5


def test_explicit_platform_cap_still_wins_and_is_ceilinged(monkeypatch):
    from config import MAX_PAGES_CEILING, max_pages_for

    monkeypatch.setenv("MAX_PAGES_RAKUTEN", "3")
    assert max_pages_for("rakuten") == 3
    monkeypatch.setenv("MAX_PAGES_RAKUTEN", "9999")
    assert max_pages_for("rakuten") == MAX_PAGES_CEILING


def test_padding_tail_stops_a_walk_whose_pages_keep_nothing(monkeypatch):
    """Rakuten pads a thin result set with other brands; past the line, stop paying."""
    _patch_sleep(monkeypatch)
    _patch_probes(monkeypatch, cards=40)
    page = FakePage()

    async def read_page(_page, page_number):
        # Page 1 is real stock; page 2 keeps 2 of 40 cards -- the padding line.
        kept = 30 if page_number == 1 else 2
        return [{"item_key": f"k{page_number}-{i}"} for i in range(kept)], 40

    items, stop = asyncio.run(
        base.paginate(page, "rakuten", "https://s/?p=1", read_page, max_pages=20)
    )

    assert stop == base.STOP_PADDING_TAIL
    assert len(items) == 32
    # Page 1 + page 2 only: page 3 is never requested (the stub advertises no pager,
    # so the walk keeps the caller's `page` parameter).
    assert page.visited == ["https://s/?p=1", "https://s/?p=1&page=2"]


def test_padding_tail_never_fires_on_page_one(monkeypatch):
    """A thin page 1 is normal; a stop there would throw the whole target away."""
    _patch_sleep(monkeypatch)
    _patch_probes(monkeypatch, cards=40)
    page = FakePage()

    async def read_page(_page, page_number):
        kept = 1 if page_number == 1 else 30
        return [{"item_key": f"k{page_number}-{i}"} for i in range(kept)], 40

    items, stop = asyncio.run(
        base.paginate(page, "rakuten", "https://s/?p=1", read_page, max_pages=2)
    )

    assert stop == base.STOP_MAX_PAGES, "page 1's 2.5% keep rate must not end the walk"
    assert len(items) == 31
    assert len(page.visited) == 2


def test_max_kept_caps_one_prolific_target(monkeypatch):
    _patch_sleep(monkeypatch)
    _patch_probes(monkeypatch)
    page = FakePage()
    read_page, calls = _reader({n: [{"item_key": f"k{n}"}] for n in range(1, 21)})

    items, stop = asyncio.run(
        base.paginate(page, "kindal", SEARCH_URL, read_page, max_kept=4)
    )

    assert stop == base.STOP_MAX_KEPT
    assert len(items) == 4
    assert calls == [1, 2, 3, 4], "the walk stops the page it reaches the budget on"
    assert base.STOP_MAX_KEPT in base.CAPPED_STOP_REASONS


def test_known_keys_stops_a_resweep_on_the_first_all_stored_page(monkeypatch):
    """Acceptance (d) of §T13: a repeat sweep reads fewer pages than the first."""
    _patch_sleep(monkeypatch)
    _patch_probes(monkeypatch)
    page = FakePage()
    read_page, calls = _reader({
        1: [{"item_key": "k1"}, {"item_key": "k2"}],
        2: [{"item_key": "k3"}, {"item_key": "k4"}],
        3: [{"item_key": "k5"}],
    })

    first, first_stop = asyncio.run(
        base.paginate(page, "kindal", SEARCH_URL, read_page, page_param="page")
    )
    assert (len(first), first_stop) == (5, base.STOP_END_OF_RESULTS)
    assert calls == [1, 2, 3, 4]

    calls.clear()
    known = {it["item_key"] for it in first}
    again, stop = asyncio.run(
        base.paginate(
            page, "kindal", SEARCH_URL, read_page, page_param="page",
            known_keys=known, max_pages=10,
        )
    )

    assert stop == base.STOP_KNOWN_KEYS
    assert calls == [1], "page 1 alone was already all stored, so the walk ends there"
    assert [it["item_key"] for it in again] == ["k1", "k2"], "known rows are still returned"


def test_known_keys_does_not_stop_a_page_that_has_something_new(monkeypatch):
    _patch_sleep(monkeypatch)
    _patch_probes(monkeypatch)
    page = FakePage()
    read_page, calls = _reader({
        1: [{"item_key": "k1"}, {"item_key": "new"}],
        2: [{"item_key": "k2"}],
    })

    items, stop = asyncio.run(
        base.paginate(
            page, "kindal", SEARCH_URL, read_page, page_param="page",
            known_keys={"k1", "k2"}, max_pages=4,
        )
    )

    # Page 1 carried one new card, so the walk went on; page 2 was all stored, so it
    # stopped there instead of reading page 3 (which the stub would answer empty).
    assert calls == [1, 2], "one new card keeps the walk going past page 1"
    assert stop == base.STOP_KNOWN_KEYS
    assert [it["item_key"] for it in items] == ["k1", "new", "k2"]


def test_advertised_total_beats_the_visible_page_range():
    """`1〜45件（全841件）` advertises 841, not the 45 cards this page renders.

    Rakuten states both numbers in one header line. Taking the leftmost match (45)
    would report DEPTH as 1,789% on a 19-page target and hide the very gap §T13.2
    is about.
    """
    assert _parse_advertised("1〜45件（全841件）") == 841
    assert _parse_advertised("全 1,234 件") == 1234
    # Stores without a total keep the generic rule.
    assert _parse_advertised("45 件") == 45
    assert _parse_advertised("223 items") == 223
    assert _parse_advertised("no count here") is None


def test_advertised_count_falls_back_to_the_page_meta():
    """Rakuten hydrates the grid away from a near-empty body; its head states the total.

    The visible-toolbar scan finds nothing there (live: `adv=None` on a 96-item
    target), so `advertised_count()` appends `<meta name="description">` to the text
    it parses — the description reads "…メンズファッション）96件 人気の商品…".
    """
    assert _parse_advertised(
        "\n楽天市場-「Mihara Yasuhiro」（メンズファッション）96件 人気の商品を価格比較"
    ) == 96


def test_telemetry_reports_advertised_cards_and_examined(monkeypatch):
    """The `[PAGE]` entry is what `tools/triage.py` prints parity from."""
    _patch_sleep(monkeypatch)
    _patch_probes(monkeypatch, cards=24, advertised="124 件の結果を表示")
    page = FakePage()

    async def read_page(_page, page_number):
        # 16 cards of 24 survive the reader + gate on each page: parser 67%, gate 67%.
        return [{"item_key": f"k{page_number}-{i}"} for i in range(16)], 24

    items, stop = asyncio.run(
        base.paginate(
            page, "kindal", SEARCH_URL, read_page, page_param="page",
            wait_selectors=None, max_pages=3, grid_selector="product-card",
        )
    )

    assert stop == base.STOP_MAX_PAGES
    entry = base.get_page_stops()[-1]
    assert entry["advertised"] == 124
    assert entry["examined"] == 72, "three pages x 24 cards the reader looked at"
    assert entry["items"] == len(items) == 48
    # 24 cards per page rendered, 48 rows kept over 72 examined: the `[PAGE]` line
    # reports the advertised count and the reader's own total.
    assert entry["grid_hits"] == 24
    # `cards` stays the last page (the padding stop compares against it); the
    # ratios use the walk's total, or 72 examined over 24 cards reads as 300%.
    assert entry["cards"] == 24
    assert entry["cards_total"] == 72
    assert entry["keep_rate"] == round(48 / 72, 3)


def test_parity_is_unmeasured_rather_than_zero_without_a_grid_selector(monkeypatch):
    _patch_sleep(monkeypatch)
    _patch_probes(monkeypatch)
    page = FakePage()
    read_page, _calls = _reader({1: [{"item_key": "k1"}]})

    _items, stop = asyncio.run(
        base.paginate(page, "kindal", SEARCH_URL, read_page, page_param="page")
    )

    entry = base.get_page_stops()[-1]
    assert stop == base.STOP_END_OF_RESULTS
    assert "advertised" not in entry and "cards" not in entry
    assert "examined" not in entry


def test_triage_parity_row_names_each_loss(monkeypatch):
    """`tools/triage.py` arithmetic: depth vs parser vs gate, never a bare ratio."""
    from tools.triage import parity_row

    row = parity_row(
        "bazzstore",
        "https://ec.bazzstore.com/search?q=miharayasuhiro",
        hits=223,
        advertised=223,
        parsed=6,
        stop_entry={"pages": 3, "reason": base.STOP_END_OF_RESULTS, "cards": 18, "examined": 10},
    )

    assert row["depth_pct"] == round(100 * 6 / 223, 1)
    assert row["match_pct"] == round(100 * 10 / 18, 1)
    assert row["gate_pct"] == round(100 * 6 / 10, 1)
    assert row["parser_pct"] == round(100 * 6 / 223, 1), "page 1 was the whole grid here"

    unmeasured = parity_row("kindal", "u", hits=-1, advertised=None, parsed=0, stop_entry=None)
    assert unmeasured["depth_pct"] is None and unmeasured["match_pct"] is None
    assert unmeasured["pages"] is None and unmeasured["stop"] is None


def test_parity_match_uses_the_walks_card_total_not_the_last_page():
    """`examined` is whole-walk, so its denominator must be too (live: Rakuten 1,900%)."""
    from tools.triage import parity_row

    row = parity_row(
        "rakuten",
        "https://search.rakuten.co.jp/search/mall/a.f.%20homme/551177/",
        hits=45,
        advertised=96,
        parsed=58,
        stop_entry={
            "pages": 3,
            "reason": base.STOP_END_OF_RESULTS,
            "cards": 5,          # the last page: 45 + 45 + 5 cards were rendered
            "cards_total": 95,
            "examined": 95,
        },
    )

    assert row["match_pct"] == 100.0, "95 examined of 95 rendered, not 95 of the last 5"
    assert row["gate_pct"] == round(100 * 58 / 95, 1)
