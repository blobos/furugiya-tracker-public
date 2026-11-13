#!/usr/bin/env python3
"""T47 measurement -- how many stored rows the pre-T47 matcher let through.

**Read-only.** This tool never writes to the database: no `upsert_*`, no
`DELETE`, no `init_db`. It is the (g) acceptance item of TASKS.md §T47: before
anyone purges anything, know how much there is.

The question it answers, per platform and per brand: *which stored rows would
the pre-T47 matcher keep, and the current one drop?* That set is exactly the
class the report named -- a title where the brand alias appears as a fragment
of a longer Latin word (a spaced product phrase collapsing into one letter-run).

Usage (from the app directory, inside the image):

    docker compose run --rm --entrypoint python worker tools/probe_alias_leaks.py
    docker compose run --rm --entrypoint python worker tools/probe_alias_leaks.py --brand "Mihara Yasuhiro"
    docker compose run --rm --entrypoint python worker tools/probe_alias_leaks.py --show 20

Exit code is always 0: this is a measurement, not a gate.

Nothing is purged here. A purge is a separate card (§T47's *Out of scope*).
"""
import argparse
import sys
from collections import Counter
from pathlib import Path
from typing import Any, Dict, List, Sequence

# `python tools/probe_alias_leaks.py` puts `tools/` on sys.path, not the app
# directory; bootstrap it first (same trick as triage.py / purge_offbrand.py).
PYTHON_APP_DIR = Path(__file__).resolve().parent.parent
if str(PYTHON_APP_DIR) not in sys.path:
    sys.path.insert(0, str(PYTHON_APP_DIR))

from database import DB_PATH, get_brands, get_connection  # noqa: E402
from scrapers.base import (  # noqa: E402
    SHORT_ALIAS_LENGTH,
    _is_latin_alias,
    _latin_alias_hits_false_friend,
    _title_tokens,
    brand_aliases,
    matches_brand_aliases,
    normalize_match_text,
)


def _pre_t47_match(title: str, aliases: Sequence[str]) -> bool:
    """The matcher exactly as it shipped before §T47.

    Kept here as the control: an alias of SHORT_ALIAS_LENGTH+ characters matched
    as a plain substring of the collapsed title, whatever the script. Reproducing
    it (rather than remembering it) is what makes "this row is a T47 leak" a
    measured claim instead of an opinion.
    """
    if not aliases:
        return True
    haystack = normalize_match_text(title)
    if not haystack:
        return False
    tokens = set(_title_tokens(title))
    for alias in aliases:
        normalised = normalize_match_text(alias) or alias
        if not normalised:
            continue
        if len(normalised) >= SHORT_ALIAS_LENGTH:
            if normalised in haystack:
                return True
        elif normalised in tokens:
            return True
    return False


def _leaking_alias(title: str, aliases: Sequence[str]) -> str:
    """The alias to blame, when the **whole list's** verdict flips under T47.

    The row-level question is what matters: would today's gate still keep this
    row? So the verdict is compared over the full alias list, never per alias --
    a title that is correctly hit by the kana spelling while the Latin alias alone
    would have leaked is *not* a leak. When the verdict does flip, the first Latin alias
    whose own verdict flipped is the one worth printing.
    """
    if not _pre_t47_match(title, aliases):
        return ""
    if matches_brand_aliases(title, aliases):
        return ""
    for alias in aliases:
        normalised = normalize_match_text(alias) or alias
        if not _is_latin_alias(normalised):
            continue
        if _pre_t47_match(title, [normalised]) and not matches_brand_aliases(title, [normalised]):
            return alias
    return aliases[0]


def _false_friend_alias(title: str, aliases: Sequence[str]) -> str:
    """The alias whose match came from a `FALSE_FRIEND_WORDS` entry.

    This is the half of the measurement a purge is allowed to act on: the alias
    is hiding inside another brand's word ("DOUBLE TAKE", "DOUBLE TAILORED",
    "DOUBLETRACK"), which is what §T47 was opened for. It is deliberately NOT
    "the alias was a prefix of a longer word" -- that test also matches
    `MASUBOYS`, `DEVOAHooded` and `ANCELLMDENIM`, which are genuine rows, and
    the first T47 shape was reverted for exactly that reason.
    """
    haystack = normalize_match_text(title)
    for alias in aliases:
        normalised = normalize_match_text(alias) or alias
        if not _is_latin_alias(normalised) or not normalised:
            continue
        if normalised in haystack and _latin_alias_hits_false_friend(normalised, haystack):
            return alias
    return ""


def _brand_alias_map(brands: Sequence[Dict[str, Any]]) -> Dict[str, List[str]]:
    """`brand_name` as stored -> its alias list, keyed lower-case too."""
    out: Dict[str, List[str]] = {}
    for brand in brands:
        aliases = brand_aliases(
            name=brand.get("name") or "",
            japanese_name=brand.get("japanese_name") or "",
            keyword=brand.get("keyword") or "",
            extra=brand.get("aliases") or "",
        )
        if not aliases:
            continue
        out[brand.get("name") or ""] = aliases
        out[(brand.get("name") or "").lower()] = aliases
    return out


def scan(brand_filter: str = "") -> Dict[str, Any]:
    """Count leaked rows per platform and per stored `brand_name`. Read-only."""
    alias_map = _brand_alias_map(get_brands(only_active=False))
    wanted = brand_filter.strip().lower()

    per_platform: Counter = Counter()
    per_brand: Counter = Counter()
    glued_brand: Counter = Counter()
    samples: Dict[str, List[str]] = {}
    glued_samples: Dict[str, List[str]] = {}
    totals = {"rows": 0, "leaks": 0, "glued": 0, "no_alias": 0, "skipped": 0}

    with get_connection() as conn:
        rows = conn.execute(
            "SELECT platform, brand_name, title FROM listings ORDER BY platform, brand_name"
        ).fetchall()

    for row in rows:
        totals["rows"] += 1
        brand_name = row["brand_name"] or ""
        if wanted and wanted not in brand_name.lower():
            totals["skipped"] += 1
            continue
        aliases = alias_map.get(brand_name) or alias_map.get(brand_name.lower())
        if not aliases:
            totals["no_alias"] += 1
            continue
        title = row["title"] or ""
        hit = _leaking_alias(title, aliases)
        if not hit:
            continue
        totals["leaks"] += 1
        per_platform[row["platform"] or "?"] += 1
        per_brand[brand_name] += 1
        bucket = samples.setdefault(brand_name, [])
        if len(bucket) < 3:
            bucket.append(f"[{row['platform']}] {hit}: {title}")

        # Second bucket: which false-friend word the alias was hiding in, so a
        # purge can act brand by brand instead of on a bare count.
        if _false_friend_alias(title, aliases):
            totals["glued"] += 1
            glued_brand[brand_name] += 1
            glued_bucket = glued_samples.setdefault(brand_name, [])
            if len(glued_bucket) < 3:
                glued_bucket.append(f"[{row['platform']}] {title}")

    return {
        "db": str(DB_PATH),
        "totals": totals,
        "per_platform": per_platform,
        "per_brand": per_brand,
        "glued_brand": glued_brand,
        "samples": samples,
        "glued_samples": glued_samples,
    }


def _print_report(result: Dict[str, Any], show: int) -> None:
    totals = result["totals"]
    rows = totals["rows"]
    leaks = totals["leaks"]
    pct = (100.0 * leaks / rows) if rows else 0.0

    print(f"db: {result['db']}")
    print(f"listings scanned: {rows}")
    print(f"rows filed under a brand with no aliases (cannot be judged): {totals['no_alias']}")
    print(f"T47 leaks (pre-T47 kept, current matcher drops): {leaks}  ({pct:.2f}% of {rows})")
    print()
    print(f"  of those, hiding inside a known FALSE-FRIEND word: {totals['glued']}")
    print()
    print("per platform:")
    if not result["per_platform"]:
        print("  (none)")
    for platform, count in result["per_platform"].most_common():
        print(f"  {platform:<16} {count}")
    print()
    print("per stored brand_name:")
    if not result["per_brand"]:
        print("  (none)")
    for brand, count in result["per_brand"].most_common(20):
        print(f"  {brand:<32} {count}")
    if show:
        print()
        print(f"sample titles (up to {show} brands, 3 rows each):")
        for brand, titles in list(result["samples"].items())[:show]:
            print(f"  {brand}:")
            for title in titles:
                print(f"    {title}")
        print()
        print("false-friend rows per brand (what a purge may act on):")
        if not result["glued_brand"]:
            print("  (none)")
        for brand, count in result["glued_brand"].most_common(15):
            print(f"  {brand:<28} {count}")
            for title in result["glued_samples"].get(brand, [])[:2]:
                print(f"      {title}")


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
