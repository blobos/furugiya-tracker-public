#!/usr/bin/env python3
"""T13.3 cleanup -- delete consignment rows whose product page is another brand.

`vector_park`, `trefac` and `bazzstore` used to stamp every card with the
*target's* brand, so a multi-brand store's results were filed under whichever brand
target fetched them first: 5 another house's shoes filed as **Mihara Yasuhiro**
via vector-park.jp, ASICS / New Balance / Hard Rock Cafe filed as **Comme des
Garçons** via bazzstore. Measured in TASKS.md §T13: bazzstore 230/555 (41.4%), vector_park
871/3,149 (27.7%), trefac 315/1,551 (20.3%) -- about **1,416 rows**.

The scrapers now derive the brand from the card (see `gate_consignment_rows` in
`scrapers/base.py`); this tool cleans up the history and is the evidence that the
gate is right. Two phases, cheapest first:

1. **Title gate** (no network): rows whose title names one of the filed brand's
   aliases are kept -- production keeps them too, so there is nothing to prove.
2. **Product page** (one request per row): every remaining row is checked against
   its own product page, which is the ground truth. A row the page proves belongs
   to another brand is deleted; a page that cannot be read keeps the row
   (`unprobed`), because an unreadable page is not evidence of a wrong brand.

Dry run (default -- prints the report, deletes nothing):

    uv run python tools/purge_offbrand_gate.py
    uv run python tools/purge_offbrand_gate.py --platform trefac --limit 20
    uv run python tools/purge_offbrand_gate.py --probe-all      # audit every row

Apply (delete only the rows the product page proved off-brand):

    uv run python tools/purge_offbrand_gate.py --apply

Pacing is 1.0-2.0s per request, so the ~1,400 title-gate suspects take roughly
40-50 minutes. Runs against `python_app/data/tracker.db` -- never the container DB.
"""
import argparse
import asyncio
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

# `uv run python tools/...` puts `tools/` on sys.path, not `python_app/`;
# bootstrap the app directory first (same trick as triage.py / purge_kindal.py).
PYTHON_APP_DIR = Path(__file__).resolve().parent.parent
if str(PYTHON_APP_DIR) not in sys.path:
    sys.path.insert(0, str(PYTHON_APP_DIR))

from bookmarks_parser import find_matching_brand_id  # noqa: E402
from database import DB_PATH, get_brands, get_connection  # noqa: E402
from scrapers.base import (  # noqa: E402
    BrowserManager,
    brand_aliases,
    matches_brand_aliases,
    polite_sleep,
    reset_waf_blocks,
    resolve_card_brand,
    set_captcha_allowed,
)

PLATFORMS = ("vector_park", "trefac", "bazzstore")

VERDICT_KEPT_TITLE = "kept_title"      # the title names the brand; nothing to probe
VERDICT_KEPT_PRODUCT = "kept_product"  # the product page names the brand
VERDICT_OFF = "off_brand"              # the product page proves another brand
VERDICT_UNPROBED = "unprobed"          # page unreadable -> keep, never delete blind

DELETE_CHUNK = 400

# vector-park.jp product page: <th>ブランド</th><td class="brand"><a>…</a></td>.
VECTOR_PARK_BRAND = re.compile(r'<td class="brand">\s*<a[^>]*>(.*?)</a>', re.S)
# trefac.jp product page: schema.org JSON-LD, else the printed brand line.
TREFAC_BRAND_LD = re.compile(r'"brand"\s*:\s*\{[^}]*?"name"\s*:\s*"([^"]+)"', re.S)
TREFAC_BRAND_HTML = re.compile(
    r'class="gdbrand[^"]*"[^>]*>[^<]*ブランド[：:]?\s*<a[^>]*>(.*?)</a>', re.S
)
_TAGS = re.compile(r"<[^>]+>")
_PARENS = re.compile(r"[【】\[\]]")


def _clean(text: str) -> str:
    return _PARENS.sub(" ", _TAGS.sub(" ", text or "")).strip()


def handle_from_url(url: Optional[str]) -> str:
    match = re.search(r"/products/([^/?#]+)", url or "")
    return match.group(1) if match else ""


def aliases_for_label(label: str, brands: Sequence[Dict[str, Any]]) -> List[str]:
    """The catalog alias list for the brand a row is filed under -> [] when unknown.

    An empty list cannot prove anything, so every such row is kept.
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
    return brand_aliases(
        name=brand.get("name") or "",
        japanese_name=brand.get("japanese_name") or "",
        keyword=brand.get("keyword") or "",
        extra=brand.get("aliases") or "",
    )


async def _get_text(context, url: str) -> Optional[str]:
    """GET a product page and decode it as UTF-8 (the headers often omit charset)."""
    try:
        response = await context.request.get(url, timeout=30000)
        if response.status != 200:
            return None
        return (await response.body()).decode("utf-8", errors="replace")
    except Exception as exc:  # noqa: BLE001 - a probe failure must never delete
        print(f"[purge] GET failed for {url}: {exc}")
        return None


async def probe_vector_park(context, url: str) -> Optional[List[str]]:
    """The item page's brand line (`<td class="brand"><a>ミハラヤスヒロ Mihara Yasuhiro</a>`)."""
    html = await _get_text(context, url)
    if html is None:
        return None
    match = VECTOR_PARK_BRAND.search(html)
    if not match:
        return None
    return [_clean(match.group(1))]


async def probe_trefac(context, url: str) -> Optional[List[str]]:
    """JSON-LD `brand.name` (cleanest), else the printed `.gdbrand` line."""
    html = await _get_text(context, url)
    if html is None:
        return None
    match = TREFAC_BRAND_LD.search(html) or TREFAC_BRAND_HTML.search(html)
    if not match:
        return None
    return [_clean(match.group(1))]


async def probe_bazzstore(context, url: str) -> Optional[List[str]]:
    """The Shopify product JSON (`.js`): `vendor` is the brand, title is a fallback.

    Numeric item URLs work (`/products/1144863563018.js` -> `vendor: "Mihara Yasuhiro"`), so
    the probe does not need the human handle.
    """
    handle = handle_from_url(url)
    if not handle:
        return None
    try:
        response = await context.request.get(
            f"https://ec.bazzstore.com/products/{handle}.js", timeout=30000
        )
        if response.status != 200:
            return None
        payload = json.loads((await response.body()).decode("utf-8", errors="replace"))
    except Exception as exc:  # noqa: BLE001 - a probe failure must never delete
        print(f"[purge] probe failed for {handle}: {exc}")
        return None
    if not isinstance(payload, dict):
        return None
    vendor = (payload.get("vendor") or "").strip()
    # The gate needs a *list* of card-side candidates; an empty list falls back to
    # the title, which is all the search tile itself offers.
    return [vendor] if vendor else []


PROBES = {
    "vector_park": probe_vector_park,
    "trefac": probe_trefac,
    "bazzstore": probe_bazzstore,
}


def verdict_for(row: Dict[str, Any], aliases: Sequence[str], candidates) -> str:
    """`kept_title` / `kept_product` / `off_brand` / `unprobed` for one row.

    Pure, so the audit's decision can be tested without a browser. It is the same
    `resolve_card_brand()` call the scrapers make, with the product page -- not the
    search card -- supplying the card-side brand.
    """
    if not aliases:
        return VERDICT_KEPT_TITLE  # nothing to prove against
    if matches_brand_aliases(row.get("title") or "", aliases):
        return VERDICT_KEPT_TITLE
    if candidates is None:
        return VERDICT_UNPROBED
    return VERDICT_KEPT_PRODUCT if resolve_card_brand(candidates, row.get("title") or "", aliases) else VERDICT_OFF


def collect_rows(
    platforms: Sequence[str], brand_filter: Optional[str] = None, limit: int = 0
) -> List[Dict[str, Any]]:
    """Every listing filed under `platforms` (optionally one brand), oldest first."""
    placeholders = ",".join("?" * len(platforms))
    query = (
        "SELECT id, platform, brand_name, title, price, item_url FROM listings "
        f"WHERE platform IN ({placeholders})"
    )
    params: List[Any] = list(platforms)
    if brand_filter:
        query += " AND brand_name LIKE ?"
        params.append(f"%{brand_filter}%")
    query += " ORDER BY platform, id"
    if limit:
        query += " LIMIT ?"
        params.append(limit)
    with get_connection() as conn:
        return [dict(r) for r in conn.execute(query, params).fetchall()]


def delete_rows(ids: Sequence[int]) -> int:
    """Delete in chunks so a large purge never builds one oversized statement."""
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


async def audit(context, rows: Sequence[Dict[str, Any]], brands, args) -> Dict[str, Any]:
    """Run the two-phase check and return the per-platform report (prints as it goes)."""
    per_platform: Dict[str, Counter] = defaultdict(Counter)
    off_by_brand: Dict[str, Counter] = defaultdict(Counter)
    samples: List[str] = []
    unprobed_samples: List[str] = []
    delete_ids: List[int] = []

    for index, row in enumerate(rows, 1):
        platform = row.get("platform") or ""
        aliases = aliases_for_label(row.get("brand_name") or "", brands)
        candidates: Optional[List[str]] = None

        # Phase 2 only runs where the title proves nothing: probing a row whose title
        # already names the brand would cost a request and change no verdict.
        needs_probe = bool(aliases) and (
            args.probe_all or not matches_brand_aliases(row.get("title") or "", aliases)
        )
        if needs_probe:
            probe = PROBES.get(platform)
            candidates = await probe(context, row.get("item_url") or "") if probe else None
            await polite_sleep(1.0, 2.0)

        verdict = verdict_for(row, aliases, candidates)
        per_platform[platform][verdict] += 1

        if verdict == VERDICT_OFF:
            off_by_brand[row.get("brand_name") or ""][platform] += 1
            delete_ids.append(row["id"])
            if len(samples) < args.samples:
                samples.append(
                    f"[{platform}] {row.get('brand_name')} <- page={candidates} "
                    f"{(row.get('title') or '')[:60]}"
                )
        elif verdict == VERDICT_UNPROBED and len(unprobed_samples) < args.samples:
            # Kept by design; listed so a human can see what "unprobed" means here.
            unprobed_samples.append(
                f"[{platform}] {row.get('brand_name')} "
                f"{(row.get('title') or '')[:45]} {row.get('item_url')}"
            )
        if args.verbose or index % 25 == 0:
            # flush=True: a redirected run must be monitorable (the ~1,400-row
            # dry run takes the better part of an hour).
            print(
                f"[purge] {index}/{len(rows)} rows "
                f"({sum(c[VERDICT_OFF] for c in per_platform.values())} off-brand so far)",
                flush=True,
            )

    report = {"rows": len(rows), "platforms": {}, "off_brand": 0}
    for platform in sorted(per_platform):
        counts = per_platform[platform]
        total = sum(counts.values())
        report["platforms"][platform] = {
            "rows": total,
            "kept": counts[VERDICT_KEPT_TITLE] + counts[VERDICT_KEPT_PRODUCT],
            "kept_by_title": counts[VERDICT_KEPT_TITLE],
            "kept_by_product": counts[VERDICT_KEPT_PRODUCT],
            "off_brand": counts[VERDICT_OFF],
            "unprobed": counts[VERDICT_UNPROBED],
        }
        report["off_brand"] += counts[VERDICT_OFF]

    print(f"\n[purge] db={DB_PATH}")
    print(f"[purge] rows={len(rows)} ({len(delete_ids)} proved off-brand)\n")
    print(f"  {'platform':12s} {'rows':>6s} {'kept':>6s} {'off':>6s} {'unprobed':>8s}")
    for platform, stats in report["platforms"].items():
        print(
            f"  {platform:12s} {stats['rows']:6d} {stats['kept']:6d} "
            f"{stats['off_brand']:6d} {stats['unprobed']:8d}"
        )
    if off_by_brand:
        print("\n  filed brand                 off-brand rows")
        for label, platforms in sorted(
            off_by_brand.items(), key=lambda kv: -sum(kv[1].values())
        ):
            detail = " ".join(f"{p}:{n}" for p, n in platforms.most_common())
            print(f"  {label[:26]:26s} {sum(platforms.values()):6d}  ({detail})")
    if samples:
        print("\n  samples:")
        for line in samples:
            print(f"    - {line}")
    if unprobed_samples:
        print("\n  unprobed (kept, page unreadable):")
        for line in unprobed_samples:
            print(f"    - {line}")

    if not args.apply:
        print("\n[purge] dry run: nothing changed. Re-run with --apply to delete.")
        return report

    removed = delete_rows(delete_ids) if delete_ids else 0
    report["deleted"] = removed
    print(f"\n[purge] deleted {removed} row(s).")
    return report


async def run(rows: Sequence[Dict[str, Any]], brands, args) -> Dict[str, Any]:
    reset_waf_blocks()
    # A purge never solves a CAPTCHA: an unreadable page must stay `unprobed`.
    set_captcha_allowed(False)
    async with BrowserManager(headless=True) as context:
        if not context:
            print("[purge] could not start a browser; nothing changed.")
            return {"rows": 0, "platforms": {}, "off_brand": 0}
        return await audit(context, rows, brands, args)


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Audit (and optionally purge) consignment rows whose product page "
                    "names a different brand than the one they are filed under (T13.3)."
    )
    parser.add_argument(
        "--platform", default="all", choices=["all", *PLATFORMS],
        help="limit to one platform (default: all three)",
    )
    parser.add_argument("--brand", default=None, help="only rows filed under this label")
    parser.add_argument(
        "--limit", type=int, default=0, help="probe at most N rows (0 = all)",
    )
    parser.add_argument(
        "--probe-all", action="store_true",
        help="probe every row, not just the ones whose title proves nothing",
    )
    parser.add_argument("--samples", type=int, default=15, help="sample lines to print")
    parser.add_argument("--verbose", action="store_true", help="log every row")
    parser.add_argument(
        "--apply", action="store_true",
        help="DELETE the rows the product page proved off-brand (default: dry run)",
    )
    return parser.parse_args(argv)


def main(argv: Optional[Sequence[str]] = None) -> None:
    args = parse_args(argv)
    platforms = PLATFORMS if args.platform == "all" else (args.platform,)
    rows = collect_rows(platforms, brand_filter=args.brand, limit=args.limit)
    if not rows:
        print("[purge] no rows matched; nothing to do.")
        return
    print(f"[purge] {len(rows)} row(s) from {', '.join(platforms)} -- db={DB_PATH}")
    asyncio.run(run(rows, get_brands(only_active=False), args))


if __name__ == "__main__":
    main()