"""The stored Mercari keyword padding is purgeable, and only provably so (§T56).

Reported question (user, 2026-11-12): *"so do i have to purge manually or will next scan fix
it?"* — **manually.** Two code facts, both pinned in this file's reasoning:

- `upsert_listing()`'s `UPDATE` never sets `brand_name`, so the brand of a stored row is
  write-once and no re-scan can correct it;
- §T49's gate *drops* a padded card before the upsert, so a stored row that is never fetched
  again simply stays as it is.

Retention is 180 days away (§T15), and §T56 measured that **0** affected rows qualify
today. So `tools/purge_mercari_padding.py` is the only correction, and its safety is what this
module pins:

- **phase 1 selects a trading card and NOT a genuine brand row nor a line-name row** — the trap
  the card exists to avoid is "title contains the brand", which would keep the junk;
- **phase 3 refuses without `--brand`** — the ambiguous remainder is never a bulk preview;
- **the dry run writes nothing** — the probe's read-only contract (`purge_offbrand_gate.py`);
- **an alias flips a row from "would drop" to "kept"** — the phase-2 evidence is a *falling*
  count, and it moves for the right reason (a spelling the catalogue now knows).

No network and no live DB: a per-test SQLite file (`test_brand_filter.py`'s fixture) seeded with
the curated catalogue's rows, and the phase-1 title from §T49's measurement.

Run from the repo root: `uv run pytest python_app/tests -q`
"""
import sys
from pathlib import Path

import pytest

import database
from bookmarks_parser import MASTER_CATALOG
from scrapers.base import matches_brand_aliases

# `python_app/tests/` is not a package, so import the tool by path.
TOOLS_DIR = Path(__file__).resolve().parents[1] / "tools"
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import purge_mercari_padding as purge  # noqa: E402

# Verbatim titles from §T49's measurement of the live table.
CARD_TITLE = "デュエルマスターズ 黒神龍ベルザローグ"
CARD_TITLE_2 = "デュエルマスターズ 次元の霊峰"
GENUINE_TITLE = "ビューティフルピープル カットソー サイズ2"
GENUINE_TITLE_2 = "beautiful people ニット ベスト ブラック"
ARCHIVE_TITLE = "00'S ARCHIVE ギミック カーゴパンツ y2k グランジ"
ZARA_TITLE = "ZARA パフスリーブ トップス ホワイト"


def _catalogue():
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


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    """Point the whole database layer (and so the tool) at a per-test SQLite file.

    `init_db()` creates the tables and seeds **no** brands, while the live volume always has
    the catalogue in `brands` -- that is the table the tool joins to decide `no_aliases`. So the
    shipped catalogue is inserted here, which is what makes `purge.main()`'s own run comparable
    to the real one. Without it every row would land in `no_aliases`, which is correct
    behaviour for an empty catalogue and the wrong fixture for these tests.
    """
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    with database.get_connection() as conn:
        conn.executemany(
            "INSERT INTO brands (name, japanese_name, keyword, aliases, is_active) "
            "VALUES (?, ?, ?, ?, 1)",
            [
                (b["name"], b["japanese_name"], b["keyword"], b["aliases"])
                for b in CATALOGUE
            ],
        )
    return db_file


def _seed(item_key: str, brand_name: str, title: str, platform: str = "mercari") -> None:
    database.upsert_listing(
        item_key=item_key,
        platform=platform,
        brand_name=brand_name,
        title=title,
        price=1000,
        item_url=f"https://example.test/{item_key}",
    )


def _seed_beautifulpeople():
    """The bucket split §T56 measured for one Mercari keyword target, one row per class."""
    _seed("mercari:card1", "Beautiful People", CARD_TITLE)
    _seed("mercari:card2", "Beautiful People", CARD_TITLE_2)
    _seed("mercari:real1", "Beautiful People", GENUINE_TITLE)
    _seed("mercari:real2", "Beautiful People", GENUINE_TITLE_2)
    _seed("mercari:archive", "Beautiful People", ARCHIVE_TITLE)
    _seed("mercari:zara", "Beautiful People", ZARA_TITLE)


def _rows(**kwargs):
    return purge.collect_rows(**kwargs)


def _titles(rows):
    return sorted(row["title"] for row in rows)


# ---------------------------------------------------------------------------
# (b) Phase 1 selects a trading card -- and NOT a genuine row, NOT the archive row
# ---------------------------------------------------------------------------

def test_phase_1_selects_a_card_and_not_a_genuine_row_or_the_archive_row(temp_db):
    """The card's own trap: "title contains the brand" would keep the junk and the archive.

    Phase 1 is the only phase `--apply` may run, so this is the assertion that stands between
    the tool and a wrong delete. A trading card is picked by its title; the brand's own rows and
    the `00's archive` line (a phase-2 alias gap, i.e. *genuine*) are left alone.
    """
    _seed_beautifulpeople()
    rows = _rows()
    report = purge.analyse(rows, CATALOGUE)

    cards = purge.phase1_ids(rows)
    assert len(cards) == 2
    card_rows = [row for row in rows if row["id"] in cards]
    assert _titles(card_rows) == [CARD_TITLE_2, CARD_TITLE]

    # The two rows that name the brand are kept...
    assert report["per_brand"]["Beautiful People"]["names_brand"] == 2
    # ...and the archive line is NOT a phase-1 card, even though it names no brand at all.
    archive = [row for row in rows if row["title"] == ARCHIVE_TITLE]
    assert len(archive) == 1 and archive[0]["id"] not in cards
    # The ZARA blouse is phase-3 material: a garment, a human's decision, not a card.
    zara = [row for row in rows if row["title"] == ZARA_TITLE]
    assert len(zara) == 1 and zara[0]["id"] not in cards


def test_phase_1_markers_are_the_measured_card_game_and_nothing_else():
    """A marker claims "this is not apparel"; only the measured one may make that claim."""
    assert purge.PHASE1_MARKERS == ("デュエルマスターズ",)
    # The normalised form is what matches, so spacing and width cannot hide a card...
    assert purge.phase1_marker("デュエル・マスターズ 次元の霊峰") == "デュエルマスターズ"
    assert purge.phase1_marker("ＤＵＥＬ  MASTERS") == ""  # Latin spelling is not the marker
    # ...and a garment carrying no brand is not a card, however thin its title is.
    for title in ("00'S ARCHIVE ギミック カーゴパンツ", "2024AW advent shirt jacket",
                  "GU バンドカラースリットロングシャツ ホワイト XL", ""):
        assert purge.phase1_marker(title) == ""


def test_classify_orders_the_buckets_so_a_card_needs_no_catalogue_row():
    """A card is not apparel whatever brand it is filed under -> phase 1 before `no_aliases`."""
    card = {"id": 1, "title": CARD_TITLE, "brand_name": "No Such Brand"}
    assert purge.classify(card, []) == "cards"
    # An unknown label that is *not* a card cannot be proved either way -> kept.
    unknown = {"id": 2, "title": ZARA_TITLE, "brand_name": "Mercari Search"}
    assert purge.classify(unknown, []) == "no_aliases"
    # A known label, judged by the shared matcher: genuine vs would-drop.
    genuine = {"id": 3, "title": GENUINE_TITLE, "brand_name": "Beautiful People"}
    aliases = purge.aliases_for_label("Beautiful People", CATALOGUE)
    assert purge.classify(genuine, aliases) == "names_brand"
    padded = {"id": 4, "title": ZARA_TITLE, "brand_name": "Beautiful People"}
    assert purge.classify(padded, aliases) == "would_drop"
    # And it is the *same* decision the gate makes -- not a second notion of brand match.
    assert matches_brand_aliases(GENUINE_TITLE, aliases) is True
    assert matches_brand_aliases(ZARA_TITLE, aliases) is False


def test_an_out_of_catalogue_label_is_printed_and_left_alone(temp_db):
    """§T52 made a stored label a catalogue spelling; when one is not, the probe says so."""
    _seed("mercari:search1", "Mercari Search", ZARA_TITLE)
    _seed("mercari:real1", "Beautiful People", GENUINE_TITLE)
    report = purge.analyse(_rows(), CATALOGUE)
    assert "Mercari Search" in report["out_of_catalogue"]
    assert report["per_brand"]["Mercari Search"]["no_aliases"] == 1
    assert report["buckets"]["cards"] == 0


# ---------------------------------------------------------------------------
# (d) The probe never deletes without --apply
# ---------------------------------------------------------------------------

def test_the_dry_run_deletes_nothing(temp_db, capsys):
    """The default invocation is a preview: it prints the evidence and not one row goes."""
    _seed_beautifulpeople()
    before = purge.count_rows()
    assert before["mercari"] == 6

    # No flags at all -- the bare command a human will type first.
    assert purge.main([]) == 0
    printed = capsys.readouterr().out
    assert "dry run: nothing changed" in printed
    # The evidence is on screen: the ids and the titles, not just a number.
    assert "mercari:card1" in printed and CARD_TITLE in printed
    assert purge.count_rows() == before

    # A single-phase preview is a preview too, including the phase that may be applied.
    assert purge.main(["--phase", "1"]) == 0
    assert purge.count_rows() == before

    # And a dry run that names a brand deletes nothing either.
    assert purge.main(["--brand", "Beautiful People"]) == 0
    assert purge.count_rows() == before


def test_the_delete_path_is_only_reachable_through_apply(temp_db, monkeypatch):
    """`--apply` is the only flag that deletes -- pinned by counting every DELETE issued.

    The dry-run test above proves the rows survive; this one proves *why*: nothing under the
    probe path calls the delete at all, so the guarantee does not depend on `delete_rows()`
    happening to receive an empty list.
    """
    _seed_beautifulpeople()
    deletes = []
    real_delete = purge.delete_rows
    monkeypatch.setattr(
        purge, "delete_rows", lambda ids: (deletes.append(list(ids)), real_delete(ids))[1]
    )

    purge.main([])
    purge.main(["--phase", "1"])
    purge.main(["--phase", "3", "--brand", "Beautiful People"])
    assert deletes == []  # not one DELETE statement issued

    purge.main(["--phase", "1", "--apply"])
    assert len(deletes) == 1
    assert len(deletes[0]) == 2  # exactly the two cards


# ---------------------------------------------------------------------------
# (b)+(e) --apply (phase 1) deletes exactly the cards and reports the count
# ---------------------------------------------------------------------------

def test_apply_deletes_exactly_the_cards_and_keeps_everything_else(temp_db, capsys):
    """Criterion (b): the delete is the phase-1 set, and the count per brand is reported."""
    _seed_beautifulpeople()
    # A card filed under another brand, and a genuine Yohji Yamamoto row: neither may move except by
    # its own verdict.
    _seed("mercari:card3", "Yohji Yamamoto", CARD_TITLE_2)
    _seed("mercari:yohji1", "Yohji Yamamoto", "ヨウジヤマモト Yohji Yamamoto シャツ")
    before = purge.count_rows()

    assert purge.main(["--phase", "1", "--apply"]) == 0
    printed = capsys.readouterr().out
    assert "deleted 3 row(s) of trading cards" in printed
    assert "Beautiful People" in printed and "Yohji Yamamoto" in printed  # the per-brand counts

    after = purge.count_rows()
    assert after["mercari"] == before["mercari"] - 3
    assert after["all"] == before["all"] - 3

    keys = {row["item_key"] for row in _rows()}
    # every card is gone, from whichever brand it was filed under...
    assert not {"mercari:card1", "mercari:card2", "mercari:card3"} & keys
    # ...and the genuine, the archive and the other brand's row are untouched.
    assert {"mercari:real1", "mercari:real2", "mercari:archive", "mercari:yohji1"} <= keys
    # The ZARA blouse stays too: phase 1 is not allowed to decide it (that is phase 3).
    assert "mercari:zara" in keys
    assert len(keys) == 5  # 7 seeded, 3 cards deleted, 4 kept


def test_apply_is_idempotent(temp_db, capsys):
    """A second `--apply` finds nothing: the evidence, not an error."""
    _seed_beautifulpeople()
    purge.main(["--phase", "1", "--apply"])
    capsys.readouterr()
    assert purge.main(["--phase", "1", "--apply"]) == 0
    assert "nothing to delete" in capsys.readouterr().out


# ---------------------------------------------------------------------------
# (c) Phases 2 and 3 never run unattended
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("phase", [0, 2, 3])
def test_apply_is_refused_for_every_phase_but_the_first(temp_db, capsys, phase):
    """Criterion (c): `--apply` is phase 1 or nothing -- and it says which phase is why."""
    _seed_beautifulpeople()
    before = purge.count_rows()

    assert purge.main(["--phase", str(phase), "--apply", "--brand", "Beautiful People"]) == 1
    printed = capsys.readouterr().out
    # The refusal names what was asked for (phase 0 is "no --phase", i.e. all three) and
    # what to say instead, so a human is never left guessing at the accepted shape.
    asked = "no --phase (all three)" if phase == 0 else f"phase {phase}"
    assert f"refusing --apply for {asked}" in printed
    assert "Say exactly what you mean: --phase 1 --apply" in printed
    assert "Phase 2 is a catalogue edit" in printed
    assert "phase 3 needs a human's --brand" in printed
    assert "nothing was read and nothing was deleted" in printed
    assert purge.count_rows() == before


def test_phase_3_refuses_without_a_brand_even_as_a_preview(temp_db, capsys):
    """Criterion (c)+(d): the ambiguous remainder needs a human's brand, preview included."""
    _seed_beautifulpeople()
    before = purge.count_rows()

    assert purge.main(["--phase", "3"]) == 1
    printed = capsys.readouterr().out
    assert "refusing phase 3 without --brand" in printed
    assert ARCHIVE_TITLE not in printed  # it did not even list the candidates
    assert purge.count_rows() == before

    # With a brand it previews that brand's candidates and deletes nothing.
    assert purge.main(["--phase", "3", "--brand", "Beautiful People"]) == 0
    printed = capsys.readouterr().out
    # Phase 3 previews what the gate would drop today. `00's archive` is there *today* (the
    # catalogue does not know the line yet) and phase 2 is what lifts it out afterwards --
    # the two phases overlap by design and the phase-2 block is what records the overlap.
    assert ZARA_TITLE in printed
    assert ARCHIVE_TITLE in printed
    assert purge.count_rows() == before


def test_phase_2_reports_a_gap_and_never_edits_the_catalogue():
    """Phase 2 is a catalogue edit made by hand; the tool only measures the gap.

    `00s archive` is Yohji Yamamoto's own line (§T49), so its rows are *kept* -- the tool must
    not propose them for deletion, and must not pretend to write the alias itself.
    """
    row = {"id": 1, "brand_name": "Yohji Yamamoto", "title": "00s archive ギミック カーゴパンツ",
           "catalog_name": "Yohji Yamamoto", "japanese_name": "ヨウジヤマモト",
           "brand_keyword": "Yohji Yamamoto", "brand_aliases": ""}
    report = purge.analyse([row], CATALOGUE)
    assert report["per_brand"]["Yohji Yamamoto"]["would_drop"] == 1
    assert report["phase2"]["Yohji Yamamoto"]["rows"] == 1
    assert report["phase2"]["Yohji Yamamoto"]["line_name"] is True
    # Nothing about this tool writes a catalogue row: the gap is reported, the edit is manual.
    assert not hasattr(purge, "add_alias") and not hasattr(purge, "write_catalogue")


# ---------------------------------------------------------------------------
# (f) The phase-2 evidence: a known spelling flips a row from "would drop" to "kept"
# ---------------------------------------------------------------------------

def test_a_catalogue_alias_flips_a_row_from_would_drop_to_kept():
    """Why phase 2 is an alias edit and not a purge: same row, richer catalogue.

    This is the fall in the drop count the card asks for as evidence that the aliases were
    real, reproduced on one row so the reason is visible: the *title* did not change, the
    catalogue did.
    """
    title = "00's archive ギミック カーゴパンツ y2k"
    before = [b for b in CATALOGUE if b["name"] == "Beautiful People"][0]
    before_aliases = purge.aliases_for_label("Beautiful People", [before])
    assert purge.classify({"title": title}, before_aliases) == "would_drop"

    after = dict(before, aliases="00s archive")  # the phase-2 line, written by hand
    after_aliases = purge.aliases_for_label("Beautiful People", [after])
    assert purge.classify({"title": title}, after_aliases) == "names_brand"

    # And the aggregate the card records before vs after moves the same way.
    def _drop_count(entry):
        return purge.analyse([{
            "id": 1, "brand_name": "Beautiful People", "title": title,
            "catalog_name": "Beautiful People", "japanese_name": "ビューティフルピープル",
            "brand_keyword": "Beautiful People", "brand_aliases": entry["aliases"],
        }], CATALOGUE)["buckets"]["would_drop"]

    assert _drop_count(before) == 1
    assert _drop_count(after) == 0


def test_the_purge_never_touches_another_platform(temp_db):
    """Only `mercari` rows are collected, whatever else shares the table."""
    _seed("rakuten:card1", "Beautiful People", CARD_TITLE, platform="rakuten")
    _seed("mercari:card1", "Beautiful People", CARD_TITLE)
    assert [row["item_key"] for row in _rows()] == ["mercari:card1"]

    purge.main(["--phase", "1", "--apply"])
    keys = {row["item_key"] for row in database.get_recent_listings(limit=10)}
    assert keys == {"rakuten:card1"}  # the other platform still has its row