import re
from collections import Counter
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

from scrapers.base import matches_brand_aliases, paginate

# Selectors the in-page reader queries; triage.py imports these so its "hits"
# column can never drift from the code that reads the cards.
CARD_SELECTOR = (
    ".searchresultitem, .content.title, div[data-track-item-id], "
    ".dui-card.searchresultitem"
)
WAIT_SELECTORS = [".searchresultitem", "div[data-track-item-id]", "div.item"]

# Why a card was thrown away. Rakuten's search page is mostly chrome plus
# "similar items" padding, and every one of those containers carries a
# rakuten.co.jp link, so without these counters a target that yields nothing real
# looks identical to one that was never rendered.
DROP_NAV = "nav"
DROP_NO_PRICE = "no_price"
DROP_OFF_BRAND = "off_brand"


def filter_cards(
    items: Sequence[Dict[str, Any]],
    brand_aliases: Optional[Sequence[str]] = None,
) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
    """Keep only real item cards; return `(kept, drop_reasons)`.

    Pure on purpose: no page, no network, so `tests/test_rakuten_relevance.py`
    exercises the exact production rule.

    Three classes of row are rejected:
    - `DROP_NAV`: search-page chrome ("すべてのジャンル", "最強翌日配送とは").
      Its link points back at search.rakuten.co.jp, never at an item page.
    - `DROP_NO_PRICE`: a card that exposes no price is not a listing.
    - `DROP_OFF_BRAND`: the title never names the brand we searched for. Rakuten
      pads a thin result set with other brands (a used-clothing search returns
      another label's denim, a diffusion line's knit, a site's own house brand),
      and those used to be stored under the searched brand. An empty alias list
      disables this check.
    """
    aliases = [a for a in (brand_aliases or []) if a]
    kept: List[Dict[str, Any]] = []
    dropped: Counter = Counter()

    for item in items:
        url = item.get("item_url") or ""
        title = item.get("title") or ""
        if not title or "search.rakuten.co.jp" in url:
            dropped[DROP_NAV] += 1
            continue
        if int(item.get("price") or 0) <= 0:
            dropped[DROP_NO_PRICE] += 1
            continue
        if not matches_brand_aliases(title, aliases):
            dropped[DROP_OFF_BRAND] += 1
            continue
        kept.append(item)

    return kept, dict(dropped)


async def scrape_rakuten(
    context,
    url: str,
    brand_name: str = "",
    brand_aliases: Optional[Sequence[str]] = None,
    known_keys: Optional[Iterable[str]] = None,
) -> List[Dict[str, Any]]:
    """
    Extracts secondhand listings from search.rakuten.co.jp under used category 551177.

    `brand_aliases` gates every card on its title (see `filter_cards`); the worker
    and the triage harness both pass it from the target's catalog row.
    `known_keys` is the platform's already-stored key set (TASKS.md §T13.5): once a
    page is entirely known, deeper pages are older stock and the walk stops.

    Depth (TASKS.md §T13.2) comes from `config.max_pages_for("rakuten")` (20 pages,
    the site's own ~45 cards/page against a live 841-hit target) plus the shared
    `padding_tail` stop: Rakuten pads a thin result set with other brands, and a page
    that keeps almost nothing means the real hits are exhausted.
    """
    if not context:
        return []

    drop_totals: Counter = Counter()

    async def read_page(page, page_number: int) -> Tuple[List[Dict[str, Any]], int]:
        """Map one page's result cards into listing dicts (paginate() drives pages).

        Rakuten previously had no `ensure_page_ok()` call and no wait at all, so a
        WAF challenge or a slow render produced a silent zero. The shared
        paginator adds both plus the page walk.
        """
        dom_items = await page.evaluate("""
            () => {
                const results = [];
                // Rakuten desktop & mobile listing cards
                const cards = document.querySelectorAll('.searchresultitem, .content.title, div[data-track-item-id], .dui-card.searchresultitem');
                
                // Fallback to any item-like container if specific class varies
                const elements = cards.length > 0 ? cards : document.querySelectorAll('div.item, div._item');

                for (const el of elements) {
                    const linkEl = el.querySelector('a[href*="rakuten.co.jp"]');
                    if (!linkEl) continue;
                    const href = linkEl.href;
                    if (!href.includes('/')) continue;

                    // Extract unique ID from item URL
                    const idMatch = href.match(/([a-zA-Z0-9_-]+:[a-zA-Z0-9_-]+)/) || href.match(/item\\.rakuten\\.co\\.jp\\/([^\\/]+\\/[^\\/?]+)/);
                    const id = idMatch ? idMatch[1].replace(/\\//g, '_') : href.split('?')[0];

                    const imgEl = el.querySelector('img');
                    const img = imgEl ? (imgEl.src || imgEl.getAttribute('data-src') || '') : '';
                    
                    let title = imgEl ? (imgEl.alt || '') : '';
                    if (!title) {
                        const titleEl = el.querySelector('.title, h2, .content.title, [class*="title"]');
                        title = titleEl ? titleEl.textContent.trim() : linkEl.textContent.trim();
                    }

                    const priceEl = el.querySelector('.price, [class*="price"]');
                    let price = 0;
                    if (priceEl) {
                        const pText = priceEl.textContent.replace(/,/g, '');
                        const pMatch = pText.match(/([0-9]+)/);
                        if (pMatch) price = parseInt(pMatch[1], 10);
                    } else {
                        const elText = el.textContent.replace(/,/g, '');
                        const pMatch = elText.match(/([0-9]+)\\s*円/);
                        if (pMatch) price = parseInt(pMatch[1], 10);
                    }

                    if (title && href) {
                        results.push({
                            id: id,
                            title: title,
                            price: price,
                            url: href,
                            image: img
                        });
                    }
                }
                return results;
            }
        """)

        cards = [
            {
                "item_key": f"rakuten:{it['id']}",
                "platform": "rakuten",
                "brand_name": brand_name or "Designer Fashion",
                "title": it["title"],
                "price": it["price"],
                "item_url": it["url"],
                "image_url": it["image"],
                "condition": "Used",
                "size": "",
                "is_sold": 0
            }
            for it in dom_items
        ]

        kept, dropped = filter_cards(cards, brand_aliases)
        drop_totals.update(dropped)
        # `(kept, examined)`: how many of the cards this reader looked at survived
        # the brand gate. `paginate()` uses the pair for its keep-rate / padding
        # decision and the `[PAGE] examined=` parity field (TASKS.md §T13.2).
        return kept, len(cards)

    page = await context.new_page()
    try:
        # `p=` is Rakuten's own pager. This scraper had no slice cap and no
        # pagination at all before, so every extra page here is new inventory.
        items, _stop = await paginate(
            page,
            "rakuten",
            url,
            read_page,
            page_param=("p", "page"),
            known_keys=known_keys,
            wait_selectors=WAIT_SELECTORS,
            grid_selector=CARD_SELECTOR,
        )
    except Exception as e:
        print(f"[ERROR] Rakuten scraper failed for {url}: {e}")
        items = []
    finally:
        await page.close()

    if drop_totals:
        # One line per target: this is the evidence that a thin result set is
        # Rakuten's padding, not our selector dropping real cards.
        print(
            f"[RAKUTEN] {brand_name or url}: kept {len(items)}, dropped "
            f"{sum(drop_totals.values())} card(s) "
            f"(off-brand {drop_totals.get(DROP_OFF_BRAND, 0)}, "
            f"nav/no-price {drop_totals.get(DROP_NAV, 0) + drop_totals.get(DROP_NO_PRICE, 0)})"
        )

    return items
