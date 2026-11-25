"""When the daemon's next sweep is due, and whether it is the cheap one or the full one.

Why this module exists (TASKS.md §T78). The daemon used to schedule itself on a
wall-clock hour -- `DAILY_SCAN_HOUR:DAILY_SCAN_MINUTE` every day -- and said so in
one log line:

    [DAEMON] Daily scheduler active. Scheduled for 09:00 local time.

The user read that as "pulled automatically" and the feed still said *"1d ago"*: the
sweep really was once a day, but nothing in the product let that be seen or changed.
So the schedule is now an **interval**: the next sweep is due `SCAN_INTERVAL_HOURS`
after the last one *finished*, and every `FULL_RESWEEP_EVERY_DAYS`-th day's worth of
sweeps is a full resweep while the ones between are incremental (the §T13.5
known-key stop keeps those cheap).

Everything here is pure: the clock is a parameter, the settings are parameters, and
nothing sleeps or writes. `daemon_loop()` is the thin async shell around it, which is
what makes all of this testable without waiting six hours (CONTRIBUTING §5 item 5).

Four decisions worth stating, because each one is a bug the naive version has:

1. **The interval is measured from the last FINISHED sweep, not from boot.** A
   container that restarts every hour and computed `next = now + interval` on boot
   would never scan at all -- the clock would reset before it ever expired. So
   `next_due_at()` is built on the last sweep read from the database (§T78 (b)).
2. **A missed sweep catches up exactly once.** If the next due time is already in
   the past -- downtime, a restart, a long boot -- `plan_on_boot()` answers "run one
   now" and the interval resumes from the *end of that run*. It never replays the
   number of intervals that were missed, and it never skips the run either.
3. **The full/incremental cadence is counted, not dated.** "Every 7th day's worth of
   sweeps is full" is a count of sweeps; a calendar-day rule (the pre-§T78
   `last_full_sweep != today`) turns one sweep a day into one full sweep a day, and
   would make *every* sweep of a 6-hour schedule full.
4. **The database is the memory.** The count of sweeps since the last full one is
   read back from `scan_runs`, so a restart does not silently make the next sweep
   full (the old in-memory `last_full_sweep`) nor starve the full sweep for as long
   as the process keeps restarting.
"""
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Optional

# The two dials' defaults. `.env` (through `config.py`) sets the defaults the
# Options page shows, and a value saved on that page overrides it -- the same
# precedence every other stored setting follows (§T66).
DEFAULT_SCAN_INTERVAL_HOURS = 6
DEFAULT_FULL_RESWEEP_EVERY_DAYS = 7

# What a `scan_runs` row was: the cheap sweep that stops on the known keys, or the
# exhaustive one `known_keys_for_scan(full_resweep=True)` re-reads every page for.
KIND_INCREMENTAL = "incremental"
KIND_FULL = "full"

# A full resweep happens every N days, and a day holds `24 / interval` sweeps, so
# "every 7 days" is "every 28th sweep" at a 6-hour interval. The count is what the
# schedule can actually keep (`sweeps_since_full`), so it is the one recorded.
HOURS_PER_DAY = 24


def sweeps_per_full_resweep(interval_hours: float, every_days: float) -> int:
    """How many sweeps fit between two full resweeps: `every_days` of `interval_hours`.

    Clamped to at least 1: a user who asks for a full resweep more often than the
    sweep interval is asking for "every sweep is full", which is what `1` means.
    Rounded rather than floored so a 5-hour interval over 7 days (33.6) is 34 sweeps,
    i.e. the full sweep comes very slightly *later* than the requested day count --
    the cheap direction to be wrong in for the store being read.
    """
    interval = _positive_float(interval_hours, 0.0)
    days = _positive_float(every_days, 0.0)
    if interval <= 0 or days <= 0:
        return 1
    return max(1, round(days * HOURS_PER_DAY / interval))


def _positive_float(raw: Any, fallback: float) -> float:
    """`raw` as a positive float, or `fallback` -- so a `None` cannot reach a wait."""
    if raw is None or isinstance(raw, bool):
        return float(fallback)
    try:
        value = float(str(raw).strip())
    except (TypeError, ValueError):
        return float(fallback)
    return value if value > 0 else float(fallback)


@dataclass(frozen=True)
class Cadence:
    """The two dials, as one object: the interval and the full-resweep cadence."""

    interval_hours: float
    full_resweep_every_days: float

    @property
    def interval(self) -> timedelta:
        return timedelta(hours=max(0.0, float(self.interval_hours)))

    @property
    def sweeps_per_full(self) -> int:
        return sweeps_per_full_resweep(self.interval_hours, self.full_resweep_every_days)

    @classmethod
    def from_settings(cls, interval_hours: Any = None, every_days: Any = None) -> "Cadence":
        """A `Cadence` from two possibly-junk values, falling back to the defaults.

        Values normally arrive from `settings.resolve()` (validated there), but
        `daemon_loop()` and the tests also pass them directly, so a `None` or a bad
        string must not be able to make the daemon divide by zero or wait a negative
        time.
        """
        return cls(
            _positive_float(interval_hours, DEFAULT_SCAN_INTERVAL_HOURS),
            _positive_float(every_days, DEFAULT_FULL_RESWEEP_EVERY_DAYS),
        )


def next_due_at(last_finished: Optional[datetime], cadence: Cadence,
                now: Optional[datetime] = None) -> datetime:
    """When the next sweep is due: `last_finished + interval`.

    * `last_finished` is the `completed_at` (or `started_at`) of the last sweep that
      finished, or `None` when none ever has -- then the sweep is due **now**,
      because a daemon with no history has nothing to wait for.
    * `now` is a floor for that no-history case only. A due time already in the past
      stays in the past, so `plan_on_boot()` can see that a run was missed; `now`
      never moves a real interval.
    """
    if last_finished is None:
        return now or datetime.now()
    return last_finished + cadence.interval


@dataclass(frozen=True)
class BootPlan:
    """What `daemon_loop()` should do as it starts, and what it should say about it.

    `run_now` is the catch-up: exactly one sweep when the due time has already
    passed (or nothing has ever run). `next_due_at` is what the plan believes, so the
    log line and the first wait are the same number rather than two computations
    that can disagree.
    """

    run_now: bool
    next_due_at: datetime
    seconds_until_due: float
    missed: bool
    kind: str
    sweeps_since_full: int
    cadence: Cadence

    @property
    def wait_seconds(self) -> float:
        """How long to sleep before the first sweep: `0` when it runs immediately."""
        return 0.0 if self.run_now else max(0.0, self.seconds_until_due)


def plan_on_boot(last_finished: Optional[datetime],
                 sweep_kinds: Optional[list] = None,
                 cadence: Optional[Cadence] = None,
                 now: Optional[datetime] = None) -> BootPlan:
    """The restart-safe plan (§T78 (a) and (b)).

    `sweep_kinds` is the *finished* sweeps' kinds, oldest first -- read from
    `scan_runs` -- so the count of sweeps since the last full one survives a restart.
    A `None` or empty history counts as zero, which makes the first ever sweep a FULL
    one: a fresh database has nothing to be incremental against, the same safe
    direction the pre-§T78 daemon chose.

    Three outcomes, and the middle one is the bug this card exists for:

    * no history -> run once now (a fresh install scans on boot);
    * `now >= last_finished + interval` -> run **once** now (a missed run is caught
      up, and only caught up -- not replayed hour by hour);
    * `now <  last_finished + interval` -> wait the remainder. A restart therefore
      neither skips a sweep nor postpones one.
    """
    cadence = cadence or Cadence.from_settings()
    now = now or datetime.now()
    due = next_due_at(last_finished, cadence, now)
    missed = last_finished is not None and now >= due
    kinds = list(sweep_kinds or [])
    sweeps_since_full = sweeps_since_full_resweep(kinds)
    # No finished sweep at all is a first boot: it runs the FULL sweep, whatever the
    # `every N days` count would otherwise say (`sweep_kind_at(1)`).
    kind = (
        KIND_FULL if not kinds
        else kind_for_next_sweep(sweeps_since_full, cadence)
    )
    return BootPlan(
        run_now=last_finished is None or missed,
        next_due_at=due,
        seconds_until_due=(due - now).total_seconds(),
        missed=missed,
        kind=kind,
        sweeps_since_full=sweeps_since_full,
        cadence=cadence,
    )


def sweeps_since_full_resweep(kinds) -> int:
    """How many finished sweeps there have been since the last FULL one.

    `kinds` is the finished sweeps oldest-first. An unknown kind -- a row written
    before §T78, which recorded no kind at all -- counts as a sweep that did **not**
    reset the cadence: an old row cannot prove a full resweep happened, and letting it
    reset the count would postpone the next full sweep by a whole cycle.
    """
    count = 0
    for kind in kinds:
        if kind == KIND_FULL:
            count = 0
        else:
            count += 1
    return count


def kind_for_next_sweep(sweeps_since_full: int, cadence: Cadence) -> str:
    """The kind of the sweep due after `sweeps_since_full` sweeps since the last full.

    With `every = 7 days` at 6 h that is `28`: the 1st, 29th, 57th … sweep is full.

    The rule is *this sweep is the `sweeps_per_full`-th since the last full one*:

    * `27` sweeps since the last full one -> the next one is the 28th, so it **is** full,
      and exactly 27 cheap sweeps sit between two fulls (`28 % 28 == 0`);
    * a full sweep resets the count to 0 (`sweeps_since_full_resweep`), so 27 more sweeps
      follow and then the 28th is full again -- never two fulls back to back;
    * `sweeps_per_full == 1` ("every sweep is full") is the one case where 0 is full.

    The pre-§T78 `last_full_sweep != today` rule could not express this: it answered off
    the calendar, so at 6 h it made one sweep a day full regardless of the count.
    """
    per_full = max(1, int(cadence.sweeps_per_full))
    since = max(0, int(sweeps_since_full))
    return KIND_FULL if (since + 1) % per_full == 0 else KIND_INCREMENTAL


def sweep_kind_at(index: int, cadence: Cadence) -> str:
    """The kind of the `index`-th sweep of a run that started with no history (1-based).

    The two call sites above answer "what is due next, given N already finished" and
    "what comes after a finished sweep". This is the third question a reader asks --
    *"what does the first 60 sweeps look like?"* -- and it is the one a fresh database
    starts from, so sweeping from it must treat the **first** sweep as FULL: a new
    install has no stored rows for the known-key stop to stop on, and the §T13.5 rule is
    that an incremental sweep is never the only sweep. `daemon_schedule_state()` gets the
    same answer because `plan_on_boot()` is what bootstraps the count from `scan_runs`.
    """
    if index <= 1:
        return KIND_FULL
    # The 1st sweep is the full one the count is measured from, so the `index`-th sweep
    # has `index - 1` sweeps between it and the 1st -- which is exactly what
    # `kind_for_next_sweep()` expects.
    return kind_for_next_sweep(index - 1, cadence)


def after_run(plan_kind: str, sweeps_since_full: int, cadence: Cadence,
              finished_at: Optional[datetime] = None) -> BootPlan:
    """The plan right after a sweep of `plan_kind` finished -- i.e. the next wait.

    This is the interval resuming: `next_due_at = finished_at + interval`, whatever
    the previous due time was, so a catch-up run does not leave the schedule shifted
    by however late it started.
    """
    finished_at = finished_at or datetime.now()
    since = 0 if plan_kind == KIND_FULL else sweeps_since_full + 1
    return BootPlan(
        run_now=False,
        next_due_at=finished_at + cadence.interval,
        seconds_until_due=cadence.interval.total_seconds(),
        missed=False,
        kind=kind_for_next_sweep(since, cadence),
        sweeps_since_full=since,
        cadence=cadence,
    )


def describe_cadence(plan: BootPlan) -> str:
    """The startup line: the **real** cadence, in words, with the next due time.

    The pre-§T78 line (`Daily scheduler active. Scheduled for 09:00 local time.`) is
    what made a once-a-day sweep look like "automated pulls". This one cannot: it
    names the interval, the full-resweep cadence, whether this boot is a catch-up, and
    when the next sweep is actually due:

        incremental every 6 h; full resweep every 7 days (28 sweeps);
        next incremental at 2026-11-11 15:38
    """
    interval = _trim(plan.cadence.interval_hours)
    every = _trim(plan.cadence.full_resweep_every_days)
    line = (
        f"{plan.kind} every {interval} h; "
        f"full resweep every {every} days ({plan.cadence.sweeps_per_full} sweeps); "
        f"next {plan.kind} at {plan.next_due_at.strftime('%Y-%m-%d %H:%M')}"
    )
    if plan.run_now:
        line += " (already due -- one catch-up sweep starts now)"
    return line


def _trim(value: float) -> str:
    """`6.0` -> `6`, `2.5` -> `2.5`: the dial as a user would write it."""
    return f"{float(value):g}"