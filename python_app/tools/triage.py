#!/usr/bin/env python3
"""
T0 -- Read-only triage harness (TASKS.md section "T0").

Prints ONE classified line per (target, platform):

    target -> HTTP status/title -> card-selector hit count -> items parsed
           -> items offered to the DB -> rows in SQLite -> rows visible via the
              feed query

and dumps each probed page's <title> + the first 2 KB of HTML under
`data/triage/<platform>-<timestamp>/`.

The `FEED` column is the number of rows `/api/listings?platform=<p>` would return:
it calls the same `database.get_recent_listings()` the endpoint calls, with the
same default global limit.

This tool NEVER writes to the database: it does not call `upsert_listing`,
`record_scan_start` / `record_scan_end`, or `init_db`. It is a diagnostic only.

Usage (from `python_app/`):

    uv run python tools/triage.py --platform ragtag --limit 1
    uv run python tools/triage.py --limit 1
    uv run python tools/triage.py --platform mercari --limit 2 --headed
"""
import argparse
import asyncio
import hashlib
import json
import sys
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

# `uv run python tools/triage.py` puts `tools/` on sys.path, not `python_app/`,
# so bootstrap the app directory before importing the app modules (the same
# trick `tests/conftest.py` uses for pytest).
PYTHON_APP_DIR = Path(__file__).resolve().parent.parent
if str(PYTHON_APP_DIR) not in sys.path:
    sys.path.insert(0, str(PYTHON_APP_DIR))

from config import DATA_DIR, DEFAULT_PAGE_TIMEOUT_MS, is_platform_disabled  # noqa: E402
from database import get_connection, get_recent_listings, get_targets  # noqa: E402
from scrapers.base import (  # noqa: E402
    BrowserManager,
    advertised_count,
    aliases_for_target,
    classify_page,
    count_selector,
    get_page_stops,
    get_waf_blocks,
    polite_sleep,
    reset_page_stops,
    reset_waf_blocks,
    set_captcha_allowed,
    wait_for_any,
)
from scrapers.bazzstore import scrape_bazzstore  # noqa: E402
from scrapers.consignment import scrape_consignment_store  # noqa: E402
from scrapers.kindal import CARD_SELECTOR as KINDAL_CARD_SELECTOR  # noqa: E402
from scrapers.kindal import scrape_kindal  # noqa: E402
from scrapers.mercari import (
    DOM_CARD_SELECTOR as MERCARI_CARD_SELECTOR,  # noqa: E402
)
from scrapers.mercari import scrape_mercari  # noqa: E402
from scrapers.ragtag import scrape_ragtag  # noqa: E402
from scrapers.rakuten import CARD_SELECTOR as RAKUTEN_CARD_SELECTOR  # noqa: E402
from scrapers.rakuten import scrape_rakuten  # noqa: E402
from scrapers.secondstreet import scrape_secondstreet  # noqa: E402
from scrapers.trefac import scrape_trefac  # noqa: E402
from scrapers.vector_park import scrape_vector_park  # noqa: E402

ScraperFn = Callable[..., Any]

# platform -> (scraper function, the scraper's OWN card selector).
#
# The selector is the exact expression the scraper's DOM reader queries, so the
# hit count separates "no cards rendered" (WAF block / selector drift) from
# "cards rendered but the scraper dropped every row" (price 0, sold, ...).
PLATFORM_SPECS: Dict[str, Tuple[Optional[ScraperFn], str]] = {
    # mercari exposes the exact selector it waits for -- reuse it instead of
    # duplicating the string, so this probe can never silently drift from it.
    "mercari": (scrape_mercari, MERCARI_CARD_SELECTOR),
    "rakuten": (
        scrape_rakuten,
        RAKUTEN_CARD_SELECTOR,
    ),
    "2ndstreet": (scrape_secondstreet, "li.itemCard"),
    "ragtag": (scrape_ragtag, "div.search-result__item"),
    "trefac": (scrape_trefac, "li.p-itemlist_item"),
    "kindal": (scrape_kindal, KINDAL_CARD_SELECTOR),
    "vector_park": (scrape_vector_park, "div.item"),
    "bazzstore": (
        scrape_bazzstore,
        'li.snize-product, .snize-product, .snize-item, [class*="snize-product"]',
    ),
}

# `scrapers/consignment.py` carries this list inline (it is the generic fallback
# for any consignment store without a dedicated parser).
GENERIC_CONSIGNMENT_SELECTOR = (
    'article, .item, .goodsItem, .product-item, .card, '
    '[class*="item-list"] li, li.list__item'
)


def scannable_platforms(platforms: List[str], allow_parked: bool = False) -> List[str]:
    """Drop platforms parked in `config.DISABLED_PLATFORMS` (§T10).

    Kept pure so the skip is unit-testable without launching a browser. `allow_parked`
    is the deliberate probe override, mirroring `DISABLED_PLATFORMS=""` for the worker.
    """
    if allow_parked:
        return list(platforms)
    return [p for p in platforms if not is_platform_disabled(p)]


def scraper_for(platform: str) -> ScraperFn:
    """The scraper `worker.run_scan` would use, with the generic fallback."""
    spec = PLATFORM_SPECS.get(platform)
    if spec and spec[0] is not None:
        return spec[0]

    async def _generic(context, url, brand_name: str = ""):
        return await scrape_consignment_store(
            context, url, platform=platform, brand_name=brand_name
        )

    return _generic


def selector_for(platform: str) -> str:
    """The card selector to count hits for, with the generic fallback."""
    spec = PLATFORM_SPECS.get(platform)
    return spec[1] if spec else GENERIC_CONSIGNMENT_SELECTOR


def target_brand(target: Dict[str, Any]) -> str:
    return target.get("brand_name") or target.get("label") or ""


# ---------------------------------------------------------------------------
# Read-only DB probes. Every one returns -1 on failure so a diagnostic run can
# never crash (or be mistaken for a real 0).
# ---------------------------------------------------------------------------
def db_row_count(platform: str) -> int:
    try:
        with get_connection() as conn:
            row = conn.execute(
                "SELECT COUNT(*) FROM listings WHERE platform = ?", (platform,)
            ).fetchone()
        return int(row[0]) if row else 0
    except Exception:
        return -1


def db_keys_present(platform: str, item_keys: List[str]) -> int:
    """How many of this run's parsed `item_key`s already exist in SQLite."""
    if not item_keys:
        return 0
    try:
        placeholders = ",".join("?" for _ in item_keys)
        with get_connection() as conn:
            row = conn.execute(
                "SELECT COUNT(*) FROM listings "
                f"WHERE platform = ? AND item_key IN ({placeholders})",
                [platform, *item_keys],
            ).fetchone()
        return int(row[0]) if row else 0
    except Exception:
        return -1


def feed_visible(platform: str, limit: int, days: int) -> int:
    """Rows the feed endpoint would actually return for this platform."""
    try:
        return len(get_recent_listings(limit=limit, platform=platform, days=days))
    except Exception:
        return -1


def parity_row(platform: str, url: str, hits: int, advertised: Optional[int],
               parsed: int, stop_entry: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Advertised vs read for one target, split into where the cards went.

    Read-only and pure, so the arithmetic is testable without a browser:

    - `depth_pct`   = kept / advertised -- the number §T13.2 is about. It can only
                      approach 100% if the walk reads every page the store serves.
    - `match_pct`   = examined / cards -- did the scraper's DOM reader recognise the
                      cards the grid rendered (selector drift, widget hydration). Both
                      sides are whole-walk totals: the recorded `cards` is the last
                      page's grid while `examined` covers every page, so dividing one
                      by the other read Rakuten as 1,900% "matched".
    - `gate_pct`    = kept / examined -- the brand gate's share (expected to be low
                      on a multi-brand store: that is the gate working).
    - `parser_pct`  = kept / cards on page 1 -- the "223 cards -> 6 parsed" number the
                      triage report used to quote, reframed: it is a *page-1* ratio,
                      and page 1 usually holds only a fraction of the result set.

    Every ratio is None when its denominator was not measured, so a missing number is
    never printed as 0%.
    """
    cards = stop_entry.get("cards_total") if stop_entry else None
    if cards is None:
        cards = stop_entry.get("cards") if stop_entry else None
    examined = stop_entry.get("examined") if stop_entry else None
    pages = stop_entry.get("pages") if stop_entry else None
    reason = stop_entry.get("reason") if stop_entry else None

    def ratio(num, den):
        if not den or num is None:
            return None
        return round(100.0 * num / den, 1)

    return {
        "platform": platform,
        "url": url,
        "advertised": advertised,
        "read": parsed,
        "pages": pages,
        "stop": reason,
        "cards_page1": hits if hits and hits > 0 else None,
        "examined": examined,
        "depth_pct": ratio(parsed, advertised),
        "match_pct": ratio(examined, cards),
        "gate_pct": ratio(parsed, examined),
        "parser_pct": ratio(parsed, hits if hits and hits > 0 else None),
    }


async def probe_target(
    context,
    target: Dict[str, Any],
    selector: str,
    dump_dir: Path,
    timeout_ms: int,
    settle_sec: float,
) -> Dict[str, Any]:
    """Load one target once and classify WHY it yields (or does not yield) rows."""
    platform = target["platform"]
    url = target["url"]
    row: Dict[str, Any] = {
        "platform": platform,
        "url": url,
        "label": target_brand(target),
        "http_status": None,
        "title": "",
        "state": "unknown",
        "settled": False,
        "hits": -1,
        "advertised": None,
        "parsed": -1,
        "keys_in_db": -1,
        "db_rows": -1,
        "feed_rows": -1,
        "dump": "",
    }

    page = await context.new_page()
    try:
        response = await page.goto(
            url, wait_until="domcontentloaded", timeout=timeout_ms
        )
        row["http_status"] = response.status if response else None
        try:
            row["title"] = (await page.title() or "").strip()
        except Exception:
            row["title"] = ""
        row["state"] = await classify_page(page, url)
        # Wait (bounded) for the card grid to hydrate before counting hits, the way
        # every scraper does -- otherwise a client-rendered page falsely reports 0
        # hits even though the scraper then goes on to parse rows.
        row["settled"] = await wait_for_any(page, [selector], timeout=settle_sec)
        row["hits"] = await count_selector(page, selector)
        # What the store claims for the whole result set (TASKS.md §T13.2). Read on
        # the same page 1 the scraper sees, so DEPTH compares like with like: one
        # page of hits cannot be near an advertised total no matter how good the
        # parser is, which is why the walk (not this probe) owns that number.
        row["advertised"] = await advertised_count(page)

        try:
            html = await page.content()
        except Exception:
            html = ""
        digest = hashlib.md5(url.encode("utf-8")).hexdigest()[:8]
        dump_file = dump_dir / f"{platform}-{digest}.html"
        dump_file.write_text(
            "<!-- triage probe\n"
            f"url: {url}\n"
            f"http_status: {row['http_status']}\n"
            f"title: {row['title']}\n"
            f"state: {row['state']}\n"
            f"selector: {selector}\n"
            f"hits: {row['hits']}\n"
            "-->\n" + html[:2048],
            encoding="utf-8",
        )
        row["dump"] = str(dump_file)
    except Exception as exc:
        row["state"] = f"error: {exc}"
    finally:
        await page.close()

    return row


async def run_triage(
    platform_filter: Optional[str],
    limit: int,
    headless: bool,
    allow_captcha: bool,
    display: Optional[str],
    timeout_ms: int,
    out_dir: Path,
    feed_limit: int,
    feed_days: int,
    settle_sec: float,
    allow_parked: bool = False,
) -> List[Dict[str, Any]]:
    set_captcha_allowed(allow_captcha)
    reset_waf_blocks()
    # The parity columns read each scraper's own `[PAGE]` entry for the target it
    # just walked, so the per-scan telemetry starts empty (TASKS.md §T13.2).
    reset_page_stops()

    if platform_filter:
        requested = [platform_filter]
    else:
        requested = sorted({t["platform"] for t in get_targets(only_active=True)})

    # This harness calls the scrapers directly, so it is the one path that would still
    # hit a parked (§T10) site. `--allow-parked` is the explicit probe override.
    platforms = scannable_platforms(requested, allow_parked=allow_parked)
    skipped = sorted(set(requested) - set(platforms))
    if skipped:
        print(
            f"[SKIP] parked platform(s): {', '.join(skipped)} "
            '(probe anyway with --allow-parked or DISABLED_PLATFORMS="")'
        )

    results: List[Dict[str, Any]] = []
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    out_dir.mkdir(parents=True, exist_ok=True)

    if not platforms:
        print("[SKIP] nothing to probe: every requested platform is parked.")
        return results

    async with BrowserManager(headless=headless, display=display) as context:
        if context is None:
            print(
                "[ERROR] Could not start the browser context; aborting. "
                "(No DB writes were attempted.)"
            )
            return results

        for platform in platforms:
            targets = get_targets(platform=platform, only_active=True)[:limit]
            if not targets:
                print(f"[SKIP] {platform}: no active targets.")
                continue

            scraper = scraper_for(platform)
            selector = selector_for(platform)
            platform_dir = out_dir / f"{platform}-{stamp}"
            platform_dir.mkdir(parents=True, exist_ok=True)
            print(
                f"\n=== {platform.upper()} -- {len(targets)} target(s) "
                f"| selector: {selector} ==="
            )

            for idx, target in enumerate(targets, 1):
                url = target["url"]
                brand_name = target_brand(target)
                print(f"[{idx}/{len(targets)}] {url}")

                row = await probe_target(
                    context, target, selector, platform_dir, timeout_ms, settle_sec
                )

                # Run the real scraper body on its own page, exactly as a live
                # scan would, so "parsed" is measured against production code.
                await polite_sleep()
                try:
                    # Rakuten, Kindal, Trefac, Vector Park and Bazzstore gate rows on the target's
                    # brand aliases; pass the same list the worker passes so "parsed"
                    # means "would be saved".
                    extra_kwargs = (
                        {"brand_aliases": aliases_for_target(target)}
                        if platform in ("rakuten", "kindal", "trefac", "vector_park", "bazzstore")
                        else {}
                    )
                    items = await scraper(
                        context, url, brand_name=brand_name, **extra_kwargs
                    )
                except Exception as exc:
                    items = []
                    print(f"  [ERROR] scraper raised: {exc}")

                row["parsed"] = len(items)
                keys = [it.get("item_key") for it in items if it.get("item_key")]
                row["keys_in_db"] = db_keys_present(platform, keys)
                row["db_rows"] = db_row_count(platform)
                row["feed_rows"] = feed_visible(platform, feed_limit, feed_days)
                # The scraper's own `[PAGE]` entry for this target: the walk recorded
                # `adv=`/`cards=`/`examined=` while it ran, so parity is measured by
                # production code, not re-derived here (TASKS.md §T13.2, read-only).
                stops = [s for s in get_page_stops() if s.get("url") == url]
                stop_entry = stops[-1] if stops else None
                row["stop"] = stop_entry.get("reason") if stop_entry else None
                row["pages"] = stop_entry.get("pages") if stop_entry else None
                if row["advertised"] is None and stop_entry:
                    row["advertised"] = stop_entry.get("advertised")
                row["parity"] = parity_row(
                    platform, url, row["hits"], row["advertised"],
                    row["parsed"], stop_entry,
                )
                results.append(row)

                print(
                    f"  http={row['http_status']} state={row['state']} "
                    f"settled={row['settled']} hits={row['hits']} "
                    f"adv={row['advertised']} parsed={row['parsed']} "
                    f"pages={row['pages']} stop={row['stop']} "
                    f"keys_in_db={row['keys_in_db']} db_rows={row['db_rows']} "
                    f"feed={row['feed_rows']}"
                )

    return results


def print_table(results: List[Dict[str, Any]]) -> None:
    if not results:
        print("\nNo targets were probed.")
        return

    headers = [
        "PLATFORM", "HTTP", "STATE", "SETTLED", "HITS", "PARSED",
        "KEYS_IN_DB", "DB_ROWS", "FEED", "TITLE", "URL",
    ]
    rows = [
        [
            r["platform"],
            str(r["http_status"]),
            str(r["state"])[:20],
            str(r["settled"]),
            str(r["hits"]),
            str(r["parsed"]),
            str(r["keys_in_db"]),
            str(r["db_rows"]),
            str(r["feed_rows"]),
            str(r["title"])[:40],
            r["url"],
        ]
        for r in results
    ]
    widths = [
        max([len(headers[i])] + [len(row[i]) for row in rows])
        for i in range(len(headers))
    ]
    print("\n" + "  ".join(h.ljust(widths[i]) for i, h in enumerate(headers)))
    print("  ".join("-" * w for w in widths))
    for row in rows:
        print("  ".join(row[i].ljust(widths[i]) for i in range(len(headers))))


def print_parity(results: List[Dict[str, Any]]) -> None:
    """Advertised-vs-read parity per target (TASKS.md §T13.2 acceptance (a)).

    One row per probed target plus a per-platform roll-up, so a store that renders
    far more than it reads shows the same ratio the walk reported:

    - `DEPTH`    kept / advertised -- the §T13.2 number.
    - `MATCH`    examined / cards on the last page -- the scraper's own reader.
    - `GATE`     kept / examined -- off-brand share (low on a multi-brand store).
    - `PAGE1`    kept / cards on page 1 -- the old "N cards -> M parsed" figure.

    `-` means "not measured" (the store states no count, or the platform's walk does
    not count its grid), never zero.
    """
    rows = [r["parity"] for r in results if r.get("parity")]
    if not rows:
        return

    def pct(value):
        return "-" if value is None else f"{value:.1f}%"

    def num(value):
        return "-" if value is None else str(value)

    headers = ["PLATFORM", "ADVERTISED", "READ", "PAGES", "STOP", "DEPTH", "MATCH", "GATE", "PAGE1", "URL"]
    table = [
        [
            r["platform"],
            num(r["advertised"]),
            num(r["read"]),
            num(r["pages"]),
            str(r["stop"] or "-"),
            pct(r["depth_pct"]),
            pct(r["match_pct"]),
            pct(r["gate_pct"]),
            pct(r["parser_pct"]),
            r["url"],
        ]
        for r in rows
    ]
    widths = [max([len(h)] + [len(row[i]) for row in table]) for i, h in enumerate(headers)]
    print("\nADVERTISED-vs-READ PARITY (read-only; from each scraper's own [PAGE] telemetry)")
    print("  ".join(h.ljust(widths[i]) for i, h in enumerate(headers)))
    print("  ".join("-" * w for w in widths))
    for row in table:
        print("  ".join(row[i].ljust(widths[i]) for i in range(len(headers))))

    # Per-platform roll-up: sums, not means, so one big target cannot be hidden by
    # many small ones (TASKS.md §T13.2 is about inventory, i.e. about sums).
    platforms: Dict[str, Dict[str, int]] = {}
    for r in rows:
        agg = platforms.setdefault(
            r["platform"], {"advertised": 0, "read": 0, "planned": 0, "targets": 0}
        )
        agg["targets"] += 1
        agg["read"] += r["read"] or 0
        if r["advertised"]:
            agg["advertised"] += r["advertised"]
            agg["planned"] += 1
    print("\nPARITY ROLL-UP (only targets that advertise a count)")
    for platform, agg in sorted(platforms.items()):
        if not agg["advertised"]:
            print(f"  {platform:<14} {agg['targets']} target(s): no advertised count read")
            continue
        share = 100.0 * agg["read"] / agg["advertised"]
        print(
            f"  {platform:<14} {agg['read']} read / {agg['advertised']} advertised "
            f"= {share:.1f}% across {agg['planned']} target(s)"
        )


def main() -> None:
    parser = argparse.ArgumentParser(
        description="T0 read-only scraper triage harness (no DB writes)"
    )
    parser.add_argument(
        "--platform", type=str, default=None,
        help="Only probe this platform (e.g. ragtag)",
    )
    parser.add_argument(
        "--limit", type=int, default=1,
        help="Max targets probed per platform (default: 1)",
    )
    parser.add_argument(
        "--headed", action="store_true", help="Run with a visible browser",
    )
    parser.add_argument(
        "--display", type=str, default=None,
        help="X display for a headed run (e.g. :99)",
    )
    parser.add_argument(
        "--allow-captcha", action="store_true",
        help="Allow interactive challenges to block for a human ack",
    )
    parser.add_argument(
        "--timeout-ms", type=int, default=DEFAULT_PAGE_TIMEOUT_MS,
        help="Per-navigation timeout in ms",
    )
    parser.add_argument(
        "--feed-limit", type=int, default=300,
        help="Global feed query limit used for the 'visible' column",
    )
    parser.add_argument(
        "--feed-days", type=int, default=30,
        help="Feed retention window in days",
    )
    parser.add_argument(
        "--settle-sec", type=float, default=12.0,
        help="Seconds to wait for the card grid before counting selector hits",
    )
    parser.add_argument(
        "--out", type=str, default=None,
        help="Dump directory (default: python_app/data/triage)",
    )
    parser.add_argument(
        "--allow-parked", action="store_true",
        help='Probe platforms parked in DISABLED_PLATFORMS (same as DISABLED_PLATFORMS="")',
    )
    args = parser.parse_args()

    out_dir = Path(args.out) if args.out else (DATA_DIR / "triage")

    results = asyncio.run(
        run_triage(
            platform_filter=args.platform,
            limit=max(1, args.limit),
            headless=not args.headed,
            allow_captcha=args.allow_captcha,
            display=args.display,
            timeout_ms=args.timeout_ms,
            out_dir=out_dir,
            feed_limit=args.feed_limit,
            feed_days=args.feed_days,
            settle_sec=args.settle_sec,
            allow_parked=args.allow_parked,
        )
    )

    print_table(results)
    print_parity(results)

    report = {
        "generated_at": datetime.now().isoformat(timespec="seconds"),
        "platform_filter": args.platform,
        "limit": args.limit,
        "feed_limit": args.feed_limit,
        "feed_days": args.feed_days,
        "waf_blocks": get_waf_blocks(),
        "results": results,
        "parity": [r.get("parity") for r in results if r.get("parity")],
    }
    out_dir.mkdir(parents=True, exist_ok=True)
    report_path = out_dir / f"report-{datetime.now().strftime('%Y%m%d-%H%M%S')}.json"
    report_path.write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(f"\nWrote report: {report_path}")
    print(f"Per-target HTML dumps: {out_dir}/<platform>-<timestamp>/")
    if get_waf_blocks():
        print(f"WAF blocks recorded: {len(get_waf_blocks())}")


if __name__ == "__main__":
    main()
