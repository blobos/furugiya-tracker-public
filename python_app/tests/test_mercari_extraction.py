"""Tests for the Mercari scraper's DOM contracts (search cards + item details).

Both extraction scripts are module-level constants (`DOM_EXTRACT_JS`,
`ITEM_DETAIL_JS`) so these tests run the *exact* code the scraper runs, against
saved markup. The bug they guard against is selector drift: the item-detail
reader used to look for a `[data-testid="item-data"]` container holding `dt`/`th`
rows, which the live page no longer has -- so every item came back with an empty
condition, which in turn made the UI hide every Mercari listing.

The fixtures mirror the live DOM as measured on 2026-10 (see the notes on each).

Run from the repo root: `uv run pytest python_app/tests -q`
"""
import asyncio
import time

import pytest
from playwright.async_api import async_playwright

import scrapers.mercari as mercari

# Search-results grid. Mirrors the live card: the parts carry their own testids
# (`thumbnail-link`, `item-tile-price`, `thumbnail-item-name`), the anchor is
# relative to the site root, and hydration leaves duplicate/placeholder cells
# behind -- one duplicate of m111 and one banner cell with no link and no price.
SEARCH_RESULTS_HTML = """
<!doctype html>
<html lang="ja">
<head><base href="https://jp.mercari.com/"></head>
<body>
  <ul>
    <li data-testid="item-cell">
      <div><a href="/item/m111" data-testid="thumbnail-link">
        <img src="https://static.mercdn.net/m111.jpg" alt="レースアップブーツ サイズ9号">
      </a></div>
      <div data-testid="item-tile-price">13,800円</div>
      <div data-testid="thumbnail-item-name">レースアップブーツ</div>
    </li>
    <li data-testid="item-cell">
      <div><a href="/item/m111" data-testid="thumbnail-link">
        <img src="https://static.mercdn.net/m111.jpg" alt="レースアップブーツ サイズ9号">
      </a></div>
      <div data-testid="item-tile-price">13,800円</div>
      <div data-testid="thumbnail-item-name">レースアップブーツ</div>
    </li>
    <li data-testid="item-cell">
      <div class="banner">本日限定クーポン配布中</div>
    </li>
    <li data-testid="item-cell">
      <div><a href="/item/m222"><img src="https://static.mercdn.net/m222.jpg" alt="デニムジャケット 9号"></a></div>
      <div>9,500円</div>
    </li>
    <li data-testid="item-cell">
      <div><div><a href="/shops/product/aXCkdR"><img src="https://static.mercdn.net/shop.jpg" alt="シアーシャツ"></a></div></div>
      <div data-testid="item-tile-price">1,000円 2,000円</div>
    </li>
  </ul>
</body>
</html>
"""

# Item page. On the live page the detail rows are NOT `dt`/`th` pairs: the label
# lives in its own cell and the value cell (the testid's parent) holds only the
# value, plus a longer explanation for the condition.
ITEM_DETAIL_HTML = """
<!doctype html>
<html lang="ja">
<head>
  <base href="https://jp.mercari.com/">
  <meta property="og:image" content="https://static.mercdn.net/thumb/item/webp/d1_1.jpg">
</head>
<body>
  <div data-testid="item-detail-container">
    <h1>ビューティフルピープル シアートップス シアーシャツ ブラウス ベージュ</h1>
    <div class="detail-row">
      <div class="detail-label">サイズ</div>
      <div class="detail-value"><span data-testid="サイズ">M</span></div>
    </div>
    <div class="detail-row">
      <div class="detail-label">商品の状態</div>
      <div class="detail-value"><span data-testid="商品の状態">未使用に近い<br>数回使用し、あまり使用感がない</span></div>
    </div>
    <div class="full-bread-crumb"><div data-testid="item-detail-category">ファッション<br>レディース<br>トップス<br>シャツ・ブラウス<br>長袖</div></div>
    <a data-testid="seller-link" href="/user/profile/1">きた<br>179<br>本人確認済</a>
  </div>
</body>
</html>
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


def test_dom_extract_js_dedupes_drops_banners_and_reads_the_right_price():
    items = _evaluate(SEARCH_RESULTS_HTML, mercari.DOM_EXTRACT_JS)

    # The duplicate m111 card and the link-less banner cell must not survive.
    assert [i["id"] for i in items] == ["m111", "m222", "aXCkdR"]
    # 13,800 is the price even though the title contains "サイズ9号": the old
    # "last number in the card" heuristic returned 9 here.
    assert [i["price"] for i in items] == [13800, 9500, 1000]
    assert items[0]["title"] == "レースアップブーツ"
    assert items[0]["url"] == "https://jp.mercari.com/item/m111"
    assert items[0]["image"] == "https://static.mercdn.net/m111.jpg"


def test_dom_extract_js_reads_a_struck_through_price():
    items = _evaluate(SEARCH_RESULTS_HTML, mercari.DOM_EXTRACT_JS)
    shop = items[-1]
    assert shop["price"] == 1000
    assert shop["original_price"] == 2000


def test_item_detail_js_reads_the_labelled_rows():
    detail = _evaluate(ITEM_DETAIL_HTML, mercari.ITEM_DETAIL_JS)

    # Condition keeps the grade only, not the trailing explanation.
    assert detail["condition"] == "未使用に近い"
    assert detail["size"] == "M"
    assert detail["category"] == "長袖"
    assert detail["seller_name"] == "きた"
    assert detail["title"] == "ビューティフルピープル シアートップス シアーシャツ ブラウス ベージュ"


def test_item_detail_js_reads_the_og_image():
    """The item photo is the fallback for a card whose thumbnail was still loading."""
    detail = _evaluate(ITEM_DETAIL_HTML, mercari.ITEM_DETAIL_JS)

    assert detail["image"] == "https://static.mercdn.net/thumb/item/webp/d1_1.jpg"


def test_item_detail_js_returns_blanks_for_a_layout_without_the_rows():
    detail = _evaluate("<html><body><h1>商品</h1></body></html>", mercari.ITEM_DETAIL_JS)

    assert detail["title"] == "商品"
    assert detail["condition"] == ""
    assert detail["size"] == ""


def test_wait_selectors_match_the_live_markup():
    """The waits are only useful if they target elements the pages really have."""
    assert mercari.DOM_CARD_SELECTOR == '[data-testid="item-cell"]'
    assert mercari.ITEM_DETAIL_SELECTOR == "[data-testid=item-detail-container]"


# A card whose title carries digits and whose price sits in an untestided div.
# The title must never be mined for a price: "19-0064-3" produced ¥3 and
# "サイズ2" produced ¥2 while the fallback read the whole card text.
TITLE_DIGITS_HTML = """
<!doctype html>
<html lang="ja">
<head><base href="https://jp.mercari.com/"></head>
<body>
  <ul>
    <li data-testid="item-cell">
      <div><a href="/item/t1"><img src="https://static.mercdn.net/t1.jpg" alt="Yohji Yamamoto 19-0064-3 メガネフレーム 日本製"></a></div>
      <div data-testid="thumbnail-item-name">Yohji Yamamoto 19-0064-3 メガネフレーム 日本製</div>
    </li>
    <li data-testid="item-cell">
      <div><a href="/item/t2"><img src="https://static.mercdn.net/t2.jpg" alt="シャツ サイズ2"></a></div>
      <div data-testid="thumbnail-item-name">シャツ サイズ2</div>
      <div class="item-price">11,000円</div>
    </li>
    <li data-testid="item-cell">
      <div><a href="/item/t3"><img src="https://static.mercdn.net/t3.jpg" alt="新品 定価¥20,000"></a></div>
      <div data-testid="thumbnail-item-name">新品 定価¥20,000</div>
      <div class="item-price">¥11,000</div>
    </li>
  </ul>
</body>
</html>
"""


def test_dom_extract_js_never_reads_a_price_out_of_the_title():
    items = _evaluate(TITLE_DIGITS_HTML, mercari.DOM_EXTRACT_JS)

    # t1 has no price-shaped text at all, so a title full of digits ("19-0064-3")
    # is not a listing price: the card is dropped instead of being priced at ¥3.
    assert [i["id"] for i in items] == ["t2", "t3"]
    # Both keep the untestided price div; the yen-marked number inside t3's name
    # ("定価¥20,000") must not win over the real ¥11,000.
    assert [i["price"] for i in items] == [11000, 11000]
    assert [i["original_price"] for i in items] == [None, None]


def test_dom_extract_js_keeps_the_card_title_out_of_the_price():
    items = _evaluate(TITLE_DIGITS_HTML, mercari.DOM_EXTRACT_JS)

    assert items[0]["title"] == "シャツ サイズ2"
    assert items[0]["url"] == "https://jp.mercari.com/item/t2"
    assert items[1]["title"] == "新品 定価¥20,000"

# Lazy thumbnails. Mercari mounts the card (title + price) before the <img> gets a
# real `src`, so ~11% of mercari rows were persisted with a readable card and an
# empty image_url. Each card below is one shape seen in that state.
LAZY_THUMBNAIL_HTML = """
<!doctype html>
<html lang="ja">
<head><base href="https://jp.mercari.com/"></head>
<body>
  <ul>
    <!-- data: placeholder in src, real URL parked in data-src -->
    <li data-testid="item-cell">
      <div><a href="/item/l1"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="
        data-src="https://static.mercdn.net/thumb/item/webp/l1_1.jpg" alt="カーディガン"></a></div>
      <div data-testid="item-tile-price">8,000円</div>
    </li>
    <!-- <img> not mounted yet: the card is readable, the picture is not -->
    <li data-testid="item-cell">
      <div><a href="/item/l2"><figure class="skeleton"></figure></a></div>
      <div data-testid="item-tile-price">9,000円</div>
      <div data-testid="thumbnail-item-name">コート</div>
    </li>
    <!-- <picture> whose <source> does not match: only the source srcset has a URL -->
    <li data-testid="item-cell">
      <div><a href="/item/l3"><picture>
        <source media="(min-width: 99999px)"
          srcset="https://static.mercdn.net/thumb/item/webp/l3_1.jpg 1x, https://static.mercdn.net/thumb/item/webp/l3_2.jpg 2x">
        <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="シャツ">
      </picture></a></div>
      <div data-testid="item-tile-price">7,000円</div>
    </li>
    <!-- srcset only, no src at all -->
    <li data-testid="item-cell">
      <div><a href="/item/l4"><img
        srcset="https://static.mercdn.net/thumb/item/webp/l4_1.jpg 1x, https://static.mercdn.net/thumb/item/webp/l4_2.jpg 2x"
        alt="バッグ"></a></div>
      <div data-testid="item-tile-price">6,000円</div>
    </li>
    <!-- a placeholder host in src, the real URL in data-original -->
    <li data-testid="item-cell">
      <div><a href="/item/l5"><img src="https://static.mercdn.net/noimage.png"
        data-original="https://static.mercdn.net/thumb/item/webp/l5_1.jpg" alt="ブーツ"></a></div>
      <div data-testid="item-tile-price">5,000円</div>
    </li>
  </ul>
</body>
</html>
"""


def test_dom_extract_js_recovers_a_lazy_thumbnail_from_every_attribute():
    items = {i["id"]: i for i in _evaluate(LAZY_THUMBNAIL_HTML, mercari.DOM_EXTRACT_JS)}

    # A `data:` placeholder must never win over the real URL next to it.
    assert items["l1"]["image"] == "https://static.mercdn.net/thumb/item/webp/l1_1.jpg"
    # `<picture><source srcset>` is invisible to img.currentSrc when it cannot match.
    assert items["l3"]["image"] == "https://static.mercdn.net/thumb/item/webp/l3_2.jpg"
    # srcset-only images resolve to a real candidate instead of nothing. Chromium
    # already fills `currentSrc` from the set, so accept either density.
    assert items["l4"]["image"].startswith("https://static.mercdn.net/thumb/item/webp/l4_")
    # A known placeholder host is rejected in favour of a real attribute.
    assert items["l5"]["image"] == "https://static.mercdn.net/thumb/item/webp/l5_1.jpg"


def test_dom_extract_js_keeps_a_card_whose_image_never_loaded():
    """An unmounted <img> must not drop the listing (title + price are still real)."""
    items = {i["id"]: i for i in _evaluate(LAZY_THUMBNAIL_HTML, mercari.DOM_EXTRACT_JS)}

    assert items["l2"]["image"] == ""
    assert items["l2"]["title"] == "コート"
    assert items["l2"]["price"] == 9000


def test_thumbnail_settle_selector_polls_the_live_card_markup():
    """`_settle_thumbnails` is only useful if its predicate matches live cards."""
    # Reuse the extractor's selector so a markup change breaks in one place only.
    assert mercari.DOM_CARD_SELECTOR in mercari.THUMBNAILS_READY_JS
    assert 0 < mercari.IMAGES_SETTLE_RATIO <= 1


def test_prefer_thumbnail_downsizes_an_og_image():
    """og:image serves the 47 KB original; the grid thumb is the 4 KB webp."""
    assert mercari.prefer_thumbnail(
        "https://static.mercdn.net/item/detail/orig/photos/m123_1.jpg"
    ) == "https://static.mercdn.net/thumb/item/webp/m123_1.jpg"
    # Anything that is not that exact shape is left alone.
    assert mercari.prefer_thumbnail(
        "https://assets.mercari-shops-static.com/-/small/plain/abc.jpg@webp"
    ) == "https://assets.mercari-shops-static.com/-/small/plain/abc.jpg@webp"
    assert mercari.prefer_thumbnail("") == ""


def test_settle_thumbnails_is_bounded_when_no_image_ever_loads(monkeypatch):
    """A grid that never reaches the ratio must give up, not hang the scan."""
    # The wait must stay bounded: a grid without images cannot stall a scan.
    assert mercari.IMAGES_SETTLE_MS <= 15000

    monkeypatch.setattr(mercari, "IMAGES_SETTLE_MS", 800)

    async def scenario():
        async with async_playwright() as p:
            browser = await p.chromium.launch()
            try:
                page = await browser.new_page()
                await page.set_content(LAZY_THUMBNAIL_HTML)
                started = time.monotonic()
                await mercari._settle_thumbnails(page)  # must not raise
                ready = await page.evaluate(mercari.THUMBNAILS_READY_JS, 0.9)
                return ready, time.monotonic() - started
            finally:
                await browser.close()

    try:
        ready, elapsed = asyncio.run(scenario())
    except Exception as exc:  # noqa: BLE001 - report missing browser as a skip
        if "Executable doesn't exist" in str(exc) or "playwright install" in str(exc):
            pytest.skip(f"chromium is not installed: {exc}")
        raise

    # 4 of the 5 linked cards carry a URL, so the 90% ratio is never reached.
    assert ready is False
    assert elapsed < 3
