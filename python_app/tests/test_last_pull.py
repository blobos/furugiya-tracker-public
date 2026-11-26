"""When did the last pull finish? (TASKS.md §T68).

The feed header showed *a* time before this card and it was not this one:

- it was stamped with `setLastPulledAt(new Date())` after a UI-triggered scan, i.e. the
  **browser's** clock at the moment the page noticed the scan had stopped; and
- when it did read `scan_runs`, it read the newest row of *any* kind and parsed the stored
  naive-UTC text with `new Date("2026-11-10 09:34:00")` — a string with no timezone
  marker, which the JS spec reads as **local** time. On this box (UTC+08:00) that is a
  plausible, wrong number, and a plausible wrong time is worse than no time at all.

So the server answers it now. `database.get_last_pull()` reads `scan_runs.completed_at`,
tags the naive stamp **UTC** before subtracting an aware clock, and reports the age it
computed plus the `server_now` it used. `stale` is decided there too (26 h — the daily
cadence plus the sweep ceiling), so two clients cannot disagree about one row.

What these cases pin, in the order the card asks for them:

1. the global answer is the newest **finished** pull, and a sweep's per-platform slice is
   not one;
2. the age is UTC arithmetic — a stamp `now - 3600 s` reads 3,600, not 3,600 ± offset;
3. a stale pull is flagged and a fresh one is not, at the boundary;
4. a pull that has not finished is not a pull;
5. `/api/scan/status` carries it, alongside every key it carried before.

No HTTP client is installed (`httpx` is absent), so the route coroutine is called
directly — the same code path the server runs, minus request parsing.
"""
import asyncio
from datetime import UTC, datetime, timedelta

import pytest

import app as app_module
import database


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    return db_file


def _stamp(dt: datetime) -> str:
    """The stored shape: naive UTC text, no offset (§T26)."""
    return dt.astimezone(UTC).strftime("%Y-%m-%d %H:%M:%S")


def _seed_run(
    *,
    platform: str = "all",
    started_at: datetime | None = None,
    completed_at: datetime | None = None,
    status: str = "completed",
    sweep_id: int | None = None,
    total_found: int = 100,
    new_items: int = 7,
) -> int:
    """One `scan_runs` row, with the stamps set explicitly.

    `record_scan_start()` defaults `started_at` to SQLite's `CURRENT_TIMESTAMP`, so the
    times are written by hand: the whole card is about those two columns meaning something.
    """
    run_id = database.record_scan_start(platform=platform, sweep_id=sweep_id)
    with database.get_connection() as conn:
        conn.execute(
            "UPDATE scan_runs SET started_at = ?, completed_at = ?, status = ?, "
            "total_found = ?, new_items = ? WHERE id = ?",
            (
                _stamp(started_at) if started_at else None,
                _stamp(completed_at) if completed_at else None,
                status,
                total_found,
                new_items,
                run_id,
            ),
        )
    return run_id


NOW = datetime(2026, 11, 10, 11, 34, 0, tzinfo=UTC)


# ---------------------------------------------------------------------------
# 1. The global answer is the newest finished pull, not a slice of one
# ---------------------------------------------------------------------------

def test_the_global_last_pull_is_the_newest_finished_pull(temp_db):
    _seed_run(completed_at=NOW - timedelta(days=2))
    _seed_run(completed_at=NOW - timedelta(hours=2), total_found=421, new_items=12)

    payload = database.get_last_pull(now=NOW)

    assert payload["source"] == "scan_runs"
    assert payload["global"] is not None
    assert payload["global"]["finished_at"] == _stamp(NOW - timedelta(hours=2))
    assert payload["global"]["total_found"] == 421
    assert payload["global"]["age_seconds"] == 2 * 3600


def test_a_per_platform_slice_of_a_sweep_is_not_the_last_pull(temp_db):
    """§T30 writes one child row per platform per sweep, and a child finishes *before* the
    sweep does. Reporting the newest row of any kind would therefore answer "the last pull
    finished 5 minutes ago" while the sweep itself is still running — a claim its own
    `is_running: true` contradicts."""
    sweep_id = _seed_run(
        platform="all",
        started_at=NOW - timedelta(hours=3),
        completed_at=NOW - timedelta(minutes=10),
    )
    # The child closes later than the sweep row in this fixture on purpose: the rule under
    # test is `sweep_id IS NULL`, not "the newest timestamp wins".
    _seed_run(platform="mercari", completed_at=NOW - timedelta(minutes=5), sweep_id=sweep_id)

    payload = database.get_last_pull(now=NOW)

    assert payload["global"]["platform"] == "all"
    assert payload["global"]["age_seconds"] == 10 * 60
    # ...while the platform's own answer *is* its own row, because that is the question
    # "when did Mercari last finish".
    assert payload["by_platform"]["mercari"]["age_seconds"] == 5 * 60


def test_a_platform_that_never_finished_a_pull_is_absent_rather_than_zero(temp_db):
    _seed_run(platform="kindal", completed_at=None, status="running")

    payload = database.get_last_pull(now=NOW)

    assert "kindal" not in payload["by_platform"]
    assert payload["global"] is None


def test_an_empty_table_is_an_honest_none(temp_db):
    payload = database.get_last_pull(now=NOW)

    assert payload["global"] is None
    assert payload["by_platform"] == {}
    assert payload["source"] == "scan_runs"


def test_the_route_falls_back_to_the_newest_finished_row_when_no_sweep_row_exists(temp_db):
    """A DB whose only surviving rows are per-platform (pre-§T30 history, or a sweep the
    reaper closed before `record_scan_end()` ran) still has a true answer. It is used, and
    it is the row that says what it is — never a fabricated `now`."""
    _seed_run(platform="rakuten", completed_at=NOW - timedelta(hours=5))

    payload = database.get_last_pull(now=NOW)

    assert payload["global"] is not None
    assert payload["global"]["platform"] == "rakuten"
    assert payload["global"]["age_seconds"] == 5 * 3600


# ---------------------------------------------------------------------------
# 2. The age is UTC arithmetic (the card's acceptance (d), as a test)
# ---------------------------------------------------------------------------

def test_a_naive_utc_stamp_is_read_as_utc_not_local(temp_db):
    """The measured defect, pinned.

    A row stored as `2026-11-10 09:34:00` finished **two hours** before `NOW`
    (11:34 UTC). Reading that text as local time on a UTC+08:00 box would make it ten
    hours old — the plausible-but-wrong number this card exists to remove. The assertion
    is on the arithmetic, not on a timezone name, so it holds wherever the suite runs.
    """
    _seed_run(completed_at=datetime(2026, 11, 10, 9, 34, 0, tzinfo=UTC))

    payload = database.get_last_pull(now=NOW)

    assert payload["global"]["finished_at"] == "2026-11-10 09:34:00"
    assert payload["global"]["age_seconds"] == 2 * 3600
    assert payload["global"]["age_seconds"] != 10 * 3600


def test_the_server_reports_the_clock_it_measured_with(temp_db):
    _seed_run(completed_at=NOW - timedelta(minutes=90))

    payload = database.get_last_pull(now=NOW)

    assert payload["server_now"] == "2026-11-10 11:34:00"
    assert payload["global"]["age_seconds"] == 90 * 60


def test_an_unreadable_stamp_is_unknown_not_zero(temp_db):
    run_id = _seed_run(completed_at=NOW)
    with database.get_connection() as conn:
        conn.execute("UPDATE scan_runs SET completed_at = 'not a timestamp' WHERE id = ?", (run_id,))

    payload = database.get_last_pull(now=NOW)

    assert payload["global"]["age_seconds"] is None
    assert payload["global"]["stale"] is False  # unknown is never called stale


def test_an_iso_stamp_with_an_offset_is_accepted(temp_db):
    """The column is naive UTC text, but a future writer may store an aware ISO value; the
    parser must not silently drop it or re-tag it."""
    run_id = _seed_run(completed_at=NOW)
    with database.get_connection() as conn:
        conn.execute(
            "UPDATE scan_runs SET completed_at = '2026-11-10T09:34:00+00:00' WHERE id = ?",
            (run_id,),
        )

    payload = database.get_last_pull(now=NOW)

    assert payload["global"]["age_seconds"] == 2 * 3600


# ---------------------------------------------------------------------------
# 3. Staleness: flagged, and only when it is real
# ---------------------------------------------------------------------------

def test_a_pull_older_than_the_daily_cadence_is_flagged_stale(temp_db):
    _seed_run(completed_at=NOW - timedelta(hours=30))

    payload = database.get_last_pull(now=NOW)

    assert payload["global"]["stale"] is True
    assert payload["stale_after_seconds"] == database.LAST_PULL_STALE_AFTER_SECONDS


def test_a_healthy_daily_pull_is_not_flagged(temp_db):
    """A daemon on a 24 h schedule leaves 24 h **plus** the sweep's own runtime between
    completions (measured up to ~2 h). A 24 h threshold would therefore light up a healthy
    box every day, which is how a warning becomes wallpaper."""
    _seed_run(completed_at=NOW - timedelta(hours=26))

    payload = database.get_last_pull(now=NOW)

    assert payload["global"]["stale"] is False


def test_exactly_at_the_stale_boundary_is_still_fresh(temp_db):
    """One row, one verdict — the two sides of the boundary are separate fixtures because
    the answer is the *newest* finished row: seeding both in one DB would compare the
    boundary row against nothing but itself (learned the hard way: the second seed below
    is written *older*, so it is not the newest and never becomes the global answer)."""
    _seed_run(completed_at=NOW - timedelta(seconds=database.LAST_PULL_STALE_AFTER_SECONDS))

    payload = database.get_last_pull(now=NOW)

    assert payload["global"]["age_seconds"] == database.LAST_PULL_STALE_AFTER_SECONDS
    assert payload["global"]["stale"] is False


def test_one_second_past_the_stale_boundary_is_flagged(temp_db):
    _seed_run(
        completed_at=NOW - timedelta(seconds=database.LAST_PULL_STALE_AFTER_SECONDS + 1)
    )

    payload = database.get_last_pull(now=NOW)

    assert payload["global"]["age_seconds"] == database.LAST_PULL_STALE_AFTER_SECONDS + 1
    assert payload["global"]["stale"] is True


def test_staleness_is_decided_per_row_not_per_payload(temp_db):
    """A stale global pull with a fresh platform row is two different facts, and the
    payload says both rather than rounding them to one verdict.

    The fresh row has to be a **child** of the stale sweep (`sweep_id` set): a fresher
    top-level row *is* the global answer by construction, so only a slice can be newer
    than the pull it belongs to. That is the real shape of the problem — the sweep's own
    row closes last, and its per-platform rows closed hours earlier.
    """
    sweep_id = _seed_run(platform="all", completed_at=NOW - timedelta(hours=40))
    _seed_run(
        platform="mercari",
        completed_at=NOW - timedelta(minutes=3),
        sweep_id=sweep_id,
    )

    payload = database.get_last_pull(now=NOW)

    assert payload["global"]["stale"] is True
    assert payload["by_platform"]["mercari"]["stale"] is False


# ---------------------------------------------------------------------------
# 4. A running pull is not a finished pull
# ---------------------------------------------------------------------------

def test_a_running_pull_does_not_overwrite_the_last_finished_one(temp_db):
    _seed_run(completed_at=NOW - timedelta(days=2))
    _seed_run(platform="mercari", completed_at=None, status="running")

    payload = database.get_last_pull(now=NOW)

    assert payload["global"]["age_seconds"] == 2 * 86400
    assert "mercari" not in payload["by_platform"]


# ---------------------------------------------------------------------------
# 5. /api/scan/status carries it, beside every key it already carried
# ---------------------------------------------------------------------------

def test_scan_status_ships_the_last_pull_beside_every_key_it_had(temp_db):
    """The header reads one endpoint. A field that only arrives on a second round-trip
    is a field the banner can contradict on the next poll.

    This test uses the **real** clock (`get_last_pull()` defaults to `datetime.now`), so
    it asserts *shape and verdict* rather than a hardcoded age: a row stamped five minutes
    ago is fresh, and a few hundred seconds old. That keeps it true in any timezone and on
    any day, which is the whole point of the UTC arithmetic pinned above.
    """
    finished = datetime.now(UTC) - timedelta(minutes=5)
    _seed_run(completed_at=finished)

    payload = asyncio.run(app_module.api_scan_status())

    last_pull = payload["last_pull"]
    assert last_pull["source"] == "scan_runs"
    assert last_pull["global"]["finished_at"] == _stamp(finished)
    assert last_pull["global"]["stale"] is False
    assert 240 <= last_pull["global"]["age_seconds"] <= 600, last_pull["global"]
    # `server_now` is the clock the client advances its label with, so it must travel and
    # it must be the stored naive-UTC shape — not an ISO string with an offset the browser
    # would re-interpret as local time.
    assert last_pull["server_now"][:10] == datetime.now(UTC).strftime("%Y-%m-%d")
    assert "T" not in last_pull["server_now"] and "+" not in last_pull["server_now"]
    # The fields the header already used are untouched: this card adds a key, it does not
    # move the ones §T30/§T33 render.
    assert {
        "is_running",
        "progress",
        "platforms",
        "captcha_policy",
        "vnc_url",
        "display",
        "display_available",
        "disabled_platforms",
    } <= set(payload)


def test_scan_status_flags_a_genuinely_stale_pull(temp_db):
    """The route must not soften the helper's verdict — a header that says "2 days ago"
    in the same grey as "5 minutes ago" is the defect, so the flag has to survive the
    hop through `api_scan_status()`."""
    _seed_run(completed_at=datetime.now(UTC) - timedelta(hours=40))

    payload = asyncio.run(app_module.api_scan_status())

    assert payload["last_pull"]["global"]["stale"] is True
    assert payload["last_pull"]["stale_after_seconds"] == database.LAST_PULL_STALE_AFTER_SECONDS
