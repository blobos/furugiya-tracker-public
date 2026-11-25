#!/usr/bin/env python3
"""T62 cleanup -- delete the stored Rakuten keyword padding that §T47 stopped *keeping*.

This is §T56's Mercari purge adapted to Rakuten. The shape is §T56's on purpose -- read-only by
default, `--apply` opt-in, an evidence table per bucket, a phase discipline, and "never delete a
row you cannot prove" -- because that shape is already accepted and its safety is already pinned.

**This is not a gate regression.** The Rakuten gate is correct today: §T47's
`FALSE_FRIEND_WORDS` deny-list and `_latin_alias_hits_false_friend()` reject every junk title
measured on the live table. What is wrong is the *stored* history:

1. **The rows were stored before §T47 landed** (2026-11-11). Measured 2026-11-12 on the live
   table: 837 Rakuten rows filed under Mihara Yasuhiro, 239 of which the current matcher rejects; their
   `first_seen_at` is 2026-11-02 (10) and 2026-11-04 (229), and every one of their
   `last_seen_at` values is 2026-11-04 -- never re-touched since.
2. **A re-scan cannot correct them.** §T47's gate *drops* a padded card before the upsert; and
   `upsert_listing()` never writes `brand_name` (its `UPDATE` sets
   price/title/image/condition/size/category/posted_at/seller/original_price/japanese_title/
   is_sold/`last_seen_at`), so the brand of a stored row is write-once.
3. **Retention is 180 days away.** `LISTING_RETENTION_DAYS` deletes by age, and the oldest row in
   the whole table is weeks old.

Two phases, cheapest and most provable first:

1. **Deny-list collisions, by the shared matcher.** A row is provably off-brand when
   `matches_brand_aliases()` -- imported from `scrapers.base`, never re-implemented here --
   rejects its title. That is the *same* decision the gate makes, so this tool cannot drift from
   it and covers any future `FALSE_FRIEND_WORDS` addition for free. Each row is reported under the
   deny-list word it collides on (`take`, `tailored`, `thick`, `tuck`, `trouble`, ...). This is
   the **only** phase `--apply` will run.
2. **The remainder -- listed with its titles, never deleted.** A row the matcher rejects but which
   collides on no deny-list word is *not* provably padding: it may be a genuine item whose title
   simply omits the brand, or a spelling the catalogue does not know (§T56's phase 2). Every such
   row is printed in full so a human decides, and it is kept. Measured 2026-11-12 this bucket was
   **empty** (0 of 239); the phase exists so that a future non-zero count is a visible finding
   rather than a silent delete.

Phase discipline (enforced in `main()`):

    dry run                 the default: prints the evidence, deletes nothing
    --apply                 phase 1 ONLY. Refused for any other phase.
    --apply --brand X       phase 1 narrowed to rows filed under X (counts still reported)

Nothing here reaches the network, changes the schema, touches retention or touches another
platform (Mercari's padding is §T56's tool). **The matcher is not fixed from here:** if a
measurement suggests a word is missing from `FALSE_FRIEND_WORDS`, that is a finding to report
with its stored rows as evidence, not a tool to loosen.

Usage (inside the image, against the mounted `tracker_data` volume):

    docker compose run --rm --entrypoint python worker tools/purge_rakuten_padding.py
    docker compose run --rm --entrypoint python worker tools/purge_rakuten_padding.py --brand "Mihara Yasuhiro"
    docker compose run --rm --entrypoint python worker tools/purge_rakuten_padding.py --phase 1 --apply

Exit code: 0 for a dry run, a completed apply, or a refusal that names its reason.
"""
import argparse
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

# `python tools/purge_rakuten_padding.py` puts `tools/` on sys.path, not the app
# directory; bootstrap it first (same trick as purge_mercari_padding.py).
PYTHON_APP_DIR = Path(__file__).resolve().parent.parent
if str(PYTHON_APP_DIR) not in sys.path:
    sys.path.insert(0, str(PYTHON_APP_DIR))

from bookmarks_parser import find_matching_brand_id  # noqa: E402
from config import LISTING_RETENTION_DAYS  # noqa: E402
from database import DB_PATH, get_brands, get_connection  # noqa: E402
from scrapers.base import (  # noqa: E402
    FALSE_FRIEND_WORDS,
    brand_aliases,
    matches_brand_aliases,
    normalize_match_text,
)

PLATFORM = "rakuten"

# Placeholder for the bucket a rejected row lands in when it collides on no deny-list word.
# It is phase 2 -- listed with its title, kept -- and never part of a delete.
OTHER_BUCKET = "other"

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


def collision_word(title: str, aliases: Sequence[str]) -> str:
    """The deny-list word a rejected title collides on, or `OTHER_BUCKET`.

    A row is rejected because **every** occurrence of a Latin alias runs into a false-friend
    word (§T47's `_latin_alias_hits_false_friend`). This function only *names which* word that
    was, for the evidence table -- it does not decide anything. It reproduces the matcher's own
    arithmetic (the alias' last letter + the letters that follow it form the word) and looks the
    result up in the shared `FALSE_FRIEND_WORDS`, so a word can never be invented here.

    It returns `OTHER_BUCKET` when no alias occurrence is followed by a deny-list word at all --
    that is the bucket §T62 could not prove, and it is reported with its title instead of
    deleted.

    Japanese aliases are not Latin and take no part in the deny-list rule, so they are skipped.
    """
    haystack = normalize_match_text(title or "")
    for alias in aliases:
        needle = normalize_match_text(alias) or alias
        if not needle or not all("a" <= ch <= "z" for ch in needle):
            continue  # Japanese/short aliases are not subject to the deny-list
        start = haystack.find(needle)
        while start != -1:
            tail = re.match(r"[a-z]+", haystack[start + len(needle):])
            if tail:
                following = needle[-1] + tail.group(0)
                for size in range(2, len(following) + 1):
                    if following[:size] in FALSE_FRIEND_WORDS:
                        return following[:size]
            start = haystack.find(needle, start + 1)
    return OTHER_BUCKET


def classify(row: Dict[str, Any], aliases: Sequence[str]) -> Tuple[str, str]:
    """`(verdict, bucket)` for one stored row.

    Pure: no database, no catalogue lookup, no I/O -- the same inputs give the same verdict,
    which is what lets the tests pin each bucket exactly.

    - `names_brand` the title names the filed brand through the §T47 matcher. KEEP.
    - `no_aliases`  the filed label is not in the catalogue, so nothing can be proved. KEEP.
    - `proven`      the matcher rejects the title **and** it collides on a deny-list word.
                    DELETE (phase 1). The bucket is that word.
    - `other`       the matcher rejects the title but no deny-list word explains it. LIST, KEEP
                    (phase 2) -- a human decides.

    The verdict comes from `matches_brand_aliases()`, the real matcher; this function only adds
    the *label* for the bucket. It never decides "off-brand" on its own.
    """
    title = row.get("title") or ""
    if not aliases:
        return "no_aliases", ""
    if matches_brand_aliases(title, aliases):
        return "names_brand", ""
    word = collision_word(title, aliases)
    if word == OTHER_BUCKET:
        return "other", OTHER_BUCKET
    return "proven", word


def proven_ids(rows: Sequence[Dict[str, Any]],
               aliases_for: Callable[[str], Sequence[str]]) -> List[int]:
    """The ids phase 1 would delete -- exactly the rows `classify()` calls `proven`.

    `aliases_for` is a callable (label -> alias list) so a pure test can pass a dict lookup.
    """
    ids: List[int] = []
    for row in rows:
        verdict, _ = classify(row, aliases_for(row.get("brand_name") or ""))
        if verdict == "proven":
            ids.append(row["id"])
    return ids


# ---------------------------------------------------------------------------
# The database layer -- read-only except for `delete_rows()`
# ---------------------------------------------------------------------------

def collect_rows(brand_filter: Optional[str] = None) -> List[Dict[str, Any]]:
    """Every stored **Rakuten** row, with its brand's catalogue fields for `_aliases()`.

    The join mirrors `tools/purge_mercari_padding.py` (`lower(b.name) = lower(l.brand_name)`) so
    a row's aliases come from the same catalogue row T56's tool reads; a label with no catalogue
    row comes back with all four fields NULL, which `_aliases()` turns into `[]` ->
    `no_aliases`.

    The platform predicate is what keeps this tool's hands off Mercari (§T56's rows).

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
    """The table shape before/after an `--apply`, so a delete can be confirmed.

    Both platforms are counted, because criterion (d) is that Mercari's rows do not move: the
    apply prints this before and after and the delta must be Rakuten's alone.
    """
    with get_connection() as conn:
        total = conn.execute("SELECT COUNT(*) FROM listings").fetchone()[0]
        platform = conn.execute(
            "SELECT COUNT(*) FROM listings WHERE platform = ?", (PLATFORM,)
        ).fetchone()[0]
        mercari = conn.execute(
            "SELECT COUNT(*) FROM listings WHERE platform = 'mercari'"
        ).fetchone()[0]
    return {"all": total, PLATFORM: platform, "mercari": mercari}


def oldest_row_days() -> Optional[int]:
    """Age of the oldest row in the table, in days -- the retention comparison (§T15).

    `0` would mean an affected row qualifies for retention *today*. It reads `last_seen_at`, the
    column retention prunes on, so the two cannot disagree.
    """
    with get_connection() as conn:
        row = conn.execute(
            "SELECT CAST(julianday('now') - julianday(MIN(last_seen_at)) AS INTEGER) "
            "FROM listings"
        ).fetchone()
    return None if not row or row[0] is None else int(row[0])


def delete_rows(ids: Sequence[int]) -> int:
    """Delete the given listing ids in chunks; returns the number of rows asked for.

    Only ever called with `report["phase1_ids"]` (see `apply_phase1()`), and that list is built
    from `classify()`'s `proven` verdicts alone, so an unexpected id cannot reach the table
    through this function.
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
# The analysis -- one pass over the rows, a bucket per collision word, no writes
# ---------------------------------------------------------------------------

def analyse(
    rows: Sequence[Dict[str, Any]],
    brands: Sequence[Dict[str, Any]],
    brand_filter: str = "",
) -> Dict[str, Any]:
    """Bucket every row and collect the evidence the two phases need.

    Pure apart from reading nothing: `rows` and `brands` are passed in, so the same function
    serves the CLI and the tests. The report carries ids *and* titles because acceptance asks for
    the titles as evidence and the `item_key`s as proof: a count alone documents nothing.
    """
    catalogue_names = {str(b.get("name") or "") for b in brands}
    wanted = (brand_filter or "").strip().lower()
    per_brand: Dict[str, Counter] = defaultdict(Counter)
    by_word: Dict[str, List[Dict[str, Any]]] = defaultdict(list)   # phase 1, per collision word
    other_rows: List[Dict[str, Any]] = []                          # phase 2, listed and kept

    for row in rows:
        label = row.get("brand_name") or ""
        if wanted and wanted not in label.lower():
            continue
        aliases = aliases_for_label(label, brands)
        verdict, bucket = classify(row, aliases)
        per_brand[label][verdict] += 1
        if verdict == "proven":
            by_word[bucket].append(row)
        elif verdict == "other":
            other_rows.append(row)
        # `names_brand` and `no_aliases` are both kept: the first is genuine, the second cannot
        # be proved either way. Neither is ever in a delete list.

    buckets = Counter()
    for counts in per_brand.values():
        buckets.update(counts)
    phase1_ids = [row["id"] for word_rows in by_word.values() for row in word_rows]
    return {
        "rows": sum(buckets.values()),
        "buckets": buckets,
        "per_brand": per_brand,
        "by_word": by_word,
        "other_rows": other_rows,
        "phase1_ids": phase1_ids,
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
        f"[purge] listings table: {before['all']} rows, {before[PLATFORM]} of them rakuten, "
        f"{before['mercari']} mercari (untouched by this tool)"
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
    """The per-brand evidence table, the per-word bucket table and the phase-2 list."""
    buckets = report["buckets"]
    print(
        f"\n[purge] {report['rows']} row(s) judged: "
        f"{buckets['names_brand']} name the brand (kept), "
        f"{buckets['proven']} are proved padding by a deny-list word (phase 1), "
        f"{buckets['other']} the gate rejects with no deny-list word (phase 2, kept), "
        f"{buckets['no_aliases']} sit under a label the catalogue does not know (kept)"
    )
    if report["out_of_catalogue"]:
        # §T52 made a stored label a catalogue spelling; if one is not, the probe says so
        # rather than assuming. Those rows are kept (`no_aliases`) and never deleted here.
        print("[purge] out-of-catalogue stored labels (left alone):")
        for label in report["out_of_catalogue"]:
            count = sum(report["per_brand"][label].values())
            print(f"    {label[:40]:40s} {count:6d}")

    print(f"\n  {'filed brand':34s} {'rows':>6s} {'brand':>6s} {'proven':>6s} "
          f"{'other':>6s} {'no alias':>8s}")
    for label, counts in sorted(
        report["per_brand"].items(), key=lambda kv: -sum(kv[1].values())
    ):
        print(
            f"  {label[:34]:34s} {sum(counts.values()):6d} "
            f"{counts['names_brand']:6d} {counts['proven']:6d} "
            f"{counts['other']:6d} {counts['no_aliases']:8d}"
        )

    if report["by_word"]:
        print("\n  phase 1 -- deny-list collisions, proved by the shared matcher "
              "(the only rows --apply deletes):")
        print(f"    {'collides on':16s} {'rows':>6s}  sample title")
        for word, rows in sorted(report["by_word"].items(), key=lambda kv: -len(kv[1])):
            print(f"    {word:16s} {len(rows):6d}  {(rows[0].get('title') or '')[:70]}")
        print("    -- every row, per bucket (item_key + title):")
        for word, rows in sorted(report["by_word"].items(), key=lambda kv: -len(kv[1])):
            for row in rows[:samples]:
                print(f"    {word[:14]:14s} {row['item_key']:22s} {(row.get('title') or '')[:70]}")

    if report["other_rows"]:
        print("\n  phase 2 -- the gate rejects these but no deny-list word explains them. "
              "LISTED, KEPT, a human decides:")
        for row in report["other_rows"]:
            print(f"    {row['item_key']:22s} {(row.get('title') or '')[:90]}")
    else:
        print("\n  phase 2 -- no row the gate rejects falls outside the deny-list. "
              "Nothing to inspect.")


# ---------------------------------------------------------------------------
# Phase discipline -- the rules that keep this tool from deleting the wrong rows
# ---------------------------------------------------------------------------
APPLY_PHASE = 1


def refusal(args: argparse.Namespace) -> Optional[str]:
    """The reason `args` must not proceed, or None when it is a valid invocation.

    One rule, stated so the message can be the whole answer: `--apply` is phase 1 and only
    phase 1. Phase 2 is the bucket the tool cannot prove -- it is listed with its titles and
    kept, so there is nothing there to apply, and asking for it is how a bulk delete starts.

    `--brand` is accepted with `--apply`: it narrows phase 1 to one brand's rows, which is a
    *smaller* delete over the same proof, never a different one.
    """
    if args.apply and args.phase != APPLY_PHASE:
        asked = "no --phase (every phase)" if args.phase == 0 else f"phase {args.phase}"
        return (
            f"refusing --apply for {asked}: only phase {APPLY_PHASE} may delete, and only "
            "because a deny-list word in the title proves the row is another brand's "
            "product. Phase 2 is the rows the gate rejects with no deny-list word to explain "
            "them -- they are listed with their titles and KEPT, because a title that omits "
            "the brand is not evidence against it. Say exactly what you mean: "
            f"--phase {APPLY_PHASE} --apply"
        )
    return None


def apply_phase1(report: Dict[str, Any], before: Dict[str, int]) -> int:
    """Delete the phase-1 rows and confirm the counts moved by exactly that many."""
    ids = list(report["phase1_ids"])
    if not ids:
        print("\n[purge] phase 1: nothing to delete.")
        return 0
    removed = delete_rows(ids)
    after = count_rows()
    print(f"\n[purge] phase 1: deleted {removed} row(s) proved padding by a deny-list word.")
    for word, rows in sorted(report["by_word"].items(), key=lambda kv: -len(kv[1])):
        print(f"    {word[:16]:16s} {len(rows):5d} deleted")
    print(
        f"[purge] listings before/after: {before['all']} -> {after['all']} "
        f"(rakuten {before[PLATFORM]} -> {after[PLATFORM]}, "
        f"mercari {before['mercari']} -> {after['mercari']}); "
        f"delta {before['all'] - after['all']}"
    )
    if before["all"] - after["all"] != removed:
        # The one thing that must never pass silently: a delete that did more than it said.
        print("[purge] WARNING: the row delta does not match the deleted count -- investigate.")
    if before["mercari"] != after["mercari"]:
        # Criterion (d): Mercari's padding belongs to §T56's tool, not this one.
        print("[purge] WARNING: mercari's row count moved -- this tool must not touch it.")
    return removed


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Preview (and, for phase 1 only, delete) the stored Rakuten keyword "
                    "padding §T47 stopped keeping. Dry run by default.",
    )
    parser.add_argument(
        "--brand", default="",
        help="only rows filed under this brand (a contains match)",
    )
    parser.add_argument(
        "--phase", type=int, default=0, choices=[0, 1, 2],
        help="report one phase only (default 0 = both); --apply accepts phase 1",
    )
    parser.add_argument(
        "--samples", type=int, default=5,
        help="rows printed per collision word (default 5)",
    )
    parser.add_argument(
        "--apply", action="store_true",
        help="DELETE the phase-1 rows (deny-list collisions). Refused for phase 2. "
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
    if args.phase == 1:
        # Answer one question at a time; the counts stay, because a count without its
        # context misleads.
        shown = dict(report, other_rows=[])
    elif args.phase == 2:
        shown = dict(report, by_word=defaultdict(list))
    else:
        shown = report
    print_report(shown, args.samples)

    if not args.apply:
        print(f"\n[purge] dry run: nothing changed. Re-run with --phase {APPLY_PHASE} "
              "--apply to delete the proved padding.")
        return 0
    apply_phase1(report, before)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())