"""`/api/listings` + `/api/listings/count`: the paged feed contract (TASKS.md §T17).

The UI pages through the whole visible window, so two things have to hold at the
HTTP layer and not just in `database.py`:

- `offset` really skips rows (`offset=limit` is page 2, disjoint from page 1);
- `per_platform_limit=0` really means uncapped, and `days=all` really reaches
  past the 30-day default;
- `platform=` pages that platform only, and its page 1 spreads across brands instead of
  leading with the newest scan batch (§T23);
- `brand=` **and** `platform=` together count what the filtered feed serves (§T42 — §T40
  pinned `brand=` on `total`, §T28 pinned `by_platform` without one, and nothing pinned the
  two clauses meeting).

No HTTP client is installed (no `httpx`), so the FastAPI route coroutines are
called directly -- FastAPI's decorator returns the original function, so this is
the same code path the server runs, minus the request parsing.
"""
import asyncio
import collections
import math

import pytest

from conftest import TEST_USER_ID, seed_test_users
import app as app_module
import database


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    # §T193: the per-user tables reference `users(id)`, so a test that writes one
    # needs that row; `seed_test_users()` inserts the two test accounts.
    seed_test_users()
    return db_file


def _seed(platform: str, count: int, *, age_seconds: int = 0) -> None:
    for i in range(count):
        database.upsert_listing(
            item_key=f"{platform}:{i}",
            platform=platform,
            brand_name="miharayasuhiro",
            title=f"{platform} item {i}",
            price=1000 + i,
            item_url=f"https://example.test/{platform}/{i}",
        )
    with database.get_connection() as conn:
        if age_seconds:
            conn.execute(
                "UPDATE listings SET first_seen_at = datetime('now', ?) WHERE platform = ?",
                (f"-{age_seconds} seconds", platform),
            )


# ---------------------------------------------------------------------------
# `days` parsing
# ---------------------------------------------------------------------------

@pytest.mark.parametrize(
    "value, expected",
    [(None, None), ("", None), ("all", None), ("All-Time", None), ("0", None),
     ("30", 30), ("180", 180), ("junk", 30), ("-5", 1)],
)
def test_the_days_parameter_accepts_a_window_or_all_time(value, expected):
    assert app_module._parse_days(value) == expected


# ---------------------------------------------------------------------------
# `/api/listings`
# ---------------------------------------------------------------------------

def test_api_pages_with_offset(temp_db):
    _seed("rakuten", 30)
    _seed("mercari", 30)

    page1 = asyncio.run(app_module.api_listings(limit=20, offset=0, per_platform_limit=0, user_id=TEST_USER_ID))
    page2 = asyncio.run(app_module.api_listings(limit=20, offset=20, per_platform_limit=0, user_id=TEST_USER_ID))

    keys1 = {row["item_key"] for row in page1}
    keys2 = {row["item_key"] for row in page2}
    assert len(page1) == len(page2) == 20
    assert not keys1 & keys2  # page 2 never repeats page 1


def test_api_uncapped_limit_reaches_the_loud_platform(temp_db):
    _seed("rakuten", 250)
    _seed("mercari", 10, age_seconds=86400)

    capped = asyncio.run(app_module.api_listings(limit=200, user_id=TEST_USER_ID))
    uncapped = asyncio.run(app_module.api_listings(limit=200, per_platform_limit=0, user_id=TEST_USER_ID))

    rakuten_capped = sum(1 for r in capped if r["platform"] == "rakuten")
    rakuten_uncapped = sum(1 for r in uncapped if r["platform"] == "rakuten")

    assert rakuten_capped == 50  # default cap = limit // 4
    # Uncapped: all 10 mercari rows interleave into the 200-row window, so the
    # loud platform takes every remaining slot instead of being pinned at 50.
    assert rakuten_uncapped == 190
    assert sum(1 for r in uncapped if r["platform"] == "mercari") == 10


def test_api_clamps_an_oversized_limit(temp_db):
    _seed("rakuten", 5)

    rows = asyncio.run(app_module.api_listings(limit=10_000_000, user_id=TEST_USER_ID))

    assert len(rows) == 5  # the clamp is not observable here, but it must not crash
    assert app_module.MAX_FEED_LIMIT == 2000


def test_api_all_time_reaches_rows_past_the_default_window(temp_db):
    _seed("mercari", 2, age_seconds=86400 * 100)

    assert len(asyncio.run(app_module.api_listings(days="30", user_id=TEST_USER_ID))) == 0
    assert len(asyncio.run(app_module.api_listings(days="all", user_id=TEST_USER_ID))) == 2


def test_api_never_serves_a_parked_platform(temp_db):
    _seed("ragtag", 3)  # parked in config.DISABLED_PLATFORMS
    _seed("mercari", 2)

    rows = asyncio.run(app_module.api_listings(limit=50, days="all", user_id=TEST_USER_ID))

    assert {r["platform"] for r in rows} == {"mercari"}


# ---------------------------------------------------------------------------
# `/api/listings/count`
# ---------------------------------------------------------------------------

def test_count_matches_the_rows_the_feed_serves(temp_db):
    _seed("rakuten", 12)
    _seed("mercari", 8)

    window = asyncio.run(app_module.api_listings_count(days="all", user_id=TEST_USER_ID))
    walked = [
        row
        for offset in range(0, 20, 5)
        for row in asyncio.run(
            app_module.api_listings(limit=5, offset=offset, days="all", per_platform_limit=0, user_id=TEST_USER_ID)
        )
    ]

    assert window["total"] == 20
    assert window["by_platform"] == {"rakuten": 12, "mercari": 8}
    assert len({r["item_key"] for r in walked}) == 20


# ---------------------------------------------------------------------------
# `platform=` views (§T23)
# ---------------------------------------------------------------------------

def _seed_brand(platform: str, brand: str, count: int, *, newest_age_seconds: int) -> None:
    """`count` rows of one brand, one second apart, newest `newest_age_seconds` ago.

    Mirrors a scan: one brand arrives in one burst, so its rows share a timestamp range
    and sit together in discovery order.
    """
    for i in range(count):
        database.upsert_listing(
            item_key=f"{platform}:{brand}:{i}",
            platform=platform,
            brand_name=brand,
            title=f"{brand} item {i}",
            price=1000 + i,
            item_url=f"https://example.test/{platform}/{brand}/{i}",
        )
    with database.get_connection() as conn:
        for i in range(count):
            conn.execute(
                "UPDATE listings SET first_seen_at = datetime('now', ?) WHERE item_key = ?",
                (f"-{newest_age_seconds + i} seconds", f"{platform}:{brand}:{i}"),
            )


def test_platform_view_pages_that_platform_only(temp_db):
    """The pill's query: `?platform=` walks that platform, and only that platform."""
    _seed("mercari", 40)
    _seed("rakuten", 40)

    pages = [
        asyncio.run(
            app_module.api_listings(
                platform="mercari", limit=10, offset=offset, days="all",
                per_platform_limit=0, user_id=TEST_USER_ID
            )
        )
        for offset in range(0, 40, 10)
    ]
    walked = [row for page in pages for row in page]

    assert all(row["platform"] == "mercari" for row in walked)
    assert len(walked) == 40  # no rakuten row leaks into the platform view
    assert len({row["item_key"] for row in walked}) == 40  # and every page is disjoint

    window = asyncio.run(app_module.api_listings_count(platform="mercari", days="all", user_id=TEST_USER_ID))
    assert window["total"] == 40  # what "page X of N" must divide
    # §T28: the platform clause scopes `total` only. `by_platform` answers "how much
    # exists per platform", so a mercari view still has to report rakuten -- the pill
    # numbers must not move when you switch platforms.
    assert window["by_platform"] == {"mercari": 40, "rakuten": 40}
    assert window["all_total"] == 80


def test_platform_page_spreads_brands_instead_of_scan_batches(temp_db):
    """One brand must not own page 1 just because it was scanned last (§T23).

    This is the live shape behind "mercari only shows yohji": Yohji's target wrote 100
    rows in one 35-second burst, every other brand is older. Plain recency order makes
    page 1 all Yohji; ranking rows per brand puts every brand on the page.
    """
    _seed_brand("mercari", "Yohji Yamamoto", 100, newest_age_seconds=0)
    _seed_brand("mercari", "Mihara Yasuhiro", 30, newest_age_seconds=600)
    _seed_brand("mercari", "Beautiful People", 30, newest_age_seconds=900)
    _seed_brand("mercari", "Vivienne Westwood MAN", 30, newest_age_seconds=1200)

    page = asyncio.run(
        app_module.api_listings(platform="mercari", limit=40, offset=0, days="all", per_platform_limit=0, user_id=TEST_USER_ID)
    )

    counts = collections.Counter(row["brand_name"] for row in page)
    assert len(page) == 40
    assert set(counts) == {"Yohji Yamamoto", "Mihara Yasuhiro", "Beautiful People",
                              "Vivienne Westwood MAN"}  # all four
    assert counts["Yohji Yamamoto"] == 10  # 40 rows / 4 brands, not 40 / 1
    assert max(counts.values()) <= math.ceil(len(page) / len(counts))
    # The freshest brand still leads: the page is interleaved, not shuffled.
    assert page[0]["brand_name"] == "Yohji Yamamoto"
    assert page[1]["brand_name"] != "Yohji Yamamoto"


def test_platform_pages_are_disjoint_and_cover_every_row(temp_db):
    """The brand ranking is a total order, so an OFFSET walk never repeats or skips."""
    _seed_brand("mercari", "Loud", 12, newest_age_seconds=0)
    _seed_brand("mercari", "Quiet A", 5, newest_age_seconds=300)
    _seed_brand("mercari", "Quiet B", 3, newest_age_seconds=600)

    walked = [
        row
        for offset in range(0, 20, 5)
        for row in asyncio.run(
            app_module.api_listings(
                platform="mercari", limit=5, offset=offset, days="all",
                per_platform_limit=0, user_id=TEST_USER_ID
            )
        )
    ]

    assert len(walked) == 20
    assert len({row["item_key"] for row in walked}) == 20  # no repeats, nothing skipped


# ---------------------------------------------------------------------------
# `brand=` **and** `platform=` together (§T28's clause, extended — TASKS.md §T42)
# ---------------------------------------------------------------------------

def _seed_brand_platform(platform: str, brand: str, count: int) -> None:
    for i in range(count):
        database.upsert_listing(
            item_key=f"{platform}:{brand}:{i}",
            platform=platform,
            brand_name=brand,
            title=f"{brand} {platform} {i}",
            price=1000 + i,
            item_url=f"https://example.test/{platform}/{brand}/{i}",
        )


def test_platform_counts_keep_the_brand_clause_the_feed_applies(temp_db):
    """The pills must answer *this brand*, not "how much exists per platform".

    §T40 pinned `brand=` against `total` and §T28 pinned `by_platform` without a
    brand; nobody pinned the two **together**, and they disagree in the shape that
    costs a user the answer: select `miharayasuhiro` on the mercari pill and the other pills
    must say how many `miharayasuhiro` rows *they* hold, or "Rakuten 141" looks like stock the
    filtered feed is hiding.

    `total` is what "page X of N" divides, so it is pinned against the rows the feed
    actually serves rather than against a second hand-written `COUNT(*)`.
    """
    _seed_brand_platform("mercari", "miharayasuhiro", 7)
    _seed_brand_platform("mercari", "Balenciaga", 4)
    _seed_brand_platform("rakuten", "miharayasuhiro", 3)
    _seed_brand_platform("rakuten", "Yohji Yamamoto", 9)

    window = asyncio.run(
        app_module.api_listings_count(brand="miharayasuhiro", platform="mercari", days="all", user_id=TEST_USER_ID)
    )

    assert window["total"] == 7
    # The brand clause rides along into the group-by, so the other platforms report
    # their *matching* rows instead of their whole inventory.
    assert window["by_platform"] == {"mercari": 7, "rakuten": 3}
    assert window["all_total"] == 10
    # ...and `total` is exactly the number of rows a walk of that view yields.
    walked = asyncio.run(
        app_module.api_listings(
            brand="miharayasuhiro",
            platform="mercari",
            limit=20,
            offset=0,
            days="all",
            per_platform_limit=0,
            user_id=TEST_USER_ID,
        )
    )
    assert len(walked) == window["total"]
    assert {row["brand_name"] for row in walked} == {"miharayasuhiro"}


def test_a_brand_filter_with_no_match_on_a_platform_keeps_every_pill_zero_safe(temp_db):
    """A brand that only lives on one platform must not inflate the others.

    The degenerate case of the test above, and the one a user hits first: filter to a
    brand one store stocks, and the other pill counts have to read **0**, not "the rows
    I would show if you cleared the brand box". A count that ignores the brand clause
    here is indistinguishable from a broken filter — the feed is empty and the pills
    claim thousands.
    """
    _seed_brand_platform("kindal", "Beautiful People", 5)
    _seed_brand_platform("mercari", "miharayasuhiro", 6)
    _seed_brand_platform("rakuten", "miharayasuhiro", 2)

    window = asyncio.run(
        app_module.api_listings_count(brand="Beautiful People", platform="kindal", days="all", user_id=TEST_USER_ID)
    )

    assert window["total"] == 5
    assert window["by_platform"] == {"kindal": 5}
    assert window["all_total"] == 5  # mercari/rakuten contribute nothing
    assert asyncio.run(
        app_module.api_listings(
            brand="Beautiful People", platform="mercari", limit=20, offset=0, days="all",
            per_platform_limit=0, user_id=TEST_USER_ID,
        )
    ) == []