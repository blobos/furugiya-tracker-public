"""The feed's **"Sold last" display option**: a server-side ORDER, not a sort key (TASKS.md §T189).

The owner, 2026-12-30, verbatim:

    "is it possible to add a display option move sold listings under the non solds listings? I
    know it's an sorting option, but I'm not talking about adding sorting to the osrting list"

So this is **not** a seventh `?sort=` key. `?sort=` replaces the feed's order with one of a fixed
map (`database._SORT_ORDERS`); `?sold_last=true` is a flag that **composes with** whatever order is
chosen, by leading the `ORDER BY` with one term that ranks a positively-sold row after every other
row. Off, it is a byte-for-byte no-op: the term is `""` and the composed `ORDER BY` is the string
the parent produced.

**Why the server and not the client.** §T93 part 3 and §T124 deleted the last two client-side
comparators: the client holds ONE PAGE of an already-globally-ordered feed, so a client `.sort()`
re-orders the page rather than the feed — *"it seems to sort within in shown listings page and not
overall"* and *"the unseen items are per page only rather than pushed all froward to the 1st pages"*.
Putting sold rows last is the same class of order, so it is the same SQL: over the whole filtered
window, before `LIMIT`/`OFFSET`, so a sold row on page 4 moves below the live rows of page 1.

**Where an unknown `is_sold` lands — the decision.** `listings.is_sold` is `INTEGER DEFAULT 0` and
nullable, and the client keeps `undefined` for a missing/null value (`App.tsx`'s mapper).
`src/utils/soldState.ts`'s `matchesSoldFilter()` is explicit that **unknown is not sold**: under
`'hide'` only a row positively marked sold is dropped ("hiding something we cannot prove is sold
would shrink the feed for no reason"), and `isSoldListing()` is a strict `isSold === true`. So an
unknown row is put in the **unsold** group: the term is
`CASE WHEN is_sold = 1 THEN 1 ELSE 0 END`, which maps `0` AND `NULL` to `0` and only `1` to `1`.
A bare `is_sold ASC` would not do — SQLite sorts NULL **first** under ASC, which would lift the
unknowns above the live rows. That is the defect the `CASE` exists to prevent, and
`test_unknown_is_sold_sorts_with_the_unsold_rows` is the measurement of it.

No network: the route coroutines are called directly, as in `test_feed_sort.py`.
"""
import asyncio
import inspect
from datetime import datetime, timedelta

import pytest

from conftest import TEST_USER_ID, seed_test_users
import app as app_module
import database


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


#: One fixed clock, so `first_seen_at` ordering is a property of the data, not of the run.
_CLOCK = datetime(2026, 12, 30, 12, 0, 0)


def _seed(item_key: str, title: str, *, price: int, platform: str = "mercari",
          brand_name: str = "Yohji Yamamoto", posted_at: str = "",
          age_seconds: int = 0, is_sold: int = 0) -> None:
    """Seed one row with an explicit discovery time and sold flag.

    `age_seconds` moves `first_seen_at` BACK from the clock, so a bigger number is an older row.
    `is_sold` is passed through as stored — `0`, `1`, or `None` (the unknown case).
    """
    database.upsert_listing(
        item_key=item_key,
        platform=platform,
        brand_name=brand_name,
        title=title,
        price=price,
        item_url=f"https://example.test/{item_key.replace(':', '/')}",
        posted_at=posted_at,
        is_sold=is_sold,
    )
    stamp = (_CLOCK - timedelta(seconds=age_seconds)).strftime("%Y-%m-%d %H:%M:%S")
    with database.get_connection() as conn:
        conn.execute(
            "UPDATE listings SET first_seen_at = ?, is_sold = ? WHERE item_key = ?",
            (stamp, is_sold, item_key),
        )


def _feed(**kwargs):
    """`GET /api/listings`, all time, uncapped unless a caller asks for a cap."""
    params = {"limit": 100, "per_platform_limit": 0, "days": "all",
              "user_id": TEST_USER_ID}
    params.update(kwargs)
    return asyncio.run(app_module.api_listings(**params))


def _count(**kwargs):
    params = {"days": "all", "user_id": TEST_USER_ID}
    params.update(kwargs)
    return asyncio.run(app_module.api_listings_count(**params))


def _keys(rows):
    return [row["item_key"] for row in rows]


def _seed_mixed() -> None:
    """Three unsold rows and three sold rows, interleaved in discovery time.

    Newest first (age 0) is a **sold** row, so the default order leads with a sold row and the
    `sold_last=True` order cannot lead with it — that is the visible difference the card is for.
    """
    _seed("mercari:sold-newest", "Sold, newest", price=1000, age_seconds=0, is_sold=1)
    _seed("mercari:live-1", "Live 1", price=2000, age_seconds=10, is_sold=0)
    _seed("mercari:sold-middle", "Sold, middle", price=3000, age_seconds=20, is_sold=1)
    _seed("mercari:live-2", "Live 2", price=4000, age_seconds=30, is_sold=0)
    _seed("mercari:sold-oldest", "Sold, oldest", price=5000, age_seconds=40, is_sold=1)
    _seed("mercari:live-3", "Live 3", price=6000, age_seconds=50, is_sold=0)


# ---------------------------------------------------------------------------
# (a) the no-op proof — off (or absent) is byte-identical to today
# ---------------------------------------------------------------------------


def test_sold_last_off_is_byte_identical_to_the_flag_absent(temp_db):
    """The flag must be a no-op for every caller that does not ask for it.

    Three ways in: omitted, `sold_last=False`, and `?sold_last=false` over the route. All three
    serve the identical sequence, and that sequence is the default §T17/§T23 composition (rank
    first, then recency, then id) with the sold rows still in their discovery-time places.
    """
    _seed_mixed()
    omitted = _keys(_feed())
    explicit_false = _keys(_feed(sold_last="false"))
    direct_false = _keys(asyncio.run(app_module.api_listings(
        limit=100, per_platform_limit=0, days="all", sold_last=False,
        user_id=TEST_USER_ID
    )))
    assert omitted == explicit_false == direct_false
    # …and it is the parent's order, not a re-sort: newest-first with the sold row leading.
    assert omitted == [
        "mercari:sold-newest",
        "mercari:live-1",
        "mercari:sold-middle",
        "mercari:live-2",
        "mercari:sold-oldest",
        "mercari:live-3",
    ]


def test_the_sold_last_term_is_empty_when_off_so_the_order_string_is_unchanged():
    """The no-op stated at the SQL level: `""` when off, one leading term when on."""
    assert database._sold_last_term(False) == ""
    assert database._sold_last_term(None) == ""
    assert database._sold_last_term(True).endswith(", ")
    assert "is_sold = 1" in database._sold_last_term(True)


def test_default_composition_order_string_is_unchanged_by_the_card():
    """The composed `ORDER BY` twice: off == the literal the parent built, on == term + that."""
    off = database._compose_feed_order("_platform_rank ASC, first_seen_at DESC, id DESC", False)
    on = database._compose_feed_order("_platform_rank ASC, first_seen_at DESC, id DESC", True)
    assert off == "_platform_rank ASC, first_seen_at DESC, id DESC"
    assert on == database._sold_last_term(True) + "_platform_rank ASC, first_seen_at DESC, id DESC"


def test_sold_last_is_not_a_sort_key_and_never_reaches_the_sort_map(temp_db):
    """The owner excluded the sort list: no seventh key, no `_SORT_ORDERS` entry."""
    assert "sold-last" not in database.FEED_SORT_KEYS
    assert "sold_last" not in database.FEED_SORT_KEYS
    assert "sold_last" not in database._SORT_ORDERS
    _seed_mixed()
    # A junk `sort` is the default order, never a 500 and never the sold-last order.
    assert _keys(_feed(sort="sold_last")) == _keys(_feed())


# ---------------------------------------------------------------------------
# (b) on: every sold row after every unsold one, over the WHOLE window
# ---------------------------------------------------------------------------


def test_sold_last_puts_every_sold_row_after_every_unsold_row(temp_db):
    """The card's headline: all three sold rows sink below all three live rows."""
    _seed_mixed()
    rows = _feed(sold_last="true")
    assert _keys(rows) == [
        "mercari:live-1",
        "mercari:live-2",
        "mercari:live-3",
        "mercari:sold-newest",
        "mercari:sold-middle",
        "mercari:sold-oldest",
    ]
    sold_positions = [i for i, row in enumerate(rows) if row["is_sold"] == 1]
    unsold_positions = [i for i, row in enumerate(rows) if row["is_sold"] != 1]
    assert sold_positions and unsold_positions
    assert max(unsold_positions) < min(sold_positions)


def test_sold_last_holds_across_a_multi_page_window(temp_db):
    """**The §T93/§T124 point**: the order is the server's over the whole window, not the page's.

    A page size of 2 is used so the six rows span three pages. Walked with `offset`, page 1 and
    page 2 hold live rows only and every sold row is on the LAST page — no page re-sort
    could do that, because the sold row that leads the default feed (`sold-newest`) is on page 1
    by default.
    """
    _seed_mixed()
    assert _keys(_feed(limit=2, offset=0))[0] == "mercari:sold-newest"  # the defect, off
    walked = []
    for offset in (0, 2, 4):
        walked.extend(_keys(_feed(limit=2, offset=offset, sold_last="true")))
    assert walked == [
        "mercari:live-1",
        "mercari:live-2",
        "mercari:live-3",
        "mercari:sold-newest",
        "mercari:sold-middle",
        "mercari:sold-oldest",
    ]
    # Every live row precedes every sold row, page by page: page 1 holds two live rows only.
    assert all(not k.split(":")[1].startswith("sold") for k in walked[:3])
    assert all(k.split(":")[1].startswith("sold") for k in walked[3:])
    assert all(not k.split(":")[1].startswith("sold") for k in walked[:2])


def test_sold_last_composes_with_a_sort_key_instead_of_replacing_it(temp_db):
    """It is a flag, not a seventh key: the chosen `?sort=` still orders inside both groups."""
    _seed("mercari:sold-cheap", "Sold cheap", price=1000, age_seconds=0, is_sold=1)
    _seed("mercari:live-dear", "Live dear", price=9000, age_seconds=10, is_sold=0)
    _seed("mercari:sold-dear", "Sold dear", price=8000, age_seconds=20, is_sold=1)
    _seed("mercari:live-cheap", "Live cheap", price=2000, age_seconds=30, is_sold=0)

    rows = _feed(sort="price-asc", sold_last="true")
    assert _keys(rows) == [
        "mercari:live-cheap",
        "mercari:live-dear",
        "mercari:sold-cheap",
        "mercari:sold-dear",
    ]
    prices = [row["price"] for row in rows]
    assert prices[:2] == sorted(prices[:2]) and prices[2:] == sorted(prices[2:])
    # And without the flag the same sort is purely by price, sold row first.
    assert _keys(_feed(sort="price-asc")) == [
        "mercari:sold-cheap",
        "mercari:live-cheap",
        "mercari:sold-dear",
        "mercari:live-dear",
    ]


def test_sold_last_applies_in_the_single_platform_branch_too(temp_db):
    """Both ranking branches carry the term - the platform view ranks by brand (T23)."""
    _seed("mercari:sold-newest", "Sold, newest", price=1000, age_seconds=0, is_sold=1)
    _seed("mercari:live-1", "Live 1", price=2000, age_seconds=10, is_sold=0,
          brand_name="Mihara Yasuhiro")
    _seed("mercari:live-2", "Live 2", price=3000, age_seconds=20, is_sold=0,
          brand_name="Beautiful People")
    rows = _feed(platform="mercari", sold_last="true")
    assert _keys(rows) == ["mercari:live-1", "mercari:live-2", "mercari:sold-newest"]
    # Off, the platform view still leads with the newest row of a brand - the sold one.
    assert _keys(_feed(platform="mercari"))[0].startswith("mercari:sold")


# ---------------------------------------------------------------------------
# (c) the unknown case - `is_sold IS NULL` lands with the UNSOLD rows
# ---------------------------------------------------------------------------


def test_unknown_is_sold_sorts_with_the_unsold_rows(temp_db):
    """`matchesSoldFilter()`'s rule, applied to the order: unknown is not sold.

    The unknown row is seeded **newest** (age 0), so a bare `is_sold ASC` - SQLite sorts NULL
    FIRST - would put it above every live row. Under the decision it sits in the unsold group,
    in its own recency place there, and every positively-sold row is below it.
    """
    _seed("mercari:live-1", "Live 1", price=2000, age_seconds=0, is_sold=0)
    _seed("mercari:live-2", "Live 2", price=3000, age_seconds=10, is_sold=0)
    _seed("mercari:unknown", "Unknown", price=1000, age_seconds=20, is_sold=None)
    _seed("mercari:sold-1", "Sold 1", price=4000, age_seconds=30, is_sold=1)

    rows = _feed(sold_last="true")
    assert _keys(rows) == [
        "mercari:live-1",
        "mercari:live-2",
        "mercari:unknown",
        "mercari:sold-1",
    ]
    positions = {row["item_key"]: i for i, row in enumerate(rows)}
    # Unknown is NOT lifted above the live rows: it ranks by its own recency inside the unsold
    # group. A bare `is_sold ASC` (NULL first) would have put it at index 0.
    assert positions["mercari:unknown"] == 2
    assert positions["mercari:unknown"] < positions["mercari:sold-1"]


def test_unknown_is_sold_is_stored_as_null_and_still_served(temp_db):
    """The fixture's premise, asserted: a NULL `is_sold` row exists and reaches the client."""
    _seed("mercari:unknown", "Unknown", price=1000, age_seconds=0, is_sold=None)
    with database.get_connection() as conn:
        value = conn.execute(
            "SELECT is_sold FROM listings WHERE item_key = ?", ("mercari:unknown",)
        ).fetchone()["is_sold"]
    assert value is None
    rows = _feed(sold_last="true")
    assert _keys(rows) == ["mercari:unknown"]
    assert rows[0]["is_sold"] is None


# ---------------------------------------------------------------------------
# (d) the count route is order-independent - so it takes no `sold_last`
# ---------------------------------------------------------------------------


def test_the_count_route_takes_no_sold_last_and_counts_the_same_rows(temp_db):
    """A count is order-independent: the flag orders rows, it never adds or removes one."""
    _seed_mixed()
    assert "sold_last" not in inspect.signature(app_module.api_listings_count).parameters
    assert _count()["total"] == 6
    # The rows the flag serves are every row the count counts - the window is the same set.
    assert len(_feed(limit=100, sold_last="true")) == _count()["total"]
    # The count cannot even be asked about the order: the parameter does not exist there.
    with pytest.raises(TypeError):
        _count(sold_last="true")


def test_a_sold_row_is_never_filtered_away_by_the_order(temp_db):
    """The card is an ORDER, not a filter: the row set is identical with the flag on and off."""
    _seed_mixed()
    assert sorted(_keys(_feed(sold_last="true"))) == sorted(_keys(_feed()))
    assert len(_feed(sold_last="true")) == len(_feed())


def test_sold_last_still_composes_with_the_filters(temp_db):
    """`brand=` / `platform=` / `q=` decide WHICH rows; the flag only decides where they sit."""
    _seed("mercari:sold-yohji", "Yohji sold", price=1000, age_seconds=0, is_sold=1,
          brand_name="Yohji Yamamoto")
    _seed("mercari:live-yohji", "Yohji live", price=2000, age_seconds=10, is_sold=0,
          brand_name="Yohji Yamamoto")
    _seed("mercari:live-other", "Other live", price=3000, age_seconds=20, is_sold=0,
          brand_name="Mihara Yasuhiro")
    rows = _feed(brand="Yohji", sold_last="true")
    assert _keys(rows) == ["mercari:live-yohji", "mercari:sold-yohji"]


def test_the_route_accepts_sold_last_as_a_flag_spelling(temp_db):
    """`_parse_flag`'s spellings, and junk is off - never a 500 and never a sort key."""
    _seed_mixed()
    for truthy in ("true", "1", "on", "yes", "TRUE"):
        assert _keys(_feed(sold_last=truthy))[0] == "mercari:live-1", truthy
    for falsy in (None, "", "false", "0", "off", "banana"):
        assert _keys(_feed(sold_last=falsy))[0] == "mercari:sold-newest", falsy
