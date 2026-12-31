"""Retention windows for everything the tracker stores (TASKS.md §T13.7 and §T15).

`retention.run_retention_cleanup()` runs on **every API boot**, at daemon start and after
every daemon scan. It deletes whatever was first seen longer ago than the window, so the
window also decides whether a deep backfill's yield survives a restart. It used to be a
hardcoded 30 days -- 1,047 of the stored 15,913 rows were already past it -- and is now
`config.LISTING_RETENTION_DAYS` (env `LISTING_RETENTION_DAYS`, 180 by default, clamped
to >= 1).

The same pass also has to keep the rest of the footprint bounded, because a listing prune
on its own leaves debris behind:

- `price_history` rows whose listing is gone (7 such orphans existed in the live DB, left
  by inserts made while `PRAGMA foreign_keys` was off);
- `viewed_items` rows for listings that are gone -- that table has no FK at all, so every
  pruned listing used to leave a viewed flag the UI still counted;
- `scan_runs` older than `SCAN_RUN_RETENTION_DAYS` (90 by default, 16 were already older
  than 30 days);
- `data/triage/` probe dumps older than `TRIAGE_RETENTION_DAYS` (14 by default);
- and a VACUUM when anything was actually removed, so the file on disk shrinks.

§T42 added the sixth table: `notifier_log` is pruned on the same pass
(`NOTIFIER_LOG_RETENTION_DAYS`, 90) and pruning is what re-arms a dedupe key, so the two
tests at the bottom go through `run_retention_cleanup()` rather than calling the purge
directly. Before them, every case here asserted `notifier_log: 0` against a table no test
had ever put a row in.

Run from the repo root: `uv run pytest python_app/tests -q`
"""
import importlib
import os
import sqlite3
import time
from pathlib import Path
from typing import Optional

import pytest

import config
from conftest import TEST_USER_ID, seed_test_users
import database
import retention
import worker


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    # §T193: the per-user tables reference `users(id)`, so a test that writes one
    # needs that row; `seed_test_users()` inserts the two test accounts.
    seed_test_users()
    return db_file


@pytest.fixture(autouse=True)
def isolated_triage_dir(tmp_path, monkeypatch):
    """Point the triage window at a throwaway directory for every test.

    `retention.TRIAGE_DIR` is read at call time, so without this a cleanup test would
    prune (or count) the real `python_app/data/triage/` dumps.
    """
    triage = tmp_path / "triage"
    triage.mkdir()
    monkeypatch.setattr(retention, "TRIAGE_DIR", triage)
    return triage



def _seed(item_key: str, age_days: int) -> None:
    """Store one listing, then backdate `first_seen_at` by `age_days` days."""
    database.upsert_listing(
        item_key=item_key,
        platform="mercari",
        brand_name="la defence",
        title=item_key,
        price=1000,
        item_url=f"https://example.test/{item_key}",
    )
    with database.get_connection() as conn:
        conn.execute(
            "UPDATE listings SET first_seen_at = datetime('now', ?) WHERE item_key = ?",
            (f"-{age_days} days", item_key),
        )


def _kept_keys() -> set:
    with database.get_connection() as conn:
        return {r["item_key"] for r in conn.execute("SELECT item_key FROM listings")}


def _seed_price_history(item_key: str, old_price: int = 2000, new_price: int = 1000) -> None:
    """One price-drop row for a listing that exists (this connection enforces the FK)."""
    with database.get_connection() as conn:
        conn.execute(
            "INSERT INTO price_history (item_key, old_price, new_price) VALUES (?, ?, ?)",
            (item_key, old_price, new_price),
        )


def _seed_orphan_price_history(item_key: str) -> None:
    """A price row with no listing behind it, the way the pre-FK inserts left it.

    `get_connection()` turns `PRAGMA foreign_keys` on, which would reject this insert, so
    the row goes in over a bare connection -- the same state the live DB was found in
    (7 such rows on 2026-10-28).
    """
    conn = sqlite3.connect(str(database.DB_PATH))
    try:
        conn.execute(
            "INSERT INTO price_history (item_key, old_price, new_price) VALUES (?, 2000, 1000)",
            (item_key,),
        )
        conn.commit()
    finally:
        conn.close()


def _seed_scan_run(age_days: int, platform: str = "mercari") -> int:
    """One scan-history row that started `age_days` days ago; returns its id."""
    with database.get_connection() as conn:
        cursor = conn.execute(
            "INSERT INTO scan_runs (platform, started_at, completed_at, status) "
            "VALUES (?, datetime('now', ?), datetime('now', ?), 'completed')",
            (platform, f"-{age_days} days", f"-{age_days} days"),
        )
        return cursor.lastrowid


def _price_history_keys() -> set:
    with database.get_connection() as conn:
        return {r["item_key"] for r in conn.execute("SELECT item_key FROM price_history")}


def _scan_run_ids() -> set:
    with database.get_connection() as conn:
        return {r["id"] for r in conn.execute("SELECT id FROM scan_runs")}


def _touch(path: Path, age_days: int) -> Path:
    """Backdate a file or directory so the mtime sweep sees it as `age_days` old."""
    stamp = time.time() - (age_days * 86400)
    os.utime(path, (stamp, stamp))
    return path


def test_default_window_is_180_days():
    assert config.LISTING_RETENTION_DAYS == 180
    # `database` re-exports the same value, so old callers keep working.
    assert database.LISTING_RETENTION_DAYS == config.LISTING_RETENTION_DAYS


def test_scan_run_and_triage_defaults():
    assert config.SCAN_RUN_RETENTION_DAYS == 90
    assert config.TRIAGE_RETENTION_DAYS == 14
    assert config.RETENTION_VACUUM is True


@pytest.fixture()
def reload_config_with(monkeypatch):
    """Reload `config` with one env var set, then restore the module and the env."""
    saved: dict = {}

    def _reload(var: str, value: str):
        if var not in saved:
            saved[var] = os.environ.get(var)
        monkeypatch.setenv(var, value)
        try:
            return getattr(importlib.reload(config), var)
        finally:
            original = saved[var]
            if original is None:
                monkeypatch.delenv(var, raising=False)
            else:
                monkeypatch.setenv(var, original)
            importlib.reload(config)

    return _reload


def test_retention_window_is_env_overridable(reload_config_with):
    assert reload_config_with("LISTING_RETENTION_DAYS", "365") == 365


def test_a_typo_cannot_empty_the_table(reload_config_with):
    assert reload_config_with("LISTING_RETENTION_DAYS", "0") == 1


def test_scan_run_and_triage_windows_are_env_overridable(reload_config_with):
    assert reload_config_with("SCAN_RUN_RETENTION_DAYS", "30") == 30
    assert reload_config_with("TRIAGE_RETENTION_DAYS", "3") == 3


def test_the_new_windows_clamp_typos_too(reload_config_with):
    assert reload_config_with("SCAN_RUN_RETENTION_DAYS", "0") == 1
    assert reload_config_with("TRIAGE_RETENTION_DAYS", "-7") == 1


def test_vacuum_flag_is_env_overridable(reload_config_with):
    assert reload_config_with("RETENTION_VACUUM", "0") is False
    assert reload_config_with("RETENTION_VACUUM", "yes") is True



def test_prune_keeps_rows_inside_the_180_day_window(temp_db):
    _seed("fresh", 10)
    _seed("old", 170)
    _seed("stale", 200)  # past 30 days, still inside 180 -- the rows this fix saves

    assert database.prune_old_listings() == 1
    assert _kept_keys() == {"fresh", "old"}


def test_prune_follows_the_configured_window(temp_db, monkeypatch):
    monkeypatch.setattr(database, "LISTING_RETENTION_DAYS", 365)
    _seed("old", 200)
    _seed("stale", 400)

    assert database.prune_old_listings() == 1
    assert _kept_keys() == {"old"}


def test_prune_still_accepts_an_explicit_window(temp_db):
    _seed("fresh", 10)
    _seed("old", 170)

    assert database.prune_old_listings(days=30) == 1
    assert _kept_keys() == {"fresh"}


# --- the rest of the footprint (§T15) -------------------------------------------


def test_cleanup_prunes_price_history_of_pruned_listings(temp_db):
    _seed("fresh", 10)
    _seed("stale", 200)
    _seed_price_history("fresh")
    _seed_price_history("stale")

    removed = retention.run_retention_cleanup()

    assert removed["listings"] == 1
    # The FK cascade already took the stale price row, so the orphan sweep (which is what
    # the `price_history` count reports) finds nothing left over.
    assert removed["price_history"] == 0
    assert _price_history_keys() == {"fresh"}


def test_cleanup_prunes_orphan_price_history_rows(temp_db):
    _seed("fresh", 10)
    _seed_orphan_price_history("ghost")

    removed = retention.run_retention_cleanup()

    assert removed["listings"] == 0
    assert removed["price_history"] == 1
    assert _price_history_keys() == set()


def test_cleanup_prunes_viewed_items_whose_listing_is_gone(temp_db):
    _seed("fresh", 10)
    _seed("stale", 200)
    database.mark_item_viewed("fresh", TEST_USER_ID)
    database.mark_item_viewed("stale", TEST_USER_ID)
    database.mark_item_viewed("ghost", TEST_USER_ID)  # no FK on this table, so a ghost can exist

    removed = retention.run_retention_cleanup()

    assert removed["viewed_items"] == 2
    assert database.get_viewed_item_keys(TEST_USER_ID) == ["fresh"]


def test_cleanup_prunes_scan_runs_outside_the_window(temp_db):
    recent = _seed_scan_run(3)
    _seed_scan_run(400)  # older than the default 90-day scan window

    removed = retention.run_retention_cleanup()

    assert removed["scan_runs"] == 1
    assert _scan_run_ids() == {recent}


def test_cleanup_follows_the_configured_scan_run_window(temp_db, monkeypatch):
    # §T66: the window is resolved at call time through `settings`, from the stored
    # override and then `.env` — not from `database`'s import-time copy. Patching `.env`
    # is therefore the *supported* way to retune it, and a stored row the strongest one.
    monkeypatch.setenv("SCAN_RUN_RETENTION_DAYS", "7")
    recent = _seed_scan_run(3)
    _seed_scan_run(30)

    assert retention.run_retention_cleanup()["scan_runs"] == 1
    assert _scan_run_ids() == {recent}


def test_cleanup_never_touches_rows_inside_the_window(temp_db, isolated_triage_dir):
    _seed("fresh", 10)
    _seed("old", 170)
    _seed_price_history("fresh")
    keep_run = _seed_scan_run(3)
    database.mark_item_viewed("fresh", TEST_USER_ID)
    dump = isolated_triage_dir / "mercari-20261028-145610"
    dump.mkdir()
    _touch(dump, 2)

    removed = retention.run_retention_cleanup()

    assert removed == {
        "listings": 0,
        "price_history": 0,
        "viewed_items": 0,
        "scan_runs": 0,
        # §T18: the notifier dispatch log obeys the same window, so the pass reports it.
        "notifier_log": 0,
        "triage_files": 0,
        "compacted": 0,
    }
    assert _kept_keys() == {"fresh", "old"}
    assert _price_history_keys() == {"fresh"}
    assert _scan_run_ids() == {keep_run}
    assert database.get_viewed_item_keys(TEST_USER_ID) == ["fresh"]
    assert dump.is_dir()


def test_triage_dumps_outside_the_window_are_removed(temp_db, isolated_triage_dir):
    old_dir = isolated_triage_dir / "mercari-20261013-154323"
    old_dir.mkdir()
    (old_dir / "mercari-b4628e3c.html").write_text("<title>probe</title>")
    _touch(old_dir, 30)  # writing the dump bumped the directory's mtime
    old_report = isolated_triage_dir / "report-20261013-154257.json"
    old_report.write_text('{"platform": "mercari"}')
    _touch(old_report, 30)
    fresh_dir = isolated_triage_dir / "mercari-20261028-145610"
    fresh_dir.mkdir()
    _touch(fresh_dir, 1)

    removed = retention.run_retention_cleanup()

    assert removed["triage_files"] == 2
    assert not old_dir.exists()
    assert not old_report.exists()
    assert fresh_dir.is_dir()


def test_a_missing_triage_dir_is_not_an_error(tmp_path, monkeypatch):
    monkeypatch.setattr(retention, "TRIAGE_DIR", tmp_path / "absent")
    assert retention.prune_triage_dumps() == 0


def test_cleanup_compacts_only_when_it_removed_something(temp_db, monkeypatch):
    calls = []
    monkeypatch.setattr(retention, "compact_database", lambda: calls.append(1))

    assert retention.run_retention_cleanup()["compacted"] == 0
    assert calls == []

    _seed("stale", 200)
    removed = retention.run_retention_cleanup()

    assert removed["listings"] == 1
    assert removed["compacted"] == 1
    assert calls == [1]


def test_vacuum_can_be_switched_off(temp_db, monkeypatch):
    calls = []
    monkeypatch.setattr(retention, "compact_database", lambda: calls.append(1))
    _seed("stale", 200)

    removed = retention.run_retention_cleanup(vacuum=False)

    assert removed["listings"] == 1
    assert removed["compacted"] == 0
    assert calls == []


def test_compaction_runs_on_a_real_database(temp_db):
    """VACUUM must not run inside a transaction -- this is the real-file smoke test."""
    _seed("a", 400)
    _seed("b", 400)

    removed = retention.run_retention_cleanup(vacuum=True)

    assert removed["listings"] == 2
    assert removed["compacted"] == 1
    assert _kept_keys() == set()
    with database.get_connection() as conn:
        assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"


def _seed_dispatch(item_key: str, channel: str = "discord") -> int:
    """One real `notifier_log` row with a dedupe key; returns its id."""
    row = database.log_notifier_dispatch(
        {
            "rule_id": 1,
            "trigger": "new_brand_item",
            "channel": channel,
            "item_key": item_key,
            "status": "sent",
            "ok": True,
            "dedupe_key": f"rule:1:{item_key}:{channel}",
        }
    )
    assert row is not None, f"the log rejected a fresh key for {item_key}"
    return int(row["id"])


def _age_dispatch(row_id: int, age_days: int) -> None:
    """Backdate one dispatch, **committed**.

    `database.get_connection()` leaves Python's default `isolation_level=''`, so a bare
    `conn.execute(...)` inside a `with` block commits on exit only because the block
    exits cleanly — but `log_notifier_dispatch()` has already committed its own insert,
    and the prune re-reads on a *different* connection (§T66's `retention_counts()`).
    An uncommitted backdate is invisible to it, which is exactly how this helper used to
    hide a real bug: it passed only against the writer's own connection.
    """
    with database.get_connection() as conn:
        conn.execute(
            "UPDATE notifier_log SET created_at = datetime('now', ?) WHERE id = ?",
            (f"-{age_days} days", row_id),
        )
        conn.commit()


def test_the_cleanup_pass_prunes_the_dispatch_log(temp_db):
    """§T18 added a table that grows one row per rule × channel per item (TASKS.md §T42).

    Every pre-existing retention test saw `notifier_log: 0` because none of them ever
    seeded a dispatch, so the newest table in the schema had no test at all. This one
    goes through `run_retention_cleanup()` — the function the API boot and the daemon
    actually call — so it pins the *wiring*, not just `purge_notifier_log()` in
    isolation.

    The user-visible stakes are two: a log that grows forever, and a dedupe key that is
    never re-armed. The window is what makes "the same listing notifies once" mean
    "once per window" rather than "once, ever".
    """
    recent = _seed_dispatch("mercari:recent")
    stale = _seed_dispatch("mercari:stale")
    _age_dispatch(stale, 120)

    removed = retention.run_retention_cleanup()

    assert removed["notifier_log"] == 1
    assert {row["id"] for row in database.get_notifier_log(limit=100)} == {recent}
    # The stale item's key is free again — that is what a dedupe *window* means.
    assert database.notifier_dispatch_exists("rule:1:mercari:stale:discord") is False
    assert database.notifier_dispatch_exists("rule:1:mercari:recent:discord") is True


def test_a_zero_window_keeps_the_dispatch_log_forever(temp_db, monkeypatch):
    """`NOTIFIER_LOG_RETENTION_DAYS=0` is documented as "keep everything" (§T15/§T18).

    §T66 moved the resolution to call time (`settings.effective_windows()`: stored
    override, then `.env`), so `.env` is what a test patches — patching `database`'s
    import-time copy is no longer a supported retune and this test said so by failing.
    """
    monkeypatch.setenv("NOTIFIER_LOG_RETENTION_DAYS", "0")
    row = _seed_dispatch("mercari:old", channel="ntfy")
    _age_dispatch(row, 400)

    removed = retention.run_retention_cleanup()

    assert removed["notifier_log"] == 0
    assert {r["id"] for r in database.get_notifier_log(limit=100)} == {row}
    assert database.notifier_dispatch_exists("rule:1:mercari:old:ntfy") is True


def test_safely_initialises_a_database_that_has_no_schema_yet(tmp_path, monkeypatch):
    """`--prune` and daemon start both reach retention before anything else opens the DB.

    `sqlite3.connect()` creates an empty file without complaint, so the first
    `DELETE FROM listings` used to raise `OperationalError: no such table: listings` and
    `run_retention_safely()` printed "skipped" -- an empty database reported as a cleanup
    failure, indistinguishable from a real one. It now runs `init_db()` first, so the pass
    is a genuine no-op and the schema exists afterwards.
    """
    fresh = tmp_path / "fresh.db"
    monkeypatch.setattr(database, "DB_PATH", fresh)

    removed = worker.run_retention_safely()

    assert removed == {
        "listings": 0,
        "price_history": 0,
        "viewed_items": 0,
        "scan_runs": 0,
        # §T18: also 0 on a fresh DB — a schema-less database is a genuine no-op.
        "notifier_log": 0,
        "triage_files": 0,
        "compacted": 0,
    }
    with database.get_connection() as conn:
        tables = {
            r["name"]
            for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")
        }
    assert "listings" in tables
