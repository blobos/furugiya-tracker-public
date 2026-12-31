import asyncio
import json
import re
from datetime import datetime, timedelta, timezone
from typing import List, Dict, Any, Optional, Sequence, Tuple
from urllib.parse import parse_qsl, urlsplit
from scrapers.base import (
    OK,
    STOP_API_UNAVAILABLE,
    STOP_NAV_ERROR,
    ensure_page_ok,
    matches_brand_aliases,
    paginate,
    polite_sleep,
)
from config import MERCARI_FETCH_DETAILS, MERCARI_DETAIL_LIMIT

# Mercari's search page exposes no page URLs (TASKS.md section T13.1, probed
# 2026-10-28): `?page=2` / `?page=3` return page 1's items unchanged, the rendered
# DOM carries no `page_token` and no pager anchor or button, and scrolling never
# asks for another batch. The next batch is only reachable through the page's own
# XHR `POST https://api.mercari.jp/v2/entities:search`, whose JSON body carries
# `meta.nextPageToken` ("v1:1", "v1:2", ...) whenever `numFound` exceeds the
# site's own page size of 120. We therefore capture that response -- and the
# request that produced it -- on page 1, then replay the POST from inside the
# page for every later batch. The captured headers include a short-lived DPoP
# proof, so they are re-captured per target (each target loads its own page).
# Measured on `brand_id=23288` (numFound 603): batches of 120/120/119/117 unique
# items -- 476 read in four pages, where the DOM exposed only 15 links.
MERCARI_SEARCH_API = "https://api.mercari.jp/v2/entities:search"


# ---------------------------------------------------------------------------
# Keyword targets are gated, facet targets are not (TASKS.md section T49)
# ---------------------------------------------------------------------------
# Mercari's targets come in two kinds, and only one of them can leak a foreign
# brand (measured on the live `targets` table 2026-11-11: 88 mercari targets, 73 of
# them `?keyword=…`):
#
#   ?keyword=<brand>      a free-text search. Mercari pads a thin result set with
#                         loosely-related items -- the same behaviour §T6 measured
#                         on Rakuten -- so a trading card, a fast-fashion shirt and
#                         a high-street blouse all rank for the keyword and were
#                         stored under the brand (313 of its 577 mercari rows).
#   ?brand_id=23288       the store's own brand facet. It cannot return another
#                         brand, so gating it would only risk dropping real
#                         inventory a seller left unbranded.
#
# The gate still needs the alias list (it is the only evidence a card has), so an
# empty list means "cannot judge" and passes every card -- exactly as
# `matches_brand_aliases()` documents.
def mercari_target_is_keyword(url: str) -> bool:
    """True when `url` is a Mercari **keyword** search, i.e. a padded result set.

    Read from the query string, never from a substring of the whole URL: an empty
    `keyword=` (bookmarks_parser writes `?keyword=&brand_id=…` for a facet) is not a
    keyword, and a `brand_id=` target that happens to carry a keyword prompt is one.
    """
    try:
        query = dict(parse_qsl(urlsplit(url or "").query, keep_blank_values=True))
    except ValueError:
        return False
    return bool((query.get("keyword") or "").strip())


def filter_keyword_cards(
    cards: Sequence[Dict[str, Any]],
    brand_aliases: Optional[Sequence[str]] = None,
) -> Tuple[List[Dict[str, Any]], int]:
    """Drop the cards whose title names no form of the searched brand -> `(kept, dropped)`.

    The same rule as every other store's gate (`matches_brand_aliases()`, shared with
    Rakuten / Kindal / consignment, and the one §T47 tidied), applied to Mercari's
    cards at **extraction** time so a padded card is never even a candidate for
    `upsert_listing()`. An empty alias list gates nothing.

    Pure on purpose: no page, no network, so the suite exercises the production rule.
    """
    aliases = [a for a in (brand_aliases or []) if a]
    if not aliases:
        return list(cards), 0
    kept = [card for card in cards if matches_brand_aliases(card.get("title") or "", aliases)]
    return kept, len(cards) - len(kept)


# Bounded wait for page 1's own search XHR. It normally lands ~4s after
# `domcontentloaded`; when it does not (challenge page, UI rewrite, a build that
# moves the call) the walk falls back to the DOM read and records
# `stop=api_unavailable` instead of silently pretending page 1 is all there is.
API_CAPTURE_TIMEOUT_MS = 12000

# Never copied onto a replay: HTTP/2 pseudo-headers (`:authority`, `:path`, ...)
# are rejected by `fetch()`, and the rest belong to the original connection/body.
_REPLAY_DROP_HEADERS = frozenset({
    "content-length", "host", "connection", "accept-encoding", "origin",
    "referer", "sec-fetch-site", "sec-fetch-mode", "sec-fetch-dest",
    "priority", "accept-language",
})

# Re-posts the site's own search XHR from inside the page, so the browser's
# cookies and the captured `dpop` proof travel with it. Same origin, so no CORS
# preflight, and it runs in the same browser `ensure_page_ok()` watches.
MERCARI_FETCH_SEARCH_JS = r"""
    async ({body, headers}) => {
        const response = await fetch('https://api.mercari.jp/v2/entities:search', {
            method: 'POST',
            headers: headers,
            body: JSON.stringify(body),
            credentials: 'include',
        });
        let payload = null;
        try { payload = await response.json(); } catch (err) { payload = null; }
        return {status: response.status, body: payload};
    }
"""


def _replay_headers(headers: Dict[str, str]) -> Dict[str, str]:
    """Keep only the headers a replay may legally send (see `_REPLAY_DROP_HEADERS`)."""
    return {
        key: value
        for key, value in (headers or {}).items()
        if not key.startswith(":") and key.lower() not in _REPLAY_DROP_HEADERS
    }


class _SearchApiCapture:
    """Capture the search page's own `entities:search` call: body, headers, JSON.

    Page 1's items come straight out of this payload. The DOM only ever mounts a
    window of the 120 cards the API returned (measured 2026-10-28: 15 anchors /
    45 parsed rows), so reading the payload is both deeper and cheaper.
    """

    def __init__(self) -> None:
        self.payload: Optional[Dict[str, Any]] = None
        self.headers: Dict[str, str] = {}
        self.body: Dict[str, Any] = {}
        self.event = asyncio.Event()

    def attach(self, page) -> None:
        page.on(
            "response",
            lambda response: asyncio.ensure_future(self._on_response(response)),
        )

    async def _on_response(self, response) -> None:
        if self.payload is not None:
            return
        try:
            if "entities:search" not in (getattr(response, "url", "") or ""):
                return
            data = await response.json()
        except Exception:
            return
        if not isinstance(data, dict) or "items" not in data:
            return
        request = response.request
        try:
            headers = await request.all_headers()
            body = json.loads(request.post_data or "{}")
        except Exception:
            return
        self.payload = data
        self.headers = _replay_headers(headers)
        self.body = body if isinstance(body, dict) else {}
        self.event.set()

    async def wait(self, timeout_ms: int = API_CAPTURE_TIMEOUT_MS) -> Optional[Dict[str, Any]]:
        """Block, bounded, until page 1's XHR has landed (or give up)."""
        try:
            await asyncio.wait_for(self.event.wait(), timeout=timeout_ms / 1000)
        except asyncio.TimeoutError:
            pass
        return self.payload


async def _fetch_search_page(page, capture: _SearchApiCapture, token: str):
    """Fetch one more batch with `token` -> `(payload, failure_reason)`.

    Success returns the JSON payload; a rejected or failed replay returns
    `(None, STOP_NAV_ERROR)` so the walk stops with a reason an operator can act
    on instead of hiding a 401 behind `no_new_items`.
    """
    body = dict(capture.body or {})
    body["pageToken"] = token
    try:
        result = await page.evaluate(
            MERCARI_FETCH_SEARCH_JS, {"body": body, "headers": capture.headers}
        )
    except Exception as exc:
        print(f"[WARN] Mercari page token {token} fetch failed: {exc}")
        return None, STOP_NAV_ERROR
    status = result.get("status") if isinstance(result, dict) else None
    payload = result.get("body") if isinstance(result, dict) else None
    if status != 200 or not isinstance(payload, dict):
        print(
            f"[WARN] Mercari page token {token} rejected (status={status}); "
            "stopping the walk."
        )
        return None, STOP_NAV_ERROR
    return payload, None


class _MercariWalk:
    """Bridge between `base.paginate()` and Mercari's token pager.

    `paginate()` owns pacing, `ensure_page_ok()`, de-duplication, the page cap and
    the `[PAGE]` telemetry; this object only answers its two questions:

    * `read_page()` -- which items are on the batch that was just loaded;
    * `next_page()` -- advance to the next batch, or say why there is none.

    Page 1 is the page load itself, so its items come from the `entities:search`
    response the page made; every later batch is that same POST replayed with the
    previous `meta.nextPageToken`.
    """

    def __init__(
        self,
        url: str,
        brand_name: str = "",
        exclude_keywords: str = "",
        brand_aliases: Optional[Sequence[str]] = None,
    ) -> None:
        self.url = url
        self.brand_name = brand_name
        self.exclude_keywords = exclude_keywords
        # §T49: a keyword search is padded with other brands, a `brand_id=` facet is
        # not. The gate therefore only runs for a keyword target, and only when the
        # target resolved to an alias list.
        self.gated = mercari_target_is_keyword(url) and bool(brand_aliases)
        self.brand_aliases = [a for a in (brand_aliases or []) if a]
        self.dropped = 0
        self.capture = _SearchApiCapture()
        self.payload: Optional[Dict[str, Any]] = None
        self.api_checked = False
        self.api_ok = False
        self.next_token = ""

    def attach(self, page) -> None:
        """Start listening before the first navigation: page 1's XHR fires then."""
        self.capture.attach(page)

    def gate(self, items: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        """Apply the keyword gate to one page's rows (`no-op` for a facet target)."""
        if not self.gated:
            return items
        kept, dropped = filter_keyword_cards(items, self.brand_aliases)
        self.dropped += dropped
        return kept

    async def read_page(self, page, page_number: int):
        """One batch -> `(kept, examined)` for a gated target, else the kept rows.

        `examined` is what the batch offered *before* the gate, so `paginate()` can
        put `examined=` on the `[PAGE]` line and take the padding decision from the
        kept/rendered ratio (§T13.2). A facet target returns the bare list it always
        returned, so its telemetry is byte-identical to before (§T49).
        """
        if page_number == 1 and not self.api_checked:
            self.api_checked = True
            payload = await self.capture.wait(API_CAPTURE_TIMEOUT_MS)
            if payload is not None:
                self.api_ok = True
                self.payload = payload
                self.next_token = (payload.get("meta") or {}).get("nextPageToken") or ""
        payload = self.payload
        self.payload = None
        if payload is not None:
            rows = _items_from_api(payload, self.brand_name, self.exclude_keywords)
        else:
            if page_number == 1:
                print(
                    f"[WARN] Mercari: no entities:search response for {self.url}; "
                    "falling back to the DOM read (page 1 only)."
                )
            rows = await _read_dom_items(page, self.url, self.brand_name, self.exclude_keywords)
        if not self.gated:
            return rows
        kept = self.gate(rows)
        return kept, len(rows)

    async def next_page(self, page, page_number: int):
        if not self.next_token:
            if self.api_ok:
                # The API answered and said there is nothing after page 1.
                return None
            # The pager exists but we never saw its cursor: say that, instead of
            # reporting end_of_results for a page 1 that may hide 500 items.
            return (None, STOP_API_UNAVAILABLE)
        payload, failure = await _fetch_search_page(page, self.capture, self.next_token)
        if payload is None:
            return (None, failure or STOP_NAV_ERROR)
        self.next_token = (payload.get("meta") or {}).get("nextPageToken") or ""
        self.payload = payload
        return f"{self.url}#page_token={page_number - 1}"


async def scrape_mercari(
    context,
    url: str,
    brand_name: str = "",
    exclude_keywords: str = "",
    brand_aliases: Optional[Sequence[str]] = None,
) -> List[Dict[str, Any]]:
    """
    Extracts listings from jp.mercari.com.

    The cards come from the search page's own `entities:search` XHR, walked with
    its `pageToken` (see `_MercariWalk`); the DOM reader stays as the fallback
    when that response is never seen. The walk runs through `base.paginate()`, so
    pacing, `ensure_page_ok`, cross-page de-duplication, the page cap and the
    `[PAGE]` telemetry are identical to every other platform.

    `brand_aliases` gates a **keyword** target's cards on their title (§T49): a
    `?keyword=` search is padded with other brands, and until this gate existed
    every padded card was stored under the searched brand. A `brand_id=` facet
    target is never gated -- see `mercari_target_is_keyword()`.

    Search-result cards only expose the item title, price and thumbnail; the true
    condition / seller / original price live on each item page. When enabled we
    open a bounded number of item pages to enrich those fields -- a cap per
    target, never scaled by page count.
    """
    if not context:
        return []

    page = await context.new_page()
    items: List[Dict[str, Any]] = []

    # Enforce sort order created_time desc if missing: the token walk is
    # newest-first, which is what a daily sweep of an unchanged corpus wants.
    if "sort=" not in url:
        sep = "&" if "?" in url else "?"
        url = f"{url}{sep}sort=created_time&order=desc"

    # §T80: the URL's own `exclude_keyword` is a first-class filter, not a hint. The user
    # pastes one link per site with that site's exclusions inside it, so a card the link
    # asked Mercari not to return must not be stored even if the store returned it anyway.
    # The brand-level list stays the fallback for platforms/URLs that carry none.
    exclude_keywords = effective_exclude_keywords(url, exclude_keywords)

    walk = _MercariWalk(url, brand_name, exclude_keywords, brand_aliases)

    try:
        # Attach before the first navigation: page 1's XHR fires during the load.
        walk.attach(page)

        # The padding stop (§T13.2) needs a reader that reports `examined`: on a
        # keyword target the gate is what makes `kept` smaller than the cards the
        # page rendered, so pages past the real hits end the walk instead of being
        # bought page by page.
        items, stop = await paginate(
            page,
            "mercari",
            url,
            walk.read_page,
            page_param="",  # Mercari ignores `?page=N` (probed 2026-10-28)
            next_page=walk.next_page,
            grid_selector=DOM_CARD_SELECTOR if walk.gated else None,
            measured_pages=walk.gated,
        )
        if stop == STOP_API_UNAVAILABLE:
            print(f"[WARN] Mercari {url}: pager token unavailable; page 1 only.")
        if walk.dropped:
            # One line per target: this is the evidence that a thin result set is
            # Mercari's own padding, not our reader losing real cards (§T49).
            print(
                f"[MERCARI] {brand_name or url}: kept {len(items)}, dropped "
                f"{walk.dropped} card(s) that name no form of the brand "
                "(keyword search padding; T49)"
            )

        # Item-page enrichment is capped per target, never scaled by page count:
        # 88 targets x 5 is already ~440 extra page loads per sweep.
        if items and MERCARI_FETCH_DETAILS:
            to_enrich = [it for it in items if not (it.get("seller_name") and it.get("posted_at"))]
            for it in to_enrich[:MERCARI_DETAIL_LIMIT]:
                await _enrich_item_detail(context, it)

    except Exception as e:
        print(f"[ERROR] Mercari scraper failed for {url}: {e}")
    finally:
        await page.close()

    return items



# ---------------------------------------------------------------------------
# `entities:search` payload -> item rows
# ---------------------------------------------------------------------------
# Field names differ from the retired `__NEXT_DATA__` payload: price is a string,
# the listed date is `created` (unix seconds), size is `itemSize.name`, and the
# status is `ITEM_STATUS_ON_SALE` / `_SOLD_OUT` / `_TRADING`. Only an item page
# still exposes condition text and the seller's name, so those stay empty here and
# the bounded enrichment fills the first `MERCARI_DETAIL_LIMIT` rows.
JST = timezone(timedelta(hours=9))


def _to_int(value) -> int:
    try:
        return int(str(value).replace(",", "").strip())
    except (TypeError, ValueError):
        return 0


# ---------------------------------------------------------------------------
# The item URL -- ONE rule for both write paths (§T125)
# ---------------------------------------------------------------------------
# Mercari serves two item URL shapes and **both are valid pages**:
#
#     /item/<id>            a private seller's listing
#     /shops/product/<id>   a listing sold by a Mercari SHOP
#
# Measured live 2026-12-08, the difference is not cosmetic: the owner's reported id
# `2JaanLxyxU2EwreyuwMTo8` returns **404** at `/item/...` and **200** at `/shops/product/...`.
# Every shop row written at the `/item/` path is a dead link in the UI.
#
# Before §T125 the two paths disagreed, and that was the bug:
#
#   * the JSON path (`_item_from_api`) hardcoded `/item/<id>` for every row, so every shop
#     item was wrong;
#   * the DOM path (`_read_dom_items`) stored the card's `href` verbatim. It looked right
#     only because the page happened to render the correct shape -- and `DOM_EXTRACT_JS`
#     strips `/shops/product/` for the *id* (`idFrom('/item/') || idFrom('/shops/product/')`),
#     so the id and the URL came from two different rules even there.
#
# Both now call this function, so they cannot drift again. A card that renders
# `/item/<shop-id>` is repaired on the way in, which is what "one rule" has to mean.
#
# The signal, measured -- not guessed. The `entities:search` payload carries an explicit
# per-item type AND an explicit shop object. Captured live 2026-12-08 from
# `?keyword=catalogue brand` (115 items), verbatim:
#
#     {"id": "2JacoqHhB7Y2sUQJtjyJ6m", "itemType": "ITEM_TYPE_BEYOND",
#      "shop": {"id": "TPNJQT6BXAcwCrXC4nTmu9"}, "sellerId": "119903670", ...}
#
#     {"id": "m51360420522", "itemType": "ITEM_TYPE_MERCARI", "shop": null, "shopName": "", ...}
#
# The correlation was total on that capture -- 16/16 `ITEM_TYPE_BEYOND` items carried a
# non-null `shop` and a non-`/^m\d+$/` id; 99/99 `ITEM_TYPE_MERCARI` items had `shop: null`
# and an `m<digits>` id -- and 22/22 of the checked URLs behaved as the rule predicts
# (`/item/` 404 + `/shops/product/` 200 for a shop id, the reverse for a private one). So the
# payload says so outright; the id shape only confirms it.
#
# **`itemType` is deliberately NOT allowed to override the id shape**, even though it is the
# more explicit-looking field. On the measured capture it carries **no independent
# information** (it is 100% redundant with the shape), so the only thing giving it precedence
# could do is add a failure mode: a payload version that defaulted `itemType` to
# `ITEM_TYPE_MERCARI` would send every shop item back to `/item/<shop-id>` -- precisely this
# bug. The `shop` OBJECT is different: it is positive evidence that only a real shop listing
# carries, so it is trusted first. Precedence therefore follows the card's own order --
# explicit shop evidence, then the measured id shape.
#
# **Two things NOT to trust, both measured:**
#
#   * `shopName` is `""` on *every* item of the capture, shop or not. A rule that read it
#     would classify nothing as a shop and would reintroduce this exact bug.
#   * `itemType` itself, for the defaulting reason above.
#
# The id shape (`/^m\d+$/` == private) is therefore the rule, and it is deliberately the same
# rule the read-only repair tool uses: a stored row has no payload left to consult.
MERCARI_ITEM_BASE = "https://jp.mercari.com"
MERCARI_ITEM_PATH = "/item/"
MERCARI_SHOP_PATH = "/shops/product/"
# The private-listing form. Anything else is a shop id -- measured, not assumed: every
# non-matching id in the capture was `ITEM_TYPE_BEYOND`, and the owner's reported id matches
# neither this pattern nor `/item/`.
_PRIVATE_ITEM_ID = re.compile(r"^m\d+$")
# The path markers a rendered href can carry, longest first so `/shops/product/` is found
# before any shorter marker could split it.
_URL_MARKERS = (MERCARI_SHOP_PATH, MERCARI_ITEM_PATH)


def _mercari_item_id(item_id_or_url) -> str:
    """The bare item id in `item_id_or_url`, or `""` when the text is not an item.

    `_read_dom_items()` holds a card whose `id` is the bare id but whose `url` is an href, and
    the repair tool holds a stored URL. Both must reduce to the same bare id before the shape
    rule runs, or the two paths could classify one item differently.

    This only extracts; it never decides. A rendered href's path marker is authoritative
    because that is what the page really linked to.
    """
    text = str(item_id_or_url or "").strip()
    if not text:
        return ""
    if "://" in text:
        for marker in _URL_MARKERS:
            index = text.find(marker)
            if index != -1:
                rest = text[index + len(marker):]
                return rest.split("?")[0].split("#")[0].split("/")[0].strip()
        # Some other page (a search URL, another store): not an item, so no id.
        return ""
    # A bare id that still carries a query/hash/path loses it.
    return text.split("?")[0].split("#")[0].split("/")[0].strip()


def mercari_item_url(item_id_or_url, raw: Optional[Dict[str, Any]] = None) -> str:
    """The one correct URL for a Mercari item -> `/item/<id>` or `/shops/product/<id>`.

    Called by BOTH write paths (§T125):

    * `_item_from_api()` passes the payload item as `raw`, so the explicit
      `itemType`/`shop` pair decides;
    * `_read_dom_items()` passes the card's id and no payload, so the id shape decides.

    `raw` is consulted first, in this order, because it is direct evidence:

    1. `shop` is a non-null object -> a shop listing. This survives a payload that drops
       `itemType`, the field this repo cannot promise forever.
    2. `itemType` is an explicit `ITEM_TYPE_*` value other than `ITEM_TYPE_MERCARI`
       (`ITEM_TYPE_BEYOND`, ...) -> a shop listing.
    3. Otherwise the measured id shape decides: `/^m\\d+$/` is the private form and anything
       else is a shop id.

    **Step 2 is one-way on purpose.** An explicit shop type promotes an item to a shop URL,
    but an explicit `ITEM_TYPE_MERCARI` cannot demote a non-private id back to `/item/`,
    because a payload that defaulted `itemType` to `ITEM_TYPE_MERCARI` would then send every
    shop item back to `/item/<shop-id>` -- precisely this bug. On the measured capture the two
    signals never disagree, so the asymmetry costs nothing and removes one failure mode.

    A `URL` that is not a Mercari item page (a search URL, another store) is returned
    **unchanged**: it is not this function's to rewrite, and silently blanking it would delete
    a link nobody asked about. Only a value that carries no id at all returns `""` -- never a
    guessed URL, because a wrong link is worse than a missing one.

    **`item_key` is NOT derived here and must not be.** It stays `f"mercari:{bare_id}"` on both
    paths: `upsert_listing()` keys on it, so making it depend on the URL shape would orphan
    every stored row and duplicate it on the next sweep.
    """
    text = str(item_id_or_url or "").strip()
    if not text:
        return ""
    item_id = _mercari_item_id(text)
    if not item_id:
        # A URL for something that is not a Mercari item: hand it back untouched.
        return text

    is_shop: Optional[bool] = None
    if isinstance(raw, dict):
        if raw.get("shop"):
            is_shop = True
        else:
            item_type = str(raw.get("itemType") or "").strip().upper()
            if item_type.startswith("ITEM_TYPE_") and item_type != "ITEM_TYPE_MERCARI":
                is_shop = True
    if is_shop is None:
        is_shop = not _PRIVATE_ITEM_ID.match(item_id)

    path = MERCARI_SHOP_PATH if is_shop else MERCARI_ITEM_PATH
    return f"{MERCARI_ITEM_BASE}{path}{item_id}"



def _posted_at_from_epoch(value) -> str:
    """`created` (unix seconds) -> `YYYY/MM/DD` in JST.

    The item-page reader already writes `YYYY/MM/DD` from the Japanese label, so
    both sources share one format for the "Newest found" sort.
    """
    seconds = _to_int(value)
    if seconds <= 0:
        return ""
    try:
        return datetime.fromtimestamp(seconds, tz=JST).strftime("%Y/%m/%d")
    except (OverflowError, OSError, ValueError):
        return ""


def _item_from_api(raw: Dict[str, Any], brand_name: str = "") -> Optional[Dict[str, Any]]:
    """One `entities:search` item -> the row shape every scraper returns."""
    if not isinstance(raw, dict):
        return None
    item_id = raw.get("id") or raw.get("item_id") or ""
    if not item_id:
        return None
    price = _to_int(raw.get("price"))
    if price <= 0:
        # Same rule as the DOM reader: a price-less cell is a banner, not a listing.
        return None

    title = (raw.get("name") or raw.get("title") or "").strip()
    thumbnails = raw.get("thumbnails") or []
    image = thumbnails[0] if isinstance(thumbnails, list) and thumbnails else ""
    if not image and raw.get("image"):
        image = raw.get("image")
    item_size = raw.get("itemSize")
    size = ""
    if isinstance(item_size, dict):
        size = item_size.get("name") or ""
    elif raw.get("size"):
        size = str(raw.get("size"))

    status = raw.get("status") or ""
    return {
        # The dedupe identity: the BARE id, never the URL shape (§T125). A shop item and a
        # private item carrying the same id must produce one key, or the next sweep inserts a
        # second row for it.
        "item_key": f"mercari:{item_id}",
        "platform": "mercari",
        "brand_name": brand_name or "Designer Fashion",
        "title": title,
        "japanese_title": title,
        "price": price,
        "original_price": None,
        # The payload decides the shape -- `itemType`/`shop` first, id shape as fallback.
        "item_url": mercari_item_url(item_id, raw),
        "image_url": prefer_thumbnail(image) if image else "",
        "condition": "",
        "size": size,
        "posted_at": _posted_at_from_epoch(raw.get("created") or raw.get("createdAt")),
        "seller_name": "",
        # Only ON_SALE is still buyable; TRADING / SOLD_OUT are not.
        "is_sold": 0 if status in ("", "ITEM_STATUS_ON_SALE") else 1,
    }


def _items_from_api(payload, brand_name: str = "", exclude_keywords: str = "") -> List[Dict[str, Any]]:
    """Map a whole search payload, dropping excluded titles and price-less cells."""
    out: List[Dict[str, Any]] = []
    for raw in (payload or {}).get("items") or []:
        item = _item_from_api(raw, brand_name)
        if item is None or should_exclude(item["title"], exclude_keywords):
            continue
        out.append(item)
    return out


async def _read_dom_items(page, url: str, brand_name: str, exclude_keywords: str) -> List[Dict[str, Any]]:
    """DOM fallback: the card read every other platform's walk also uses.

    Kept byte-for-byte in behaviour (title/price/thumbnail/sold only) because it
    runs when the search XHR never appears -- a challenge page or a UI rewrite --
    and a shallow page 1 is still better than nothing.

    **The card's `href` is now fed through `mercari_item_url()` rather than stored
    verbatim (§T125).** It used to be stored as-is, and that is what made the two write
    paths disagree: the JSON path built its own URL from the id, so one item could be
    written with two different links depending on which reader saw it. `DOM_EXTRACT_JS`
    still strips `/shops/product/` for the *id*, so a card's id and its href are produced
    by two different rules even here -- going through the one helper is what stops that
    from mattering. A card whose id cannot be extracted carries its whole href as its id,
    and `_mercari_item_id()` returns nothing for it, so the href is kept as the page wrote
    it (a card on some non-item path is not ours to rewrite).
    """
    cards = await _extract_from_dom(page, url)
    out: List[Dict[str, Any]] = []
    for card in cards:
        if should_exclude(card["title"], exclude_keywords):
            continue
        out.append({
            "item_key": f"mercari:{card['id']}",
            "platform": "mercari",
            "brand_name": brand_name or "Designer Fashion",
            "title": card["title"],
            "japanese_title": card.get("title", ""),
            "price": card["price"],
            "original_price": card.get("original_price"),
            "item_url": mercari_item_url(card.get("url") or card["id"]) or card["url"],
            "image_url": card["image"],
            "condition": card.get("condition", ""),
            "size": card.get("size", ""),
            "posted_at": card.get("posted_at", ""),
            "seller_name": card.get("seller_name", ""),
            "is_sold": card["is_sold"],
        })
    return out


# Search-result card grid. Client-rendered, hence the explicit wait in
# `_extract_from_dom`.
DOM_CARD_SELECTOR = '[data-testid="item-cell"]'
DOM_WAIT_MS = 15000

# Thumbnail settle budget. Mercari mounts the card (title + price) before its
# `<img>` gets a real `src`; reading before then stores a readable listing with
# an empty image_url (measured 2026-10: 826/7171 mercari rows, every one of them
# with a title and a price). We therefore wait -- bounded -- until most cards
# have a real URL, and give the stragglers one extra read.
IMAGES_SETTLE_MS = 6000
IMAGES_SETTLE_RATIO = 0.9
IMAGE_RETRY_WAIT_MS = 1500

# Polled by `_settle_thumbnails`. Returns true once `minRatio` of the linked
# cards carry a non-placeholder image source, so a grid that genuinely has
# imageless cells cannot stall the scan.
THUMBNAILS_READY_JS = r"""
    (minRatio) => {
        const cards = document.querySelectorAll('[data-testid="item-cell"], [data-testid="search-item"]');
        let linked = 0;
        let ready = 0;
        for (const el of cards) {
            if (!el.querySelector('a')) continue;
            linked += 1;
            const img = el.querySelector('img');
            if (!img) continue;
            const src = img.currentSrc ||
                        img.getAttribute('src') ||
                        img.getAttribute('data-src') ||
                        img.getAttribute('data-lazy-src') ||
                        '';
            if (!src) continue;
            if (src.startsWith('data:') || src.startsWith('blob:')) continue;
            ready += 1;
        }
        if (!linked) return true;
        return ready / linked >= minRatio;
    }
"""

# JS that reads the search-result cards. Kept at module level so the tests run
# the *exact* same code against a saved HTML fixture.
DOM_EXTRACT_JS = r"""
    () => {
        const results = [];
        const seen = new Set();
        const cards = document.querySelectorAll('[data-testid="item-cell"], [data-testid="search-item"]');
        const toNums = (text) => ((text || '').replace(/,/g, '').match(/[0-9]+/g) || [])
            .map(n => parseInt(n, 10)).filter(n => n > 0);

        // Price-shaped numbers only: "\u00a51,000" or "1,000\u5186". An unmarked digit
        // run is a title/size ("20ss", "\u30b5\u30a4\u30ba2", "19-0064-3") and must never
        // be read as a price.
        const priceLikeNums = (text) => {
            const t = (text || '').replace(/,/g, '');
            const out = [];
            let m;
            const re = /(?:\u00a5|\uffe5)\s*([0-9]+)|([0-9]+)\s*\u5186/g;
            while ((m = re.exec(t)) !== null) out.push(parseInt(m[1] || m[2], 10));
            return out.filter(n => n > 0);
        };

        for (const el of cards) {
            // Mercari labels the card parts themselves, so prefer those testids and
            // fall back to generic markup for alternate layouts.
            const linkEl = el.querySelector('[data-testid="thumbnail-link"]') ||
                           el.querySelector('a') ||
                           (el.closest ? el.closest('a') : null);
            if (!linkEl) continue;
            let href = linkEl.href || linkEl.getAttribute('href') || '';
            if (!href) continue;
            if (href.charAt(0) === '/') href = 'https://jp.mercari.com' + href;

            const idFrom = (marker) => {
                const i = href.indexOf(marker);
                if (i === -1) return '';
                return href.slice(i + marker.length).split('?')[0].split('#')[0].split('/')[0];
            };
            const id = idFrom('/item/') || idFrom('/shops/product/') || href;

            // Hydration re-renders the same card; keep the first copy only.
            if (seen.has(id)) continue;

            // Thumbnails are lazy: when a card is read early the <img> may carry a
            // `data:` placeholder, may only hold the real URL in `data-src`/srcset,
            // or may not be mounted at all. Harvesting every candidate and keeping
            // the first real http(s) one is what stops a readable card (title +
            // price) from being stored with an empty image_url.
            const imgEl = el.querySelector('img');
            const PLACEHOLDER = /(?:^data:|^blob:|no[-_]?image|noimage|placeholder|dummy|spacer\.(?:gif|png)|1x1\.(?:gif|png))/i;
            const biggestFromSet = (srcset) => {
                if (!srcset) return '';
                const parts = String(srcset).split(',')
                    .map(s => s.trim().split(/\s+/)[0])
                    .filter(Boolean);
                return parts.length ? parts[parts.length - 1] : '';
            };
            const candidates = [];
            if (imgEl) {
                candidates.push(imgEl.currentSrc);
                candidates.push(imgEl.getAttribute('src'));
                candidates.push(imgEl.getAttribute('data-src'));
                candidates.push(imgEl.getAttribute('data-lazy-src'));
                candidates.push(imgEl.getAttribute('data-original'));
                candidates.push(biggestFromSet(imgEl.getAttribute('srcset')));
                candidates.push(biggestFromSet(imgEl.getAttribute('data-srcset')));
                // `<picture><source srcset>` never shows up in img.currentSrc when
                // the browser cannot use the source type.
                const picture = imgEl.closest ? imgEl.closest('picture') : null;
                if (picture) {
                    for (const source of picture.querySelectorAll('source')) {
                        candidates.push(biggestFromSet(source.getAttribute('srcset') || source.getAttribute('data-srcset')));
                    }
                }
            }
            let img = '';
            for (const candidate of candidates) {
                if (!candidate) continue;
                const url = String(candidate).trim();
                if (!/^https?:\/\//i.test(url)) continue;
                if (PLACEHOLDER.test(url)) continue;
                img = url;
                break;
            }

            const nameEl = el.querySelector('[data-testid="thumbnail-item-name"]');
            const title = (nameEl && nameEl.textContent.trim()) ||
                          (imgEl && imgEl.alt) ||
                          (el.textContent || '').trim();

            // Price: prefer the dedicated price element. Reading the whole card and
            // taking its *last* number (the previous behaviour) picked up digits
            // from the title itself, e.g. "... \u30b5\u30a4\u30ba9\u53f7".
            const priceEl = el.querySelector('[data-testid="item-tile-price"]');
            let price = 0;
            let original_price = null;
            if (priceEl) {
                const priceNums = toNums(priceEl.textContent);
                price = priceNums.length ? priceNums[0] : 0;
                if (priceNums.length > 1) original_price = Math.max(...priceNums.slice(1));
            } else {
                // Layout drift: only price-shaped text counts, and never the title.
                // Mining the whole card for digits turned "\u30b5\u30a4\u30ba2" into \u00a52
                // and "19-0064-3" into \u00a53.
                const clone = el.cloneNode(true);
                clone.querySelectorAll('[data-testid="thumbnail-item-name"], img')
                     .forEach(node => node.remove());
                const nums = priceLikeNums(clone.textContent);
                price = nums.length ? nums[0] : 0;
                if (nums.length > 1) original_price = Math.max(...nums.slice(1));
            }
            // No price at all means a banner/skeleton cell, not a listing.
            if (!price) continue;

            const text = el.textContent || '';
            const isSold = text.includes('SOLD') || text.includes('\u58f2\u308a\u5207\u308c') || el.innerHTML.includes('sold');

            seen.add(id);
            results.push({
                id: id,
                title: title,
                price: price,
                original_price: original_price,
                url: href,
                image: img,
                is_sold: isSold ? 1 : 0
            });
        }
        return results;
    }
"""


async def _settle_thumbnails(page) -> None:
    """Bounded wait until most cards carry a real thumbnail URL.

    Never raises and never blocks longer than `IMAGES_SETTLE_MS`: a grid with
    genuinely imageless cells (sold banner, campaign tile) must not stall a scan.
    """
    try:
        await page.wait_for_function(
            THUMBNAILS_READY_JS,
            arg=IMAGES_SETTLE_RATIO,
            timeout=IMAGES_SETTLE_MS,
            polling=250,
        )
    except Exception:
        pass


async def _extract_from_dom(page, url: str = "") -> List[Dict[str, Any]]:
    """Extract base fields (id, title, price, image, sold) from search-result cards.

    The grid is client-rendered: cards only exist ~2s after `domcontentloaded`, so
    wait for the first one (reading immediately yielded a handful of cards, or
    none). Cards are deduped by item id because hydration re-renders them, and
    price-less cells are dropped -- those are banners/skeletons, not listings.

    Thumbnails land *after* the card, so the read is split: settle, extract, then
    one bounded re-read that only fills the images still missing. Without that,
    a card whose <img> had not mounted yet persisted an empty `image_url`.
    """
    try:
        await page.wait_for_selector(DOM_CARD_SELECTOR, timeout=DOM_WAIT_MS)
    except Exception:
        # Sold-out or empty result pages legitimately render no cards.
        pass

    try:
        for _ in range(6):
            await page.mouse.wheel(0, 3000)
            await asyncio.sleep(0.4)
    except Exception:
        pass

    await _settle_thumbnails(page)
    items = await page.evaluate(DOM_EXTRACT_JS)

    missing = [it for it in items if not it.get("image")]
    if missing:
        await asyncio.sleep(IMAGE_RETRY_WAIT_MS / 1000)
        try:
            retry = await page.evaluate(DOM_EXTRACT_JS)
        except Exception:
            retry = []
        by_id = {it.get("id"): it for it in retry}
        for it in missing:
            fresh = by_id.get(it.get("id")) or {}
            if fresh.get("image"):
                it["image"] = fresh["image"]

    still_missing = sum(1 for it in items if not it.get("image"))
    if still_missing:
        print(
            f"[WARN] Mercari: {still_missing}/{len(items)} cards had no thumbnail"
            + (f" ({url})" if url else "")
        )

    return items


# The container that holds the item-page detail rows. Reading the DOM before it
# exists is what made enrichment return an empty object every single time.
ITEM_DETAIL_SELECTOR = "[data-testid=item-detail-container]"

# Upper bound on waiting for that container (sold/removed items never render it).
DETAIL_WAIT_MS = 15000

# JavaScript evaluated on a live Mercari item page to read its detail rows.
#
# It lives at module level so `tests/test_mercari_detail.py` can run the *exact*
# same JS against a saved HTML fixture -- selector drift is the bug this guards
# against (the previous version looked for `dt`/`th` rows under
# `[data-testid="item-data"]`, which no longer exists on the live page, so
# enrichment silently returned nothing).
#
# NOTE: this must stay a *raw* Python string. The \uXXXX escapes are meant for
# JavaScript (its string and regex literals both accept them), and `\n` has to
# stay two characters so JS can read it as a newline.
ITEM_DETAIL_JS = r"""
    () => {
        const out = {"posted_at": "", "seller_name": "", "condition": "", "size": "", "title": "", "category": "", "image": ""};
        out.title = (document.querySelector('h1') || {textContent: ''}).textContent.trim();

        // The item photo, read the same way the card reader would have: og:image
        // is stable and server-rendered, while the gallery <img> is lazy-mounted.
        // This is the fallback for a card whose thumbnail was still loading.
        const og = document.querySelector('meta[property="og:image"]');
        if (og) out.image = (og.getAttribute('content') || '').trim();
        if (!out.image) {
            const photo = document.querySelector('[data-testid="item-photo-1"] img, [data-testid="item-gallery"] img');
            if (photo) out.image = photo.currentSrc || photo.getAttribute('src') || '';
        }
        if (!/^https?:\/\//i.test(out.image)) out.image = '';

        // The value of a detail row lives in the subtree of the testid element
        // (or in its parent row when the testid sits on an inner label span).
        // A node can also sit directly under a wide container (the category
        // breadcrumb does): only trust the parent when it looks like a value
        // cell rather than a whole section.
        const rowText = (testid) => {
            const el = document.querySelector('[data-testid="' + testid + '"]');
            if (!el) return "";
            const own = (el.innerText || el.textContent || "").trim();
            const parent = el.parentElement;
            const parentText = parent ? (parent.innerText || "").trim() : "";
            if (parentText && parentText.length <= own.length * 3 + 40) return parentText;
            return own;
        };
        const lines = (s) => (s || '').split('\n').map(x => x.trim()).filter(Boolean);
        const firstLine = (s) => lines(s)[0] || '';

        // "\u5546\u54c1\u306e\u72b6\u614b" renders the grade plus a longer explanation
        // ("\u672a\u4f7f\u7528\u306b\u8fd1\u3044 / \u6570\u56de\u4f7f\u7528\u3057..."); keep the grade only.
        out.condition = firstLine(rowText('\u5546\u54c1\u306e\u72b6\u614b'));
        out.size = firstLine(rowText('\u30b5\u30a4\u30ba'));

        // Category is a breadcrumb; the most specific entry comes last.
        const crumbs = lines(rowText('item-detail-category'));
        if (crumbs.length) out.category = crumbs[crumbs.length - 1];

        // Seller block reads "<name>\n\n<ratings>\n\u672c\u4eba\u78ba\u8a8d\u6e08".
        out.seller_name = firstLine(rowText('seller-link'));

        // Listed date has no dedicated testid; best-effort from page text.
        const m = (document.body.innerText || '').match(
            /(?:\u51fa\u54c1\u65e5|\u63b2\u8f09\u65e5)\s*[:\uff1a]?\s*([0-9]{4}\/[0-9]{1,2}\/[0-9]{1,2}[^\n]*)/);
        if (m) out.posted_at = m[1].trim();
        return out;
    }
"""



def prefer_thumbnail(image_url: str) -> str:
    """Rewrite a Mercari full-size photo into its grid thumbnail.

    `og:image` on an item page points at `/item/detail/orig/photos/<name>`
    (~47 KB); the grid uses `/thumb/item/webp/<name>` (~4 KB, verified 200 on
    2026-10-22). Any other host or path shape is returned untouched.
    """
    prefix = "https://static.mercdn.net/item/detail/orig/photos/"
    if image_url.startswith(prefix):
        return "https://static.mercdn.net/thumb/item/webp/" + image_url[len(prefix):]
    return image_url


async def _enrich_item_detail(context, item: Dict[str, Any]) -> None:
    """Open one item page and read the true condition, size, seller, listed date,
    original price and category. Failures are non-fatal: the base card fields stay."""
    item_url = item.get("item_url")
    if not item_url or not item_url.startswith("http"):
        return

    page = await context.new_page()
    try:
        await page.goto(item_url, wait_until="domcontentloaded", timeout=40000)
        await polite_sleep(1.0, 2.0)
        if await ensure_page_ok(page, "mercari", item_url) != OK:
            return

        # The detail block is client-rendered and lands anywhere between ~0.3s and
        # ~2s *after* `domcontentloaded`, so reading straight after the sleep above
        # produced a fully empty result every time (measured: 0/6 fields before the
        # wait, 5/6 after). Wait for the container explicitly rather than guessing
        # a longer fixed sleep.
        try:
            await page.wait_for_selector(ITEM_DETAIL_SELECTOR, timeout=DETAIL_WAIT_MS)
        except Exception:
            # Sold/removed item, or the layout changed: keep the card-level fields.
            pass

        detail = await page.evaluate(ITEM_DETAIL_JS)

        if detail:
            if detail.get("title"):
                item["title"] = detail["title"]
                item["japanese_title"] = detail["title"]
            if detail.get("posted_at"):
                item["posted_at"] = detail["posted_at"]
            if detail.get("seller_name"):
                item["seller_name"] = detail["seller_name"]
            if detail.get("condition"):
                item["condition"] = detail["condition"]
            if detail.get("size"):
                item["size"] = detail["size"]
            if detail.get("category"):
                item["category"] = detail["category"]
            # Never let a detail page overwrite a good card URL: only fill a gap.
            if detail.get("image") and not item.get("image_url"):
                item["image_url"] = prefer_thumbnail(detail["image"])

    except Exception as e:
        print(f"[WARN] Mercari detail enrichment skipped for {item_url}: {e}")
    finally:
        await page.close()


def should_exclude(title: str, exclude_keywords_str: str) -> bool:
    if not exclude_keywords_str or not title:
        return False
    title_lower = title.lower()
    # Support comma-separated exclude tokens
    excludes = [k.strip().lower() for k in exclude_keywords_str.replace("\uff0c", ",").split(",") if k.strip()]
    for ex in excludes:
        if ex.startswith("-"):
            ex = ex[1:]
        if ex and ex in title_lower:
            return True
    return False


# --- Exclusions that live in the URL itself (TASKS.md §T80) ------------------
# The user's model is *"the exclusions needed all in that 1 url per site"*, and Mercari is
# the one platform in this repo that expresses an exclusion in a search URL:
# `?exclude_keyword=<csv>`. This repo already builds such a URL for a catalogue row
# (`bookmarks_parser.py`'s seed list: `exclude_keyword=裸石, ラフシモンズ, …`), so the
# parameter is real and not a guess.
#
# Mercari applies it **server-side**, which means the filtered cards never reach us. That
# is not a reason to skip the check, and the reason is the one this card is about: a pasted
# URL is now the primary input, and a user who pastes `?exclude_keyword=リング` expects the
# ring listings to be gone. Relying only on the store's server means the guarantee is
# untestable offline and silently lost if the store drops the parameter. So the URL's own
# value is merged into the filter this scraper already applies (`should_exclude()`), which
# makes the exclusion provable with a fake page and idempotent in production: a card the
# server already dropped is never seen, and a card it did not drop is now dropped anyway.
#
# **Which platforms honour URL-level exclusions, measured from the scrapers:**
#
#   mercari      YES -- `?exclude_keyword=` is the store's own filter (this function).
#   rakuten      in the URL's own syntax only (`/mall/<term>%20-word/`), passed through
#                verbatim; there is no brand-level filter to fall back on.
#   kindal       no query exclusion the scraper acts on; `matches_brand_aliases()` is the
#   trefac       only relevance gate.
#   vector_park  same as kindal.
#   bazzstore    same (its Searchanise feed takes `q=` only).
#   2ndstreet    same (parked).
#   ragtag       same (parked).
#
# So for every platform except Mercari, an exclusion has to be expressed in the store's
# own URL grammar, and the brand-level `exclude_keywords` field does **nothing** outside
# Mercari (`worker.py` passes it to `scrape_mercari()` only). That asymmetry is stated here
# rather than left for a user to discover.
EXCLUDE_QUERY_PARAM = "exclude_keyword"


def url_exclude_keywords(url: str) -> str:
    """The `exclude_keyword` value a Mercari search URL carries, or `""`.

    Read with `parse_qsl`, never by substring, for the reason `mercari_target_is_keyword()`
    gives: a target could legitimately contain that text in another parameter.
    """
    try:
        query = parse_qsl(urlsplit(url or "").query, keep_blank_values=True)
    except ValueError:
        return ""
    for key, value in query:
        if key == EXCLUDE_QUERY_PARAM and (value or "").strip():
            return value.strip()
    return ""


def effective_exclude_keywords(url: str, brand_excludes: str = "") -> str:
    """The brand row's exclude list plus the URL's, de-duplicated, in that order.

    Returning ONE comma-separated string (the shape `should_exclude()` parses) rather than
    a list keeps the two sources interchangeable: the brand-level field is the fallback the
    card names, and a URL's own value is the primary one, and a caller never has to know
    which produced a token.
    """
    seen: list[str] = []
    for source in (brand_excludes or "", url_exclude_keywords(url)):
        for token in str(source).replace("\uff0c", ",").split(","):
            cleaned = token.strip()
            if cleaned and cleaned not in seen:
                seen.append(cleaned)
    return ", ".join(seen)
