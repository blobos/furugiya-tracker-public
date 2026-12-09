from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

from scrapers.base import gate_consignment_rows, paginate

# Selector the in-page reader queries; triage.py imports this same constant so its
# "hits" column can never drift from the code that reads the cards.
CARD_SELECTOR = "div.item"
WAIT_SELECTORS = ["div.item"]


async def scrape_vector_park(
    context,
    url: str,
    brand_name: str = "",
    brand_aliases: Optional[Sequence[str]] = None,
    known_keys: Optional[Iterable[str]] = None,
) -> List[Dict[str, Any]]:
    """
    Extracts listings from vector-park.jp (ベクトルパーク) search/list pages.

    Vector Park is a multi-brand store, so a search result is *not* the brand we
    asked for. Each card prints its own brand in `.item_bd` (【ミハラヤスヒロ
    Mihara Yasuhiro】); that field is read per card and gated against the target's
    aliases (`gate_consignment_rows`) instead of stamping the target's brand on
    every row, which is how another house's tee got filed as Mihara Yasuhiro
    (TASKS.md §T13.3).

    Vector Park is a plain server-rendered HTML site (no JS/Akamai wall), so the
    whole list is in the initial DOM. Each product is a <div class="item"> with:
        <p class="item_img"><a href="/item/{id}/"><img src="..." alt="FULL TITLE"></a></p>
        <p class="item_bd"><a>【BRAND】</a></p>
        <p class="item_nm"><a>Truncated title…</a></p>
        <div class="item_pr"><p>￥18,800<span>(税込)</span></p></div>
        <div class="item_labels"><span class="item_new">新着</span><span class="item_pd">プライスダウン</span></div>
    The full title is only present in the <img> @alt attribute (the text title is
    truncated with an ellipsis), so we prefer the image alt text.

    `known_keys` arms the incremental stop (TASKS.md §T13.5): the list is
    newest-first, so a page whose cards are all already stored ends the walk
    (`FULL_RESWEEP=1` restores a full read).
    """
    if not context:
        return []

    async def read_page(page, page_number: int) -> Tuple[List[Dict[str, Any]], int]:
        """Map one page's item cards into listing dicts (paginate() drives pages)."""
        dom_items = await page.evaluate(r"""() => {
            const results = [];
            const cards = document.querySelectorAll('div.item');
            for (const el of cards) {
                const linkEl = el.querySelector('a[href*="/item/"]');
                if (!linkEl) continue;
                const href = linkEl.href;
                if (!href || href.startsWith('javascript:')) continue;

                // Full title lives in the image alt text
                const imgEl = el.querySelector('img');
                const img = imgEl ? (imgEl.currentSrc || imgEl.src || imgEl.getAttribute('data-src') || '') : '';
                let title = imgEl && imgEl.alt ? imgEl.alt.trim() : '';
                if (!title) {
                    const bdEl = el.querySelector('.item_bd');
                    const nmEl = el.querySelector('.item_nm');
                    title = ((bdEl ? bdEl.textContent.trim() : '') + ' ' + (nmEl ? nmEl.textContent.trim() : '')).trim();
                }
                if (!title) continue;

                let price = 0;
                const priceEl = el.querySelector('.item_pr') || el.querySelector('[class*="price"]');
                if (priceEl) {
                    const m = priceEl.textContent.replace(/,/g, '').match(/([0-9]+)/);
                    if (m) price = parseInt(m[1], 10);
                }
                if (price <= 0) continue;

                // Stable item id from the trailing path segment: /item/004-202609120011/ -> 004-202609120011
                const idMatch = href.match(/\/([^\/]+)\/$/);
                const id = idMatch ? idMatch[1] : href.split('?')[0];

                const labels = [];
                el.querySelectorAll('.item_labels span').forEach((s) => {
                    const t = s.textContent.trim();
                    if (t) labels.push(t);
                });
                // The card's own brand (【ミハラヤスヒロ Mihara Yasuhiro】); the search result is
                // not guaranteed to belong to the brand we searched for.
                const bdEl = el.querySelector('.item_bd');
                const brand = bdEl ? bdEl.textContent.trim().replace(/[【】]/g, '').trim() : '';
                const isNew = labels.some((t) => t.includes('新着'));
                const isPriceDrop = labels.some((t) => t.includes('プライスダウン'));

                results.push({
                    id: id,
                    title: title.slice(0, 200),
                    price: price,
                    url: href,
                    image: img,
                    brand: brand,
                    condition: 'Used',
                    is_new: isNew ? 1 : 0,
                    is_price_drop: isPriceDrop ? 1 : 0
                });
            }
            return results;
        }""")

        rows = [
            {
                "item_key": f"vector_park:{it['id']}",
                "platform": "vector_park",
                # Card-side brand; `gate_consignment_rows` turns it into the row's
                # brand_name (or drops the row when it is another brand's stock).
                "card_brand": it.get("brand") or "",
                "title": it["title"],
                "price": it["price"],
                "item_url": it["url"],
                "image_url": it["image"],
                "condition": it.get("condition", "Used"),
                "size": "",
                "is_sold": 0,
                "is_new": bool(it.get("is_new")),
                "is_price_drop": bool(it.get("is_price_drop"))
            }
            for it in dom_items
        ]
        # `(kept, examined)`: cards this reader looked at (it skips cards with no
        # /item/ link, no title or no price), before the brand gate -- `paginate()`
        # turns the pair into the keep-rate / padding stop and the `[PAGE] examined=`
        # parity field (TASKS.md §T13.2).
        return rows, len(dom_items)

    page = await context.new_page()
    try:
        # `p=` is the store's own pager; the page's pager anchors can correct it.
        items, _stop = await paginate(
            page,
            "vector_park",
            url,
            read_page,
            page_param=("p", "page"),
            known_keys=known_keys,
            wait_selectors=WAIT_SELECTORS,
            grid_selector=CARD_SELECTOR,
        )
    except Exception as e:
        print(f"[ERROR] Vector Park scraper failed for {url}: {e}")
        items = []
    finally:
        await page.close()

    kept, dropped = gate_consignment_rows(
        items, brand_aliases, default_brand=brand_name or "Vector Park"
    )
    print(
        f"[VECTOR_PARK] {brand_name or url}: kept {len(kept)}, dropped {dropped or 0}"
    )
    return kept