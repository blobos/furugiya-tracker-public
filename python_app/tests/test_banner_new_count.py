"""The banner's `New (24h)` count must describe the whole feed, not the page (TASKS.md §T129).

Reported from a screenshot of the banner: *"the new today shuold be in whole index not just per
page"*. The chip was computing its number in the browser over the page `/api/listings` had
returned, so the same feed read **506** on page 1 and a different (smaller, sometimes 0) number on
page 3 — and the `New (24h)` filter, which is also a page-level predicate, "totalled" to whatever
happened to be loaded.

The fix is a count the server publishes: `new` on `/api/listings/count`, the number of rows the
**same filters** match **and** that were first seen inside the last N hours, where N is a new
`?new_hours=` parameter. Two properties are pinned here, and they are the acceptance test of the
card:

1. **Page-invariance.** The count is identical on every page — `offset` is not an argument, and
   the route does not read it. Before this, the number was a function of the loaded rows.
2. **Equivalence with the filter.** `?new_hours=24` on `/api/listings` returns exactly `new` rows,
   as one page (`limit=600` >= the count) and via `total` (`= len(rows)`), so a chip reading 47
   can never sit beside a filter that yields 40. *That* is what makes this a correctness card: a
   number in the banner and a filter in the toolbar must not be able to disagree.

No HTTP client is installed (no `httpx`), so the FastAPI route coroutines are called directly —
the same code path the server runs, minus the request parsing.
"""
import asyncio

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


def _seed(platform: str, count: int, *, age_hours: float = 0.0, brand: str = "miharayasuhiro") -> None:
    """`count` rows, all `age_hours` old (one scan burst, like the real table)."""
    for i in range(count):
        database.upsert_listing(
            item_key=f"{platform}:{age_hours}:{i}",
            platform=platform,
            brand_name=brand,
            title=f"{platform} item {i}",
            price=1000 + i,
            item_url=f"https://example.test/{platform}/{age_hours}/{i}",
        )
    with database.get_connection() as conn:
        if age_hours:
            conn.execute(
                "UPDATE listings SET first_seen_at = datetime('now', ?) WHERE item_key LIKE ?",
                (f"-{age_hours} hours", f"{platform}:{age_hours}:%"),
            )


def _count(**kwargs):
    # §T193: the route's `user_id` is a `Depends` marker when the coroutine is called
    # directly, so every direct call passes the test account explicitly.
    kwargs.setdefault("user_id", TEST_USER_ID)
    return asyncio.run(app_module.api_listings_count(**kwargs))


def _rows(**kwargs):
    kwargs.setdefault("user_id", TEST_USER_ID)
    return asyncio.run(app_module.api_listings(**kwargs))


# ---------------------------------------------------------------------------
# (a) The number is a fact about the feed, and every page reads it the same.
# ---------------------------------------------------------------------------
def test_new_count_is_the_whole_feed_and_does_not_move_with_the_page(temp_db):
    """47 rows from today, 53 from three days ago: `new` is 47 on every page.

    50 per page is chosen so the second page is the *old* half — the exact layout that made the
    browser-side count read 47 on page 1 and 0 on page 2. The route takes no `offset`, so this
    assertion is also the statement that it cannot: a page number passed to `/api/listings/count`
    is ignored, not honoured.
    """
    _seed("mercari", 47)
    _seed("rakuten", 53, age_hours=72)

    first = _count(new_hours="24")
    second = _count(new_hours="24")            # the read that follows a page change
    third = _count()                           # the same feed WITHOUT the window filter

    assert first["new"] == 47
    assert second["new"] == 47
    # The route takes no page and no offset — that is why it cannot move: a caller that tried to
    # pass one would get a `TypeError` here, not a different number.
    assert "offset" not in app_module.api_listings_count.__code__.co_varnames
    # With the filter on, `total` is the rows that filter serves (§T28) — the pager's
    # denominator, and the same 47 the chip states. With it off, the ordinary 30-day window.
    assert first["total"] == 47
    assert third["total"] == 100


def test_the_page_really_is_split_so_the_old_number_would_have_differed(temp_db):
    """The premise of the assertion above, measured rather than assumed.

    Page 1 holds 47 new rows and page 2 holds 0 — which is what the browser used to count. If a
    future change made paging fill page 1 with everything, this test would fail loudly instead of
    quietly weakening the page-invariance test above.
    """
    _seed("mercari", 47)
    _seed("rakuten", 53, age_hours=72)

    page_one = _rows(limit=50, offset=0, sort="date-desc")
    page_two = _rows(limit=50, offset=50, sort="date-desc")

    def inside_24h(rows):
        return len([r for r in rows if r["platform"] == "mercari"])

    assert (inside_24h(page_one), inside_24h(page_two)) == (47, 0)


# ---------------------------------------------------------------------------
# (b) THE EQUIVALENCE — the chip's number and the filter's rows cannot disagree.
#
# This is the half that makes §T129 a correctness card. The chip shows `new`; pressing
# `New (24h)` runs `?new_hours=24` on `/api/listings`. If those two ever used different windows
# (23 h vs 25 h, `<=` vs `<`, a day-truncated date), the banner would state a number the filter
# could not produce — beside it on the same screen.
# ---------------------------------------------------------------------------
@pytest.mark.parametrize("hours", ["24", 24])
def test_the_new_count_equals_the_rows_the_filter_serves(temp_db, hours):
    _seed("mercari", 47)                    # inside the window
    _seed("rakuten", 53, age_hours=72)      # outside it, but inside the 30-day feed window

    count = _count(new_hours=hours)["new"]
    served = _rows(limit=600, offset=0, new_hours=hours)

    assert count == 47
    assert len(served) == count
    assert {row["platform"] for row in served} == {"mercari"}


def test_no_window_asked_for_answers_none_never_the_window_total(temp_db):
    """**The bug the browser probe caught, pinned.** `new` must be `None` — not the window total —
    when no `new_hours` was sent.

    Measured 2026-12-10 on the running stack: the banner asked `/api/listings/count?days=30`
    (no `new_hours`), the route fell back to `all_total`, and the chip printed **51,381**
    ("first seen in the last 24 hours, counted over the whole index") where the true figure was
    **1,169**. A substituted number is worse than no number: it is plausible, it is wrong, and it
    reads as a fact about the newest rows.
    """
    _seed("mercari", 47)
    _seed("rakuten", 53, age_hours=72)

    body = _count()                       # no `new_hours`
    assert body["total"] == 100           # the window itself is still counted
    assert body["new"] is None, body      # …and the newest-window figure is ABSENT
    assert body["new"] != body["all_total"], body


def test_with_the_filter_on_count_total_is_the_chip_number(temp_db):
    """What the pager's `N in window` reads while the filter is on — the same number.

    `App.tsx` sends `new_hours=24` to `/api/listings/count` whenever the filter is on, so the
    pager's denominator *and* the chip are both `new`, from one answer.
    """
    _seed("mercari", 47)
    _seed("rakuten", 53, age_hours=72)

    body = _count(new_hours="24")

    # With the filter on, `total` is the rows it serves (the pager's `N in window`) and `new` is
    # the same figure — one answer, so the chip and the pager cannot disagree. Measured against
    # the same request with the filter off, where `total` is the ordinary 30-day window.
    assert body["new"] == 47, body
    assert body["total"] == 47, body
    assert body["total"] == body["new"], body
    assert _count()["total"] == 100


def test_the_rowset_is_the_feed_rows_intersected_with_the_window(temp_db):
    """The 24h filter only ever *narrows* the feed: it adds no row and changes no predicate.

    `filters` is built once and the window is one more clause on it, which is why brand, search
    and the parked-platform exclusion keep working inside the filter instead of being bypassed.
    """
    _seed("mercari", 10, brand="miharayasuhiro")
    _seed("mercari", 10, brand="yohjiyamamoto")
    _seed("rakuten", 10, age_hours=72, brand="miharayasuhiro")

    unfiltered = _rows(limit=600, offset=0)
    filtered = _rows(limit=600, offset=0, new_hours="24")
    branded = _rows(limit=600, offset=0, new_hours="24", brand="miharayasuhiro")

    filtered_keys = {row["item_key"] for row in filtered}
    assert filtered_keys == {row["item_key"] for row in unfiltered if row["platform"] == "mercari"}
    # 10 mercari rows are inside the window; the 10 rakuten rows (72 h old) are not.
    assert len(filtered) == 10
    assert len(branded) == 10
    assert _count(new_hours="24", brand="miharayasuhiro")["new"] == 10


def test_a_bad_new_hours_is_ignored_not_a_500(temp_db):
    """An old client, or a typo, must answer the ordinary feed — never an error.

    Same rule as `sort=` (§T93) and `days=` (§T17): a parameter the server cannot use is dropped,
    because a 500 in the count route takes the pager with it.
    """
    _seed("mercari", 5)

    for value in ["", "0", "-3", "abc"]:
        body = _count(new_hours=value)
        # No clause was applied, so the newest-window figure is ABSENT (`None`) — never the
        # window total, which is the 51,381 bug. The window itself is still counted.
        assert body["new"] is None, (value, body)
        assert body["total"] == body["all_total"] == 5, (value, body)
        assert len(_rows(limit=600, offset=0, new_hours=value)) == 5, value


def test_an_unanswered_table_still_answers_the_shape(temp_db):
    """The key is always present, even with no rows: `0`, not absent.

    The banner treats a missing `new` as "not reported" and goes blank; it must never be forced
    there by an empty database, which is a real answer.
    """
    body = _count(new_hours="24")

    assert body["new"] == 0
    assert body["total"] == 0
    assert "new" in body


# ---------------------------------------------------------------------------
# (c) `Price Drops` — the same defect, the same fix (§T129 ask 3's sibling).
#
# `priceDropsCount` was `dedupedListings.filter(originalPrice > price).length`: the loaded page
# again. Fixed the same way rather than left beside a repaired `New (24h)`, because one whole-feed
# number and one page number side by side with nothing telling them apart is worse than two wrong
# ones. `?price_drop=true` is the filter the toolbar button applies, so `total` under it IS the chip.
# ---------------------------------------------------------------------------
def test_price_drop_count_equals_the_rows_the_filter_serves(temp_db):
    _seed("mercari", 10)
    _seed("rakuten", 10, age_hours=72)
    with database.get_connection() as conn:
        # 4 mercari rows and 6 rakuten rows got cheaper at some point — 10 of the 20 rows.
        for platform, n in (("mercari", 4), ("rakuten", 6)):
            keys = [r["item_key"] for r in conn.execute(
                "SELECT item_key FROM listings WHERE platform = ? ORDER BY id LIMIT ?",
                (platform, n),
            ).fetchall()]
            for key in keys:
                conn.execute(
                    "UPDATE listings SET original_price = price + 500 WHERE item_key = ?", (key,)
                )

    count = _count(price_drop="true")
    served = _rows(limit=600, offset=0, price_drop="true")

    assert count["total"] == len(served) == 10
    assert count["new"] is None  # no `new_hours` was asked for, so no newest-window figure
    # …and the predicate is the client's own (`originalPrice && originalPrice > price`).
    assert all(row["original_price"] > row["price"] for row in served)


def test_price_drop_count_is_not_at_the_page(temp_db):
    """The chip does not move with the page: the second page holds the 6 old drops, and the
    number is the same 10 either way."""
    _seed("mercari", 10)
    _seed("rakuten", 10, age_hours=72)
    with database.get_connection() as conn:
        for platform in ("mercari", "rakuten"):
            conn.execute(
                "UPDATE listings SET original_price = price + 500 WHERE platform = ?", (platform,)
            )

    assert _count(price_drop="true")["total"] == 20
    page_two = _rows(limit=10, offset=10, price_drop="true")
    assert len(page_two) == 10          # the page really is the second half…
    assert _count(price_drop="true")["total"] == 20  # …and the count is still the whole window


def test_price_drop_composes_with_the_new_window(temp_db):
    """Both filters on one request: `New (24h)` AND `Price Drops` — and both chips still agree."""
    _seed("mercari", 10)
    _seed("rakuten", 10, age_hours=72)
    with database.get_connection() as conn:
        conn.execute("UPDATE listings SET original_price = price + 500")

    both = _rows(limit=600, offset=0, price_drop="true", new_hours="24")
    assert len(both) == 10
    assert {row["platform"] for row in both} == {"mercari"}

    # Both filters on one count: `total` is the intersection (what the pager reads while both are
    # on) and `new` is still the 24h figure over that same intersection.
    combined = _count(price_drop="true", new_hours="24")
    assert combined["total"] == len(both) == 10
    assert combined["new"] == 10

    # Each chip on its own still describes its own predicate over the whole `New (24h)` window:
    # `Price Drops` reads `total` with `?price_drop=true`, and `New (24h)` reads `new` with
    # `?new_hours=24`. Note what the second one returns for `total` — the window's own total, not
    # the chip's number — which is why the chip reads `new` and not `total`.
    assert _count(price_drop="true")["total"] == 20
    new_only = _count(new_hours="24")
    assert new_only["new"] == 10
    assert new_only["total"] == 10  # the filter's own denominator: the rows it serves


def test_page_invariance_holds_over_a_brand_filter_too(temp_db):
    """The count follows the *filters*, not the page — including one it must narrow with."""
    _seed("mercari", 30, brand="yohjiyamamoto")
    _seed("rakuten", 30, age_hours=72)

    every_page = [
        _count(new_hours="24", brand="yohjiyamamoto"),
        _count(new_hours="24", brand="yohjiyamamoto"),
    ]
    assert [b["new"] for b in every_page] == [30, 30]
    # …and the equivalence still holds under that filter.
    assert len(_rows(limit=600, offset=0, new_hours="24", brand="yohjiyamamoto")) == 30