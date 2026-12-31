"""The **read-time** brand filter: `?brand=` on `/api/listings` (TASKS.md §T40, W4).

The audit that commissioned this module (`docs/release/stabilization-audit.md` §2.2)
measured the gap precisely: **no test passed `brand=` to the API at all**
(`grep -n 'brand=' python_app/tests/test_feed_api.py` → only `brand_name=`). W4 is the
product's core query — "show me Mihara Yasuhiro" — so the write-time relevance gates
(`test_consignment_relevance`, `test_rakuten_relevance`, `test_kindal_relevance`) protect
what *enters* the table while nothing protected what *leaves* it.

Two facts from the live DB shape every assertion below:

- **116 distinct `brand_name` values across 90 case-folded brands.** `Mihara Yasuhiro` and `mihara yasuhiro` are separate stored strings, and the
  largest collision covers 3,047 rows. The filter is `brand_name LIKE '%<brand>%'`, which SQLite compares
  ASCII-case-insensitively, so *both* spellings are one brand to a user — a property
  that was true and untested.
- **`count_feed_window()` must count what the feed serves.** §T28's lesson was that the
  pills and the pager read a different number than the rows; a brand filter is the same
  contract with one more clause, so `total` is pinned against the rows the feed returns
  rather than against a second hand-written `COUNT(*)`.

A trailing space is the interesting degenerate input: `%mihara yasuhiro %` matches nothing,
which is the *safe* failure. A filter that degraded to "no predicate" would return the
whole table, and that is what these tests forbid.

No HTTP client is installed (no `httpx`), so route coroutines are called directly —
FastAPI's decorator returns the original function, so this is the code path the server
runs, minus request parsing.

Run from the repo root: `uv run pytest python_app/tests -q`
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


def _seed(item_key: str, brand_name: str, platform: str = "mercari") -> None:
    database.upsert_listing(
        item_key=item_key,
        platform=platform,
        brand_name=brand_name,
        title=f"{brand_name} {item_key}",
        price=1000,
        item_url=f"https://example.test/{item_key}",
    )


def _feed(brand=None, **kwargs):
    return asyncio.run(
        app_module.api_listings(
            brand=brand, days="all", limit=200, per_platform_limit=0,
            user_id=TEST_USER_ID, **kwargs
        )
    )


def _count(brand=None, **kwargs):
    return asyncio.run(app_module.api_listings_count(brand=brand, days="all", user_id=TEST_USER_ID, **kwargs))


# ---------------------------------------------------------------------------
# The filter itself
# ---------------------------------------------------------------------------

def test_a_brand_filter_returns_only_rows_whose_brand_matches(temp_db):
    """The core query: nothing from another brand may leak into the answer.

    A leak reads to a user as "I filtered for Mihara Yasuhiro and got Balenciaga" — the same
    class of complaint as §T13.3/§T16, which cost a purge run and a 148-row repair.
    """
    _seed("mercari:m1", "mihara yasuhiro")
    _seed("mercari:m2", "mihara yasuhiro")
    _seed("mercari:b1", "Balenciaga")
    _seed("rakuten:r1", "Raf Simons", platform="rakuten")

    rows = _feed(brand="Mihara Yasuhiro")

    assert {row["brand_name"] for row in rows} == {"mihara yasuhiro"}
    assert {row["item_key"] for row in rows} == {"mercari:m1", "mercari:m2"}


def test_brand_filter_matches_case_insensitively(temp_db):
    """`brand=` is a user-typed word, not a stored key: case must not decide the answer."""
    _seed("mercari:m1", "Mihara Yasuhiro")
    _seed("mercari:m2", "mihara yasuhiro")
    _seed("mercari:m3", "MIHARA YASUHIRO")

    assert len(_feed(brand="Mihara Yasuhiro")) == 3
    assert len(_feed(brand="MiHaRa YaSuHiRo")) == 3
    assert len(_feed(brand="MIHARA YASUHIRO")) == 3


def test_brand_filter_is_a_contains_match_not_an_equality(temp_db):
    """`LIKE '%…%'` is deliberate: a line ("Yohji Yamamoto POUR HOMME") is found by a name."""
    _seed("mercari:m1", "Yohji Yamamoto POUR HOMME")
    _seed("mercari:m2", "Yohji Yamamoto")
    _seed("mercari:m3", "Comme des Garçons")

    rows = _feed(brand="Yohji")

    assert {row["item_key"] for row in rows} == {"mercari:m1", "mercari:m2"}


def test_brand_filter_with_a_trailing_space_does_not_match_everything(temp_db):
    """A trailing space matches nothing — it must never degrade into "no predicate".

    `brand_name LIKE '%mihara yasuhiro %'` has no rows to hit, so the safe answer is an
    empty feed. The failure this forbids is the opposite one: a filter silently dropped from
    the WHERE clause, which returns the whole retained window and looks like a working
    search.
    """
    _seed("mercari:m1", "mihara yasuhiro")
    _seed("mercari:m2", "mihara yasuhiro")

    assert _feed(brand="mihara yasuhiro ") == []
    assert _count(brand="mihara yasuhiro ")["total"] == 0

    # The contrast that makes the assertion above meaningful: no filter really is
    # "everything", so an empty answer above can only come from the predicate.
    assert len(_feed(brand=None)) == 2