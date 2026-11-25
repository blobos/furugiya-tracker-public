#!/usr/bin/env python3
"""T6 cleanup -- drop rows that are not the brand they are filed under.

The Rakuten scraper used to store every card on a search page under the target's
brand, so Rakuten's "similar items" padding (another label's denim, a diffusion
line's knit, a site's own house brand, on a used-clothing brand search) and
search-page chrome ("すべてのジャンル", "最強翌日配送とは") ended up in the feed,
filed under a brand they have nothing to do with. `scrapers/rakuten.py` now gates cards at scrape time; this tool
cleans up the rows collected before that gate existed.

Rows are judged with the same `brand_aliases()` / `matches_brand_aliases()`
helpers the scraper uses, so the cleanup and the gate can never disagree.

Dry run (default -- prints the report, deletes nothing):

    uv run python tools/purge_offbrand.py
    uv run python tools/purge_offbrand.py --brand "Beautiful People"

Apply (delete junk + rewrite orphan "X (rakuten)" labels to the catalog name):

    uv run python tools/purge_offbrand.py --apply --relabel
"""
import argparse
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

# `uv run python tools/purge_offbrand.py` puts `tools/` on sys.path, not
# `python_app/`; bootstrap the app directory first (same trick as triage.py).
PYTHON_APP_DIR = Path(__file__).resolve().parent.parent
if str(PYTHON_APP_DIR) not in sys.path:
    sys.path.insert(0, str(PYTHON_APP_DIR))

from database import get_brands, get_connection  # noqa: E402
from bookmarks_parser import find_matching_brand_id  # noqa: E402
from scrapers.base import brand_aliases, matches_brand_aliases  # noqa: E402

# Rows that are search-page chrome rather than a listing (their link points back
# at the search page, not at an item page).
REASON_NAV = "nav"
# A card with no price is not a purchasable listing.
REASON_NO_PRICE = "no_price"
# The title never names the brand the row is filed under.
REASON_OFF_BRAND = "off_brand"

DELETE_CHUNK = 400


def _brand_aliases_by_id(brands: Sequence[Dict[str, Any]]) -> Dict[int, List[str]]:
    return {
        b["id"]: brand_aliases(
            name=b.get("name") or "",
            japanese_name=b.get("japanese_name") or "",
            keyword=b.get("keyword") or "",
            extra=b.get("aliases") or "",
        )
        for b in brands
    }


def resolve_brand(
    label: str, brands: Sequence[Dict[str, Any]]
) -> Tuple[Optional[Dict[str, Any]], str]:
    """Map a `listings.brand_name` to a catalog brand.

    Returns `(brand, how)`. `how` is "exact" (the label is the catalog name),
    "alias" (an alias resolved it, e.g. "groundy (rakuten)" -> Yohji Yamamoto) or
    "unknown" -- and an unknown brand is never used to delete anything.
    """
    for b in brands:
        if b["name"] == label:
            return b, "exact"

    brand_id = find_matching_brand_id(brands, label or "")
    if brand_id is None:
        return None, "unknown"
    for b in brands:
        if b["id"] == brand_id:
            return b, "alias"
    return None, "unknown"


def classify(
    row: Dict[str, Any], aliases: Sequence[str], platform: str
) -> Optional[str]:
    """Why `row` must not be in the feed, or None when it is fine."""
    title = row.get("title") or ""
    url = row.get("item_url") or ""
    if not title:
        return REASON_NAV
    if platform == "rakuten":
        if "search.rakuten.co.jp" in url:
            return REASON_NAV
        if int(row.get("price") or 0) <= 0:
            return REASON_NO_PRICE
    if aliases and not matches_brand_aliases(title, aliases):
        return REASON_OFF_BRAND
    return None


def collect_rows(platform: str, brand_filter: Optional[str]) -> List[Dict[str, Any]]:
    query = (
        "SELECT id, platform, brand_name, title, price, item_url "
        "FROM listings WHERE platform = ?"
    )
    params: List[Any] = [platform]
    if brand_filter:
        query += " AND brand_name LIKE ?"
        params.append(f"%{brand_filter}%")
    with get_connection() as conn:
        return [dict(r) for r in conn.execute(query, params).fetchall()]


def delete_rows(ids: Sequence[int]) -> int:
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


def relabel_rows(conn, pairs: Sequence[Tuple[str, str]]) -> int:
    """Rewrite `listings.brand_name` to the catalog name.

    Only listings are touched: a row stored under a bookmark's label ("groundy
    (rakuten)") came from a target whose brand could not be resolved at the time,
    so `worker.py` fell back to `listing.brand_name = label`. Targets are left
    alone -- `bookmarks_parser.py` re-derives their labels from bookmarks.html on
    every seed run, and their `brand_id` is now repaired at upsert time.
    """
    changed = 0
    for old, new in pairs:
        cur = conn.execute(
            "UPDATE listings SET brand_name = ? WHERE brand_name = ?", (new, old)
        )
        changed += cur.rowcount or 0
    return changed


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Delete Rakuten rows that are chrome or another brand (dry run by default)"
    )
    parser.add_argument(
        "--platform", default="rakuten", help="Platform to clean (default: rakuten)"
    )
    parser.add_argument(
        "--brand", default=None, help="Only rows whose brand_name matches this"
    )
    parser.add_argument(
        "--apply", action="store_true", help="Actually delete (default: dry run)"
    )
    parser.add_argument(
        "--relabel",
        action="store_true",
        help='Rewrite orphan labels ("groundy (rakuten)") to the catalog brand name',
    )
    parser.add_argument(
        "--samples", type=int, default=3, help="Sample titles per brand"
    )
    args = parser.parse_args()

    brands = get_brands(only_active=False)
    aliases_by_id = _brand_aliases_by_id(brands)
    rows = collect_rows(args.platform, args.brand)
    if not rows:
        print(
            f"[purge] no {args.platform} rows matched (brand filter: {args.brand!r})."
        )
        return

    reasons: Dict[str, Counter] = defaultdict(Counter)
    samples: Dict[str, List[str]] = defaultdict(list)
    delete_ids: List[int] = []
    unresolved: Counter = Counter()

    resolved: Dict[str, Tuple[Optional[Dict[str, Any]], str]] = {}
    for row in rows:
        label = row.get("brand_name") or ""
        if label not in resolved:
            resolved[label] = resolve_brand(label, brands)
        brand, _how = resolved[label]
        if brand is None:
            unresolved[label] += 1
            continue
        reason = classify(row, aliases_by_id.get(brand["id"], []), args.platform)
        if reason is None:
            continue
        reasons[label][reason] += 1
        if len(samples[label]) < args.samples:
            samples[label].append(f"[{reason}] {(row.get('title') or '')[:70]}")
        delete_ids.append(row["id"])

    print(
        f"[purge] platform={args.platform} brand={args.brand or '*'} "
        f"rows={len(rows)} would_delete={len(delete_ids)}"
    )

    if reasons:
        print("\n  brand                          rows  off-brand  nav/no-price  how")
        for label, counter in sorted(
            reasons.items(), key=lambda kv: -sum(kv[1].values())
        ):
            _brand, how = resolved[label]
            print(
                f"  {label[:29]:29s} {sum(counter.values()):6d} "
                f"{counter.get(REASON_OFF_BRAND, 0):10d} "
                f"{counter.get(REASON_NAV, 0) + counter.get(REASON_NO_PRICE, 0):13d}"
                f"  {how}"
            )
        for label in list(samples)[:8]:
            print(f"\n  {label}:")
            for sample in samples[label]:
                print(f"    - {sample}")

    if unresolved:
        print("\n  kept (brand could not be resolved -- never deleted on a guess):")
        for label, count in unresolved.most_common(10):
            print(f"    {label[:40]:40s} {count:6d}")

    if not args.apply:
        print(
            "\n[purge] dry run: nothing changed. "
            "Re-run with --apply (and --relabel) to write."
        )
        return

    removed = delete_rows(delete_ids) if delete_ids else 0
    print(f"\n[purge] deleted {removed} row(s).")

    if args.relabel:
        pairs = [
            (label, brand["name"])
            for label, (brand, how) in resolved.items()
            if brand is not None and how == "alias"
        ]
        if pairs:
            with get_connection() as conn:
                changed = relabel_rows(conn, pairs)
            for old, new in pairs:
                print(f"[purge] relabelled {old!r} -> {new!r}")
            print(f"[purge] relabelled {changed} listing row(s).")
        else:
            print("[purge] no orphan brand labels to relabel.")


if __name__ == "__main__":
    main()