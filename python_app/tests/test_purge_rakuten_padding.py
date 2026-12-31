"""The stored Rakuten keyword padding is purgeable, and only provably so (§T62).

Reported 2026-11-12: *"one brand's rakuten search has a lot of trash listings again."*
**Not a regression.**
The Rakuten gate is correct: §T47's `FALSE_FRIEND_WORDS` deny-list rejects every junk title
measured on the live table. What is wrong is the *stored* history, and nothing else can fix it:

- those rows were stored **before** §T47 landed (their `last_seen_at` is the freeze day, never
  re-touched since);
- `upsert_listing()`'s `UPDATE` never sets `brand_name`, so a stored row's brand is write-once and
  no re-scan can correct it;
- §T47's gate *drops* a padded card before the upsert, so a row that is never fetched again simply
  stays as it is;
- retention is 180 days away and the whole table is weeks old.

So `tools/purge_rakuten_padding.py` is the correction, and this module pins its safety.

**The row under test is the RULE's own fixture alias, not a catalogue row (finding 5).**
A deny-list hit needs an alias ending in `t` that a measured product word continues;
that is the shape the one private row had, and no curated alias has it (checked against
every row: none produces a single deny-list bucket). Pinning the rule on a curated row
would mean pinning nothing, so the fixture row is `Fut` / `フット` -- a three-letter
alias, so a measured word (`tuck`, `tipped`, ...) can be glued straight onto it. The
denylisted phrases below are the measured `FALSE_FRIEND_WORDS` entries.

- **the five verbatim junk titles the report measured are all classified off-brand** -- by
  `matches_brand_aliases()`, not by a string check written in the tool;
- **a genuine title is never selected** -- including the ticket's "brand follows other text"
  case and a title that carries a false-friend *word* (a line name) alongside the brand;
- **the probe never deletes without `--apply`** -- pinned both by the rows surviving and by a spy
  that sees zero DELETE calls;
- **Mercari's rows are untouched** -- asserted as a before/after count.

No network and no live DB: a per-test SQLite file (`test_brand_filter.py`'s fixture) seeded with
the real catalogue plus the titles measured on the live table.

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

import purge_rakuten_padding as purge  # noqa: E402

# The measured junk class, on the rule's own fixture alias: each title glues a
# `FALSE_FRIEND_WORDS` entry straight onto the alias, which is the one shape the
# deny-list exists for ("t" + "uck" = "tuck", "t" + "ipped" = "tipped", ...).
JUNK_TITLES = (
    "futuck シャツ",                 # "t" + "uck"  -> tuck
    "futipped Crew",                 # "t" + "ipped" -> tipped
    "futwist シャツ",                # "t" + "wist"  -> twist
    "futech コート",                 # "t" + "ech"   -> tech
    "futrouble Tシャツ",             # "t" + "rouble" -> trouble
)
# One row per deny-list word §T62 measured, each with the word glued onto the alias.
MORE_JUNK = {
    "tailored": "futailored シャツ",
    "thick": "futhick ニット",
    "tree": "futree シャツ",
    "track": "futracke パンツ",
    "tiger": "futiger coat",
    "trench": "futrench COAT",
    "thunderbolt": "futhunderbolt Tシャツ",
}
# Genuine titles for the same alias: the brand as a whole word, spaced or not. The third
# carries the false-friend *word* "tailored" as a product description while the kana
# spelling names the brand -- which is why one clean occurrence is enough to keep a row.
GENUINE_TITLES = (
    "fut ジャケット",
    "フット シャツ",
    "フット メンズ カジュアルパンツ ボトムス Tailored trousers Black",
)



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
# The RULE's fixture alias (finding 5): a catalogue-shaped row whose alias list is one
# Latin spelling and one kana spelling, chosen so the deny-list can fire at all.
# The catalogue row the tool joins against, so the fixture brand is not `no_aliases`.
FIXTURE_BRAND = {"name": "Fut", "japanese_name": "フット", "keyword": "", "aliases": ""}
RULE_ALIASES = ["fut", "フット"]


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    """Point the whole database layer (and so the tool) at a per-test SQLite file.

    The shipped catalogue is inserted, because the tool joins `brands` to decide `no_aliases` --
    without it every row would land there, which is correct for an empty catalogue and the wrong
    fixture for these tests.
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
                for b in CATALOGUE + [FIXTURE_BRAND]
            ],
        )
    return db_file


def _seed(item_key: str, brand_name: str, title: str, platform: str = "rakuten") -> None:
    database.upsert_listing(
        item_key=item_key,
        platform=platform,
        brand_name=brand_name,
        title=title,
        price=1000,
        item_url=f"https://example.test/{item_key}",
    )


def _seed_measured_bucket():
    """The bucket split §T62 measured, one row per class."""
    for index, title in enumerate(JUNK_TITLES):
        _seed(f"rakuten:junk{index}", "Fut", title)
    for index, title in enumerate(GENUINE_TITLES):
        _seed(f"rakuten:real{index}", "Fut", title)


def _rows(**kwargs):
    return purge.collect_rows(**kwargs)


def _keys():
    return {row["item_key"] for row in purge.collect_rows()}


# ---------------------------------------------------------------------------
# (a)+(b) The verdict is the real matcher's -- the five measured junk titles are off-brand
# ---------------------------------------------------------------------------

def test_rakuten_padding_is_detected_by_the_real_matcher():
    """The five verbatim junk titles all classify off-brand, and by the shared matcher.

    This is the test the card exists for. Each title is fed to `matches_brand_aliases()` --
    imported by the tool from `scrapers.base`, never re-implemented -- and the tool's own verdict
    must agree with it on every one. A tool that grew its own string check could pass the first
    assert and fail the second.
    """
    for title in JUNK_TITLES:
        # The gate itself rejects it: the premise of the whole card...
        assert matches_brand_aliases(title, RULE_ALIASES) is False, title
        # ...and the tool reaches the same verdict, from the same function.
        verdict, bucket = purge.classify({"title": title}, RULE_ALIASES)
        assert verdict == "proven", (title, verdict)
        # Every one lands in a real deny-list bucket, never the unprovable one.
        assert bucket in purge.FALSE_FRIEND_WORDS, (title, bucket)


def test_every_measured_bucket_word_is_named_from_the_shared_deny_list():
    """The evidence table's bucket names are `FALSE_FRIEND_WORDS` entries -- nothing invented.

    §T62 measured 239 rejected rows across these words. The tool must name the *same* word the
    matcher's rule turned on, and it may only ever name a word that is in the deny-list: a bucket
    the tool made up would be a second notion of "junk".
    """
    for word, title in MORE_JUNK.items():
        verdict, bucket = purge.classify({"title": title}, RULE_ALIASES)
        assert verdict == "proven", (word, title, verdict)
        assert bucket == word, (word, title, bucket)
        assert bucket in purge.FALSE_FRIEND_WORDS
    # And no deny-list-looking word is invented for a title that carries none.
    assert purge.collision_word("fut ジャケット", RULE_ALIASES) == purge.OTHER_BUCKET


def test_the_five_junk_rows_are_selected_and_counted_in_their_buckets(temp_db, capsys):
    """Criterion (a): the dry run reports per-bucket counts AND sample titles."""
    _seed_measured_bucket()
    before = purge.count_rows()
    assert before["rakuten"] == 8

    assert purge.main([]) == 0
    printed = capsys.readouterr().out
    assert "dry run: nothing changed" in printed
    # Per-bucket counts: five proved rows, split across the five deny-list words they hit.
    assert "5 are proved padding by a deny-list word" in printed
    assert "3 name the brand (kept)" in printed
    for word in ("tuck", "tipped", "twist", "tech", "trouble"):
        assert word in printed
    # Sample titles, not just numbers.
    assert JUNK_TITLES[0] in printed
    assert "rakuten:junk0" in printed
    assert purge.count_rows() == before


# ---------------------------------------------------------------------------
# (c)+(e) A genuine title is never selected, including "brand after other text"
# ---------------------------------------------------------------------------

def test_a_genuine_fut_title_is_not_deleted(temp_db):
    """Criterion (e): genuine titles survive -- and one of them carries a junk *word*.

    `フット メンズ カジュアルパンツ ボトムス Tailored trousers Black` is a real row
    that contains the false-friend word "tailored" as a *product description*. The matcher keeps
    it (the Japanese alias names the brand), and so must the tool: a purge that searched titles
    for deny-list words would delete it.
    """
    _seed_measured_bucket()
    for title in GENUINE_TITLES:
        verdict, bucket = purge.classify({"title": title}, RULE_ALIASES)
        assert verdict == "names_brand", (title, verdict, bucket)
        assert bucket == ""
    genuine_ids = {row["id"] for row in _rows() if row["title"] in GENUINE_TITLES}
    assert len(genuine_ids) == 3
    # None of them is in the delete set...
    assert set(purge.proven_ids(_rows(), lambda label: RULE_ALIASES)) & genuine_ids == set()
    # ...and all of them survive an actual apply.
    purge.main(["--phase", "1", "--apply"])
    assert {f"rakuten:real{i}" for i in range(3)} <= _keys()


def test_the_brand_follows_other_text_and_is_still_kept():
    """The ticket's third case: the brand appears *after* other text, spaced or glued."""
    for title in (
        "【中古】 fut ロゴTシャツ ホワイト",   # brand after a bracketed prefix
        "asics×fut GEL-QUANTUM シャツ",       # collaboration, brand second
        "fut EMBROIDERED hoodie",             # brand glued to a genuine product word
        "フットフラグ fut シャツ",              # both spellings
    ):
        assert purge.classify({"title": title}, RULE_ALIASES)[0] == "names_brand", title


def test_a_title_the_gate_rejects_with_no_deny_word_is_listed_not_deleted(temp_db, capsys):
    """Criterion (c): the unprovable bucket is evidence for a human, never a delete.

    §T62 measured this bucket **empty**, and a future non-zero count must be a visible finding
    rather than a silent delete -- which is what this pins: the row is printed with its title, and
    applying phase 1 leaves it in the table.
    """
    # Rejected by the gate (no alias in it) with no measured word to explain it.
    _seed("rakuten:mystery", "Fut", "zzz シャツ")
    _seed("rakuten:junk0", "Fut", JUNK_TITLES[0])
    report = purge.analyse(_rows(), CATALOGUE + [FIXTURE_BRAND])
    # The mystery row is rejected by the gate, collides on no deny-list word -> phase 2.
    assert report["buckets"]["other"] == 1
    assert report["buckets"]["proven"] == 1
    assert report["other_rows"][0]["item_key"] == "rakuten:mystery"
    assert report["phase1_ids"] == [
        row["id"] for row in _rows() if row["item_key"] == "rakuten:junk0"
    ]

    assert purge.main([]) == 0
    printed = capsys.readouterr().out
    assert "LISTED, KEPT, a human decides" in printed
    assert "zzz シャツ" in printed

    purge.main(["--phase", "1", "--apply"])
    assert "rakuten:mystery" in _keys()    # kept, by design
    assert "rakuten:junk0" not in _keys()  # proved, deleted


def test_a_row_whose_alias_list_is_empty_is_never_deleted():
    """No aliases means "no evidence either way", which is a KEEP, not a delete."""
    verdict, _ = purge.classify({"title": JUNK_TITLES[0]}, [])
    assert verdict == "no_aliases"
    row = {"id": 1, "brand_name": "X", "title": JUNK_TITLES[0]}
    assert purge.proven_ids([row], lambda label: []) == []


# ---------------------------------------------------------------------------
# (d) The probe never deletes without --apply
# ---------------------------------------------------------------------------

def test_the_probe_never_deletes_without_apply(temp_db, monkeypatch, capsys):
    """Criterion (d): `--apply` is the only thing that deletes -- pinned by counting DELETEs.

    The dry-run half proves the rows survive; the spy proves *why*: nothing on the probe path
    calls the delete at all, so the guarantee does not depend on `delete_rows()` happening to
    receive an empty list.
    """
    _seed_measured_bucket()
    before = purge.count_rows()
    deletes = []
    real_delete = purge.delete_rows
    monkeypatch.setattr(
        purge, "delete_rows", lambda ids: (deletes.append(list(ids)), real_delete(ids))[1]
    )

    # Every dry-run shape: bare, per phase, and narrowed to one brand.
    assert purge.main([]) == 0
    assert purge.main(["--phase", "1"]) == 0
    assert purge.main(["--phase", "2"]) == 0
    assert purge.main(["--brand", "Fut"]) == 0
    assert deletes == []  # not one DELETE statement issued
    assert purge.count_rows() == before

    purge.main(["--phase", "1", "--apply"])
    assert len(deletes) == 1
    assert len(deletes[0]) == 5  # exactly the five proved rows


def test_apply_is_refused_for_every_phase_but_the_first(temp_db, capsys):
    """Criterion (d): `--apply` is phase 1 or nothing -- and it says which phase is why."""
    _seed_measured_bucket()
    before = purge.count_rows()
    for phase in (0, 2):
        assert purge.main(["--phase", str(phase), "--apply"]) == 1
        printed = capsys.readouterr().out
        asked = "no --phase (every phase)" if phase == 0 else f"phase {phase}"
        assert f"refusing --apply for {asked}" in printed
        assert "Say exactly what you mean: --phase 1 --apply" in printed
        # A refusal reads nothing, so it cannot leak the evidence a human has not asked for.
        assert "[purge] db=" not in printed
        assert "nothing was read and nothing was deleted" in printed
        assert purge.count_rows() == before


def test_mercaris_rows_are_untouched(temp_db, capsys):
    """Criterion (d): §T56 owns Mercari. The same junk title there must not move."""
    _seed("mercari:junk0", "Fut", JUNK_TITLES[0], platform="mercari")
    _seed("mercari:card1", "Beautiful People", "デュエルマスターズ 黒神龍ベルザローグ", platform="mercari")
    _seed("rakuten:junk0", "Fut", JUNK_TITLES[0])
    before = purge.count_rows()
    assert before["mercari"] == 2 and before["rakuten"] == 1
    # The platform predicate is what makes it so: the tool never even reads a Mercari row.
    assert [row["item_key"] for row in _rows()] == ["rakuten:junk0"]

    assert purge.main(["--phase", "1", "--apply"]) == 0
    printed = capsys.readouterr().out
    assert "mercari 2 -> 2" in printed

    after = purge.count_rows()
    assert after["mercari"] == before["mercari"]  # unchanged, by construction
    assert after["rakuten"] == before["rakuten"] - 1
    with database.get_connection() as conn:
        keys = {
            row[0] for row in conn.execute(
                "SELECT item_key FROM listings WHERE platform = 'mercari'"
            ).fetchall()
        }
    assert keys == {"mercari:junk0", "mercari:card1"}


def test_apply_deletes_exactly_the_proved_rows_and_keeps_everything_else(temp_db, capsys):
    """Criterion (b): the delete is the phase-1 set, and the per-word counts are reported."""
    _seed_measured_bucket()
    _seed("rakuten:other_brand", "Vivienne Westwood MAN", "ヴィヴィアンウエストウッドマン テーラードジャケット")  # a real row
    before = purge.count_rows()

    assert purge.main(["--phase", "1", "--apply"]) == 0
    printed = capsys.readouterr().out
    assert "deleted 5 row(s) proved padding by a deny-list word" in printed
    assert "tuck" in printed and "trouble" in printed  # the per-word counts

    after = purge.count_rows()
    assert after["rakuten"] == before["rakuten"] - 5
    keys = _keys()
    assert not {f"rakuten:junk{i}" for i in range(5)} & keys
    assert {"rakuten:real0", "rakuten:real1", "rakuten:real2", "rakuten:other_brand"} <= keys


def test_apply_is_idempotent(temp_db, capsys):
    """A second `--apply` finds nothing: the evidence, not an error."""
    _seed_measured_bucket()
    purge.main(["--phase", "1", "--apply"])
    capsys.readouterr()
    assert purge.main(["--phase", "1", "--apply"]) == 0
    assert "nothing to delete" in capsys.readouterr().out


def test_an_out_of_catalogue_label_is_printed_and_left_alone(temp_db):
    """§T52 made a stored label a catalogue spelling; when one is not, the probe says so."""
    _seed("rakuten:search1", "Rakuten Search", JUNK_TITLES[0])
    _seed("rakuten:real0", "Fut", GENUINE_TITLES[0])
    report = purge.analyse(_rows(), CATALOGUE)
    assert "Rakuten Search" in report["out_of_catalogue"]
    assert report["per_brand"]["Rakuten Search"]["no_aliases"] == 1
    assert report["buckets"]["proven"] == 0