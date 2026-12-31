"""The per-platform time slice and the per-platform `scan_runs` row (TASKS.md §T30).

§T29 made the sweep's *order* fair: `interleave_platforms()` gives every platform one
turn before any platform gets a second, so a sweep cut short has still advanced every
store. That fixed *who goes first*, not *how long anyone may stay*: at the measured
~19 s per target, Rakuten's 141 targets are ~45 minutes of a sweep whose clock is ~2
hours, so the stores queued behind it start late or not at all — the 2026-10-30/31
kills in slow motion.

This card adds the other half, and these tests pin the three things it promises:

1. `worker.PlatformBudget` cuts **one platform's** clock, not the sweep's; a slice
   shorter than a single target still lets that target finish (an abort mid-walk would
   store a partial page and call it complete).
2. A cut is *legible*: `[budget] <platform>: time slice spent after Ns of Ms (… left for
   the next sweep)` reaches the sweep row's `error_log`, and the platform's own row.
3. One `scan_runs` row per platform per sweep, linked by `sweep_id`, closed on the
   normal path **and** on the crash path — and `last_run` still means the sweep, not
   whichever platform row was written last.

`GET /api/scan/status` serves the same evidence as `platforms[]` with the exact
snake_case names `PlatformScanStatus` (src/types.ts) already reads; the last test is
that contract, because a second spelling is how "never scanned" ends up printed next
to a row count again.

No browser, no network: `BrowserManager` is replaced and the clock is a fake.

§T42 added the other half of the last contract: `platforms[].blocked` was only ever
asserted as `0`, so nothing exercised the merge that attributes a WAF block to the store
it happened on — the number §T33's strip needs to say "blocked" rather than "empty".
"""
import asyncio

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
    worker.IS_SCAN_RUNNING = False
    yield
    worker.IS_SCAN_RUNNING = False


class _Clock:
    """A monotonic clock the test moves by hand (`worker.monotonic` is patched)."""

    def __init__(self, start: float = 1000.0):
        self.now = start

    def __call__(self) -> float:
        return self.now

    def tick(self, seconds: float) -> None:
        self.now += seconds


class _FakeBrowser:
    """BrowserManager stand-in that hands the loop a context and does nothing."""

    def __init__(self, *args, **kwargs):
        pass

    async def __aenter__(self):
        return object()

    async def __aexit__(self, *exc_info):
        return False


def _target(target_id: int, platform: str) -> dict:
    return {
        "id": target_id,
        "platform": platform,
        "url": f"https://example.test/{platform}/{target_id}",
        "brand_name": "Mihara Yasuhiro",
    }


def _run_rows():
    with database.get_connection() as conn:
        return [
            dict(row)
            for row in conn.execute(
                "SELECT id, platform, status, sweep_id, error_log FROM scan_runs ORDER BY id"
            ).fetchall()
        ]


def _offline_scan(monkeypatch, targets, platform_delay=100.0, clock=None):
    """Wire `run_scan()` to the fake browser, a fake clock and a recorded scrape."""
    clock = clock or _Clock()
    seen = []

    async def fake_scrape(*args, url=None, **kwargs):
        seen.append(args[1] if len(args) > 1 else url)
        clock.tick(platform_delay)
        return []

    monkeypatch.setattr(worker, "BrowserManager", _FakeBrowser)
    monkeypatch.setattr(worker, "get_targets", lambda **kwargs: list(targets))
    monkeypatch.setattr(worker, "update_exchange_rate", lambda: 0.062)
    monkeypatch.setattr(worker, "monotonic", clock)
    for name in ("scrape_rakuten", "scrape_mercari", "scrape_trefac", "scrape_kindal"):
        monkeypatch.setattr(worker, name, fake_scrape)
    monkeypatch.setattr(worker, "polite_sleep", lambda *a, **k: asyncio.sleep(0))
    return clock, seen


# ---------------------------------------------------------------------------
# The slice itself
# ---------------------------------------------------------------------------

def test_the_slice_defaults_to_the_config_knob(monkeypatch):
    monkeypatch.setattr(worker, "MAX_SECONDS_PER_PLATFORM", 42)
    assert worker.PlatformBudget().max_seconds == 42


def test_zero_means_unlimited():
    budget = worker.PlatformBudget(max_seconds=0)

    assert budget.may_scan("rakuten", 0.0) is True
    budget.record("rakuten", 10_000.0)
    assert budget.may_scan("rakuten", 99_999.0) is True


def test_one_platforms_slice_never_cuts_another():
    budget = worker.PlatformBudget(max_seconds=300)

    assert budget.may_scan("rakuten", 100.0) is True   # slice opens here
    budget.record("rakuten", 500.0)                    # 400 s later

    assert budget.may_scan("rakuten", 500.0) is False
    # mercari has not started, so waiting in the queue costs it nothing.
    assert budget.may_scan("mercari", 500.0) is True
    assert budget.spent("mercari") == 0.0
    assert budget.spent("rakuten") == 400.0


def test_a_slice_shorter_than_one_target_still_allows_that_target():
    budget = worker.PlatformBudget(max_seconds=5)

    assert budget.may_scan("kindal", 0.0) is True   # a started target always finishes
    budget.record("kindal", 19.0)                   # ...and overshoots the slice

    assert budget.may_scan("kindal", 19.0) is False  # the *next* one is refused


# ---------------------------------------------------------------------------
# A whole sweep: the cut, the note, and the per-platform rows
# ---------------------------------------------------------------------------

def test_a_sweep_stops_at_the_slice_and_says_what_it_left(temp_db, monkeypatch):
    """rakuten is cut after one target; mercari is untouched by rakuten's clock."""
    targets = [
        _target(1, "rakuten"),
        _target(2, "mercari"),
        _target(3, "rakuten"),
        _target(4, "rakuten"),
    ]
    monkeypatch.setattr(worker, "MAX_SECONDS_PER_PLATFORM", 150)
    clock, seen = _offline_scan(monkeypatch, targets, platform_delay=100.0)

    result = asyncio.run(worker.run_scan())

    # Interleaved order [rakuten1, mercari2, rakuten3, rakuten4]; rakuten's slice is
    # 150 s and each target costs 100 s, so target 3 is the first refusal.
    assert seen == ["https://example.test/rakuten/1", "https://example.test/mercari/2"]
    assert result["status"] == "completed_with_warnings"
    assert result["total_found"] == 0

    rows = _run_rows()
    sweep = rows[0]
    children = {row["platform"]: row for row in rows[1:]}
    assert sweep["platform"] == "all" and sweep["sweep_id"] is None
    assert set(children) == {"rakuten", "mercari"}
    assert all(row["sweep_id"] == sweep["id"] for row in children.values())

    # The note states the cut, in numbers: 200 s of clock on rakuten, 1 target done,
    # the other 2 deferred to the next sweep (deferred, not dropped).
    note = "[budget] rakuten: time slice spent after 200s of 150s (1 target(s) scanned, 2 left for the next sweep; MAX_SECONDS_PER_PLATFORM)"
    assert note in sweep["error_log"]
    assert note in children["rakuten"]["error_log"]
    assert children["rakuten"]["status"] == "completed_with_warnings"
    # The platform that was not cut keeps a clean row.
    assert children["mercari"]["status"] == "completed"
    assert children["mercari"]["error_log"] == ""


def test_a_cut_target_is_never_stamped_as_scanned(temp_db, monkeypatch):
    """A deferred target must keep `last_scanned_at` NULL, or the rotation skips it.

    `mark_targets_scanned()` is what "did we look at this?" means, and §T2's
    rotation reads it: stamping a target the slice refused would rotate it *behind*
    ones that were actually scanned.
    """
    targets = [_target(1, "rakuten"), _target(2, "rakuten")]
    monkeypatch.setattr(worker, "MAX_SECONDS_PER_PLATFORM", 150)
    marked = []
    monkeypatch.setattr(worker, "mark_targets_scanned", lambda ids: marked.extend(ids))
    _offline_scan(monkeypatch, targets, platform_delay=200.0)

    asyncio.run(worker.run_scan())

    assert marked == [1]


def test_a_zero_budget_scans_the_whole_sweep(temp_db, monkeypatch):
    targets = [_target(1, "rakuten"), _target(2, "rakuten"), _target(3, "mercari")]
    monkeypatch.setattr(worker, "MAX_SECONDS_PER_PLATFORM", 0)
    _offline_scan(monkeypatch, targets, platform_delay=10_000.0)

    result = asyncio.run(worker.run_scan())

    assert result["status"] == "completed"
    rows = _run_rows()
    assert [row["platform"] for row in rows] == ["all", "rakuten", "mercari"]
    assert all("[budget]" not in (row["error_log"] or "") for row in rows)


def test_a_crash_closes_the_platform_rows_it_opened(temp_db, monkeypatch):
    """A per-platform row must never be left on 'running' by the crash path."""
    targets = [_target(1, "rakuten"), _target(2, "mercari")]
    _offline_scan(monkeypatch, targets)

    async def explode(*args, **kwargs):
        raise RuntimeError("pacing exploded")

    monkeypatch.setattr(worker, "polite_sleep", explode)

    result = asyncio.run(worker.run_scan())

    assert result["status"] == "failed"
    rows = _run_rows()
    assert [row["status"] for row in rows] == ["failed", "failed"]
    assert rows[1]["platform"] == "rakuten" and rows[1]["sweep_id"] == rows[0]["id"]
    assert "pacing exploded" in rows[1]["error_log"]
    assert worker.IS_SCAN_RUNNING is False


def test_last_run_is_the_sweep_not_the_last_platform_row(temp_db, monkeypatch):
    """`get_system_stats()['last_run']` must keep meaning the sweep (§T30 regression).

    Per-platform rows are written *after* the sweep row, so a plain
    `ORDER BY id DESC LIMIT 1` would start reporting a child row — and the dashboard's
    "last scan" would become whichever store happened to be written last.
    """
    targets = [_target(1, "rakuten"), _target(2, "mercari")]
    _offline_scan(monkeypatch, targets)

    asyncio.run(worker.run_scan())

    last_run = database.get_system_stats()["last_run"]
    assert last_run["platform"] == "all"
    assert last_run["sweep_id"] is None


# ---------------------------------------------------------------------------
# `/api/scan/status` -> `platforms[]`, the field §T33 already reads
# ---------------------------------------------------------------------------

def _seed_target(platform: str, label: str, scanned: bool = False) -> int:
    with database.get_connection() as conn:
        cur = conn.execute(
            "INSERT INTO targets (platform, label, url, is_active) VALUES (?, ?, ?, 1)",
            (platform, label, f"https://example.test/{platform}/{label}"),
        )
        target_id = cur.lastrowid
    if scanned:
        database.mark_targets_scanned([target_id])
    return target_id


def _seed_listing(platform: str, key: str) -> None:
    database.upsert_listing(
        item_key=f"{platform}:{key}",
        platform=platform,
        brand_name="miharayasuhiro",
        title=f"{platform} {key}",
        price=1000,
        item_url=f"https://example.test/{platform}/{key}",
    )


def test_scan_status_serves_one_row_per_platform(temp_db):
    _seed_target("rakuten", "miharayasuhiro", scanned=True)
    _seed_target("rakuten", "yohji", scanned=False)
    _seed_target("trefac", "miharayasuhiro", scanned=False)
    for key in ("a", "b", "c"):
        _seed_listing("rakuten", key)
    _seed_listing("ragtag", "a")

    payload = asyncio.run(app_module.api_scan_status())

    rows = {row["platform"]: row for row in payload["platforms"]}
    assert [row["platform"] for row in payload["platforms"]] == sorted(rows)
    # Parked platforms stay in the list: the client owns the `parked` label, and
    # `disabled_platforms` is still echoed beside it.
    assert "ragtag" in rows and "ragtag" in payload["disabled_platforms"]

    rakuten = rows["rakuten"]
    assert rakuten["targets"] == 2
    assert rakuten["targets_scanned"] == 1
    assert rakuten["targets_never_scanned"] == 1
    assert rakuten["last_scanned_at"] is not None
    assert rakuten["listings"] == 3
    assert rakuten["blocked"] == 0

    trefac = rows["trefac"]
    assert trefac["targets"] == 1
    assert trefac["targets_scanned"] == 0
    assert trefac["targets_never_scanned"] == 1
    assert trefac["last_scanned_at"] is None
    assert trefac["listings"] == 0

    # Rows but no targets (a re-seed can lag a scan): the platform still appears, so
    # its rows are never attributed to nobody.
    assert rows["ragtag"]["targets"] == 0
    assert rows["ragtag"]["listings"] == 1


def test_a_blocked_target_is_counted_against_its_own_platform(temp_db, monkeypatch):
    """`platforms[].blocked` is the number §T33's strip needs to say "blocked", not "empty".

    The test above pins `blocked == 0`, which is the healthy case. The behaviour that
    matters to a user is the other one: a store the sweep hit a WAF on must carry its
    own count, or "scanned, 0 rows" is the only thing the pill can say — the exact
    conflation §T33 exists to break. Two stores, three blocks, split per platform.
    """
    _seed_target("rakuten", "miharayasuhiro", scanned=True)
    _seed_target("kindal", "miharayasuhiro", scanned=True)

    blocks = [
        {"platform": "rakuten", "url": "https://example.test/rakuten/1", "reason": "access_denied"},
        {"platform": "rakuten", "url": "https://example.test/rakuten/2", "reason": "challenge_timeout"},
        {"platform": "kindal", "url": "https://example.test/kindal/1", "reason": "access_denied"},
        # A block for a platform with no targets must not invent a row for it.
        {"platform": "ragtag", "url": "https://example.test/ragtag/1", "reason": "access_denied"},
    ]
    monkeypatch.setattr(app_module, "get_waf_blocks", lambda: blocks)

    payload = asyncio.run(app_module.api_scan_status())

    rows = {row["platform"]: row for row in payload["platforms"]}
    assert rows["rakuten"]["blocked"] == 2
    assert rows["kindal"]["blocked"] == 1
    # The sweep-wide totals are unchanged and still count every block, including the
    # parked platform's (which has no row to attribute it to).
    assert payload["progress"]["blocked"] == 4
    assert len(payload["progress"]["blocked_targets"]) == 4


def test_the_platform_row_names_are_the_ones_the_ui_reads(temp_db):
    """`PlatformScanStatus` (src/types.ts) is the contract; a rename is a UI bug."""
    _seed_target("kindal", "miharayasuhiro")

    payload = asyncio.run(app_module.api_scan_status())

    assert payload["platforms"], "expected at least one platform row"
    assert set(payload["platforms"][0]) == {
        "platform",
        "targets",
        "targets_scanned",
        "targets_never_scanned",
        "last_scanned_at",
        "listings",
        "blocked",
    }
    # The pre-§T30 keys are untouched, so §T33's parser keeps working either way.
    assert {"is_running", "progress", "captcha_policy", "display_available",
            "disabled_platforms"} <= set(payload)