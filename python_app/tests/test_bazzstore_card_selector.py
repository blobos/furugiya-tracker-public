"""Bazzstore's card selector counted markup, not cards, and faked a padding stop
(TASKS.md §T98).

Reported symptom: *"for beautiful people, when i check the consignment stores
there's a lot more listings than we show. maybe you can check if this happens for
other brands as well"* (2026-11-26).

`tools/triage.py --platform bazzstore --limit 3` printed **RENDERED 258 / PARSED 1**
on the first target. The reader was never the problem: a per-card census of the same
page found **15** `li.snize-product` cards and the reader accepted **15 of 15**. The
258 came from the *measurement* selector

    li.snize-product, .snize-product, .snize-item, [class*="snize-product"]

whose last clause matches every element whose `class` merely contains
`snize-product` — wrappers, thumbnails and price lists *inside* a card. Measured on
Beautiful People, 2026-11-26:

| page | `li.snize-product` (real cards) | `[class*="snize-product"]` (nodes) |
| ---- | ------------------------------- | ---------------------------------- |
| 1    | 15                              | 240                                |
| 2    | 25                              | 268                                |

`paginate()` hands that number to `_padding_tail()` as "cards the page rendered",
so page 2 kept 10 of its 25 real cards but was scored `10 / 293 = 3.4%` — under
`PADDING_TAIL_RATIO` (0.2) — and the walk stopped with `padding_tail` on a result
set the store says holds **528** items. With the real card count the same page
scores `10 / 25 = 40%`, so it does not stop.

No network here: the selector is asserted against markup built from the dumped
card, and `_padding_tail()` is exercised directly.

Run from the repo root: `docker run --rm furugiya-test`
"""
import asyncio

import pytest
from playwright.async_api import async_playwright

import scrapers.base as base
import scrapers.bazzstore as bazzstore

# Two real cards plus the nested markup that the wide selector also matched.
# Class names are the live widget's (`snize-product-in-stock`, `snize-product-image`,
# ...): every one of them contains "snize-product".
TWO_CARDS_HTML = """
<!doctype html>
<html lang="ja"><body>
  <ul class="snize-search-results">
    <li class="snize-product snize-product-in-stock">
      <a class="snize-view-link" href="https://ec.bazzstore.com/products/1001">
        <span class="snize-product-image-wrap">
          <img class="snize-item-image snize-product-image" src="a.jpg" alt="a">
        </span>
        <span class="snize-title">ビューティフルピープル beautiful people TOTEBAG</span>
        <div class="snize-price-list snize-product-price"><span class="snize-price money">¥35,200</span></div>
      </a>
    </li>
    <li class="snize-product snize-product-in-stock">
      <a class="snize-view-link" href="https://ec.bazzstore.com/products/1002">
        <span class="snize-product-image-wrap">
          <img class="snize-item-image snize-product-image" src="b.jpg" alt="b">
        </span>
        <span class="snize-title">ビューティフルピープル beautiful people ANORAK</span>
        <div class="snize-price-list snize-product-price"><span class="snize-price money">¥18,700</span></div>
      </a>
    </li>
  </ul>
</body></html>
"""


def _evaluate(html: str, script: str, *args):
    """Run `script` against `html` in a real Chromium page."""

    async def scenario():
        async with async_playwright() as p:
            browser = await p.chromium.launch()
            try:
                page = await browser.new_page()
                await page.set_content(html)
                return await page.evaluate(script, *args)
            finally:
                await browser.close()

    try:
        return asyncio.run(scenario())
    except Exception as exc:  # noqa: BLE001 - report missing browser as a skip
        if "Executable doesn't exist" in str(exc) or "playwright install" in str(exc):
            pytest.skip(f"chromium is not installed: {exc}")
        raise


def _count(html: str, selector: str) -> int:
    return _evaluate(html, "(sel) => document.querySelectorAll(sel).length", selector)


def test_the_measurement_selector_counts_cards_not_the_markup_inside_them():
    """`CARD_SELECTOR` must match the two real cards, not the nested nodes."""
    assert _count(TWO_CARDS_HTML, "li.snize-product") == 2
    # The old wide clause is what inflated it -- pinned so the difference is visible.
    assert _count(TWO_CARDS_HTML, '[class*="snize-product"]') > 2

    assert _count(TWO_CARDS_HTML, bazzstore.CARD_SELECTOR) == 2
    assert _count(TWO_CARDS_HTML, bazzstore.CARD_SELECTOR) != _count(
        TWO_CARDS_HTML, '[class*="snize-product"]'
    )


def test_the_selector_no_longer_carries_the_substring_clause():
    """A bare `[class*=…]` clause is what let nested markup into the card count."""
    assert bazzstore.CARD_SELECTOR == "li.snize-product"
    assert '[class*="snize-product"]' not in bazzstore.CARD_SELECTOR
    # ... and the reader waits on the same card, so the two cannot drift.
    assert bazzstore.WAIT_SELECTORS == ["li.snize-product"]


def test_the_reader_script_queries_only_real_cards():
    """The reader must not enumerate nested nodes either: `examined` is a card count."""
    assert "querySelectorAll('li.snize-product')" in bazzstore.DOM_ITEMS_JS
    assert '[class*="snize-product"]' not in bazzstore.DOM_ITEMS_JS


def test_the_reader_returns_exactly_the_real_cards():
    """The reader, run against the card markup, yields one row per real card."""
    rows = _evaluate(TWO_CARDS_HTML, bazzstore.DOM_ITEMS_JS)

    assert [r["id"] for r in rows] == ["1001", "1002"]
    assert [r["price"] for r in rows] == [35200, 18700]
    assert rows[0]["title"].startswith("ビューティフルピープル beautiful people TOTEBAG")


def test_a_full_page_of_real_cards_does_not_trip_the_padding_stop():
    """The mis-measurement, stated as the walk's own decision.

    One of the two real cards is ours. Scored against the markup nodes the *old*
    selector counted, that is far under `PADDING_TAIL_RATIO` and the walk stops;
    scored against the two real cards the page rendered, it is 50% and the walk
    continues. `cards` below is the PRODUCTION selector's own count, so this test
    fails on the parent (wide selector) instead of merely describing the fix.
    """
    real_cards = 2
    kept = 1
    cards = _count(TWO_CARDS_HTML, bazzstore.CARD_SELECTOR)

    assert cards == real_cards, "the selector still counts nested markup"
    assert base._padding_tail(2, real_cards, kept, real_cards) is False
    # What the same page scored while the selector also matched the inner markup.
    wide_cards = _count(TWO_CARDS_HTML, '[class*="snize-product"]')
    assert base._padding_tail(2, real_cards, kept, wide_cards) is True