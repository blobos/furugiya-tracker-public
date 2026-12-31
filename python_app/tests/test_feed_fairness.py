"""The mixed feed must represent every platform, not just the loudest one.

With a single global `ORDER BY first_seen_at DESC`, one Rakuten sweep (140 targets)
filled the entire 300-row window, and Mercari -- 5,191 stored rows -- never made it
onto the page at all. That is what "Mercari doesn't work" looked like.

Run from the repo root: `uv run pytest python_app/tests -q`
"""
import pytest

from collections import Counter

import database


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    return db_file


def _seed(platform: str, count: int, base_second: int) -> None:
    """Insert `count` rows for `platform`, all older than `base_second` ago."""
    for i in range(count):
        database.upsert_listing(
            item_key=f"{platform}:{i}",
            platform=platform,
            brand_name="la defence",
            title=f"{platform} item {i}",
            price=1000 + i,
            item_url=f"https://example.test/{platform}/{i}",
        )
    with database.get_connection() as conn:
        for i in range(count):
            conn.execute(
                "UPDATE listings SET first_seen_at = datetime('now', ?) WHERE item_key = ?",
                (f"-{base_second + i} seconds", f"{platform}:{i}"),
            )


def test_mixed_feed_keeps_the_minority_platform_visible(temp_db):
    _seed("rakuten", 120, base_second=0)   # the loud platform, strictly newest
    _seed("mercari", 5, base_second=9000)  # older, but must not vanish

    rows = database.get_recent_listings(limit=300)
    platforms = [r["platform"] for r in rows]

    assert platforms.count("rakuten") == 75  # capped at limit // 4
    assert platforms.count("mercari") == 5
    assert rows[0]["platform"] == "rakuten"  # recency still drives the order


def test_single_platform_view_is_untouched(temp_db):
    _seed("rakuten", 30, base_second=0)
    _seed("mercari", 3, base_second=9000)

    rows = database.get_recent_listings(limit=300, platform="mercari")

    assert len(rows) == 3
    assert all(r["platform"] == "mercari" for r in rows)


# ---------------------------------------------------------------------------
# §T17 -- paging the visible window
# ---------------------------------------------------------------------------

def _platform_counts(rows):
    counts = Counter()
    for row in rows:
        counts[row["platform"]] += 1
    return counts


def test_offset_pages_are_disjoint_and_walk_the_whole_window(temp_db):
    for platform in ("rakuten", "mercari", "kindal"):
        _seed(platform, 40, base_second=0)

    pages = [
        database.get_recent_listings(limit=30, offset=offset, per_platform_limit=0)
        for offset in (0, 30, 60, 90)
    ]
    keys = [r["item_key"] for page in pages for r in page]

    assert [len(page) for page in pages] == [30, 30, 30, 30]
    assert len(keys) == len(set(keys)) == 120  # no row served twice, none skipped


def test_every_page_keeps_the_platform_share(temp_db):
    for platform in ("rakuten", "mercari", "kindal"):
        _seed(platform, 120, base_second=0)

    for offset in (0, 120, 240):
        counts = _platform_counts(
            database.get_recent_listings(limit=120, offset=offset, per_platform_limit=0)
        )
        assert counts == {"rakuten": 40, "mercari": 40, "kindal": 40}


def test_uncapped_per_platform_limit_reaches_the_loud_platform(temp_db):
    _seed("rakuten", 400, base_second=0)
    _seed("mercari", 20, base_second=9000)

    capped = _platform_counts(database.get_recent_listings(limit=600))
    uncapped = _platform_counts(
        database.get_recent_listings(limit=600, per_platform_limit=0)
    )

    assert capped["rakuten"] == 150  # default cap is limit // 4
    assert uncapped["rakuten"] == 400  # 0 means "no cap"
    assert uncapped["mercari"] == 20


def test_count_feed_window_matches_what_paging_actually_serves(temp_db):
    for platform in ("rakuten", "mercari"):
        _seed(platform, 25, base_second=0)

    window = database.count_feed_window(exclude_platforms=["ragtag"])

    assert window["total"] == 50
    assert window["by_platform"] == {"rakuten": 25, "mercari": 25}
    walked = [
        row
        for offset in range(0, 50, 10)
        for row in database.get_recent_listings(
            limit=10, offset=offset, per_platform_limit=0, exclude_platforms=["ragtag"]
        )
    ]
    assert len({r["item_key"] for r in walked}) == window["total"]


def test_platform_filter_scopes_only_the_pager_total(temp_db):
    """§T28: a platform view must keep every platform's pill number.

    `total` is the denominator of `page X of N` for the *selected* platform (§T23),
    so it stays platform-scoped. `by_platform` / `all_total` are the pill numbers
    ("how much exists per platform"), so `?platform=mercari` must still report
    rakuten -- otherwise every other pill reads 0 as soon as mercari is selected.
    """
    _seed("mercari", 25, base_second=0)
    _seed("rakuten", 10, base_second=9000)

    filtered = database.count_feed_window(platform="mercari")
    mixed = database.count_feed_window()

    assert filtered["total"] == 25            # mercari-only: the pager's N
    assert filtered["by_platform"] == {"mercari": 25, "rakuten": 10}
    assert filtered["all_total"] == 35
    # One grouped query feeds both numbers, so they cannot drift.
    assert sum(filtered["by_platform"].values()) == filtered["all_total"]
    # The pills must not move when the platform changes.
    assert filtered["by_platform"] == mixed["by_platform"]
    assert filtered["all_total"] == mixed["all_total"] == mixed["total"]
    # A platform with no rows in the window is a real 0, not a KeyError.
    assert database.count_feed_window(platform="kindal")["total"] == 0


def test_all_time_reaches_rows_past_the_feed_default(temp_db):
    _seed("mercari", 2, base_second=0)
    with database.get_connection() as conn:
        conn.execute(
            "UPDATE listings SET first_seen_at = datetime('now', '-100 days') "
            "WHERE item_key = 'mercari:0'"
        )

    assert len(database.get_recent_listings(limit=100, days=30)) == 1
    assert len(database.get_recent_listings(limit=100, days=None)) == 2
    assert database.count_feed_window(days=None)["total"] == 2


def test_single_platform_view_pages_too(temp_db):
    _seed("mercari", 10, base_second=0)

    first = database.get_recent_listings(limit=4, platform="mercari", offset=0)
    second = database.get_recent_listings(limit=4, platform="mercari", offset=4)

    assert len(first) == len(second) == 4
    assert not {r["item_key"] for r in first} & {r["item_key"] for r in second}


def test_per_platform_limit_is_configurable(temp_db):
    _seed("rakuten", 120, base_second=0)
    _seed("mercari", 40, base_second=9000)

    rows = database.get_recent_listings(limit=300, per_platform_limit=20)

    assert sum(1 for r in rows if r["platform"] == "mercari") == 20


def test_no_internal_rank_column_leaks_into_the_response(temp_db):
    _seed("rakuten", 5, base_second=0)

    rows = database.get_recent_listings(limit=10)

    assert rows
    assert all("_platform_rank" not in r for r in rows)


def test_platform_counts_expose_every_platform(temp_db):
    """T7: the UI needs loaded-vs-available per platform, not just a grand total."""
    _seed("rakuten", 12, base_second=0)
    _seed("kindal", 4, base_second=9000)

    stats = database.get_system_stats()

    assert stats["platform_counts"] == {"rakuten": 12, "kindal": 4}


def test_long_tail_platforms_arrive_in_full_at_the_ui_limit(temp_db):
    """T7: the mixed feed must not cap the long tail before the UI window does.

    The React app asks for limit=600. The backend caps each platform at limit // 4
    (=150), which is above every platform except Rakuten and Mercari, so the smaller
    platforms must arrive complete rather than sampled.
    """
    platforms = [
        "rakuten", "mercari", "kindal", "bazzstore",
        "trefac", "vector_park", "ragtag", "2ndstreet",
    ]
    for offset, platform in enumerate(platforms):
        _seed(platform, 40, base_second=offset * 60)

    rows = database.get_recent_listings(limit=600)

    assert len(rows) == 8 * 40  # the 600 window has room for all of them
    for platform in platforms:
        assert sum(1 for r in rows if r["platform"] == platform) == 40


def test_parked_platforms_are_hidden_from_the_feed(temp_db):
    """Parked platforms (config.DISABLED_PLATFORMS) must never reach the API feed.

    Rows for 2nd Street / RAGTAG can still sit in the DB from an earlier sweep, so the
    endpoint filters them at the SQL layer instead of trusting that none were written.
    """
    _seed("mercari", 3, base_second=0)
    _seed("2ndstreet", 4, base_second=60)
    _seed("ragtag", 4, base_second=120)
    parked = ["2ndstreet", "ragtag"]

    mixed = database.get_recent_listings(limit=300, exclude_platforms=parked)

    assert {r["platform"] for r in mixed} == {"mercari"}
    # An explicit platform request for a parked platform comes back empty, not 404.
    assert database.get_recent_listings(limit=300, platform="ragtag", exclude_platforms=parked) == []


def test_parked_platforms_are_absent_from_platform_counts(temp_db):
    """`/api/stats` must not advertise rows the feed will never send."""
    _seed("mercari", 3, base_second=0)
    _seed("kindal", 2, base_second=60)
    _seed("2ndstreet", 5, base_second=120)

    stats = database.get_system_stats(exclude_platforms=["2ndstreet", "ragtag"])

    assert stats["platform_counts"] == {"mercari": 3, "kindal": 2}
    # Without the parked list nothing changes, so every existing caller keeps working.
    assert database.get_system_stats()["platform_counts"]["2ndstreet"] == 5


def test_empty_exclude_list_keeps_the_probe_path_open(temp_db):
    """`DISABLED_PLATFORMS=""` (config.py) must keep every row reachable for a probe."""
    _seed("mercari", 2, base_second=0)
    _seed("ragtag", 2, base_second=60)

    rows = database.get_recent_listings(limit=300, exclude_platforms=[])

    assert {r["platform"] for r in rows} == {"mercari", "ragtag"}


def test_exclude_platforms_ignores_blank_and_unknown_entries(temp_db):
    """Blank/None/unknown entries must not silently empty the feed."""
    _seed("mercari", 2, base_second=0)

    rows = database.get_recent_listings(limit=10, exclude_platforms=["", "  ", None, "RAGTAG"])

    assert len(rows) == 2

