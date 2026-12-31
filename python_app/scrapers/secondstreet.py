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


async def scrape_secondstreet(context, url: str, brand_name: str = "") -> List[Dict[str, Any]]:
    """
    Extracts listings from www.2ndstreet.jp (セカンドストリート) search pages.

    2nd Street is served behind an Akamai WAF that occasionally answers a first
    (fresh-session) request with an "Access Denied" page. We detect that and
    retry once -- the retry typically rides a persisted profile cookie and loads
    the real results. Once through, each item is a <li class="itemCard">:
        <li class="js-favorite itemCard" goodsid="2338813789989">
          <a href="/goods/detail/goodsId/2338813789989/shopsId/31273" class="itemCard_inner">
            <div class="itemCard_img"><img src="https://cdn2.2ndstreet.jp/img/pc/goods/...">...</div>
            <div class="itemCard_body">
              <p class="itemCard_brand">Mihara Yasuhiro</p>
              <p class="itemCard_name">Drawing S/S Shirt/...</p>
              <p class="itemCard_size">サイズ3</p>
              <p class="itemCard_status">商品の状態 : 中古B</p>
              <p class="itemCard_price">¥17,490</p>
            </div>
          </a>
        </li>
    The unique id is the trailing goodsId from the detail URL.
    """
    if not context:
        return []

    page = await context.new_page()
    items = []

    try:
        title = await _goto_page(page, url)

        # Akamai WAF may deny the first visit; give a cookie'd retry a chance.
        if is_access_denied(title):
            print(f"[WARN] 2nd Street first load blocked (Access Denied) for {url}; retrying once with existing session.")
            await polite_sleep(2.0, 3.0)
            title = await _goto_page(page, url, timeout=60000)

        # Anti-bot: run the full classify -> (optional human ack) route.
        if await ensure_page_ok(page, "2ndstreet", url) != OK:
            return []

        if not await wait_for_any(page, ["li.itemCard"], timeout=35.0):
            if is_access_denied(title):
                print(f"[WARN] 2nd Street still blocked by Akamai for {url}; no listings available (anti-bot challenge required).")
            else:
                print(f"[WARN] 2nd Street card list did not render for {url}; treating as empty.")
            return []

        dom_items = await page.evaluate("""() => {
            const results = [];
            const cards = document.querySelectorAll('li.itemCard');
            for (const el of cards) {
                const linkEl = el.querySelector('a.itemCard_inner');
                const href = linkEl ? linkEl.href : '';
                if (!href || href.startsWith('javascript:')) continue;
                const idMatch = href.match(/goodsId\\/([0-9]+)/);
                if (!idMatch) continue;
                const id = idMatch[1];

                const brandEl = el.querySelector('.itemCard_brand');
                const nameEl = el.querySelector('.itemCard_name');
                const brand = brandEl ? brandEl.textContent.trim() : '';
                const name = nameEl ? nameEl.textContent.trim() : '';
                let title = (brand ? brand + ' ' : '') + (name || '');
                title = title.trim();
                if (!title) continue;

                let price = 0;
                const priceEl = el.querySelector('.itemCard_price');
                if (priceEl) {
                    const m = priceEl.textContent.replace(/[¥￥,]/g, '').match(/([0-9]+)/);
                    if (m) price = parseInt(m[1], 10);
                }
                if (price <= 0) continue;

                const imgEl = el.querySelector('.itemCard_img img');
                const img = imgEl ? (imgEl.currentSrc || imgEl.src || imgEl.getAttribute('data-src') || '') : '';

                let size = '';
                const sizeEl = el.querySelector('.itemCard_size');
                if (sizeEl) size = sizeEl.textContent.replace(/^サイズ\\s*[：:]?\\s*/, '').trim();

                let condition = 'Used';
                const statusEl = el.querySelector('.itemCard_status');
                if (statusEl && /未使用|新品/.test(statusEl.textContent)) condition = 'New';

                const labels = [];
                el.querySelectorAll('.itemCard_labelList li.itemCard_label').forEach((s) => {
                    const t = s.textContent.trim();
                    if (t) labels.push(t);
                });
                const isNew = labels.some((t) => /new|新着|未使用/i.test(t));
                const isSold = labels.some((t) => /sold|売約|完売/i.test(t)) ||
                               /sold|売約|完売/i.test((el.className || '') + (el.textContent || '').slice(0, 200));

                results.push({
                    id: id,
                    title: title.slice(0, 200),
                    price: price,
                    url: href,
                    image: img,
                    size: size,
                    condition: condition,
                    is_sold: isSold ? 1 : 0,
                    is_new: isNew ? 1 : 0
                });
            }
            return results.slice(0, 60);
        }""")

        for it in dom_items:
            items.append({
                "item_key": f"2ndstreet:{it['id']}",
                "platform": "2ndstreet",
                "brand_name": brand_name or "2nd Street",
                "title": it["title"],
                "price": it["price"],
                "item_url": it["url"],
                "image_url": it["image"],
                "condition": it.get("condition", "Used"),
                "size": it.get("size", ""),
                "is_sold": it.get("is_sold", 0),
                "is_new": bool(it.get("is_new"))
            })

    except Exception as e:
        print(f"[ERROR] 2nd Street scraper failed for {url}: {e}")
    finally:
        await page.close()

    return items
