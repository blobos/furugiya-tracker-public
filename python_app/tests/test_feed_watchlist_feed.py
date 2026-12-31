"""The saved filter at **platform=all / brand=all** — the view where it used to fail (§T93).

Three user reports (2026-11-24) share one root cause: a feature ran over `filteredListings`,
the ~600 rows of the **loaded page**, while the server was never asked.

    (1) "for the watch list, clicking all listings doesn't show the items, only per brand.
         this behavior is wrong. all listings should show all items in watch list"

§T82 made the saved filter a server query (`?watchlist=true` on `/api/listings` **and**
`/api/listings/count`). What §T82's own suite pinned was the row that is not on *page 1*;
what it did not pin is the state the user actually reported — **no brand selected**. Under a
brand the page is small and happens to hold the saved row, so the client filter *looked* like
it worked; at `brand=all` the page is 600 of 72,272 and a saved row is usually absent, which
is why the grid went empty there and nowhere else. That asymmetry is the bug, so these two
cases are written at `platform=all`/`brand=all` on purpose, and they are the pair this card
names in its acceptance:

* `test_the_watchlist_filter_shows_every_watched_item_with_no_brand_selected` — more saved
  items than one page holds, spread across pages and platforms, and **every** one comes back
  with no brand selected;
* `test_the_watchlist_filter_result_is_identical_whatever_the_page_size` — the set the
  filter answers is the same at `limit=600` and `limit=2000` (and at another size), because it
  is a server query and not a scan of whatever the page happens to hold.

The second is asserted by **unioning the walk** (`offset` 0 … n) rather than by comparing
one page's rows: a paged list is *supposed* to differ page to page, and the claim here is
about the set the filter describes, which is what the pager counts.

No network, no monkeypatched route: the tests call the route functions directly, against a
throwaway SQLite file, exactly like §T82's suite.
"""
import asyncio
from datetime import datetime, timedelta

import pytest

from conftest import TEST_USER_ID, seed_test_users
import app as app_module
import database
import watchlist


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    """Point the whole database layer at a per-test SQLite file."""
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    # §T193: the per-user tables reference `users(id)`, so a test that writes one
    # needs that row; `seed_test_users()` inserts the two test accounts.
    seed_test_users()
    return db_file


def _seed(item_key: str, title: str, *, platform: str = "mercari",
          brand_name: str = "Yohji Yamamoto", price: int = 12000) -> None:
    database.upsert_listing(
        item_key=item_key,
        platform=platform,
        brand_name=brand_name,
        title=title,
        price=price,
        item_url=f"https://example.test/{item_key.replace(':', '/')}",
    )


def _feed(**kwargs):
    """`GET /api/listings` with no brand and no platform unless a caller asks for one."""
    params = {"limit": 200, "per_platform_limit": 0, "days": "all",
              "user_id": TEST_USER_ID}
    params.update(kwargs)
    return asyncio.run(app_module.api_listings(**params))


def _count(**kwargs):
    params = {"days": "all", "user_id": TEST_USER_ID}
    params.update(kwargs)
    return asyncio.run(app_module.api_listings_count(**params))


def _keys(rows):
    return {row["item_key"] for row in rows}


#: One fixed clock. Every seeded row is stamped at a distinct second around it.
_CLOCK = datetime(2026, 11, 24, 12, 0, 0)


def _seed_at(offset_seconds: int, item_key: str, title: str, **kwargs) -> None:
    """Seed a row and stamp its discovery time `offset_seconds` from the fixed clock.

    The feed ranks by `first_seen_at DESC` inside each platform and brand (§T17/§T23) and
    breaks every tie by `id DESC` — so two rows written in the same second are ordered by
    insertion, not by time, and "is this saved row on page 1" would then be a property of the
    *test's* write order rather than of the geometry the docstring claims. A distinct stamp
    per row puts the timestamp back in charge: newer rows sort first, deterministically.
    """
    _seed(item_key, title, **kwargs)
    stamp = (_CLOCK + timedelta(seconds=offset_seconds)).strftime("%Y-%m-%d %H:%M:%S")
    with database.get_connection() as conn:
        conn.execute("UPDATE listings SET first_seen_at = ? WHERE item_key = ?", (stamp, item_key))


def _walk_watched(page_size: int, **view):
    """Every row `/api/listings?watchlist=true` serves, walked `offset` by `offset`.

    `view` is the rest of the query (`platform=…`), so a walk is always asked under the same
    filters the test is about.
    """
    seen = set()
    offset = 0
    while True:
        rows = _feed(limit=page_size, offset=offset, watchlist="true", **view)
        if not rows:
            return seen
        seen |= _keys(rows)
        offset += page_size
        # A runaway walk is a bug in the paging, not a slow test.
        assert offset <= 10_000, "the saved walk never ended"


# ---------------------------------------------------------------------------
# (1) brand=all at platform=all, and at a platform view — the saved filter at both
# ---------------------------------------------------------------------------


#: 72 filler + 31 saved rows (`_seed_reported_state()`).
_TOTAL_ROWS = 103
_TOTAL_SAVED = 31


def _seed_reported_state() -> list:
    """The reported geometry in miniature, and the saved `item_key`s.

    **72 Mercari rows, newer than every saved one**, then **31 saved rows**: 26 on Mercari
    and 5 on Rakuten. Page size 25.

    * With **brand=all and platform=all** the mixed feed ranks per platform (§T17), so the 5
      Rakuten rows sit high on page 1 beside Mercari's newest filler — the saved list is
      *partly* visible, and the other 26 are pages away.
    * With **brand=all and platform=mercari** page 1 is 25 rows of pure filler — the exact
      shape of the report, one platform at a time: 72,272 rows exist, 600 are loaded, and not
      one of them is saved. A page-scoped filter answered *nothing* here (which is why the
      grid went empty), so this is the state §T93's first case measures.

    Both are brand=all: the user's asymmetry — it "works" under a brand because that brand's
    page is small enough to hold the saved row — is exactly why neither case selects one.
    """
    # The clock counts down with each id, so newest-first is the seeding order: filler first.
    for i in range(72):
        _seed_at(72 - i, f"mercari:filler-{i:02d}", f"Yohji Yamamoto filler {i:02d}",
                 price=30000 + i)

    saved = []
    for i in range(26):
        key = f"mercari:saved-{i:02d}"
        _seed_at(-1 - len(saved), key, f"Yohji Yamamoto saved coat {i:02d}", price=10000 + i)
        saved.append(key)
    for i in range(5):
        key = f"rakuten:saved-{i:02d}"
        _seed_at(-1 - len(saved), key, f"Mihara Yasuhiro saved tee {i:02d}", platform="rakuten",
                 brand_name="Mihara Yasuhiro", price=8000 + i)
        saved.append(key)
    assert len(saved) == _TOTAL_SAVED

    for key in saved:
        watchlist.add_to_watchlist(key, TEST_USER_ID)
    return saved


def test_the_watchlist_filter_shows_every_watched_item_with_no_brand_selected(temp_db):
    """31 saved items over 103, a 25-row page, and every one comes back with brand=all.

    Both halves of the report, both at **brand=all**:

    1. **platform=all** — saved rows are on the feed, so the filter must show them. §T82's
       server query does, and the walk returns all 31 across its pages.
    2. **platform=mercari** — the page (25 rows of 72,272-in-miniature) is pure filler and the
       26 saved Mercari rows are all below it. A page-scoped filter answers *nothing* here,
       which is the report: "clicking all listings doesn't show the items". The server query
       still answers all 26.

    Selecting a brand is what hid this — a brand's page is small enough to hold its saved
    row — so neither case selects one, and the second case also proves the saved filter
    composes with a platform view.
    """
    saved = _seed_reported_state()
    saved_mercari = {key for key in saved if key.startswith("mercari:")}

    # (1) brand=all, platform=all.
    page_all = _feed(limit=25, offset=0)
    assert len(page_all) == 25
    assert not _keys(page_all).isdisjoint(saved), "the mixed feed does show saved rows here"
    walk_all = _walk_watched(25)
    assert walk_all == set(saved), f"missing from the saved filter: {set(saved) - walk_all}"

    # (2) brand=all, platform=mercari — the page holds none of the saved rows.
    page_mercari = _feed(limit=25, offset=0, platform="mercari")
    assert len(page_mercari) == 25
    assert _keys(page_mercari).isdisjoint(saved), "the report only bites when page 1 misses them"

    first_saved_page = _feed(limit=25, offset=0, platform="mercari", watchlist="true")
    assert len(first_saved_page) == 25
    assert _keys(first_saved_page) <= saved_mercari
    walk_mercari = _walk_watched(25, platform="mercari")
    assert walk_mercari == saved_mercari
    assert len(walk_mercari) == 26

    # Both are brand=all, and the counts are the saved rows — never the window (§T28).
    assert _count(watchlist="true")["total"] == _TOTAL_SAVED
    assert _count(watchlist="true", platform="mercari")["total"] == 26
    assert _count(watchlist="true")["all_total"] == _TOTAL_SAVED
    assert sum(_count(watchlist="true")["by_platform"].values()) == _TOTAL_SAVED

    # …and the ordinary feed is untouched by the filter: 72 + 31 rows, nothing selected.
    assert _count()["total"] == _TOTAL_ROWS
    assert _count()["all_total"] == _TOTAL_ROWS
    assert _count(platform="mercari")["total"] == 72 + 26


# ---------------------------------------------------------------------------
# (2) 600 vs 2,000 — a server query, not a page scan
# ---------------------------------------------------------------------------


def test_the_watchlist_filter_result_is_identical_whatever_the_page_size(temp_db):
    """The saved set does not depend on `limit`, because it is not a scan of the page.

    The reported failure mode was the opposite: what the filter showed was a function of the
    page size, i.e. of how many rows happened to be in memory (`limit=600` of 72,272 found
    almost nothing; a small brand view found "everything"). Here the whole list is walked at
    **600, 2,000 and 413** rows per page — 41 saved rows over 2,017 unsaved ones, and 413 is
    not a divisor of either, so no page-size assumption can coincide with a page boundary —
    and the union is one set each time.
    """
    saved = []
    for i in range(41):
        platform = ("mercari", "rakuten", "kindal")[i % 3]
        key = f"{platform}:saved-{i:02d}"
        _seed(key, f"Saved piece {i:02d}", platform=platform, price=5000 + i)
        saved.append(key)
    for i in range(2017):
        _seed(f"mercari:filler-{i:04d}", f"Yohji Yamamoto filler {i:04d}", price=20000 + i)

    for key in saved:
        watchlist.add_to_watchlist(key, TEST_USER_ID)

    at_600 = _walk_watched(600)
    at_2000 = _walk_watched(2000)
    at_413 = _walk_watched(413)

    assert at_600 == set(saved)
    assert at_2000 == set(saved)
    assert at_413 == set(saved)
    assert at_600 == at_2000 == at_413

    # The count is the same number for every page size: the denominator does not page.
    assert _count(watchlist="true")["total"] == 41

    # A 2,000-row page fits all 41 saved rows in one answer; a 600-row page does not have to.
    assert len(_feed(limit=2000, offset=0, watchlist="true")) == 41
    assert len(_feed(limit=600, offset=0, watchlist="true")) == 41