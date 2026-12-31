from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

from scrapers.base import gate_consignment_rows, paginate

# Selector the in-page reader queries; triage.py imports this same constant so its
# "hits" column can never drift from the code that reads the cards.
CARD_SELECTOR = "li.p-itemlist_item"
WAIT_SELECTORS = ["li.p-itemlist_item"]


async def scrape_trefac(
    context,
    url: str,
    brand_name: str = "",
    brand_aliases: Optional[Sequence[str]] = None,
    known_keys: Optional[Iterable[str]] = None,
) -> List[Dict[str, Any]]:
    """
    Extracts listings from www.trefac.jp (トレファク / Treasure Factory) search pages.

    Trefac is a multi-brand store: every card prints its own brand in
    `.p-itemlist_brand`, which is now the row's brand (gated against the target's
    aliases) instead of a fallback behind the target's label. That is what stops an
    ASICS / New Balance card fetched under Comme des Garçons from being filed as
    such (TASKS.md §T13.3).

    Server-rendered HTML. Each item is a <li class="p-itemlist_item"> with product
    detail wrapped in the <a class="p-itemlist_btn"> link:
        <li class="p-itemlist_item">
          <a href="https://www.trefac.jp/store/3052004369345367/c4383216/" class="p-itemlist_btn">
            <p class="p-itemlist_img">
              <img src="https://www.trefac.jp/image/item/.../w144/....jpeg" alt="Mihara Yasuhiro...「FADEAWAY SERIES」｜オリーブ">
              <span class="p-itemlist_guideT"><i class="p-icon_itemguide1_b">NEW</i></span>
              <span class="p-itemlist_guideB"><i class="p-icon_itemguide1_c">SALE</i></span>
            </p>
            <p class="p-itemlist_sex"><span class="p-itemlist_sex_item">メンズ</span></p>
            <p class="p-itemlist_brand">Mihara Yasuhiro</p>
            <p class="p-itemlist_size">サイズ：1</p>
            <p class="p-price2_a">￥19,800 <span class="p-typo_caption1">税込</span></p>
          </a>
        </li>
    Sold items render an overlay <span class="p-itemlist_soldout"><i>SOLD OUT</i></span>
    inside .p-itemlist_img. The unique product id is the c{id} segment of the URL.

    `known_keys` arms the incremental stop (TASKS.md §T13.5): the store lists newest
    arrivals first, so once a page's cards are all already stored the pages below it
    only repeat older stock and the walk ends instead of re-reading seven pages every
    sweep (`FULL_RESWEEP=1` restores a full read).
    """
    if not context:
        return []

    async def read_page(page, page_number: int) -> Tuple[List[Dict[str, Any]], int]:
        """Map one page's item cards into listing dicts (paginate() drives pages)."""
        dom_items = await page.evaluate("""() => {
            const results = [];
            const cards = document.querySelectorAll('li.p-itemlist_item');
            for (const el of cards) {
                const linkEl = el.querySelector('a.p-itemlist_btn');
                const href = linkEl ? linkEl.href : '';
                if (!href || href.startsWith('javascript:')) continue;
                const idMatch = href.match(/\\/c([0-9]+)\\/?$/);
                if (!idMatch) continue;
                const id = idMatch[1];

                const imgEl = el.querySelector('.p-itemlist_img img');
                const img = imgEl ? (imgEl.currentSrc || imgEl.src || imgEl.getAttribute('data-src') || '') : '';
                let title = imgEl ? (imgEl.alt || '') : '';
                // The alt holds the descriptive name; drop the trailing ｜color suffix.
                if (title.includes('｜')) title = title.split('｜')[0];
                title = title.trim();
                if (!title) continue;

                let price = 0;
                const priceEl = el.querySelector('.p-price2_a');
                if (priceEl) {
                    const m = priceEl.textContent.replace(/[¥￥,円\\s税込]/g, '').match(/([0-9]+)/);
                    if (m) price = parseInt(m[1], 10);
                }
                if (price <= 0) continue;

                let size = '';
                const sizeEl = el.querySelector('.p-itemlist_size');
                if (sizeEl) size = sizeEl.textContent.replace(/^サイズ\\s*[：:]?\\s*/, '').trim();

                const cardBrand = el.querySelector('.p-itemlist_brand');
                const brand = cardBrand ? cardBrand.textContent.trim() : '';

                const soldEl = el.querySelector('.p-itemlist_soldout');
                const isSold = soldEl ? 1 : 0;

                const badges = [];
                el.querySelectorAll('.p-icon_itemguide1_a, .p-icon_itemguide1_b, .p-icon_itemguide1_c').forEach((s) => {
                    const t = s.textContent.trim();
                    if (t) badges.push(t);
                });
                const isNew = badges.some((t) => /new|未使用/i.test(t));
                const isPriceDrop = badges.some((t) => /sale|値下げ/i.test(t));

                results.push({
                    id: id,
                    title: title.slice(0, 200),
                    price: price,
                    url: href,
                    image: img,
                    size: size,
                    brand: brand,
                    condition: isNew ? 'New' : 'Used',
                    is_sold: isSold,
                    is_new: isNew ? 1 : 0,
                    is_price_drop: isPriceDrop ? 1 : 0
                });
            }
            return results;
        }""")

        rows = [
            {
                "item_key": f"trefac:{it['id']}",
                "platform": "trefac",
                # Card-side brand (`.p-itemlist_brand`); the gate turns it into the
                # row's brand_name, or drops a card that belongs to another brand.
                "card_brand": (it.get("brand") or "").strip(),
                "title": it["title"],
                "price": it["price"],
                "item_url": it["url"],
                "image_url": it["image"],
                "condition": it.get("condition", "Used"),
                "size": it.get("size", ""),
                "is_sold": it.get("is_sold", 0),
                "is_new": bool(it.get("is_new")),
                "is_price_drop": bool(it.get("is_price_drop"))
            }
            for it in dom_items
        ]
        # `(kept, examined)`: cards this reader looked at (it skips cards with no
        # product link, no alt/title or no price), before the brand gate --
        # `paginate()` turns the pair into the keep-rate / padding stop and the
        # `[PAGE] examined=` parity field (TASKS.md §T13.2).
        return rows, len(dom_items)

    page = await context.new_page()
    try:
        # `p=` is the store's own pager; candidates let the page's pager anchors
        # correct it if the convention ever changes.
        items, _stop = await paginate(
            page,
            "trefac",
            url,
            read_page,
            page_param=("key", "p", "page"),
            known_keys=known_keys,
            wait_selectors=WAIT_SELECTORS,
            grid_selector=CARD_SELECTOR,
        )
    except Exception as e:
        print(f"[ERROR] Trefac scraper failed for {url}: {e}")
        items = []
    finally:
        await page.close()

    kept, dropped = gate_consignment_rows(
        items, brand_aliases, default_brand=brand_name or "Trefac"
    )
    print(f"[TREFAC] {brand_name or url}: kept {len(kept)}, dropped {dropped or 0}")
    return kept