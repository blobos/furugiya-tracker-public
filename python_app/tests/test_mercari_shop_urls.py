"""A Mercari SHOP item must be stored at `/shops/product/<id>`, not `/item/<id>` (§T125).

Reported symptom (owner, 2026-12-08), verbatim::

    "some links are different, for example
     \\"https://jp.mercari.com/item/2JaanLxyxU2EwreyuwMTo8\\" should be
     \\"https://jp.mercari.com/shops/product/2JaanLxyxU2EwreyuwMTo8\\" as some products are from shops"

Mercari serves two item URL shapes and **both are valid pages**:

    /item/<id>            a private seller's listing
    /shops/product/<id>   a listing sold by a Mercari SHOP

`scrapers/mercari.py` built `item_url` on two paths that disagreed. The DOM/card path was
already right by accident -- the page-side JS strips `/shops/product/` for the *id* but stored
the card's `href` verbatim, so it kept whatever shape the page rendered. The JSON path
hardcoded `f"https://jp.mercari.com/item/{item_id}"`, so **every shop item it wrote was a
dead link**: measured live 2026-12-08, `/item/2JaanLxyxU2EwreyuwMTo8` is **404** while
`/shops/product/2JaanLxyxU2EwreyuwMTo8` is **200**.

**The signal is measured, not guessed.** The `entities:search` payload carries an explicit
per-item type and an explicit shop object, captured live on 2026-12-08 from
`?keyword=catalogue brand` (115 items):

    {"id": "2JacoqHhB7Y2sUQJtjyJ6m", "itemType": "ITEM_TYPE_BEYOND",
     "shop": {"id": "TPNJQT6BXAcwCrXC4nTmu9"}, "sellerId": "119903670", ...}

    {"id": "m51360420522", "itemType": "ITEM_TYPE_MERCARI",
     "shop": null, "shopName": "", ...}

The correlation is total on that capture: **16 items with `itemType=ITEM_TYPE_BEYOND` had a
non-null `shop`, and 99 with `ITEM_TYPE_MERCARI` had `shop: null`; every one of the 16
`ITEM_TYPE_BEYOND` ids was non-`/^m\\d+$/` and every `ITEM_TYPE_MERCARI` id was `m<digits>`**.
So the payload says so outright and the id shape only confirms it.

**Note the trap the payload sets:** `shopName` is `""` on *every* item, shop or not. A rule that
looked at `shopName` would classify **nothing** as a shop. That is why `_payload_item_kind()`
reads `itemType` and `shop`, and why the empty `shopName` is named here rather than discovered
later.

**The trap this file exists to pin.** `item_key` (`f"mercari:{item_id}"`) is the dedupe identity
`upsert_listing()` keys on. Both URL shapes carry the **same id**, so the key must be
byte-identical for both -- otherwise every stored Mercari row is orphaned and duplicated on the
next sweep, which is a worse outcome than the dead link.
`test_item_key_is_byte_identical_for_both_url_shapes` is that guard.

No network: the `entities:search` payload here is the captured shape above, and the DOM cards
are the saved fixture shape `test_mercari_extraction.py` uses.

Run from the repo root: `uv run pytest python_app/tests -q`
"""
import asyncio
import json

import pytest

from scrapers import base
from scrapers import mercari as mercari_scraper

# The id the owner reported, verbatim. Live 2026-12-08: /item/ -> 404, /shops/product/ -> 200.
REPORTED_ID = "2JaanLxyxU2EwreyuwMTo8"

# A captured shop item and a captured private item, field for field from the live payload
# (2026-12-08, `?keyword=catalogue brand`). `shopName` is empty on both, on purpose: it is
# empty on all 115 items and therefore proves nothing.
SHOP_RAW = {
    "id": REPORTED_ID,
    "sellerId": "119903670",
    "buyerId": "",
    "status": "ITEM_STATUS_ON_SALE",
    "name": "catalogue brand ライダース レディース 【古着】【中古】【送料無料】",
    "price": "18700",
    "created": "1796700057",
    "updated": "1796700057",
    "thumbnails": [f"https://static.mercdn.net/thumb/item/webp/{REPORTED_ID}_1.jpg?1796700057"],
    "itemType": "ITEM_TYPE_BEYOND",
    "itemConditionId": "3",
    "itemSizes": [],
    "itemBrand": {"id": "5185", "name": "catalogue brand", "subName": "catalogue brand"},
    "itemPromotions": [],
    "shopName": "",
    "itemSize": None,
    "isNoPrice": False,
    "title": "",
    "isLiked": False,
    "shop": {"id": "TPNJQT6BXAcwCrXC4nTmu9"},
}

PRIVATE_RAW = {
    "id": "m51360420522",
    "sellerId": "133246768",
    "buyerId": "",
    "status": "ITEM_STATUS_ON_SALE",
    "name": "catalogue brand がま口 ショルダーバッグ",
    "price": "10000",
    "created": "1796700057",
    "updated": "1796700057",
    "thumbnails": ["https://static.mercdn.net/thumb/item/webp/m51360420522_1.jpg?1796700057"],
    "itemType": "ITEM_TYPE_MERCARI",
    "itemConditionId": "3",
    "itemSizes": [],
    "itemBrand": {"id": "5185", "name": "catalogue brand", "subName": "catalogue brand"},
    "itemPromotions": [],
    "shopName": "",
    "itemSize": None,
    "isNoPrice": False,
    "title": "",
    "isLiked": False,
    "shop": None,
}


def _raw(**overrides):
    """A private (`ITEM_TYPE_MERCARI`) payload, with `overrides` applied."""
    raw = dict(PRIVATE_RAW)
    raw.update(overrides)
    return raw


# ---------------------------------------------------------------------------
# The payload carries the shape -- the signal, quoted above
# ---------------------------------------------------------------------------

def test_a_shop_payload_yields_the_shops_product_url():
    """(a) The explicit `itemType`/`shop` pair decides: this is the reported bug.

    Red on the parent, which built `/item/<id>` for every row regardless of type.
    """
    item = mercari_scraper._item_from_api(SHOP_RAW, "Catalogue Brand")

    assert item["item_url"] == f"https://jp.mercari.com/shops/product/{REPORTED_ID}"


def test_a_private_payload_yields_the_item_url():
    """(a) The control: a private listing must not be moved to a shop URL."""
    item = mercari_scraper._item_from_api(PRIVATE_RAW, "Catalogue Brand")

    assert item["item_url"] == "https://jp.mercari.com/item/m51360420522"


def test_the_reported_id_resolves_to_a_shop_url():
    """(f) The owner's own example, literally."""
    url = mercari_scraper.mercari_item_url(REPORTED_ID, SHOP_RAW)

    assert url == "https://jp.mercari.com/shops/product/2JaanLxyxU2EwreyuwMTo8"


def test_shops_are_detected_from_the_shop_object_alone():
    """`itemType` absent (an older payload version): a non-null `shop` is still proof."""
    raw = _raw(id=REPORTED_ID, itemType=None, shop={"id": "TPNJQT6BXAcwCrXC4nTmu9"})

    assert mercari_scraper.mercari_item_url(raw["id"], raw).endswith(
        f"/shops/product/{REPORTED_ID}"
    )


def test_an_explicit_mercari_type_cannot_demote_a_shop_id():
    """The precedence is deliberately asymmetric -- pinned, because it is the safe direction.

    On the measured capture `itemType` never disagrees with the id shape, so the *only* thing
    letting an explicit `ITEM_TYPE_MERCARI` win could do is reopen this bug: a payload version
    that defaulted the field would send every shop item back to `/item/<shop-id>`. So an
    explicit MERCARI type does not override a non-private id, while an explicit shop type DOES
    promote one.
    """
    demote = _raw(id=REPORTED_ID, itemType="ITEM_TYPE_MERCARI", shop=None)
    promote = _raw(id="m80000134329", itemType="ITEM_TYPE_BEYOND", shop=None)

    assert mercari_scraper.mercari_item_url(demote["id"], demote) == (
        f"https://jp.mercari.com/shops/product/{REPORTED_ID}"
    )
    assert mercari_scraper.mercari_item_url(promote["id"], promote) == (
        "https://jp.mercari.com/shops/product/m80000134329"
    )


# ---------------------------------------------------------------------------
# The fallback: the id shape (and it is the rule the repair tool must share)
# ---------------------------------------------------------------------------

def test_the_id_shape_decides_when_the_payload_names_no_type():
    """No payload at all (the repair tool's position): `/^m\\d+$/` is the private shape.

    The reported id is not of that form, which is exactly why it resolves to a shop page.
    """
    assert mercari_scraper.mercari_item_url(REPORTED_ID) == (
        f"https://jp.mercari.com/shops/product/{REPORTED_ID}"
    )
    assert mercari_scraper.mercari_item_url("m80000134329") == (
        "https://jp.mercari.com/item/m80000134329"
    )


@pytest.mark.parametrize("item_id", ["", None, "   "])
def test_the_helper_never_invents_an_id(item_id):
    """No id -> no URL. A built link is worse than a missing one."""
    assert mercari_scraper.mercari_item_url(item_id) == ""


def test_the_helper_accepts_a_url_as_well_as_a_bare_id():
    """The DOM path holds an href and an id; both must land on the same answer."""
    assert mercari_scraper.mercari_item_url(
        f"https://jp.mercari.com/shops/product/{REPORTED_ID}"
    ) == f"https://jp.mercari.com/shops/product/{REPORTED_ID}"
    # A page that rendered the WRONG shape for a shop id is repaired, not copied.
    assert mercari_scraper.mercari_item_url(
        f"https://jp.mercari.com/item/{REPORTED_ID}"
    ) == f"https://jp.mercari.com/shops/product/{REPORTED_ID}"


def test_a_foreign_url_is_returned_untouched():
    """Anything that is not a Mercari item page is not this helper's business."""
    odd = "https://jp.mercari.com/search?keyword=catalogue%20brand"
    assert mercari_scraper.mercari_item_url(odd) == odd


# ---------------------------------------------------------------------------
# The trap: the dedupe identity must not move with the URL shape
# ---------------------------------------------------------------------------

def test_item_key_is_byte_identical_for_both_url_shapes():
    """(c) `item_key` is the dedupe identity; a change here orphans every stored row.

    One id, read by three routes that could each have invented their own key: the JSON path
    (which now yields a shop URL), the DOM path holding an `/item/<shop-id>` href (the wrong
    shape), and the DOM path holding the right one. The URLs are allowed to settle to the same
    string; the KEYS must be identical *without* the URL being involved at all.
    """
    shop_card = {
        "id": REPORTED_ID, "title": "t", "price": 1, "original_price": None,
        "url": f"https://jp.mercari.com/shops/product/{REPORTED_ID}",
        "image": "", "is_sold": 0,
    }
    item_card = dict(shop_card, url=f"https://jp.mercari.com/item/{REPORTED_ID}")

    api_item = mercari_scraper._item_from_api(dict(SHOP_RAW), "Catalogue Brand")
    shop_dom = asyncio.run(
        mercari_scraper._read_dom_items(_FakePage([shop_card]), "", "Catalogue Brand", "")
    )[0]
    item_dom = asyncio.run(
        mercari_scraper._read_dom_items(_FakePage([item_card]), "", "Catalogue Brand", "")
    )[0]

    keys = {api_item["item_key"], shop_dom["item_key"], item_dom["item_key"]}
    assert keys == {f"mercari:{REPORTED_ID}"}
    # And the key does not encode the shape, which is what would orphan a stored row.
    assert not any("/shops/product/" in key or "/item/" in key for key in keys)


def test_item_key_stays_the_bare_id_for_a_shop_item():
    """The key strips the URL shape -- `/shops/product/` must never enter it."""
    item = mercari_scraper._item_from_api(SHOP_RAW, "Catalogue Brand")

    assert item["item_key"] == f"mercari:{REPORTED_ID}"
    assert "/shops/product/" not in item["item_key"]


# ---------------------------------------------------------------------------
# (b) ONE rule for both write paths
# ---------------------------------------------------------------------------

class _FakePage:
    """The DOM reader's only contact with a page: `evaluate(DOM_EXTRACT_JS)`."""

    def __init__(self, cards):
        self.cards = cards
        self.mouse = self

    async def evaluate(self, script, arg=None):
        if script == mercari_scraper.DOM_EXTRACT_JS:
            return list(self.cards)
        return ""

    async def wait_for_selector(self, selector, timeout=None):
        return None

    async def wait_for_function(self, script, arg=None, timeout=None, polling=None):
        return None

    async def wheel(self, x, y):
        return None

    async def close(self):
        return None


@pytest.mark.parametrize(
    "href,expected_shape",
    [
        (f"https://jp.mercari.com/shops/product/{REPORTED_ID}", "/shops/product/"),
        (f"https://jp.mercari.com/item/{REPORTED_ID}", "/shops/product/"),
        ("https://jp.mercari.com/item/m80000134329", "/item/"),
        ("https://jp.mercari.com/shops/product/aXCkdR", "/shops/product/"),
    ],
)
def test_the_two_write_paths_agree_on_the_same_item(href, expected_shape):
    """(b) The card path (href) and the JSON path (payload) yield ONE string per item.

    `_read_dom_items()` used to store `card["url"]` verbatim while `_item_from_api()` built
    its own URL from the id -- two rules that only agreed while every item was private. Both
    now call `mercari_item_url()`, so agreement is structural rather than a coincidence of
    which pages happened to be read.
    """
    item_id = href.rsplit("/", 1)[-1]
    cards = [{
        "id": item_id,
        "title": "catalogue brand ライダース",
        "price": 18700,
        "original_price": None,
        "url": href,
        "image": "",
        "is_sold": 0,
    }]

    dom_items = asyncio.run(
        mercari_scraper._read_dom_items(_FakePage(cards), "", "Catalogue Brand", "")
    )
    api_items = mercari_scraper._items_from_api(
        {"items": [_raw(id=item_id, name="catalogue brand ライダース")]},
        "Catalogue Brand",
    )

    assert dom_items[0]["item_url"] == api_items[0]["item_url"]
    assert expected_shape in dom_items[0]["item_url"]
    # ...and the identity agrees too, which is what keeps one stored row per item.
    assert dom_items[0]["item_key"] == api_items[0]["item_key"] == f"mercari:{item_id}"


def test_the_card_path_repairs_an_item_href_that_points_at_a_shop_id():
    """A page that rendered `/item/<shop-id>` (a dead link) is not copied into the table."""
    cards = [{
        "id": REPORTED_ID,
        "title": "catalogue brand ライダース",
        "price": 18700,
        "original_price": None,
        "url": f"https://jp.mercari.com/item/{REPORTED_ID}",
        "image": "",
        "is_sold": 0,
    }]

    items = asyncio.run(
        mercari_scraper._read_dom_items(_FakePage(cards), "", "Catalogue Brand", "")
    )

    assert items[0]["item_url"] == f"https://jp.mercari.com/shops/product/{REPORTED_ID}"
    assert items[0]["item_key"] == f"mercari:{REPORTED_ID}"


def test_a_card_with_no_extractable_id_keeps_its_href_verbatim():
    """The DOM reader's own fallback id is the whole href; it must survive intact.

    `DOM_EXTRACT_JS` sets `id = idFrom('/item/') || idFrom('/shops/product/') || href`, so a
    card on some other path carries its href as its id. The helper must not invent anything
    for it (and the key stays whatever the card said, exactly as before).
    """
    odd = "https://jp.mercari.com/whats-new/2026"
    cards = [{
        "id": odd, "title": "告知", "price": 1, "original_price": None,
        "url": odd, "image": "", "is_sold": 0,
    }]

    items = asyncio.run(
        mercari_scraper._read_dom_items(_FakePage(cards), "", "Catalogue Brand", "")
    )

    assert items[0]["item_url"] == odd
    assert items[0]["item_key"] == f"mercari:{odd}"


# ---------------------------------------------------------------------------
# The scrape as a whole: a shop item survives the walk with a live link
# ---------------------------------------------------------------------------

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
        self.request = _FakeRequest({"dpop": "proof"}, json.dumps({"pageSize": 120}))

    async def json(self):
        return self._payload


class _SearchPage:
    """Answers page 1's `entities:search` XHR and offers no later batch."""

    def __init__(self, payload):
        self.payload = payload
        self.listeners = []
        self.url = ""
        self.mouse = self

    async def goto(self, url, wait_until=None, timeout=None):
        self.url = url
        for handler in self.listeners:
            handler(_FakeResponse(self.payload))

    def on(self, event, handler):
        if event == "response":
            self.listeners.append(handler)

    async def evaluate(self, script, arg=None):
        if script == mercari_scraper.MERCARI_FETCH_SEARCH_JS:
            return {"status": 401, "body": None}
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


@pytest.fixture()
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


def test_a_scraped_shop_item_is_stored_with_a_live_link(_offline):
    """End to end through `scrape_mercari()`: card AND key, side by side."""
    payload = {
        "meta": {"numFound": "2", "nextPageToken": ""},
        "items": [dict(SHOP_RAW), dict(PRIVATE_RAW)],
    }

    items = asyncio.run(
        mercari_scraper.scrape_mercari(
            _Context(_SearchPage(payload)),
            "https://jp.mercari.com/search?keyword=x&sort=created_time&order=desc",
            brand_name="Catalogue Brand",
        )
    )

    by_key = {it["item_key"]: it for it in items}
    assert by_key[f"mercari:{REPORTED_ID}"]["item_url"] == (
        f"https://jp.mercari.com/shops/product/{REPORTED_ID}"
    )
    assert by_key["mercari:m51360420522"]["item_url"] == (
        "https://jp.mercari.com/item/m51360420522"
    )


