import asyncio
import re
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple
from urllib.parse import parse_qs, urlencode, urlsplit

import config
from scrapers.base import (  # noqa: F401  (ACCESS_DENIED kept for parity)
    ACCESS_DENIED,
    STOP_API_UNAVAILABLE,
    STOP_BLOCKED,
    STOP_NO_GRID,
    fetch_json,
    gate_consignment_rows,
    json_answer_is_blocked,
    paginate,
    polite_sleep,
)

# Selectors the in-page reader queries; triage.py imports these so its "hits"
# column can never drift from the code that reads the cards.
CARD_SELECTOR = (
    'li.snize-product, .snize-product, .snize-item, [class*="snize-product"]'
)
WAIT_SELECTORS = [
    "li.snize-product",
    ".snize-product",
    ".snize-item",
    '[class*="snize-product"]',
]

# ---------------------------------------------------------------------------
# JSON fallback (TASKS.md section T5)
# ---------------------------------------------------------------------------
# The widget is the only thing the DOM path depends on, and when it is slow,
# blocked or renamed the target yields nothing while the sweep still reports
# `completed`. bazzstore is a Shopify storefront whose search results come from
# Searchanise, so the same product data is reachable without the widget:
#
#   https://searchserverapi.com/getresults
#       ?api_key=<key from the page>&q=<term>&itemsPerPage=10&startIndex=<n>
#       -> {"totalItems": 128, "itemsPerPage": 10, "items": [
#             {"title": "...", "link": "/products/1126359398663",
#              "price": "29689.0000", "list_price": "43990.0000"}, ...]}
#
# That is exactly what the in-page widget requests (its `init.js` is loaded with
# `?a=<api_key>`), it honours `?q=` (unlike `/products.json`, which serves the
# whole ~29k-product catalogue and ignores the query), and it is paged by
# `startIndex`, so the shared `paginate()` walk can drive it like any pager.
#
# `/search/suggest.json` -- the endpoint §T5's plan seed named -- answers **HTTP
# 417 "Unsupported buyer locale"** on this store (checked 2026-11-05 with
# `locale=`, `country=` and `Accept-Language`; there is no `/ja/` route), so it
# is unusable here. `/products/{handle}.js` works but describes one product, i.e.
# it cannot *discover* rows, so it is not used either.
SEARCH_API_BASE = "https://searchserverapi.com/getresults"
SEARCH_ITEMS_PER_PAGE = 10
# The key the page loads its widget with. Read off the live page at run time
# (`init.js?a=<key>`) so it cannot drift; this is what it carried on 2026-11-05
# and is only used when the page's script tags could not be read.
SEARCH_API_KEY_FALLBACK = "7H2h2p0K9f"
_API_KEY_RE = re.compile(r"init\.js\?a=([A-Za-z0-9]+)")
# Site the feed's relative `/products/...` links are resolved against.
DEFAULT_SEARCH_BASE = "https://ec.bazzstore.com"
# Rows one target's fallback may collect before it stops asking. The widget path
# is bounded by MAX_PAGES_PER_TARGET; at 10 items/page an unbounded fallback on a
# 2,000-hit brand would spend 200 requests inside one target.
FALLBACK_MAX_ITEMS = 100


def search_term(url: str) -> str:
    """The `q=` term of a bazzstore search URL, or "" when it carries none."""
    try:
        params = parse_qs(urlsplit(url or "").query)
    except Exception:
        return ""
    for key in ("q", "query", "keyword"):
        values = params.get(key)
        if values and values[0].strip():
            return values[0].strip()
    return ""


def search_api_url(api_key: str, term: str, start_index: int = 0) -> str:
    """One page of the Searchanise results feed for `term`."""
    query = urlencode(
        {
            "api_key": api_key,
            "q": term,
            "itemsPerPage": str(SEARCH_ITEMS_PER_PAGE),
            "startIndex": str(max(0, int(start_index))),
        }
    )
    return f"{SEARCH_API_BASE}?{query}"


def _price(value: Any) -> int:
    """`"29689.0000"` -> 29689; anything unparseable -> 0 (dropped by the gate)."""
    try:
        return int(float(value))
    except (TypeError, ValueError):
        return 0


def fallback_rows(
    items: Sequence[Dict[str, Any]], site_base: str = DEFAULT_SEARCH_BASE
) -> List[Dict[str, Any]]:
    """Searchanise feed items -> listing dicts in the widget rows' shape.

    `card_brand` is always "" on purpose. The feed's `vendor` is the *branch*
    that listed the item ("千歳烏山南口店", "下北沢南口店") or the store-wide
    "USED古着", never a brand, so publishing it would hand `resolve_card_brand()`
    a card brand that cannot match an alias and every row would be dropped. The
    title alias gate is the same single signal the tiles carry, so both paths are
    gated identically (TASKS.md §T13.3).
    """
    base = (site_base or DEFAULT_SEARCH_BASE).rstrip("/")
    rows: List[Dict[str, Any]] = []
    for it in items or []:
        if not isinstance(it, dict):
            continue
        link = (it.get("link") or "").strip()
        title = (it.get("title") or "").strip()
        if not link or not title:
            continue
        # `/products/1126359398663` -- the same handle the tiles' hrefs carry.
        match = re.search(r"/products/([^/?#]+)", link)
        if not match:
            continue
        price = _price(it.get("price"))
        list_price = _price(it.get("list_price"))
        rows.append(
            {
                "item_key": f"bazzstore:{match.group(1)}",
                "platform": "bazzstore",
                # No card-side brand: the title alias gate is the only signal.
                "card_brand": "",
                "title": title[:200],
                "price": price,
                "item_url": base + link if link.startswith("/") else link,
                "image_url": (it.get("image_link") or "").strip(),
                "condition": "Used",
                "size": "",
                "is_sold": 0,
                # Only a *different* list price is an original price: the feed
                # repeats the current price there on full-price items.
                "original_price": list_price if list_price > price > 0 else None,
            }
        )
    return rows


async def _read_api_key(page) -> str:
    """The Searchanise key this store's page loads its widget with.

    Read from the page already navigated to, so it tracks the widget the DOM
    path waits for. Falls back to the captured value when the script tags are
    unreadable (a blocked or half-rendered page).
    """
    try:
        html = await page.content()
    except Exception:
        html = ""
    match = _API_KEY_RE.search(html or "")
    return match.group(1) if match else SEARCH_API_KEY_FALLBACK


def _request_context(context, page):
    """The object `base.fetch_json()` should issue its GET through.

    `context.request` carries the browser's cookies/UA/proxy, which is what a
    real page's XHR would send. A page stub that only offers `page.context` is
    accepted too, so an offline test can drive the walk with the same call.
    """
    if getattr(context, "request", None) is not None:
        return context
    return getattr(page, "context", None) or context


async def _walk_search_api(
    context,
    page,
    url: str,
    api_key: str,
    term: str,
    known_keys: Optional[Iterable[str]] = None,
) -> Tuple[List[Dict[str, Any]], str]:
    """Walk the Searchanise feed for `term` -> `(rows, stop_reason)`.

    Driven by the shared `paginate()`: feed page 1 is fetched here (the search
    page is already loaded, so the key step could read it) and every later page is
    a feed call driven by the `next_page` cursor hook, which makes pacing,
    `ensure_page_ok()`, de-duplication, the page cap and the `[PAGE]` telemetry the
    *same* code the widget walk uses. `startIndex` is a cursor rather than a page
    number, which is exactly the shape `next_page` exists for.

    Cost: `paginate()` still re-loads page 1 as the search page (~1 paced page
    load). That is deliberate -- it is what puts page 1 through `ensure_page_ok()`
    like every other page, so a target that gets blocked between the widget walk
    and the fallback is recorded as `blocked` instead of read anyway.

    The walk ends when the feed returns nothing new (`end_of_results`), when the
    feed reports `totalItems` reached, when a *refused* answer arrives -- recorded
    as `blocked` or `api_unavailable`, never as an empty result -- or when
    `FALLBACK_MAX_ITEMS` rows have been collected.
    """
    state: Dict[str, Any] = {"rows": [], "refused": "", "total": None}
    offset = 0
    site_base = DEFAULT_SEARCH_BASE
    try:
        parts = urlsplit(url or "")
        if parts.scheme and parts.netloc:
            site_base = f"{parts.scheme}://{parts.netloc}"
    except Exception:
        site_base = DEFAULT_SEARCH_BASE

    async def fetch_page(start_index: int) -> None:
        """Fetch one feed page into `state`, recording a refusal in `refused`."""
        nonlocal offset
        await polite_sleep()
        answer = await fetch_json(
            _request_context(context, page),
            search_api_url(api_key, term, start_index),
        )
        if not answer.ok or not isinstance(answer.data, dict):
            state["refused"] = answer.reason or "bad_answer"
            state["rows"] = []
            return
        state["rows"] = fallback_rows(answer.data.get("items") or [], site_base)
        offset = start_index + len(state["rows"])
        total = answer.data.get("totalItems")
        if isinstance(total, int):
            state["total"] = total

    async def read_page(_page, page_number: int) -> List[Dict[str, Any]]:
        """One feed page -> its rows (page 1's fetch is done before the walk)."""
        if page_number > 1:
            await fetch_page((page_number - 1) * SEARCH_ITEMS_PER_PAGE)
        return list(state["rows"])

    async def next_page(_page, _page_number: int) -> Any:
        """Cursor step: the next `startIndex`, or the reason the walk ends."""
        if state["refused"]:
            reason = STOP_BLOCKED if state["refused"] == "blocked" else STOP_API_UNAVAILABLE
            return (None, reason)
        total = state["total"]
        if isinstance(total, int) and offset >= total:
            return None
        if offset <= 0:
            return None
        return f"{SEARCH_API_BASE}?startIndex={offset}"

    # Feed page 1 is fetched here rather than inside `read_page()` so a refusal on
    # the very first request is reported (with its reason) before the walk starts.
    await fetch_page(0)
    if state["refused"]:
        reason = STOP_BLOCKED if state["refused"] == "blocked" else STOP_API_UNAVAILABLE
        print(f"[WARN] bazzstore: JSON fallback refused ({state['refused']}); no rows.")
        return [], reason

    items, reason = await paginate(
        page,
        "bazzstore",
        url,
        read_page,
        page_param=None,
        known_keys=known_keys,
        max_kept=FALLBACK_MAX_ITEMS,
        timeout_ms=60000,
        next_page=next_page,
    )
    return items, reason


class _WidgetSkipped(Exception):
    """Raised only when `config.BAZZSTORE_FORCE_JSON` takes the widget path out."""


async def scrape_bazzstore(
    context,
    url: str,
    brand_name: str = "",
    brand_aliases: Optional[Sequence[str]] = None,
    known_keys: Optional[Iterable[str]] = None,
) -> List[Dict[str, Any]]:
    """
    Extracts listings from ec.bazzstore.com (BAZZSTORE) search results pages.

    Bazzstore stocks many brands and its Searchanise tiles carry no vendor/brand
    element at all, so the *title* is the only card-side evidence: rows whose title
    names none of the target's aliases are dropped (`gate_consignment_rows`). About
    41% of the historical rows were exactly that -- ASICS / New Balance / Hard Rock
    Cafe filed as Comme des Garçons (TASKS.md §T13.3).

    Bazzstore is a Shopify store whose search results are rendered by the async
    Searchanise (Searchspring) widget. After navigation we poll for the widget's
    product cards before reading the DOM (cards are injected only after the
    widget's JS + network requests finish). Each card is a:
        <li class="snize-product snize-product-in-stock ...">
          <a class="snize-view-link" href="/products/{id}" aria-label="...">
            <span class="snize-thumbnail"><img class="snize-item-image" src="..."></span>
            <span class="snize-title">Title</span>
            <div class="snize-price-list"><span class="snize-price money">¥4,390</span></div>
          </a>
        </li>
    Sale cards nest an original (compare-at) price which we surface as original_price.

    `known_keys` arms the incremental stop (TASKS.md §T13.5). Searchanise answers
    relevance-first, so the stop is only as good as the store's ordering; the page
    cap (config.DEFAULT_MAX_PAGES_BY_PLATFORM has no bazzstore entry, so it walks
    MAX_PAGES_PER_TARGET) and the shared `padding_tail` stop bound the cost either way.

    **Two extraction paths (TASKS.md §T5).** The widget above is the primary path
    and is untouched. When it produces nothing (slow, blocked or renamed: the
    silent-zero failure mode), `_walk_search_api()` reads the Searchanise feed the
    widget itself calls, so a widget outage degrades to a JSON read instead of to
    zero rows. Both paths' rows carry `card_brand=""` and are gated identically by
    `gate_consignment_rows()`, and the `[BAZZSTORE]` line names which one produced
    them (`source=widget|json`).

    `BAZZSTORE_FORCE_JSON=1` skips the widget path entirely. It exists so the
    fallback can be probed live (`tools/triage.py --platform bazzstore --limit 1`)
    without waiting out the 45 s poll -- it is a diagnostic switch, not a
    production mode.
    """
    if not context:
        return []

    async def read_page(page, page_number: int) -> Tuple[List[Dict[str, Any]], int]:
        """Map one page's Searchanise cards into listing dicts.

        The widget injects cards asynchronously, so `paginate()` is told to poll
        for them (45s) and to tolerate a slow/cold Shopify load (`nav_retries`).
        """
        dom_items = await page.evaluate(r"""() => {
            const results = [];
            const cards = document.querySelectorAll('li.snize-product, [class*="snize-product"]');
            for (const el of cards) {
                const linkEl = el.querySelector('a.snize-view-link, a[href*="/products/"]');
                if (!linkEl) continue;
                const href = linkEl.href;
                if (!href) continue;

                const titleEl = el.querySelector('.snize-title');
                let title = titleEl ? titleEl.textContent.trim() : (linkEl.getAttribute('aria-label') || '').trim();
                if (!title) continue;

                const imgEl = el.querySelector('img.snize-item-image, img');
                const img = imgEl ? (imgEl.currentSrc || imgEl.src || imgEl.getAttribute('data-src') || '') : '';

                let price = 0;
                const priceEl = el.querySelector('.snize-price');
                const priceText = priceEl ? priceEl.textContent : (el.innerText || '');
                const m = priceText.replace(/[¥￥,]/g, '').match(/([0-9]+)/);
                if (m) price = parseInt(m[1], 10);
                if (price <= 0) continue;

                const idMatch = href.match(/\/products\/([0-9]+)/);
                const id = idMatch ? idMatch[1] : href.split('?')[0];

                // Compare-at / old price present on sale cards
                let originalPrice = null;
                const cmp = el.querySelector('.snize-compare-price, .snize-old-price');
                if (cmp) {
                    const cm = cmp.textContent.replace(/[¥￥,]/g, '').match(/([0-9]+)/);
                    if (cm) originalPrice = parseInt(cm[1], 10);
                }

                results.push({
                    id: id,
                    title: title.slice(0, 200),
                    price: price,
                    url: href,
                    image: img,
                    original_price: originalPrice
                });
            }
            return results;
        }""")

        rows = [
            {
                "item_key": f"bazzstore:{it['id']}",
                "platform": "bazzstore",
                # No card-side brand: the title alias gate is the only signal.
                "card_brand": "",
                "title": it["title"],
                "price": it["price"],
                "item_url": it["url"],
                "image_url": it["image"],
                "condition": "Used",
                "size": "",
                "is_sold": 0,
                "original_price": it.get("original_price")
            }
            for it in dom_items
        ]
        # `(kept, examined)`: the widget renders many tiles this reader will not
        # accept (no /products/ link, no title, no parseable price), so the pair is
        # how `paginate()` tells parser loss from gate loss (TASKS.md §T13.2).
        return rows, len(dom_items)

    page = await context.new_page()
    widget_items: List[Dict[str, Any]] = []
    widget_stop = ""
    try:
        if config.BAZZSTORE_FORCE_JSON:
            # Diagnostic switch (see the docstring): pretend the widget never
            # rendered, so the fallback can be probed live without the 45 s poll.
            widget_stop = "forced_json"
            raise _WidgetSkipped()
        # Searchanise pages through Shopify's own `?page=N`; if that ever changes
        # the pager anchors on the loaded page correct it.
        widget_items, widget_stop = await paginate(
            page,
            "bazzstore",
            url,
            read_page,
            page_param=("page", "p"),
            known_keys=known_keys,
            wait_selectors=WAIT_SELECTORS,
            wait_timeout=45.0,
            timeout_ms=60000,
            nav_retries=1,
            grid_selector=CARD_SELECTOR,
        )
    except _WidgetSkipped:
        # Deliberate (BAZZSTORE_FORCE_JSON): not an error, and not a silent zero.
        widget_items = []
    except Exception as e:
        print(f"[ERROR] Bazzstore scraper failed for {url}: {e}")
        widget_items = []
        widget_stop = "error"
    # The page stays open until after the fallback: the feed's API key is read off
    # this very page (the script tag the widget itself was loaded from), so closing
    # it here would force every fallback onto the captured key.
    source = "widget"
    items = widget_items
    fallback_stop = ""
    try:
        if not widget_items:
            # The widget never rendered (or rendered nothing this reader accepts):
            # ask the feed the widget itself reads. `no_grid`/`end_of_results` on a
            # loaded page is the silent-zero shape §T0 warns about, so it is
            # exactly the case this fallback exists for.
            term = search_term(url)
            if term:
                source = "json"
                print(
                    f"[BAZZSTORE] widget produced 0 (stop={widget_stop or 'unknown'}); "
                    f"falling back to the search feed for '{term}'."
                )
                api_key = await _read_api_key(page)
                items, fallback_stop = await _walk_search_api(
                    context, page, url, api_key, term, known_keys=known_keys
                )
            else:
                print(
                    f"[WARN] bazzstore: no search term in {url}; the JSON fallback "
                    "cannot be built, so this target yields what the widget found."
                )
    except Exception as e:
        print(f"[ERROR] Bazzstore JSON fallback failed for {url}: {e}")
        items = widget_items
        source = "widget"
    finally:
        await page.close()

    kept, dropped = gate_consignment_rows(
        items, brand_aliases, default_brand=brand_name or "Bazzstore"
    )
    print(
        f"[BAZZSTORE] {brand_name or url}: kept {len(kept)}, dropped {dropped or 0} "
        f"source={source}"
        + (f" widget_stop={widget_stop}" if widget_stop else "")
        + (f" json_stop={fallback_stop}" if fallback_stop else "")
    )
    return kept
