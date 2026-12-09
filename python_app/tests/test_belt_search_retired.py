"""A brand's store search must never be a product *category* (§T72).

Reported as three cards that each blamed something else: the paused `5fd68` said the rows filed
under `brand_name = 'ベルト'` were a scraper parsing bug. They were not. The cause was **one
catalogue row**: one `MASTER_CATALOG` entry carried `keyword: "ベルト"` ("belt")
-- a category -- and that field builds every store search for the brand, so all eight of its
targets paged other brands' belts and 235 stored rows came to be filed under `ベルト`.

What this module pins, one test per claim:

1. **Seeding from the catalogue produces no target whose search term is a category word** --
   on the real `MASTER_CATALOG` (every active brand, every consignment store) and on the
   hand-curated `DEFAULT_MERCARI_URLS`, which carried its own `keyword=ベルト` row.
2. **The category word is refused at the guard**, so a future row that reintroduces it is a
   loud skip rather than a silent leak.
3. **The catalogue row searches the brand**, keeps its Mercari brand id and category filter,
   and its notes do not present the category as the search term.
4. **`tools/retire_belt_search_targets.py` fixes a DB that already holds the bad rows** --
   the brand row, an inactive (not deleted) belt target, the brand's replacement target, and
   **not one stored listing**.

No network: the URL builders are pure. The database tests use a throwaway SQLite file, exactly
as `test_consignment_targets.py` does.
"""
import sys
from pathlib import Path

import pytest

import bookmarks_parser
import database
from bookmarks_parser import (
    DEFAULT_MERCARI_URLS,
    MASTER_CATALOG,
    search_term_for_brand,
)

# §T72 adds the category-word tripwire. Imported defensively so this module *collects* on a
# tree that predates it: the red proof below then reports each test failing for its own
# reason, instead of the whole file dying at import and proving only "the name is new".
try:
    CATEGORY_SEARCH_TERMS = bookmarks_parser.CATEGORY_SEARCH_TERMS
    is_category_search_term = bookmarks_parser.is_category_search_term
except AttributeError:  # pragma: no cover - only on a pre-§T72 tree
    CATEGORY_SEARCH_TERMS = frozenset()
    is_category_search_term = lambda term: False  # noqa: E731

# `python_app/tests/` is not a package, so import the tool by path.
TOOLS_DIR = Path(__file__).resolve().parents[1] / "tools"
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import retire_belt_search_targets as retire  # noqa: E402

BELT = "ベルト"
BELT_ENCODED = "%E3%83%99%E3%83%AB%E3%83%88"
HENDER = "Beautiful People"


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    """Point the whole database layer at a per-test SQLite file."""
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    return db_file


def _search_terms_of(url: str):
    """Decoded query values of a target URL -- `[term]` for every generated shape."""
    return retire.url_search_terms(url)


# ---------------------------------------------------------------------------
# 1. Seeding never produces a category search
# ---------------------------------------------------------------------------

def test_seeding_from_the_catalogue_produces_no_category_search(temp_db):
    """Acceptance (d): no generated target's search term is a product category.

    Every store, every active catalogue brand, through the real `parse_and_seed()` seeding
    path minus the network: the catalogue row and `seed_consignment_targets()`.
    """
    for item in MASTER_CATALOG:
        database.upsert_brand(
            name=item["name"],
            japanese_name=item.get("japanese_name", ""),
            mercari_brand_ids=item.get("mercari_brand_ids", ""),
            default_category_id=item.get("default_category_id", ""),
            keyword=item.get("keyword", ""),
            exclude_keywords=item.get("exclude_keywords", ""),
            aliases=item.get("aliases", ""),
            notes=item.get("notes", ""),
        )
    bookmarks_parser.seed_consignment_targets(database.get_brands(only_active=False))

    targets = database.get_targets(only_active=False)
    assert targets, "the seed produced no targets, so this test would prove nothing"

    offenders = [
        (t["platform"], t["url"])
        for t in targets
        if any(is_category_search_term(term) for term in _search_terms_of(t["url"]))
    ]
    assert offenders == []


def test_the_hand_curated_mercari_defaults_carry_no_category_search():
    """The `DEFAULT_MERCARI_URLS` list had its own `keyword=ベルト` row (id 46's URL).

    Checked on the raw list, before any database, because that is what
    `parse_and_seed()` ingests -- and `%E3%83%99%E3%83%AB%E3%83%88` is the acceptance
    criterion's own spelling of the defect.
    """
    assert BELT_ENCODED not in " ".join(DEFAULT_MERCARI_URLS)
    assert BELT not in " ".join(DEFAULT_MERCARI_URLS)
    offenders = [
        url for url in DEFAULT_MERCARI_URLS
        if any(is_category_search_term(term) for term in _search_terms_of(url))
    ]
    assert offenders == []


def test_every_catalogue_rows_store_search_term_is_not_a_category():
    """The direct form of the reported bug: one row's `keyword` was the category.

    `search_term_for_brand()` is what builds a store URL (curated override -> keyword ->
    name), so it is the field that must never yield a category word.
    """
    offenders = [
        (brand["name"], search_term_for_brand(brand))
        for brand in MASTER_CATALOG
        if is_category_search_term(search_term_for_brand(brand))
    ]
    assert offenders == []


# ---------------------------------------------------------------------------
# 2. The guard: a category word is recognised and refused
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("term", [
    "ベルト", "バッグ", "財布", "シューズ", "パンツ", "シャツ",
    "belt", "Belts", " SHOES ", "bag",
])
def test_a_category_word_is_recognised(term):
    assert is_category_search_term(term) is True


@pytest.mark.parametrize("term", [
    "", None, "Beautiful People", "ビューティフルピープル", "tie", "shirtmaker",
    "Yohji Yamamoto",
])
def test_a_brand_name_is_not_a_category_word(term):
    """The guard must not eat real brands: `shirtmaker` contains `shirt` but is not it."""
    assert is_category_search_term(term) is False


def test_a_row_that_searches_a_category_is_skipped_loudly(temp_db, capsys):
    """The guard's behaviour at seeding: no target, one WARN naming the row.

    This is the reporting half of acceptance (d): the row is caught where it does its
    damage (target construction), and it is skipped loudly rather than silently rewritten.
    """
    database.upsert_brand(name="Category Row", japanese_name="", keyword=BELT)
    database.upsert_brand(name=HENDER, japanese_name="ビューティフルピープル", keyword=HENDER)

    summary = bookmarks_parser.seed_consignment_targets(
        database.get_brands(only_active=False)
    )
    # Only the genuine brand gets a target on each store.
    assert summary["trefac"] == {"added": 1, "covered": 0}
    targets = database.get_targets(only_active=False)
    assert all(HENDER in t["url"] or HENDER in t["label"] for t in targets)

    out = capsys.readouterr().out
    assert "is a product category, not a brand" in out
    assert "Category Row" in out


# ---------------------------------------------------------------------------
# 3. The catalogue row itself
# ---------------------------------------------------------------------------

def test_the_henders_style_row_searches_its_brand_and_keeps_its_filters():
    """Acceptance (b): the row's search term is the brand; the category stays a *filter*.

    `mercari_brand_ids` (6981) and `default_category_id` (394) are the belt scope on
    Mercari, and they must survive: `394` is a category filter, not a search term.
    """
    row = retire.catalogue_row()
    assert row is not None
    assert row["keyword"] == HENDER
    assert search_term_for_brand(row) == HENDER
    assert row["mercari_brand_ids"] == "6981"
    assert row["default_category_id"] == "394"
    # The notes may name the category, but must not present it as the search term.
    notes = row["notes"]
    assert "not a search term" in notes
    assert notes.strip() != "Category 394 (Belts)"


def test_the_brand_is_still_found_by_its_own_name():
    """The keyword change must not cost the row its Mercari/bookmark matching."""
    brands = [
        {"id": 1, "name": HENDER, "japanese_name": "ビューティフルピープル",
         "keyword": "Beautiful People"},
    ]
    assert bookmarks_parser.find_matching_brand_id(brands, "Beautiful People レザー") == 1
    assert bookmarks_parser.find_matching_brand_id(brands, "ビューティフルピープル") == 1
    # And the category word no longer resolves to the brand (that was the mislabelling).
    assert bookmarks_parser.find_matching_brand_id(brands, BELT) is None


# ---------------------------------------------------------------------------
# 4. The tool: a DB that already holds the bad rows
# ---------------------------------------------------------------------------

# The **eight** belt targets measured on the live table 2026-11-18, verbatim (ids 46, 66, 286,
# 330, 374, 418, 462, 506). Eight, not five: 2ndstreet and ragtag are parked but were generated
# from the same keyword, and Mercari had two rows (the curated default and the generated one).
BELT_TARGETS = (
    ("mercari",
     f"https://jp.mercari.com/search?keyword={BELT_ENCODED}&brand_id=6981"
     "&sort=created_time&order=desc&category_id=394"),
    ("mercari",
     f"https://jp.mercari.com/search?brand_id=6981&category_id=394&keyword={BELT_ENCODED}"
     "&sort=created_time&order=desc"),
    ("trefac", f"https://www.trefac.jp/store/tcpsb/?srchword={BELT_ENCODED}&order=new"),
    ("vector_park", f"https://vector-park.jp/list/?kw={BELT_ENCODED}&od=4&lm=180"),
    ("kindal",
     f"https://shop.kind.co.jp/search?q={BELT_ENCODED}"
     "&sort=number-extra-sort1-descending"),
    ("bazzstore", f"https://ec.bazzstore.com/pages/search-results-page?q={BELT_ENCODED}"),
    ("2ndstreet", f"https://www.2ndstreet.jp/search?keyword={BELT_ENCODED}&sortBy=arrival"),
    ("ragtag",
     f"https://www.ragtag.jp/search?ff=1&limit=200&fr={BELT_ENCODED}"
     "&so=NEW&aid=floor__menu-search"),
)


def _seed_a_stale_database():
    """A DB shaped like the live volume: the old keyword, belt targets, belt listings."""
    brand_id = database.upsert_brand(
        name=HENDER, japanese_name="ビューティフルピープル", mercari_brand_ids="6981",
        default_category_id="394", keyword=BELT, notes="Category 394 (Belts)",
    )
    for platform, url in BELT_TARGETS:
        database.upsert_target(
            url=url, platform=platform, label=f"{HENDER} ({platform} auto)",
            brand_id=brand_id, category_id="394" if platform == "mercari" else "",
        )
    # Rows filed under the category name -- real belts, per §T72's measurements.
    with database.get_connection() as conn:
        for index, title in enumerate(("POLO RALPH LAUREN レザーベルト",
                                       "ZARA オーバルメタルバックルベルト",
                                       "Y2K ラインストーンウエスタンハラコベルト")):
            conn.execute(
                "INSERT OR REPLACE INTO listings"
                " (item_key, platform, brand_name, title, price, item_url)"
                " VALUES (?, ?, ?, ?, ?, ?)",
                (f"k{index}", "bazzstore", BELT, title, 1000 + index,
                 f"https://example.test/item/{index}"),
            )
    return brand_id


def test_a_dry_run_changes_nothing(temp_db):
    """The default is read-only: no --apply, no write."""
    _seed_a_stale_database()
    before_targets = database.get_targets(only_active=False)
    before_brand = retire.brand_row()

    assert retire.main([]) == 0

    assert database.get_targets(only_active=False) == before_targets
    assert retire.brand_row() == before_brand
    assert len(retire.belt_target_rows()) == len(BELT_TARGETS)


def test_the_tool_retires_every_category_target_and_keeps_the_listings(temp_db):
    """Acceptance (a) + (c) on a database: nothing active searches the category.

    The target is **deactivated, not deleted** (the row survives as the audit trail), the
    brand keeps being covered by a brand-name search, and **no stored listing is touched** --
    a `DELETE` anywhere would show up as a changed count.
    """
    brand_id = _seed_a_stale_database()
    listings_before = retire.belt_listing_counts()

    assert retire.main(["--apply"]) == 0

    active = database.get_targets(only_active=True)
    assert [t for t in active if retire.is_category_target(t["url"])] == []
    assert BELT_ENCODED not in " ".join(t["url"] for t in active)
    assert BELT not in " ".join(t["url"] for t in active)

    # Retired, not removed: the old rows are all still there, inactive.
    retired = [t for t in database.get_targets(only_active=False)
               if retire.is_category_target(t["url"])]
    assert len(retired) == len(BELT_TARGETS)
    assert all(t["is_active"] == 0 for t in retired)

    # The brand is still covered on every store it had a target on. A consignment store
    # searches it by name; Mercari identifies the brand by `brand_id` (6981) and keeps
    # `category_id=394` as the filter, which is exactly the belt scope minus the keyword.
    covered = [t for t in active if t.get("brand_id") == brand_id]
    assert {t["platform"] for t in covered} == {platform for platform, _ in BELT_TARGETS}
    for target in covered:
        if target["platform"] == "mercari":
            assert "brand_id=6981" in target["url"]
            assert "category_id=394" in target["url"]
            assert "keyword=" not in target["url"] or "keyword=&" in target["url"]
        else:
            assert "Hender%20Scheme" in target["url"] or "Hender+Scheme" in target["url"]

    # (c) the 235-class rows are untouched.
    assert retire.belt_listing_counts() == listings_before
    assert sum(listings_before.values()) == 3


def test_the_tool_fixes_the_brand_row(temp_db):
    """Acceptance (b) on a database: the keyword *and* the notes come from the catalogue."""
    _seed_a_stale_database()
    assert retire.brand_row()["keyword"] == BELT

    retire.main(["--apply"])

    brand = retire.brand_row()
    assert brand["keyword"] == HENDER
    assert brand["notes"] == retire.catalogue_row()["notes"]
    assert brand["mercari_brand_ids"] == "6981"
    assert brand["default_category_id"] == "394"


def test_the_tool_is_idempotent(temp_db):
    """A second run retires the same (already inactive) rows and adds no duplicate."""
    _seed_a_stale_database()
    retire.main(["--apply"])
    after_first = database.get_targets(only_active=False)

    retire.main(["--apply"])

    assert database.get_targets(only_active=False) == after_first


def test_a_re_seed_after_the_tool_adds_no_targets(temp_db):
    """The tool and the seeder agree: the replacement URL is the one a seed would build.

    The fixture has to be the complete set of eight, because `seed_consignment_targets()` is
    **gap-filling -- it adds a target for any brand a store has none for**. A partial fixture
    (say only four of the eight) therefore reports the three missing consignment stores as
    "generated" on the next boot. That is the seeder behaving correctly, and it is also the
    proof that deactivating the old rows is not enough on its own: each retired target needs its
    brand-name replacement, which is what `apply()` writes.
    """
    _seed_a_stale_database()
    retire.main(["--apply"])

    summary = bookmarks_parser.seed_consignment_targets(database.get_brands(only_active=False))
    assert sum(counts["added"] for counts in summary.values()) == 0
    assert [t for t in database.get_targets(only_active=True)
            if retire.is_category_target(t["url"])] == []