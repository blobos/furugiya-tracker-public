"""Consignment target generation (TASKS.md section T2).

The defect: `bookmarks.html` carried five hand-curated brand searches per
consignment store, so each store could only ever surface those five brands
while the catalogue held fifty.
`bookmarks_parser.seed_consignment_targets()` now generates one search target
per active brand per store -- gap-filling, so the curated URLs survive and a
re-seed adds nothing.

No network: the URL builders are pure and the seeding test runs against a
throwaway SQLite file (the same `database.DB_PATH` monkeypatch
`test_scan_lifecycle.py` uses).
"""
import pytest

import bookmarks_parser
import database


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    """Point the whole database layer at a per-test SQLite file."""
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    return db_file


@pytest.mark.parametrize(("platform", "expected"), [
    ("trefac",
     "https://www.trefac.jp/store/tcpsb/?srchword=Yohji%20Yamamoto&order=new"),
    ("vector_park",
     "https://vector-park.jp/list/?kw=Yohji%20Yamamoto&od=4&lm=180"),
    ("kindal",
     "https://shop.kind.co.jp/search?q=Yohji%20Yamamoto"
     "&sort=number-extra-sort1-descending"),
    ("bazzstore",
     "https://ec.bazzstore.com/pages/search-results-page?q=Yohji%20Yamamoto"),
    ("2ndstreet",
     "https://www.2ndstreet.jp/search?keyword=Yohji%20Yamamoto&sortBy=arrival"),
    ("ragtag",
     "https://www.ragtag.jp/search?ff=1&limit=200&fr=Yohji%20Yamamoto"
     "&so=NEW&aid=floor__menu-search"),
])
def test_every_store_builder_keeps_the_verified_url_shape(platform, expected):
    assert bookmarks_parser.build_consignment_url(platform, "Yohji Yamamoto") == expected


def test_builders_encode_kana_and_punctuation():
    # Kana must be percent-encoded; `%20` (not `+`) is what the stores' own links use.
    kindal = bookmarks_parser.build_consignment_url("kindal", "タブ")
    assert "q=%E3%82%BF%E3%83%96" in kindal
    assert "+" not in kindal

    trefac = bookmarks_parser.build_consignment_url("trefac", "Mihara Yasuhiro")
    assert "srchword=Mihara%20Yasuhiro" in trefac


def test_unknown_platform_is_rejected():
    with pytest.raises(ValueError):
        bookmarks_parser.build_consignment_url("amazon", "miharayasuhiro")


def test_search_term_prefers_keyword_then_name():
    assert bookmarks_parser.search_term_for_brand(
        {"name": "Beautiful People", "keyword": ""}
    ) == "Beautiful People"
    assert bookmarks_parser.search_term_for_brand(
        {"name": "Mihara Yasuhiro", "keyword": "Mihara Yasuhiro"}
    ) == "Mihara Yasuhiro"
    # Kana keywords stay as-is (the stores index Japanese names too).
    assert bookmarks_parser.search_term_for_brand(
        {"name": "Yohji Yamamoto", "keyword": "ヨウジ"}
    ) == "ヨウジ"


def test_search_term_strips_query_operators_and_collapses_spaces():
    # One row's keyword is a Rakuten/Mercari exact-phrase query, not a term.
    assert bookmarks_parser.search_term_for_brand(
        {"name": "Vivienne Westwood MAN", "keyword": '"vivienne"'}
    ) == "vivienne"
    assert bookmarks_parser.search_term_for_brand(
        {"name": "  Comme   des Garçons ", "keyword": None}
    ) == "Comme des Garçons"


def test_search_overrides_beat_the_catalog_name():
    assert bookmarks_parser.search_term_for_brand(
        {"name": "Yohji Yamamoto POUR HOMME", "keyword": ""}
    ) == "Yohji Yamamoto"
    assert bookmarks_parser.search_term_for_brand(
        {"name": "Comme des Garçons", "keyword": ""}
    ) == "Comme des Garcon"


@pytest.mark.parametrize(("raw", "expected"), [
    ("Mihara Yasuhiro (Vector)", "Mihara Yasuhiro"),
    ("Yohji Yamamoto (2nd Street)", "Yohji Yamamoto"),
    ("Comme des Garçons", "Comme des Garçons"),
    ("", ""),
])
def test_store_suffix_is_stripped_from_target_labels(raw, expected):
    assert bookmarks_parser._strip_store_suffix(raw) == expected


def test_seeding_is_gap_filling_and_idempotent(temp_db):
    mihara = database.upsert_brand(name="Mihara Yasuhiro", japanese_name="ミハラヤスヒロ", keyword="Mihara Yasuhiro")
    database.upsert_brand(name="Beautiful People", japanese_name="ビューティフルピープル")

    # The hand-curated Vector Park URL already covers Mihara Yasuhiro on that store.
    curated = "https://vector-park.jp/list/?kw=Mihara%20Yasuhiro&od=4&lm=180"
    database.upsert_target(
        url=curated, platform="vector_park", label="Mihara Yasuhiro (Vector)", brand_id=mihara,
    )

    brands = database.get_brands(only_active=False)
    summary = bookmarks_parser.seed_consignment_targets(brands)

    assert set(summary) == set(bookmarks_parser.CONSIGNMENT_URL_BUILDERS)
    assert summary["vector_park"] == {"added": 1, "covered": 1}
    assert summary["trefac"] == {"added": 2, "covered": 0}

    targets = database.get_targets(only_active=False)
    # 2 brands x 6 stores: Mihara Yasuhiro's curated Vector URL is reused, not duplicated.
    assert len(targets) == 2 * len(bookmarks_parser.CONSIGNMENT_URL_BUILDERS)
    curated_row = next(t for t in targets if t["url"] == curated)
    assert curated_row["label"] == "Mihara Yasuhiro (Vector)"

    second = bookmarks_parser.seed_consignment_targets(brands)
    assert sum(counts["added"] for counts in second.values()) == 0
    assert len(database.get_targets(only_active=False)) == len(targets)


def test_inactive_brands_get_no_targets(temp_db):
    retired = database.upsert_brand(name="Retired Label", keyword="retired")
    with database.get_connection() as conn:
        conn.execute("UPDATE brands SET is_active = 0 WHERE id = ?", (retired,))

    summary = bookmarks_parser.seed_consignment_targets(
        database.get_brands(only_active=False)
    )
    assert sum(counts["added"] for counts in summary.values()) == 0
    assert database.get_targets(only_active=False) == []


def test_brands_sharing_one_search_term_produce_one_target(temp_db):
    # "Yohji Yamamoto" and its POUR HOMME line both search "Yohji Yamamoto" on the
    # stores (CONSIGNMENT_SEARCH_OVERRIDES). Only one URL can exist, so the second
    # brand must not churn the first brand's row on every re-seed.
    parent = database.upsert_brand(name="Yohji Yamamoto", japanese_name="ヨウジヤマモト")
    database.upsert_brand(
        name="Yohji Yamamoto POUR HOMME", japanese_name="ヨウジヤマモト プールオム"
    )

    brands = database.get_brands(only_active=False)
    bookmarks_parser.seed_consignment_targets(brands)

    assert bookmarks_parser.search_term_for_brand(
        {"name": "Yohji Yamamoto POUR HOMME"}
    ) == "Yohji Yamamoto"
    targets = database.get_targets(platform="trefac", only_active=False)
    assert len(targets) == 1
    assert targets[0]["brand_id"] == parent

    summary = bookmarks_parser.seed_consignment_targets(brands)
    assert sum(counts["added"] for counts in summary.values()) == 0
    targets = database.get_targets(platform="trefac", only_active=False)
    assert len(targets) == 1
    assert targets[0]["brand_id"] == parent

