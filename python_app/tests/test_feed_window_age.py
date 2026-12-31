"""The feed window's age, so `Last 30 days` vs `All time` can explain itself (TASKS.md §T59).

Reported as *"does the last 30 days/all time button work?"*. **Two causes, and only one is a
bug**, which is why this module tests both halves:

1. **Not a bug.** The two modes are a real filter and they really diverge. Measured on a copy
   of the live table with 5,867 Rakuten rows backdated to 2026-09-01 —
   `/api/listings/count?days=30` answered **46,356** and `?days=all` answered **52,223**. The
   filters are correct and are not changed here; the second half of this file re-proves that
   divergence on a throwaway database precisely so a future card cannot "fix" the filter into
   agreement.
2. **The bug.** On the live table (52,223 rows spanning 13 days, 2026-10-30 .. 2026-11-12) both
   modes necessarily answered the same number, and the label asserted a 30-day window the data
   could not fill. So the UI reported nothing about the actual data age, and an identical pair
   of results looked like a dead button.

What ships: `database.feed_window_age()` and a `data` block on `/api/listings/count`, plus
`retention_days` on `/api/stats` so the UI can say when `LISTING_RETENTION_DAYS` is itself
shorter than the window it is being asked for. The wording lives in
`src/utils/feedWindowAge.ts`; this module pins the numbers that feed it.

No HTTP client is installed (no `httpx`), so the FastAPI route coroutines are called
directly — the same code path the server runs, minus the request parsing.
"""
import asyncio

import pytest

from conftest import TEST_USER_ID, seed_test_users
import app as app_module
import config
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


def _seed(platform: str, count: int, *, age_days: float = 0.0, brand: str = "miharayasuhiro") -> None:
    """`count` rows, all `age_days` old (one scan burst, like the real table)."""
    for i in range(count):
        database.upsert_listing(
            item_key=f"{platform}:{i}",
            platform=platform,
            brand_name=brand,
            title=f"{platform} item {i}",
            price=1000 + i,
            item_url=f"https://example.test/{platform}/{i}",
        )
    with database.get_connection() as conn:
        if age_days:
            conn.execute(
                "UPDATE listings SET first_seen_at = datetime('now', ?) WHERE platform = ?",
                (f"-{age_days} days", platform),
            )


# ---------------------------------------------------------------------------
# (a) The toggle works: the two windows really diverge once rows age past 30 days
# ---------------------------------------------------------------------------

def test_the_two_windows_diverge_once_rows_are_older_than_30_days(temp_db):
    """The proof the button is not broken, reproduced without waiting 30 days.

    This is the offline twin of the measurement in the card: 47 rows inside the window and 40
    older ones, so `days=30` must see 47 and `days=all` must see 87. If a future change ever
    made the two modes agree on data that straddles the boundary, this is the test that says
    so — the filters are the contract, not the labels.
    """
    _seed("mercari", 47)                       # today
    _seed("rakuten", 40, age_days=73)          # backdated past the window

    within = asyncio.run(app_module.api_listings_count(days="30", user_id=TEST_USER_ID))
    older = asyncio.run(app_module.api_listings_count(days="all", user_id=TEST_USER_ID))

    assert within["total"] == 47
    assert older["total"] == 87
    assert older["total"] != within["total"]
    # And the rows themselves, not just the counts: the feed serves 47 of 87.
    assert len(asyncio.run(app_module.api_listings(days="30", limit=200, user_id=TEST_USER_ID))) == 47
    assert len(asyncio.run(app_module.api_listings(days="all", limit=200, user_id=TEST_USER_ID))) == 87


def test_the_age_block_reports_the_gap_the_two_windows_have(temp_db):
    """`data` is the number the UI words: `all_total - within_30_days` older than the window."""
    _seed("mercari", 47)
    _seed("rakuten", 40, age_days=73)

    window = asyncio.run(app_module.api_listings_count(days="all", user_id=TEST_USER_ID))

    age = window["data"]
    assert age["source"] == "listings"
    assert age["total"] == 87
    assert age["within_30_days"] == 47
    assert age["total"] - age["within_30_days"] == 40  # what `describeWindowDelta()` prints
    assert age["span_days"] == pytest.approx(73, abs=0.1)
    assert age["oldest_first_seen_at"] and age["newest_first_seen_at"]
    assert age["oldest_first_seen_at"] < age["newest_first_seen_at"]


# ---------------------------------------------------------------------------
# (b) The UI can state the actual data age: a table younger than 30 days says so
# ---------------------------------------------------------------------------

def test_a_table_younger_than_the_window_reports_that_it_fully_collapses(temp_db):
    """The live 2026-11-12 shape: every row inside 30 days, so the modes must be identical.

    `total == within_30_days` is exactly the condition `windowsCollapse()` reads to print
    *"All N rows are from the last D days, so both windows contain the same items."*
    """
    _seed("mercari", 30)
    _seed("rakuten", 20, age_days=12)

    age = database.feed_window_age(exclude_platforms=config.DISABLED_PLATFORMS)

    assert age["total"] == 50
    assert age["within_30_days"] == 50          # the collapse the UI explains
    assert age["span_days"] == pytest.approx(12, abs=0.1)
    assert age["source"] == "listings"


def test_the_age_block_is_independent_of_the_filters_it_rides_on(temp_db):
    """`data` answers "how much history exists", so a brand/platform/days filter cannot move it.

    Otherwise a brand view with three rows would print *"All 3 rows are from the last 0 days"*,
    which is true of the filter and useless as an explanation.
    """
    _seed("mercari", 10, brand="miharayasuhiro")
    _seed("mercari", 5, brand="beautifulpeople")
    _seed("rakuten", 4, age_days=73)

    plain = asyncio.run(app_module.api_listings_count(days="all", user_id=TEST_USER_ID))
    filtered = asyncio.run(app_module.api_listings_count(days="30", brand="miharayasuhiro", platform="mercari", user_id=TEST_USER_ID))

    assert filtered["total"] == 10               # the count is filtered, as before
    assert filtered["data"] == plain["data"]     # the age is not


def test_an_empty_table_makes_no_age_claim(temp_db):
    """Nothing stored = nothing to say. `total: 0` keeps the UI from inventing an age."""
    age = database.feed_window_age(exclude_platforms=config.DISABLED_PLATFORMS)

    assert age["total"] == 0
    assert age["within_30_days"] == 0
    assert age["oldest_first_seen_at"] is None
    assert age["newest_first_seen_at"] is None
    assert age["span_days"] is None
    assert age["source"] == "listings"


def test_the_age_excludes_the_parked_platforms_like_the_feed_does(temp_db):
    """Rows the feed will never show must not be counted in the age it explains."""
    _seed("mercari", 3)
    _seed("ragtag", 9, age_days=200)   # parked in config.DISABLED_PLATFORMS

    age = database.feed_window_age(exclude_platforms=config.DISABLED_PLATFORMS)

    assert age["total"] == 3
    assert age["within_30_days"] == 3
    assert age["span_days"] is not None and age["span_days"] < 1


# ---------------------------------------------------------------------------
# (c) Retention shorter than the window: the reported number drives the withdrawn promise
# ---------------------------------------------------------------------------

def test_stats_report_the_retention_window_the_ui_compares_against_30(temp_db, monkeypatch):
    """`/api/stats` must say which retention is in force, or the UI cannot withdraw the promise.

    `retentionShorterThanWindow(retention_days)` in `src/utils/feedWindowAge.ts` reads this
    number: at `LISTING_RETENTION_DAYS=10` the bar says retention keeps 10 days instead of
    presenting "Last 30 days" as 30 days of data. The default (180) is what a normal
    deployment reports, so neither the 10 nor the 30 case is guessed from a constant in the UI.
    """
    _seed("mercari", 2)

    assert asyncio.run(app_module.api_stats())["retention_days"] == config.LISTING_RETENTION_DAYS
    assert config.LISTING_RETENTION_DAYS >= 30  # the default is not the short case

    monkeypatch.setattr(database, "LISTING_RETENTION_DAYS", 10)
    assert asyncio.run(app_module.api_stats())["retention_days"] == 10


def test_the_count_route_keeps_its_published_keys(temp_db):
    """§T59 adds `data`; it removes nothing. Every pre-existing key is still there, unchanged."""
    _seed("mercari", 4)
    _seed("rakuten", 6)

    window = asyncio.run(app_module.api_listings_count(days="all", user_id=TEST_USER_ID))

    assert {"total", "by_platform", "all_total", "data"} <= set(window)
    assert window["total"] == 10
    assert window["all_total"] == 10
    assert window["by_platform"] == {"mercari": 4, "rakuten": 6}