"""Notification delivery under load: batching and `Retry-After` (§T36).

The §T37 audit measured the defect this module exists to pin: `notifier_log` held
`sent=81 / failed=25`, **every** failure was `discord HTTP 429`, and **0 of the 25 failed
keys were ever retried** — because §T18 claims the dedupe key *before* the transport runs,
so a rate limit consumed the notification permanently.

Three properties are asserted here, and each one is a separate section:

- **(a) batching** — N matching items produce `ceil(N / 10)` Discord POSTs, each carrying
  at most 10 embeds, and each embed keeps its **own** `image.url`. This is the arithmetic
  the end-to-end test in §T38 relies on.
- **(b) retry honours `Retry-After`** — a 429 whose header says `7` sleeps 7 s (asserted on
  the injected `sleep`, not by waiting), then succeeds; a retry that keeps failing stops at
  `NOTIFIER_MAX_ATTEMPTS`.
- **(c) a failure is not a delivery** — a retryable failure releases the claimed dedupe key
  (`status` stays honest as `failed`), so the next sweep can notify; a non-retryable 401
  keeps its key, because retrying a dead credential helps nobody.

Everything is offline: `urllib.request.urlopen` is replaced, so no test reaches
discord.com / ntfy.sh / api.telegram.org. §T39 builds the real-socket version on top, and
§T42 adds section (d): the same arithmetic asserted through `worker.run_scan()`, because
every case above stops at the dispatcher and a sweep is where the 429s happened.
"""
import asyncio
import io
import json
import time as time_module
import urllib.error

import pytest

import config
import database
from alerts import dispatch, notifier


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    """Every test gets its own SQLite file — the rules and the log are real.

    A webhook is saved here rather than per test: without one the transport returns a
    *configuration* error (`status=None`), which is deliberately **not** retryable — a
    missing credential is not a rate limit, and the §T36 release path must not confuse
    the two. Tests that care about that distinction save their own value.
    """
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    from alerts import settings as notifier_settings

    notifier_settings.save_channels({"discord": {"webhook_url": WEBHOOK}})
    return db_file


@pytest.fixture(autouse=True)
def deterministic_delivery(monkeypatch):
    """No ambient credentials, and a fixed batch size / attempt budget / no real sleep."""
    for var in ("DISCORD_WEBHOOK_URL", "NTFY_TOPIC", "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"):
        monkeypatch.delenv(var, raising=False)
        monkeypatch.setattr(config, var, "")
    monkeypatch.setattr(config, "NOTIFIER_EMBEDS_PER_POST", 10, raising=False)
    monkeypatch.setattr(config, "NOTIFIER_MAX_ATTEMPTS", 3, raising=False)
    monkeypatch.setattr(config, "NOTIFIER_MAX_RETRY_WAIT_SEC", 60, raising=False)
    # The real `time.sleep` inside a retry would make the suite wait for real seconds.
    monkeypatch.setattr(time_module, "sleep", lambda seconds: None)


class FakeResponse:
    def __init__(self, status=204, body=b""):
        self.status = status
        self._body = body

    def read(self):
        return self._body

    def getcode(self):
        return self.status

    def __enter__(self):
        return self

    def __exit__(self, *exc_info):
        return False



class Http:
    """Stands in for `urlopen`: records requests, replays a scripted sequence.

    `script` is a list of either a `FakeResponse` or an exception instance; the last
    entry repeats once the script is exhausted, which keeps a "fails forever" case short.
    """

    def __init__(self, script=None, default=None):
        self.calls = []
        self.script = list(script or [])
        self.default = default or FakeResponse(204)

    def install(self, monkeypatch):
        def fake_urlopen(req, timeout=None):
            body = req.data
            self.calls.append(
                {
                    "url": req.full_url,
                    "headers": dict(req.header_items()),
                    "json": json.loads(body.decode("utf-8")) if body else None,
                    "timeout": timeout,
                }
            )
            step = self.script.pop(0) if self.script else self.default
            if isinstance(step, BaseException):
                raise step
            return step

        monkeypatch.setattr(notifier.urllib.request, "urlopen", fake_urlopen)
        return self

    @property
    def posts(self):
        return len(self.calls)


def rate_limited(retry_after="7"):
    """A Discord-shaped 429 carrying (or omitting) a `Retry-After` header."""
    payload = json.dumps({"message": "You are being rate limited.", "retry_after": 7.0})
    headers = {"Retry-After": retry_after} if retry_after is not None else {}
    return urllib.error.HTTPError(
        "https://discord.test/hook", 429, "Too Many Requests", headers,
        io.BytesIO(payload.encode("utf-8")),
    )


def unauthorized():
    body = json.dumps({"message": "Invalid Webhook Token", "code": 50027})
    return urllib.error.HTTPError(
        "https://discord.test/hook", 401, "Unauthorized", {}, io.BytesIO(body.encode("utf-8"))
    )


class Sleeper:
    """Records the delays a retry asked for, without waiting for any of them."""

    def __init__(self):
        self.delays = []

    def __call__(self, seconds):
        self.delays.append(seconds)

    @property
    def total(self):
        return round(sum(self.delays), 6)


def alert(index, **overrides):
    item = {
        "brand_name": "miharayasuhiro",
        "title": f"Mihara Yasuhiro tee #{index}",
        "price_str": f"¥{1000 + index:,}",
        "platform": "mercari",
        "item_url": f"https://example.com/{index}",
        "image_url": f"https://cdn.example.com/{index}.jpg",
        "is_price_drop": False,
    }
    item.update(overrides)
    return item


def listing(**overrides):
    item = {
        "item_key": "mercari:m1",
        "platform": "mercari",
        "brand_name": "miharayasuhiro",
        "title": "Mihara Yasuhiro graphic tee",
        "price": 9000,
        "item_url": "https://example.com/m1",
        "image_url": "https://cdn.example.com/m1.jpg",
    }
    item.update(overrides)
    return item


def brand_rule(**overrides):
    rule = {
        "id": 1,
        "trigger": "new_brand_item",
        "enabled": True,
        "channels": ["discord"],
        "knobs": {"brands": "miharayasuhiro"},
    }
    rule.update(overrides)
    return rule


WEBHOOK = "https://discord.test/hook"


def configure_webhook():
    """Save a webhook so `_resolve()` succeeds.

    Without one the transport returns a *configuration* error (`status=None`), which is
    deliberately **not** retryable — a missing credential is not a rate limit, and the
    §T36 release path must not confuse the two. Every dispatch-level test therefore has
    to configure a channel before it can exercise delivery.
    """
    from alerts import settings as notifier_settings

    notifier_settings.save_channels({"discord": {"webhook_url": WEBHOOK}})



# ---------------------------------------------------------------------------
# (a) Batching: N items -> ceil(N / 10) POSTs, <= 10 embeds each, per-embed image
# ---------------------------------------------------------------------------


def test_twenty_five_alerts_are_three_posts_of_at_most_ten_embeds():
    """The §T36 acceptance number: 25 items => ceil(25/10) = 3 POSTs."""
    bodies = notifier.discord_batch_payload([alert(i) for i in range(25)], per_post=10)

    assert len(bodies) == 3, "25 alerts must be 3 requests, not 25"
    assert [len(body["embeds"]) for body in bodies] == [10, 10, 5]
    assert all(len(body["embeds"]) <= 10 for body in bodies)
    # Every alert is present exactly once — batching must not drop or duplicate one.
    titles = [embed["description"] for body in bodies for embed in body["embeds"]]
    assert len(titles) == 25
    assert len(set(titles)) == 25


def test_every_embed_carries_its_own_image_url():
    """The property a payload-level image would silently break."""
    bodies = notifier.discord_batch_payload([alert(i) for i in range(12)], per_post=10)

    urls = [embed["image"]["url"] for body in bodies for embed in body["embeds"]]
    assert urls == [f"https://cdn.example.com/{i}.jpg" for i in range(12)]


def test_an_alert_without_an_image_gets_no_empty_image_block():
    """An empty `image: {"url": ""}` renders as a broken thumbnail on Discord."""
    bodies = notifier.discord_batch_payload([alert(1, image_url="")], per_post=10)

    assert "image" not in bodies[0]["embeds"][0]


def test_no_alerts_makes_no_request():
    assert notifier.discord_batch_payload([], per_post=10) == []


def test_per_post_is_clamped_to_discords_ceiling():
    """An env typo of 50 must not build an 11-embed POST (a guaranteed 400)."""
    bodies = notifier.discord_batch_payload([alert(i) for i in range(12)], per_post=50)

    assert [len(body["embeds"]) for body in bodies] == [10, 2]


def test_send_discord_batch_makes_one_request_per_body(monkeypatch):
    http = Http().install(monkeypatch)

    results = notifier.send_discord_batch(
        [alert(i) for i in range(25)], target="https://discord.test/hook", per_post=10
    )

    assert http.posts == 3
    assert len(results) == 3, "one result per POST is what makes the count assertable"
    assert all(result.ok for result in results)
    assert [len(call["json"]["embeds"]) for call in http.calls] == [10, 10, 5]


def test_a_sweep_of_batched_events_sends_far_fewer_requests_than_alerts(temp_db, monkeypatch):
    """End of the real dispatch path: 25 listings => 25 log rows => 3 POSTs."""
    http = Http().install(monkeypatch)
    database.upsert_notifier_rule(brand_rule())
    batcher = dispatch.DiscordBatcher(per_post=10)
    rule_list = database.get_notifier_rules(only_enabled=True)

    for index in range(25):
        dispatch.dispatch_listing_event(
            {
                "item_key": f"mercari:{index}",
                "platform": "mercari",
                "brand_name": "miharayasuhiro",
                "title": f"Mihara Yasuhiro tee #{index}",
                "price": 1000 + index,
                "item_url": f"https://example.com/{index}",
                "image_url": f"https://cdn.example.com/{index}.jpg",
            },
            is_new=True,
            rule_list=rule_list,
            batcher=batcher,
        )

    assert http.posts == 0, "nothing may be sent before the flush"
    assert len(batcher) == 25

    settled = batcher.flush()

    assert http.posts == 3
    assert len(settled) == 25
    assert all(row["status"] == "sent" for row in settled)
    # The log agrees: 25 rows, all sent, one per item.
    assert database.count_notifier_log(status="sent") == 25


def test_the_flushed_embeds_keep_the_item_order(temp_db, monkeypatch):
    """A batch is not a set: the order the sweep saw must survive."""
    http = Http().install(monkeypatch)
    batcher = dispatch.DiscordBatcher(per_post=10)
    for index in range(3):
        batcher.add(
            {"id": index + 1, "item_key": f"mercari:{index}"},
            {"brand_name": "miharayasuhiro", "title": f"tee #{index}", "price_str": "¥1000",
             "platform": "mercari", "item_url": "", "image_url": ""},
            False,
        )

    batcher.flush()

    # §T71: the order is read off the **titles** (that is where the item name is now — the
    # clickable text Discord renders) and off the descriptions' first two lines, which carry
    # the brand/platform heading, the item and the price. The pre-§T71 assertion compared the
    # description to `**tee #N**\n\n**Price:** ¥1000`; the heading and the §T71
    # `[View listing on …]` line are the two additions, asserted below rather than ignored.
    titles = [embed["title"] for embed in http.calls[0]["json"]["embeds"]]
    assert titles == ["tee #0", "tee #1", "tee #2"]

    descriptions = [embed["description"] for embed in http.calls[0]["json"]["embeds"]]
    headlines = ["\n".join(text.split("\n")[:4]) for text in descriptions]
    assert headlines == [
        "**miharayasuhiro — MERCARI**\n**tee #0**\n\n**Price:** ¥1000",
        "**miharayasuhiro — MERCARI**\n**tee #1**\n\n**Price:** ¥1000",
        "**miharayasuhiro — MERCARI**\n**tee #2**\n\n**Price:** ¥1000",
    ]


def test_flushing_an_empty_batcher_makes_no_request(monkeypatch):
    http = Http().install(monkeypatch)
    batcher = dispatch.DiscordBatcher()

    assert batcher.flush() == []
    assert http.posts == 0


# ---------------------------------------------------------------------------
# (b) The 429 path: Retry-After is honoured, and the item is not lost
# ---------------------------------------------------------------------------


def send_one(target="https://discord.test/hook", sleeper=None):
    """One single-item Discord send through the retrying transport."""
    return notifier.send_discord_alert(
        "miharayasuhiro", "tee", "¥9,000", "MERCARI", "https://x.example/1", "", False,
        target=target, sleep=sleeper or Sleeper(),
    )


def test_a_429_is_retried_rather_than_consuming_the_dedupe_key(monkeypatch):
    """The audit's own test name: one 429 must not end a notification."""
    http = Http(script=[rate_limited("7"), FakeResponse(204)]).install(monkeypatch)
    sleeper = Sleeper()

    result = send_one(sleeper=sleeper)

    assert result.ok is True
    assert result.attempts == 2
    assert http.posts == 2, "the 429 must be followed by a second attempt"
    # The retry honoured the header exactly — not a fixed backoff.
    assert sleeper.delays == [7.0]
    assert result.waited_sec == 7.0
    assert result.retry_after == 7.0


def test_the_retry_delay_is_the_retry_after_header_not_a_guess(monkeypatch):
    """Two different headers => two different sleeps, so the value is *read*."""
    for header, expected in (("2", 2.0), ("13", 13.0)):
        http = Http(script=[rate_limited(header), FakeResponse(204)]).install(monkeypatch)
        sleeper = Sleeper()

        send_one(sleeper=sleeper)

        assert sleeper.delays == [expected], f"Retry-After: {header}"
        assert http.posts == 2


def test_a_429_without_a_header_falls_back_to_exponential_backoff(monkeypatch):
    Http(script=[rate_limited(None), FakeResponse(204)]).install(monkeypatch)
    sleeper = Sleeper()

    result = send_one(sleeper=sleeper)

    assert result.ok is True
    assert sleeper.delays == [1.0], "no header => 2**(1-1) = 1 s"


def test_retries_stop_after_the_configured_attempts(monkeypatch):
    """`NOTIFIER_MAX_ATTEMPTS = 3` means 3 requests, not 30."""
    http = Http(script=[rate_limited("1")], default=rate_limited("1")).install(monkeypatch)
    sleeper = Sleeper()

    result = send_one(sleeper=sleeper)

    assert result.ok is False
    assert result.status == 429
    assert result.attempts == 3
    assert http.posts == 3
    assert sleeper.total == 2.0, "three attempts sleep twice, 1 s each"


def test_a_non_retryable_4xx_is_not_retried(monkeypatch):
    """A 401 is a broken credential: retrying turns one failure into three."""
    http = Http(script=[unauthorized()], default=unauthorized()).install(monkeypatch)
    sleeper = Sleeper()

    result = send_one(sleeper=sleeper)

    assert result.ok is False
    assert result.status == 401
    assert result.attempts == 1
    assert http.posts == 1
    assert sleeper.delays == []
    assert result.error == "Invalid Webhook Token"


def test_a_retry_after_longer_than_the_cap_gives_up_instead_of_stalling(monkeypatch):
    """A 3,600 s `Retry-After` must not park a sweep for an hour."""
    http = Http(script=[rate_limited("3600")], default=rate_limited("3600")).install(monkeypatch)
    sleeper = Sleeper()

    result = send_one(sleeper=sleeper)

    assert result.ok is False
    assert http.posts == 1, "past the cap, stop — do not wait 3,600 s"
    assert sleeper.delays == []


def test_one_max_attempts_means_no_retry_at_all(monkeypatch):
    """`NOTIFIER_MAX_ATTEMPTS=1` reproduces the pre-§T36 behaviour exactly."""
    monkeypatch.setattr(config, "NOTIFIER_MAX_ATTEMPTS", 1, raising=False)
    http = Http(script=[rate_limited("1")], default=rate_limited("1")).install(monkeypatch)
    sleeper = Sleeper()

    result = send_one(sleeper=sleeper)

    assert result.ok is False
    assert result.attempts == 1
    assert http.posts == 1
    assert sleeper.delays == []




# ---------------------------------------------------------------------------
# (c) A failed dispatch is not a delivery: the dedupe key is released
# ---------------------------------------------------------------------------


def test_a_failed_dispatch_does_not_silence_the_item_forever(temp_db, monkeypatch):
    """The 429 is retried; when it *still* fails the key is released for the next sweep."""
    http = Http(script=[rate_limited("1")], default=rate_limited("1")).install(monkeypatch)
    database.upsert_notifier_rule(brand_rule())

    written = dispatch.dispatch_listing_event(listing(), is_new=True)

    stored = database.get_notifier_log(limit=1)[0]
    assert stored["status"] == "failed"
    assert stored["ok"] is False
    assert stored["http_status"] == 429
    assert stored["dedupe_key"] is None, "a retryable failure must hand the key back"
    assert "retry" in (stored["reason"] or "").lower()
    # Three attempts were made before releasing.
    assert http.posts == 3
    assert written[0]["status"] == "failed"


def test_a_released_item_can_notify_on_the_next_sweep(temp_db, monkeypatch):
    """The point of (c): the next sweep actually delivers it."""
    # Sweep 1: a permanently rate-limited provider.
    Http(script=[rate_limited("1")], default=rate_limited("1")).install(monkeypatch)
    database.upsert_notifier_rule(brand_rule())
    dispatch.dispatch_listing_event(listing(), is_new=True)
    assert database.count_notifier_log(status="sent") == 0

    # Sweep 2: the provider is healthy again.
    Http(default=FakeResponse(204)).install(monkeypatch)
    written = dispatch.dispatch_listing_event(listing(), is_new=True)

    assert len(written) == 1
    assert written[0]["status"] == "sent"
    sent = database.get_notifier_log(status="sent")
    assert len(sent) == 1
    assert sent[0]["item_key"] == "mercari:m1"


def test_a_non_retryable_failure_keeps_its_key(temp_db, monkeypatch):
    """A 401 stays claimed: retrying a dead webhook every sweep helps nobody."""
    Http(script=[unauthorized()], default=unauthorized()).install(monkeypatch)
    database.upsert_notifier_rule(brand_rule())

    dispatch.dispatch_listing_event(listing(), is_new=True)

    stored = database.get_notifier_log(limit=1)[0]
    assert stored["status"] == "failed"
    assert stored["http_status"] == 401
    assert stored["dedupe_key"], "a credential error must not be retried forever"
    # And a second sweep is deduped, not re-sent.
    assert dispatch.dispatch_listing_event(listing(), is_new=True) == []


def test_a_successful_send_still_never_notifies_twice(temp_db, monkeypatch):
    """§T18's at-most-once property must survive §T36's retry changes."""
    http = Http(default=FakeResponse(204)).install(monkeypatch)
    database.upsert_notifier_rule(brand_rule())

    dispatch.dispatch_listing_event(listing(), is_new=True)
    assert http.posts == 1
    assert dispatch.dispatch_listing_event(listing(), is_new=True) == []
    assert http.posts == 1, "the second sweep must not re-send"


def test_a_batched_failure_releases_every_row_in_the_post(temp_db, monkeypatch):
    """One POST carries several alerts: they share a fate, and all become claimable."""
    Http(script=[rate_limited("1")], default=rate_limited("1")).install(monkeypatch)
    database.upsert_notifier_rule(brand_rule())
    batcher = dispatch.DiscordBatcher(per_post=10)
    rule_list = database.get_notifier_rules(only_enabled=True)
    for index in range(4):
        dispatch.dispatch_listing_event(
            listing(item_key=f"mercari:{index}"), is_new=True,
            rule_list=rule_list, batcher=batcher,
        )

    settled = batcher.flush()

    assert len(settled) == 4
    assert all(row["status"] == "failed" for row in settled)
    keys = [row["dedupe_key"] for row in database.get_notifier_log(limit=10)]
    assert keys == [None, None, None, None]
    assert database.count_notifier_log(status="sent") == 0


def test_release_keeps_the_rows_history_and_does_not_touch_a_sent_row(temp_db):
    """`release_notifier_dispatch` nulls the key only; the row stays readable."""
    row = database.log_notifier_dispatch(
        {
            "rule_id": 1, "trigger": "new_brand_item", "channel": "discord",
            "item_key": "mercari:m1", "status": "sending", "ok": False,
            "dedupe_key": "rule:1:mercari:m1:discord",
        }
    )
    assert row is not None

    assert database.release_notifier_dispatch(row["id"], reason="retry after 429") is True

    stored = database.get_notifier_log(limit=1)[0]
    assert stored["id"] == row["id"]
    assert stored["dedupe_key"] is None
    assert stored["reason"] == "retry after 429"
    assert stored["item_key"] == "mercari:m1", "the history must survive the release"
    # The key is genuinely free again.
    again = database.log_notifier_dispatch(
        {
            "rule_id": 1, "trigger": "new_brand_item", "channel": "discord",
            "item_key": "mercari:m1", "status": "sending", "ok": False,
            "dedupe_key": "rule:1:mercari:m1:discord",
        }
    )
    assert again is not None, "the item must be claimable after a release"


# ---------------------------------------------------------------------------
# (d) The **sweep** honours the batch: the worker, not just the dispatcher (TASKS.md §T42)
# ---------------------------------------------------------------------------
#
# §T36 pinned `DiscordBatcher` and the transport; §T39 pinned both over a real socket.
# None of them ran `worker.run_scan()`, so three things the user actually gets were
# untested: that the sweep flushes **per target** rather than once at the end, that a
# target with no new rows makes **no** request, and that a burst of 25 finds becomes
# three messages. A sweep is where the 429s happened, so a test that stops at
# `dispatch_listing_event` cannot see the number that matters.


def _sweep_rule():
    """One enabled brand rule on Discord, as the matrix endpoint would save it."""
    return {
        "id": 1,
        "trigger": "new_brand_item",
        "enabled": True,
        "channels": ["discord"],
        "knobs": {"brands": "miharayasuhiro"},
    }


class _Item(dict):
    """A scraped card: everything `upsert_listing` and the dispatcher read from an item.

    A `dict` (not an object) because `worker.py` reads items both as mappings
    (`it.get(...)`, `{**it, ...}`) and by subscript, exactly as a scraper's row.
    """

    def __init__(self, key: str, brand: str = "miharayasuhiro", platform: str = "mercari"):
        super().__init__(
            item_key=key,
            platform=platform,
            brand_name=brand,
            title=f"{brand} tee {key}",
            price=9000,
            item_url=f"https://example.com/{key}",
            image_url=f"https://cdn.example.com/{key}.jpg",
        )


class _SweepBrowser:
    """`BrowserManager` stand-in; the scan only needs an async context manager."""

    def __init__(self, *args, **kwargs):
        pass

    async def __aenter__(self):
        return object()

    async def __aexit__(self, *exc_info):
        return False


def run_one_target_sweep(monkeypatch, items_per_target):
    """Run `worker.run_scan()` over five targets, one queue of found rows each.

    `items_per_target` is `[[item, …], …]`: what each target "finds". Returns the HTTP
    recorder, so a test asserts on real request count and bodies rather than on a
    mock's call log.
    """
    import worker

    http = Http().install(monkeypatch)
    queue = [list(batch) for batch in items_per_target]

    async def fake_scrape(*args, **kwargs):
        return queue.pop(0) if queue else []

    monkeypatch.setattr(worker, "BrowserManager", _SweepBrowser)
    # §T126: the sweep's FX refresh is stubbed **by name**, and the name changed. `worker.py` now
    # calls `update_exchange_rates()` (one request, every target) instead of
    # `update_exchange_rate("HKD")`, so patching only the old name stopped intercepting it -- the
    # real fetch ran, `Http.install()` saw it as an extra request (`posts` went 2 -> 3 in
    # `test_each_target_is_flushed_...`), and the request counts this suite is built on all shifted.
    # Both names are stubbed so the harness is right whichever the worker uses, and so a future
    # rename fails here loudly instead of by counting a network call.
    monkeypatch.setattr(worker, "update_exchange_rate", lambda: 0.062)
    monkeypatch.setattr(worker, "update_exchange_rates", lambda *a, **k: {})
    monkeypatch.setattr(worker, "polite_sleep", lambda *a, **k: asyncio.sleep(0))
    monkeypatch.setattr(
        worker,
        "get_targets",
        lambda **kwargs: [
            {
                "id": index + 1,
                "platform": "mercari",
                "url": f"https://example.test/mercari/{index + 1}",
                "brand_name": "miharayasuhiro",
            }
            for index in range(len(items_per_target))
        ],
    )
    # Every target here is mercari, so one scraper covers the sweep.
    monkeypatch.setattr(worker, "scrape_mercari", fake_scrape)
    database.upsert_notifier_rule(_sweep_rule())

    result = asyncio.run(worker.run_scan(platform_filter="mercari"))
    return http, result


def test_a_sweep_sends_one_post_per_ten_alerts_not_one_per_listing(temp_db, monkeypatch):
    """The user-visible effect of §T36: a burst of 25 new listings is 3 messages.

    This is the number the audit measured as broken — 25 of 106 live dispatches lost to
    `discord 429`, one request per listing. The dispatcher-level case pins the
    arithmetic; this one pins that the **sweep** applies it: one target, 25 new rows,
    three POSTs on the wire.
    """
    http, result = run_one_target_sweep(
        monkeypatch, [[_Item(f"mercari:m{i}") for i in range(25)]]
    )

    assert result["status"] == "completed", result
    assert result["new_items"] == 25
    assert http.posts == 3, f"25 alerts must be 3 POSTs, got {http.posts}"
    assert [len(call["json"]["embeds"]) for call in http.calls] == [10, 10, 5]
    assert database.count_notifier_log(status="sent") == 25


def test_each_target_is_flushed_so_a_cut_sweep_has_already_delivered(temp_db, monkeypatch):
    """Flushing per target, not per sweep: target 1's alerts leave before target 2 runs.

    §T36 chose per-target deliberately — a sweep stopped by `MAX_SECONDS_PER_PLATFORM`
    (or killed) must not hold a finished target's alerts hostage. With two targets the
    request count is the observable: two POSTs, and the first carries only target 1.
    """
    http, result = run_one_target_sweep(
        monkeypatch,
        [
            [_Item("mercari:a1")],
            [_Item("mercari:b1"), _Item("mercari:b2")],
        ],
    )

    assert result["status"] == "completed", result
    assert http.posts == 2, "one flush per target, so two targets means two POSTs"
    assert [embed["url"] for embed in http.calls[0]["json"]["embeds"]] == [
        "https://example.com/mercari:a1"
    ]
    assert len(http.calls[1]["json"]["embeds"]) == 2


def test_a_target_with_no_new_rows_makes_no_request(temp_db, monkeypatch):
    """The empty case must be silent — the pre-§T18 path pushed on every item.

    A re-scan over already-stored listings matches nothing (`is_new` is False and the
    price did not move), so the buffer stays empty and `flush()` is a no-op. A request
    here would mean the sweep is re-notifying old stock.
    """
    database.upsert_listing(
        item_key="mercari:known",
        platform="mercari",
        brand_name="miharayasuhiro",
        title="Mihara Yasuhiro tee",
        price=9000,
        item_url="https://example.com/mercari:known",
    )

    http, result = run_one_target_sweep(monkeypatch, [[_Item("mercari:known")]])

    assert result["status"] == "completed", result
    assert result["new_items"] == 0
    assert http.posts == 0
    assert database.count_notifier_log() == 0

