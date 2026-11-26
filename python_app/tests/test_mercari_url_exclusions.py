"""A pasted URL's own `exclude_keyword` actually filters (TASKS.md §T80 part 3).

The user's point, verbatim: *"the exclusions needed all in that 1 url per site"*. Mercari
is the one platform in this repo whose search URL expresses an exclusion —
`?exclude_keyword=<csv>` — and this repo already ships one (`bookmarks_parser.py`'s seed
list builds a catalogue brand's: `exclude_keyword=裸石, ラフシモンズ, …`). So the card asks for the
guarantee to be **proven**, not assumed:

> "Verify that a pasted URL's query parameters survive to the scrape unchanged —
> `scrape_mercari` takes the target URL as given, so an `exclude_keyword` in it should
> work, but CONFIRM IT with a test rather than assuming."

These tests run the real `scrape_mercari()` against a fake page that returns three cards
(it answers the `entities:search` XHR, the shape `test_mercari_keyword_gate.py` uses). The
cards the URL excludes must not survive, and the one it does not exclude must.

Nothing here talks to the network, and no page is rendered: the exclusion is applied by
`should_exclude()` against the card titles, which is the same rule a live sweep uses.
"""
import asyncio
import json

import pytest

from scrapers import base
from scrapers import mercari as mercari_scraper

# VERBATIM, as a user would paste it from the address bar: a keyword search, an
# `exclude_keyword` carrying two Japanese tokens (URL-encoded, `+`-separated), and the
# board's usual sort pair. The exact string matters — the card is about pasted URLs
# surviving unchanged, so this is not rebuilt from parts.
PASTED_URL = (
    "https://jp.mercari.com/search?keyword=mihara"
    "&exclude_keyword=%E8%A3%B8%E7%9F%B3%2C+%E3%83%AA%E3%83%B3%E3%82%B0"
    "&sort=created_time&order=desc"
)


class _FakeRequest:
    def __init__(self, headers, post_data):
        self._headers = headers
        self.post_data = post_data

    async def all_headers(self):
        return dict(self._headers)


class _FakeResponse:
    def __init__(self, payload):
        self.url = mercari_scraper.MERCARI_SEARCH_API
        self._payload = payload
        self.request = _FakeRequest(
            {"dpop": "proof"},
            json.dumps({"pageSize": 120, "pageToken": "", "searchCondition": {}}),
        )

    async def json(self):
        return self._payload


class _Page:
    """Answers page 1's search XHR and offers no later batch."""

    def __init__(self, payload):
        self.payload = payload
        self.listeners = []
        self.url = ""
        self.mouse = self

    async def goto(self, url, wait_until=None, timeout=None):
        self.url = url
        response = _FakeResponse(self.payload)
        for handler in self.listeners:
            handler(response)

    def on(self, event, handler):
        if event == "response":
            self.listeners.append(handler)

    async def evaluate(self, script, arg=None):
        if script == mercari_scraper.MERCARI_FETCH_SEARCH_JS:
            return {"status": 401, "body": None}  # no later batches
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


def _api_item(item_id, name):
    return {
        "id": item_id,
        "name": name,
        "price": "15000",
        "status": "ITEM_STATUS_ON_SALE",
        "created": "1760000000",
        "thumbnails": [f"https://static.mercdn.net/thumb/item/webp/{item_id}_1.jpg"],
    }


def _payload(items):
    return {"meta": {"numFound": str(len(items)), "nextPageToken": ""}, "items": items}


@pytest.fixture(autouse=True)
def _offline(monkeypatch):
    async def _sleep(*_args, **_kwargs):
        return None

    async def _ok(_page, _platform, _url):
        return base.OK

    monkeypatch.setattr(base, "polite_sleep", _sleep)
    monkeypatch.setattr(base, "ensure_page_ok", _ok)
    monkeypatch.setattr(mercari_scraper, "MERCARI_FETCH_DETAILS", False)
    monkeypatch.setattr(mercari_scraper, "API_CAPTURE_TIMEOUT_MS", 50)
    base.reset_page_stops()
    yield
    base.reset_page_stops()


# The brand's forms, as `aliases_for_target()` returns them for one catalogue row.
ROW_ALIASES = ["mihara", "ミハラヤスヒロ"]


def test_the_pasted_url_reaches_the_scraper_unchanged():
    """The URL is not rewritten before it is navigated to (acceptance (d), mechanically).

    `scrape_mercari()` appends a sort only when one is absent; this URL already carries it,
    so `page.goto` must receive the exact string. If a future change started normalising
    the query (`parse_qsl`/`urlencode`, a lowercased key, a dropped unknown parameter) this
    is where it would show up.
    """
    page = _Page(_payload(CARDS))
    asyncio.run(
        mercari_scraper.scrape_mercari(
            _Context(page), PASTED_URL, brand_name="Mihara Yasuhiro", brand_aliases=ROW_ALIASES,
        )
    )
    assert page.url == PASTED_URL


def test_a_url_level_exclude_keyword_survives_the_scrape():
    """(e) The card's required case: the URL's exclusions demonstrably filter.

    Three cards come back from the store, all naming the brand so the §T49 keyword gate
    keeps them. Only the URL's `exclude_keyword` can drop the two.
    """
    page = _Page(_payload(CARDS))
    items = asyncio.run(
        mercari_scraper.scrape_mercari(
            _Context(page), PASTED_URL, brand_name="Mihara Yasuhiro",
            brand_aliases=ROW_ALIASES,
        )
    )
    assert [it["item_key"] for it in items] == ["mercari:keep"]
    assert [it["title"] for it in items] == ["mihara ウール テーラードジャケット 46"]


def test_a_url_with_no_exclusion_keeps_every_card():
    """The control: the same cards without `exclude_keyword` all survive.

    Without this half, the test above could pass because the reader dropped two cards for
    some other reason.
    """
    page = _Page(_payload(CARDS))
    items = asyncio.run(
        mercari_scraper.scrape_mercari(
            _Context(page),
            "https://jp.mercari.com/search?keyword=mihara&sort=created_time&order=desc",
            brand_name="Mihara Yasuhiro",
            brand_aliases=ROW_ALIASES,
        )
    )
    assert sorted(it["item_key"] for it in items) == [
        "mercari:keep", "mercari:ring", "mercari:stone",
    ]


def test_the_brand_level_exclude_list_still_works_and_is_merged():
    """The fallback the card names: `exclude_keywords` on the brand row, not in the URL.

    Both sources are merged and de-duplicated, and either one alone filters — so a user who
    uses the URL gets URL exclusions, a user who uses the field gets the field, and a user
    who uses both is not asked to choose.
    """
    assert mercari_scraper.url_exclude_keywords(PASTED_URL) == "裸石, リング"
    assert mercari_scraper.effective_exclude_keywords(PASTED_URL, "hugo") == "hugo, 裸石, リング"
    # Idempotent: the same token in both places appears once.
    assert mercari_scraper.effective_exclude_keywords(PASTED_URL, "リング, hugo") == (
        "リング, hugo, 裸石"
    )
    # A URL with no parameter leaves the brand-level value exactly as it was.
    plain = "https://jp.mercari.com/search?keyword=mihara"
    assert mercari_scraper.effective_exclude_keywords(plain, "hugo") == "hugo"
    assert mercari_scraper.url_exclude_keywords(plain) == ""

    # And the field alone filters through the same call path.
    page = _Page(_payload([_api_item("h", "mihara hugo シャツ")]))
    items = asyncio.run(
        mercari_scraper.scrape_mercari(
            _Context(page), plain, brand_name="Mihara Yasuhiro",
            brand_aliases=ROW_ALIASES, exclude_keywords="hugo",
        )
    )
    assert items == []


def test_the_exclude_parameter_is_read_from_the_query_not_a_substring():
    """A `keyword` that merely contains the text is not an exclusion."""
    assert mercari_scraper.url_exclude_keywords(
        "https://jp.mercari.com/search?keyword=exclude_keyword&sort=created_time"
    ) == ""
    assert mercari_scraper.url_exclude_keywords(
        "https://jp.mercari.com/search?keyword=x&exclude_keyword=&sort=created_time"
    ) == "", "an empty parameter excludes nothing"
    assert mercari_scraper.url_exclude_keywords(
        "https://jp.mercari.com/search?keyword=x&exclude_keyword=a%2C+b"
    ) == "a, b"


CARDS = [
    _api_item("keep", "mihara ウール テーラードジャケット 46"),
    _api_item("ring", "mihara リング シルバー"),
    _api_item("stone", "mihara 裸石 ネックレス"),
]
