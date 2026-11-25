"""Regression tests for the scan lock and the `scan_runs` lifecycle.

Two failures combined to make the UI report "a scan is already running" forever:

  * `run_scan` had no `try/finally`, so any escaping error left the module-level
    `IS_SCAN_RUNNING` flag set for the life of the API process;
  * a killed process left its `scan_runs` row on 'running' with nobody to close
    it, so the UI kept rendering an active scan that could never advance.

Every test runs against a throwaway SQLite file.

Run from the repo root: `uv run pytest python_app/tests -q`
"""
import asyncio

import pytest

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


class ExplodingBrowser:
    """Stands in for BrowserManager: fails the moment a scan opens the browser."""

    def __init__(self, *args, **kwargs):
        self.args = args

    async def __aenter__(self):
        raise RuntimeError("browser exploded")

    async def __aexit__(self, *exc_info):
        return False


def _scan_statuses():
    with database.get_connection() as conn:
        rows = conn.execute("SELECT status FROM scan_runs ORDER BY id").fetchall()
    return [row["status"] for row in rows]


def _offline_scan(monkeypatch):
    monkeypatch.setattr(worker, "BrowserManager", ExplodingBrowser)
    # Keep the test offline: the real one queries a live FX rate.
    monkeypatch.setattr(worker, "update_exchange_rate", lambda: 0.062)


def test_crash_releases_the_lock_and_closes_the_run_row(temp_db, monkeypatch):
    _offline_scan(monkeypatch)

    result = asyncio.run(worker.run_scan(platform_filter="mercari"))

    assert result["status"] == "failed"
    assert "browser exploded" in result["error"]
    # The original bug: this stayed True, so every later scan got 409 "busy".
    assert worker.IS_SCAN_RUNNING is False
    assert _scan_statuses() == ["failed"]


def test_a_later_scan_is_not_blocked_after_a_crash(temp_db, monkeypatch):
    _offline_scan(monkeypatch)

    asyncio.run(worker.run_scan())
    second = asyncio.run(worker.run_scan())

    assert second["status"] != "busy", second


def test_busy_guard_still_rejects_a_concurrent_scan(temp_db):
    worker.IS_SCAN_RUNNING = True
    try:
        assert asyncio.run(worker.run_scan())["status"] == "busy"
    finally:
        worker.IS_SCAN_RUNNING = False


def test_reap_stale_scans_closes_orphaned_running_rows(temp_db):
    with database.get_connection() as conn:
        conn.execute("INSERT INTO scan_runs (platform, status) VALUES ('all', 'running')")
        conn.execute("INSERT INTO scan_runs (platform, status) VALUES ('all', 'completed')")

    assert database.reap_stale_scans("unit test") == 1

    assert _scan_statuses() == ["abandoned", "completed"]
    with database.get_connection() as conn:
        log = conn.execute(
            "SELECT error_log FROM scan_runs ORDER BY id LIMIT 1"
        ).fetchone()["error_log"]
    assert "unit test" in log


# ---------------------------------------------------------------------------
# Per-target error persistence (§T29). Before this the only error_log write was
# `record_scan_end()`, so a killed sweep kept nothing but the reaper's note.
# ---------------------------------------------------------------------------
def _error_log(run_id):
    with database.get_connection() as conn:
        row = conn.execute(
            "SELECT error_log FROM scan_runs WHERE id = ?", (run_id,)
        ).fetchone()
    return row[0] or ""


def test_per_target_error_survives_a_reaper_pass(temp_db):
    run_id = database.record_scan_start(platform="rakuten")
    database.append_scan_error(run_id, "Failed https://example.test/x: 503")

    database.reap_stale_scans("process restarted")

    log = _error_log(run_id)
    assert "Failed https://example.test/x: 503" in log
    assert "[reaper] process restarted" in log


def test_append_scan_error_stops_at_the_cap(temp_db):
    run_id = database.record_scan_start(platform="all")
    for index in range(200):
        database.append_scan_error(run_id, f"line {index}", cap=100)

    log = _error_log(run_id)

    assert len(log) <= 100
    assert log.startswith("line 0")


def test_append_scan_error_is_silent_for_an_unknown_run(temp_db):
    database.append_scan_error(9999, "no such run")  # must not raise


class _FakeBrowser:
    """BrowserManager stand-in that hands the loop a context and does nothing."""

    def __init__(self, *args, **kwargs):
        pass

    async def __aenter__(self):
        return object()

    async def __aexit__(self, *exc_info):
        return False


def test_a_per_target_failure_reaches_the_run_row_before_the_scan_ends(temp_db, monkeypatch):
    """The 2026-10-31 Rakuten failure left no trace; a failure must now be on disk."""
    async def explode(*args, **kwargs):
        raise RuntimeError("rakuten said no")

    targets = [{
        "id": 1,
        "platform": "mercari",
        "url": "https://example.test/x",
        "brand_name": "Mihara Yasuhiro",
    }]
    monkeypatch.setattr(worker, "BrowserManager", _FakeBrowser)
    monkeypatch.setattr(worker, "get_targets", lambda **kwargs: list(targets))
    monkeypatch.setattr(worker, "update_exchange_rate", lambda: 0.062)
    monkeypatch.setattr(worker, "scrape_mercari", explode)
    monkeypatch.setattr(worker, "polite_sleep", lambda *a, **k: asyncio.sleep(0))

    result = asyncio.run(worker.run_scan(platform_filter="mercari"))

    assert result["status"] == "completed_with_warnings"
    assert "rakuten said no" in _error_log(result["run_id"])


def test_rescan_keeps_previously_enriched_detail_fields(temp_db):
    """A re-scan that sees no condition/size must not wipe the ones we have.

    Mercari search cards never carry condition/size, so a plain overwrite erased
    whatever the item-page enrichment had recovered on an earlier scan.
    """
    database.upsert_listing(
        item_key="mercari:m1", platform="mercari", brand_name="la defence",
        title="レースアップブーツ", price=13800, item_url="https://jp.mercari.com/item/m1",
        image_url="https://static.mercdn.net/m1.jpg", condition="未使用に近い", size="M",
        category="長袖", posted_at="2026/10/01 10:00", seller_name="きた",
        original_price=19800, japanese_title="レースアップブーツ",
    )
    # Next scan: only the card-level fields are known again.
    database.upsert_listing(
        item_key="mercari:m1", platform="mercari", brand_name="la defence",
        title="レースアップブーツ", price=12800, item_url="https://jp.mercari.com/item/m1",
    )

    with database.get_connection() as conn:
        row = conn.execute("SELECT * FROM listings WHERE item_key = 'mercari:m1'").fetchone()

    assert row["price"] == 12800  # prices still track the live value
    assert row["condition"] == "未使用に近い"
    assert row["size"] == "M"
    assert row["category"] == "長袖"
    assert row["seller_name"] == "きた"
    assert row["posted_at"] == "2026/10/01 10:00"
    assert row["original_price"] == 19800
    assert row["image_url"] == "https://static.mercdn.net/m1.jpg"
