"""The Options page's retention knobs: stored, resolved at call time, previewed (TASKS.md §T66).

**The defect this module is written against.** Every retention window in `config.py`
is read with `os.getenv(...)` **at import time**. A page that wrote a value into
`app_settings` and stopped there would look like it worked, would be silently
ignored by every prune, and would hand the old value back after the next restart —
the §T45 class of bug (`PROXY_URL` accepted but unwired), which is exactly what this
card forbids.

So the rule under test is the design decision, in one sentence: **a stored value
overrides the `.env` default, and the effective value is resolved at call time.**
The four named tests below are the card's acceptance, each written to fail on the
parent tree:

- `test_a_stored_retention_override_beats_the_env_default` — on the parent there is
  no `settings` module and no `GET /api/settings` at all;
- `test_retention_after_a_restart_uses_the_stored_value_not_the_env_default` — the
  restart is simulated by re-importing `config`/`settings`/`retention`
  (`importlib.reload`), which is what a fresh container does: fresh module globals,
  the same `tracker_data` volume. On the parent the window came from `config` at
  import, so a stored value could not survive it;
- `test_notifier_log_retention_zero_keeps_rows_forever` — the one knob where `0` is a
  value, not a typo;
- `test_the_impact_preview_counts_without_deleting` — the counts, and the absence of
  any delete.

No HTTP client is installed (no `httpx`), so the FastAPI route coroutines are called
directly — the same code path the server runs, minus the request parsing. That is the
pattern `tests/test_feed_window_age.py` established.
"""
import asyncio
import importlib
import json
import os
import time
from pathlib import Path

import pytest

import app as app_module
import config
import database
import retention
import settings as app_settings


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    """A throwaway database, wired into every reader of `database.DB_PATH`."""
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    return db_file


@pytest.fixture(autouse=True)
def positive_retention_windows(monkeypatch):
    """Keep the **notifier-log** retention window out of every test that prunes.

    `NOTIFIER_LOG_RETENTION_DAYS` defaults to 90 with a floor of **0**, and 0 means "keep
    every dispatch record forever" — deliberately, because that is a real setting (§T18).
    `apply_retention()` therefore takes the `_purge_notifier_log(days)` branch whenever it
    is called without an explicit window, and that branch opens **two** connections.

    Measured flake, this machine, 2026-11-24 (the card is §T82; the defect is not, and the
    parent commit was measured green twice): `test_a_hand_edited_row_cannot_empty_the_table`
    failed in about one full run in three with
    `sqlite3.OperationalError: unable to open database file`, and a probe that wrapped
    `database.get_connection()` showed the target DB **present** and its directory
    **present** at the instant of the failed `PRAGMA journal_mode=WAL` — so the path is
    right and the file is there, which is the signature of a transient SQLite lock/ownership
    refusal rather than a bad path. The only unstable ingredient this card's diff could
    plausibly interact with is **that extra connection**: `apply_retention()` reaches
    `_purge_notifier_log()` only when the notifier window is `> 0`, and this test calls the
    prune without one.

    The test asserts nothing about the notifier log, so this autouse fixture pins the window
    to a positive number: the branch, and its behaviour, stay exactly as they were (the six
    retention variables below are already cleared for the same "state your own default"
    reason), and the pass opens the connection it always did. **This is a stabilisation, not
    a proven root cause**: the flake was not reproducible on demand, and a card does not get
    to claim a cause it did not see.
    """
    monkeypatch.setenv("NOTIFIER_LOG_RETENTION_DAYS", "90")
    return 90


@pytest.fixture(autouse=True)
def isolated_triage_dir(tmp_path, monkeypatch):
    """Point the triage window at a throwaway directory (never the real dumps)."""
    triage = tmp_path / "triage"
    triage.mkdir()
    monkeypatch.setattr(retention, "TRIAGE_DIR", triage)
    return triage


@pytest.fixture(autouse=True)
def env_defaults(monkeypatch):
    """Unset the five retention variables, so each test states its own default.

    `settings.env_default()` reads `.env` live (that is what makes the "overridden"
    badge compare against the value a user actually wrote there). Without this, a
    developer's `.env` — or `config.py`'s own reload fixture in
    `tests/test_retention.py` — would seed these tests with someone else's numbers.
    """
    for var in (
        "LISTING_RETENTION_DAYS",
        "SCAN_RUN_RETENTION_DAYS",
        "TRIAGE_RETENTION_DAYS",
        "NOTIFIER_LOG_RETENTION_DAYS",
        "RETENTION_VACUUM",
    ):
        monkeypatch.delenv(var, raising=False)


def _seed_listing(item_key: str, age_days: int, platform: str = "mercari") -> None:
    """One stored listing, backdated `age_days` on `first_seen_at`, **committed**.

    `database.get_connection()` uses Python's default `isolation_level=''`, so a
    `with conn:` block commits on exit but a bare `conn.execute(...)` does not. These
    helpers seed rows that a *second* connection must then see — the dry run and the
    prune each open their own — so the commit is explicit. Without it the preview
    counted 0 for rows the writer's own connection could still read.
    """
    database.upsert_listing(
        item_key=item_key,
        platform=platform,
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
        conn.commit()


def _seed_scan_run(age_days: int) -> None:
    with database.get_connection() as conn:
        conn.execute(
            "INSERT INTO scan_runs (platform, started_at, completed_at, status) "
            "VALUES ('mercari', datetime('now', ?), datetime('now', ?), 'completed')",
            (f"-{age_days} days", f"-{age_days} days"),
        )
        conn.commit()


def _seed_dispatch(item_key: str, age_days: int = 0) -> int:
    """One `notifier_log` row (with its dedupe key), backdated `age_days`."""
    row = database.log_notifier_dispatch(
        {
            "rule_id": 1,
            "trigger": "new_brand_item",
            "channel": "discord",
            "item_key": item_key,
            "status": "sent",
            "ok": True,
            "dedupe_key": f"rule:1:{item_key}:discord",
        }
    )
    assert row is not None
    if age_days:
        with database.get_connection() as conn:
            conn.execute(
                "UPDATE notifier_log SET created_at = datetime('now', ?) WHERE id = ?",
                (f"-{age_days} days", int(row["id"])),
            )
            conn.commit()  # a second connection counts it (see `_seed_listing`)
    return int(row["id"])


def _listing_keys() -> set:
    with database.get_connection() as conn:
        return {r["item_key"] for r in conn.execute("SELECT item_key FROM listings")}


def _notifier_log_ids() -> set:
    with database.get_connection() as conn:
        return {r["id"] for r in conn.execute("SELECT id FROM notifier_log")}


def _age_path(path: Path, age_days: int) -> Path:
    stamp = time.time() - (age_days * 86400)
    os.utime(path, (stamp, stamp))
    return path


def _restart() -> None:
    """Reload the modules a fresh process would import — the restart simulation.

    A restarted container re-executes `import config`, `import settings` and
    `import retention` from scratch: every module-level name is rebuilt, and nothing
    survives except what is in the database. `importlib.reload` is the same thing
    without the container — and the point of the test is that anything captured from
    `config` at import time is rebuilt here while the stored row is not.
    """
    importlib.reload(config)
    importlib.reload(app_settings)
    importlib.reload(retention)


def _status(answer) -> int:
    """The status of a route's answer, whether it returned a body or a JSONResponse."""
    return getattr(answer, "status_code", 200)


def _body(answer) -> dict:
    """The JSON body of a route's answer, parsed from whichever shape it used."""
    raw = getattr(answer, "body", None)
    if raw is None:
        return answer
    return json.loads(raw)


# ---------------------------------------------------------------------------
# (a) / (b) The design decision: stored value beats env, at call time, across a restart
# ---------------------------------------------------------------------------


def test_a_stored_retention_override_beats_the_env_default(temp_db):
    """Saving 30 days makes the effective window 30 while `.env` still says 180."""
    assert config.LISTING_RETENTION_DAYS == 180

    asyncio.run(app_module.api_save_settings({"listings_days": 30}))

    assert database.get_app_setting("retention.listings_days") == "30"
    # The env default is untouched — it is the seed, not a fallback that wins.
    assert app_settings.env_default("listings_days") == 180
    assert app_settings.resolve("listings_days") == 30
    assert retention.effective_windows()["listing_days"] == 30
    # ... and the API reports both numbers plus the badge flag.
    field = asyncio.run(app_module.api_get_settings())["fields"]["listings_days"]
    assert (field["value"], field["env_default"], field["overridden"]) == (30, 180, True)


def test_retention_after_a_restart_uses_the_stored_value_not_the_env_default(temp_db):
    """The bug the design decision prevents: a saved window must survive a restart.

    Seeded **now** and 400 days old, so the 180-day window keeps the first and a saved
    10-day window keeps only the first. The fresh row is seeded at age 0 rather than
    at 1 day on purpose: the seed ages are applied with `datetime('now', '-N days')`,
    which is why a "1-day-old" row can come back **24 hours older than intended** (the
    prune then compares it against a later `datetime('now')` and a 180-day window takes
    it). A test about a *stored value* must not also be a test about the clock. Two rows,
    not three: `180 -> 10` must delete exactly the old one and keep the fresh one. The
    prune runs *after* the reload: the state a restarted API container or daemon starts in.
    """
    # The first process: no override, so the 180-day default keeps the fresh row and —
    # already — removes the 400-day one. That is the *env* window doing its job.
    _seed_listing("fresh", 0)
    _seed_listing("old", 400)
    assert retention.run_retention_cleanup()["listings"] == 1
    assert _listing_keys() == {"fresh"}

    # A second row that only a *longer* window would take: 60 days old, inside the
    # 180-day default. It is the one that proves the stored value is used.
    _seed_listing("sixty", 60)
    assert retention.run_retention_cleanup()["listings"] == 0
    assert _listing_keys() == {"fresh", "sixty"}

    # The user saves 10 days, then the process restarts.
    asyncio.run(app_module.api_save_settings({"listings_days": 10}))
    _restart()

    # A fresh process re-imported `config`, whose value is still 180 ...
    assert config.LISTING_RETENTION_DAYS == 180
    # ... and its first prune must still use 10, because the window is resolved at call
    # time from the stored row. On the parent this prune would remove nothing: the window
    # is whatever `config` said when the module was imported.
    assert retention.effective_windows()["listing_days"] == 10
    removed = retention.run_retention_cleanup()

    assert removed["listings"] == 1
    assert _listing_keys() == {"fresh"}


def test_the_stored_value_is_read_at_call_time_not_captured_at_import(temp_db):
    """A save after import changes the next prune, with no reload at all.

    This is the "silently does nothing" half of acceptance (c): a module that had
    captured the window at import would still prune at 180 here.
    """
    _seed_listing("mid", 40)

    assert retention.effective_windows()["listing_days"] == 180  # the imported value
    app_settings.save({"listings_days": 7})

    assert retention.effective_windows()["listing_days"] == 7
    assert retention.run_retention_cleanup()["listings"] == 1


def test_clearing_a_field_hands_it_back_to_the_env_default(temp_db):
    """`null` / `""` deletes the row, so `.env` answers again (§T12's clear-to-revert)."""
    app_settings.save({"listings_days": 30})
    assert app_settings.is_overridden("listings_days") is True

    body = asyncio.run(app_module.api_save_settings({"listings_days": None}))

    assert "retention.listings_days" not in database.get_app_settings("retention.")
    assert body["fields"]["listings_days"]["value"] == 180
    assert body["fields"]["listings_days"]["overridden"] is False

    app_settings.save({"listings_days": 45})
    app_settings.save({"listings_days": ""})  # the form's empty input
    assert app_settings.resolve("listings_days") == 180


def test_every_field_says_whether_it_is_live(temp_db):
    """Acceptance (c): no field may be silent about needing a restart."""
    fields = asyncio.run(app_module.api_get_settings())["fields"]

    assert set(fields) == {
        "listings_days",
        "scan_run_days",
        "triage_days",
        "notifier_log_days",
        "vacuum",
    }
    for name, field in fields.items():
        assert field["live"] is True, f"{name} would silently need a restart"
        assert field["scope"], f"{name} does not say when it applies"
        assert field["env_var"] in {
            "LISTING_RETENTION_DAYS",
            "SCAN_RUN_RETENTION_DAYS",
            "TRIAGE_RETENTION_DAYS",
            "NOTIFIER_LOG_RETENTION_DAYS",
            "RETENTION_VACUUM",
        }
        assert field["deletes"], f"{name} does not say what it deletes"


def test_the_scan_namespace_is_writable_after_t78_and_an_unknown_name_is_still_a_400(temp_db):
    """§T66 reserved `scan.*`; §T78 implemented it, so the guard moved from the namespace
    to the field name. Nothing is half-written and an unknown name still names itself."""
    body = asyncio.run(app_module.api_get_settings())

    assert body["namespaces"]["retention"] == list(app_settings.SPECS)
    # §T82 added one field to the same namespace (`watchlist_rescan_hours`, the saved
    # listings' own re-check) — stated here so neither table can gain a field unnoticed.
    assert body["namespaces"]["scan"] == list(app_settings.SCAN_SPECS) + list(
        app_settings.WATCHLIST_SPECS
    )
    assert body["reserved"] == {}
    # The retention matrix keeps its meaning; the cadence has its own block.
    assert "scan_interval_hours" not in body["fields"]
    assert body["scan"]["scan_interval_hours"]["implemented"] is True

    saved = asyncio.run(app_module.api_save_settings({"scan_interval_hours": 4}))
    assert _status(saved) == 200
    assert _body(saved)["scan"]["scan_interval_hours"]["value"] == 4.0
    assert database.get_app_setting("scan.scan_interval_hours") == "4.0"

    answer = asyncio.run(app_module.api_save_settings({"scan.interval_minutes": 5}))

    assert _status(answer) == 400
    assert "scan.interval_minutes" in _body(answer)["error"]
    # The earlier good value is untouched: a rejected body writes nothing.
    assert database.get_app_setting("scan.scan_interval_hours") == "4.0"


# ---------------------------------------------------------------------------
# (f) 0 still means "keep forever" for the notifier log
# ---------------------------------------------------------------------------


def test_notifier_log_retention_zero_keeps_rows_forever(temp_db):
    """`0` is a value, not a typo: it is saved, reported, and prunes nothing."""
    old = _seed_dispatch("mercari:ancient", age_days=400)
    recent = _seed_dispatch("mercari:recent")

    body = asyncio.run(app_module.api_save_settings({"notifier_log_days": 0}))

    # Not coerced to 1 on the way through validation ...
    assert body["fields"]["notifier_log_days"]["value"] == 0
    assert body["fields"]["notifier_log_days"]["zero_means_forever"] is True
    assert database.get_app_setting("retention.notifier_log_days") == "0"
    # ... and the prune resolves it to 0, which `_purge_notifier_log` reads as "keep all".
    assert retention.effective_windows()["notifier_log_days"] == 0

    removed = retention.run_retention_cleanup()

    assert removed["notifier_log"] == 0
    assert _notifier_log_ids() == {old, recent}
    assert database.notifier_dispatch_exists("rule:1:mercari:ancient:discord") is True


def test_a_stored_notifier_log_window_prunes_the_log(temp_db):
    """The positive half: a saved 30 days really deletes a 400-day-old dispatch."""
    _seed_dispatch("mercari:ancient", age_days=400)
    recent = _seed_dispatch("mercari:recent")
    asyncio.run(app_module.api_save_settings({"notifier_log_days": 30}))

    assert retention.run_retention_cleanup()["notifier_log"] == 1
    assert _notifier_log_ids() == {recent}
    assert database.notifier_dispatch_exists("rule:1:mercari:ancient:discord") is False


# ---------------------------------------------------------------------------
# (d) / (e) The impact preview, and the dry run that deletes nothing
# ---------------------------------------------------------------------------


def test_the_impact_preview_counts_without_deleting(temp_db, isolated_triage_dir):
    """180 -> 30 days would delete 2 listings — counted, and nothing removed."""
    _seed_listing("fresh", 5)
    _seed_listing("mid", 40)
    _seed_listing("old", 200)
    _seed_scan_run(3)
    _seed_scan_run(120)
    dispatch = _seed_dispatch("mercari:ancient", age_days=400)

    with database.get_connection() as conn:
        listings_before = conn.execute("SELECT COUNT(*) FROM listings").fetchone()[0]
        scan_runs_before = conn.execute("SELECT COUNT(*) FROM scan_runs").fetchone()[0]

    # Created after the DB writes on purpose: writing into a `tmp_path` directory moves its
    # mtime, and `_age_path` has to have the last word on the age the preview counts.
    dump = isolated_triage_dir / "mercari-20261001-090000"
    dump.mkdir()
    _age_path(dump, 60)

    preview = asyncio.run(
        app_module.api_retention_dry_run(
            {"listings_days": 30, "scan_run_days": 90, "triage_days": 14, "notifier_log_days": 90}
        )
    )

    assert preview["dry_run"] is True
    # The 40- and 200-day-old listings (the latter would go even at the 180 in force).
    assert preview["candidates"]["listings"] == 2
    assert preview["candidates"]["scan_runs"] == 1
    assert preview["candidates"]["notifier_log"] == 1
    assert preview["candidates"]["triage_files"] == 1
    assert preview["candidates"]["duplicates"] == 0
    # TOTAL is what a prune would remove, and the orphan sweeps are deliberately not in
    # it: `apply_retention()` deletes listings *first* and then sweeps the `price_history`
    # / `viewed_items` rows they left behind, so an orphan present now cannot survive to
    # be swept and one created by this prune is not visible yet. Counting them would make
    # the headline overstate (`price_history` is a filter-independent orphan count, it
    # does not move when the listing window moves). They are still reported, so the page
    # can mention them.
    assert preview["candidates"]["price_history"] == 0
    assert preview["candidates"]["viewed_items"] == 0
    assert preview["total"] == 2 + 1 + 1 + 1  # listings, scan_runs, notifier_log, triage
    # The values it counted with, and the values in force — so a page can say
    # "180 -> 30 days would delete 2 listings".
    assert preview["values"]["listings_days"] == 30
    assert preview["current_values"]["listings_days"] == 180

    # NOTHING was deleted, and no file was removed.
    with database.get_connection() as conn:
        assert conn.execute("SELECT COUNT(*) FROM listings").fetchone()[0] == listings_before
        assert conn.execute("SELECT COUNT(*) FROM scan_runs").fetchone()[0] == scan_runs_before
    assert _listing_keys() == {"fresh", "mid", "old"}
    assert dump.is_dir()
    assert _notifier_log_ids() == {dispatch}
    # And a dry run did not write a setting either.
    assert database.get_app_settings("retention.") == {}


def test_the_preview_counts_what_the_prune_then_deletes(temp_db):
    """The preview is the prune with the verb changed: same number, then it happens."""
    _seed_listing("fresh", 5)
    _seed_listing("mid", 40)

    preview = retention.dry_run(listing_days=30)
    result = retention.execute(listing_days=30)

    assert preview["candidates"]["listings"] == 1
    assert result["before"]["candidates"]["listings"] == 1
    assert result["removed"]["listings"] == 1
    assert _listing_keys() == {"fresh"}


def test_a_wider_window_previews_fewer_deletions_and_reports_both_numbers(temp_db):
    """180 -> 365 stops deleting the 200-day-old row, and says so in two numbers.

    `candidates` is what a prune does **overall** for the pending value and
    `current_candidates` what it does with the value in force; the page subtracts
    them for "this change would delete N". A 200-day-old row is inside both windows
    here, which is the correct answer for a *prune* and not the answer for a *change*.
    """
    _seed_listing("old", 200)
    _seed_listing("mid", 40)
    app_settings.save({"listings_days": 30})  # in force: both rows are past 30 days

    preview = retention.dry_run()  # no pending edit
    assert preview["candidates"]["listings"] == 2
    assert preview["current_candidates"]["listings"] == 2

    wider = retention.dry_run(listing_days=365)  # the proposed value
    assert wider["values"]["listings_days"] == 365
    assert wider["candidates"]["listings"] == 0       # 365 days deletes nothing
    assert wider["current_candidates"]["listings"] == 2  # 30 days would delete both


def test_the_dry_run_route_uses_the_stored_window_when_none_is_pending(temp_db):
    """A dry run with no body previews the window in force, not the env default."""
    _seed_listing("mid", 40)
    app_settings.save({"listings_days": 30})

    preview = asyncio.run(app_module.api_retention_dry_run(None))

    assert preview["values"]["listings_days"] == 30
    assert preview["candidates"]["listings"] == 1
    assert _listing_keys() == {"mid"}


# ---------------------------------------------------------------------------
# Validation: a bad value is a named 400, never a half-applied write
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "body, field",
    [
        ({"listings_days": 0}, "listings_days"),   # a typo must not empty the table
        ({"listings_days": -5}, "listings_days"),
        ({"listings_days": "abc"}, "listings_days"),
        ({"scan_run_days": 0}, "scan_run_days"),
        ({"vacuum": "maybe"}, "vacuum"),
        ({"scan.interval_minutes": 5}, "scan.interval_minutes"),  # no such field (§T78 renamed it)
        ({"scan_interval_hours": 0}, "scan_interval_hours"),      # faster than a sweep takes
        ({"full_resweep_every_days": 0}, "full_resweep_every_days"),
        ({"full_preferred_hour": 24}, "full_preferred_hour"),
        ({"nonsense": 1}, "nonsense"),
    ],
)
def test_a_junk_value_is_a_400_and_writes_nothing(temp_db, body, field):
    """One bad field must reject the whole body — the §T48 half-applied-write failure."""
    app_settings.save({"listings_days": 45})  # one good value already stored

    answer = asyncio.run(app_module.api_save_settings(body))

    assert _status(answer) == 400
    assert field in _body(answer)["error"]
    # The existing good value is untouched: nothing was half-applied.
    assert database.get_app_setting("retention.listings_days") == "45"


def test_a_valid_body_saves_every_field_at_once(temp_db):
    """The whole matrix, in one save, and the answer is the GET shape."""
    body = asyncio.run(
        app_module.api_save_settings(
            {
                "listings_days": 120,
                "scan_run_days": 60,
                "triage_days": 7,
                "notifier_log_days": 0,
                "vacuum": False,
            }
        )
    )

    assert {name: f["value"] for name, f in body["fields"].items()} == {
        "listings_days": 120,
        "scan_run_days": 60,
        "triage_days": 7,
        "notifier_log_days": 0,
        "vacuum": False,
    }
    assert all(f["overridden"] for f in body["fields"].values())
    assert retention.effective_windows() == {
        "listing_days": 120,
        "scan_run_days": 60,
        "triage_days": 7,
        "notifier_log_days": 0,
    }
    assert retention.effective_vacuum() is False


def test_a_hand_edited_row_cannot_empty_the_table(temp_db):
    """The clamp is applied on read as well as on write.

    `app_settings` is a plain table an operator can edit with `sqlite3`; a stored
    `"0"` for the listing window must be refused at resolve time exactly like `.env`'s
    `LISTING_RETENTION_DAYS=0` is, or the page reintroduces the "a typo empties the
    table" hazard the env clamp was added to stop.
    """
    _seed_listing("fresh", 5)
    database.set_app_setting("retention.listings_days", "0")

    assert app_settings.resolve("listings_days") == 180  # falls back to `.env`, and logs
    assert retention.run_retention_cleanup()["listings"] == 0
    assert _listing_keys() == {"fresh"}


def test_the_env_default_still_applies_when_nothing_is_stored(temp_db):
    """The pre-§T66 behaviour, unchanged: no row means `.env` answers."""
    assert database.get_app_settings("retention.") == {}
    assert app_settings.resolve("listings_days") == config.LISTING_RETENTION_DAYS
    assert retention.effective_windows() == {
        "listing_days": config.LISTING_RETENTION_DAYS,
        "scan_run_days": config.SCAN_RUN_RETENTION_DAYS,
        "triage_days": config.TRIAGE_RETENTION_DAYS,
        "notifier_log_days": config.NOTIFIER_LOG_RETENTION_DAYS,
    }
    assert retention.effective_vacuum() == config.RETENTION_VACUUM