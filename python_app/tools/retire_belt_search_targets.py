#!/usr/bin/env python3
"""T72 -- retire the targets that search a product *category* instead of a brand.

The bug was one catalogue row. A `bookmarks_parser.MASTER_CATALOG` entry carried
`keyword: "ベルト"` ("belt") -- a category, not a brand -- and that single field
built every store search for the brand. Eight targets (not five: the two parked stores,
2ndstreet and ragtag, were generated from it too) searched ベルト, so their pages were
other brands' belts, and 235 stored rows came to be filed under `brand_name = 'ベルト'`.

§T72 fixes the **source** (the row's keyword is the brand name now, and
`seed_consignment_targets()` refuses a category term). This tool fixes the **stored**
targets, because nothing else can:

1. **A re-seed cannot retire them.** `seed_consignment_targets()` is gap-filling -- it skips
   any brand that already has a target on a store -- so it leaves the belt searches in place.
2. **`upsert_target()` is keyed on the URL.** A corrected row produces a *new* URL, so the
   old one is never rewritten; it would keep being swept beside the new one.
3. **`upsert_brand()` will not overwrite a non-empty `keyword`/`notes`** (`COALESCE` /
   `!= ''` guards), so an existing volume keeps `keyword = 'ベルト'` on the brand row until
   this tool sets it. The catalogue file is the source of truth; the DB is a copy.

What it does:

- **brand row** -- the entry's `keyword` becomes its catalogue `name`, and `notes` is
  replaced with the catalogue's note (so it no longer says the category *is* the search
  term). A no-op on a DB that already carries the corrected row.
- **belt targets** -- every `targets` row whose decoded URL carries a category word from
  `bookmarks_parser.CATEGORY_SEARCH_TERMS` is **deactivated, not deleted**
  (`is_active = 0`): an inactive target is not swept, and the row stays as the audit trail
  of what ran. The brand search is then ensured with `upsert_target()`, so the brand stays
  covered exactly as `bookmarks_parser.parse_and_seed()` would cover it on a fresh volume.

The 235 `brand_name = 'ベルト'` listings are **not touched**. They are real products (POLO
RALPH LAUREN, ZARA and unbranded belts); the read path that files them honestly is §T70.
This tool never issues a `DELETE`.

Usage (inside the image, against the mounted `tracker_data` volume):

    docker compose run --rm --entrypoint python worker tools/retire_belt_search_targets.py
    docker compose run --rm --entrypoint python worker tools/retire_belt_search_targets.py --apply

Exit code: 0 for a dry run or a completed apply.
"""
import argparse
import sys
import urllib.parse
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

# `python tools/<tool>.py` puts `tools/` on sys.path, not the app directory; bootstrap it
# first (the same trick purge_rakuten_padding.py uses).
PYTHON_APP_DIR = Path(__file__).resolve().parent.parent
if str(PYTHON_APP_DIR) not in sys.path:
    sys.path.insert(0, str(PYTHON_APP_DIR))

import database  # noqa: E402
from bookmarks_parser import (  # noqa: E402
    CONSIGNMENT_URL_BUILDERS,
    MASTER_CATALOG,
    build_consignment_url,
    find_matching_brand_id,
    search_term_for_brand,
)
from database import get_brands, get_connection  # noqa: E402

try:
    # §T72's tripwire list. The fallback exists so this tool still *loads* against a tree
    # that predates it (the red-proof run on `main`); on a §T72 tree the import succeeds.
    from bookmarks_parser import CATEGORY_SEARCH_TERMS
except ImportError:  # pragma: no cover - only on a pre-§T72 tree
    CATEGORY_SEARCH_TERMS = frozenset({
        "ベルト", "バッグ", "財布", "シューズ", "パンツ", "シャツ",
    })

BRAND_NAME = "Beautiful People"


# ---------------------------------------------------------------------------
# The pure decision layer -- testable with no database at all
# ---------------------------------------------------------------------------

def catalogue_row(name: str = BRAND_NAME) -> Optional[Dict[str, Any]]:
    """The catalogue entry for `name` (the source of truth this tool copies from)."""
    for item in MASTER_CATALOG:
        if item.get("name") == name:
            return dict(item)
    return None


def url_search_terms(url: str) -> List[str]:
    """Every search term a target URL carries, decoded (`?q=`, `?kw=`, `?srchword=`...)."""
    try:
        query = urllib.parse.urlparse(url or "").query
    except ValueError:
        return []
    params = urllib.parse.parse_qs(query)
    return [value for values in params.values() for value in values if value]


def is_category_target(url: str, terms: Sequence[str] = CATEGORY_SEARCH_TERMS) -> bool:
    """True when the target searches a product category rather than a brand (§T72).

    Matched on the **decoded** query values, so `%E3%83%99%E3%83%AB%E3%83%88` and a literal
    `ベルト` are the same finding -- which is the acceptance criterion's point.
    """
    return any(value.strip() in terms for value in url_search_terms(url))


def brand_row_is_stale(brand: Dict[str, Any], row: Dict[str, Any]) -> bool:
    """True when the DB's brand row disagrees with the catalogue about `keyword`/`notes`."""
    return (
        (brand.get("keyword") or "") != (row.get("keyword") or "")
        or (brand.get("notes") or "") != (row.get("notes") or "")
    )


def replacement_target(target: Dict[str, Any], search_row: Dict[str, Any]
                       ) -> Optional[Tuple[str, str, str]]:
    """`(url, label, sort_mode)` that covers the same scope with the brand as the term.

    - **mercari** keeps the URL's own filters (`brand_id`, `category_id`, `exclude_keyword`)
      and only drops the category `keyword` -- the belt scope is the category filter, which
      is a filter and not a search term.
    - **a consignment store** keeps the store's verified URL shape
      (`CONSIGNMENT_URL_BUILDERS`) and the row's own label, so a later re-seed recognises
      the row as covering the brand and stays a no-op.

    Returns `None` when the row cannot be covered (no builder, no usable term) -- the
    caller reports it rather than inventing a URL.
    """
    platform = target.get("platform") or ""
    if platform == "mercari":
        parsed = urllib.parse.urlparse(target["url"])
        params = [
            (key, value)
            for key, value in urllib.parse.parse_qsl(parsed.query, keep_blank_values=True)
            if key != "keyword"
        ]
        return (
            urllib.parse.urlunparse(parsed._replace(query=urllib.parse.urlencode(params))),
            target.get("label") or "",
            target.get("sort_mode") or "date",
        )
    if platform in CONSIGNMENT_URL_BUILDERS:
        term = search_term_for_brand(search_row or {"name": BRAND_NAME})
        if not term:
            return None
        return (
            build_consignment_url(platform, term),
            target.get("label") or "",
            target.get("sort_mode") or "date",
        )
    return None


# ---------------------------------------------------------------------------
# Reading the database
# ---------------------------------------------------------------------------

def all_targets() -> List[Dict[str, Any]]:
    """Every target row, active or not (the tool must also retire an inactive leftover)."""
    with get_connection() as conn:
        rows = conn.execute("SELECT * FROM targets ORDER BY platform ASC, id ASC").fetchall()
    return [dict(r) for r in rows]


def belt_target_rows() -> List[Dict[str, Any]]:
    """Every target row whose URL searches a category word, active or not."""
    return [t for t in all_targets() if is_category_target(t.get("url") or "")]


def brand_row(name: str = BRAND_NAME) -> Optional[Dict[str, Any]]:
    for brand in get_brands(only_active=False):
        if brand.get("name") == name:
            return brand
    return None


def belt_listing_counts() -> Dict[str, int]:
    """The stored rows filed under a category name, per platform.

    Reported only, so it is visible that they are untouched. Every word comes from
    `CATEGORY_SEARCH_TERMS` rather than a literal, so this file names no private brand --
    and all of them are asked for, not just one (an earlier version took
    `sorted(...)[0]`, which is `シャツ` and counted 0).
    """
    words = sorted(CATEGORY_SEARCH_TERMS)
    clause = " OR ".join("brand_name LIKE ?" for _ in words)
    params = tuple(f"%{word}%" for word in words)
    with get_connection() as conn:
        rows = conn.execute(
            f"SELECT platform, COUNT(*) AS n FROM listings "
            f"WHERE {clause} GROUP BY platform ORDER BY platform",
            params,
        ).fetchall()
    return {row["platform"]: row["n"] for row in rows}


# ---------------------------------------------------------------------------
# Writing
# ---------------------------------------------------------------------------

def apply(row: Dict[str, Any], brands: Sequence[Dict[str, Any]]) -> Dict[str, int]:
    """Fix the brand row, then retire + replace every category target.

    Deactivating rather than deleting is the whole safety story: a retired target keeps its
    row (and its `last_scanned_at`) as the record of what ran, and `worker` never sweeps an
    inactive target. Re-running is safe -- a second run finds nothing to retire because the
    replacement URLs are not category targets, and the brand row is then already current.
    """
    counts = {"brands_updated": 0, "targets_retired": 0, "targets_added": 0, "uncovered": 0}
    targets = belt_target_rows()
    brand = brand_row()
    if brand and brand_row_is_stale(brand, row):
        with get_connection() as conn:
            conn.execute(
                "UPDATE brands SET keyword = ?, notes = ? WHERE id = ?",
                (row.get("keyword") or "", row.get("notes") or "", brand["id"]),
            )
        counts["brands_updated"] += 1
        brand = brand_row()
    brand_id = brand["id"] if brand else find_matching_brand_id(list(brands), BRAND_NAME)
    # The brand's own name is the consignment search term now (`keyword` == `name`); the
    # row is passed explicitly so the replacement URL is the one a fresh seed would build.
    search_row = {"name": BRAND_NAME, "keyword": (brand or {}).get("keyword") or ""}
    existing_urls = {t.get("url") for t in all_targets()}
    for target in targets:
        with get_connection() as conn:
            conn.execute("UPDATE targets SET is_active = 0 WHERE id = ?", (target["id"],))
        counts["targets_retired"] += 1
        replacement = replacement_target(target, search_row)
        if replacement is None:
            counts["uncovered"] += 1
            print(f"  [WARN] {target.get('platform')}: {target.get('url')} -- no replacement")
            continue
        url, label, sort_mode = replacement
        if is_category_target(url):
            counts["uncovered"] += 1
            print(f"  [WARN] {target.get('platform')}: replacement is still a category: {url}")
            continue
        database.upsert_target(
            url=url,
            platform=target.get("platform") or "",
            label=label,
            brand_id=brand_id,
            sort_mode=sort_mode,
            category_id=target.get("category_id") or "",
        )
        if url not in existing_urls:
            counts["targets_added"] += 1
            existing_urls.add(url)
    return counts


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--apply", action="store_true",
                        help="Write the fix. Default: a dry run that changes nothing.")
    return parser.parse_args(argv)


def print_report(row, brand, targets, listings) -> None:
    print(f"[T72] catalogue row: {BRAND_NAME}")
    if row is None:
        print("  [WARN] not in MASTER_CATALOG -- nothing to copy; the brand row is left alone")
    else:
        print(f"  keyword -> {row.get('keyword')!r}")
        print(f"  notes   -> {row.get('notes')!r}")
    if brand is None:
        print(f"  [WARN] no {BRAND_NAME!r} row in this database (nothing to update)")
    else:
        state = "STALE -- differs from the catalogue" if row and brand_row_is_stale(brand, row) \
            else "already correct"
        print(f"  db keyword {brand.get('keyword')!r} / notes {brand.get('notes')!r} -> {state}")
    print(f"\n[T72] targets searching a category word: {len(targets)}")
    print("  id    platform      active  search term        url")
    for target in targets:
        terms = ", ".join(url_search_terms(target.get("url") or ""))
        print(f"  {target['id']:<5} {target.get('platform') or '':<13} "
              f"{'yes' if target.get('is_active') else 'no':<7} {terms[:18]:<18} "
              f"{target.get('url')}")
    total = sum(listings.values()) or 0
    detail = ", ".join(f"{platform} {n}" for platform, n in listings.items()) or "none"
    print(f"\n[T72] stored listings filed under a category name: {total} ({detail})")
    print("  -> NOT touched: they are real products. The read path is §T70. "
          "This tool never issues a DELETE.")


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = parse_args(argv)
    database.init_db()
    row = catalogue_row()
    brand = brand_row()
    targets = belt_target_rows()
    listings = belt_listing_counts()

    print_report(row, brand, targets, listings)

    if not args.apply:
        print("\n[T72] dry run: nothing changed. Re-run with --apply to retire the "
              "category searches and point the brand at its own name.")
        return 0

    if row is None:
        print("\n[T72] refused: the catalogue has no such row, so there is nothing to copy.")
        return 1
    counts = apply(row, get_brands(only_active=False))
    print(f"\n[T72] applied: brands updated {counts['brands_updated']}, "
          f"targets retired {counts['targets_retired']}, "
          f"targets added {counts['targets_added']}, uncovered {counts['uncovered']}")
    remaining = belt_target_rows()
    active = [t for t in remaining if t.get("is_active")]
    print(f"[T72] remaining category-searching targets: {len(remaining)} "
          f"({len(active)} active)")
    after = belt_listing_counts()
    print(f"[T72] stored listings filed under a category name: {sum(after.values())} "
          f"(was {sum(listings.values())})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
