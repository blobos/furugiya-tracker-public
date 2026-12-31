"""`tools/probe_single_word_aliases.py` measures the unspaced rule, and writes nothing (T91).

The §T91 card's acceptance is not a count: the probe has to print **every** row the rule
newly drops, with its title, so a human can name each one as another brand's garment or
junk. That is only trustworthy if the probe's verdict is the shipped matcher's verdict
and if it cannot change the file it reads. Both are pinned here, on a temp copy.

The one thing this module does NOT pin is the size of the effect on the live table --
that is a measurement, not a unit test, and it belongs in the card (§T91 Evidence).

Run from the repo root: `uv run pytest python_app/tests -q`
"""
import sqlite3

import pytest

import database
from tools.probe_single_word_aliases import measure


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    """A per-test database holding ONE brand row and the titles under test.

    `measure()` opens the file it is given, so the fixture hands it the file directly;
    `DB_PATH` is redirected too, so a stray import can never reach the real table.
    """
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    with database.get_connection() as conn:
        conn.execute(
            "INSERT INTO brands (name, japanese_name, keyword, aliases, is_active) "
            "VALUES ('Mihara Yasuhiro', 'ミハラヤスヒロ', 'Mihara Yasuhiro', '', 1)"
        )
    return db_file


def _seed(item_key: str, title: str, brand_name: str = "Mihara Yasuhiro") -> None:
    database.upsert_listing(
        item_key=item_key,
        platform="rakuten",
        brand_name=brand_name,
        title=title,
        price=1000,
        item_url=f"https://example.test/{item_key}",
    )


def test_the_probe_lists_every_newly_dropped_row_with_its_title(temp_db):
    """The acceptance shape: 39 on the live table, here every one of them named."""
    _seed("d1", "MIHARA T ロゴTシャツ")                      # newly dropped
    _seed("d2", "mihara-t シャツ")                           # newly dropped (hyphen)
    _seed("d3", "mihara ジャケット")                          # kept: one clean run
    _seed("d4", "mihara mihara t ジャケット")                 # kept: one clean occurrence
    _seed("d5", "MIHARA TAKE シャツ")                        # already dropped by the deny-list

    result = measure(str(temp_db))
    totals = result["totals"]

    assert totals["rows"] == 5
    assert totals["newly"] == 2, "the two stitched spellings are this rule's own effect"
    assert [t.split(": ", 1)[1] for t in result["newly_dropped"]["mihara"]] == [
        "MIHARA T ロゴTシャツ",
        "mihara-t シャツ",
    ]
    assert totals["already"] == 1, "DOUBLE TAKE is the deny-list's, not this rule's"


def test_the_probe_changes_nothing_it_reads(temp_db):
    """`mode=ro` and no write path: the copy is byte-identical after a measurement."""
    _seed("d1", "MIHARA T ロゴTシャツ")
    before = temp_db.read_bytes()

    measure(str(temp_db))
    measure(str(temp_db), extra_unspaced=["mihara"])

    assert temp_db.read_bytes() == before


def test_the_probe_refuses_a_missing_file(tmp_path):
    with pytest.raises(SystemExit):
        measure(str(tmp_path / "absent.db"))


def test_a_hypothetical_alias_is_measured_without_being_shipped(temp_db):
    """`--add` weighs a candidate on the same rows; the shipped set is untouched.

    This is the seam §T91 needed: a multi-word brand is one `--add` away from being
    measured, which is how `beautifulpeople`'s 1,334 genuine rows were counted in the
    card **before** anyone considered adding it (and it was not added).
    """
    from scrapers.base import UNSPACED_ALIASES

    _seed("b1", "beautiful people ライダース", brand_name="Beautiful People")
    with database.get_connection() as conn:
        conn.execute(
            "INSERT INTO brands (name, japanese_name, keyword, aliases, is_active) "
            "VALUES ('Beautiful People', 'ビューティフルピープル', 'Beautiful People', '', 1)"
        )

    shipped = measure(str(temp_db))
    hypothetical = measure(str(temp_db), extra_unspaced=["beautifulpeople"])

    assert shipped["totals"]["newly"] == 0, "the shipped set does not reach a two-word brand"
    assert hypothetical["totals"]["newly"] == 1, "and this is what widening it would drop"
    assert UNSPACED_ALIASES == frozenset({"mihara"}), "measuring is not shipping"


def test_a_read_only_connection_is_really_read_only(temp_db):
    """The probe's own connection refuses an INSERT -- the claim, not the intention."""
    from tools.probe_single_word_aliases import _connect_read_only

    conn = _connect_read_only(str(temp_db))
    try:
        with pytest.raises(sqlite3.OperationalError):
            conn.execute("DELETE FROM listings")
    finally:
        conn.close()