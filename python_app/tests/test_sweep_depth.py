"""Sweep depth and the incremental stop (TASKS.md sections T13.2 and T13.5).

Two things made the stores other than Mercari/Rakuten look thin: the walk stopped
after the shared 5 pages whatever the platform was, and a repeat sweep re-read every
page of every target only for `upsert_listing` to discard the repeats. This module
covers the pieces around the walk (`base.paginate()` itself is pinned in
`test_pagination.py`):

- `config.max_pages_for()` -- a real per-platform budget, env override, hard ceiling;
- `database.get_known_item_keys()` -- the read-only key lookup the stop is fed from;
- `worker.known_keys_for_scan()` -- which platforms get a set, and `FULL_RESWEEP=1`;
- `worker.should_full_resweep()` -- the daemon's once-a-day exhaustive sweep;
- `worker.run_scan()` -- the set actually reaches the scrapers, and the daemon's
  `full_resweep=True` reaches the walk.

No network, no browser: the browser context, the FX rate and every scraper are
stubbed, and the DB is a throwaway file per test.
"""
import asyncio

import pytest

import config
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


class _FakeBrowser:
    """BrowserManager stand-in that hands the loop a context and does nothing."""

    def __init__(self, *args, **kwargs):
        pass

    async def __aenter__(self):
        return object()

    async def __aexit__(self, *exc_info):
        return False

# ---------------------------------------------------------------------------
# config: the page budget
# ---------------------------------------------------------------------------

def test_marketplace_defaults_walk_deeper_than_the_shared_cap(monkeypatch):
    from config import max_pages_for

    for name in ("MAX_PAGES_RAKUTEN", "MAX_PAGES_MERCARI", "MAX_PAGES_KINDAL"):
        monkeypatch.delenv(name, raising=False)

    assert max_pages_for("rakuten") == config.DEFAULT_MAX_PAGES_BY_PLATFORM["rakuten"] > 5
    assert max_pages_for("mercari") == config.DEFAULT_MAX_PAGES_BY_PLATFORM["mercari"] > 5
    # The stores that never advertised many pages keep the shared cap, so a sweep
    # does not balloon just because the marketplaces went deeper.
    for platform in ("kindal", "trefac", "vector_park", "bazzstore"):
        assert max_pages_for(platform) == config.MAX_PAGES_PER_TARGET


def test_env_override_wins_and_is_capped(monkeypatch):
    from config import MAX_PAGES_CEILING, max_pages_for

    monkeypatch.setenv("MAX_PAGES_RAKUTEN", "7")
    assert max_pages_for("rakuten") == 7
    monkeypatch.setenv("MAX_PAGES_RAKUTEN", "100000")
    assert max_pages_for("rakuten") == MAX_PAGES_CEILING
    # Junk falls back to the platform default rather than crashing a sweep.
    monkeypatch.setenv("MAX_PAGES_RAKUTEN", "many")
    assert max_pages_for("rakuten") == config.DEFAULT_MAX_PAGES_BY_PLATFORM["rakuten"]


def test_padding_and_kept_budgets_have_safe_defaults():
    assert config.PADDING_TAIL_RATIO == 0.2
    assert config.PADDING_TAIL_MIN_PAGES >= 2, "a thin page 1 must never stop a target"
    assert config.MAX_KEPT_PER_TARGET == 0, "0 = unlimited by default"


# ---------------------------------------------------------------------------
# database: the known-key lookup
# ---------------------------------------------------------------------------

def test_known_item_keys_are_read_per_platform(temp_db):
    for key, platform in (("kindal:a", "kindal"), ("kindal:b", "kindal"), ("rakuten:z", "rakuten")):
        database.upsert_listing(
            item_key=key, platform=platform, brand_name="Mihara Yasuhiro", title="t",
            price=1000, item_url=f"https://example.test/{key}",
        )

    assert database.get_known_item_keys("kindal") == {"kindal:a", "kindal:b"}
    assert database.get_known_item_keys("rakuten") == {"rakuten:z"}
    assert database.get_known_item_keys() == {"kindal:a", "kindal:b", "rakuten:z"}
    assert database.get_known_item_keys("bazzstore") == set()
    # A truncated read can only make the stop less eager, never wrong.
    assert len(database.get_known_item_keys("kindal", limit=1)) == 1


def test_known_item_keys_swallow_a_missing_table(monkeypatch):
    import sqlite3

    class _Broken:
        def __enter__(self):
            raise sqlite3.OperationalError("no such table: listings")

        def __exit__(self, *_exc):
            return False

    monkeypatch.setattr(database, "get_connection", lambda: _Broken())

    assert database.get_known_item_keys("kindal") == set()


# ---------------------------------------------------------------------------
# worker: which platforms get a set, and FULL_RESWEEP
# ---------------------------------------------------------------------------

def _target(platform, target_id=1):
    return {"id": target_id, "platform": platform, "url": f"https://example.test/{platform}"}


def test_known_keys_cover_the_paginated_platforms_only(monkeypatch):
    seen = []

    def _keys(platform=None, limit=None):
        seen.append(platform)
        return {f"{platform}:k"}

    monkeypatch.setattr(worker, "get_known_item_keys", _keys)

    known = worker.known_keys_for_scan(
        [_target("rakuten"), _target("mercari"), _target("kindal"), _target("ragtag")],
        full_resweep=False,
    )

    # Mercari pages through its own token hook; ragtag is parked and never scanned.
    assert sorted(seen) == ["kindal", "rakuten"]
    assert known == {"rakuten": {"rakuten:k"}, "kindal": {"kindal:k"}}


def test_known_keys_are_dropped_when_nothing_is_stored(monkeypatch):
    monkeypatch.setattr(worker, "get_known_item_keys", lambda platform=None, limit=None: set())

    assert worker.known_keys_for_scan([_target("kindal")], full_resweep=False) == {}


def test_full_resweep_reads_no_keys_at_all(monkeypatch):
    def _boom(*_args, **_kwargs):
        raise AssertionError("a full resweep must not read any known keys")

    monkeypatch.setattr(worker, "get_known_item_keys", _boom)
    assert worker.known_keys_for_scan([_target("kindal")], full_resweep=True) == {}

    # The env default is what the CLI and the API path use.
    monkeypatch.setattr(worker, "FULL_RESWEEP", True)
    assert worker.known_keys_for_scan([_target("kindal")]) == {}


def test_run_scan_hands_each_paginating_scraper_its_own_key_set(temp_db, monkeypatch):
    seen = {}

    def _fake_scraper(platform):
        async def _run(_context, url, brand_name="", brand_aliases=None, known_keys=None):
            seen[platform] = known_keys
            return []
        return _run

    for platform in ("rakuten", "kindal", "trefac", "vector_park", "bazzstore"):
        monkeypatch.setattr(worker, f"scrape_{platform}", _fake_scraper(platform))

    monkeypatch.setattr(worker, "BrowserManager", _FakeBrowser)
    monkeypatch.setattr(worker, "update_exchange_rate", lambda: 0.062)
    monkeypatch.setattr(worker, "polite_sleep", lambda *a, **k: asyncio.sleep(0))
    monkeypatch.setattr(
        worker,
        "get_targets",
        lambda **kwargs: [_target("rakuten"), _target("kindal"), _target("trefac")],
    )
    monkeypatch.setattr(
        worker, "get_known_item_keys", lambda platform=None, limit=None: {f"{platform}:stored"}
    )
    monkeypatch.setattr(worker, "FULL_RESWEEP", False)

    asyncio.run(worker.run_scan())

    assert seen == {
        "rakuten": {"rakuten:stored"},
        "kindal": {"kindal:stored"},
        "trefac": {"trefac:stored"},
    }


# ---------------------------------------------------------------------------
# worker: the daemon's once-a-day full resweep
# ---------------------------------------------------------------------------

def test_should_full_resweep_is_a_counted_cadence_not_a_calendar_day():
    """§T78 rewrote this rule: the cadence is a COUNT of sweeps, read from `scan_runs`.

    Pre-§T78 it was `last_full_sweep != today` (one full sweep per calendar day, held in
    the process). At a 6-hour interval that made every sweep of a day after the first
    incremental for no reason, and a restart reset it -- so a container restarted often
    made *every* sweep full. The defaults (7 days at 6 h) mean every 28th sweep is full;
    `test_scan_schedule.py::test_every_nth_sweep_is_a_full_resweep` walks the sequence.
    """
    import scan_schedule as schedule

    cadence = schedule.Cadence(interval_hours=6, full_resweep_every_days=7)
    # 27 cheap sweeps since the last full one -> this one is the 28th, so it is full.
    # That is what stops a price drop or a sold flag from freezing.
    assert worker.should_full_resweep(27, cadence) is True
    # The sweeps between are cheap...
    assert worker.should_full_resweep(1, cadence) is False
    assert worker.should_full_resweep(26, cadence) is False
    # A different cadence moves the count with it (2 days at 6 h = every 8th sweep).
    fast = schedule.Cadence(interval_hours=6, full_resweep_every_days=2)
    assert worker.should_full_resweep(6, fast) is False
    assert worker.should_full_resweep(7, fast) is True
    # A fresh database's first sweep is FULL, and that is `plan_on_boot`'s decision (no
    # history at all), covered in `test_scan_schedule.py`.


def test_should_full_resweep_once_a_day():
    """The old signature must not silently answer for an hour-of-day any more."""
    import inspect

    params = list(inspect.signature(worker.should_full_resweep).parameters)
    assert params[0] == "sweeps_since_full"
    assert "today" not in params


def test_run_scan_full_resweep_flag_wins_over_the_env(temp_db, monkeypatch):
    """`full_resweep=True` from the daemon must disarm the stop for that one sweep."""
    seen = {}

    async def _run(_context, url, brand_name="", brand_aliases=None, known_keys=None):
        seen["kindal"] = known_keys
        return []

    monkeypatch.setattr(worker, "scrape_kindal", _run)
    monkeypatch.setattr(worker, "BrowserManager", _FakeBrowser)
    monkeypatch.setattr(worker, "update_exchange_rate", lambda: 0.062)
    monkeypatch.setattr(worker, "polite_sleep", lambda *a, **k: asyncio.sleep(0))
    monkeypatch.setattr(worker, "get_targets", lambda **kwargs: [_target("kindal")])

    def _boom(*_args, **_kwargs):
        raise AssertionError("a full resweep must not read any known keys")

    monkeypatch.setattr(worker, "get_known_item_keys", _boom)
    # The env alone would arm the stop: that is the bug this flag exists to fix.
    monkeypatch.setattr(worker, "FULL_RESWEEP", False)

    asyncio.run(worker.run_scan(full_resweep=True))

    assert seen == {"kindal": None}
