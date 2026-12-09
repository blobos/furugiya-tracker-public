"""Kindal (shop.kind.co.jp) search reader — TASKS.md section T16.

The card grid on a Kindal search page is **not** the search result: it is the
store's store-wide newest-16 block, byte-identical for a `?q=` brand search and
for a query with no hits at all (measured 2026-10-28). The real result set is the
inline `searchResult.push({...})` payload the Prestige theme writes for its
Boost instant-search app — one Shopify product object per hit, correctly
filtered, and paginated (`&page=2` returns a disjoint 24).

So the payload is the primary reader (`parse_search_result`), the card grid the
fallback, and every row's brand comes from the *product* (`vendor`, else a
`brand_*` tag) gated against the target's alias set. Filing rows under the
target instead is what corrupted the table: `kindal:{handle}` is UNIQUE, so
whichever brand target scanned a product first owned it forever — that is how
148 rows ended up labelled Mihara Yasuhiro with real vendors of other labels
(0 of 10 sampled ever matched).

A zero-hit query still returns 24 products — a best-seller fallback (Supreme /
HUMAN MADE / CHROME HEARTS). Their vendors never match the target's aliases, so
they are dropped and the brand persists **0** rows, which is the truth.
"""
import json
import re
from collections import Counter
from datetime import datetime
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

from scrapers.base import matches_brand_aliases, paginate

# The card selector the DOM fallback queries. The T0 triage harness imports this
# same constant, so its "hits" column can never drift from the code that reads
# the cards.
CARD_SELECTOR = "product-card, .product-card, [data-handle]"
WAIT_SELECTORS = ["product-card", ".product-card"]

KINDAL_BASE = "https://shop.kind.co.jp"

# Fields the payload must expose before we trust it. A missing one means the
# store changed the shape of the block, and the DOM reader is the safer source.
REQUIRED_FIELDS = ("handle", "vendor", "price")

# Why a product was thrown away (same vocabulary as `rakuten.filter_cards`).
DROP_OFF_BRAND = "off_brand"
DROP_NO_PRICE = "no_price"

# Shopify money fields are in the store's minor unit: the `?q=` search payload
# reports ¥20,460 as 2046000. Stored rows use whole yen (DB range ¥2,750-¥209,550).
PRICE_DIVISOR = 100

_PUSH_START = "searchResult.push("

# A vendor names a collaboration as "A×B" / "A x B" / "A/B". Splitting lets a row
# whose vendor is `asics×BRAND` still resolve to `BRAND`. A plain space is not
# a separator (`STONE ISLAND`), and a leading "X-" is not one either (`X-GIRL`).
_COLLAB_SPLIT = re.compile(r"\s*(?:[×✕／/&＋+]|\s[xX]\s)\s*")


# ---------------------------------------------------------------------------
# Payload -> product rows
# ---------------------------------------------------------------------------

def _to_int(value: Any) -> int:
    try:
        return int(str(value).replace(",", "").strip())
    except (TypeError, ValueError):
        return 0


def _payload_objects(html: str) -> Tuple[List[str], bool]:
    """Every `searchResult.push({...})` argument, brace-balanced.

    A non-greedy regex is not enough: each object nests `variants`, `images` and
    `quantity_rule`, so it would stop at the first inner `}`. This walks the
    braces and honours string literals/escapes.

    Returns `(objects, complete)`. `complete` is False when a push was opened but
    never closed (a truncated payload) or when a push argument is not an object:
    a partial row set would silently shrink a brand, so the caller rejects the
    whole payload instead of trusting the objects it did parse.
    """
    out: List[str] = []
    idx = 0
    while True:
        start = html.find(_PUSH_START, idx)
        if start < 0:
            return out, True
        i = start + len(_PUSH_START)
        while i < len(html) and html[i].isspace():
            i += 1
        if i >= len(html) or html[i] != "{":
            return out, False
        depth = 0
        in_string = False
        escaped = False
        for j in range(i, len(html)):
            char = html[j]
            if in_string:
                if escaped:
                    escaped = False
                elif char == "\\":
                    escaped = True
                elif char == '"':
                    in_string = False
                continue
            if char == '"':
                in_string = True
            elif char == "{":
                depth += 1
            elif char == "}":
                depth -= 1
                if depth == 0:
                    out.append(html[i:j + 1])
                    idx = j + 1
                    break
        else:
            return out, False


def brand_tags(tags: Any) -> List[Tuple[str, str]]:
    """`["brand_<slug>:<label>", ...]` -> `[("<slug>", "<label>"), ...]`.

    The slug is the machine name (`brand_`-prefixed tag keys are how the store
    tags every product), the label the Japanese display name. Public because
    `tools/purge_kindal.py` reads the same field from `/products/{handle}.js`.
    """
    out: List[Tuple[str, str]] = []
    for tag in tags or []:
        if not isinstance(tag, str) or not tag.startswith("brand_"):
            continue
        slug, _, label = tag[len("brand_"):].partition(":")
        if slug.strip():
            out.append((slug.strip(), label.strip()))
    return out


def _posted_at(value: Any) -> str:
    """ISO-8601 (`2026-10-01T17:27:35+09:00`) -> `YYYY/MM/DD` (the DB's format)."""
    text = str(value or "").strip()
    if not text:
        return ""
    try:
        return datetime.fromisoformat(text).strftime("%Y/%m/%d")
    except ValueError:
        match = re.match(r"(\d{4})-(\d{1,2})-(\d{1,2})", text)
        if not match:
            return ""
        return f"{match.group(1)}/{int(match.group(2)):02d}/{int(match.group(3)):02d}"


def _row_from_product(obj: Dict[str, Any], source: str) -> Dict[str, Any]:
    """One Shopify product object -> the row shape every scraper returns."""
    handle = str(obj.get("handle") or "").strip()
    images = obj.get("images") or []
    image = ""
    if isinstance(images, list) and images:
        image = str(images[0] or "")
    elif obj.get("featured_image"):
        image = str(obj["featured_image"])
    if image.startswith("//"):
        image = "https:" + image
    compare = _to_int(obj.get("compare_at_price"))
    available = bool(obj.get("available"))
    return {
        "item_key": f"kindal:{handle}",
        "platform": "kindal",
        "handle": handle,
        "title": str(obj.get("title") or "").strip()[:200],
        "vendor": str(obj.get("vendor") or "").strip(),
        "brand_tags": brand_tags(obj.get("tags")),
        "brand": "",  # filled by filter_products() from the product's own data
        "price": _to_int(obj.get("price")) // PRICE_DIVISOR,
        "compare_at_price": (compare // PRICE_DIVISOR) or None,
        "available": available,
        "item_url": f"{KINDAL_BASE}/products/{handle}",
        "image_url": image,
        "posted_at": _posted_at(obj.get("published_at") or obj.get("created_at")),
        "condition": "",
        "size": "",
        "is_sold": 0 if available else 1,
        "source": source,
    }


def parse_search_result(html: str, *, source: str = "json") -> List[Dict[str, Any]]:
    """Every product in the page's inline `searchResult.push({...})` payload.

    Pure on purpose (no page, no network) so the saved fixtures in
    `tests/fixtures/` exercise the production rule.

    Returns `[]` both when the page carries no payload and when the schema guard
    trips (an object without `handle`/`vendor`/`price`, or a truncated payload).
    The caller treats `[]` as "the payload is not usable" and falls back to the
    DOM reader; it never treats it as "the query had no hits", because a Kindal
    search always returns something.
    """
    products: List[Dict[str, Any]] = []
    objects, complete = _payload_objects(html or "")
    if not complete:
        # A truncated payload: reject it whole rather than persist a partial set.
        return []
    for raw in objects:
        try:
            obj = json.loads(raw)
        except json.JSONDecodeError:
            return []
        if not isinstance(obj, dict):
            return []
        if any(obj.get(field) in (None, "") for field in REQUIRED_FIELDS):
            # Schema guard: bail out entirely rather than persist half a row set.
            return []
        products.append(_row_from_product(obj, source))
    return products


# ---------------------------------------------------------------------------
# Brand from the product, gated against the target's aliases
# ---------------------------------------------------------------------------

def brand_candidates(row: Dict[str, Any]) -> List[str]:
    """Product-side brand names, most specific first: vendor, then tags."""
    out: List[str] = []
    vendor = str(row.get("vendor") or "").strip()
    if vendor:
        out.append(vendor)
        for part in _COLLAB_SPLIT.split(vendor):
            part = part.strip()
            if part and part.lower() != vendor.lower():
                out.append(part)
    for slug, label in row.get("brand_tags") or []:
        out.append(slug)
        if label:
            out.append(label)
    return out


def resolve_brand(row: Dict[str, Any], brand_aliases: Optional[Sequence[str]] = None) -> str:
    """The product's brand, or "" when nothing in it names the searched brand.

    - The vendor wins, including a collaboration's own half (`asics×BRAND` ->
      `BRAND`), because the store fills `vendor` for every product.
    - With no vendor, the `brand_*` tag slug does the job; its Japanese label is
      the last resort.
    - The returned value is the matching alias from the target's catalog list,
      so both `BRAND` and `asics×BRAND` resolve to the same alias.
    - A row with neither a vendor nor a brand tag has no brand at all -> "" (the
      caller drops it). An empty alias list cannot gate, so the vendor is kept
      as-is: a target with no catalog row must still be able to store rows.
    """
    candidates = brand_candidates(row)
    if not candidates:
        return ""
    aliases = [a for a in (brand_aliases or []) if a]
    if not aliases:
        return candidates[0]
    for candidate in candidates:
        for alias in aliases:
            if matches_brand_aliases(candidate, [alias]):
                return alias
    return ""


def filter_products(
    products: Sequence[Dict[str, Any]],
    brand_aliases: Optional[Sequence[str]] = None,
) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
    """Keep only products that belong to the searched brand -> `(kept, dropped)`.

    `kept` rows carry `brand`/`brand_name` resolved from the product. The
    zero-hit fallback list (Supreme / HUMAN MADE / CHROME HEARTS) fails the alias
    gate, so a brand with no stock stores 0 rows instead of the newest-16 grid.
    """
    aliases = [a for a in (brand_aliases or []) if a]
    kept: List[Dict[str, Any]] = []
    dropped: Counter = Counter()
    for row in products:
        brand = resolve_brand(row, aliases)
        if not brand:
            dropped[DROP_OFF_BRAND] += 1
            continue
        if int(row.get("price") or 0) <= 0:
            dropped[DROP_NO_PRICE] += 1
            continue
        kept.append({**row, "brand": brand, "brand_name": brand})
    return kept, dict(dropped)


# ---------------------------------------------------------------------------
# DOM fallback reader
# ---------------------------------------------------------------------------
# Kept because a Shopify theme change can drop the inline payload while the
# cards still render. It reads the same cards the pre-T16 scraper did, with one
# difference: the card's own `.c-vendor` is carried through, so the alias gate
# still rejects the store-wide newest block instead of filing it under the
# target. Regexes use single backslashes because this is a raw Python string.
DOM_ITEMS_JS = r"""
    () => {
        const results = [];
        const cards = document.querySelectorAll('product-card, .product-card, [data-handle]');
        for (const el of cards) {
            const handle = el.getAttribute('handle') || el.getAttribute('data-handle') || '';
            const linkEl = el.querySelector('a.product-card__media, a[href*="/products/"]');
            const href = linkEl ? linkEl.href : '';
            if (!href || href.startsWith('javascript:')) continue;
            const id = handle || ((href.match(/\/products\/([^?#]+)/) || [])[1] || '');
            if (!id) continue;

            const imgEl = el.querySelector('img.product-card__image--primary, img[src*="cdn.shopify"]');
            const img = imgEl ? (imgEl.currentSrc || imgEl.src || imgEl.getAttribute('data-src') || '') : '';

            const vendorEl = el.querySelector('.c-vendor, .product-card__vendor');
            const vendor = vendorEl ? vendorEl.textContent.trim() : '';

            let title = '';
            const titleEl = el.querySelector('a.product-title, .product-card__title a');
            if (titleEl) {
                const clone = titleEl.cloneNode(true);
                clone.querySelectorAll('.product-option, .option, .product-card__option').forEach((n) => n.remove());
                title = clone.textContent.trim();
            }
            if (!title && imgEl) title = (imgEl.alt || '').replace(/\s*サイズ.*$/, '').trim();
            title = title.slice(0, 200);
            if (!title) continue;

            let size = '';
            const optEl = el.querySelector('.product-option, .product-card__option');
            if (optEl) size = optEl.textContent.replace(/^サイズ\s*[：:]?\s*/, '').trim();

            let price = 0;
            let originalPrice = null;
            const salePriceEl = el.querySelector('sale-price');
            const priceText = salePriceEl ? salePriceEl.textContent : (el.innerText || '');
            const priceMatch = priceText.replace(/[¥￥,円\sセール価格税込]/g, '').match(/[0-9]+/);
            if (priceMatch) price = parseInt(priceMatch[0], 10);
            if (price <= 0) continue;

            const cmpEl = el.querySelector('compare-at-price, .product-price__compare');
            if (cmpEl) {
                const m = cmpEl.textContent.replace(/[¥￥,円\s]/g, '').match(/([0-9]+)/);
                if (m) originalPrice = parseInt(m[1], 10);
            }

            const text = (el.innerText || '');
            const isSold = /sold\s*out|soldout|売切|完売/i.test(text);
            const isNew = /\bnew\b|新入荷|未使用/i.test(text) ||
                          !!el.querySelector('.badge--new, .product-card__badge--new');

            results.push({
                id: id, title: title, price: price, url: href, image: img, size: size,
                vendor: vendor, condition: isNew ? 'New' : 'Used',
                is_sold: isSold ? 1 : 0, original_price: originalPrice
            });
        }
        return results;
    }
"""


async def _read_dom_rows(page) -> List[Dict[str, Any]]:
    """Fallback: the cards currently in the DOM, in the same row shape."""
    dom_items = await page.evaluate(DOM_ITEMS_JS)
    rows: List[Dict[str, Any]] = []
    for it in dom_items or []:
        rows.append({
            "item_key": f"kindal:{it['id']}",
            "platform": "kindal",
            "handle": it["id"],
            "title": it["title"],
            "vendor": it.get("vendor") or "",
            "brand_tags": [],
            "brand": "",
            "price": it["price"],
            "compare_at_price": it.get("original_price"),
            "available": not it.get("is_sold"),
            "item_url": it["url"],
            "image_url": it.get("image") or "",
            "posted_at": "",
            "condition": it.get("condition", ""),
            "size": it.get("size", ""),
            "is_sold": it.get("is_sold", 0),
            "source": "dom",
        })
    return rows


async def scrape_kindal(
    context,
    url: str,
    brand_name: str = "",
    brand_aliases: Optional[Sequence[str]] = None,
    known_keys: Optional[Iterable[str]] = None,
) -> List[Dict[str, Any]]:
    """
    Extracts listings from shop.kind.co.jp (キンダル) search pages.

    Reads the page's inline `searchResult` payload first (`parse_search_result`),
    falls back to the card grid when that payload is missing or its schema
    broke, and walks `&page=N` through `base.paginate()` (pacing, `ensure_page_ok`,
    de-duplication, the page cap and the `[PAGE]` telemetry are all shared).

    `brand_aliases` gates every product on its **vendor** (else its `brand_*`
    tags), exactly like `rakuten.filter_cards()` gates a title; the worker passes
    it from the target's catalog row. The stored `brand_name` is the product's own
    brand, never the target's: `kindal:{handle}` is UNIQUE, so a target-stamped
    brand would mislabel a product for as long as it exists.

    `known_keys` arms the incremental stop (TASKS.md §T13.5): the payload is ordered
    newest-first, so a page whose products are all already stored ends the walk.
    """
    if not context:
        return []

    aliases = [a for a in (brand_aliases or []) if a]
    sources: Counter = Counter()
    drop_totals: Counter = Counter()
    pages_read = 0

    async def read_page(page, page_number: int) -> Tuple[List[Dict[str, Any]], int]:
        """One loaded page -> `(kept, examined)` for the searched brand.

        `examined` is every product the payload (or the DOM fallback) offered, before
        the vendor/brand-tag gate: that is the parser side of the parity number the
        `[PAGE]` line reports (TASKS.md §T13.2).
        """
        nonlocal pages_read
        pages_read = page_number
        try:
            html = await page.content()
        except Exception:
            html = ""

        products = parse_search_result(html, source="json")
        if products:
            sources["json"] += 1
            kept, dropped = filter_products(products, aliases)
            drop_totals.update(dropped)
            if not kept:
                print(
                    f"[WARN] kindal: {len(products)} products on page {page_number}, none match "
                    f"'{brand_name or 'the target'}' -- a zero-hit query returns the store's "
                    "best-seller fallback; storing nothing."
                )
            return kept, len(kept) + sum(dropped.values())

        sources["dom"] += 1
        if "searchResult" in html:
            print("[WARN] kindal: searchResult schema changed")
        else:
            print("[WARN] kindal: no searchResult payload; falling back to the DOM grid")
        kept, dropped = filter_products(await _read_dom_rows(page), aliases)
        drop_totals.update(dropped)
        return kept, len(kept) + sum(dropped.values())

    page = await context.new_page()
    items: List[Dict[str, Any]] = []
    reason = "error"
    try:
        # `page=` is the store's own pager; the walk stops as soon as a page adds
        # no new item_key (an out-of-range page repeats the last one) or the
        # MAX_PAGES_PER_TARGET cap is reached.
        items, reason = await paginate(
            page,
            "kindal",
            url,
            read_page,
            page_param="page",
            known_keys=known_keys,
            wait_selectors=WAIT_SELECTORS,
            grid_selector=CARD_SELECTOR,
        )
    except Exception as e:
        print(f"[ERROR] Kindal scraper failed for {url}: {e}")
        items = []
    finally:
        await page.close()

    used = "json+dom" if sources["json"] and sources["dom"] else ("json" if sources["json"] else "dom")
    print(f"[PAGE] kindal pages={pages_read} items={len(items)} stop={reason} source={used}")
    if drop_totals:
        print(f"[PAGE] kindal dropped={dict(drop_totals)}")

    return items
