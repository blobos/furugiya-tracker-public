#!/usr/bin/env python3
"""T49 measurement -- how many **stored** mercari rows the keyword gate would drop.

**Read-only.** No `upsert_*`, no `DELETE`, no `init_db`, no purge. It answers one
question before anything is deleted: *of the mercari rows already in the table,
which ones would today's extraction-time gate (`scrapers/mercari.filter_keyword_cards`,
i.e. `matches_brand_aliases()` on the card title) have refused?*

Two things it deliberately does NOT do:

- **It does not pretend to know which rows came from a keyword target.** The
  `listings` table has no target column, so a stored row cannot be traced to the
  URL that fetched it. What it can do is say how much of each brand was fetched by
  a keyword target *at all* (`targets`), and report the two bounds: rows the gate
  would drop (the upper bound, what a purge of keyword-only rows could remove) and
  rows on brands that have **no** keyword target (which a purge must never touch).
- **It does not decide junk from a missing alias.** A row dropped here is *not
  proof it is not the brand* -- a title may legitimately name only a line we do
  not know. `--show` prints the dropped titles so that split can be made by a
  human, brand by brand.

Usage (from the app directory, inside the image):

    docker compose run --rm --entrypoint python worker tools/probe_mercari_gate.py
    docker compose run --rm --entrypoint python worker tools/probe_mercari_gate.py --brand "Beautiful People" --show 20

Exit code is always 0: this is a measurement, not a gate.
"""
import argparse
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Dict, List

# `python tools/probe_mercari_gate.py` puts `tools/` on sys.path, not the app
# directory; bootstrap it first (same trick as probe_alias_leaks.py).
PYTHON_APP_DIR = Path(__file__).resolve().parent.parent
if str(PYTHON_APP_DIR) not in sys.path:
    sys.path.insert(0, str(PYTHON_APP_DIR))

from database import DB_PATH, get_connection  # noqa: E402
from scrapers.base import aliases_for_target, matches_brand_aliases  # noqa: E402
from scrapers.mercari import mercari_target_is_keyword  # noqa: E402


def _target_kinds(conn) -> Dict[str, Dict[str, int]]:
    """brand_name -> {"keyword": n, "facet": n} among the mercari targets."""
    kinds: Dict[str, Dict[str, int]] = defaultdict(lambda: {"keyword": 0, "facet": 0})
    rows = conn.execute(
        "SELECT t.url, COALESCE(b.name, t.label) AS brand FROM targets t "
        "LEFT JOIN brands b ON t.brand_id = b.id WHERE t.platform = 'mercari'"
    ).fetchall()
    for row in rows:
        kind = "keyword" if mercari_target_is_keyword(row["url"] or "") else "facet"
        kinds[row["brand"] or ""][kind] += 1
    return dict(kinds)


def _brand_rows(conn) -> List[Dict[str, Any]]:
    """Stored mercari rows joined to their catalog row (the fields `aliases_for_target` reads)."""
    rows = conn.execute(
        "SELECT l.brand_name, l.title, b.name AS catalog_name, b.japanese_name, "
        "b.keyword AS brand_keyword, b.aliases AS brand_aliases "
        "FROM listings l LEFT JOIN brands b ON lower(b.name) = lower(l.brand_name) "
        "WHERE l.platform = 'mercari' ORDER BY l.brand_name"
    ).fetchall()
    return [dict(r) for r in rows]


def scan(brand_filter: str = "") -> Dict[str, Any]:
    """Count, per brand and in total, the stored mercari rows the gate would drop."""
    wanted = brand_filter.strip().lower()
    per_brand: Counter = Counter()
    per_brand_total: Counter = Counter()
    samples: Dict[str, List[str]] = defaultdict(list)

    with get_connection() as conn:
        kinds = _target_kinds(conn)
        rows = _brand_rows(conn)

    totals = {"rows": 0, "judged": 0, "dropped": 0, "no_alias": 0, "skipped": 0}
    keyword_rows = {"rows": 0, "dropped": 0}

    for row in rows:
        brand = row["brand_name"] or ""
        if wanted and wanted not in brand.lower():
            totals["skipped"] += 1
            continue
        totals["rows"] += 1
        per_brand_total[brand] += 1
        aliases = aliases_for_target(row)
        if not aliases:
            totals["no_alias"] += 1
            continue
        totals["judged"] += 1
        kind = kinds.get(row["catalog_name"] or brand) or {"keyword": 0, "facet": 0}
        if kind["keyword"]:
            keyword_rows["rows"] += 1
        # The gate itself: the same function the scraper calls, not a copy of it.
        if not matches_brand_aliases(row["title"] or "", aliases):
            totals["dropped"] += 1
            per_brand[brand] += 1
            if kind["keyword"]:
                keyword_rows["dropped"] += 1
            bucket = samples[brand]
            if len(bucket) < 3:
                bucket.append(row["title"] or "")

    facet_only = [
        brand for brand, count in per_brand_total.items()
        if count
        and (kinds.get(brand) or {}).get("keyword", 0) == 0
        and (kinds.get(brand) or {}).get("facet", 0) > 0
    ]
    return {
        "db": str(DB_PATH),
        "totals": totals,
        "per_brand": per_brand,
        "per_brand_total": per_brand_total,
        "samples": samples,
        "keyword_targets": sum(1 for k in kinds.values() if k["keyword"]),
        "facet_targets": sum(1 for k in kinds.values() if k["facet"]),
        "keyword_rows": keyword_rows,
        "facet_only_brands": len(facet_only),
        "facet_only_rows": sum(per_brand_total[b] for b in facet_only),
    }


def _print_report(result: Dict[str, Any], show: int) -> None:
    totals = result["totals"]
    judged = totals["judged"]
    dropped = totals["dropped"]
    pct = (100.0 * dropped / judged) if judged else 0.0

    print(f"db: {result['db']}")
    print(
        f"mercari targets: {result['keyword_targets']} keyword, {result['facet_targets']} facet"
    )
    print(f"mercari rows scanned: {totals['rows']}  (filtered out: {totals['skipped']})")
    print(f"  joined to a brand with aliases (judgeable): {judged}")
    print(f"  filed under a brand with no aliases (cannot be judged): {totals['no_alias']}")
    print(f"rows the keyword gate would drop: {dropped}  ({pct:.1f}% of {judged})")
    print()
    print(
        "  of those, filed under a brand that HAS a keyword target somewhere: "
        f"{result['keyword_rows']['dropped']} (that brand has {result['keyword_rows']['rows']} rows)"
    )
    print(
        "  filed under a brand with ONLY facet targets (a purge must not touch these): "
        f"{result['facet_only_rows']} rows across {result['facet_only_brands']} brand(s)"
    )
    print()
    print("per stored brand_name (would drop / stored):")
    if not result["per_brand"]:
        print("  (none)")
    for brand, count in result["per_brand"].most_common(25):
        print(f"  {brand:<36} {count:>5} / {result['per_brand_total'][brand]}")
    if show:
        print()
        print(f"sample dropped titles (up to {show} brands, 3 rows each), for the alias review:")
        for brand, titles in list(result["samples"].items())[:show]:
            print(f"  {brand}:")
            for title in titles:
                print(f"    {title[:90]}")


def main(argv: List[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--brand", default="", help="only rows filed under this brand_name")
    parser.add_argument("--show", type=int, default=0, help="print sample titles for N brands")
    args = parser.parse_args(argv)

    _print_report(scan(args.brand), args.show)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())