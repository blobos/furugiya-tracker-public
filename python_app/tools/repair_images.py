#!/usr/bin/env python3
"""
Backfill missing listing thumbnails (TASKS.md section "T9").

Mercari's search grid mounts a card (title + price) before its `<img>` has a real
`src`, so a scan read at the wrong moment stored 826 listings (11.5% of the
mercari rows on 2026-10-22) with an empty `image_url`. The scraper now waits for
thumbnails to settle, but that only protects *new* captures: an old row is never
re-read, because every scan walks the newest pages first.

This tool repairs the history: for each row whose `image_url` is empty it opens
the item page once and reads `og:image` (server-rendered, so it costs one short
navigation, not a full detail scrape).

It is dry-run by default and only writes when `--apply` is passed:

    uv run python tools/repair_images.py --limit 20             # preview
    uv run python tools/repair_images.py --limit 20 --apply
    uv run python tools/repair_images.py --apply                # all of them

Pacing uses the same `polite_sleep` + `ensure_page_ok` pair as the scrapers, so
a full run (826 pages at 1.5-3s) takes roughly 30 minutes and stays polite.
"""
import argparse
import asyncio
import re
import sys
from typing import Any, Dict, List, Optional
from pathlib import Path

# `uv run python tools/repair_images.py` puts `tools/` on sys.path, not
# `python_app/`, so bootstrap the app directory (same trick as triage.py).
PYTHON_APP_DIR = Path(__file__).resolve().parent.parent
if str(PYTHON_APP_DIR) not in sys.path:
    sys.path.insert(0, str(PYTHON_APP_DIR))

from config import DEFAULT_PAGE_TIMEOUT_MS  # noqa: E402
from database import get_connection  # noqa: E402
from scrapers.base import (  # noqa: E402
    BrowserManager,
    OK,
    ensure_page_ok,
    polite_sleep,
    reset_waf_blocks,
    set_captcha_allowed,
)
from scrapers.mercari import prefer_thumbnail  # noqa: E402

# Same rejection rule as the card reader: a placeholder is not a picture.
PLACEHOLDER_RE = re.compile(
    r"(?:^data:|^blob:|no[-_]?image|noimage|placeholder|dummy|spacer\.(?:gif|png)|1x1\.(?:gif|png))",
    re.IGNORECASE,
)

# `og:image` is in the document <head>, so it is readable at `domcontentloaded`
# and needs no gallery wait. The DOM fallback covers a page with no meta tag.
OG_IMAGE_JS = r"""
    () => {
        const meta = (sel) => {
            const el = document.querySelector(sel);
            return el ? String(el.getAttribute('content') || el.getAttribute('href') || '').trim() : '';
        };
        const tagged = meta('meta[property="og:image"]') ||
                       meta('meta[name="twitter:image"]') ||
                       meta('link[rel="image_src"]');
        if (tagged) return tagged;
        const photo = document.querySelector('[data-testid="item-photo-1"] img, [data-testid="item-gallery"] img, img');
        if (!photo) return '';
        return photo.currentSrc || photo.getAttribute('src') || '';
    }
"""


def find_blank_rows(platform: str, limit: Optional[int]) -> List[Dict[str, str]]:
    query = """
        SELECT id, item_url, title
        FROM listings
        WHERE platform = ?
          AND (image_url IS NULL OR image_url = '')
          AND item_url LIKE 'http%'
        ORDER BY first_seen_at DESC
    """
    params: List[Any] = [platform]
    if limit:
        query += " LIMIT ?"
        params.append(limit)

    with get_connection() as conn:
        rows = conn.execute(query, params).fetchall()
    return [{"id": str(r[0]), "item_url": r[1], "title": r[2] or ""} for r in rows]


def save_image_url(listing_id: str, image_url: str) -> None:
    with get_connection() as conn:
        conn.execute(
            "UPDATE listings SET image_url = ? WHERE id = ? "
            "AND (image_url IS NULL OR image_url = '')",
            (image_url, listing_id),
        )


async def read_og_image(context, item_url: str, timeout_ms: int) -> str:
    page = await context.new_page()
    try:
        await page.goto(item_url, wait_until="domcontentloaded", timeout=timeout_ms)
        await polite_sleep(1.0, 2.0)
        if await ensure_page_ok(page, "mercari", item_url) != OK:
            return ""
        candidate = (await page.evaluate(OG_IMAGE_JS) or "").strip()
        if not candidate.lower().startswith(("http://", "https://")):
            return ""
        if PLACEHOLDER_RE.search(candidate):
            return ""
        return prefer_thumbnail(candidate)
    except Exception as exc:  # noqa: BLE001 - one bad page must not stop the run
        print(f"[WARN] could not read {item_url}: {exc}")
        return ""
    finally:
        await page.close()


async def run_repair(
    platform: str,
    limit: Optional[int],
    apply: bool,
    headless: bool,
    display: Optional[str],
    allow_captcha: bool,
    timeout_ms: int,
) -> None:
    rows = find_blank_rows(platform, limit)
    print(f"[{platform}] {len(rows)} row(s) with no image_url" + ("" if apply else " (dry run)"))
    if not rows:
        return

    set_captcha_allowed(allow_captcha)
    reset_waf_blocks()

    repaired = 0
    unresolved = 0
    async with BrowserManager(headless=headless, display=display) as context:
        if not context:
            print("[FATAL] could not start a browser context")
            return
        for idx, row in enumerate(rows, 1):
            image_url = await read_og_image(context, row["item_url"], timeout_ms)
            label = (row["title"] or row["item_url"])[:48]
            if not image_url:
                unresolved += 1
                print(f"[{idx}/{len(rows)}] no image  {label}")
                continue
            repaired += 1
            print(f"[{idx}/{len(rows)}] {image_url[:64]}  <- {label}")
            if apply:
                save_image_url(row["id"], image_url)

    verb = "repaired" if apply else "recoverable"
    print(f"\n{verb}: {repaired}/{len(rows)}  unresolved: {unresolved}")
    if not apply:
        print("dry run: nothing written. Re-run with --apply to save these URLs.")


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Backfill empty listing image_url values from the item page's og:image"
    )
    parser.add_argument("--platform", type=str, default="mercari",
                        help="Platform to repair (default: mercari)")
    parser.add_argument("--limit", type=int, default=None,
                        help="Max rows to repair this run (default: all)")
    parser.add_argument("--apply", action="store_true",
                        help="Write the recovered URLs to the database (default: dry run)")
    parser.add_argument("--headed", action="store_true", help="Run with a visible browser")
    parser.add_argument("--display", type=str, default=None,
                        help="X display for a headed run (e.g. :99)")
    parser.add_argument("--allow-captcha", action="store_true",
                        help="Allow an interactive challenge to block for a human ack")
    parser.add_argument("--timeout-ms", type=int, default=DEFAULT_PAGE_TIMEOUT_MS,
                        help="Per-navigation timeout in ms")
    args = parser.parse_args()

    asyncio.run(
        run_repair(
            platform=args.platform,
            limit=args.limit,
            apply=args.apply,
            headless=not args.headed,
            display=args.display,
            allow_captcha=args.allow_captcha,
            timeout_ms=args.timeout_ms,
        )
    )


if __name__ == "__main__":
    main()