"""The stored exchange rate: refreshed on every pull, aged in the UI (TASKS.md §T57).

The report was three words -- *"update currencies during every pull"* -- and it named a
real gap. Before this card the JPY rate was fetched from a place that only existed while a
dashboard tab was open (`App.tsx`'s `refreshExchangeRate`, on app load and after a scan).
`worker.run_scan()` did call `update_exchange_rate()`, but on the failure path that
function re-stored the *previous* value under a fresh `updated_at`, and it never recorded a
source -- so a rate nobody could refresh looked identical to one fetched a second ago. A
`docker compose` worker sweeping for days with no browser open therefore left the rate
frozen at whatever the last tab had fetched.

What "every pull" means here, precisely: **one sweep of `worker.run_scan()`** -- the
backend's own pull path, whether it is started from the daemon, the CLI or `POST /api/scan`.
It refreshes the rate before the browser opens and stores the result in `app_settings`, so
every client reads one rate instead of each browser caching its own.

Two properties are pinned, both by the named tests:

* `test_a_pull_updates_the_stored_exchange_rate` -- a pull moves the **stored**
  `updated_at`, with no dashboard anywhere. Before this card the marker moved on failure
  too, so a source outage counted as a successful refresh.
* `test_an_unreachable_rate_source_keeps_the_last_known_rate_and_marks_it_stale` -- an
  unreachable source keeps the last known good rate **and its timestamp**, says why, and
  reports `stale`. It never substitutes the fallback constant unlabelled; with nothing
  stored at all, the fallback is returned *as* `source: "fallback"` / `rate_known: False`.

No network: `urllib.request.urlopen` is replaced by a stub that either answers with a real
payload or raises, which is also what lets the failure test be deterministic.

Run from the repo root: `docker build --target test -t furugiya-test . && docker run --rm furugiya-test`
"""
import asyncio
import json
import urllib.error
from datetime import UTC, datetime, timedelta

import pytest

import app as app_module
import database
import worker


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    """Point the whole database layer at a per-test SQLite file."""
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


class _Answer:
    """`urllib.request.urlopen` stand-in: returns a JPY payload, or raises."""

    def __init__(self, payload=None, error: Exception = None):
        self.payload = payload
        self.error = error
        self.calls = 0

    def __call__(self, request, timeout=None):
        self.calls += 1
        if self.error is not None:
            raise self.error
        body = json.dumps(self.payload).encode("utf-8")

        class _Response:
            def read(self_inner):
                return body

            def __enter__(self_inner):
                return self_inner

            def __exit__(self_inner, *exc_info):
                return False

        return _Response()


def _stub_fetch(monkeypatch, payload=None, error: Exception = None) -> _Answer:
    answer = _Answer(payload=payload, error=error)
    monkeypatch.setattr("urllib.request.urlopen", answer)
    return answer


class ExplodingBrowser:
    """Stands in for BrowserManager: fails the moment a scan opens the browser.

    Keeps the pull path under test (`run_scan` up to the FX refresh, which happens
    *before* the browser) while making sure no scraper or Chromium runs.
    """

    def __init__(self, *args, **kwargs):
        pass

    async def __aenter__(self):
        raise RuntimeError("browser exploded")

    async def __aexit__(self, *exc_info):
        return False


def _stored_row() -> dict:
    """The raw `app_settings` rows the UI reads, independent of the status helper."""
    with database.get_connection() as conn:
        rows = conn.execute(
            "SELECT key, value, updated_at FROM app_settings WHERE key LIKE 'jpy_hkd_rate%'"
        ).fetchall()
    return {row["key"]: {"value": row["value"], "updated_at": row["updated_at"]} for row in rows}


def _backdate_stored_rate(seconds: int) -> str:
    """Make the stored rate look `seconds` old. Returns the stamp written."""
    old = (datetime.now(UTC) - timedelta(seconds=seconds)).strftime("%Y-%m-%d %H:%M:%S")
    with database.get_connection() as conn:
        conn.execute(
            "UPDATE app_settings SET value = ?, updated_at = ? WHERE key = 'jpy_hkd_rate_updated'",
            (old, old),
        )
        conn.execute("UPDATE app_settings SET updated_at = ? WHERE key = 'jpy_hkd_rate'", (old,))
    return old


# ---------------------------------------------------------------------------
# test_a_pull_updates_the_stored_exchange_rate
# ---------------------------------------------------------------------------

def test_a_pull_updates_the_stored_exchange_rate(temp_db, monkeypatch):
    """One sweep refresh = the stored rate and its timestamp both move.

    No browser, no dashboard: `worker.run_scan()` is the pull, and what it writes is
    what every client reads. The first pull has nothing stored, the second finds the
    first's row, so this also pins that a pull *overwrites* rather than appends.
    """
    monkeypatch.setattr(worker, "BrowserManager", ExplodingBrowser)

    _stub_fetch(monkeypatch, payload={"rates": {"HKD": 0.0496}})
    first = asyncio.run(worker.run_scan(platform_filter="mercari"))

    # The browser still fails -- this card must not change scan behaviour -- but the
    # rate was refreshed *before* it, which is the whole point of "every pull".
    assert first["status"] == "failed", first
    row = _stored_row()
    assert row["jpy_hkd_rate"]["value"] == "0.0496"
    assert row["jpy_hkd_rate_source"]["value"] == "open.er-api"
    assert row["jpy_hkd_rate_pair"]["value"] == "JPY->HKD"

    # Age the stored rate, then pull again through the same path.
    _backdate_stored_rate(3 * 24 * 60 * 60)
    aged = database.get_exchange_rate_status("HKD")
    assert aged["age_seconds"] > 2 * 24 * 60 * 60, aged
    assert aged["stale"] is True, aged

    _stub_fetch(monkeypatch, payload={"rates": {"HKD": 0.0512}})
    asyncio.run(worker.run_scan(platform_filter="mercari"))

    fresh = database.get_exchange_rate_status("HKD")
    assert fresh["rate"] == pytest.approx(0.0512)
    assert fresh["age_seconds"] < 60, fresh
    assert fresh["stale"] is False, fresh
    assert fresh["source"] == "open.er-api", fresh
    # The age moved because the PULL moved it, not because anything was read.
    assert _stored_row()["jpy_hkd_rate_updated"]["value"] > aged["updated_at"]


def test_the_refresh_does_not_need_a_dashboard_request(temp_db, monkeypatch):
    """The rate is refreshed by the worker alone -- `GET /api/exchange-rate` never runs.

    This is the half the report complained about: before this card, a server with no
    dashboard open could not update the rate at all.
    """
    monkeypatch.setattr(worker, "BrowserManager", ExplodingBrowser)
    assert database.get_exchange_rate_status("HKD")["rate_known"] is False

    _stub_fetch(monkeypatch, payload={"rates": {"HKD": 0.0501}})
    asyncio.run(worker.run_scan(platform_filter="mercari"))

    stored = database.get_exchange_rate_status("HKD")
    assert stored["rate_known"] is True, stored
    assert stored["rate"] == pytest.approx(0.0501)

    # ... and the endpoint serves that same stored number, without the network.
    answer = _stub_fetch(monkeypatch, error=urllib.error.URLError("offline"))
    body = asyncio.run(app_module.api_exchange_rate())
    assert answer.calls == 0, "the read path must not fetch"
    assert body["rate"] == pytest.approx(0.0501)
    assert body["source"] == "open.er-api"
    assert body["stale"] is False


# ---------------------------------------------------------------------------
# test_an_unreachable_rate_source_keeps_the_last_known_rate_and_marks_it_stale
# ---------------------------------------------------------------------------

def test_an_unreachable_rate_source_keeps_the_last_known_rate_and_marks_it_stale(
    temp_db, monkeypatch
):
    """A source outage keeps the last good rate, its timestamp, and says so.

    The pre-§T57 failure path re-stored the previous value under a **fresh**
    `updated_at`, so an unreachable source made the rate look newly refreshed. Here the
    timestamp must stay exactly where it was, the rate must stay exactly what it was,
    and the failure must be recorded rather than swallowed.
    """
    monkeypatch.setattr(worker, "BrowserManager", ExplodingBrowser)

    # A good pull first: this is the "last known good" rate.
    _stub_fetch(monkeypatch, payload={"rates": {"HKD": 0.0496}})
    asyncio.run(worker.run_scan(platform_filter="mercari"))
    good = database.get_exchange_rate_status("HKD")
    assert good["rate"] == pytest.approx(0.0496)

    # Age it past the stale threshold, then pull into an unreachable source.
    _backdate_stored_rate(2 * 24 * 60 * 60)
    before = _stored_row()
    _stub_fetch(monkeypatch, error=urllib.error.URLError("Name or service not known"))
    asyncio.run(worker.run_scan(platform_filter="mercari"))

    kept = database.get_exchange_rate_status("HKD")
    assert kept["rate"] == pytest.approx(0.0496), "the last known good rate must be kept"
    assert kept["rate"] != database.FX_FALLBACK_JPY_HKD_RATE, "never the unlabelled fallback"
    assert kept["source"] == "open.er-api", "the provenance of the kept number is unchanged"
    assert kept["updated_at"] == before["jpy_hkd_rate_updated"]["value"], (
        "a failed pull must not move the timestamp it did not refresh"
    )
    assert kept["stale"] is True, kept
    assert kept["age_seconds"] > 24 * 60 * 60, kept
    assert "URLError" in (kept["error"] or ""), "the failure is recorded, not swallowed"


def test_the_worker_returns_the_kept_rate_instead_of_the_fallback(temp_db, monkeypatch):
    """`update_exchange_rate()` itself returns the kept number on failure."""
    database.store_exchange_rate("HKD", 0.0499, "open.er-api")
    _stub_fetch(monkeypatch, error=urllib.error.URLError("offline"))

    assert database.update_exchange_rate("HKD") == pytest.approx(0.0499)
    status = database.get_exchange_rate_status("HKD")
    assert status["source"] == "open.er-api"
    assert status["rate_known"] is True
    assert "offline" in (status["error"] or "")


def test_a_garbled_payload_is_a_failure_not_a_silent_fallback(temp_db, monkeypatch):
    """A source that answers with nonsense is treated exactly like an outage.

    The pre-§T57 reader did `float(rates.get("HKD", 0.0515))`, so a payload without an
    HKD rate *became the fallback constant* and was stored as if it were live.
    """
    database.store_exchange_rate("HKD", 0.0496, "open.er-api")

    _stub_fetch(monkeypatch, payload={"result": "error", "rates": {"USD": 0.0066}})
    assert database.update_exchange_rate("HKD") == pytest.approx(0.0496)

    _stub_fetch(monkeypatch, payload={"rates": {"HKD": 51.5}})  # outside the HKD band
    assert database.update_exchange_rate("HKD") == pytest.approx(0.0496)

    _stub_fetch(monkeypatch, payload={"rates": {"HKD": "not-a-number"}})
    assert database.update_exchange_rate("HKD") == pytest.approx(0.0496)

    status = database.get_exchange_rate_status("HKD")
    assert status["rate"] == pytest.approx(0.0496)
    assert status["source"] == "open.er-api"
    assert status["error"], "each rejection is recorded"


def test_a_fresh_install_with_no_source_labels_the_fallback(temp_db, monkeypatch):
    """Nothing stored + nothing reachable = the constant, **labelled** as such.

    This is the one case the fallback constant is allowed to reach a client, and the
    status says so three ways (`source`, `rate_known`, `stale`) so the UI can render
    "no live rate" instead of a market number it cannot support.
    """
    _stub_fetch(monkeypatch, error=urllib.error.URLError("offline"))

    assert database.update_exchange_rate("HKD") == pytest.approx(database.FX_FALLBACK_JPY_HKD_RATE)
    status = database.get_exchange_rate_status("HKD")
    assert status["source"] == "fallback"
    assert status["rate_known"] is False
    assert status["stale"] is True
    assert status["updated_at"] is None
    assert status["error"]

    body = asyncio.run(app_module.api_exchange_rate())
    assert body["source"] == "fallback"
    assert body["rate_known"] is False
    assert body["stale"] is True


# ---------------------------------------------------------------------------
# The stored row is the ONE source every client reads (§T57 acceptance b)
# ---------------------------------------------------------------------------

def test_every_client_reads_the_same_stored_rate(temp_db):
    """Two independent readers agree, because they read one row."""
    database.store_exchange_rate("HKD", 0.0496, "open.er-api")

    body = asyncio.run(app_module.api_exchange_rate())
    status = database.get_exchange_rate_status("HKD")
    assert body["rate"] == status["rate"] == pytest.approx(0.0496)
    assert body["updated_at"] == status["updated_at"]
    assert body["age_seconds"] == status["age_seconds"]
    assert body["source"] == status["source"] == "open.er-api"


def test_a_second_target_keeps_its_own_row_and_does_not_touch_hkd(temp_db):
    """The pair is part of the key, so USD cannot overwrite HKD's number or timestamp."""
    database.store_exchange_rate("HKD", 0.0496, "open.er-api")
    hkd = database.get_exchange_rate_status("HKD")

    database.store_exchange_rate("USD", 0.0066, "open.er-api")

    assert database.get_exchange_rate_status("HKD")["rate"] == pytest.approx(0.0496)
    assert database.get_exchange_rate_status("HKD")["updated_at"] == hkd["updated_at"]
    assert database.get_exchange_rate_status("USD")["rate"] == pytest.approx(0.0066)

    body = asyncio.run(app_module.api_exchange_rate(target="USD"))
    assert body["target"] == "USD"
    assert body["rates"] == {"USD": pytest.approx(0.0066)}
    assert "rate" not in body, "the legacy `rate` field is the HKD number only"


def test_the_stored_row_survives_a_restart(temp_db):
    """The rate is a database row, not process memory, so a restart cannot lose it."""
    database.store_exchange_rate("HKD", 0.0496, "open.er-api")
    stamped = database.get_exchange_rate_status("HKD")["updated_at"]

    again = database.get_exchange_rate_status("HKD")
    assert again["rate"] == pytest.approx(0.0496)
    assert again["updated_at"] == stamped
    assert again["source"] == "open.er-api"


def test_the_api_force_refresh_runs_the_same_pull_and_reports_the_age(temp_db, monkeypatch):
    """`?force_refresh=true` is the UI's convenience path, on the worker's own function."""
    database.store_exchange_rate("HKD", 0.0400, "open.er-api")
    with database.get_connection() as conn:
        conn.execute(
            "UPDATE app_settings SET updated_at = '2026-01-01 00:00:00' "
            "WHERE key = 'jpy_hkd_rate_updated'"
        )

    _stub_fetch(monkeypatch, payload={"rates": {"HKD": 0.0496}})
    body = asyncio.run(app_module.api_exchange_rate(force_refresh=True))

    assert body["rate"] == pytest.approx(0.0496)
    assert body["updated_at"] != "2026-01-01 00:00:00"
    assert body["age_seconds"] is not None and body["age_seconds"] < 60
    assert body["stale"] is False


def test_the_status_of_a_rate_older_than_the_threshold_is_stale(temp_db):
    """The age is the timestamp's, and `stale` is computed from it in one place."""
    database.store_exchange_rate("HKD", 0.0496, "open.er-api")
    assert database.get_exchange_rate_status("HKD")["stale"] is False

    _backdate_stored_rate(database.FX_STALE_AFTER_SECONDS + 60)
    aged = database.get_exchange_rate_status("HKD")
    assert aged["rate"] == pytest.approx(0.0496)
    assert aged["stale"] is True
    assert aged["age_seconds"] > database.FX_STALE_AFTER_SECONDS