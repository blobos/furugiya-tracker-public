#!/usr/bin/env python3
"""T56 cleanup -- delete the stored Mercari keyword padding that §T49 stopped *storing*.

§T49 added the extraction-time gate (`scrapers/mercari.filter_keyword_cards`) that refuses a
padded card before it reaches `upsert_listing()`, and deliberately purged nothing. Nothing else
will remove what is already in the table:

1. **A re-scan cannot correct it.** §T49's gate *drops* a padded card; it never rewrites a stored
   row.
2. **`upsert_listing()` never writes `brand_name`.** Its `UPDATE` sets price/title/image/
   condition/size/category/posted_at/seller/original_price/japanese_title/is_sold/
   `last_seen_at` -- the brand is write-once. So the mislabelling is permanent.
3. **Retention is 180 days away.** `LISTING_RETENTION_DAYS` deletes by age, and §T56 measured
   **0** affected rows old enough to qualify (the oldest row in the whole table is 12 days old).

Three phases, in a fixed order, cheapest and most provable first:

1. **Trading cards, by title.** `デュエルマスターズ …` is neither apparel nor the brand and has no
   brand question at all: the title alone proves the row is padding. This is the only phase
   `--apply` will run (see *Phase discipline*, below).
2. **Alias gaps -- a catalogue edit, not a purge.** §T49 measured titles that are the brand written
   a way the catalogue does not know (`00s archive`, `シンヤコヅカ`, `A.F ARTIFACT`, …). Those rows
   are *genuine*, so they are kept; the remedy is an `aliases` entry in `bookmarks_parser.py`, and
   the evidence it was real is that this tool's drop count **falls** afterwards. This tool only
   reports that phase: **it never writes a catalogue entry.**
3. **The ambiguous remainder, one brand at a time.** GU, ZARA, a line name with no brand, no brand
   at all -- a human decides. Phase 3 refuses to run without an explicit `--brand` and reports the
   rest with their counts. It is never a bulk delete.

Phase discipline (the card's own instruction, enforced in `main()`):

    dry run                 the default: prints the evidence, deletes nothing (no --apply needed)
    --apply                 phase 1 ONLY. Refused if pointed at any other phase.
    --phase 2 | --phase 3   refused with --apply. Phase 3 needs `--brand` even to preview.

Nothing here reaches the network, changes the schema or touches retention. Every verdict is
decided by `matches_brand_aliases()` -- the §T47 matcher, unchanged -- so a purge follows the gate
and can never disagree with it. **The gate is not fixed from here:** if a measurement suggests it
is letting rows through, that is a finding to report, not a tool to loosen.

Usage (inside the image, against the mounted `tracker_data` volume):

    docker compose run --rm --entrypoint python worker tools/purge_mercari_padding.py
    docker compose run --rm --entrypoint python worker tools/purge_mercari_padding.py --brand "Beautiful People"
    docker compose run --rm --entrypoint python worker tools/purge_mercari_padding.py --phase 1 --apply

Exit code: 0 for a dry run, a completed apply, or a refusal that names its reason.
"""
import argparse
import re
import sys
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

# `python tools/purge_mercari_padding.py` puts `tools/` on sys.path, not the app
# directory; bootstrap it first (same trick as probe_mercari_gate.py).
PYTHON_APP_DIR = Path(__file__).resolve().parent.parent
if str(PYTHON_APP_DIR) not in sys.path:
    sys.path.insert(0, str(PYTHON_APP_DIR))

from bookmarks_parser import find_matching_brand_id  # noqa: E402
from config import LISTING_RETENTION_DAYS  # noqa: E402
from database import DB_PATH, get_brands, get_connection  # noqa: E402
from scrapers.base import (  # noqa: E402
    brand_aliases,
    matches_brand_aliases,
    normalize_match_text,
)

PLATFORM = "mercari"

# ---------------------------------------------------------------------------
# Phase 1 -- the markers whose title alone proves the row is padding.
# ---------------------------------------------------------------------------
# A marker is a **normalised** substring (`normalize_match_text`: NFKC, lowercased,
# punctuation and spaces removed), applied to the same normalised title the gate sees, so
# `デュエルマスターズ`, `デュエル・マスターズ` and full-width spellings all hit one entry.
#
# Why this one and only this one: §T49 measured `デュエルマスターズ` (a Duel Masters trading
# card) under Beautiful People. It is a *card game*, not a garment, so no apparel brand can own it
# and no alias question arises. Every other measured title -- `GU …`, `ZARA …`, an `00s
# archive …` garment with no brand on it -- is a garment and therefore needs the phase-3
# human decision or the phase-2 alias. Adding a marker here claims something is not apparel;
# that claim needs its own measurement (the §T47 `FALSE_FRIEND_WORDS` discipline).
PHASE1_MARKERS: Tuple[str, ...] = ("デュエルマスターズ",)

# The separator characters a seller types *inside* a brand or line name. `normalize_match_text`
# keeps them (only `_NON_MATCH_CHARS` are stripped), so `デュエル・マスターズ` and
# `デュエルマスターズ` are two different strings to the matcher. Phase 1 is wider on purpose --
# see `phase1_marker()`.
_SEPARATORS = re.compile("[\\s・･·\\-_‐‑–—―/.,、。]+")

# ---------------------------------------------------------------------------
# Phase 2 -- the spellings §T49 measured as genuine-but-unknown, per brand.
# ---------------------------------------------------------------------------
# This is a *report*, not an edit: the tool names the gap and the rows it would rescue, and the
# catalogue line is written by hand in `bookmarks_parser.py` with the row that shows it. Keys
# are catalogue brand names; values are the spellings §T49 measured in stored titles.
PHASE2_ALIAS_GAPS: Dict[str, Tuple[str, ...]] = {
    "Beautiful People": ("ビューティフルピープル ALT", "BEAUTIFULPEOPL"),
    "Mihara Yasuhiro": ("ミハラヤスヒロ ALT", "MIHARAYASUHIRO"),
    "Vivienne Westwood MAN": ("ヴィヴィアンウエストウッド", "ヴィアンウエストウッド"),
    "Comme des Garçons": ("コムデギャルソン ALT", "COMMEDEGARCONS"),
    "Mihara Yasuhiro": ("miharayasuhir",),
    "Vivienne Westwood MAN": ("The vivienne-westwoo",),
    "Yohji Yamamoto": ("yohjiyamamot",),
    "Yohji Yamamoto POUR HOMME": ("yohjiyamamoto pourhomm",),
    "Beautiful People": ("beautifulpeopl",),
}
# Yohji Yamamoto's own archive line is written with no brand form at all (§T49: "the
# majority of its 254 dropped rows"). It is reported separately because a *line name* as a
# brand alias widens what the brand means, which is a bigger catalogue decision than a
# misspelling.
PHASE2_LINE_NAMES: Dict[str, Tuple[str, ...]] = {"Yohji Yamamoto": ("00s archive",)}

DELETE_CHUNK = 400


# ---------------------------------------------------------------------------
# The pure decision layer -- testable with no database at all
# ---------------------------------------------------------------------------

def aliases_for_label(label: str, brands: Sequence[Dict[str, Any]]) -> List[str]:
    """The catalogue alias list for the brand a row is filed under -> `[]` when unknown.

    Exact name first, then §T13.3's `find_matching_brand_id()`. An empty list cannot prove
    anything, so the caller keeps such a row (`no_aliases`) -- it is a stored label the
    catalogue does not know, which is a §T52-class finding, not padding.
    """
    for brand in brands:
        if brand.get("name") == label:
            return _aliases(brand)
    brand_id = find_matching_brand_id(list(brands), label or "")
    if brand_id is None:
        return []
    for brand in brands:
        if brand.get("id") == brand_id:
            return _aliases(brand)
    return []


def _aliases(brand: Dict[str, Any]) -> List[str]:
    return brand_aliases(
        name=brand.get("name") or "",
        japanese_name=brand.get("japanese_name") or "",
        keyword=brand.get("keyword") or "",
        extra=brand.get("aliases") or "",
    )


def phase1_marker(title: str) -> str:
    """The phase-1 marker `title` carries, or "" when it carries none.

    Three forms of the title are offered to each marker, because the failure mode here is a card
    slipping through on punctuation:

    - the matcher's own collapsed form (`normalize_match_text`), which is what every other gate
      compares;
    - the raw NFKC title, so a spaced spelling (`デュエル・マスターズ`) is found as written;
    - the raw title with `・`/`=`/`‐`-class separator characters removed, so that separator
      cannot hide a card.

    A card that leaks back into the table because of a `・` is exactly the kind of miss this
    purge exists to avoid, and none of the three forms can invent a match: they only widen how
    the *same* marker is spelled.
    """
    title = title or ""
    compact = _SEPARATORS.sub("", unicodedata.normalize("NFKC", title)).lower()
    forms = (normalize_match_text(title), unicodedata.normalize("NFKC", title).lower(), compact)
    for marker in PHASE1_MARKERS:
        needle = normalize_match_text(marker)
        if not needle:
            continue
        for form in forms:
            if needle in form or needle in _SEPARATORS.sub("", form):
                return marker
    return ""


def classify(row: Dict[str, Any], aliases: Sequence[str]) -> str:
    """`cards` / `names_brand` / `would_drop` / `no_aliases` for one stored row.

    Pure: no database, no catalogue lookup, no I/O -- the same inputs give the same verdict,
    which is what lets the tests pin each bucket exactly.

    - `cards`       a phase-1 marker is in the title; the row is not apparel. DELETE (phase 1).
    - `names_brand` the title names the filed brand through the §T47 matcher. KEEP.
    - `would_drop`  the gate would refuse this title today -> phase 3, one `--brand` at a time.
    - `no_aliases`  the filed label is not in the catalogue, so nothing can be proved. KEEP.

    The phase-1 test comes **first** on purpose: a card is not apparel whatever brand it is
    filed under, so it needs no catalogue row to decide.
    """
    title = row.get("title") or ""
    if phase1_marker(title):
        return "cards"
    if not aliases:
        return "no_aliases"
    return "names_brand" if matches_brand_aliases(title, aliases) else "would_drop"


def phase1_ids(rows: Sequence[Dict[str, Any]]) -> List[int]:
    """The ids phase 1 would delete -- exactly the rows `classify()` calls `cards`."""
    return [row["id"] for row in rows if classify(row, []) == "cards"]


def carries_line_name(title: str, spellings: Sequence[str]) -> bool:
    """True when `title` carries one of a brand's measured line names (§T49 / phase 2)."""
    haystack = normalize_match_text(title or "")
    return any(normalize_match_text(s) and normalize_match_text(s) in haystack
               for s in spellings)


# ---------------------------------------------------------------------------
# The database layer -- read-only except for `delete_rows()`
# ---------------------------------------------------------------------------

def collect_rows(brand_filter: Optional[str] = None) -> List[Dict[str, Any]]:
    """Every stored Mercari row, with its brand's catalogue fields for `_aliases()`.

    The join mirrors `tools/probe_mercari_gate.py` (`lower(b.name) = lower(l.brand_name)`) so
    a row's aliases come from the same catalogue row the probe uses; a label with no catalogue
    row comes back with all four fields NULL, which `_aliases()` turns into `[]` -> `no_aliases`.

    `brand_filter` is a **contains** match on `brand_name`, like every other filter in this repo
    (a trailing space therefore matches nothing rather than degrading to "no predicate").
    """
    query = (
        "SELECT l.id, l.item_key, l.brand_name, l.title, l.price, l.item_url, "
        "l.first_seen_at, l.last_seen_at, "
        "b.name AS catalog_name, b.japanese_name, b.keyword AS brand_keyword, "
        "b.aliases AS brand_aliases "
        "FROM listings l LEFT JOIN brands b ON lower(b.name) = lower(l.brand_name) "
        "WHERE l.platform = ?"
    )
    params: List[Any] = [PLATFORM]
    if brand_filter:
        query += " AND l.brand_name LIKE ?"
        params.append(f"%{brand_filter}%")
    query += " ORDER BY l.brand_name, l.id"
    with get_connection() as conn:
        return [dict(r) for r in conn.execute(query, params).fetchall()]


def count_rows() -> Dict[str, int]:
    """The table shape before/after an `--apply`, so a delete can be confirmed."""
    with get_connection() as conn:
        total = conn.execute("SELECT COUNT(*) FROM listings").fetchone()[0]
        mercari = conn.execute(
            "SELECT COUNT(*) FROM listings WHERE platform = ?", (PLATFORM,)
        ).fetchone()[0]
    return {"all": total, PLATFORM: mercari}


def oldest_row_days() -> Optional[int]:
    """Age of the oldest row in the table, in days -- the retention comparison (§T15).

    `0` would mean an affected row qualifies for retention *today*; §T56 measured 12. It reads
    `last_seen_at`, the column retention prunes on, so the two cannot disagree.
    """
    with get_connection() as conn:
        row = conn.execute(
            "SELECT CAST(julianday('now') - julianday(MIN(last_seen_at)) AS INTEGER) "
            "FROM listings"
        ).fetchone()
    return None if not row or row[0] is None else int(row[0])


def delete_rows(ids: Sequence[int]) -> int:
    """Delete the given listing ids in chunks; returns the number of rows asked for.

    Only ever called with `phase1_ids()`'s output (see `apply_phase1()`), so an unexpected id
    cannot reach the table through this function.
    """
    removed = 0
    with get_connection() as conn:
        for start in range(0, len(ids), DELETE_CHUNK):
            chunk = list(ids[start:start + DELETE_CHUNK])
            conn.execute(
                f"DELETE FROM listings WHERE id IN ({','.join('?' * len(chunk))})",
                chunk,
            )
            removed += len(chunk)
    return removed


# ---------------------------------------------------------------------------
# The analysis -- one pass over the rows, a report per brand, and no writes
# ---------------------------------------------------------------------------

def analyse(
    rows: Sequence[Dict[str, Any]],
    brands: Sequence[Dict[str, Any]],
    brand_filter: str = "",
) -> Dict[str, Any]:
    """Bucket every row and collect the evidence the three phases need.

    Pure apart from reading nothing: `rows` and `brands` are passed in, so the same function
    serves the CLI and the tests. The report carries ids *and* titles because criterion (a)
    asks for the titles as evidence and criterion (b) asks for the `item_key`s: a count alone
    documents nothing.
    """
    catalogue_names = {str(b.get("name") or "") for b in brands}
    wanted = (brand_filter or "").strip().lower()
    per_brand: Dict[str, Counter] = defaultdict(Counter)
    phase1_by_brand: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    phase3_by_brand: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    per_brand_rows: Dict[str, List[Dict[str, Any]]] = defaultdict(list)  # phase 2 needs all
    label_of: Dict[str, str] = {}  # catalog row (or label) -> the stored label we saw
    catalogue_row: Dict[str, Dict[str, Any]] = {}  # catalog name -> its fields, as seen

    for row in rows:
        label = row.get("brand_name") or ""
        if wanted and wanted not in label.lower():
            continue
        aliases = _aliases({
            "name": row.get("catalog_name") or "",
            "japanese_name": row.get("japanese_name") or "",
            "keyword": row.get("brand_keyword") or "",
            "aliases": row.get("brand_aliases") or "",
        })
        verdict = classify(row, aliases)
        per_brand[label][verdict] += 1
        per_brand_rows[label].append(row)
        if verdict == "cards":
            phase1_by_brand[label].append(row)
        elif verdict == "would_drop":
            phase3_by_brand[label].append(row)
        # `names_brand` and `no_aliases` are both kept: the first is genuine, the second
        # cannot be proved either way. Neither is ever in a delete list.
        label_of[row.get("catalog_name") or label] = label
        if row.get("catalog_name"):
            catalogue_row.setdefault(row["catalog_name"], row)

    # Phase 2 is measured, not concluded, and it is measured **against the catalogue as it would
    # be**: adding the spelling is what the phase *proposes*, so counting today's
    # `would_drop` rows would report 0 for a gap whose rows have already been rescued. So each
    # brand's aliases are recomputed with the measured spellings appended, and the rows that
    # flip from "would drop" to "kept" are the gap. That is the same computation the card calls
    # evidence ("the drop count must fall"), done per row.
    phase2: Dict[str, Dict[str, Any]] = {}
    measured = {**PHASE2_ALIAS_GAPS, **PHASE2_LINE_NAMES}
    for brand_name, spellings in measured.items():
        label = label_of.get(brand_name, brand_name)
        seen = catalogue_row.get(brand_name) or {}
        today = _aliases({
            "name": seen.get("catalog_name") or brand_name,
            "japanese_name": seen.get("japanese_name") or "",
            "keyword": seen.get("brand_keyword") or "",
            "aliases": seen.get("brand_aliases") or "",
        })
        widened = today + [
            normalize_match_text(s) for s in spellings if normalize_match_text(s)
        ]
        rows_for_brand = [
            row for row in per_brand_rows.get(label, []) if row.get("brand_name") == label
        ]
        rescued = [
            row for row in rows_for_brand
            if not matches_brand_aliases(row.get("title") or "", today)
            and matches_brand_aliases(row.get("title") or "", widened)
        ]
        phase2[brand_name] = {
            "label": label,
            "in_catalogue": brand_name in catalogue_names,
            "spellings": spellings,
            "rows": len(rescued),
            "samples": [row.get("title") or "" for row in rescued[:3]],
        }
        if brand_name in PHASE2_LINE_NAMES:
            phase2[brand_name]["line_name"] = True

    buckets = Counter()
    for counts in per_brand.values():
        buckets.update(counts)
    return {
        "rows": sum(buckets.values()),
        "buckets": buckets,
        "per_brand": per_brand,
        "phase1_by_brand": phase1_by_brand,
        "phase3_by_brand": phase3_by_brand,
        "phase2": phase2,
        "out_of_catalogue": sorted(
            label for label in per_brand if label and label not in catalogue_names
        ),
    }


# ---------------------------------------------------------------------------
# The report -- the evidence, printed; deleting is a separate step
# ---------------------------------------------------------------------------

def _print_header(before: Dict[str, int], oldest: Optional[int]) -> None:
    print(f"[purge] db={DB_PATH}  platform={PLATFORM}")
    print(
        f"[purge] listings table: {before['all']} rows, {before[PLATFORM]} of them mercari"
    )
    if oldest is None:
        print("[purge] retention: the table is empty, nothing to compare")
    else:
        print(
            f"[purge] retention: oldest row is {oldest} day(s) old; "
            f"LISTING_RETENTION_DAYS={LISTING_RETENTION_DAYS}"
            + (" -- retention would remove these rows today"
               if oldest >= LISTING_RETENTION_DAYS else
               " -- so retention is not the fix; this purge is")
        )


def print_report(report: Dict[str, Any], samples: int) -> None:
    """The per-brand evidence table, plus the phase-1 and phase-2 detail."""
    buckets = report["buckets"]
    print(
        f"\n[purge] {report['rows']} row(s) judged: "
        f"{buckets['names_brand']} name the brand, "
        f"{buckets['cards']} are trading cards (phase 1), "
        f"{buckets['would_drop']} the gate would drop today (phase 3 candidates), "
        f"{buckets['no_aliases']} sit under a label the catalogue does not know"
    )
    if report["out_of_catalogue"]:
        # §T52 made a stored label a catalogue spelling; if one is not, the probe says so
        # rather than assuming. Those rows are kept (`no_aliases`) and never deleted here.
        print("[purge] out-of-catalogue stored labels (left alone):")
        for label in report["out_of_catalogue"]:
            count = sum(report["per_brand"][label].values())
            print(f"    {label[:40]:40s} {count:6d}")

    print(f"\n  {'filed brand':34s} {'rows':>6s} {'brand':>6s} {'cards':>6s} "
          f"{'would drop':>10s} {'no alias':>8s}")
    for label, counts in sorted(
        report["per_brand"].items(), key=lambda kv: -sum(kv[1].values())
    ):
        print(
            f"  {label[:34]:34s} {sum(counts.values()):6d} "
            f"{counts['names_brand']:6d} {counts['cards']:6d} "
            f"{counts['would_drop']:10d} {counts['no_aliases']:8d}"
        )

    if report["phase1_by_brand"]:
        print("\n  phase 1 -- trading cards, proved by the title alone (the only phase --apply deletes):")
        for label, rows in sorted(
            report["phase1_by_brand"].items(), key=lambda kv: -len(kv[1])
        ):
            print(f"    {label[:30]:30s} {len(rows):5d} row(s)")
            for row in rows[:samples]:
                print(f"      {row['item_key']:22s} {(row.get('title') or '')[:70]}")

    if report["phase3_by_brand"]:
        print("\n  phase 3 -- the ambiguous remainder, one --brand at a time (nothing deleted unless asked):")
        for label, rows in sorted(
            report["phase3_by_brand"].items(), key=lambda kv: -len(kv[1])
        ):
            print(f"    {label[:30]:30s} {len(rows):5d} row(s) would drop")
            for row in rows[:samples]:
                print(f"      {row['item_key']:22s} {(row.get('title') or '')[:70]}")

    measured = {k: v for k, v in report["phase2"].items() if v["rows"]}
    if measured:
        print("\n  phase 2 -- measured alias gaps (a catalogue edit, KEPT rows, never deleted here):")
        for brand_name, gap in sorted(measured.items(), key=lambda kv: -kv[1]["rows"]):
            kind = "line name" if gap.get("line_name") else "spelling"
            print(
                f"    {brand_name[:28]:28s} {gap['rows']:5d} row(s) rescued by "
                f"{kind}: {', '.join(gap['spellings'])}"
            )
            for title in gap["samples"]:
                print(f"      {(title or '')[:70]}")


# ---------------------------------------------------------------------------
# Phase discipline -- the rules that keep this tool from deleting the wrong rows
# ---------------------------------------------------------------------------
APPLY_PHASE = 1


def refusal(args: argparse.Namespace) -> Optional[str]:
    """The reason `args` must not proceed, or None when it is a valid invocation.

    Three rules, each stated so the message can be the whole answer:

    - `--apply` is phase 1 and only phase 1. Phase 2 is a catalogue edit (it writes no row at
      all) and phase 3 needs a human's per-brand decision, so neither may run unattended.
    - A phase-3 preview needs `--brand`: the remainder is a mixed bag and listing it without
      naming a brand is how a bulk delete starts.
    - `--apply --brand <x>` for phase 3 is refused outright; `--brand` narrows phase 1's report
      and its delete, which is the only thing it is accepted for with `--apply`.
    """
    if args.apply and args.phase != APPLY_PHASE:
        asked = "no --phase (all three)" if args.phase == 0 else f"phase {args.phase}"
        return (
            f"refusing --apply for {asked}: only phase {APPLY_PHASE} may delete, and only "
            "because the title proves the row. Phase 2 is a catalogue edit "
            "(bookmarks_parser.py) that keeps its rows; phase 3 needs a human's --brand "
            f"decision and is never run unattended. Say exactly what you mean: "
            f"--phase {APPLY_PHASE} --apply"
        )
    if args.phase == 3 and not args.brand:
        return (
            "refusing phase 3 without --brand: the remainder is a mix of other brands, line "
            "names and no-brand titles. Name one brand (--brand \"Beautiful People\") to see its "
            "candidates; a brand you do not name is only counted."
        )
    return None


def apply_phase1(report: Dict[str, Any], before: Dict[str, int]) -> int:
    """Delete the phase-1 rows and confirm the count moved by exactly that many."""
    ids = [row["id"] for rows in report["phase1_by_brand"].values() for row in rows]
    if not ids:
        print("\n[purge] phase 1: nothing to delete.")
        return 0
    removed = delete_rows(ids)
    after = count_rows()
    print(f"\n[purge] phase 1: deleted {removed} row(s) of trading cards.")
    for label, rows in sorted(report["phase1_by_brand"].items(), key=lambda kv: -len(kv[1])):
        print(f"    {label[:30]:30s} {len(rows):5d} deleted")
    print(
        f"[purge] listings before/after: {before['all']} -> {after['all']} "
        f"({before[PLATFORM]} -> {after[PLATFORM]} mercari); "
        f"delta {before['all'] - after['all']}"
    )
    if before["all"] - after["all"] != removed:
        # The one thing that must never pass silently: a delete that did more than it said.
        print("[purge] WARNING: the row delta does not match the deleted count -- investigate.")
    return removed


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Preview (and, for phase 1 only, delete) the stored Mercari keyword "
                    "padding §T49 stopped storing. Dry run by default.",
    )
    parser.add_argument(
        "--brand", default="",
        help="only rows filed under this brand (a contains match); required for phase 3",
    )
    parser.add_argument(
        "--phase", type=int, default=0, choices=[0, 1, 2, 3],
        help="report one phase only (default 0 = all three); --apply accepts phase 1",
    )
    parser.add_argument(
        "--samples", type=int, default=5, help="titles printed per brand (default 5)",
    )
    parser.add_argument(
        "--apply", action="store_true",
        help="DELETE the phase-1 rows (trading cards). Refused for any other phase. "
             "Default: dry run, nothing changed.",
    )
    return parser.parse_args(argv)


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = parse_args(argv)
    reason = refusal(args)
    if reason:
        print(f"[purge] {reason}")
        print("[purge] nothing was read and nothing was deleted.")
        return 1

    before = count_rows()
    oldest = oldest_row_days()
    rows = collect_rows(brand_filter=args.brand or None)
    report = analyse(rows, get_brands(only_active=False), brand_filter=args.brand)

    _print_header(before, oldest)
    if args.phase:
        # A single-phase report drops the other phases' detail so the output answers one
        # question; the buckets stay, because a count without its context misleads.
        shown = dict(report)
        for key, phase in (("phase1_by_brand", 1), ("phase3_by_brand", 3)):
            if args.phase != phase:
                shown[key] = defaultdict(list)
        if args.phase != 2:
            shown["phase2"] = {}
        print_report(shown, args.samples)
    else:
        print_report(report, args.samples)

    if not args.apply:
        print("\n[purge] dry run: nothing changed. Re-run with --phase 1 --apply to delete "
              "the trading cards.")
        return 0
    apply_phase1(report, before)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())