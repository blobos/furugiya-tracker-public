#!/usr/bin/env python3
"""
T16 cleanup — delete Kindal rows whose product vendor is not the brand they claim.

Before T16, `scrapers/kindal.py` read the card grid on a Kindal search page,
which is the store-wide newest-16 block, and stamped every row with the target's
brand. All 148 `kindal` rows in the database were collected that way: none of a
10-row sample carried the searched brand's vendor, yet 122 are filed under it.

The scraper now gates every product on its own `vendor`/`brand_*` tag, so this
tool only has to clean history. It asks the store for ground truth — one
`/products/{handle}.js` request per row gives the product's real `vendor` and
tags — and judges it with the *same* `kindal.resolve_brand()` the scraper uses,
against the aliases of the brand the row is filed under. Nothing is deleted on a
guess: a row whose page cannot be read, or whose filed brand cannot be resolved
to a catalog entry, is kept and reported.

Dry run (default -- prints the report, deletes nothing):

    uv run python tools/purge_kindal.py
    uv run python tools/purge_kindal.py --limit 20         # sample 20 rows

Apply (delete the rows proved to be off-brand):

    uv run python tools/purge_kindal.py --apply

One request per row at 1.0-2.0s pacing, so 148 rows take roughly 5 minutes.
"""
import argparse
import asyncio
import re
import sys
from collections import Counter
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

# `uv run python tools/purge_kindal.py` puts `tools/` on sys.path, not
# `python_app/`; bootstrap the app directory first (same trick as triage.py).
PYTHON_APP_DIR = Path(__file__).resolve().parent.parent
if str(PYTHON_APP_DIR) not in sys.path:
    sys.path.insert(0, str(PYTHON_APP_DIR))

from bookmarks_parser import find_matching_brand_id  # noqa: E402
from database import get_brands, get_connection  # noqa: E402
from scrapers import kindal  # noqa: E402
from scrapers.base import (  # noqa: E402
    BrowserManager,
    polite_sleep,
    reset_waf_blocks,
    set_captcha_allowed,
)

PRODUCT_JS = "https://shop.kind.co.jp/products/{handle}.js"

VERDICT_KEPT = "kept"          # the product really is the filed brand
VERDICT_OFF = "off_brand"      # the product is another brand -> delete
VERDICT_UNPROBED = "unprobed"  # page unreadable -> keep, never delete on a guess

DELETE_CHUNK = 400


def handle_from_url(url: Optional[str]) -> str:
    match = re.search(r"/products/([^/?#]+)", url or "")
    return match.group(1) if match else ""


def aliases_for_label(label: str, brands: Sequence[Dict[str, Any]]) -> List[str]:
    """The catalog alias list for the brand a row is filed under.

    Returns `[]` when the label matches no catalog brand; the caller then keeps
    the row, because an empty alias list cannot prove anything.
    """
    for brand in brands:
        if brand["name"] == label:
            return _aliases(brand)
    brand_id = find_matching_brand_id(list(brands), label or "")
    if brand_id is None:
        return []
    for brand in brands:
        if brand["id"] == brand_id:
            return _aliases(brand)
    return []


def _aliases(brand: Dict[str, Any]) -> List[str]:
    from scrapers.base import brand_aliases

    return brand_aliases(
        name=brand.get("name") or "",
        japanese_name=brand.get("japanese_name") or "",
        keyword=brand.get("keyword") or "",
        extra=brand.get("aliases") or "",
    )


def collect_rows(brand_filter: Optional[str] = None, limit: int = 0) -> List[Dict[str, Any]]:
    query = (
        "SELECT id, brand_name, title, price, item_url FROM listings "
        "WHERE platform = 'kindal'"
    )
    params: List[Any] = []
    if brand_filter:
        query += " AND brand_name LIKE ?"
        params.append(f"%{brand_filter}%")
    query += " ORDER BY id"
    if limit:
        query += " LIMIT ?"
        params.append(limit)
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


async def probe_product(context, handle: str) -> Optional[Dict[str, Any]]:
    """The store's own record for one product, or None when it cannot be read."""
    if not handle:
        return None
    try:
        response = await context.request.get(PRODUCT_JS.format(handle=handle), timeout=30000)
        if response.status != 200:
            return None
        payload = await response.json()
    except Exception as exc:  # noqa: BLE001 - a probe failure must never delete
        print(f"[purge] probe failed for {handle}: {exc}")
        return None
    return payload if isinstance(payload, dict) else None


async def audit(context, rows: Sequence[Dict[str, Any]], brands, args) -> None:
    verdicts: Counter = Counter()
    by_brand: Counter = Counter()
    samples: List[str] = []
    delete_ids: List[int] = []

    for index, row in enumerate(rows, 1):
        product = await probe_product(context, handle_from_url(row.get("item_url")))
        await polite_sleep(1.0, 2.0)

        if product is None:
            # Keep it: an unreadable page is not evidence of a wrong brand.
            verdicts[VERDICT_UNPROBED] += 1
            continue

        aliases = aliases_for_label(row.get("brand_name") or "", brands)
        actual = kindal.resolve_brand(
            {
                "vendor": product.get("vendor") or "",
                "brand_tags": kindal.brand_tags(product.get("tags")),
            },
            aliases,
        )
        if actual:
            verdicts[VERDICT_KEPT] += 1
            continue

        verdicts[VERDICT_OFF] += 1
        by_brand[row.get("brand_name") or ""] += 1
        delete_ids.append(row["id"])
        if len(samples) < args.samples:
            samples.append(
                f"{row.get('brand_name')} <- vendor={product.get('vendor')!r} "
                f"{(row.get('title') or '')[:60]}"
            )
        if args.verbose or index % 25 == 0:
            print(f"[purge] probed {index}/{len(rows)} ({verdicts[VERDICT_OFF]} off-brand so far)")

    print(
        f"\n[purge] kindal rows={len(rows)} kept={verdicts[VERDICT_KEPT]} "
        f"off_brand={verdicts[VERDICT_OFF]} unprobed={verdicts[VERDICT_UNPROBED]}"
    )
    if by_brand:
        print("  filed brand                 off-brand rows")
        for label, count in by_brand.most_common():
            print(f"  {label[:26]:26s} {count:6d}")
    if samples:
        print("\n  samples:")
        for line in samples:
            print(f"    - {line}")

    if not args.apply:
        print("\n[purge] dry run: nothing changed. Re-run with --apply to delete.")
        return

    removed = delete_rows(delete_ids) if delete_ids else 0
    print(f"\n[purge] deleted {removed} row(s).")


async def run(rows: Sequence[Dict[str, Any]], brands, args) -> None:
    reset_waf_blocks()
    set_captcha_allowed(False)
    async with BrowserManager(headless=True) as context:
        if not context:
            print("[purge] could not start a browser; nothing changed.")
            return
        await audit(context, rows, brands, args)


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Delete Kindal rows whose product vendor is not the filed brand "
                    "(dry run by default)"
    )
    parser.add_argument("--brand", default=None, help="Only rows whose brand_name matches this")
    parser.add_argument("--limit", type=int, default=0, help="Probe at most N rows (0 = all)")
    parser.add_argument("--apply", action="store_true", help="Delete the off-brand rows")
    parser.add_argument("--samples", type=int, default=10, help="Sample rows to print")
    parser.add_argument("--verbose", action="store_true", help="Log every probe")
    args = parser.parse_args()

    rows = collect_rows(args.brand, args.limit)
    if not rows:
        print("[purge] no kindal rows matched.")
        return
    print(f"[purge] probing {len(rows)} kindal row(s) against /products/<handle>.js ...")
    asyncio.run(run(rows, get_brands(only_active=False), args))


if __name__ == "__main__":
    main()