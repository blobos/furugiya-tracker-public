"""The feed search: `?q=` on `/api/listings` **and** on `/api/listings/count` (TASKS.md §T83).

The user report (2026-11-20) is one sentence with two defects in it:

    "When searching, it only searches within the page rather than all the pages, and
     putting it into 1 page."

1. **The search never reached the server.** `src/App.tsx` filtered `dedupedListings`
   client-side — the 600/1,200/2,000 rows of the *current* page (§T23's page sizes). A word
   on page 4 could not be found from page 1, and `/api/listings` had no search parameter at
   all.
2. **"Putting it into 1 page."** The workaround the user described: a search should compress
   the result set to the matches, so the pager reads `Page 1 of N` where N is the number of
   *matches*, not the number of rows in the 40,000-row window.

Both are pinned here, before the code exists:

* `test_search_matches_rows_outside_the_first_page` — the page-1-only defect, stated as the
  user met it: a 30-row window whose page 1 is 5 rows, and a row only the later pages hold.
* `test_the_count_endpoint_is_search_scoped` — the pager denominator. This is what makes
  "1 page" true; §T28's rule (the count must describe the rows the feed serves) with one
  more clause.
* `test_search_composes_with_the_platform_filter` — a search inside a platform view searches
  that platform's rows, and only those.
* `test_an_empty_search_restores_the_full_window` — clearing the term is not a filter, and
  a term that matches nothing must not degrade into "no predicate" (§T40's trailing-space
  lesson).
* `test_clearing_the_search_restores_the_pager_denominator` — acceptance (d) on the count.

**Why `LIKE` and not FTS5.** At the measured scale — the live feed window was **52,223
rows** (the §T59 evidence, measured on a copy of the live table) — a `LIKE '%term%'` over
two columns with the existing ASCII-case folding is enough: no index is used either way (a
leading `%` cannot seek), the predicate rides the *same* connection and the same snapshot
as the row query, and there is no second index to keep in step with every
`upsert_listing()`. FTS5 would add a virtual table, a tokenizer whose default `unicode61`
drops Japanese text unless configured differently, and a rebuild path — for a latency this
scale does not justify. Stated, not assumed.

No HTTP client is installed (no `httpx`), so the route coroutines are called directly —
FastAPI's decorator returns the original function, so this is the code path the server
runs, minus the request parsing (the same shape `test_brand_filter.py` uses).
"""
import asyncio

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


def _seed(item_key: str, title: str, *, platform: str = "mercari",
          brand_name: str = "Yohji Yamamoto", japanese_title: str = "") -> None:
    database.upsert_listing(
        item_key=item_key,
        platform=platform,
        brand_name=brand_name,
        title=title,
        price=1000,
        item_url=f"https://example.test/{item_key}",
        japanese_title=japanese_title,
    )


def _feed(q=None, **kwargs):
    """The whole search-scoped window, unless the caller is deliberately paging it."""
    params = {"limit": 200, "per_platform_limit": 0, **kwargs}
    return asyncio.run(app_module.api_listings(q=q, days="all", user_id=TEST_USER_ID, **params))


def _count(q=None, **kwargs):
    return asyncio.run(app_module.api_listings_count(q=q, days="all", user_id=TEST_USER_ID, **kwargs))


def _keys(rows):
    return {row["item_key"] for row in rows}


# ---------------------------------------------------------------------------
# (a) a term that appears only on a later page is found
# ---------------------------------------------------------------------------

def test_search_matches_rows_outside_the_first_page(temp_db):
    """The reported defect, stated exactly: page 1 cannot see a later page's rows.

    30 rows and a 5-row page size is the real geometry in miniature (40,000 rows, 12
    pages of 600). The needle is an **older** row, so it sits at the bottom of the
    newest-found ordering and page 1 cannot hold it — the parent implementation, which
    filtered only the rows page 1 returned, answered `[]` here.
    """
    _seed("mercari:needle", "Yohji Yamamoto NEEDLE wool trousers")
    for i in range(30):
        _seed(f"mercari:filler-{i}", f"Yohji Yamamoto filler {i}")

    page1 = _feed(limit=5, offset=0, per_platform_limit=0)
    assert _keys(page1) and all("filler" in row["title"] for row in page1)

    # The needle is not on page 1 at all…
    assert "mercari:needle" not in _keys(_feed(limit=5, offset=0, per_platform_limit=0))
    # …but a search finds it, because the search now asks the server about the WINDOW.
    hits = _feed(q="needle")
    assert _keys(hits) == {"mercari:needle"}


def test_search_is_case_insensitive_over_title_and_japanese_title(temp_db):
    """A typed word, not a stored key: `mihara` must find `MIHARA YASUHIRO` (§T40's fold).

    Also pins the two columns searched: `title` **and** `japanese_title`, so a Japanese
    keyword from the placeholder text ("Search unified listings by title, Japanese
    keyword…") actually reaches a row.
    """
    _seed("mercari:a", "MIHARA YASUHIRO wool pants")
    _seed("mercari:b", "Balenciaga hoodie", brand_name="Balenciaga")
    _seed("rakuten:c", "Mihara Yasuhiro shirt", platform="rakuten",
          brand_name="mihara yasuhiro", japanese_title="ミハラヤスヒロ シャツ")

    assert _keys(_feed(q="mihara")) == {"mercari:a", "rakuten:c"}
    assert _keys(_feed(q="MiHaRa")) == {"mercari:a", "rakuten:c"}
    # The Japanese title is searched too — a Japanese term is an exact substring, because
    # SQLite's `LIKE` folds ASCII case only (stated, and pinned here).
    assert _keys(_feed(q="シャツ")) == {"rakuten:c"}


def test_search_does_not_search_brand_name(temp_db):
    """Stated deliberately: the term matches `title` / `japanese_title`, **not** `brand_name`.

    Searching the brand is a filter, not a search — §T40's `?brand=` already answers it,
    with alias and umbrella handling that a substring over `brand_name` would bypass. A
    title search stays a title search, so a row filed under a brand its title no longer
    names cannot be dragged in by the brand label alone.
    """
    _seed("mercari:a", "Wool trousers", brand_name="Yohji Yamamoto")

    assert _feed(q="yohji") == []


# ---------------------------------------------------------------------------
# (b) the pager's denominator is the number of MATCHES
# ---------------------------------------------------------------------------

def test_the_count_endpoint_is_search_scoped(temp_db):
    """"Putting it into 1 page": the denominator is the matches, not the window.

    §T28's contract is that `total` divides the rows the feed serves. With `q=` the rows
    served are the matches, so `total` must be 3 — and `by_platform` is the same search
    applied to every platform, so the pills cannot advertise rows no search can reach.
    This is what turns the UI's `Page 1 of 12` into `Page 1 of 1`.
    """
    for i in range(10):
        _seed(f"mercari:filler-{i}", f"Yohji Yamamoto filler {i}")
    for i in range(3):
        _seed(f"rakuten:needle-{i}", f"Needle trousers {i}", platform="rakuten")
    _seed("mercari:other", "Balenciaga hoodie", brand_name="Balenciaga")

    unfiltered = _count()
    assert unfiltered["total"] == 14
    assert unfiltered["all_total"] == 14

    scoped = _count(q="needle")
    assert scoped["total"] == 3
    assert scoped["by_platform"] == {"rakuten": 3}
    assert scoped["all_total"] == 3

    # The denominator agrees with the rows — the §T28 rule, restated with a search.
    assert scoped["total"] == len(_feed(q="needle"))
    assert len(_feed(q="needle", limit=1, offset=0)) == 1  # and they fit on one page


# ---------------------------------------------------------------------------
# (c) search composes with platform / brand
# ---------------------------------------------------------------------------

def test_search_composes_with_the_platform_filter(temp_db):
    """A search inside a platform view searches THAT platform's rows (§T28's scope rule).

    The same needles exist on both platforms: only the selected platform's rows may come
    back, and the pager denominator must narrow with it.
    """
    _seed("mercari:m1", "Needle jacket")
    _seed("mercari:m2", "Yohji coat")
    _seed("rakuten:r1", "Needle jacket", platform="rakuten")
    _seed("rakuten:r2", "Needle scarf", platform="rakuten")

    mercari = _feed(q="needle", platform="mercari")
    assert _keys(mercari) == {"mercari:m1"}
    assert _count(q="needle", platform="mercari")["total"] == 1

    rakuten = _feed(q="needle", platform="rakuten")
    assert _keys(rakuten) == {"rakuten:r1", "rakuten:r2"}

    # `by_platform` still describes every platform under the same search (§T28), so the
    # pills keep answering "how many matches exist here" while one platform is selected.
    assert _count(q="needle", platform="mercari")["by_platform"] == {"mercari": 1, "rakuten": 2}


def test_search_composes_with_the_brand_filter(temp_db):
    """`q=` and `brand=` are two clauses of one WHERE, not two views (§T40's precedent)."""
    _seed("mercari:m1", "Needle jacket", brand_name="Yohji Yamamoto")
    _seed("mercari:m2", "Needle jacket", brand_name="Comme des Garçons")
    _seed("rakuten:r1", "Needle jacket", platform="rakuten", brand_name="yohji yamamoto")

    assert _keys(_feed(q="needle", brand="Yohji")) == {"mercari:m1", "rakuten:r1"}
    assert _count(q="needle", brand="Yohji")["total"] == 2


# ---------------------------------------------------------------------------
# (d) clearing the search restores the feed — and an empty answer is authoritative
# ---------------------------------------------------------------------------

def test_an_empty_search_restores_the_full_window(temp_db):
    """`q` absent, `''` and whitespace are all "no search", never "match nothing".

    The client clears the box to `''`; a search that degraded to a predicate here would
    leave an empty feed and read as a broken Clear button (acceptance d).
    """
    for i in range(4):
        _seed(f"mercari:{i}", f"Yohji Yamamoto {i}")

    everything = _keys(_feed())
    assert len(everything) == 4
    assert _keys(_feed(q="")) == everything
    assert _keys(_feed(q="   ")) == everything
    assert _count(q="")["total"] == 4
    assert _count(q="   ")["total"] == 4


def test_a_search_that_matches_nothing_is_empty_and_authoritative(temp_db):
    """A successful empty answer is the answer (§T22 / acceptance e).

    The failure this forbids is the one §T40's trailing-space test forbids: a predicate
    silently dropped from the WHERE, returning the whole window and looking like a working
    search. The degenerate spacing cases are trim-safe (`'  needle  '` still finds the
    row — the fold is the server's, §T40); a genuinely absent word must answer `[]` with
    `total: 0`, and the client renders that as no rows rather than falling back.
    """
    _seed("mercari:m1", "Needle jacket")
    _seed("mercari:m2", "Yohji coat")

    assert _keys(_feed(q="  needle  ")) == {"mercari:m1"}
    assert _feed(q="no-such-word-in-any-title") == []
    assert _count(q="no-such-word-in-any-title")["total"] == 0


# ---------------------------------------------------------------------------
# (d again) the denominator comes back when the search is cleared
# ---------------------------------------------------------------------------

def test_clearing_the_search_restores_the_pager_denominator(temp_db):
    """31 rows in 7 pages of 5: `total` 31 → 1 (search) → 31 (cleared). Acceptance (d)."""
    for i in range(30):
        _seed(f"mercari:{i}", f"Yohji Yamamoto filler {i}")
    _seed("mercari:needle", "Yohji Yamamoto NEEDLE trousers")

    full = _count(q=None)
    assert full["total"] == 31
    assert (-(-full["total"] // 5)) == 7  # "Page 1 of 7" — the old denominator

    searched = _count(q="needle")
    assert searched["total"] == 1
    assert (-(-searched["total"] // 5)) == 1  # "Page 1 of 1" — "putting it into 1 page"

    assert _count(q="")["total"] == 31  # clearing restores both the rows and the denominator