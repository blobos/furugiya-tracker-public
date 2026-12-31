#!/usr/bin/env python3
"""T48 measurement -- which stored `brand_name` labels the catalogue cannot name.

**Read-only.** This tool never writes to the database: no `upsert_*`, no
`DELETE`, no `init_db`. It is §T48's read-only probe, the counterpart of
`tools/probe_alias_leaks.py` (§T47).

The question (2026-11-11 report, *"consignment stores aren't showing listings for
many sub-brands despite number shown"*): the feed's pill count is honest, but the
rows are filed under a spelling no brand filter and no `brands` row recognises.
This tool counts those rows and sorts them into the three buckets a backfill
decision needs:

    mappable     the label is a catalogue brand written differently
                 ('commedesgarcons', 'コムデギャルソン', 'johnlawrencesullivan')
                 -> re-filing them needs no catalogue change
    unknown      a plausible brand the catalogue does not carry ('brandx' -- a
                 storefront label; 'commedes' -- truncated)
                 -> needs a catalogue row or an alias, and a human decides
    junk         not a brand at all (a store's category *keyword*; 'Mercari
                 Search' -- the site's own name)
                 -> file under `Unresolved`, never as a brand

The same question is asked with `worker.resolve_stored_brand()` -- the writer's own
function -- so "mappable" means exactly "what a re-sweep would file it under", not
a second opinion.

Usage (from the app directory, inside the image):

    docker compose run --rm --entrypoint python worker tools/probe_brand_labels.py
    docker compose run --rm --entrypoint python worker tools/probe_brand_labels.py --show 20

Exit code is always 0: this is a measurement, not a gate.

Nothing is rewritten here. A backfill is a separate card (§T48's *Out of scope*).
"""
import argparse
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

# `python tools/probe_brand_labels.py` puts `tools/` on sys.path, not the app
# directory; bootstrap it first (same trick as triage.py / probe_alias_leaks.py).
PYTHON_APP_DIR = Path(__file__).resolve().parent.parent
if str(PYTHON_APP_DIR) not in sys.path:
    sys.path.insert(0, str(PYTHON_APP_DIR))

from database import DB_PATH, get_brands, get_connection  # noqa: E402
from scrapers.base import (  # noqa: E402
    UNRESOLVED_BRAND,
    _has_japanese,
    brand_candidates,
)
from worker import resolve_stored_brand  # noqa: E402

MAPPABLE = "mappable"
UNKNOWN = "unknown"
JUNK = "junk"
BUCKETS = (MAPPABLE, UNKNOWN, JUNK)


def classify(label: str, brand_catalogue: Sequence[Dict[str, Any]]) -> str:
    """`mappable` / `unknown` / `junk` for one stored label -- pure.

    - **mappable**: the writer could name it with no target to fall back on, i.e.
      `resolve_stored_brand(label, "", catalogue)` is not `Unresolved`. That is the
      write path's own question, so the two cannot drift.
    - **junk**: nothing could be named *and* the label is another kind of thing --
      a store's search keyword rather than a brand name (a category one curated
      row uses as its keyword), or a marketplace's own name. Only a *Japanese*
      keyword is junk evidence: an ASCII keyword is a real spelling, so a label
      that matched one and still failed is a different problem.
    - **unknown**: everything left -- a plausible brand the catalogue is missing.
    """
    if resolve_stored_brand(label, "", brand_catalogue) != UNRESOLVED_BRAND:
        return MAPPABLE
    wanted = (label or "").strip().lower()
    if not wanted:
        return JUNK
    for brand in brand_catalogue:
        keyword = str(brand.get("keyword") or "").strip()
        if keyword and _has_japanese(keyword) and keyword.lower() == wanted:
            return JUNK
    if "search" in wanted:
        return JUNK
    return UNKNOWN


def scan(brand_filter: str = "") -> Dict[str, Any]:
    """Every stored `brand_name` outside the catalogue, counted. Read-only.

    One grouped read of `listings`; nothing else touches the database. A row counts
    as unmatched when its `brand_name` is not exactly a `brands.name` -- the same
    test the feed's brand grouping applies, which is what made the number and the
    listings disagree.
    """
    catalogue = get_brands(only_active=False)
    catalogue_names = {str(b.get("name") or "") for b in catalogue}
    wanted = brand_filter.strip().lower()

    with get_connection() as conn:
        counts = conn.execute(
            "SELECT platform, brand_name, COUNT(*) AS n FROM listings "
            "GROUP BY platform, brand_name ORDER BY platform, n DESC"
        ).fetchall()

    total_rows = sum(int(row["n"]) for row in counts)
    unmatched_rows = 0
    per_label: Dict[str, Dict[str, Any]] = {}
    per_platform: Dict[str, Counter] = defaultdict(Counter)
    totals: Counter = Counter()

    for row in counts:
        label = str(row["brand_name"] or "")
        platform = str(row["platform"] or "?")
        count = int(row["n"])
        if label in catalogue_names:
            continue
        unmatched_rows += count
        if wanted and wanted not in label.lower():
            continue
        entry = per_label.get(label)
        if entry is None:
            entry = per_label[label] = {
                "label": label,
                "bucket": classify(label, catalogue),
                "rows": 0,
                "platforms": Counter(),
                "would_file_as": sorted(brand_candidates(label, catalogue)),
            }
        entry["rows"] += count
        entry["platforms"][platform] += count
        per_platform[platform][entry["bucket"]] += count
        totals[entry["bucket"]] += count

    return {
        "db": str(DB_PATH),
        "rows": total_rows,
        "unmatched_rows": unmatched_rows,
        "labels": len(per_label),
        "per_label": per_label,
        "per_platform": per_platform,
        "totals": totals,
    }


def _print_report(result: Dict[str, Any], show: int) -> None:
    total_rows = result["rows"]
    unmatched = result["unmatched_rows"]
    pct = (100.0 * unmatched / total_rows) if total_rows else 0.0

    print(f"db: {result['db']}")
    print(f"listings scanned: {total_rows}")
    print(f"distinct labels outside the catalogue: {result['labels']}")
    print(f"rows whose brand_name is not a catalogue name: {unmatched}  ({pct:.2f}% of {total_rows})")
    print()
    print("the three counts (§T48 card):")
    for bucket in BUCKETS:
        print(f"  {bucket:<9} {result['totals'].get(bucket, 0):6d} row(s)")
    print()
    print(f"  {'platform':<14} {'rows':>6s} {'mappable':>9s} {'unknown':>8s} {'junk':>6s}")
    if not result["per_platform"]:
        print("  (none)")
    for platform, counter in sorted(result["per_platform"].items()):
        print(
            f"  {platform:<14} {sum(counter.values()):6d} {counter.get(MAPPABLE, 0):9d} "
            f"{counter.get(UNKNOWN, 0):8d} {counter.get(JUNK, 0):6d}"
        )
    for bucket in BUCKETS:
        labels = sorted(
            (entry for entry in result["per_label"].values() if entry["bucket"] == bucket),
            key=lambda entry: -entry["rows"],
        )
        print()
        print(f"{bucket} ({len(labels)} label(s)):")
        if not labels:
            print("  (none)")
        limit = show or 15
        for entry in labels[:limit]:
            would = ", ".join(entry["would_file_as"]) or "-"
            print(f"  {entry['label']:<28} {entry['rows']:6d}  -> {would}")
        if len(labels) > limit:
            print(f"  … {len(labels) - limit} more (--show N)")


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--brand", default="", help="only labels containing this text")
    parser.add_argument("--show", type=int, default=0, help="print up to N labels per class")
    args = parser.parse_args(argv)

    _print_report(scan(args.brand), args.show)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())