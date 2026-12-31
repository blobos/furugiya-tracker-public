import asyncio
from typing import List, Dict, Any
from scrapers.base import polite_sleep, wait_for_any, is_access_denied, ensure_page_ok, OK


async def _goto_page(page, url: str, timeout: int = 60000) -> str:
    """Navigate and return the page <title> (used for WAF detection)."""
    await page.goto(url, wait_until="domcontentloaded", timeout=timeout)
    await polite_sleep(1.5, 2.5)
    try:
        return (await page.title()).strip()
    except Exception:
        return ""


async def scrape_ragtag(context, url: str, brand_name: str = "") -> List[Dict[str, Any]]:
    """
    Extracts listings from www.ragtag.jp (ラグタグ) search pages.

    Ragtag is served behind an Akamai WAF similar to 2nd Street; the first
    (fresh-session) request is sometimes denied, so we detect that and retry
    once on the persisted profile session before giving up.

    Each item is a <div class="search-result__item" data-bic="{id}"> holding a
    link /brand/{n}/item/{code}. Price is .search-result__price-proper (regular)
    or .item-detail-info__price when a struck .search-result__price-sale original
    is present (discounted). Sold items carry span.m-icon-soldout. Item id comes
    from data-bic (fallback: /item/{code} segment).
    """
    if not context:
        return []

    page = await context.new_page()
    items = []

    try:
        title = await _goto_page(page, url)

        if is_access_denied(title):
            print(f"[WARN] Ragtag first load blocked (Access Denied) for {url}; retrying once with existing session.")
            await polite_sleep(2.0, 3.0)
            title = await _goto_page(page, url, timeout=60000)

        # Anti-bot: run the full classify -> (optional human ack) route. This
        # records the WAF block for telemetry and (when --allow-captcha) can block
        # on a human solving an interactive challenge before we give up.
        if await ensure_page_ok(page, "ragtag", url) != OK:
            return []

        if not await wait_for_any(page, ["div.search-result__item"], timeout=35.0):
            if is_access_denied(title):
                print(f"[WARN] Ragtag still blocked by Akamai for {url}; no listings available (anti-bot challenge required).")
            else:
                print(f"[WARN] Ragtag item list did not render for {url}; treating as empty.")
            return []

        dom_items = await page.evaluate("""() => {
            const results = [];
            const cards = document.querySelectorAll('div.search-result__item');
            for (const el of cards) {
                const linkEl = el.querySelector('a.search-result__item-link');
                const href = linkEl ? linkEl.href : '';
                if (!href || href.startsWith('javascript:')) continue;
                const id = el.getAttribute('data-bic') ||
                          ((href.match(/\\/item\\/([A-Za-z0-9]+)/) || [])[1] || '');
                if (!id) continue;

                const brandEl = el.querySelector('.search-result__name-brand');
                const nameEl = el.querySelector('.search-result__category .item-detail-info__name-brand');
                const imgEl = el.querySelector('img.search-result__item-photo-img');
                const brand = brandEl ? brandEl.textContent.trim() : '';
                const name = nameEl ? nameEl.textContent.trim() : '';
                let title = (brand ? brand + ' ' : '') + (name || '');
                title = title.trim();
                if (!title && imgEl && imgEl.alt) {
                    title = imgEl.alt.split('\\sサイズ')[0].trim().slice(0, 200);
                }
                if (!title) continue;

                const img = imgEl ? (imgEl.currentSrc || imgEl.src || imgEl.getAttribute('data-src') || '') : '';

                let price = 0;
                let originalPrice = null;
                const saleEl = el.querySelector('.search-result__price-sale');
                if (saleEl) {
                    const curEl = el.querySelector('.item-detail-info__price');
                    if (curEl) {
                        const m = curEl.textContent.replace(/[¥￥,円\\s]/g, '').match(/([0-9]+)/);
                        if (m) price = parseInt(m[1], 10);
                    }
                    const o = saleEl.textContent.replace(/[¥￥,円\\s]/g, '').match(/([0-9]+)/);
                    if (o) originalPrice = parseInt(o[1], 10);
                } else {
                    const proper = el.querySelector('.search-result__price-proper');
                    if (proper) {
                        const m = proper.textContent.replace(/[¥￥,円\\s]/g, '').match(/([0-9]+)/);
                        if (m) price = parseInt(m[1], 10);
                    }
                }
                if (price <= 0) continue;

                let size = '';
                const sizeEl = el.querySelector('.search-result__size-favorite-wrap .search-result__name-size');
                if (sizeEl) size = sizeEl.textContent.replace(/^サイズ\\s*[：:]?\\s*/, '').trim();

                const soldEl = el.querySelector('.m-icon-soldout, [class*="soldout"]');
                const isSold = soldEl ? 1 : 0;

                results.push({
                    id: id,
                    title: title.slice(0, 200),
                    price: price,
                    url: href,
                    image: img,
                    size: size,
                    condition: 'Used',
                    is_sold: isSold,
                    original_price: originalPrice
                });
            }
            return results.slice(0, 200);
        }""")

        for it in dom_items:
            items.append({
                "item_key": f"ragtag:{it['id']}",
                "platform": "ragtag",
                "brand_name": brand_name or "Ragtag",
                "title": it["title"],
                "price": it["price"],
                "item_url": it["url"],
                "image_url": it["image"],
                "condition": it.get("condition", "Used"),
                "size": it.get("size", ""),
                "is_sold": it.get("is_sold", 0),
                "original_price": it.get("original_price")
            })

    except Exception as e:
        print(f"[ERROR] Ragtag scraper failed for {url}: {e}")
    finally:
        await page.close()

    return items
