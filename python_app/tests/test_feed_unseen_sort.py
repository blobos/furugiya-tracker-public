"""`sort=unseen-first` is a SERVER order over the whole filtered window (TASKS.md §T124).

The user report (2026-12-03), verbatim:

    "also, a bug reappeared, the unseen items are per page only rather than pushed all
     froward to the 1st pages"

It was not a regression — it was §T93's deliberate fallback, still in place after §T96 removed
the reason for it. §T93 shipped `unseen-first` as a **client** comparator because the seen set
was browser-local (`localStorage['fi_seen_items']`); §T96 then moved that set onto the server
(`viewed_items`, keyed by `item_key`) — which made the order answerable — and nobody came back
to delete the fallback. So `src/App.tsx` re-ordered the page it held, page 1 showed *the unseen
rows of page 1*, and unseen rows on page 2 never moved. That is exactly the report.

What this file pins, and why each case exists:

* `test_the_reported_defect_unseen_rows_from_page_two_reach_page_one` — **the card.** A window
  of 30 rows whose five newest are seen, a page of 10: the unseen rows the default order leaves
  on page 2 (and page 3) must lead page 1. The same test computes the **deleted client
  comparator's** answer and asserts the two differ, so "it is a page re-order after all" cannot
  pass by accident.
* `test_unseen_first_pushes_the_oldest_seen_row_to_the_back_too` — the mirror: a seen row never
  jumps forward, and the seen group is still ordered newest-first inside itself.
* `test_paging_under_unseen_first_serves_every_row_exactly_once` — the `id DESC` tiebreak:
  walking pages 1..N yields each row once, no repeats and no omissions (§T17/§T93).
* `test_the_count_agrees_with_the_rows_unseen_first_serves` — §T28. The order changes no
  predicate, so `/api/listings/count` needs **no** join; the case proves it numerically (and
  that a seen row is still served, just later — never filtered away).
* `test_a_brand_and_unseen_window_does_not_let_a_seen_row_lead` — the order is a clause of the
  SAME query as `?brand=` (§T40's precedent), so a seen row of the brand cannot lead it.
* `test_unseen_first_is_served_instead_of_refused` — the 400 is gone; an unknown key is still
  the default order and still cannot reach the SQL; and the client-only constant is gone from
  the module, so no reader can find a second, private answer.

No network: the route coroutines are called directly, as in `test_feed_sort.py`.
"""
import asyncio
from datetime import datetime, timedelta

import pytest

import app as app_module
from conftest import TEST_USER_ID, seed_test_users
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
_CLOCK = datetime(2026, 12, 3, 12, 0, 0)


def _seed(item_key: str, title: str, *, price: int, platform: str = "mercari",
          brand_name: str = "Yohji Yamamoto", age_seconds: int = 0) -> None:
    """Seed one row; `age_seconds` moves its discovery time BACK from the clock.

    A distinct `first_seen_at` per row matters: `id DESC` only breaks ties, and every case here
    wants the timestamp to decide the order (the row that is "newest found" must be newest
    *because of its stamp*).
    """
    database.upsert_listing(
        item_key=item_key,
        platform=platform,
        brand_name=brand_name,
        title=title,
        price=price,
        item_url=f"https://example.test/{item_key.replace(':', '/')}",
        posted_at="",
    )
    stamp = (_CLOCK - timedelta(seconds=age_seconds)).strftime("%Y-%m-%d %H:%M:%S")
    with database.get_connection() as conn:
        conn.execute("UPDATE listings SET first_seen_at = ? WHERE item_key = ?", (stamp, item_key))


def _feed(**kwargs):
    """`GET /api/listings`, all time, no per-platform cap unless a caller asks for one."""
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


def _page_rows(limit: int, offset: int, **kwargs):
    """The feed as row dicts, or `[]` for a refused request.

    A refusal is caught here rather than blowing up with `TypeError`, so a red test says
    "the route refused this sort" instead of "the answer was not a list".
    """
    answered = _feed(limit=limit, offset=offset, **kwargs)
    return answered if isinstance(answered, list) else []


def _walk(limit: int, **kwargs):
    """Pages 1..N of the same query, flattened — the `OFFSET` walk the pager performs."""
    walked = []
    offset = 0
    while True:
        page = _page_rows(limit=limit, offset=offset, **kwargs)
        if not page:
            return walked
        walked.extend(_keys(page))
        offset += limit


def _client_side_unseen_first(rows, seen):
    """**The comparator §T124 deleted**, kept as the contrast it now is.

    This is `src/App.tsx:2223-2229` transcribed (unseen first, then `firstSeenAt` desc). It
    re-orders only the rows it is given, which is the defect: called on page 1 it can never
    promote a row page 1 does not hold. Used here to prove the server's answer is not that.
    """
    def rank(row):
        unseen = 1 if row["item_key"] in seen else 0  # unseen (0) leads, as App.tsx ordered
        # `firstSeenAt` descending, without a second dependency: invert the string's code points.
        return (unseen, "".join(chr(0x10FFFF - ord(c)) for c in row["first_seen_at"]))

    return [row["item_key"] for row in sorted(rows, key=rank)]


# ---------------------------------------------------------------------------
# (a) the report itself
# ---------------------------------------------------------------------------


def test_the_reported_defect_unseen_rows_from_page_two_reach_page_one(temp_db):
    """**This is the card.** Unseen rows on later pages must be pushed to page 1.

    30 rows, a page of 10. The **five newest are seen** (`row-29` … `row-25`), so the default
    newest-first order fills half of page 1 with rows the user has already read, and the unseen
    rows (`row-24` back to `row-00`) start on page 2. Under `sort=unseen-first` the whole
    filtered window is ordered before `LIMIT`/`OFFSET`, so page 1 is the ten newest **unseen**
    rows (`row-24` … `row-15`) — three of which the default order leaves on page 2 and page 3.

    The deleted client comparator is computed on the same page-1 rows and asserted **different**:
    it answers `row-24 … row-20, row-29 … row-25`, i.e. it keeps the seen rows on page 1 and can
    never reach `row-19`. That difference is the report, stated as a measurement.
    """
    for i in range(30):
        _seed(f"mercari:row-{i:02d}", f"Row {i:02d}", price=1000 + i, age_seconds=30 - i)
    seen = {f"mercari:row-{i}" for i in range(25, 30)}
    for key in sorted(seen):
        database.mark_item_viewed(key, TEST_USER_ID)

    # The default order: the newest ten, five of them already read.
    default_page1 = _keys(_page_rows(limit=10, offset=0))
    assert default_page1 == [f"mercari:row-{i:02d}" for i in range(29, 19, -1)]
    assert len(seen & set(default_page1)) == 5, "half of page 1 is rows the user has read"

    # …and the unseen rows are on page 2 and beyond, which is what the user saw.
    assert _keys(_page_rows(limit=10, offset=10)) == [
        f"mercari:row-{i:02d}" for i in range(19, 9, -1)
    ]

    # THE FIX: the server orders the whole window, so page 1 is the ten newest unseen rows.
    unseen_page1 = _page_rows(limit=10, offset=0, sort="unseen-first")
    assert _keys(unseen_page1) == [f"mercari:row-{i:02d}" for i in range(24, 14, -1)], (
        "page 1 must hold the window's ten newest UNSEEN rows, not the unseen rows of page 1"
    )
    assert not (set(_keys(unseen_page1)) & seen), "no seen row may lead the unseen-first feed"
    # Rows the default order left on page 2/3 are on page 1 now — the report, measured.
    for key in ("mercari:row-19", "mercari:row-15"):
        assert key in _keys(unseen_page1), f"{key} was pages away and must now be on page 1"

    # The contrast: the comparator §T124 deleted answers a DIFFERENT first page. If it ever
    # matched, the "fix" would be a page re-order wearing a server sort's name.
    default_rows = _feed(limit=10, offset=0)
    client_answer = _client_side_unseen_first(default_rows, seen)
    assert client_answer != _keys(unseen_page1)
    assert "mercari:row-19" not in client_answer, (
        "the client comparator cannot reach a row its page does not hold — that is the defect"
    )
    assert client_answer[:5] == [f"mercari:row-{i:02d}" for i in range(24, 19, -1)]


def test_unseen_first_pushes_the_oldest_seen_row_to_the_back_too(temp_db):
    """A seen row never jumps forward, and an unseen row never jumps back.

    The mirror of the case above: the **oldest** row is seen (`row-00`), so under
    `unseen-first` it must be the very last row of the window, and every row before it is
    unseen or a newer seen row. A comparator that only pushed unseen rows up (with no stable
    tail) would leave it wherever `first_seen_at` put it.
    """
    for i in range(12):
        _seed(f"mercari:row-{i:02d}", f"Row {i:02d}", price=1000 + i, age_seconds=12 - i)
    database.mark_item_viewed("mercari:row-00", TEST_USER_ID)
    database.mark_item_viewed("mercari:row-11", TEST_USER_ID)

    walked = _walk(limit=5, sort="unseen-first")
    assert walked[:10] == [f"mercari:row-{i:02d}" for i in range(10, 0, -1)]
    assert walked[-2:] == ["mercari:row-11", "mercari:row-00"], (
        "seen rows sink below every unseen row, newest first inside the seen group"
    )


# ---------------------------------------------------------------------------
# (b) paging is total and stable
# ---------------------------------------------------------------------------


def test_paging_under_unseen_first_serves_every_row_exactly_once(temp_db):
    """`id DESC` makes the order total, so an `OFFSET` walk repeats nothing and skips nothing.

    Every row shares one brand and one price, so only the seen flag and the tiebreak separate
    them — because a partial order is exactly what makes `OFFSET` repeat or drop rows. The walk
    is captured per page, and the row-key list is printed so the card can paste it as evidence.
    """
    for i in range(24):
        platform = "mercari" if i % 2 == 0 else "kindal"
        _seed(f"{platform}:row-{i:02d}", f"Row {i:02d}", price=2000,
              platform=platform, brand_name="Mihara Yasuhiro", age_seconds=24 - i)
    # Two seen pairs, so the seen group's own ties are exercised as well.
    for key in ("mercari:row-00", "kindal:row-01", "mercari:row-10", "kindal:row-11"):
        database.mark_item_viewed(key, TEST_USER_ID)

    pages = []
    offset = 0
    while True:
        page = _keys(_page_rows(limit=7, offset=offset, sort="unseen-first"))
        if not page:
            break
        pages.append(page)
        offset += 7

    walked = [key for page in pages for key in page]
    assert len(walked) == 24
    assert len(set(walked)) == 24, f"a row appeared on two pages: {walked}"
    expected = {f"{'mercari' if i % 2 == 0 else 'kindal'}:row-{i:02d}" for i in range(24)}
    assert set(walked) == expected, "no row may be omitted by the walk"
    # The seen rows are the last four served, whatever page they land on.
    assert set(walked[20:]) == {"mercari:row-00", "kindal:row-01", "mercari:row-10",
                               "kindal:row-11"}
    assert [len(page) for page in pages] == [7, 7, 7, 3]
    print("unseen-first walk (limit=7):", pages)


# ---------------------------------------------------------------------------
# (c) the count agrees (§T28)
# ---------------------------------------------------------------------------


def test_the_count_agrees_with_the_rows_unseen_first_serves(temp_db):
    """§T28: the pager's denominator must describe the rows the feed actually serves.

    `unseen-first` is an **ORDER BY**, not a predicate: it never changes which rows qualify, so
    `/api/listings/count` needs no `viewed_items` join and takes no `sort` (a second parameter
    there would be one more place to disagree). Proven numerically rather than asserted: the
    total equals the number of rows the order serves, seen rows included — a seen row is ranked
    later, never filtered away.
    """
    import inspect

    assert "sort" not in inspect.signature(app_module.api_listings_count).parameters

    for i in range(18):
        _seed(f"mercari:row-{i:02d}", f"Row {i:02d}", price=1000 + i, age_seconds=18 - i)
    seen = {f"mercari:row-{i:02d}" for i in range(0, 18, 3)}  # six seen rows, spread out
    for key in seen:
        database.mark_item_viewed(key, TEST_USER_ID)

    totals = _count()
    assert totals["total"] == 18
    walked = _walk(limit=5, sort="unseen-first")
    assert len(walked) == totals["total"], f"the count and the walk disagree: {len(walked)}"
    # Nothing is filtered: all six seen rows are served, they are just at the back.
    assert set(walked[-6:]) == seen
    # …and the count is the same number under every order (the §T93 rule this card keeps).
    for order in [None, "date-desc", "price-asc", "unseen-first"]:
        assert len(_page_rows(limit=100, offset=0, sort=order)) == totals["total"]
        assert _count()["total"] == totals["total"], f"sort={order!r} changed the total"


# ---------------------------------------------------------------------------
# (d) the order composes with the filters
# ---------------------------------------------------------------------------


def test_a_brand_and_unseen_window_does_not_let_a_seen_row_lead(temp_db):
    """`?brand=` and `?sort=` are clauses of one query, so the seen rule holds *inside* a brand.

    Both brands have seen and unseen rows, and the seen row of each is the brand's **newest** —
    so a sort that ran over a widened window (or a client re-order of one) would let a seen row
    lead. It must not: the window is the brand's rows, ordered unseen-first.
    """
    for i in range(6):
        _seed(f"mercari:mihara-{i}", f"Mihara {i}", price=5000 + i,
              brand_name="Mihara Yasuhiro", age_seconds=20 - i)
    for i in range(6):
        _seed(f"mercari:undercover-{i}", f"Undercover {i}", price=9000 + i,
              brand_name="Undercover", age_seconds=10 - i)
    # The newest row of each brand is seen — the two rows a page-scoped order would lead with.
    database.mark_item_viewed("mercari:mihara-5", TEST_USER_ID)
    database.mark_item_viewed("mercari:undercover-5", TEST_USER_ID)

    mihara = _page_rows(limit=10, offset=0, brand="Mihara", sort="unseen-first")
    assert _keys(mihara)[0] == "mercari:mihara-4", _keys(mihara)
    assert _keys(mihara)[-1] == "mercari:mihara-5", "the seen row is last, and still served"
    assert "mercari:mihara-5" not in _keys(mihara)[:-1], "it cannot lead its brand"
    assert all("Mihara" in row["brand_name"] for row in mihara), "the brand filter still holds"

    # The brand filter is not widened by the sort: the other brand's rows never appear.
    assert "mercari:undercover-5" not in _keys(mihara)
    assert _count(brand="Mihara")["total"] == 6


# ---------------------------------------------------------------------------
# (e) the 400 is gone, and nothing else got looser
# ---------------------------------------------------------------------------


def test_the_row_carries_its_viewed_flag_on_the_wire(temp_db):
    """The per-row flag travels with the row (chosen over re-reading `/api/items/viewed`).

    Two ways to tell the client which rows are seen once the *order* is the server's: carry the
    flag, or re-read the whole seen set per page. Carrying it wins because it is **free** — the
    `unseen-first` query already computes it to order by — and because it **cannot drift**: the
    flag and the order come out of one query and one snapshot, whereas a second request answers
    the seen set as of *after* the rows were chosen. The trade-off is that `SELECT` now returns
    one more key, and `_viewed_rank` is never served — the public spelling is `viewed`, boolean.

    The flag also cannot leak into a feed that did not ask for it: every other order leaves the
    join out, so `viewed` is **absent** there — which a caller must read as "unknown", never as
    "unseen". That absence is asserted, because adding the join to every order would silently
    change the shape of every response.
    """
    _seed("mercari:a", "A", price=100)
    _seed("mercari:b", "B", price=200, age_seconds=1)
    database.mark_item_viewed("mercari:b", TEST_USER_ID)

    rows = {row["item_key"]: row for row in _page_rows(limit=10, offset=0, sort="unseen-first")}
    assert rows["mercari:a"]["viewed"] is False, "an unseen row says so"
    assert rows["mercari:b"]["viewed"] is True, "a seen row says so"
    assert "_viewed_rank" not in rows["mercari:a"], "the internal ORDER BY key is not served"
    assert not any(key.startswith("_") for key in rows["mercari:a"]), "no ranking column leaks"

    # Every other order is unchanged: no join, no extra key — "absent" means "unknown".
    for order in [None, "date-desc", "price-asc", "price-desc", "listed-desc",
                  "brand-roundrobin"]:
        other = _page_rows(limit=10, offset=0, sort=order)
        assert other, f"sort={order!r} must serve rows"
        assert all("viewed" not in row for row in other), (
            f"sort={order!r} must not carry the flag: its SQL has no viewed_items join"
        )


def test_unseen_first_is_served_instead_of_refused(temp_db):
    """`sort=unseen-first` is a 200 with rows; the old refusal and its constant are gone.

    §T93 refused this key with a 400 saying the feed query has no per-row flag to order by.
    §T124 gives it the flag (`LEFT JOIN viewed_items`), so the refusal has no reason left to
    exist — and a **constant that says otherwise** would be the next reader's trap, so
    `database.FEED_SORT_CLIENT_ONLY` is deleted rather than emptied.

    The other half is the §T93 rule that must not loosen: an unknown key is still the default
    order, never a 500, and `sort=` still cannot reach the SQL (the value only ever picks a
    constant ORDER BY fragment from a fixed map).
    """
    _seed("mercari:a", "A", price=100)
    _seed("mercari:b", "B", price=200, age_seconds=1)
    database.mark_item_viewed("mercari:b", TEST_USER_ID)

    served = _feed(sort="unseen-first")
    assert isinstance(served, list), f"sort=unseen-first was refused: {served!r}"
    assert _keys(served) == ["mercari:a", "mercari:b"], "unseen first, seen last"

    # The refusal's reason, and the constant that carried it, are gone from the module.
    assert not hasattr(database, "FEED_SORT_CLIENT_ONLY"), "a client-only sort key still exists"
    assert "unseen-first" in database.FEED_SORT_KEYS
    assert database.normalise_feed_sort("unseen-first") == "unseen-first"
    assert database.normalise_feed_sort("UNSEEN-FIRST ") == "unseen-first", "spelling still folded"

    # An unknown key is the default order (and the tables are still there).
    default = _keys(_feed())
    for junk in ["", "bogus", "unseen-first; DROP TABLE viewed_items", "unseen", "1"]:
        assert _keys(_feed(sort=junk)) == default, f"sort={junk!r} must be the default order"
    assert _count()["total"] == 2