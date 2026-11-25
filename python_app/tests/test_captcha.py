"""Unit tests for the human-in-the-loop CAPTCHA handling (PLAN.md §9).

Run from the python_app directory: `uv run pytest tests/ -q`
"""
import asyncio
import json
from datetime import UTC, datetime, timedelta

import pytest

import scrapers.base as base
from scrapers.base import (
    OK,
    CHALLENGE,
    ACCESS_DENIED,
    REASON_ACCESS_DENIED,
    REASON_CANCELLED,
    REASON_CHALLENGE_TIMEOUT,
    cancel_pending_captcha,
    classify_text,
    ensure_page_ok,
    wait_for_captcha_ack,
    set_pending_captcha,
    get_pending_captcha,
    clear_pending_captcha,
    force_clear_pending_captcha,
    set_captcha_allowed,
    was_captcha_cancelled,
    reset_waf_blocks,
    get_waf_blocks,
)


@pytest.fixture(autouse=True)
def _reset_state():
    """Reset global challenge/WAF state (and captcha policy) before each test."""
    force_clear_pending_captcha()
    reset_waf_blocks()
    set_captcha_allowed(False)
    yield
    force_clear_pending_captcha()
    reset_waf_blocks()


# ---------------------------------------------------------------------------
# classify_text ordering
# ---------------------------------------------------------------------------
def test_classify_url_challenge_marker_wins_over_text():
    # Even if the body looks like a hard block, a challenge URL is the strongest
    # signal (the body/text may be garbled after a challenge takeover).
    assert classify_text(
        title="Access Denied",
        body="you don't have permission to access this server",
        url="https://jp.mercari.com/_sec/cp_challenge",
    ) == CHALLENGE


def test_classify_access_denied():
    assert classify_text(title="Access Denied") == ACCESS_DENIED
    assert classify_text(body="You don't have permission to access this resource") == ACCESS_DENIED


def test_classify_rakuten_overload_page_as_access_denied():
    """Rakuten's 503 rate-limit page is a block, not an empty result set (§T29).

    Probed 2026-11-02: `search.rakuten.co.jp/search/mall/...` answered HTTP 503 with
    `<title>アクセスが集中しております</title>`. Without this marker the page classified
    `ok`, so the scraper walked it as if it were a result page.
    """
    assert classify_text(title="アクセスが集中しております") == ACCESS_DENIED
    assert classify_text(
        body="アクセスが集中しております。しばらく時間をおいてから再度アクセスしてください。"
    ) == ACCESS_DENIED


def test_classify_interactive_challenge_text():
    assert classify_text(body="Please verify you're a human") == CHALLENGE
    assert classify_text(body="g-recaptcha recap-box") == CHALLENGE


def test_classify_ok():
    assert classify_text(title="Search Results", body="Mihara Yasuhiro jacket ¥19,800") == OK


# ---------------------------------------------------------------------------
# Pending challenge state + ack
# ---------------------------------------------------------------------------
def test_pending_set_get_and_clear():
    token = set_pending_captcha("mercari", "https://jp.mercari.com/search")
    pending = get_pending_captcha()
    assert pending is not None
    assert pending["token"] == token
    assert pending["platform"] == "mercari"
    assert clear_pending_captcha(token) is True
    assert get_pending_captcha() is None


# ---------------------------------------------------------------------------
# Fake page for async classify/ensure tests (no real browser needed)
# ---------------------------------------------------------------------------
class FakePage:
    def __init__(self, url, title="", body=""):
        self.url = url
        self._title = title
        self._body = body

    async def title(self):
        return self._title

    async def evaluate(self, _js):
        return self._body

    async def goto(self, url, **kwargs):
        self.url = url


def _run(coro):
    return asyncio.run(coro)


def test_ensure_page_ok_ok_page():
    page = FakePage("https://vector-park.jp", title="ベクトルパーク", body="Mihara Yasuhiro ¥18,800")
    assert _run(ensure_page_ok(page, "vector_park", "https://vector-park.jp")) == OK


def test_ensure_page_ok_hard_block_records_waf_block():
    page = FakePage("https://www.ragtag.jp", title="Access Denied")
    result = _run(ensure_page_ok(page, "ragtag", "https://www.ragtag.jp"))
    assert result == ACCESS_DENIED
    blocks = get_waf_blocks()
    assert any(b["platform"] == "ragtag" for b in blocks)


def test_ensure_challenge_not_allowed_is_treated_as_blocked():
    # ALLOW_INTERACTIVE_CAPTCHA off -> interactive challenge must NOT hang.
    set_captcha_allowed(False)
    page = FakePage("https://jp.mercari.com/search", title="Please verify you're a human")
    result = _run(ensure_page_ok(page, "mercari", "https://jp.mercari.com/search"))
    assert result == ACCESS_DENIED
    assert get_pending_captcha() is None  # no hang, nothing left pending
    assert get_waf_blocks()  # recorded so the UI shows it was skipped


def test_ensure_challenge_ack_resumes_scan():
    set_captcha_allowed(True)
    page = FakePage("https://trefac.jp/list", title="Attention Required! Cloudflare")

    async def scenario():
        async def auto_ack():
            await asyncio.sleep(0.05)
            pending = get_pending_captcha()
            assert pending is not None
            clear_pending_captcha(pending["token"])

        task = asyncio.create_task(auto_ack())
        result = await ensure_page_ok(page, "trefac", "https://trefac.jp/list")
        task.cancel()
        return result

    assert _run(scenario()) == OK
    assert get_pending_captcha() is None


# ---------------------------------------------------------------------------
# wait_for_captcha_ack (polling return paths)
# ---------------------------------------------------------------------------
def test_wait_for_captcha_ack_page_solve_cancels_pending():
    # Human solves the challenge on our own page -> the pending state clears.
    token = set_pending_captcha("trefac", "https://trefac.jp")

    class SolvingPage:
        url = "https://trefac.jp"

        def __init__(self):
            self.calls = 0

        async def title(self):
            return "Trefac"

        async def evaluate(self, _js):
            self.calls += 1
            return "normal search results" if self.calls >= 2 else "recaptcha verify you're a human"

    assert _run(wait_for_captcha_ack(SolvingPage(), token, timeout=2.0, poll_interval=0.05)) is True
    assert get_pending_captcha() is None


def test_wait_for_captcha_ack_times_out():
    token = set_pending_captcha("kindal", "https://shop.kind.co.jp")
    page = FakePage("https://shop.kind.co.jp", title="cf-browser-verification")
    ok = _run(wait_for_captcha_ack(page, token, timeout=0.2, poll_interval=0.05))
    assert ok is False
    assert get_pending_captcha() is not None  # left pending; caller decides
    force_clear_pending_captcha()


# ---------------------------------------------------------------------------
# Cross-process bridge: the shared state FILES are authoritative
# ---------------------------------------------------------------------------
def test_pending_captcha_is_visible_across_processes(monkeypatch):
    # `set_pending_captcha` runs in the scan process; the API process only reads
    # the shared file. Clearing this module's in-memory mirror simulates that
    # other process, and the pending challenge must still be visible.
    token = set_pending_captcha("mercari", "https://jp.mercari.com/search")
    monkeypatch.setattr(base, "_PENDING_CAPTCHA", None)

    pending = get_pending_captcha()
    assert pending is not None
    assert pending["token"] == token
    assert pending["platform"] == "mercari"
    assert pending["url"] == "https://jp.mercari.com/search"


def test_clear_pending_captcha_requires_matching_token(redirect_captcha_state):
    token = set_pending_captcha("ragtag", "https://www.ragtag.jp")
    state_file = redirect_captcha_state / "pending_challenge.json"
    assert state_file.exists()

    # A stale/foreign token must not resolve someone else's challenge.
    assert clear_pending_captcha("not-the-token") is False
    assert get_pending_captcha() is not None

    assert clear_pending_captcha(token) is True
    assert get_pending_captcha() is None
    assert not state_file.exists()


def test_cancel_pending_captcha_marks_token():
    token = set_pending_captcha("trefac", "https://trefac.jp/list")

    assert cancel_pending_captcha() == token
    assert get_pending_captcha() is None
    assert was_captcha_cancelled(token) is True
    assert was_captcha_cancelled("some-other-token") is False
    # Nothing left to cancel -> no token, and the "gave up" marker stays.
    assert cancel_pending_captcha() is None
    assert was_captcha_cancelled(token) is True


def test_new_challenge_clears_previous_cancellation():
    old_token = set_pending_captcha("mercari", "https://jp.mercari.com/search")
    cancel_pending_captcha()
    assert was_captcha_cancelled(old_token) is True

    # A fresh challenge supersedes the earlier "gave up" marker, so a later scan
    # of the same target is not silently skipped.
    set_pending_captcha("kindal", "https://shop.kind.co.jp")
    assert was_captcha_cancelled(old_token) is False


def test_ensure_page_ok_cancel_skips_target_without_hanging():
    set_captcha_allowed(True)
    page = FakePage("https://jp.mercari.com/search", title="Please verify you're a human")

    async def scenario():
        async def cancel():
            await asyncio.sleep(0.05)
            assert get_pending_captcha() is not None
            cancel_pending_captcha()

        task = asyncio.create_task(cancel())
        try:
            return await ensure_page_ok(page, "mercari", "https://jp.mercari.com/search")
        finally:
            task.cancel()

    # The scan stops waiting and skips the target instead of re-navigating into
    # the same challenge (which would burn another full timeout).
    assert _run(scenario()) == ACCESS_DENIED
    assert get_pending_captcha() is None
    assert any(b["reason"] == REASON_CANCELLED for b in get_waf_blocks())


def test_ensure_challenge_timeout_records_reason(monkeypatch):
    # Needs `wait_for_captcha_ack` to resolve CAPTCHA_WAIT_TIMEOUT_SEC at call
    # time; a bound-at-import default would ignore this patch and block for 600s.
    monkeypatch.setattr(base, "CAPTCHA_WAIT_TIMEOUT_SEC", 0.2)
    set_captcha_allowed(True)
    page = FakePage("https://shop.kind.co.jp", title="cf-browser-verification")

    result = _run(ensure_page_ok(page, "kindal", "https://shop.kind.co.jp"))

    assert result == ACCESS_DENIED
    assert get_pending_captcha() is None  # the wait is over, nothing left hanging
    assert any(b["reason"] == REASON_CHALLENGE_TIMEOUT for b in get_waf_blocks())


def test_record_waf_block_keeps_reason_and_dedupes():
    base._record_waf_block("mercari", "https://jp.mercari.com/search", REASON_ACCESS_DENIED)
    base._record_waf_block("mercari", "https://jp.mercari.com/search", REASON_CANCELLED)
    assert len(get_waf_blocks()) == 2

    # Same platform/url/reason again -> deduped (a scan must not grow the list
    # unboundedly when a target is retried).
    base._record_waf_block("mercari", "https://jp.mercari.com/search", REASON_CANCELLED)
    blocks = get_waf_blocks()
    assert len(blocks) == 2
    assert {b["reason"] for b in blocks} == {REASON_ACCESS_DENIED, REASON_CANCELLED}


def test_stale_pending_challenge_is_discarded(redirect_captcha_state):
    # A scan that died without cleaning up must not leave a permanent "awaiting a
    # human" state behind: anything older than CAPTCHA_WAIT_TIMEOUT_SEC + grace
    # is dropped on read.
    stale = datetime.now(UTC) - timedelta(seconds=base.CAPTCHA_WAIT_TIMEOUT_SEC + 300)
    state_file = redirect_captcha_state / "pending_challenge.json"
    state_file.write_text(
        json.dumps({
            "token": "stale-token",
            "platform": "mercari",
            "url": "https://jp.mercari.com/search",
            "challenge_url": "https://jp.mercari.com/search",
            "created_at": stale.strftime("%Y-%m-%d %H:%M:%S"),
        }),
        encoding="utf-8",
    )

    assert get_pending_captcha() is None
    assert not state_file.exists()