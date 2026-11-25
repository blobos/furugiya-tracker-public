"""End-to-end proof of the notification path against a **local stub HTTP server** (§T39).

Every notifier test before this module replaced `urllib.request.urlopen` with a fake, so
nothing proved that a scan producing N matching items results in the right number of *real*
HTTP requests carrying the right payloads — the request count was an assertion about a
mock's call log, not about the transport.

This module drives the **production** transport (`send_discord_batch()` /
`send_discord_alert()` / `_post_with_retry()`) over a real TCP socket, against a
`ThreadingHTTPServer` bound to `127.0.0.1:0`. Nothing is mocked except the *destination*,
which is redirected to loopback. It asserts on the **server's** request log:

- **(a)** N matching items => `ceil(N / 10)` POSTs, each with `<= 10` embeds, each embed
  carrying its own `image_url` — the number, not "no exception";
- **(b)** a `429` with `Retry-After` is retried, the delay is **measured from a monotonic
  clock** (a real socket means a real `time.sleep`, so the delay is real too), and the item
  is not lost: its `notifier_log` row ends `sent`;
- **(c)** a permanently-429'd POST exhausts `NOTIFIER_MAX_ATTEMPTS`, and the item's dedupe
  key is released so a later sweep delivers it;
- **(d)** no test reaches the internet: the stub binds loopback only, and a test pins that.

Why offline-but-real matters: §T35's `73 dispatches / 25 hard 429s` is exactly what a
unit-only suite cannot see. The difference between this module and `test_notifier_delivery`
is that here the bytes go through `http.client`, the status line is parsed by `urllib`, and
`Retry-After` arrives as a real header.

Run from the repo root: `uv run pytest python_app/tests -q`
"""
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

import config
import database
from alerts import dispatch, notifier, settings as notifier_settings

LOOPBACK = "127.0.0.1"


class StubProvider:
    """A real HTTP server that records requests and replays a scripted status sequence.

    `script` is a list of `(status, headers, body)` triples consumed in order; the last
    entry repeats. Every request's path and JSON body is appended to `requests`, which is
    what the assertions read — the count and the embeds are facts about the wire, not about
    a mock's memory.
    """

    def __init__(self, script=None, default=(204, {}, b"")):
        self.requests = []
        self.script = list(script or [])
        self.default = default
        self._lock = threading.Lock()
        stub = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_POST(self):  # noqa: N802 - the name http.server requires
                length = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(length) if length else b""
                try:
                    body = json.loads(raw.decode("utf-8")) if raw else None
                except ValueError:
                    body = raw.decode("utf-8", "replace")
                with stub._lock:
                    stub.requests.append(
                        {
                            "path": self.path,
                            "headers": dict(self.headers.items()),
                            "json": body,
                        }
                    )
                    status, headers, payload = (
                        stub.script.pop(0) if stub.script else stub.default
                    )
                self.send_response(status)
                for name, value in headers.items():
                    self.send_header(name, value)
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                if payload:
                    self.wfile.write(payload)

            def log_message(self, *args):  # keep pytest's output clean
                pass

        self._server = ThreadingHTTPServer((LOOPBACK, 0), Handler)
        self._server.daemon_threads = True
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)

    # -- lifecycle ---------------------------------------------------------
    def __enter__(self):
        self._thread.start()
        return self

    def __exit__(self, *exc_info):
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(timeout=5)
        return False

    @property
    def url(self) -> str:
        host, port = self._server.server_address[:2]
        return f"http://{host}:{port}/api/webhooks/1/stub-token"

    @property
    def posts(self) -> int:
        return len(self.requests)

    @property
    def embeds(self):
        """Every embed from every request, in arrival order."""
        return [
            embed
            for request in self.requests
            if isinstance(request["json"], dict)
            for embed in request["json"].get("embeds", [])
        ]


@pytest.fixture(autouse=True)
def deterministic_delivery(monkeypatch):
    """No ambient credentials, fixed batch/attempt budget."""
    for var in ("DISCORD_WEBHOOK_URL", "NTFY_TOPIC", "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"):
        monkeypatch.delenv(var, raising=False)
        monkeypatch.setattr(config, var, "")
    monkeypatch.setattr(config, "NOTIFIER_EMBEDS_PER_POST", 10, raising=False)
    monkeypatch.setattr(config, "NOTIFIER_MAX_ATTEMPTS", 3, raising=False)
    monkeypatch.setattr(config, "NOTIFIER_MAX_RETRY_WAIT_SEC", 60, raising=False)


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    """A throwaway SQLite file, so `notifier_log` assertions are against the real table."""
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    return db_file


def point_discord_at(url: str) -> None:
    """Save the stub's URL as the Discord webhook (the production resolution path)."""
    notifier_settings.save_channels({"discord": {"webhook_url": url}})


def alert(index: int) -> dict:
    return {
        "brand_name": "miharayasuhiro",
        "title": f"Mihara Yasuhiro tee #{index}",
        "price_str": f"¥{1000 + index:,}",
        "platform": "mercari",
        "item_url": f"https://example.com/{index}",
        "image_url": f"https://cdn.example.com/{index}.jpg",
        "is_price_drop": False,
    }


def listing(index: int) -> dict:
    return {
        "item_key": f"mercari:{index}",
        "platform": "mercari",
        "brand_name": "miharayasuhiro",
        "title": f"Mihara Yasuhiro tee #{index}",
        "price": 1000 + index,
        "item_url": f"https://example.com/{index}",
        "image_url": f"https://cdn.example.com/{index}.jpg",
    }


def brand_rule() -> dict:
    return {
        "id": 1,
        "trigger": "new_brand_item",
        "enabled": True,
        "channels": ["discord"],
        "knobs": {"brands": "miharayasuhiro"},
    }


# ---------------------------------------------------------------------------
# (d) the stub is loopback only — asserted before anything else relies on it
# ---------------------------------------------------------------------------


def test_the_stub_server_is_loopback_only():
    """No test in this module may reach the internet; pin the host, not the intent."""
    with StubProvider() as stub:
        host, _port = stub._server.server_address[:2]
        assert host == LOOPBACK
        assert stub.url.startswith(f"http://{LOOPBACK}:")


# ---------------------------------------------------------------------------
# (a) N items => ceil(N / 10) real POSTs, each <= 10 embeds, per-embed image_url
# ---------------------------------------------------------------------------


def test_twenty_five_items_produce_three_real_posts():
    """The §T39 acceptance number, over a socket: 25 alerts => 3 requests."""
    with StubProvider() as stub:
        results = notifier.send_discord_batch(
            [alert(i) for i in range(25)], target=stub.url, per_post=10
        )

        assert stub.posts == 3, f"expected 3 POSTs, the wire saw {stub.posts}"
        assert [len(r["json"]["embeds"]) for r in stub.requests] == [10, 10, 5]
        assert all(len(r["json"]["embeds"]) <= 10 for r in stub.requests)
        assert len(results) == 3
        assert all(result.ok for result in results)
        assert all(result.status == 204 for result in results)


def test_each_embed_on_the_wire_carries_its_own_image_url():
    with StubProvider() as stub:
        notifier.send_discord_batch(
            [alert(i) for i in range(12)], target=stub.url, per_post=10
        )

        urls = [embed["image"]["url"] for embed in stub.embeds]
        assert urls == [f"https://cdn.example.com/{i}.jpg" for i in range(12)]


def test_every_alert_reaches_the_wire_exactly_once():
    with StubProvider() as stub:
        notifier.send_discord_batch(
            [alert(i) for i in range(25)], target=stub.url, per_post=10
        )

        descriptions = [embed["description"] for embed in stub.embeds]
        assert len(descriptions) == 25
        assert len(set(descriptions)) == 25, "batching must not duplicate an alert"


def test_the_request_body_is_the_payload_we_meant_to_send():
    """Structural check on the wire bytes, not only on the helper's return value."""
    with StubProvider() as stub:
        notifier.send_discord_batch([alert(0)], target=stub.url, per_post=10)

        body = stub.requests[0]["json"]
        assert list(body.keys()) == ["embeds"]
        embed = body["embeds"][0]
        # §T71: the title is the clickable text Discord renders, so it is the product —
        # `brand — platform` is the description's first line, and the body carries an
        # explicit `[View listing on …](url)` as well.
        assert embed["title"] == "Mihara Yasuhiro tee #0"
        assert embed["description"].startswith("**miharayasuhiro — MERCARI**")
        assert "[View listing on MERCARI](https://example.com/0)" in embed["description"]
        assert embed["url"] == "https://example.com/0"
        assert embed["footer"]["text"] == "Japanese Designer Fashion Tracker"


def test_the_real_dispatch_path_reaches_the_stub(temp_db):
    """End to end through `dispatch_listing_event()`: 25 listings => 3 real POSTs."""
    with StubProvider() as stub:
        point_discord_at(stub.url)
        database.upsert_notifier_rule(brand_rule())
        batcher = dispatch.DiscordBatcher(per_post=10)
        rule_list = database.get_notifier_rules(only_enabled=True)

        for index in range(25):
            dispatch.dispatch_listing_event(
                listing(index), is_new=True, rule_list=rule_list, batcher=batcher
            )

        assert stub.posts == 0, "nothing may hit the wire before the flush"
        settled = batcher.flush()

        assert stub.posts == 3
        assert len(stub.embeds) == 25
        assert len(settled) == 25
        assert all(row["status"] == "sent" for row in settled)
        assert database.count_notifier_log(status="sent") == 25


def test_a_single_send_is_one_post_with_one_embed():
    """The single-item transport still works — batching did not replace it."""
    with StubProvider() as stub:
        result = notifier.send_discord_alert(
            "miharayasuhiro", "lone tee", "¥9,000", "MERCARI", "https://x.example/1",
            "https://cdn.example.com/1.jpg", False, target=stub.url,
        )

        assert result.ok is True
        assert stub.posts == 1
        assert len(stub.embeds) == 1
        assert stub.embeds[0]["image"]["url"] == "https://cdn.example.com/1.jpg"


# ---------------------------------------------------------------------------
# (b) the 429 path over a real socket: the retry happens and the delay is real
# ---------------------------------------------------------------------------

RATE_LIMITED = (
    429,
    {"Retry-After": "1", "Content-Type": "application/json"},
    json.dumps({"message": "You are being rate limited.", "retry_after": 1.0}).encode(),
)


def test_a_real_429_is_retried_after_the_delay_it_asked_for():
    """A `Retry-After: 1` on a real response must cause a real ~1 s wait, then a retry."""
    with StubProvider(script=[RATE_LIMITED], default=(204, {}, b"")) as stub:
        started = time.monotonic()
        result = notifier.send_discord_alert(
            "miharayasuhiro", "tee", "¥9,000", "MERCARI", "https://x.example/1", "", False,
            target=stub.url,
        )
        elapsed = time.monotonic() - started

        assert result.ok is True, "a 429 must not lose the message"
        assert result.status == 204
        assert result.attempts == 2
        assert stub.posts == 2, "the stub must have seen the first attempt and the retry"

        # The delay is measured, not asserted against a fake clock: a real socket means
        # the real `time.sleep` ran. 1.0 s required; the ceiling only guards CI jitter.
        assert elapsed >= 0.95, f"the retry did not honour Retry-After (took {elapsed:.2f}s)"
        assert elapsed < 5.0, f"the retry waited far longer than asked ({elapsed:.2f}s)"
        assert result.retry_after == 1.0
        assert result.waited_sec == 1.0


def test_a_429_retry_that_succeeds_delivers_the_original_payload():
    """The retry must resend the same body, not an empty or mangled one."""
    with StubProvider(script=[RATE_LIMITED], default=(204, {}, b"")) as stub:
        notifier.send_discord_batch([alert(7)], target=stub.url, per_post=10)

        assert stub.posts == 2
        first, second = stub.requests
        assert first["json"] == second["json"], "the retry must resend the identical body"
        assert len(second["json"]["embeds"]) == 1
        assert "Mihara Yasuhiro tee #7" in second["json"]["embeds"][0]["description"]


def test_a_429_over_the_wire_leaves_the_log_row_sent(temp_db):
    """Acceptance (b)'s second half: the *item* is not lost, and the log agrees."""
    with StubProvider(script=[RATE_LIMITED], default=(204, {}, b"")) as stub:
        point_discord_at(stub.url)
        database.upsert_notifier_rule(brand_rule())

        written = dispatch.dispatch_listing_event(listing(0), is_new=True)

        assert stub.posts == 2
        assert written[0]["status"] == "sent"
        stored = database.get_notifier_log(limit=1)[0]
        assert stored["status"] == "sent"
        assert stored["ok"] is True
        assert stored["http_status"] == 204
        assert stored["dedupe_key"], "a delivered item keeps its key (at-most-once)"


def test_a_429_forever_exhausts_the_attempts_and_releases_the_key(temp_db):
    """Acceptance (c): the give-up path, end to end, with the key handed back."""
    with StubProvider(default=RATE_LIMITED) as stub:
        point_discord_at(stub.url)
        database.upsert_notifier_rule(brand_rule())

        dispatch.dispatch_listing_event(listing(0), is_new=True)

        assert stub.posts == 3, "NOTIFIER_MAX_ATTEMPTS=3 means exactly 3 real requests"
        stored = database.get_notifier_log(limit=1)[0]
        assert stored["status"] == "failed"
        assert stored["http_status"] == 429
        assert stored["dedupe_key"] is None, "the item must be retryable by the next sweep"


def test_a_released_item_is_delivered_by_the_next_sweep(temp_db, monkeypatch):
    """The point of the release: the next sweep actually reaches a healthy provider.

    Two attempts, not three: the `NOTIFIER_MAX_ATTEMPTS` *default* is pinned by
    `test_a_429_forever_exhausts_the_attempts_and_releases_the_key`, so this test can spend
    one real second less and stay focused on the release-and-redeliver property.
    """
    monkeypatch.setattr(config, "NOTIFIER_MAX_ATTEMPTS", 2, raising=False)
    with StubProvider(default=RATE_LIMITED) as failing:
        point_discord_at(failing.url)
        rule = database.upsert_notifier_rule(brand_rule())
        dispatch.dispatch_listing_event(listing(0), is_new=True, rule_list=[rule])
        assert database.count_notifier_log(status="sent") == 0

    with StubProvider() as healthy:
        point_discord_at(healthy.url)
        written = dispatch.dispatch_listing_event(listing(0), is_new=True, rule_list=[rule])

        assert healthy.posts == 1
        assert written[0]["status"] == "sent"
        assert database.count_notifier_log(status="sent") == 1


def test_a_batched_post_that_429s_forever_releases_all_its_rows(temp_db):
    """One POST carries ten alerts; ten rows share that fate and all become retryable."""
    with StubProvider(default=RATE_LIMITED) as stub:
        point_discord_at(stub.url)
        database.upsert_notifier_rule(brand_rule())
        batcher = dispatch.DiscordBatcher(per_post=10)
        rule_list = database.get_notifier_rules(only_enabled=True)
        for index in range(4):
            dispatch.dispatch_listing_event(
                listing(index), is_new=True, rule_list=rule_list, batcher=batcher
            )

        settled = batcher.flush()

        assert stub.posts == 3, "3 attempts for the one POST that carried all four"
        assert len(settled) == 4
        assert all(row["status"] == "failed" for row in settled)
        assert [row["dedupe_key"] for row in database.get_notifier_log(limit=10)] == [
            None, None, None, None
        ]


