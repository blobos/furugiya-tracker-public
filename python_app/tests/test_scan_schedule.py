"""The daemon's cadence: an interval, a catch-up, and a counted full resweep (§T78).

The report this card answers (2026-11-11): the last-pulled pill said *"1d ago 09:38"*
while the user believed the product pulled automatically. It did -- **once a day** at
`DAILY_SCAN_HOUR`/`DAILY_SCAN_MINUTE`, hardcoded in `config.py`, and `daemon_loop()`
computed a single next-daily timestamp and printed *"Daily scheduler active"*. Nothing
in the product could see or change that cadence. The daemon was not broken; it was
doing the wrong thing confidently.

What is pinned here, each a failure mode the naive interval has:

- `test_the_daemon_schedules_the_next_run_by_interval_not_by_wall_clock_hour` -- the due
  time is `last finished + SCAN_INTERVAL_HOURS`, not the next 09:00;
- `test_a_restart_after_a_missed_run_scans_once_then_resumes_the_interval` -- a
  container restarting inside its interval must wait, one that missed a run must run
  **once** (not zero: the `now + interval`-on-boot bug; not a burst: replays);
- `test_every_nth_sweep_is_a_full_resweep` -- 7 days at 6 h is every 28th sweep, and the
  sweeps between are incremental;
- plus the wiring: `run_scan` records the kind, the Options dials reach the daemon, and
  the startup line names the real cadence.

No sleeping: the clock is a parameter of every `scan_schedule` function, and the loop
test drives `asyncio.sleep` through a fake (CONTRIBUTING §5 item 5).
"""
import asyncio
import inspect
from datetime import datetime, timedelta

import pytest

import config
import database
import scan_schedule as schedule
import settings as app_settings
import worker


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    """Point the whole database layer at a per-test SQLite file."""
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    return db_file


@pytest.fixture(autouse=True)
def _clear_scan_lock():
    """A failing test must never leak the global scan lock into the next one."""
    worker.IS_SCAN_RUNNING = False
    yield
    worker.IS_SCAN_RUNNING = False


CADENCE = schedule.Cadence(interval_hours=6, full_resweep_every_days=7)


class ExplodingBrowser:
    """Stands in for BrowserManager: fails the moment a scan opens the browser."""

    def __init__(self, *args, **kwargs):
        self.args = args

    async def __aenter__(self):
        raise RuntimeError("browser exploded")

    async def __aexit__(self, *exc_info):
        return False


def _finish_sweep(started: datetime, kind, status: str = "completed") -> int:
    """Write one finished top-level `scan_runs` row at `started` (naive UTC)."""
    stamp = started.strftime("%Y-%m-%d %H:%M:%S")
    with database.get_connection() as conn:
        cur = conn.execute(
            "INSERT INTO scan_runs (platform, status, kind, started_at, completed_at) "
            "VALUES ('all', ?, ?, ?, ?) RETURNING id",
            (status, kind, stamp, stamp if status != "running" else None),
        )
        return cur.fetchone()[0]


def _kinds() -> list:
    with database.get_connection() as conn:
        return [
            row["kind"]
            for row in conn.execute(
                "SELECT kind FROM scan_runs WHERE sweep_id IS NULL ORDER BY id"
            )
        ]


# ---------------------------------------------------------------------------
# (a) the interval, not a wall-clock hour
# ---------------------------------------------------------------------------
def test_the_daemon_schedules_the_next_run_by_interval_not_by_wall_clock_hour():
    """`next = last finished + 6 h`, wherever that lands on the clock.

    The old daemon answered "tomorrow 09:00" for every one of these; the interval must
    answer 07:10, 10:30, and 09:00 + 6 h exactly. 09:00 is the sweep the report measured
    -- the point is that the NEXT one is due at 15:00 the same day, not the next 09:00.
    """
    finished = datetime(2026, 11, 11, 1, 10)
    assert schedule.next_due_at(finished, CADENCE) == datetime(2026, 11, 11, 7, 10)

    finished = datetime(2026, 11, 11, 4, 30)
    assert schedule.next_due_at(finished, CADENCE) == datetime(2026, 11, 11, 10, 30)

    finished = datetime(2026, 11, 11, 9, 0)
    assert schedule.next_due_at(finished, CADENCE) == datetime(2026, 11, 11, 15, 0)
    assert schedule.next_due_at(finished, CADENCE) != datetime(2026, 11, 12, 9, 0)

    # A shorter, fractional interval moves the due time by the interval, not to an hour.
    exact = schedule.Cadence(interval_hours=2.5, full_resweep_every_days=7)
    assert schedule.next_due_at(datetime(2026, 11, 11, 9, 0), exact) == datetime(
        2026, 11, 11, 11, 30
    )


def test_the_interval_is_anchored_to_the_last_finished_sweep_in_the_database(temp_db):
    """The schedule reads `scan_runs`, so a restart cannot reset the clock."""
    _finish_sweep(datetime(2026, 11, 11, 4, 0), schedule.KIND_INCREMENTAL)

    now = datetime(2026, 11, 11, 6, 0)
    plan = worker.daemon_schedule_state(CADENCE, now=now)

    assert plan.run_now is False
    last = database.last_finished_sweep()
    assert last["kind"] == schedule.KIND_INCREMENTAL
    # `completed_at` is naive UTC; the plan's due time is local, so compare the wait,
    # which is the interval itself and therefore timezone-independent.
    assert plan.wait_seconds == 4 * 3600
    assert plan.next_due_at - worker._as_datetime(last["completed_at"]) == timedelta(hours=6)


def test_a_restart_inside_the_interval_waits_rather_than_rescheduling_from_boot():
    """`now + interval` on every boot is the bug: a container restarting hourly never scans."""
    finished = datetime(2026, 11, 11, 9, 0)
    now = datetime(2026, 11, 11, 10, 0)  # one hour into a six-hour interval

    plan = schedule.plan_on_boot(finished, [schedule.KIND_FULL], CADENCE, now)

    assert plan.run_now is False
    assert plan.missed is False
    assert plan.wait_seconds == 5 * 3600


# ---------------------------------------------------------------------------
# (b) a missed run: exactly one catch-up, then the interval
# ---------------------------------------------------------------------------
def test_a_restart_after_a_missed_run_scans_once_then_resumes_the_interval():
    """8 h of downtime -> ONE sweep, then the next wait is 6 h, not 0 and not two sweeps.

    Both failure modes of naive code are excluded by the same test: never scanning (the
    due time is in the past and the plan waits for the *next* one) and stampeding (a
    replay of every missed interval). The only way to get one sweep is to run on boot
    and then anchor the interval to the END of that run.
    """
    finished = datetime(2026, 11, 10, 19, 0)  # due 2026-11-11 01:00
    now = datetime(2026, 11, 11, 9, 0)  # 8 h late -- at least one interval missed

    plan = schedule.plan_on_boot(finished, [schedule.KIND_FULL], CADENCE, now)

    assert plan.run_now is True, "a missed run must be caught up"
    assert plan.missed is True
    assert plan.wait_seconds == 0
    # Exactly one: the plan is a single sweep, and that sweep resets the clock to the end
    # of itself + the interval -- not to the number of intervals that were missed.
    resumed = schedule.after_run(plan.kind, plan.sweeps_since_full, CADENCE, now)
    assert resumed.run_now is False
    assert resumed.next_due_at == now + timedelta(hours=6)
    assert resumed.wait_seconds == 6 * 3600


def test_a_first_boot_with_no_history_scans_once_immediately():
    """A fresh volume has nothing to wait for, and its first sweep is FULL."""
    now = datetime(2026, 11, 11, 9, 0)

    plan = schedule.plan_on_boot(None, [], CADENCE, now)

    assert plan.run_now is True
    assert plan.missed is False
    assert plan.kind == schedule.KIND_FULL


def test_a_boot_after_a_missed_run_runs_the_daemon_loop_exactly_once(
    temp_db, monkeypatch, capsys
):
    """The loop itself: one `run_scan` for a missed run, then it waits the interval.

    The pure tests above prove the arithmetic; this one proves `daemon_loop()` uses it.
    `asyncio.sleep` is faked, so nothing really waits: each wait is recorded and the
    sweep that "ran" is written to `scan_runs` the way a real one would be, so the next
    plan is computed from a real anchor instead of a guess.
    """
    # Three intervals ago: three sweeps were missed.
    _finish_sweep(datetime.now() - timedelta(hours=20), schedule.KIND_FULL)

    calls = []
    # Each fake chunk belongs to the *current* wait; the loop's waits are the chunk sums.
    # A scan ends the wait that preceded it, so the bucket is reset when one starts.
    waits: list = []
    bucket: list = []
    state = {"scanning": False}
    # §T82: the saved items' re-check is the same loop's second cadence. This test is about
    # the SWEEP's schedule, so the watchlist pass is pinned as not-due — which is also the
    # real answer for a daemon with nothing saved, and keeps every number below byte-identical
    # to the pre-§T82 expectation instead of depending on what this temp DB happens to hold.
    monkeypatch.setattr(worker, "watchlist_due_in_seconds", lambda now=None: float("inf"))

    async def fake_run_scan(**kwargs):
        calls.append(kwargs)
        # The real `run_scan` writes the sweep's row as its last act; mirror that here so
        # the next `daemon_schedule_state()` is computed from a real anchor.
        _finish_sweep(datetime.now(), kwargs.get("kind"))
        state["scanning"] = True
        return {"status": "completed"}

    async def fake_sleep(seconds):
        # The real loop sleeps in <=600 s chunks (`_sleep_in_chunks`); only the chunk
        # calls are the loop's waits, so record those (a total, not 36 x 600).
        if seconds > worker._SLEEP_CHUNK_SECONDS:
            raise AssertionError(f"the loop itself slept {seconds}s; it must chunk")
        if state["scanning"]:
            state["scanning"] = False
            bucket.clear()
        bucket.append(seconds)
        # One 6 h wait is 36 chunks of 600 s (the last one absorbs the remainder).
        if len(bucket) >= 36:
            waits.append(sum(bucket))
            bucket.clear()
            if len(waits) >= 2:
                raise asyncio.CancelledError

    monkeypatch.setattr(worker, "run_scan", fake_run_scan)
    monkeypatch.setattr(worker.asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(worker, "run_retention_safely", lambda: {})

    with pytest.raises(asyncio.CancelledError):
        asyncio.run(worker.daemon_loop())

    # Exactly one catch-up sweep -- not zero, and not one per missed interval.
    assert len(calls) == 1
    assert calls[0]["kind"] == schedule.KIND_INCREMENTAL
    assert calls[0]["full_resweep"] is False
    # ... then the interval resumes: ~6 h of waiting, twice (36 chunks + remainder).
    assert len(waits) >= 2
    for wait in waits[:2]:
        assert 5.9 * 3600 <= wait <= 6.1 * 3600

    # The startup line the container will print names the real cadence (§T78 (d)), and it
    # replaces the "Daily scheduler active" line that made the once-a-day sweep look fine.
    out = capsys.readouterr().out
    assert "[DAEMON] cadence: incremental every 6 h; full resweep every 7 days" in out
    assert "Daily scheduler" not in out
    # ... and it says, in words, that this boot was a catch-up rather than a fresh schedule.
    assert "running ONE catch-up sweep now, then resuming the interval" in out


# ---------------------------------------------------------------------------
# (c) every Nth sweep is a full resweep, and the kind is recorded
# ---------------------------------------------------------------------------
def test_every_nth_sweep_is_a_full_resweep():
    """7 days at a 6-hour interval is every 28th sweep; the 27 between are cheap.

    The pre-§T78 rule (`last_full_sweep != today`) answers "full" once per calendar day,
    which at 6 h is every 4th sweep -- and it re-answered "full" after every restart.
    """
    assert CADENCE.sweeps_per_full == 28

    kinds = []
    for index in range(1, 61):
        # A fresh history starts with the FULL sweep (`sweep_kind_at(1)`); every later
        # sweep asks the same question the daemon asks from `scan_runs`.
        kind = schedule.sweep_kind_at(index, CADENCE)
        kinds.append(kind)

    fulls = [i for i, kind in enumerate(kinds, start=1) if kind == schedule.KIND_FULL]
    # The 1st (fresh install), then every 28th: 28, 56. A full sweep is cycle position 1,
    # so 27 cheap sweeps follow it -- a full sweep never lands twice in a row, and the
    # cycle is exactly `sweeps_per_full` (28) long.
    assert fulls == [1, 28, 56]
    assert kinds.count(schedule.KIND_INCREMENTAL) == 57
    # The cycle is exactly `sweeps_per_full` long *including* the full sweep: after the
    # 28th, the 56th is the next full (56 - 28 = 28). The 1st is the bootstrap, so the
    # first gap is one shorter (the first sweep is full before any cheap one runs).
    assert [b - a for a, b in zip(fulls, fulls[1:])] == [27, 28]
    # The two answers agree: boot with this history asks for the next sweep's kind.
    assert schedule.kind_for_next_sweep(
        schedule.sweeps_since_full_resweep(kinds), CADENCE
    ) == schedule.KIND_INCREMENTAL  # 58, 59, 60 were cheap -> 3 since the last full


def test_the_full_resweep_count_comes_from_the_recorded_kinds():
    """The cadence is read from `scan_runs`, so a restart neither resets nor skips it."""
    # 27 cheap sweeps after the last full one -> the next sweep is the full one.
    kinds = [schedule.KIND_FULL] + [schedule.KIND_INCREMENTAL] * 27
    assert schedule.kind_for_next_sweep(
        schedule.sweeps_since_full_resweep(kinds), CADENCE
    ) == schedule.KIND_FULL

    # 26 cheap sweeps -> still cheap.
    kinds = [schedule.KIND_FULL] + [schedule.KIND_INCREMENTAL] * 26
    assert schedule.kind_for_next_sweep(
        schedule.sweeps_since_full_resweep(kinds), CADENCE
    ) == schedule.KIND_INCREMENTAL


def test_a_row_with_no_recorded_kind_does_not_reset_the_cadence():
    """Rows written before §T78 have NULL: they can neither prove nor postpone a full."""
    kinds = [schedule.KIND_FULL] + [schedule.KIND_INCREMENTAL] * 26 + [None]
    assert schedule.sweeps_since_full_resweep(kinds) == 27


def test_the_interval_and_the_cadence_are_configurable():
    """7 days at 2 h, or 3 days at 6 h: the count follows; a sub-interval cadence is 1."""
    assert schedule.sweeps_per_full_resweep(2, 7) == 84
    assert schedule.sweeps_per_full_resweep(6, 3) == 12
    assert schedule.sweeps_per_full_resweep(6, 1) == 4
    # "Full more often than the interval" collapses to every sweep, never to 0.
    assert schedule.sweeps_per_full_resweep(24, 0.5) == 1
    assert schedule.sweeps_per_full_resweep(0, 7) == 1


def test_run_scan_records_which_kind_of_sweep_it_was(temp_db, monkeypatch):
    """Acceptance (c): the kind is *recorded*, so the cadence can be proved from data."""
    monkeypatch.setattr(worker, "BrowserManager", ExplodingBrowser)
    monkeypatch.setattr(worker, "update_exchange_rate", lambda *a, **k: 0.062)

    asyncio.run(worker.run_scan(platform_filter="mercari", kind=schedule.KIND_INCREMENTAL))
    asyncio.run(worker.run_scan(platform_filter="mercari", kind=schedule.KIND_FULL))
    asyncio.run(worker.run_scan(platform_filter="mercari"))  # a UI / CLI scan

    assert _kinds() == [schedule.KIND_INCREMENTAL, schedule.KIND_FULL, None]
    assert database.recent_sweep_kinds() == [
        schedule.KIND_INCREMENTAL,
        schedule.KIND_FULL,
        None,
    ]


# ---------------------------------------------------------------------------
# (d) the startup line names the real cadence
# ---------------------------------------------------------------------------
def test_the_startup_line_states_the_real_cadence_and_the_next_due_time():
    # One cheap sweep since the last full one -> the next sweep is incremental.
    plan = schedule.plan_on_boot(
        datetime(2026, 11, 11, 9, 0),
        [schedule.KIND_FULL, schedule.KIND_INCREMENTAL],
        CADENCE,
        now=datetime(2026, 11, 11, 9, 38),
    )

    line = schedule.describe_cadence(plan)

    assert "incremental every 6 h" in line
    assert "full resweep every 7 days" in line
    assert "next incremental at" in line
    assert "Daily scheduler" not in line

    # A full resweep due after 27 cheap sweeps says so, in the same words.
    due_full = schedule.plan_on_boot(
        datetime(2026, 11, 11, 9, 0),
        [schedule.KIND_FULL] + [schedule.KIND_INCREMENTAL] * 27,
        CADENCE,
        now=datetime(2026, 11, 11, 9, 38),
    )
    assert schedule.describe_cadence(due_full).startswith(
        "full every 6 h; full resweep every 7 days"
    )


# ---------------------------------------------------------------------------
# (e) the Options dials reach the daemon
# ---------------------------------------------------------------------------
def test_the_daemon_reads_the_saved_scan_dials(temp_db):
    """A value saved on the Options page (`scan.*`) is what `daemon_cadence()` uses."""
    assert worker.daemon_cadence().interval_hours == 6.0

    app_settings.save({"scan_interval_hours": 3, "full_resweep_every_days": 2})

    cadence = worker.daemon_cadence()
    assert cadence.interval_hours == 3.0
    assert cadence.full_resweep_every_days == 2.0
    assert cadence.sweeps_per_full == 16  # 2 days at 3 h

    # Clearing a field hands it back to `.env`.
    app_settings.save({"scan_interval_hours": None})
    assert worker.daemon_cadence().interval_hours == 6.0


def test_the_scan_namespace_is_implemented_and_exported(temp_db):
    """`scan.*` was reserved until this card; it is now a real, described namespace.

    §T82 added one more field to the same namespace (`watchlist_rescan_hours`, the saved
    listings' own re-check — *when the daemon does work*, the same kind of knob). The
    namespace is therefore this card's four fields **plus** that one, and the assertion
    names both tables so a future field cannot slip in unannounced in either direction.
    """
    payload = app_settings.describe_all()
    expected = set(app_settings.SCAN_SPECS) | set(app_settings.WATCHLIST_SPECS)

    assert set(payload["scan"]) == expected
    field = payload["scan"]["scan_interval_hours"]
    assert field["implemented"] is True
    assert field["namespace"] == "scan"
    assert field["value"] == 6.0
    assert field["overridden"] is False
    assert payload["namespaces"]["scan"] == list(app_settings.SCAN_SPECS) + list(
        app_settings.WATCHLIST_SPECS
    )


def test_a_preferred_hour_can_only_delay_a_sweep_and_never_pull_it_earlier():
    """The optional preferred hour is a nudge forward, never an early sweep.

    If it could pull a sweep inside its interval it would make the cheap sweep
    expensive, which is the whole reason the interval replaced the fixed hour.
    """
    nine = datetime(2026, 11, 11, 9, 0)
    plan = schedule.after_run(schedule.KIND_INCREMENTAL, 1, CADENCE, nine)  # due 15:00
    assert worker.next_wait_seconds(plan, now=nine, preferred_hour=18) == 9 * 3600
    # 06:00 has already passed today, so the nudge is to tomorrow -- still >= interval.
    assert worker.next_wait_seconds(plan, now=nine, preferred_hour=6) == 21 * 3600
    # No preference -> exactly the interval.
    assert worker.next_wait_seconds(plan, now=nine) == 6 * 3600


def test_the_config_dials_exist_and_no_hour_is_scheduled_on_any_more():
    """The knobs exist, are positive, and the schedule has no clock-of-day parameter."""
    assert config.SCAN_INTERVAL_HOURS > 0
    assert config.FULL_RESWEEP_EVERY_DAYS > 0
    # The legacy `DAILY_SCAN_*` constants stay (documented, harmless), but the schedule
    # cannot be expressed by them: `next_due_at` takes no hour or minute at all.
    params = inspect.signature(schedule.next_due_at).parameters
    assert "hour" not in params and "minute" not in params