"""The product link is **visible** in every notification (TASKS.md §T71).

The user report (2026-11-17): *"the notifications in discord don't have link, so i can't go
to the listing directly."* The link was never missing from the payload — `discord_embed()`
has always set `"url": url` and `listings.item_url` is populated for every stored row. What
was missing is a **hyperlink**: Discord only turns an embed's *title* into a clickable link,
so the clickable text used to read `Brand — RAKUTEN` and nothing in the message looked
like a way to reach the product.

These assertions are about the rendered payload, not about HTTP, so they need no stub server.
They are **failing-first**: on the parent commit the title is `brand — platform`, so
`test_a_discord_embed_carries_a_visible_link` fails on both of its clauses.

Run from the repo root: `uv run pytest python_app/tests -q`
"""
from alerts import notifier

URL = "https://item.rakuten.co.jp/stylife/th1991/"
BRAND = "Beautiful People"
ITEM_TITLE = "Beautiful People TH1991 Rider's Jacket — Black"


def discord_embed(**overrides):
    """One embed through the *real* builder, with only the interesting field overridden."""
    fields = dict(
        brand=BRAND,
        title=ITEM_TITLE,
        price_str="¥24,000",
        platform="RAKUTEN",
        url=URL,
        image_url="https://cdn.example.com/th1991.jpg",
        is_price_drop=False,
    )
    fields.update(overrides)
    return notifier.discord_embed(**fields)


def batch_alert(index: int) -> dict:
    """The shape `DiscordBatcher` hands `discord_batch_payload()` — one dict per alert."""
    return {
        "brand_name": BRAND,
        "title": f"{ITEM_TITLE} #{index}",
        "price_str": "¥24,000",
        "platform": "rakuten",
        "item_url": f"https://item.rakuten.co.jp/stylife/th1991-{index}/",
        "image_url": f"https://cdn.example.com/{index}.jpg",
        "is_price_drop": False,
    }


# ---------------------------------------------------------------------------
# (a) A single embed: the url is there AND the clickable text is the product
# ---------------------------------------------------------------------------


def test_a_discord_embed_carries_a_visible_link():
    """Discord hyperlinks the embed **title**, so the title has to be the product.

    Both clauses matter and the assertion names both: a non-empty `url` alone was already
    true before this card (`"url": url`, §T12) and is exactly why the defect went unnoticed —
    a payload check for `url` passes on a message a user describes as having "no link".
    """
    embed = discord_embed()

    assert embed["url"] == URL
    # The clickable text is the item, not the shelf it sits on.
    assert embed["title"] == ITEM_TITLE
    assert embed["title"] != f"{BRAND} — RAKUTEN", "the clickable text was 'brand — platform'"
    assert BRAND in embed["title"] and "RAKUTEN" not in embed["title"]
    # …and there is a second, explicit link in the body for anyone who does not read the
    # title as a hyperlink.
    assert f"[View listing on RAKUTEN]({URL})" in embed["description"]
    # The price and the idempotent field names are untouched: §T36/§T42's existing
    # assertions read `description` and `image.url`, and this card must not change them.
    assert "**Price:** ¥24,000" in embed["description"]
    assert embed["image"]["url"] == "https://cdn.example.com/th1991.jpg"
    assert embed["footer"]["text"] == "Japanese Designer Fashion Tracker"


def test_a_price_drop_embed_is_linked_the_same_way():
    """The other render path through the same builder — colour and price differ, the link does not."""
    embed = discord_embed(is_price_drop=True, price_str="~~¥30,000~~ ➔ **¥24,000** (Saved ¥6,000)")

    assert embed["url"] == URL
    assert embed["title"] == ITEM_TITLE
    assert f"[View listing on RAKUTEN]({URL})" in embed["description"]
    assert embed["color"] == 0xE02424


def test_a_row_with_no_url_is_never_rendered_as_a_dead_link():
    """§T71 says the stored rows all have a URL; a *future* source might not.

    An empty `url` used to travel as `"url": ""`, and Discord renders an empty embed title
    as a hyperlink to the current page. So the key is omitted and the body says so instead.
    """
    embed = discord_embed(url="")

    assert "url" not in embed
    assert "[View listing" not in embed["description"]
    assert embed["title"] == ITEM_TITLE


# ---------------------------------------------------------------------------
# (b) The §T36 batched sender: EVERY embed carries its OWN link, ten at a time
# ---------------------------------------------------------------------------


def test_every_embed_in_a_batch_carries_its_own_link():
    """The property most likely to regress when a payload-level field is added.

    Ten alerts go out as **one** POST (§T36). A link hoisted to `body["url"]` — or a link
    copied from the first alert — would leave nine embeds unclickable and still pass any
    test that only looked at the body.
    """
    bodies = notifier.discord_batch_payload([batch_alert(i) for i in range(10)], per_post=10)

    assert len(bodies) == 1, "10 alerts must stay one POST"
    embeds = bodies[0]["embeds"]
    assert len(embeds) == 10
    assert "url" not in bodies[0], "the link belongs to an embed, never to the body"

    expected = [f"https://item.rakuten.co.jp/stylife/th1991-{i}/" for i in range(10)]
    assert [embed["url"] for embed in embeds] == expected
    # Distinct: the list comparison above cannot catch a payload that repeated one URL for
    # all ten, because `expected` is built independently of what the sender produced.
    assert len({embed["url"] for embed in embeds}) == 10
    # And the clickable text is that embed's own item, not the first one's.
    assert [embed["title"] for embed in embeds] == [f"{ITEM_TITLE} #{i}" for i in range(10)]
    for embed, url in zip(embeds, expected):
        assert f"[View listing on RAKUTEN]({url})" in embed["description"]


def test_a_batch_spanning_several_posts_links_every_embed():
    """25 alerts = 10 + 10 + 5 (§T36's acceptance number); 25 links, no gaps at the seams."""
    bodies = notifier.discord_batch_payload([batch_alert(i) for i in range(25)], per_post=10)

    assert [len(body["embeds"]) for body in bodies] == [10, 10, 5]
    assert "url" not in bodies[0] and "url" not in bodies[1] and "url" not in bodies[2]
    urls = [embed["url"] for body in bodies for embed in body["embeds"]]
    assert urls == [f"https://item.rakuten.co.jp/stylife/th1991-{i}/" for i in range(25)]
    descriptions = [embed["description"] for body in bodies for embed in body["embeds"]]
    assert all("[View listing on RAKUTEN](" in text for text in descriptions)


# ---------------------------------------------------------------------------
# (c) The other channels were checked, not changed (§T71 acceptance f)
# ---------------------------------------------------------------------------


def test_ntfy_already_makes_the_notification_itself_a_link():
    """ntfy renders no hyperlinks in the body, so the transport sends a `Click:` header.

    That header makes the whole notification tappable and opens the listing; the raw URL is
    also in the body text. Both were already there (§T12) and are asserted here so a future
    edit cannot remove them silently. No stub HTTP is needed: `_post` is replaced with a
    recorder, which is the same seam `test_notifier_transports.py` uses.
    """
    seen = {}
    original = notifier._post

    def fake_post(url, data, headers, channel, target_source):
        seen["url"] = url
        seen["data"] = data
        seen["headers"] = headers
        return notifier.SendResult(ok=True, channel="ntfy", status=200, latency_ms=1)

    notifier._post = fake_post
    try:
        notifier.send_ntfy_alert(BRAND, ITEM_TITLE, "¥24,000", "RAKUTEN", URL, target="topic-under-test")
    finally:
        notifier._post = original

    assert seen["url"] == "https://ntfy.sh/topic-under-test"
    assert seen["headers"]["Click"] == URL
    assert URL.encode("utf-8") in seen["data"]


def test_telegram_already_ends_with_a_markdown_link():
    """Telegram's Markdown body has carried `[View Listing](url)` since §T12 — unchanged."""
    import json

    seen = {}
    original = notifier._post

    def fake_post(url, data, headers, channel, target_source):
        seen["url"] = url
        seen["payload"] = json.loads(data.decode("utf-8"))
        return notifier.SendResult(ok=True, channel="telegram", status=200, latency_ms=1)

    notifier._post = fake_post
    try:
        notifier.send_telegram_alert(
            BRAND, ITEM_TITLE, "¥24,000", "RAKUTEN", URL,
            target="123:fake-token", chat_id="-100999",
        )
    finally:
        notifier._post = original

    assert seen["url"].endswith("/bot123:fake-token/sendMessage")
    assert f"[View Listing]({URL})" in seen["payload"]["text"]
    assert seen["payload"]["parse_mode"] == "Markdown"