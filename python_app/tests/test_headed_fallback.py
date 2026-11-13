"""Headed scans without a display (TASKS.md §T24).

Reported symptom: *"the rebuilt container won't scan"*. The UI had CAPTCHA help
switched on, so it sent `POST /api/scan?allow_captcha=true&headed=true`; the
container has `DISPLAY=` empty and no `/tmp/.X11-unix/X99`, so Chromium died in
under a second with `Missing X server or $DISPLAY` and `scan_runs` 14/15/16 were
recorded `failed`. `scrapers/base.py::_prepare_display()` already *detected* the
missing socket — and then launched a headed browser anyway.

The fix models the display as a capability: `display_is_live()` probes the
socket, `resolve_scan_mode()` returns the mode a scan will *actually* run in, and
`POST /api/scan` reports that mode with `reason="no-display"` instead of echoing
the flag. Both branches are pinned here by monkeypatching the socket probe — the
suite must not depend on this host having a display (or on it lacking one).

The last section (§T45) pins the other thing `BrowserManager` decides at launch:
whether a proxy is applied at all, and what the launch log is allowed to say about
it. It is the same object, the same fake-free style, and the same reason to live in
this module rather than a new one.

Run from the repo root: `uv run pytest python_app/tests -q`
"""
import os
import socket
import asyncio
from pathlib import Path

import pytest
import playwright.async_api as playwright_api
from fastapi import BackgroundTasks

import app
import config
import database
import scrapers.base as base
import worker

DISPLAY = ":99"


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    """`GET /api/scan/status` reads `targets`/`listings` since §T30, so give it a DB."""
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    return db_file


@pytest.fixture(autouse=True)
def _release_scan_lock():
    """A failing test must never leak the global scan lock into the next one."""
    worker.IS_SCAN_RUNNING = False
    yield
    worker.IS_SCAN_RUNNING = False


def _probe(monkeypatch, live: bool) -> None:
    """Replace the one function that touches the filesystem/`$DISPLAY`."""
    monkeypatch.setattr(base, "display_is_live", lambda display=None: live)


# ---------------------------------------------------------------------------
# resolve_scan_mode — the capability decision, with no browser involved
# ---------------------------------------------------------------------------

def test_a_headless_request_needs_no_display(monkeypatch):
    _probe(monkeypatch, live=False)

    mode = base.resolve_scan_mode(False, DISPLAY)

    assert mode == {"headless": True, "display": "", "reason": None}


def test_a_headed_request_without_a_socket_falls_back(monkeypatch):
    _probe(monkeypatch, live=False)

    mode = base.resolve_scan_mode(True, DISPLAY)

    assert mode["headless"] is True
    assert mode["display"] == ""
    assert mode["reason"] == base.REASON_NO_DISPLAY


def test_a_headed_request_with_a_live_socket_is_honoured(monkeypatch):
    _probe(monkeypatch, live=True)

    mode = base.resolve_scan_mode(True, DISPLAY)

    assert mode == {"headless": False, "display": DISPLAY, "reason": None}


# ---------------------------------------------------------------------------
# display_is_live — the socket probe itself
# ---------------------------------------------------------------------------

def test_the_socket_probe_reads_the_display_number(tmp_path, monkeypatch):
    monkeypatch.setattr(base, "DISPLAY_SOCKET_DIR", tmp_path)
    (tmp_path / "X99").write_text("", encoding="utf-8")

    assert base.display_is_live(":99") is True
    assert base.display_is_live(":99.0") is True  # ":99.0" is screen 0 of display 99
    assert base.display_is_live("localhost:99") is True
    assert base.display_is_live(":7") is False
    assert base.display_is_live("") is False
    assert base.display_is_live(None) is False
    assert base.display_is_live("nonsense") is False


# ---------------------------------------------------------------------------
# BrowserManager — the last line of defence before Chromium starts
# ---------------------------------------------------------------------------

def test_the_browser_manager_downgrades_to_headless(monkeypatch, capsys):
    _probe(monkeypatch, live=False)
    manager = base.BrowserManager(headless=False, display=DISPLAY)

    assert manager._prepare_display() is False
    assert manager.headless is True
    assert manager.display == ""
    assert manager.display_reason == base.REASON_NO_DISPLAY
    assert manager.requested_headed is True
    assert "[SCAN] headed requested but no display -> headless" in capsys.readouterr().out


def test_the_browser_manager_keeps_a_headed_launch_on_a_live_display(monkeypatch):
    _probe(monkeypatch, live=True)
    monkeypatch.setitem(os.environ, "DISPLAY", "")
    manager = base.BrowserManager(headless=False, display=DISPLAY)

    assert manager._prepare_display() is True
    assert manager.headless is False
    assert manager.display == DISPLAY
    assert manager.display_reason is None
    assert os.environ["DISPLAY"] == DISPLAY


# ---------------------------------------------------------------------------
# SingletonLock — a rebuilt container must not inherit a dead process's lock
# ---------------------------------------------------------------------------
# Found while verifying §T27: the first headed scan in the new container died with
# "The profile appears to be in use by another Chromium process (119) on another
# computer", because `browser_profile/SingletonLock` still pointed at the *previous*
# container's hostname. Every `docker compose up` mints a new hostname, so without this
# cleanup a headed scan could never start again after any rebuild.

def _lock(profile_dir: Path, target: str) -> Path:
    link = profile_dir / "SingletonLock"
    link.symlink_to(target)
    return link


def test_a_lock_from_another_host_is_stale(tmp_path):
    _lock(tmp_path, "25fdf5a59826-119")

    assert base.stale_profile_lock(str(tmp_path)) == "25fdf5a59826-119"
    assert base.clear_stale_profile_lock(str(tmp_path)) == "25fdf5a59826-119"
    assert not (tmp_path / "SingletonLock").exists()


def test_a_lock_held_by_a_live_process_here_is_kept(tmp_path, monkeypatch):
    monkeypatch.setattr(base, "_pid_is_alive", lambda pid: True)
    link = _lock(tmp_path, f"{socket.gethostname()}-119")

    assert base.clear_stale_profile_lock(str(tmp_path)) == ""
    assert link.is_symlink()


def test_a_lock_from_a_dead_process_on_this_host_is_stale(tmp_path, monkeypatch):
    monkeypatch.setattr(base, "_pid_is_alive", lambda pid: False)
    _lock(tmp_path, f"{socket.gethostname()}-119")

    assert base.clear_stale_profile_lock(str(tmp_path)) == f"{socket.gethostname()}-119"
    assert not (tmp_path / "SingletonLock").exists()


def test_an_unlocked_profile_has_nothing_to_clear(tmp_path):
    assert base.stale_profile_lock(str(tmp_path)) == ""
    assert base.clear_stale_profile_lock(str(tmp_path)) == ""
    assert base.clear_stale_profile_lock(None) == ""


def test_the_browser_manager_clears_a_stale_lock_before_a_headed_launch(tmp_path, monkeypatch, capsys):
    _probe(monkeypatch, live=True)
    _lock(tmp_path, "25fdf5a59826-119")
    manager = base.BrowserManager(headless=False, profile_dir=str(tmp_path), display=DISPLAY)

    assert manager._prepare_display() is True
    assert not (tmp_path / "SingletonLock").exists()
    assert "cleared a stale Chromium profile lock" in capsys.readouterr().out


# ---------------------------------------------------------------------------
# POST /api/scan — answers the actual mode, and starts the scan anyway
# ---------------------------------------------------------------------------

async def _noop_scan():
    return {"status": "completed"}


def _capture_scan(monkeypatch):
    """Record the kwargs `/api/scan` hands to `worker.run_scan` (no scan runs)."""
    captured = {}

    def fake_run_scan(**kwargs):
        captured.update(kwargs)
        return _noop_scan()

    monkeypatch.setattr(worker, "run_scan", fake_run_scan)
    return captured


def test_api_scan_starts_headless_and_says_why(monkeypatch):
    _probe(monkeypatch, live=False)
    captured = _capture_scan(monkeypatch)

    body = asyncio.run(app.api_trigger_scan(BackgroundTasks(), headed=True, allow_captcha=True))

    assert body["status"] == "started"
    assert body["headed"] is False               # (a) the actual mode, not the request
    assert body["requested_headed"] is True
    assert body["reason"] == "no-display"
    assert "running headless" in body["message"]
    # (d) the scan is still started -- a missing display can no longer fail a run.
    assert captured["headless"] is True
    assert captured["display"] is None


def test_api_scan_honours_headed_when_the_display_is_live(monkeypatch):
    _probe(monkeypatch, live=True)
    captured = _capture_scan(monkeypatch)

    body = asyncio.run(app.api_trigger_scan(BackgroundTasks(), headed=True, allow_captcha=True))

    assert body["headed"] is True
    assert body["reason"] is None
    assert body["message"] == "Scan initiated in background."
    assert captured["headless"] is False
    assert captured["display"] == DISPLAY


# ---------------------------------------------------------------------------
# GET /api/scan/status — the UI needs the capability, not the config value
# ---------------------------------------------------------------------------

def test_api_status_reports_an_unavailable_display(temp_db, monkeypatch):
    _probe(monkeypatch, live=False)

    body = asyncio.run(app.api_scan_status())

    assert body["display_available"] is False    # (c) container: no Xvfb
    assert body["display"] == DISPLAY            # config value is still reported


def test_api_status_reports_a_live_display(temp_db, monkeypatch):
    _probe(monkeypatch, live=True)

    body = asyncio.run(app.api_scan_status())

    assert body["display_available"] is True


# ---------------------------------------------------------------------------
# Proxy egress is opt-in per browser context (TASKS.md §T45)
# ---------------------------------------------------------------------------
# `PROXY_URL` used to be a *global* switch: `BrowserManager` fell back to
# `config.PROXY_URL` whenever the caller did not pass `proxy_url`, and no caller
# ever passes one -- so setting it routed every platform through the proxy,
# including the six that need direct egress. `worker.run_scan()` opens **one**
# context for the whole sweep (`async with BrowserManager(...)`), so a per-platform
# egress would need a second context, not a different default. The default is gone;
# the `proxy_url` parameter stays, so a future caller can opt in explicitly.
#
# The launch log used to print the full URL, which put
# `socks5://user:password@host:port` into `docker logs` on every sweep. The proxy
# branch still announces that a proxy was used -- redacted -- because "was the
# proxy applied?" is the one question that log line has to answer; the else-branch
# that announced a direct connection on every single launch is gone.
#
# `launch_persistent_context` is replaced with a recorder, so these three tests
# assert the *kwargs Chromium would receive* without starting a browser (the same
# reason `_probe()` replaces the socket probe: the suite must not depend on this
# host having a proxy, a display or a Chromium download).

PROXY_WITH_CREDENTIALS = "socks5://proxyuser:proxypass@proxy.internal:1080"


class _FakeContext:
    async def add_init_script(self, _script):
        return None

    async def close(self):
        return None


class _FakeChromium:
    def __init__(self, seen: dict):
        self._seen = seen

    async def launch_persistent_context(self, **kwargs):
        self._seen.update(kwargs)
        return _FakeContext()


class _FakePlaywright:
    def __init__(self, seen: dict):
        self.chromium = _FakeChromium(seen)

    async def stop(self):
        return None


class _FakePlaywrightManager:
    def __init__(self, seen: dict):
        self._fake = _FakePlaywright(seen)

    async def start(self):
        return self._fake


@pytest.fixture()
def launch_kwargs(monkeypatch) -> dict:
    """What `launch_persistent_context()` is called with; no Chromium is started."""
    seen: dict = {}
    # `base.__aenter__` does `from playwright.async_api import async_playwright` at
    # call time, so patching the module attribute is enough.
    monkeypatch.setattr(playwright_api, "async_playwright", lambda: _FakePlaywrightManager(seen))
    return seen


def _launch(manager: base.BrowserManager) -> None:
    """Enter and exit the manager exactly as `async with` does in `worker.run_scan`."""

    async def scenario():
        async with manager:
            return True

    assert asyncio.run(scenario()) is True, "the fake launch must not fall into the except branch"


def test_no_proxy_is_applied_from_config_by_default(monkeypatch, launch_kwargs):
    """A config value alone must not route the browser: egress is per context (§T45)."""
    # `raising=False` because §T45 removes `base.PROXY_URL` from the imports: on the
    # parent shape the name exists and is what the fallback reads, so this test fails
    # there for exactly the reason it exists.
    monkeypatch.setattr(config, "PROXY_URL", PROXY_WITH_CREDENTIALS, raising=False)
    monkeypatch.setattr(base, "PROXY_URL", PROXY_WITH_CREDENTIALS, raising=False)

    manager = base.BrowserManager(headless=True)          # no explicit proxy_url
    _launch(manager)

    assert manager.proxy_url == ""
    assert "proxy" not in launch_kwargs


def test_proxy_credentials_are_redacted_in_the_launch_log(launch_kwargs, capsys):
    """`docker logs` may say a proxy was used, never what its password is."""
    manager = base.BrowserManager(headless=True, proxy_url=PROXY_WITH_CREDENTIALS)
    _launch(manager)

    out = capsys.readouterr().out

    assert "proxyuser" not in out
    assert "proxypass" not in out
    assert PROXY_WITH_CREDENTIALS not in out
    # ...but the reader can still tell that a proxy was applied, and to which host.
    assert "[PROXY] Routing browser through proxy:" in out
    assert "socks5://***:***@proxy.internal:1080" in out
    # The browser itself still gets the real URL -- only the log is redacted.
    assert launch_kwargs["proxy"] == {"server": PROXY_WITH_CREDENTIALS}


def test_the_direct_connection_is_not_announced_on_every_launch(launch_kwargs, capsys):
    """The default path says nothing: a line that fires on every launch carries no news."""
    manager = base.BrowserManager(headless=True)
    _launch(manager)

    out = capsys.readouterr().out

    assert "No PROXY_URL set" not in out
    assert "[PROXY]" not in out
    assert "proxy" not in launch_kwargs