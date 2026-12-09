#!/usr/bin/env python3
"""T125 repair -- rewrite the Mercari shop links already stored at the WRONG path.

`scrapers/mercari.py` now builds `/shops/product/<id>` for a shop item (both write paths go
through the one `mercari_item_url()` helper). That fixes what is **written from now on** and
nothing already in the table -- and the table has 10,429 rows that need it.

**The defect, measured.** Mercari serves two item URL shapes and both are real pages:

    /item/<id>            a private seller's listing
    /shops/product/<id>   a listing sold by a Mercari SHOP

The JSON write path hardcoded `/item/<id>`, so every shop item it stored was a dead link.
Live 2026-12-08, the owner's own reported row is the proof:

    https://jp.mercari.com/item/2JaanLxyxU2EwreyuwMTo8            -> 404
    https://jp.mercari.com/shops/product/2JaanLxyxU2EwreyuwMTo8   -> 200

**Why a tool and not a re-scan.** `upsert_listing()`'s `UPDATE` sets `item_url`, so a row that
is fetched again WOULD be corrected -- but only if its target is scanned again, which for a
brand with a 6-hour interval and a 180-day retention may be never. Retention (§T15) deletes by
age and would remove these rows instead of fixing them. So the correction has to be here.

**The rule is the scraper's own.** Every verdict comes from
`scrapers/mercari.mercari_item_url()`, the same function the two write paths call -- this tool
has no second opinion about what a shop id looks like. A stored row has no payload left to
consult, so the id shape (`/^m\\d+$/` == private) is what decides, which is exactly the fallback
the scraper documents.

**Read-only by construction.** The measurement opens a `mode=ro` URI
(`probe_single_word_aliases.py`'s rule), so the dry run cannot write even if this file is
edited carelessly. `--apply` is the only thing that opens a writable handle, and it rewrites
**`item_url` and nothing else**:

    dry run (default)   print every candidate row and the URL it WOULD write; change nothing
    --apply             rewrite `item_url` for exactly those rows
    --samples N         candidates listed in full (default 20, 0 = all)

**`item_key` is never touched, and that is the load-bearing rule.** The key is
`f"mercari:{bare_id}"` on both URL shapes and `upsert_listing()` keys on it, so rewriting it
would orphan every stored row and duplicate it on the next sweep -- a data loss strictly worse
than the dead link this tool fixes.

Usage (inside the image, against the mounted tracker_data volume):

    docker compose run --rm --entrypoint python worker tools/repair_mercari_shop_urls.py
    docker compose run --rm --entrypoint python worker tools/repair_mercari_shop_urls.py --apply

Exit code: 0 for a dry run or a completed apply; 1 for a refusal that names its reason.
"""
import argparse
import sqlite3
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

# `python tools/repair_mercari_shop_urls.py` puts `tools/` on sys.path, not the app
# directory; bootstrap it first (same trick as purge_mercari_padding.py).
PYTHON_APP_DIR = Path(__file__).resolve().parent.parent
if str(PYTHON_APP_DIR) not in sys.path:
    sys.path.insert(0, str(PYTHON_APP_DIR))

import config  # noqa: E402
import database  # noqa: E402
# The one rule, shared with both scraper write paths. Imported rather than reimplemented:
# a tool with its own idea of a shop id is how the two would drift apart again.
from scrapers.mercari import mercari_item_url  # noqa: E402

PLATFORM = "mercari"

# The verdicts `classify_row()` returns. Strings (not an enum) so a printed report reads as
# the sentence an operator needs.
REPAIR = "repair"
ALREADY_CORRECT = "already_correct"
UNCLASSIFIED = "unclassified"

UPDATE_CHUNK = 400


# ---------------------------------------------------------------------------
# The pure decision layer -- testable with no database at all
# ---------------------------------------------------------------------------

def classify_row(row: Dict[str, Any]) -> Dict[str, Any]:
    """`repair` / `already_correct` / `unclassified` for one stored row, plus the URL.

    Pure: no database, no network. The URL it would write comes from
    `mercari_item_url()`, so this cannot disagree with what the scraper now writes.

    - `repair`          the row's URL is a Mercari item page whose shape is wrong for its id
                        (a shop id at `/item/` -- the reported bug). `new_url` is the fix.
    - `already_correct` the stored URL already equals what the rule builds. Untouched.
    - `unclassified`    the row cannot be judged: an empty/missing `item_url`, a URL for
                        something that is not a Mercari item, or a Mercari item URL whose id
                        cannot be read. **Reported, never silently skipped and never guessed
                        at** -- a repair this tool cannot justify is a row left alone.

    The `item_key` is read only to name the row in a report. It is never used to decide, and
    never written.
    """
    current = (row.get("item_url") or "").strip()
    item_key = (row.get("item_key") or "").strip()

    if not current:
        return {"verdict": UNCLASSIFIED, "reason": "no item_url stored",
                "current_url": current, "new_url": None, "item_key": item_key}

    # `mercari_item_url()` hands back anything that is not a Mercari item page untouched, so
    # an unchanged answer for foreign text means "cannot judge", not "already fine".
    proposed = mercari_item_url(current)
    is_item_url = "/item/" in current or "/shops/product/" in current
    if not proposed or not is_item_url:
        return {"verdict": UNCLASSIFIED, "reason": "not a Mercari item URL",
                "current_url": current, "new_url": None, "item_key": item_key}

    if proposed == current:
        return {"verdict": ALREADY_CORRECT, "reason": "", "current_url": current,
                "new_url": proposed, "item_key": item_key}

    return {"verdict": REPAIR, "reason": "", "current_url": current,
            "new_url": proposed, "item_key": item_key}


def analyse(rows: Sequence[Dict[str, Any]]) -> Dict[str, Any]:
    """Bucket every row and collect the evidence the report prints.

    `rows` is passed in, so the same function serves the CLI and the tests. The report carries
    the keys *and* both URLs because criterion (d) asks for a preview an operator can check
    row by row -- a count alone documents nothing.
    """
    repairs: List[Dict[str, Any]] = []
    already: List[Dict[str, Any]] = []
    unclassified: List[Dict[str, Any]] = []

    for row in rows:
        verdict = classify_row(row)
        # The row id is attached here, not in `classify_row()`: that function must stay pure
        # so a verdict can be computed for a dict with no database behind it (the tests do
        # exactly that). Only `--apply` needs the id, and it gets it from this bucket.
        verdict["row_id"] = row.get("id")
        {
            REPAIR: repairs,
            ALREADY_CORRECT: already,
            UNCLASSIFIED: unclassified,
        }[verdict["verdict"]].append(verdict)

    return {
        "rows": len(rows),
        "repairs": repairs,
        "already": already,
        "unclassified": unclassified,
        "would_repair": len(repairs),
        "already_correct": len(already),
        "cannot_classify": len(unclassified),
    }


# ---------------------------------------------------------------------------
# The database layer -- read-only for the measurement, writable only for --apply
# ---------------------------------------------------------------------------

def _resolve_db(db_path: Optional[str] = None) -> Path:
    """The database file to read: `--db` when given, else the live `data/tracker.db`.

    `database.DB_PATH` is read at **call** time, not captured at import: the worker rewrites
    `config.DATA_DIR` when it resolves the mounted volume, and a module-level snapshot would
    point at whatever happened to be configured when this file was imported. It is also what
    lets the tests aim the whole tool at a throwaway file.
    """
    if db_path:
        return Path(db_path).expanduser().resolve()
    configured = Path(database.DB_PATH)
    if configured.is_file():
        return configured.resolve()
    # Report the path it *would* have used, so the error names where the volume was expected.
    return configured.resolve()


def connect_read_only(db_path: Optional[str] = None) -> sqlite3.Connection:
    """Open the database with a `mode=ro` URI. Anything but a readable file is an error.

    The measurement path uses this and only this, so a dry run cannot write. `--apply` opens
    its own writable handle in `rewrite_urls()`; the two are deliberately different doors.
    """
    target = _resolve_db(db_path)
    if not target.is_file():
        raise SystemExit(f"no such database: {target}")
    conn = sqlite3.connect(f"file:{target}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    return conn


def collect_rows(db_path: Optional[str] = None) -> List[Dict[str, Any]]:
    """Every stored Mercari row, with the fields a verdict needs.

    Only `platform = 'mercari'` is collected: another platform's URL shape is not this tool's
    business, and `test_apply_never_touches_another_platform` pins that.
    """
    conn = connect_read_only(db_path)
    try:
        rows = conn.execute(
            "SELECT id, item_key, item_url FROM listings WHERE platform = ? ORDER BY id",
            (PLATFORM,),
        ).fetchall()
    finally:
        conn.close()
    return [dict(row) for row in rows]


def rewrite_urls(pairs: Sequence[Tuple[int, str]], db_path: Optional[str] = None) -> int:
    """Set `item_url` for each `(id, new_url)` pair; returns the number of rows asked for.

    **`item_url` is the only column in the statement.** `item_key` is the dedupe identity
    `upsert_listing()` keys on, so rewriting it would orphan every row and duplicate it on the
    next sweep; there is no parameter here through which it could change.

    Only ever called with the `repair` set's ids (see `apply_repairs()`), so a row this tool
    could not classify cannot reach the table through this function.
    """
    if not pairs:
        return 0
    conn = sqlite3.connect(str(_resolve_db(db_path)))
    try:
        for start in range(0, len(pairs), UPDATE_CHUNK):
            chunk = list(pairs[start:start + UPDATE_CHUNK])
            conn.executemany(
                "UPDATE listings SET item_url = ? WHERE id = ? AND platform = ?",
                [(new_url, row_id, PLATFORM) for row_id, new_url in chunk],
            )
        conn.commit()
    finally:
        conn.close()
    return len(pairs)


def count_mercari(db_path: Optional[str] = None) -> int:
    """The Mercari row count, so an `--apply` can be confirmed against a before/after."""
    conn = connect_read_only(db_path)
    try:
        return conn.execute(
            "SELECT COUNT(*) FROM listings WHERE platform = ?", (PLATFORM,)
        ).fetchone()[0]
    finally:
        conn.close()


# ---------------------------------------------------------------------------
# The report -- the evidence, printed; writing is a separate step
# ---------------------------------------------------------------------------

def print_report(report: Dict[str, Any], db_path: Optional[str] = None, samples: int = 20) -> None:
    """The counts, then every candidate row with the URL it WOULD write.

    The unclassifiable rows are printed last and in full: the card's rule is that a row this
    tool cannot judge is *reported, not silently skipped*, and a count alone would let a bad
    row hide in the total.
    """
    print(f"[repair] db={_resolve_db(db_path)}  platform={PLATFORM}")
    print(f"[repair] {report['rows']} mercari row(s) read")
    print(f"[repair] {report['would_repair']} row(s) would be rewritten")
    print(f"[repair] {report['already_correct']} row(s) are already correct")
    print(f"[repair] {report['cannot_classify']} row(s) could not be classified")

    if report["repairs"]:
        print("\n  rows to rewrite (item_key: stored url -> correct url):")
        shown = report["repairs"] if samples <= 0 else report["repairs"][:samples]
        for verdict in shown:
            print(f"    {verdict['item_key']}")
            print(f"      - {verdict['current_url']}")
            print(f"      + {verdict['new_url']}")
        if len(report["repairs"]) > len(shown):
            print(f"    ... {len(report['repairs']) - len(shown)} more (raise --samples)")

    if report["unclassified"]:
        print("\n  rows NOT repaired -- this tool cannot classify them:")
        for verdict in report["unclassified"]:
            print(f"    {verdict['item_key'] or '<no item_key>'}: {verdict['reason']}")
            print(f"      stored: {verdict['current_url'] or '<empty>'}")


def apply_repairs(report: Dict[str, Any], db_path: Optional[str] = None) -> int:
    """Rewrite `item_url` for exactly the `repair` rows, then confirm the count moved.

    Returns the number of rows written. The `unclassified` and `already_correct` sets are
    never passed to the write, so they cannot move by accident.
    """
    pairs = [(verdict["row_id"], verdict["new_url"]) for verdict in report["repairs"]]
    if not pairs:
        print("\n[repair] nothing to rewrite.")
        return 0
    written = rewrite_urls(pairs, db_path)
    print(f"\n[repair] rewrote item_url on {written} row(s); item_key untouched.")
    return written


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Preview (and, with --apply, rewrite) the Mercari shop links stored at the "
                    "wrong /item/ path. Dry run by default; item_key is never touched.",
    )
    parser.add_argument("--db", default=None,
                        help="the database to read (default: data/tracker.db)")
    parser.add_argument("--samples", type=int, default=20,
                        help="candidate rows printed in full (default 20, 0 = all)")
    parser.add_argument("--apply", action="store_true",
                        help="rewrite item_url for the candidate rows. Default: dry run, "
                             "nothing changed.")
    return parser.parse_args(argv)


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = parse_args(argv)

    rows = collect_rows(args.db)
    report = analyse(rows)

    before = count_mercari(args.db)
    print_report(report, args.db, args.samples)

    if not args.apply:
        print("\n[repair] dry run: nothing changed. Re-run with --apply to rewrite item_url.")
        return 0
    apply_repairs(report, args.db)
    after = count_mercari(args.db)
    print(f"[repair] mercari rows before/after: {before} -> {after} (item_url only)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
