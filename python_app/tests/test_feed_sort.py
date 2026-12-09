"""The feed's sort: a server-side `?sort=` on `/api/listings` (TASKS.md §T93 part 3).

The user report (2026-11-24):

    "for sorting, it seems to sort within in shown listings page and not overall"

Measured on `main`: it did exactly that. `filteredListings` ran the whole `sortBy` switch
over `dedupedListings` — the 600/1,200/2,000 rows of the **current page** — *after*
`/api/listings` had already chosen them, and `/api/listings` had **no sort parameter at
all** (`grep -c sort python_app/app.py` → 0 on the route). So "Price: Low to High" ordered
the 600 rows in hand; the globally cheapest row could be on page 40 and never appear first.

What this file pins, and why each case exists:

* `test_sorting_by_price_asc_returns_the_globally_cheapest_first` — the reported defect
  stated as a measurement: the cheapest row is seeded on a **later page** (the oldest row of
  the window), so a page-scoped sort can never put it first. The assertion is on the *first
  row of the first page*, and it is the overall minimum of the whole window.
* `test_sort_by_price_desc_returns_the_most_expensive_first` — the mirror, so a comparator
  with the sign flipped cannot pass by accident.
* `test_sort_composes_with_the_platform_and_brand_filters` — the sort is a clause of the
  same query as `platform=` / `brand=` / `q=` (the §T40/§T83 precedent), not a replacement
  for them: inside a platform view the cheapest row overall may belong to the *other*
  platform, and the sort must still return the cheapest of the rows the filters serve.
* `test_brand_roundrobin_still_composes_the_page` — §T23's page composition. It lives in
  `get_recent_listings()` (rank each brand/platform's newest row first), it is **not** an
  `ORDER BY`, and it must keep working untouched by the new sort parameter.
* `test_listed_desc_orders_by_posted_at_with_a_first_seen_fallback` — §T20's rule, now
  applied over the whole window instead of the page. A row with no `posted_at` ranks by
  `first_seen_at`; it is never treated as epoch-old or as brand new.
* `test_an_unknown_sort_falls_back_to_the_default_and_never_errors` — a junk query string is
  the default order, never a 500, and `sort=` cannot smuggle SQL (the value only ever picks
  a constant ORDER BY fragment).
* `test_the_count_endpoint_is_sort_independent` — §T93's constraint: the pager's
  denominator does not depend on the order, so `/api/listings/count` takes no `sort` and its
  numbers are identical whatever the feed is ordered by.
* `test_unseen_first_is_served_and_the_refusal_is_gone` — **inverted by §T124.** §T93 refused
  this key with a 400 because the feed query had no per-row seen flag; §T96 moved the seen set
  onto the server and §T124 joins it, so the route now serves the order. The case asserts rows
  rather than a refusal, and asserts the old constant is gone so the 400 cannot return quietly.

No network: the route coroutines are called directly, as in `test_feed_search.py`.
"""
import asyncio
from datetime import datetime, timedelta

import pytest

import app as app_module
import database


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    """Point the whole database layer at a per-test SQLite file."""
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    return db_file


#: One fixed clock, so `first_seen_at` ordering is a property of the data, not of the run.
_CLOCK = datetime(2026, 11, 24, 12, 0, 0)


def _seed(item_key: str, title: str, *, price: int, platform: str = "mercari",
          brand_name: str = "Yohji Yamamoto", posted_at: str = "",
          age_seconds: int = 0) -> None:
    """Seed one row; `age_seconds` moves its discovery time BACK from the clock.

    A distinct `first_seen_at` per row matters: ties are broken by `id DESC` in the ranking
    branches, and every test here wants the timestamp to decide the order (the row that is
    "newest found" must be newest *because of its stamp*).
    """
    database.upsert_listing(
        item_key=item_key,
        platform=platform,
        brand_name=brand_name,
        title=title,
        price=price,
        item_url=f"https://example.test/{item_key.replace(':', '/')}",
        posted_at=posted_at,
    )
    stamp = (_CLOCK - timedelta(seconds=age_seconds)).strftime("%Y-%m-%d %H:%M:%S")
    with database.get_connection() as conn:
        conn.execute("UPDATE listings SET first_seen_at = ? WHERE item_key = ?", (stamp, item_key))


def _feed(**kwargs):
    """`GET /api/listings`, all time, no per-platform cap unless a caller asks for one."""
    params = {"limit": 100, "per_platform_limit": 0, "days": "all"}
    params.update(kwargs)
    return asyncio.run(app_module.api_listings(**params))


def _count(**kwargs):
    params = {"days": "all"}
    params.update(kwargs)
    return asyncio.run(app_module.api_listings_count(**params))


def _keys(rows):
    return [row["item_key"] for row in rows]


# ---------------------------------------------------------------------------
# (a) price, globally — the cheapest row is on a LATER page
# ---------------------------------------------------------------------------


def test_sorting_by_price_asc_returns_the_globally_cheapest_first(temp_db):
    """The reported defect: the first row must be the OVERALL minimum, not the page's.

    The cheapest row (`mercari:bargain`, ¥1,000) is seeded as the **oldest** row of the
    window, so under the default newest-first order it sits on a later page — page 1 cannot
    hold it, and a sort of that page could never surface it. The server sorts the whole
    window, so ¥1,000 leads.
    """
    # The bargain is recorded FIRST (oldest id) and is the oldest row, so it is last in the
    # recency rank and the newest-first default cannot reach it on page 1.
    _seed("mercari:bargain", "Bargain wool coat", price=1000, age_seconds=100)
    for i in range(40):
        _seed(f"mercari:filler-{i:02d}", f"Filler {i:02d}", price=5000 + i, age_seconds=40 - i)

    # The default order's head is the newest filler; the bargain is pages away…
    page1_default = _feed(limit=10, offset=0)
    assert page1_default[0]["item_key"] == "mercari:filler-39"
    assert "mercari:bargain" not in _keys(page1_default)

    # …and the sort asks the SERVER for the order, so the cheapest row of the window leads.
    page1_asc = _feed(limit=10, offset=0, sort="price-asc")
    assert page1_asc[0]["item_key"] == "mercari:bargain"
    assert page1_asc[0]["price"] == 1000
    assert "mercari:filler-39" not in _keys(page1_asc), "the expensive row the default led with"

    # The first row is the minimum of the whole window, not of the page, and the order holds
    # across every page: the bargain is the last by recency rank and the first by price.
    whole = _feed(limit=1000, offset=0, sort="price-asc")
    assert len(whole) == 41
    assert min(row["price"] for row in whole) == page1_asc[0]["price"]
    assert [row["item_key"] for row in whole][-1] == "mercari:filler-39"
    prices = [row["price"] for row in whole]
    assert prices == sorted(prices), "price-asc must be non-decreasing across the window"


def test_a_sort_is_global_even_across_a_very_loud_platform(temp_db):
    """The reported defect in its worst shape: the cheap row is deep inside a loud platform.

    §T17's per-platform cap is a **selection** rule — it decides which rows exist in the
    window — and left on it would have deleted every row of a loud platform past the cap
    *before* the sort ran. Here the cheapest row in the whole window is row 31 of a 60-row
    Mercari burst, i.e. past the default cap altogether: with the cap applied first it is not
    in the window at all and no page-scoped or rank-scoped sort could ever lead with it. With
    a sort key the cap is lifted, so the order is the whole window's order and that row leads
    page 1 — while the quiet platform is not starved, because the sort interleaves it on the
    key it is ordered by.
    """
    # Mercari: 60 rows, and the LAST one recorded is the cheapest thing in the window.
    for i in range(60):
        _seed(f"mercari:row-{i:02d}", f"Row {i:02d}", price=5000 + i, age_seconds=i + 1)
    _seed("mercari:cheap-late", "Cheapest, recorded last", price=300, age_seconds=1000)
    # Kindal: one row, cheapest-but-one — it must still be on page 1, next to Mercari's.
    _seed("kindal:than", "Second cheapest", price=800, platform="kindal",
          brand_name="Undercover", age_seconds=900)

    page = _feed(limit=10, offset=0, sort="price-asc")
    assert _keys(page)[:2] == ["mercari:cheap-late", "kindal:than"], (
        "the window's two cheapest rows lead, whatever platform they are on"
    )
    assert {row["platform"] for row in page} == {"mercari", "kindal"}, "no platform is starved"

    # The whole window, in order: the sort lifted the cap rather than deleting 30 rows.
    whole = _feed(limit=1000, offset=0, sort="price-asc")
    assert len(whole) == 62
    assert [row["price"] for row in whole] == sorted(row["price"] for row in whole)

    # The default composition is untouched: still rank-first, still capped, still fair.
    default_page = _feed(limit=10, offset=0)
    assert "mercari:cheap-late" not in _keys(default_page)


def test_sort_by_price_desc_returns_the_most_expensive_first(temp_db):
    """The mirror of price-asc, so a sign error cannot pass on one case alone.

    Seeded oldest-and-most-expensive first, so the grail is the last row by every recency
    order and off page 1 in the default composition: only the sort can promote it.
    """
    _seed("mercari:grail", "Grail archive piece", price=250000, age_seconds=100)
    for i in range(30):
        _seed(f"mercari:filler-{i:02d}", f"Filler {i:02d}", price=4000 + i, age_seconds=90 - i)
    _seed("mercari:cheap-tee", "Cheap tee", price=800, age_seconds=0)

    page1_default = _feed(platform="mercari", limit=5, offset=0)
    assert "mercari:grail" not in _keys(page1_default), "the grail is not on page 1 by default"

    page1_desc = _feed(platform="mercari", limit=5, offset=0, sort="price-desc")
    assert page1_desc[0]["item_key"] == "mercari:grail"
    whole = _feed(platform="mercari", limit=1000, offset=0, sort="price-desc")
    assert max(row["price"] for row in whole) == page1_desc[0]["price"]
    prices = [row["price"] for row in whole]
    assert prices == sorted(prices, reverse=True)
    assert prices[-1] == 800, "…and the cheapest row is last, not on the first page"


# ---------------------------------------------------------------------------
# (b) the order is a clause of the same query as the filters (§T40/§T83's precedent)
# ---------------------------------------------------------------------------


def test_sort_composes_with_the_platform_and_brand_filters(temp_db):
    """A sort inside a platform/brand view orders THAT view — it does not widen it.

    The globally cheapest row is a Mercari one; the Rakuten view must not see it, and its own
    cheapest must lead. Removing a filter widens the set and the same sort re-answers — the
    sort never changes which rows qualify, only their order (§T93's "do not change what a
    filter means").
    """
    _seed("mercari:cheapest", "Cheapest overall", price=900, age_seconds=50)
    # The Rakuten rows share one brand, so they share one recency rank: `price-asc` decides
    # their order, and `r-pricey` (recorded first, so the older id and the OLDER row) is
    # rank 1 — which is exactly what the sort has to be able to re-order.
    _seed("rakuten:r-pricey", "Rakuten pricey", price=70000, platform="rakuten",
          brand_name="Mihara Yasuhiro", age_seconds=60)
    _seed("rakuten:r-cheap", "Rakuten cheapest", price=1500, platform="rakuten",
          brand_name="Mihara Yasuhiro", age_seconds=0)
    _seed("mercari:yohji-pricey", "Yohji pricey", price=60000, brand_name="Yohji Yamamoto",
          age_seconds=1)
    _seed("mercari:mihara-mid", "Mihara mid", price=9000, brand_name="Mihara Yasuhiro",
          age_seconds=2)

    # platform=rakuten: only Rakuten rows, and the sort re-orders the rank (r-pricey is rank
    # 1 by recency and still second by price).
    rakuten = _feed(platform="rakuten", sort="price-asc")
    assert _keys(rakuten) == ["rakuten:r-cheap", "rakuten:r-pricey"]
    assert rakuten[0]["price"] == 1500
    assert _keys(_feed(platform="rakuten", sort="price-desc")) == ["rakuten:r-pricey",
                                                                  "rakuten:r-cheap"]

    # The globally cheapest row is a Mercari one and the Rakuten view never sees it — the
    # sort narrows nothing and widens nothing, it re-orders what the filters matched.
    assert "mercari:cheapest" not in _keys(rakuten)
    assert "mercari:cheapest" in _keys(_feed(platform="mercari", sort="price-asc"))

    # brand=Mihara (a contains-match, §T40) on the Mercari platform: the brand filter narrowed
    # the view and the sort ordered it — the row it returns passes both predicates.
    mihara = _feed(brand="Mihara", platform="mercari", sort="price-asc")
    assert _keys(mihara) == ["mercari:mihara-mid"]
    assert all("Mihara" in row["brand_name"] for row in mihara)

    # And the brand filter alone (both platforms) returns exactly the Mihara rows — the sort
    # reorders that set, it does not add to it.
    mihara_both = _feed(brand="Mihara", sort="date-desc")
    assert set(_keys(mihara_both)) == {"rakuten:r-cheap", "rakuten:r-pricey", "mercari:mihara-mid"}
    assert "mercari:cheapest" not in _keys(mihara_both)
    assert "mercari:yohji-pricey" not in _keys(mihara_both)

    # brand + platform together still compose: the Rakuten Mihara rows only.
    both = _feed(brand="Mihara", platform="rakuten", sort="price-asc")
    assert _keys(both) == ["rakuten:r-cheap", "rakuten:r-pricey"]

    # And the filters mean what they meant: every row the sort returns passes them.
    assert all(row["platform"] == "rakuten" for row in rakuten)
    assert all("Mihara" in row["brand_name"] for row in mihara)


def test_sort_composes_with_the_search_too(temp_db):
    """`?q=` (text) and `?sort=` (order) are independent clauses of one query.

    A page-scoped sort would order the matches the page happened to hold; this orders every
    match in the window, and the pager's denominator stays the match count (§T28/§T83).
    """
    _seed("mercari:needle-pricey", "Needle jacket", price=80000, age_seconds=0)
    _seed("mercari:needle-cheap", "Needle scarf", price=1200, age_seconds=90)
    _seed("mercari:other-cheapest", "Cheapest but not a match", price=500, age_seconds=91)
    for i in range(20):
        _seed(f"mercari:filler-{i:02d}", f"Filler {i:02d}", price=3000 + i, age_seconds=i + 1)

    hits = _feed(q="needle", sort="price-asc")
    assert _keys(hits) == ["mercari:needle-cheap", "mercari:needle-pricey"]
    assert _count(q="needle")["total"] == 2


# ---------------------------------------------------------------------------
# (c) brand-roundrobin is page COMPOSITION and must keep working (§T23)
# ---------------------------------------------------------------------------


def test_brand_roundrobin_still_composes_the_page(temp_db):
    """§T23's rule survives the new `sort` parameter: it is the default, and unchanged.

    `first_seen_at` is scan-batch time, so a plain newest-first page of one platform is a page
    of one brand's burst. `get_recent_listings()` ranks rows per brand (platform view) for
    exactly that reason and serves rank 1 of each first. Pinned as the **default** order
    (`sort` absent) and as the explicit `sort=brand-roundrobin`, and pinned to be identical to
    each other — the parameter must not fold the composition into an ORDER BY and quietly
    change who is on page 1.
    """
    # Each brand is one scan burst, recorded oldest-first and one burst after another — the
    # shape that made "one store only shows one brand" true: the last burst's four rows are the newest four
    # rows in the window, so a plain newest-first page of 5 is four Sacai rows plus one other.
    brands = ["Yohji Yamamoto", "Mihara Yasuhiro", "Beautiful People", "Vivienne Westwood MAN", "Mihara Yasuhiro II"]
    for burst, brand in enumerate(brands):
        for i in range(4):
            # Within a burst `-3` is the newest, and later bursts are newer than earlier ones.
            age = (len(brands) - burst) * 10 - i
            _seed(f"mercari:{brand.replace(' ', '-').lower()}-{i}", f"{brand} piece {i}",
                  price=10000 + i, brand_name=brand, age_seconds=age)

    default_page = _feed(platform="mercari", limit=5, offset=0)
    explicit_page = _feed(platform="mercari", limit=5, offset=0, sort="brand-roundrobin")

    # Rank 1 of every brand leads: five rows, five distinct brands.
    assert len({row["brand_name"] for row in default_page}) == 5
    # …and the parameter is a no-op for this mode: same rows, same order.
    assert _keys(default_page) == _keys(explicit_page)

    # A plain newest-first page of the same window is the loudest brand's burst (the defect
    # §T23 fixed) — one brand plus the next one's freshest row — which is what makes the
    # assertion above meaningful rather than vacuously true.
    plain = _feed(platform="mercari", limit=5, offset=0, sort="date-desc")
    assert len({row["brand_name"] for row in plain}) == 2, _keys(plain)
    assert len({row["brand_name"] for row in default_page}) > len(
        {row["brand_name"] for row in plain}
    ), "the round-robin spreads more brands over the same 5 rows"

    # Walking the whole window under the default serves every row exactly once (§T17).
    walked = []
    offset = 0
    while True:
        page = _feed(platform="mercari", limit=7, offset=offset)
        if not page:
            break
        walked.extend(_keys(page))
        offset += 7
    expected = [f"mercari:{b.replace(' ', '-').lower()}-{i}" for b in brands for i in range(4)]
    assert sorted(walked) == sorted(expected)
    assert len(walked) == len(set(walked)), "no row may appear on two pages"


def test_the_mixed_feed_default_is_still_per_platform_fairness(temp_db):
    """No `sort` = the pre-§T93 mixed feed: platform rank first (§T17).

    One Rakuten row is the oldest thing in the window; the mixed default still leads with each
    platform's newest, and `date-desc` (a plain global order) does not — the two are different
    answers, and the default keeps the fair one.
    """
    _seed("rakuten:lonely", "Lonely Rakuten row", price=10000, platform="rakuten",
          brand_name="Undercover", age_seconds=999)
    for i in range(3):
        _seed(f"mercari:m{i}", f"Mercari row {i}", price=1000 + i, age_seconds=i)

    default_page = _feed(limit=4, offset=0)
    assert "rakuten:lonely" in _keys(default_page), "the quiet platform must not be starved"

    global_desc = _feed(limit=3, offset=0, sort="date-desc")
    assert "rakuten:lonely" not in _keys(global_desc)
    assert _keys(global_desc) == ["mercari:m0", "mercari:m1", "mercari:m2"]


# ---------------------------------------------------------------------------
# (d) listed-desc — §T20, now over the whole window
# ---------------------------------------------------------------------------


def test_listed_desc_orders_by_posted_at_with_a_first_seen_fallback(temp_db):
    """`posted_at` decides; a blank one ranks by `first_seen_at`, never as ancient or new.

    Two dated rows and one undated:

    * `posted-new` (2026-11-23JST — the **slashed** shape the Mercari 出品日 reader writes,
      which `julianday()` alone answers NULL for) is the oldest-discovered row, so only a real
      `posted_at` order puts it first;
    * `posted-old` (2024-01-02 — a Mercari item page's `created` value, stored as an ISO
      timestamp with a zone) is the newest-discovered row;
    * `undated` is neither: its key is its own `first_seen_at` (§T20's fallback), so it ranks
      between them — never pinned to the head or the tail as "ancient" or "brand new".

    `date-desc` is the other question (discovery time only) and answers differently.
    """
    _seed("mercari:posted-new", "Listed recently", price=6000,
          posted_at="2026/11/23 12:00:00", age_seconds=900)
    _seed("mercari:undated", "Undated row", price=5000, age_seconds=50)
    # Pin its discovery time BETWEEN the two posted dates (2025-06-01), which is what makes
    # the fallback key observable: without it the key would be "now", newer than both.
    with database.get_connection() as conn:
        conn.execute("UPDATE listings SET first_seen_at = ? WHERE item_key = ?",
                     ("2025-06-01 12:00:00", "mercari:undated"))
    _seed("mercari:posted-old", "Listed long ago", price=7000,
          posted_at="2024-01-02T09:00:00+09:00", age_seconds=1)

    assert _keys(_feed(platform="mercari", sort="listed-desc")) == [
        "mercari:posted-new",
        "mercari:undated",
        "mercari:posted-old",
    ]

    # `date-desc` is the other question: discovery time only, and it disagrees — the newest-
    # found row is the one whose listing date is oldest.
    assert _keys(_feed(platform="mercari", sort="date-desc")) == [
        "mercari:posted-old",
        "mercari:posted-new",
        "mercari:undated",
    ]

    # The fallback is not a fabricated date: move the undated row's discovery time (a re-seed
    # keeps `first_seen_at`, so it is pinned) and it moves with it, while the two dated rows
    # keep their posted-date order.
    with database.get_connection() as conn:
        conn.execute("UPDATE listings SET first_seen_at = ? WHERE item_key = ?",
                     ("2023-01-01 12:00:00", "mercari:undated"))
    assert _keys(_feed(platform="mercari", sort="listed-desc")) == [
        "mercari:posted-new",
        "mercari:posted-old",
        "mercari:undated",
    ]


def test_date_desc_is_a_global_newest_found_order(temp_db):
    """`date-desc` = `first_seen_at DESC` over the whole window, ties broken by id DESC."""
    for i in range(30):
        _seed(f"mercari:row-{i:02d}", f"Row {i:02d}", price=1000 + i, age_seconds=i)

    rows = _feed(sort="date-desc")
    stamps = [row["first_seen_at"] for row in rows]
    assert stamps == sorted(stamps, reverse=True)
    assert _keys(rows)[0] == "mercari:row-00"
    # The last row of a 30-row window, not of the first page.
    tail = _feed(sort="date-desc", limit=10, offset=20)
    assert _keys(tail)[-1] == "mercari:row-29"


# ---------------------------------------------------------------------------
# (e) a junk / impossible sort never breaks the feed
# ---------------------------------------------------------------------------


def test_an_unknown_sort_falls_back_to_the_default_and_never_errors(temp_db):
    """`sort` only ever selects a constant ORDER BY fragment, and junk = the default.

    The value is compared against a fixed map — it is never interpolated into SQL — so
    `sort=price-asc; DROP TABLE listings` is an unknown key like any other: the default order,
    and the table is still there.
    """
    for i in range(5):
        _seed(f"mercari:row-{i}", f"Row {i}", price=1000 + i, age_seconds=i)

    default = _keys(_feed())
    for junk in ["", "bogus", "price-asc; DROP TABLE listings", "price asc", "1"]:
        assert _keys(_feed(sort=junk)) == default, f"sort={junk!r} must be the default order"
    assert _count()["total"] == 5, "the table is still there and still counted"
    assert _keys(_feed(sort="price-asc")) == [f"mercari:row-{i}" for i in range(5)]


def test_the_count_endpoint_is_sort_independent(temp_db):
    """§T93: `/api/listings/count` takes **no** `sort`, because the total is the same number.

    The pager's denominator answers "how many rows do these filters match" — an order does not
    change that number, so giving the count endpoint a sort parameter would be a second place
    for the two to disagree. Pinned on the route's signature and on the rows served.
    """
    import inspect

    assert "sort" not in inspect.signature(app_module.api_listings_count).parameters

    _seed("mercari:a", "A", price=100, age_seconds=3)
    _seed("rakuten:b", "B", price=200, platform="rakuten", brand_name="Undercover", age_seconds=2)
    _seed("kindal:c", "C", price=300, platform="kindal", brand_name="Beautiful People", age_seconds=1)

    counts = _count()
    assert counts["total"] == 3
    for order in [None, "date-desc", "price-asc", "price-desc", "listed-desc"]:
        assert len(_feed(sort=order)) == counts["total"], f"sort={order!r} changed the total"


def test_unseen_first_is_served_and_the_refusal_is_gone(temp_db):
    """**INVERTED by §T124.** This case used to assert a 400; it now asserts rows.

    §T93 refused `sort=unseen-first` with a 400 saying the feed query has no per-row seen flag
    to order by. That was true then and is false now: §T96 moved the seen set onto the server
    (`viewed_items`, keyed by `item_key`) and §T124 joins it (`database._viewed_projection()`),
    so the order is answerable. The assertion is inverted rather than deleted — the *behaviour*
    it guards (does the route honour this key or pretend to?) still matters, and deleting it
    would let the 400 come back unnoticed.

    §T124's own suite (`tests/test_feed_unseen_sort.py`) carries the full version: the report
    itself, the stable `OFFSET` walk, the §T28 count agreement and the brand-composed window.
    """
    _seed("mercari:a", "A", price=100)
    _seed("mercari:b", "B", price=200, age_seconds=1)
    database.mark_item_viewed("mercari:b")

    served = _feed(sort="unseen-first")
    assert isinstance(served, list), f"sort=unseen-first was refused: {served!r}"
    assert _keys(served) == ["mercari:a", "mercari:b"], "unseen first, seen last"
    # The constant that carried the refusal is gone, so nothing can re-raise it by accident.
    assert not hasattr(database, "FEED_SORT_CLIENT_ONLY")

    # Every other UI order is answered — and `unseen-first` is now one of them.
    for order in ["date-desc", "price-asc", "price-desc", "listed-desc", "unseen-first",
                  "brand-roundrobin"]:
        assert _feed(sort=order), f"sort={order!r} must be served"