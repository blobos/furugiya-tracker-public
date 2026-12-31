"""The read-only repair tool for Mercari shop links already in the table (§T125).

`scrapers/mercari.py` now builds `/shops/product/<id>` for a shop item, but that only fixes
what is **written from now on**. §T125 measured the live volume before writing this file and
found the stored rows need repairing too:

    total listings                             96,117
    mercari rows                               64,924
      /item/m<digits>  (private shape)         54,495
      /item/<21-22 char>  (a shop id)          10,429   <- every one a dead link
      /shops/product/<id>                           0   (this build is the first to write one)
      item_key disagreeing with the URL id          0

The reported example is in there, at row `95592`: `mercari:2JaanLxyxU2EwreyuwMTo8` ->
`https://jp.mercari.com/item/2JaanLxyxU2EwreyuwMTo8`, which is **404** live while
`/shops/product/2JaanLxyxU2EwreyuwMTo8` is **200**.

So the tool has to do three things and refuse everything else:

- **report before it writes.** The default invocation prints the candidate rows and the URL it
  WOULD write, and touches nothing;
- **`--apply` rewrites `item_url` and nothing else.** `item_key` is the dedupe identity
  `upsert_listing()` keys on, so rewriting it orphans every row -- the trap `--apply` must
  avoid, pinned below by asserting the key is byte-identical afterwards;
- **report a row it cannot classify, never skip it silently.** An empty `item_url`, a URL for
  another platform's shape, an id it cannot read -- each is counted and printed.

No network and no live DB: a per-test SQLite file seeded with one row per class.
`test_the_measurement_opens_the_file_read_only` proves the dry run cannot write even by
accident, and `test_apply_writes_the_url_and_leaves_the_key_alone` proves `--apply` does exactly
one thing.

Run from the repo root: `uv run pytest python_app/tests -q`
"""
import sqlite3
import sys
from pathlib import Path

import pytest

import database

# `python_app/tests/` is not a package, so import the tool by path (the
# `test_purge_mercari_padding.py` convention).
TOOLS_DIR = Path(__file__).resolve().parents[1] / "tools"
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import repair_mercari_shop_urls as repair  # noqa: E402

# The owner's reported row, verbatim: a shop id stored at the private-listing path.
REPORTED_ID = "2JaanLxyxU2EwreyuwMTo8"
BROKEN_SHOP_URL = f"https://jp.mercari.com/item/{REPORTED_ID}"
FIXED_SHOP_URL = f"https://jp.mercari.com/shops/product/{REPORTED_ID}"
# A private listing, stored correctly: nothing to do.
PRIVATE_URL = "https://jp.mercari.com/item/m80000134329"
# Already right, from the DOM path: nothing to do.
CORRECT_SHOP_URL = "https://jp.mercari.com/shops/product/aXCkdR"


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    """Point the whole database layer (and so the tool) at a per-test SQLite file."""
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    return db_file


def _seed(item_key, item_url, platform="mercari"):
    database.upsert_listing(
        item_key=item_key,
        platform=platform,
        brand_name="Catalogue Brand",
        title="catalogue brand ライダース レディース",
        price=18700,
        item_url=item_url,
    )


def _row_of(db_file, item_key):
    """Read one row's key and URL straight from the file, bypassing the tool."""
    conn = sqlite3.connect(f"file:{db_file}?mode=ro", uri=True)
    try:
        return conn.execute(
            "SELECT item_key, item_url FROM listings WHERE item_key = ?", (item_key,)
        ).fetchone()
    finally:
        conn.close()


def _seed_mixed():
    """One row per class the tool must tell apart."""
    _seed(f"mercari:{REPORTED_ID}", BROKEN_SHOP_URL)   # the bug
    _seed("mercari:m80000134329", PRIVATE_URL)         # a private listing, correct
    _seed("mercari:aXCkdR", CORRECT_SHOP_URL)          # a shop listing, already correct
    _seed("rakuten:shop1", "https://item.rakuten.co.jp/x/1/", platform="rakuten")


# ---------------------------------------------------------------------------
# Classification: the decision the whole tool rests on
# ---------------------------------------------------------------------------

def test_a_shop_id_at_the_item_path_is_a_candidate():
    """The reported row, classified. This is the tool's reason to exist."""
    row = {"item_key": f"mercari:{REPORTED_ID}", "item_url": BROKEN_SHOP_URL}

    verdict = repair.classify_row(row)

    assert verdict["verdict"] == repair.REPAIR
    assert verdict["new_url"] == FIXED_SHOP_URL


def test_an_already_correct_shop_row_needs_nothing():
    """The DOM path already wrote these; touching them would be a no-op write."""
    row = {"item_key": "mercari:aXCkdR", "item_url": CORRECT_SHOP_URL}

    verdict = repair.classify_row(row)

    assert verdict["verdict"] == repair.ALREADY_CORRECT
    assert verdict["new_url"] == CORRECT_SHOP_URL


def test_a_private_item_row_needs_nothing():
    row = {"item_key": "mercari:m80000134329", "item_url": PRIVATE_URL}

    verdict = repair.classify_row(row)

    assert verdict["verdict"] == repair.ALREADY_CORRECT


@pytest.mark.parametrize(
    "row",
    [
        {"item_key": "mercari:" + REPORTED_ID, "item_url": ""},
        {"item_key": "mercari:" + REPORTED_ID, "item_url": None},
        {"item_key": "mercari:x", "item_url": "https://item.rakuten.co.jp/x/1/"},
        {"item_key": "mercari:x", "item_url": "not a url at all"},
        {"item_key": "mercari:x", "item_url": "https://jp.mercari.com/search?keyword=x"},
    ],
)
def test_a_row_it_cannot_classify_is_reported_not_skipped(row):
    """(d) The card's refusal: an unreadable row is COUNTED as such, never dropped."""
    verdict = repair.classify_row(row)

    assert verdict["verdict"] == repair.UNCLASSIFIED
    assert verdict["new_url"] is None


def test_the_classification_shares_the_scrapers_rule():
    """The tool must not have a second opinion about what a shop id looks like."""
    from scrapers import mercari as mercari_scraper

    for item_id in (REPORTED_ID, "m80000134329", "aXCkdR"):
        expected = mercari_scraper.mercari_item_url(item_id)
        verdict = repair.classify_row({
            "item_key": f"mercari:{item_id}",
            "item_url": f"https://jp.mercari.com/item/{item_id}",
        })
        assert verdict["new_url"] == expected


# ---------------------------------------------------------------------------
# The dry run: it reports, and it changes nothing
# ---------------------------------------------------------------------------

def test_the_dry_run_reports_the_candidate_and_writes_nothing(temp_db, capsys):
    """(d) The default invocation prints the row it would fix and its would-be URL."""
    _seed_mixed()
    before = _row_of(temp_db, f"mercari:{REPORTED_ID}")

    assert repair.main([]) == 0

    printed = capsys.readouterr().out
    assert "dry run: nothing changed" in printed
    # The evidence is on screen: the key, the broken URL and the one it would write.
    assert f"mercari:{REPORTED_ID}" in printed
    assert BROKEN_SHOP_URL in printed
    assert FIXED_SHOP_URL in printed
    assert _row_of(temp_db, f"mercari:{REPORTED_ID}") == before


def test_the_measurement_opens_the_file_read_only(temp_db, monkeypatch):
    """The dry run's connection cannot write, so a mistake in it cannot reach the volume.

    `probe_single_word_aliases.py`'s rule: the measurement half of a tool opens a `mode=ro`
    URI. This pins it by making a write through the same handle raise.
    """
    _seed_mixed()

    conn = repair.connect_read_only()

    with pytest.raises(sqlite3.OperationalError):
        conn.execute("UPDATE listings SET item_url = 'x'")
    conn.close()


def test_the_dry_run_counts_every_class(temp_db, capsys):
    """The counts the card asks for: candidates, already correct, unclassifiable."""
    _seed_mixed()
    _seed("mercari:blank", "")

    assert repair.main([]) == 0

    printed = capsys.readouterr().out
    assert "1 row(s) would be rewritten" in printed          # the shop-id row
    assert "2 row(s) are already correct" in printed          # private + correct shop
    assert "1 row(s) could not be classified" in printed      # the blank URL
    # And the unclassifiable row is named, not just counted.
    assert "mercari:blank" in printed


def test_the_dry_run_never_reaches_the_swapper(temp_db, monkeypatch):
    """Nothing on the dry-run path calls the write, whatever the candidate count.

    The test above proves the rows survive; this one proves *why*: the guarantee does not
    depend on the candidate list happening to be empty.
    """
    _seed_mixed()
    writes = []
    monkeypatch.setattr(repair, "rewrite_urls", lambda pairs: (writes.append(list(pairs)), 0)[1])

    repair.main([])

    assert writes == []


# ---------------------------------------------------------------------------
# --apply: the URL moves, the identity does not
# ---------------------------------------------------------------------------

def test_apply_writes_the_url_and_leaves_the_key_alone(temp_db, capsys):
    """(c)+(d) The one thing `--apply` must never do: rewrite `item_key`.

    If it did, `upsert_listing()` would see a new key on the next sweep and INSERT a second
    row for every item -- the data loss this tool would cause instead of the dead link.
    """
    _seed_mixed()
    key_before, url_before = _row_of(temp_db, f"mercari:{REPORTED_ID}")
    assert url_before == BROKEN_SHOP_URL

    assert repair.main(["--apply"]) == 0

    key_after, url_after = _row_of(temp_db, key_before)
    assert url_after == FIXED_SHOP_URL
    assert key_after == key_before == f"mercari:{REPORTED_ID}"


def test_apply_leaves_an_already_correct_row_alone(temp_db):
    """The shop row the DOM path wrote correctly and the private row are untouched."""
    _seed_mixed()

    repair.main(["--apply"])

    assert _row_of(temp_db, "mercari:aXCkdR") == ("mercari:aXCkdR", CORRECT_SHOP_URL)
    assert _row_of(temp_db, "mercari:m80000134329") == (
        "mercari:m80000134329", PRIVATE_URL
    )


def test_apply_never_touches_another_platform(temp_db):
    """A `rakuten:` row is not this tool's business, whatever it holds."""
    _seed_mixed()
    rakuten_url = "https://item.rakuten.co.jp/x/1/"

    repair.main(["--apply"])

    assert _row_of(temp_db, "rakuten:shop1") == ("rakuten:shop1", rakuten_url)


def test_apply_reports_the_row_it_could_not_classify(temp_db, capsys):
    """(d) An unclassifiable row survives `--apply` and is named in the output."""
    _seed("mercari:blank", "")

    assert repair.main(["--apply"]) == 0

    printed = capsys.readouterr().out
    assert "could not be classified" in printed
    assert "mercari:blank" in printed
    assert _row_of(temp_db, "mercari:blank") == ("mercari:blank", "")


def test_apply_is_idempotent(temp_db, capsys):
    """A second `--apply` finds nothing, and says so rather than erroring."""
    _seed_mixed()

    repair.main(["--apply"])
    capsys.readouterr()
    assert repair.main(["--apply"]) == 0

    printed = capsys.readouterr().out
    assert "0 row(s) would be rewritten" in printed


def test_the_probe_count_and_the_apply_count_are_the_same_number(temp_db):
    """The measurement is the plan: what the dry run promises is what `--apply` does.

    A tool whose preview and whose write disagree is worse than no tool, because the operator
    approved a number that did not describe the change.
    """
    _seed_mixed()
    rows = repair.collect_rows()

    promised = [row for row in rows if repair.classify_row(row)["verdict"] == repair.REPAIR]
    assert len(promised) == 1

    report = repair.analyse(rows)
    assert report["would_repair"] == 1
    assert repair.main(["--apply"]) == 0
    assert _row_of(temp_db, f"mercari:{REPORTED_ID}")[1] == FIXED_SHOP_URL



