"""The **stored** brand spelling: a row's `brand_name` is a catalogue brand (§T48).

Reported symptom (2026-11-11): *"consignment stores aren't showing listings for many
sub-brands despite number shown"*. The number was honest; the label was not. 5,761 of
49,146 rows were filed under a `brand_name` no `brands` row carries:

    kindal       a separator-free slug, a run-together name, a two-word name   (tag slug)
    vector_park  a kana spelling, a house spelling, a category word             (card text)
    bazzstore    a kana spelling, a category word, a storefront label            (store vendor)

The first two are the same brand written differently; the third is not a brand at all
-- one curated row's catalogue *keyword* is a category, and its store search pages with
that word. `resolve_card_brand()` did its job (it decided
*whose* row each was) but it answers with a **matching alias**, and that alias went
straight into the table.

What this module pins, in the order the write path runs:

1. `catalogue_brand_name()` / `brand_name_for_row()` in `scrapers/base.py` -- the one
   place the stored spelling is decided (reusing `brand_aliases()` and
   `find_matching_brand_id()`, not a second normaliser).
2. `gate_consignment_rows()` with a catalogue -- what the three consignment scrapers
   hand over.
3. `worker.canonicalise_stored_brands()` -- the step every platform goes through,
   including Mercari / Rakuten, which stamp the target's brand.
4. The decision for a label that cannot be mapped: **keep the row, file it under
   `Unresolved`**, because the feed counts `brand_name` and filters on it -- dropping
   the row would make the count lie in the other direction, and storing the junk value
   is what the report is about. `database` folds `Unresolved` into the brand filter so
   the group is reachable.

No network and no live DB: the catalogue is the real `MASTER_CATALOG` shape as a list of
dicts, and the filter cases use a per-test SQLite file, like `test_brand_filter.py`.

Run from the repo root: `uv run pytest python_app/tests -q`
"""
from typing import Any, Dict, List

import pytest

import database
import worker
from bookmarks_parser import MASTER_CATALOG
from scrapers.base import (
    UNRESOLVED_BRAND,
    brand_name_for_row,
    catalogue_brand_name,
    gate_consignment_rows,
)

COMME = "Comme des Garçons"


def _catalogue() -> List[Dict[str, Any]]:
    """`database.get_brands()`'s shape, built from the shipped catalogue."""
    return [
        {
            "id": index,
            "name": entry["name"],
            "japanese_name": entry.get("japanese_name") or "",
            "keyword": entry.get("keyword") or "",
            "aliases": entry.get("aliases") or "",
        }
        for index, entry in enumerate(MASTER_CATALOG, start=1)
    ]


CATALOGUE = _catalogue()


def _card_row(card_brand: str, title: str = "COMME des GARCONS HOMME shirt") -> Dict[str, Any]:
    """A vector_park / trefac shaped row: the card's own brand, ungated."""
    return {"item_key": "vector_park:x", "platform": "vector_park",
            "card_brand": card_brand, "title": title, "price": 8800,
            "item_url": "https://vector-park.jp/item/x/",
            "image_url": "", "condition": "Used", "size": "", "is_sold": 0}


# ---------------------------------------------------------------------------
# (a) A lowercase card brand is filed under the catalogue spelling
# ---------------------------------------------------------------------------

def test_a_lowercase_card_brand_is_filed_under_the_catalogue_spelling():
    # kindal's payload carries a separator-free tag slug and its vendor is spelled the
    # same way: the row used to be stored as that slug.
    assert catalogue_brand_name("commedesgarcons", CATALOGUE) == COMME
    # The target's own label resolves too, so a row the card could not name is still
    # filed under the brand the user asked for rather than under a raw store string.
    assert brand_name_for_row({"brand_name": "beautifulpeople"},
                              "beautifulpeople", CATALOGUE) == "Beautiful People"


def test_a_lowercase_card_brand_through_the_consignment_gate_is_the_catalogue_spelling():
    # The whole gate, as trefac / vector_park call it, with the alias the row matched.
    kept, dropped = gate_consignment_rows(
        [_card_row("commedesgarcons")],
        ["commedesgarcons"],
        default_brand="commedesgarcons",
        target_brand=COMME,
        brand_catalogue=CATALOGUE,
    )
    assert dropped == {}
    assert [row["brand_name"] for row in kept] == [COMME]


# ---------------------------------------------------------------------------
# (b) A katakana card brand is filed under the catalogue spelling
# ---------------------------------------------------------------------------

def test_a_katakana_card_brand_is_filed_under_the_catalogue_spelling():
    # vector-park.jp prints the brand in Japanese on the card and in the alias the
    # gate matches with; the catalogue's name for it is Latin.
    assert catalogue_brand_name("コムデギャルソン", CATALOGUE) == COMME
    assert catalogue_brand_name("ヨウジヤマモト", CATALOGUE) == "Yohji Yamamoto"
    kept, _dropped = gate_consignment_rows(
        [_card_row("コムデギャルソン")],
        ["コムデギャルソン"],
        target_brand=COMME,
        brand_catalogue=CATALOGUE,
    )
    assert [row["brand_name"] for row in kept] == [COMME]


# ---------------------------------------------------------------------------
# (c) A non-brand card value is not stored as a brand
# ---------------------------------------------------------------------------

def test_a_non_brand_card_value_is_not_stored_as_a_brand():
    # One curated row's *keyword* in the catalogue is a category, which is why its store
    # search is pages of other houses' belts. The gate below is
    # the leakiest case: no aliases at all, so `resolve_card_brand()` keeps the card
    # text. It must not reach the table as a brand.
    assert catalogue_brand_name("ベルト", CATALOGUE) is None
    kept, dropped = gate_consignment_rows(
        [_card_row("ベルト", "レザーベルト")], [], default_brand="ベルト",
        target_brand="", brand_catalogue=CATALOGUE,
    )
    assert dropped == {}                    # the row is NOT dropped: the count stays honest
    assert [row["brand_name"] for row in kept] == [UNRESOLVED_BRAND]
    # A site's own name is the same class of junk.
    assert catalogue_brand_name("Mercari Search", CATALOGUE) is None
    assert UNRESOLVED_BRAND == "Unresolved"  # a visible group, not ""


# ---------------------------------------------------------------------------
# The target is the last resort, not the first: a card value that names another
# catalogue brand is overruled by the target, because the gate already proved the
# row belongs to it (T13.3: the card decides *membership*, not the spelling).
# ---------------------------------------------------------------------------

def test_the_target_names_a_row_the_card_could_not_name():
    # A Shopify vendor the catalogue cannot resolve on a row that passed the gate: it
    # belongs to the target, so it is filed under it.
    row = {"brand_name": "A Storefront Label", "title": "miharayasuhiro シャツ"}
    assert brand_name_for_row(row, "Mihara Yasuhiro", CATALOGUE) == "Mihara Yasuhiro"
    # No catalogue at all keeps the pre-T48 behaviour (tests and probes only).
    assert brand_name_for_row(row, "Mihara Yasuhiro", None) == "A Storefront Label"


def test_an_ambiguous_value_is_not_guessed():
    # "A guess is only justified when one name fits all the evidence." Turkish "Comme"
    # is a *substring* of "Comme des Garçons HOMME" as well as an alias of Comme des
    # Garçons -- so the alias pass alone would name two brands and must refuse. The
    # own-name pass settles it only because "コムデギャルソン" is exactly the Japanese
    # name of `Comme des Garçons`, and two rows sharing a *name* (not a substring) is a
    # tie that stays unanswered.
    catalogue = CATALOGUE + [{
        "id": 999, "name": "Comme des Garçons HOMME", "japanese_name": "コムデギャルソン オム",
        "keyword": "", "aliases": "",
    }]
    assert catalogue_brand_name("コムデギャルソン", catalogue) == COMME
    assert catalogue_brand_name("コムデ", catalogue) is None      # substring only, two rows
    # A brand whose own name *contains* the value is a strong answer when it is the
    # only one: the kindal/vector-park card text "ヨウジヤマモト" -> Yohji Yamamoto.
    assert catalogue_brand_name("ヨウジヤマモト", CATALOGUE) == "Yohji Yamamoto"


# ---------------------------------------------------------------------------
# The worker step every platform goes through -- Mercari / Rakuten included
# ---------------------------------------------------------------------------

def test_the_worker_files_every_platform_under_the_catalogue_spelling():
    # Mercari stamps the target's label on every row ("Designer Fashion" when the
    # target has none); the consignment stores hand over the card's own text. Both
    # leave this function with a catalogue brand or `Unresolved`, never anything else.
    items = [
        {"item_key": "mercari:1", "platform": "mercari", "brand_name": "commedesgarcons"},
        {"item_key": "mercari:2", "platform": "mercari", "brand_name": "Designer Fashion"},
        {"item_key": "kindal:3", "platform": "kindal", "brand_name": "beautifulpeople"},
    ]
    stored, relabelled = worker.canonicalise_stored_brands(items, COMME, CATALOGUE)
    assert [row["brand_name"] for row in stored] == [COMME, COMME, "Beautiful People"]
    # The log line names what changed and how often; nothing changed silently.
    assert relabelled == {
        "commedesgarcons -> Comme des Garçons": 1,
        "Designer Fashion -> Comme des Garçons": 1,
        "beautifulpeople -> Beautiful People": 1,
    }
    # A row already filed correctly is not reported as a change.
    again, second_pass = worker.canonicalise_stored_brands(stored, COMME, CATALOGUE)
    assert second_pass == {}
    assert again == stored


# ---------------------------------------------------------------------------
# The read side: the "Unresolved" group is reachable, and the count agrees
# ---------------------------------------------------------------------------

@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    """Point the whole database layer at a per-test SQLite file."""
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    return db_file


def _seed(item_key: str, brand_name: str, platform: str = "vector_park") -> None:
    database.upsert_listing(
        item_key=item_key,
        platform=platform,
        brand_name=brand_name,
        title=f"{brand_name} {item_key}",
        price=1000,
        item_url=f"https://example.test/{item_key}",
    )


def test_the_unresolved_group_is_listed_and_counted(temp_db):
    # The whole point of the decision: a row nothing could name is still *shown*.
    # "number shown but no listings" cannot happen to this group, because the filter
    # finds the group and the count counts it.
    _seed("v:1", UNRESOLVED_BRAND)
    _seed("v:2", UNRESOLVED_BRAND)
    _seed("v:3", COMME)

    rows = database.get_recent_listings(limit=50, brand=UNRESOLVED_BRAND)
    assert {row["item_key"] for row in rows} == {"v:1", "v:2"}
    assert database.count_feed_window(brand=UNRESOLVED_BRAND)["all_total"] == 2


def test_a_stored_spelling_still_finds_its_rows_through_the_filter(temp_db):
    # Rows written before §T48 stay where they are (the backfill is a separate card),
    # and the filter still has to find them: 'commedesgarcons' is a *contains* match,
    # so asking for the catalogue brand is what misses them -- which is the report.
    # The fold below is why the 'Unresolved' group and the exact label both resolve.
    _seed("v:1", "commedesgarcons")
    assert database.count_feed_window(brand="commedesgarcons")["all_total"] == 1
    assert database.get_recent_listings(limit=10, brand="commedesgarcons")


def test_the_brand_clause_is_idempotent_for_the_unresolved_label():
    # `_brand_clause()` must not add its exact-match half twice -- the fragment is
    # built once per query, and a duplicated clause would be a parameter-count bug.
    params: List[Any] = []
    clause = database._brand_clause("brand_name", UNRESOLVED_BRAND, params)
    assert clause.count("?") == len(params) == 2
    params = []
    assert database._brand_clause("brand_name", "miharayasuhiro", params).count("?") == 1