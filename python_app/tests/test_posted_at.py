"""`posted_at` capture on both Mercari paths (TASKS.md section T20).

T20 was scoped as "persist the listed date from the search payload". Measured
2026-10-28: the capture code already exists -- `_item_from_api()` maps the
payload's `created` (unix seconds) through `_posted_at_from_epoch()` (JST
`YYYY/MM/DD`), `_enrich_item_detail()` overrides it from the item page's
`出品日`, and `database.upsert_listing()` writes it behind a
`COALESCE(NULLIF(?, ''), posted_at)` guard. The database simply holds **0**
filled rows because the newest mercari row predates that code (2026-10-20).

So this file is a *regression* suite, not a design: it pins the three things
that could silently break the value again -- the epoch -> JST conversion, the
upsert guard, and the detail-page override. No network, no browser.

Run from the repo root: `uv run pytest python_app/tests -q`
"""
import asyncio

import pytest

import database
import scrapers.mercari as mercari

# 2024-10-23 22:00 UTC == 2024-10-24 07:00 JST: the JST date is deliberately one
# day ahead of UTC, so a timezone regression cannot pass by accident.
CREATED_EPOCH = 1729735200
CREATED_DATE = "2024/10/24"


def _api_raw(**overrides):
    raw = {
        "id": "m555",
        "name": "miharayasuhiro 2B ジャケット",
        "price": "12800",
        "thumbnails": ["https://static.mercdn.net/m555.jpg"],
        "created": CREATED_EPOCH,
        "itemSize": {"name": "M"},
        "status": "ITEM_STATUS_ON_SALE",
    }
    raw.update(overrides)
    return raw


# ---------------------------------------------------------------------------
# Parser: payload `created` -> JST `YYYY/MM/DD`
# ---------------------------------------------------------------------------

def test_created_epoch_is_rendered_in_jst():
    assert mercari._posted_at_from_epoch(CREATED_EPOCH) == CREATED_DATE
    # Mercari sends the same value as a string on some payload versions.
    assert mercari._posted_at_from_epoch(str(CREATED_EPOCH)) == CREATED_DATE


@pytest.mark.parametrize("value", [None, "", 0, "0", "not-a-date"])
def test_a_missing_or_unusable_created_stays_blank(value):
    """Blank, never a fabricated date: the UI labels blank rows "Newest found"."""
    assert mercari._posted_at_from_epoch(value) == ""


def test_api_item_carries_posted_at_from_created():
    item = mercari._item_from_api(_api_raw(), "Mihara Yasuhiro")

    assert item["posted_at"] == CREATED_DATE
    assert item["item_key"] == "mercari:m555"


def test_api_item_accepts_created_at_alias():
    raw = _api_raw()
    raw["createdAt"] = raw.pop("created")

    assert mercari._item_from_api(raw, "Mihara Yasuhiro")["posted_at"] == CREATED_DATE


def test_walk_path_maps_every_item_date():
    """`_items_from_api()` is what `_MercariWalk.read_page()` returns per batch."""
    items = mercari._items_from_api(
        {"items": [_api_raw(), _api_raw(id="m556", created=CREATED_EPOCH - 86400)]},
        "Mihara Yasuhiro",
    )

    assert [it["posted_at"] for it in items] == [CREATED_DATE, "2024/10/23"]


# ---------------------------------------------------------------------------
# Persistence: the date survives the upsert, and a blank re-save cannot erase it
# ---------------------------------------------------------------------------

@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    return db_file


def _stored_posted_at(item_key: str) -> str:
    with database.get_connection() as conn:
        row = conn.execute(
            "SELECT posted_at FROM listings WHERE item_key = ?", (item_key,)
        ).fetchone()
    return row["posted_at"]


def test_upsert_persists_the_payload_date(temp_db):
    item = mercari._item_from_api(_api_raw(), "Mihara Yasuhiro")

    database.upsert_listing(
        item_key=item["item_key"],
        platform=item["platform"],
        brand_name=item["brand_name"],
        title=item["title"],
        price=item["price"],
        item_url=item["item_url"],
        posted_at=item["posted_at"],
    )

    assert _stored_posted_at(item["item_key"]) == CREATED_DATE


def test_a_blank_re_upsert_keeps_the_stored_date(temp_db):
    """A DOM-fallback re-read has no date; it must not wipe the known one."""
    item = mercari._item_from_api(_api_raw(), "Mihara Yasuhiro")
    database.upsert_listing(
        item_key=item["item_key"],
        platform=item["platform"],
        brand_name=item["brand_name"],
        title=item["title"],
        price=item["price"],
        item_url=item["item_url"],
        posted_at=item["posted_at"],
    )

    database.upsert_listing(
        item_key=item["item_key"],
        platform=item["platform"],
        brand_name=item["brand_name"],
        title=item["title"],
        price=13400,  # a price drop
        item_url=item["item_url"],
        posted_at="",
    )

    assert _stored_posted_at(item["item_key"]) == CREATED_DATE


# ---------------------------------------------------------------------------
# Detail path: the item page fills a date the card never had
# ---------------------------------------------------------------------------

class _FakePage:
    def __init__(self, detail):
        self._detail = detail
        self.visited = []

    async def goto(self, url, wait_until=None, timeout=None):
        self.visited.append(url)

    async def wait_for_selector(self, selector, timeout=None):
        return None

    async def evaluate(self, script):
        return dict(self._detail)

    async def close(self):
        return None


class _FakeContext:
    def __init__(self, detail):
        self.page = _FakePage(detail)

    async def new_page(self):
        return self.page


@pytest.fixture()
def _offline_detail(monkeypatch):
    async def _sleep(*_args, **_kwargs):
        return None

    async def _ok(*_args, **_kwargs):
        return mercari.OK

    monkeypatch.setattr(mercari, "polite_sleep", _sleep)
    monkeypatch.setattr(mercari, "ensure_page_ok", _ok)


def test_detail_page_fills_a_card_with_no_date(_offline_detail):
    item = {"item_url": "https://jp.mercari.com/item/m777", "posted_at": "", "title": "x"}
    context = _FakeContext({"posted_at": CREATED_DATE, "seller_name": "seller"})

    asyncio.run(mercari._enrich_item_detail(context, item))

    assert item["posted_at"] == CREATED_DATE


def test_detail_page_without_a_date_leaves_the_card_value_untouched(_offline_detail):
    item = {"item_url": "https://jp.mercari.com/item/m778", "posted_at": CREATED_DATE}
    context = _FakeContext({"posted_at": "", "seller_name": "seller"})

    asyncio.run(mercari._enrich_item_detail(context, item))

    assert item["posted_at"] == CREATED_DATE