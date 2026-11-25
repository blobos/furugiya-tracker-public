#!/usr/bin/env python3
"""T91 measurement -- what the §T69 unspaced-alias rule changes, row by row.

**Read-only.** This tool never writes to the database: it opens the copy you name
with a `mode=ro` URI, runs two SELECTs and closes. No `upsert_*`, no `DELETE`, no
`init_db`. Nothing is purged here; a purge is a separate card.

The question it answers is §T91's **acceptance**, which is deliberately not a
percentage: *which stored rows does the unspaced rule drop, and is every one of
them another brand's garment or junk?* A small count is not evidence of a correct
rule -- §T89 measured a 353-row / 0.5160 % variant whose dropped rows were all
genuine inventory. So this probe prints every dropped row with its stored brand
and its title, and the card has to inspect every one.

The verdict is the shipped matcher re-derived from its own pieces, and the control
is the same matcher with the unspaced branch removed, so "newly dropped" is a
measured flip and not an opinion (the §T62 discipline). `--add` lets a hypothetical
extra member of `UNSPACED_ALIASES` be weighed on its evidence **without editing the
module first**.

Usage (from the app directory, against a COPY -- never the live file):

    python3 tools/probe_single_word_aliases.py --db /tmp/t91.db --show 30
    python3 tools/probe_single_word_aliases.py --db /tmp/t91.db --add <alias>
    python3 tools/probe_single_word_aliases.py --db /tmp/t91.db --brand <name>

Exit code is always 0: this is a measurement, not a gate.
"""
import argparse
import sqlite3
import sys
from collections import Counter
from pathlib import Path
from typing import Any, Dict, Iterable, List, Sequence, Set

# `python tools/probe_single_word_aliases.py` puts `tools/` on sys.path, not the app
# directory; bootstrap it first (same trick as probe_alias_leaks.py).
PYTHON_APP_DIR = Path(__file__).resolve().parent.parent
if str(PYTHON_APP_DIR) not in sys.path:
    sys.path.insert(0, str(PYTHON_APP_DIR))

from scrapers.base import (  # noqa: E402
    FALSE_FRIEND_WORDS,
    SHORT_ALIAS_LENGTH,
    UNSPACED_ALIASES,
    _is_latin_alias,
    _latin_alias_hits_false_friend,
    _title_tokens,
    brand_aliases,
    normalize_match_text,
    normalize_separator_text,
)


def _connect_read_only(path: str) -> sqlite3.Connection:
    """Open `path` with a `mode=ro` URI. Anything but a readable file is an error."""
    target = Path(path).expanduser().resolve()
    if not target.is_file():
        raise SystemExit(f"no such database copy: {target}")
    return sqlite3.connect(f"file:{target}?mode=ro", uri=True)


def _brand_alias_map(brands: Iterable[sqlite3.Row]) -> Dict[str, List[str]]:
    """`brand_name` as stored -> its alias list, keyed lower-case too.

    The brands table is read here rather than through `database.get_brands()`,
    because that helper opens `DB_PATH` -- the LIVE file. This tool must be able to
    read a copy, so it does its own two SELECTs against the read-only connection.
    """
    out: Dict[str, List[str]] = {}
    for brand in brands:
        aliases = brand_aliases(
            name=brand["name"] or "",
            japanese_name=brand["japanese_name"] or "",
            keyword=brand["keyword"] or "",
            extra=brand["aliases"] or "",
        )
        if not aliases:
            continue
        out[brand["name"] or ""] = aliases
        out[(brand["name"] or "").lower()] = aliases
    return out


def _has_unbroken_occurrence(alias: str, separator_haystack: str) -> bool:
    """The matcher's unbroken-run test, re-derived here for the read-only count."""
    from scrapers.base import _SEPARATOR_MARK

    if not alias or not separator_haystack:
        return False
    start = separator_haystack.find(alias)
    while start != -1:
        if _SEPARATOR_MARK not in separator_haystack[start : start + len(alias)]:
            return True
        start = separator_haystack.find(alias, start + 1)
    return False


def _alias_matches(
    title: str, aliases: Sequence[str], unspaced: Set[str]
) -> bool:
    """`matches_brand_aliases()` as it behaves with `unspaced` as the alias set.

    Mirrors `scrapers.base._alias_matches()` one branch for one branch, with the
    unspaced set passed in instead of read from the module.
    """
    if not aliases:
        return True
    haystack = normalize_match_text(title)
    if not haystack:
        return False
    tokens = _title_tokens(title)
    separator_haystack = normalize_separator_text(title)
    for alias in aliases:
        normalised = normalize_match_text(alias) or alias
        if not normalised:
            continue
        if len(normalised) >= SHORT_ALIAS_LENGTH:
            if normalised not in haystack:
                continue
            if not _is_latin_alias(normalised):
                return True
            if normalised in unspaced and not _has_unbroken_occurrence(
                normalised, separator_haystack
            ):
                continue
            if _latin_alias_hits_false_friend(normalised, haystack):
                continue
            return True
        if normalised in tokens:
            return True
    return False


def _pre_unspaced_match(title: str, aliases: Sequence[str]) -> bool:
    """The matcher exactly as it shipped BEFORE the unspaced rule -- the control."""
    return _alias_matches(title, aliases, set())


def measure(
    db_path: str, extra_unspaced: Sequence[str] = (), brand_filter: str = ""
) -> Dict[str, Any]:
    """Rows the unspaced rule newly drops, with every title listed. Read-only."""
    conn = _connect_read_only(db_path)
    conn.row_factory = sqlite3.Row
    try:
        brands = conn.execute(
            "SELECT name, japanese_name, keyword, aliases FROM brands ORDER BY name"
        ).fetchall()
        rows = conn.execute(
            "SELECT platform, brand_name, title FROM listings ORDER BY platform, brand_name"
        ).fetchall()
    finally:
        conn.close()

    alias_map = _brand_alias_map(brands)
    unspaced = set(UNSPACED_ALIASES) | {
        normalize_match_text(alias) for alias in extra_unspaced if alias
    }
    wanted = brand_filter.strip().lower()
    per_alias: Dict[str, Counter] = {alias: Counter() for alias in unspaced}
    newly_dropped: Dict[str, List[str]] = {alias: [] for alias in unspaced}
    totals = {"rows": 0, "judged": 0, "dropped": 0, "already": 0, "newly": 0}

    for row in rows:
        totals["rows"] += 1
        brand_name = row["brand_name"] or ""
        if wanted and wanted not in brand_name.lower():
            continue
        aliases = alias_map.get(brand_name) or alias_map.get(brand_name.lower())
        if not aliases:
            continue
        totals["judged"] += 1
        title = row["title"] or ""
        # Which named alias is present in the collapsed title but never unbroken?
        separator_haystack = normalize_separator_text(title)
        normalised_title = normalize_match_text(title)
        offending = [
            alias
            for alias in unspaced
            if alias in normalised_title
            and not _has_unbroken_occurrence(alias, separator_haystack)
        ]
        if not offending:
            continue
        # Only a verdict flip counts: another alias (or occurrence) may still name it.
        if _alias_matches(title, aliases, unspaced):
            continue
        totals["dropped"] += 1
        culprit = offending[0]
        per_alias.setdefault(culprit, Counter())[brand_name] += 1
        if _pre_unspaced_match(title, aliases):
            totals["newly"] += 1
            newly_dropped.setdefault(culprit, []).append(
                f"[{row['platform']}] {brand_name}: {title}"
            )
        else:
            totals["already"] += 1

    return {
        "db": str(Path(db_path).expanduser().resolve()),
        "unspaced": sorted(unspaced),
        "false_friend_words": len(FALSE_FRIEND_WORDS),
        "totals": totals,
        "per_alias": per_alias,
        "newly_dropped": newly_dropped,
    }


def _print_report(result: Dict[str, Any], show: int) -> None:
    totals = result["totals"]
    print(f"db (read-only): {result['db']}")
    print(f"unspaced aliases measured: {', '.join(result['unspaced'])}")
    print(f"FALSE_FRIEND_WORDS entries (not changed by this probe): {result['false_friend_words']}")
    print(f"listings scanned: {totals['rows']}")
    print(f"rows filed under a brand with aliases (judged): {totals['judged']}")
    print(f"rows the unspaced rule drops: {totals['dropped']}")
    print(f"  already dropped by the false-friend deny-list (not this rule): {totals['already']}")
    print(f"  NEWLY dropped by the unspaced rule:                           {totals['newly']}")
    print()
    print("per alias / stored brand_name:")
    if not any(result["per_alias"].values()):
        print("  (none)")
    for alias, brands in result["per_alias"].items():
        print(f"  {alias}: {sum(brands.values())}")
        for brand, count in brands.most_common():
            print(f"    {brand:<32} {count}")
    print()
    for alias, titles in result["newly_dropped"].items():
        if not titles:
            continue
        print(f"EVERY row newly dropped by `{alias}` ({len(titles)}):")
        shown = titles if show <= 0 else titles[:show]
        for title in shown:
            print(f"    {title}")
        if len(titles) > len(shown):
            print(f"    ... {len(titles) - len(shown)} more (raise --show)")


def main(argv: List[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--db", required=True, help="a COPY of tracker.db (opened read-only)")
    parser.add_argument("--brand", default="", help="only rows filed under this brand_name")
    parser.add_argument(
        "--show", type=int, default=30, help="print this many dropped titles per alias (0 = all)"
    )
    parser.add_argument(
        "--add",
        action="append",
        default=[],
        help="measure a hypothetical extra unspaced alias (repeatable); changes nothing",
    )
    args = parser.parse_args(argv)

    _print_report(measure(args.db, args.add, args.brand), args.show)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())