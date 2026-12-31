"""Trefac reads only a third of a SALE-heavy grid (TASKS.md §T98).

Reported symptom: *"for beautiful people, when i check the consignment stores there's
a lot more listings than we show. maybe you can check if this happens for other
brands as well"* (2026-11-26).

Measured on the live storefront the same day — `tools/triage.py --platform trefac
--limit 3` and a per-card census of `li.p-itemlist_item`:

- **A curated brand, page 1**: **90 cards**, of which **59** print their price in
  `<p class="p-price2_b">` (a SALE card), **26** in `<p class="p-price2_a">` (full
  price) and 5 in neither. **Never both** — 0 cards carried two price elements,
  checked on 3 targets (a second brand p1: 26 `_a` / 24 `_b` / 40 neither).
- The reader queried `.p-price2_a` **only**, so every one of those 59 SALE cards
  got `price = 0` and was skipped by the `if (price <= 0) continue;` guard — the
  card was on the page, the store had priced it, and the parser threw it away.
  The reported "trefac 1 card" is this: a one-word query is a thin query whose
  first card happened to be full-price.

The fixtures below are the two live card shapes, taken verbatim from the dumped
page (only the product id and image host are shortened). No network: the script is
run in a real Chromium page against saved markup, the way
`test_mercari_extraction.py` runs `mercari.DOM_EXTRACT_JS`.

Run from the repo root: `docker run --rm furugiya-test`
"""
import asyncio

import pytest
from playwright.async_api import async_playwright

import scrapers.trefac as trefac

# A full-price card and a SALE card. The live page nests both inside
# `<li class="p-itemlist_item">`; only the price element's class differs.
SALE_AND_FULL_PRICE_HTML = """
<!doctype html>
<html lang="ja"><body><ul>
  <li class="p-itemlist_item">
    <a href="https://www.trefac.jp/store/1077002818581674/c3971447/" class="p-itemlist_btn" title="商品詳細を見る">
      <p class="p-itemlist_img ">
        <img src="https://www.trefac.jp/image/item/1077002818581674/w144/x.jpeg"
             alt="beautiful peopleビューティフルピープル）の古着「RIDERS KIDS TOTEBAG」｜ブラック">
        <span class="p-itemlist_guideB"><i class="p-icon_itemguide1_c">SALE</i></span>
      </p>
      <p class="p-itemlist_sex"><span class="p-itemlist_sex_item p-typo_body2_ladies">レディース</span></p>
      <p class="p-itemlist_brand">beautiful people</p>
      <p class="p-itemlist_size">サイズ：</p>
      <p class="p-price2_b">￥35,200 <span class="p-typo_caption1">税込</span></p>
    </a>
  </li>
  <li class="p-itemlist_item">
    <a href="https://www.trefac.jp/store/3090058223015125/c3838838/" class="p-itemlist_btn" title="商品詳細を見る">
      <p class="p-itemlist_img ">
        <img src="https://www.trefac.jp/image/item/3090058223015125/w144/y.jpeg"
             alt="beautiful peopleビューティフルピープル）の古着「finx weather cloth anorak」｜ベージュ">
      </p>
      <p class="p-itemlist_sex"><span class="p-itemlist_sex_item">レディース</span></p>
      <p class="p-itemlist_brand">beautiful people</p>
      <p class="p-itemlist_size">サイズ：36</p>
      <p class="p-price2_a">￥18,700 <span class="p-typo_caption1">税込</span></p>
    </a>
  </li>
</ul></body></html>
"""


def _evaluate(html: str, script: str):
    """Run `script` against `html` in a real Chromium page."""

    async def scenario():
        async with async_playwright() as p:
            browser = await p.chromium.launch()
            try:
                page = await browser.new_page()
                await page.set_content(html)
                return await page.evaluate(script)
            finally:
                await browser.close()

    try:
        return asyncio.run(scenario())
    except Exception as exc:  # noqa: BLE001 - report missing browser as a skip
        if "Executable doesn't exist" in str(exc) or "playwright install" in str(exc):
            pytest.skip(f"chromium is not installed: {exc}")
        raise


def test_a_sale_card_is_read_with_its_price():
    """The SALE card (`p-price2_b`) must parse; on the parent it is silently dropped."""
    items = _evaluate(SALE_AND_FULL_PRICE_HTML, trefac.DOM_ITEMS_JS)

    assert [i["id"] for i in items] == ["3971447", "3838838"]
    # The SALE price is the card's real price, not 0 and not the full price.
    assert [i["price"] for i in items] == [35200, 18700]


def test_both_price_classes_resolve_to_the_same_card_fields():
    """A SALE card must carry the same title/brand/size a full-price card does."""
    items = _evaluate(SALE_AND_FULL_PRICE_HTML, trefac.DOM_ITEMS_JS)
    sale, full = items

    assert sale["brand"] == "beautiful people"
    assert sale["title"] == "beautiful peopleビューティフルピープル）の古着「RIDERS KIDS TOTEBAG」"
    assert full["title"] == "beautiful peopleビューティフルピープル）の古着「finx weather cloth anorak」"
    assert full["size"] == "36"
    # The SALE card's badge is what the store prints; `is_price_drop` follows it.
    assert sale["is_price_drop"] == 1


def test_the_reader_queries_both_price_classes():
    """Pin the selector itself, so a future edit cannot quietly drop `_b` again."""
    assert ".p-price2_a" in trefac.PRICE_SELECTOR
    assert ".p-price2_b" in trefac.PRICE_SELECTOR
    assert ".p-price2_a, .p-price2_b" in trefac.DOM_ITEMS_JS


def test_a_card_with_no_price_at_all_is_still_skipped():
    """Widening to two classes must not turn "no price" into a stored 0-price row."""
    items = _evaluate(
        """
        <ul><li class="p-itemlist_item">
          <a href="https://www.trefac.jp/store/1/c999/" class="p-itemlist_btn">
            <p class="p-itemlist_img"><img src="x.jpg" alt="brand 古着「NO PRICE」"></p>
            <p class="p-itemlist_brand">brand</p>
          </a>
        </li></ul>
        """,
        trefac.DOM_ITEMS_JS,
    )

    assert items == []