import re
from typing import List, Dict, Any
from scrapers.base import polite_sleep, ensure_page_ok, OK

async def scrape_consignment_store(context, url: str, platform: str, brand_name: str = "") -> List[Dict[str, Any]]:
    """
    Extracts secondhand listings from Japanese consignment stores:
    2nd Street, Ragtag, Trefac, Kindal, Vector Park, Bazzstore.
    """
    if not context:
        return []

    page = await context.new_page()
    items = []

    try:
        await page.goto(url, wait_until="domcontentloaded", timeout=40000)
        await polite_sleep(1.0, 2.0)

        # Anti-bot: route WAF/CHALLENGE states through ensure_page_ok.
        if await ensure_page_ok(page, platform, url) != OK:
            return []

        dom_items = await page.evaluate(f"""
            () => {{
                const platform = "{platform}";
                const results = [];

                let selectors = 'article, .item, .goodsItem, .product-item, .card, [class*="item-list"] li, li.list__item';
                const cards = document.querySelectorAll(selectors);

                for (const el of cards) {{
                    const linkEl = el.querySelector('a');
                    if (!linkEl) continue;
                    const href = linkEl.href;
                    if (!href || href.startsWith('javascript:')) continue;

                    const imgEl = el.querySelector('img');
                    const img = imgEl ? (imgEl.src || imgEl.getAttribute('data-src') || '') : '';
                    
                    let title = imgEl ? (imgEl.alt || '') : '';
                    if (!title) {{
                        const titleEl = el.querySelector('.name, .title, [class*="name"], [class*="title"]');
                        title = titleEl ? titleEl.textContent.trim() : linkEl.textContent.trim();
                    }}

                    const priceEl = el.querySelector('.price, [class*="price"]');
                    let price = 0;
                    if (priceEl) {{
                        const pMatch = priceEl.textContent.replace(/,/g, '').match(/([0-9]+)/);
                        if (pMatch) price = parseInt(pMatch[1], 10);
                    }}

                    if (title && href && price > 0) {{
                        // Hash simple unique ID from URL
                        const cleanUrl = href.split('?')[0];
                        results.push({{
                            id: cleanUrl,
                            title: title.slice(0, 150),
                            price: price,
                            url: href,
                            image: img
                        }});
                    }}
                }}
                return results.slice(0, 30);
            }}
        """)

        for it in dom_items:
            items.append({
                "item_key": f"{platform}:{it['id']}",
                "platform": platform,
                "brand_name": brand_name or "Consignment",
                "title": it["title"],
                "price": it["price"],
                "item_url": it["url"],
                "image_url": it["image"],
                "condition": "Used",
                "size": "",
                "is_sold": 0
            })

    except Exception as e:
        print(f"[ERROR] Consignment scraper failed for {platform} at {url}: {e}")
    finally:
        await page.close()

    return items
