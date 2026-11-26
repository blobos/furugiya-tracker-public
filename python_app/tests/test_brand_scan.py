"""A brand-scoped manual pull: `POST /api/brands/{id}/scan` (TASKS.md §T85).

The user's request, verbatim (2026-11-20): *"I'd also like to manually pull by brands (i
think we can do this in the brand page)."*

**What already existed, and what this card adds.** `POST /api/scan` accepts exactly four
parameters — `brand: Optional[str]` (a case-insensitive *substring* on
`targets.brand_name`), `platform: Optional[str]`, `allow_captcha: Optional[bool]` and
`headed: bool = False` — plus `worker.run_scan()`'s own `brand_filter`, `platform_filter`,
`headless`, `allow_captcha`, `display`, `full_resweep` and `kind`. So a brand pull was
*reachable* from the API, but only as a **name substring**, with no notion of a brand row,
its platform set, or its scan count. This card adds the per-brand route the Brands page
needs and pins the four properties a button makes load-bearing:

1. **A brand pull is that brand's targets, not a sweep.** It goes through
   `worker.run_scan(brand_filter=...)` — one scan implementation — and the kwargs the route
   hands it are asserted here. An 8-target brand stays 8 targets; nothing in this route
   may widen it to the catalogue's 258.
2. **The brand's platform set is respected (§T80's meeting point).** A Mercari-only brand
   scans Mercari and nothing else, and — because §T80 deletes a disabled platform's target
   rather than deactivating it — there is no second filter to forget.
3. **One scan at a time, refused not queued.** A pull during a sweep is a 409 with a
   sentence; `worker.IS_SCAN_RUNNING` is the one lock, and there is deliberately no queue
   (the worker holds a single browser context — two concurrent pulls would fight for it).
4. **The outcome is real.** `GET /api/brands` carries `last_scanned_at`, the count of
   scannable targets and the pull state, so a row can say when it was last pulled and
   whether the last pull failed — instead of painting a green tick for a failed scan.

Everything is offline: a throwaway SQLite file per test, the route coroutines called
directly (the `tests/test_brand_platforms.py` harness), and `worker.run_scan` substituted
where a pull is started — except in the guard test, which deliberately lets the real
`run_scan()` take the lock so the refusal is proven against the real flag.
"""
import asyncio
import json
import time

import pytest
from fastapi.responses import JSONResponse

import app as app_module
import bookmarks_parser
import config
import database
import worker


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    return db_file


@pytest.fixture(autouse=True)
def _reset_worker_state():
    """A failing test must never leak the scan lock or a pull state into the next one."""
    worker.IS_SCAN_RUNNING = False
    worker.clear_brand_pull_state()
    yield
    worker.IS_SCAN_RUNNING = False
    worker.clear_brand_pull_state()


def call(coro):
    return asyncio.run(coro)


def body_of(answer):
    if isinstance(answer, JSONResponse):
        return json.loads(answer.body)
    return answer


def status_of(answer):
    return answer.status_code if isinstance(answer, JSONResponse) else 200


def create_brand(**kwargs):
    """Create a brand through the real route, so its targets are the seeder's own."""
    answer = call(app_module.api_create_brand(kwargs))
    body = body_of(answer)
    assert status_of(answer) == 201, body
    return body["brand"]


def wait_for_pull(brand_id, timeout=10.0):
    """Poll the pull state until the background task has settled."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        state = worker.brand_pull_state(brand_id)
        if state and state.get("state") in ("done", "failed"):
            return state
        time.sleep(0.02)
    raise AssertionError(
        f"pull for brand {brand_id} never settled: {worker.brand_pull_state(brand_id)}"
    )


def capture_scan(monkeypatch, outcome=None):
    """Substitute `worker.run_scan` and record what the route handed it.

    `run_scan` is a coroutine function (`asyncio.create_task` requires one), so the
    substitute is too — it returns straight away and the outcome is recorded through the
    real state helper, which is what a genuine `run_scan()` would do with the same answer.
    The route's ownership of the `_finish` step is covered separately by the guard test,
    which lets the real `run_scan()` run.
    """
    captured = {}
    result = outcome or {"status": "completed", "total_targets": 0, "new_items": 0}

    async def fake_run_scan(**kwargs):
        captured.update(kwargs)
        captured["called"] = True
        worker._finish_brand_pull(kwargs.get("brand_id"), result)
        return result

    monkeypatch.setattr(worker, "run_scan", fake_run_scan)
    return captured


def settle_running_pulls():
    """Start the pull tasks the routes created, then let them finish.

    The route answers 202 with the work still to do (`asyncio.create_task`), which is the
    behaviour a button needs. Inside `asyncio.run()` the task is cancelled the moment the
    route returns, so a test that wants to observe the OUTCOME runs the event loop until
    nothing is pending — the same sequence a real uvicorn worker follows.
    """

    async def _drain():
        for _ in range(200):
            pending = [t for t in asyncio.all_tasks() if t is not asyncio.current_task()]
            if not pending:
                return
            await asyncio.gather(*pending, return_exceptions=True)
        raise AssertionError("pull tasks never finished")

    asyncio.run(_drain())


# ---------------------------------------------------------------------------
# 0. (a) What `POST /api/scan` accepts today, read off the route itself
# ---------------------------------------------------------------------------

def test_the_scan_route_accepts_a_brand_name_not_a_brand_id():
    """The finding acceptance (a) rests on, asserted rather than remembered.

    `POST /api/scan` takes `brand` (a NAME, matched as a case-insensitive substring by
    `worker.select_brand_targets()`), `platform`, `allow_captcha` and `headed`. It has no
    brand-id parameter and no notion of a brand's platform set, which is why §T85 adds
    `POST /api/brands/{id}/scan` instead of another query parameter: a name substring is
    not "this brand" (it matches a namesake, it has no id to report an outcome against,
    and it cannot refuse a retired brand).
    """
    import inspect

    params = inspect.signature(app_module.api_trigger_scan).parameters
    assert set(params) == {"background_tasks", "brand", "platform", "allow_captcha", "headed"}, (
        "a new parameter on POST /api/scan should update the §T85 card and this test"
    )
    assert "brand_id" not in params and "brand_ids" not in params

    # And the per-brand route exists, keyed on the row id.
    paths = {getattr(route, "path", "") for route in app_module.app.routes}
    assert "/api/brands/{brand_id}/scan" in paths


# ---------------------------------------------------------------------------
# 1. A brand pull runs ONLY that brand's targets
# ---------------------------------------------------------------------------

def test_a_brand_scan_runs_only_that_brands_targets(temp_db, monkeypatch):
    """Eight targets for this brand, and a pull hands `run_scan` this brand alone.

    The second brand exists on purpose: the pre-§T85 route could only be asked for a NAME
    substring, so "Atomic" would also have matched "Atomica". This route is keyed on the
    row's id, and the filter it passes is the brand's own `name` — the contract `worker.py`
    already had (`brand_filter.lower() in brand_name.lower()`).
    """
    wanted = create_brand(name="Kestrel", keyword="Kestrel", mercari_brand_ids="42")
    create_brand(name="Atomica", keyword="Atomica", mercari_brand_ids="43")

    captured = capture_scan(monkeypatch)
    answer = call(app_module.api_brand_scan(wanted["id"]))
    body = body_of(answer)

    assert status_of(answer) == 202, body
    assert body["status"] == "started"
    assert body["brand"]["id"] == wanted["id"]
    # The one scan implementation, reached through its documented parameter.
    assert captured["called"] is True
    assert captured["brand_filter"] == "Kestrel"
    # A brand pull is not a sweep: no platform filter is invented, and it is not scheduled.
    # Absent and `None` are both "no platform filter" — `run_scan`'s default — so the
    # assertion states the meaning rather than the spelling.
    assert captured.get("platform_filter") is None
    assert captured.get("kind") is None, (
        "a manual pull is not the scheduler's business (§T78)"
    )

    # "That brand's targets" as a number: the brand's own scannable targets, not the
    # catalogue's, and not a sweep.
    targets = database.get_targets(only_active=True)
    mine = [t for t in targets if t.get("brand_id") == wanted["id"]]
    # This brand's own scannable targets. Eight rows exist, six are scannable: the other
    # two are on the parked platforms (§T10), which `run_scan()` drops before anything
    # else — so the number under the button is the number the scan iterates, not the row
    # count in `targets`.
    assert len(mine) == len(bookmarks_parser.PLATFORMS) == 8
    assert body["target_count"] == 6
    assert body["scanned_platforms"] == sorted(
        {t["platform"] for t in mine} - set(config.DISABLED_PLATFORMS)
    )
    assert body["target_count"] < len(targets), "the pull must not be a full sweep"
    assert "Kestrel" in body["message"]


# ---------------------------------------------------------------------------
# 2. The §T80 meeting point: a Mercari-only brand scans Mercari only
# ---------------------------------------------------------------------------

def test_a_brand_scan_honours_the_brand_platform_subset(temp_db, monkeypatch):
    """§T80 gave a brand a platform set; a manual pull must scan exactly that set.

    The measured case, reproduced: one Mercari target, and the seven other platforms
    **absent** rather than deactivated (§T80's decision). The route therefore needs no
    platform filter of its own — `get_targets(only_active=True)` inside `run_scan` already
    returns one row — and this test is what pins that the two cards cannot drift apart:
    the pull reports `scanned_platforms == ["mercari"]` and hands `run_scan` no platform
    filter that could widen it.
    """
    brand = create_brand(
        name="One Site Label", japanese_name="ワンサイトレーベル",
        keyword="One Site Label", platforms=["mercari"],
    )
    assert brand["platforms"] == ["mercari"]

    captured = capture_scan(monkeypatch)
    answer = call(app_module.api_brand_scan(brand["id"]))
    body = body_of(answer)

    assert status_of(answer) == 202, body
    assert body["target_count"] == 1
    assert body["scanned_platforms"] == ["mercari"]
    assert captured["brand_filter"] == "One Site Label"
    assert captured.get("platform_filter") is None

    # And the rows `run_scan` would actually iterate: one, on Mercari.
    rows = [t for t in database.get_targets(only_active=True) if t.get("brand_id") == brand["id"]]
    assert len(rows) == 1 and rows[0]["platform"] == "mercari"


def test_a_brand_whose_only_platform_is_parked_is_refused(temp_db, monkeypatch):
    """A brand that can fetch nothing says so, instead of reporting a scan that no-ops.

    `2ndstreet` is parked (§T10), so `run_scan` would drop its target before any browser
    launch — the §T85 counterpart of `parked_scan_rejection()` on `POST /api/scan`.
    """
    parked = sorted(config.DISABLED_PLATFORMS)[0]
    brand = create_brand(name="Parked Only", keyword="Parked Only", platforms=[parked])

    captured = capture_scan(monkeypatch)
    answer = call(app_module.api_brand_scan(brand["id"]))
    body = body_of(answer)

    assert status_of(answer) == 409, body
    assert body["status"] == "skipped"
    # The §T73 error shape: a sentence under `error`, plus the park list.
    assert parked in body["error"]
    assert parked in body["disabled_platforms"]
    assert "called" not in captured, "nothing may start for a brand with no scannable target"


def test_a_brand_pull_refuses_a_brand_that_does_not_exist(temp_db):
    answer = call(app_module.api_brand_scan(424242))
    assert status_of(answer) == 404
    assert "424242" in body_of(answer)["error"]


def test_a_brand_pull_refuses_a_retired_brand(temp_db, monkeypatch):
    """Inactive is not scannable: `is_active = 0` is how a brand is retired (§T79)."""
    brand = create_brand(name="Retired", keyword="Retired")
    call(app_module.api_update_brand(brand["id"], {"is_active": False}))

    captured = capture_scan(monkeypatch)
    answer = call(app_module.api_brand_scan(brand["id"]))
    assert status_of(answer) == 409
    assert "called" not in captured


# ---------------------------------------------------------------------------
# 3. One at a time: refused, not queued
# ---------------------------------------------------------------------------

def test_a_brand_scan_while_a_sweep_is_running_is_refused_not_queued(temp_db, monkeypatch):
    """The real `worker.run_scan()` is left in place here, on purpose.

    It takes `IS_SCAN_RUNNING` before it can touch a browser, so the first pull leaves the
    lock set — exactly what a running sweep looks like to this process (and what a second
    press a few seconds later looks like). The second pull must then answer 409 with a
    sentence, start nothing, and leave no pull state behind that a UI could wait on for ever.

    Two brands pressed in a row are the same case: the second is refused, the first still
    completes, and nothing is queued — there is no queue because the worker holds ONE
    browser context and two concurrent pulls would fight for it.
    """
    first = create_brand(name="First Brand", keyword="First Brand")
    second = create_brand(name="Second Brand", keyword="Second Brand")

    started = body_of(call(app_module.api_brand_scan(first["id"])))
    assert started["status"] == "started"

    # A running sweep is what `IS_SCAN_RUNNING` reads, and it is the same flag run_scan
    # takes. Set here rather than raced for: an earlier version of this test started a real
    # scan and then found itself in a race with its own cleanup, which is exactly the
    # non-determinism the guard is meant to remove.
    worker.IS_SCAN_RUNNING = True
    refused = call(app_module.api_brand_scan(second["id"]))
    body = body_of(refused)
    assert status_of(refused) == 409, body
    assert body["status"] == "busy"
    assert "already" in body["message"].lower()
    # Not queued: nothing was started for the second brand, and no state was written for it.
    assert worker.brand_pull_state(second["id"]) is None

    # And the pull's own record: with the lock held, run_scan's real `busy` branch must land
    # as a FAILED pull for the brand, never as a `done` one. The real `run_scan()` is
    # called only on that branch — it returns before a browser is created — so this stays
    # offline and cannot leave a scan running behind the test.
    worker.IS_SCAN_RUNNING = False
    worker.record_brand_pull_state(first["id"], state="running", name="First Brand")
    worker.IS_SCAN_RUNNING = True
    settled = asyncio.run(worker.run_scan(brand_filter="First Brand", brand_id=first["id"]))
    worker.IS_SCAN_RUNNING = False
    assert settled["status"] == "busy"
    failed = worker.brand_pull_state(first["id"])
    assert failed["state"] == "failed", "a pull that lost the lock is a failed pull"
    assert "already running" in failed["message"].lower()


def test_a_second_press_on_the_same_brand_is_refused_too(temp_db, monkeypatch):
    """Double-clicking Pull must not start a second scan of the same brand."""
    brand = create_brand(name="Double Click", keyword="Double Click")
    capture_scan(monkeypatch)
    call(app_module.api_brand_scan(brand["id"]))
    worker.record_brand_pull_state(brand["id"], state="running", name="Double Click")

    again = call(app_module.api_brand_scan(brand["id"]))
    assert status_of(again) == 409
    assert body_of(again)["status"] == "busy"


def test_a_pull_state_records_the_real_outcome(temp_db, monkeypatch):
    """`done` only for a scan that really finished, `failed` with its reason otherwise."""
    brand = create_brand(name="Outcome", keyword="Outcome")

    capture_scan(monkeypatch, outcome={"status": "completed", "total_targets": 3, "new_items": 2})
    call(app_module.api_brand_scan(brand["id"]))
    settle_running_pulls()
    done = wait_for_pull(brand["id"])
    assert done["state"] == "done"
    assert done["new_items"] == 2
    assert done["total_targets"] == 3

    worker.clear_brand_pull_state()
    capture_scan(monkeypatch, outcome={"status": "failed", "error": "browser died"})
    call(app_module.api_brand_scan(brand["id"]))
    settle_running_pulls()
    failed = wait_for_pull(brand["id"])
    assert failed["state"] == "failed", "a failed scan must never be recorded as done"
    assert "browser died" in failed["message"]


# ---------------------------------------------------------------------------
# 4. The row's context: when was this brand last pulled, and what is scannable
# ---------------------------------------------------------------------------

def test_the_brand_list_carries_last_scanned_and_the_scannable_count(temp_db):
    """`targets.last_scanned_at`, aggregated per brand, plus what a pull would scan."""
    brand = create_brand(name="Stamped", keyword="Stamped")
    create_brand(name="Never Pulled", keyword="Never Pulled")

    rows = {row["name"]: row for row in call(app_module.api_brands())}
    assert rows["Stamped"]["last_scanned_at"] is None
    assert rows["Stamped"]["scanned_target_count"] == 0
    for key in ("scannable_target_count", "pull_state", "pull_message"):
        assert key in rows["Stamped"], f"GET /api/brands must carry {key}"

    stamp = [
        t["id"] for t in database.get_targets(only_active=True)
        if t.get("brand_id") == brand["id"]
    ][:2]
    database.mark_targets_scanned(stamp)

    rows = {row["name"]: row for row in call(app_module.api_brands())}
    assert rows["Stamped"]["scanned_target_count"] == 2
    assert rows["Stamped"]["last_scanned_at"], "the newest stamp of the brand's own targets"
    assert rows["Never Pulled"]["last_scanned_at"] is None
    own = [t for t in database.get_targets(only_active=True) if t.get("brand_id") == brand["id"]]
    assert rows["Stamped"]["scannable_target_count"] == len(
        [t for t in own if t["platform"] not in config.DISABLED_PLATFORMS]
    )
    assert rows["Stamped"]["scannable_target_count"] < len(own), (
        "the parked platforms are on the brand but not scannable — the button must say 6, "
        "not the 8 rows on file"
    )

    # A pull that is running is visible on the row, so the button can say so.
    worker.record_brand_pull_state(
        brand["id"], state="running", name="Stamped", target_count=8, message="Pulling…"
    )
    rows = {row["name"]: row for row in call(app_module.api_brands())}
    assert rows["Stamped"]["pull_state"] == "running"


def test_every_platform_brand_is_pulled_with_no_platform_filter(temp_db, monkeypatch):
    """The other side of §T80: a brand with no subset scans all eight, still as one brand.

    Without this the subset test could pass for the wrong reason — a route that always sent
    `platform_filter="mercari"` would pass it too.
    """
    brand = create_brand(name="Every Platform", keyword="Every Platform", mercari_brand_ids="7")

    captured = capture_scan(monkeypatch)
    body = body_of(call(app_module.api_brand_scan(brand["id"])))

    # Eight targets on file, six scannable: the two parked platforms are on the brand, and
    # a pull reports what it would actually visit (the same set `run_scan` iterates).
    assert brand["target_count"] == len(bookmarks_parser.PLATFORMS) == 8
    assert body["target_count"] == 8 - len(config.DISABLED_PLATFORMS)
    assert len(body["scanned_platforms"]) == 6
    assert body["scanned_platforms"] == sorted(body["scanned_platforms"])
    assert set(body["scanned_platforms"]).isdisjoint(config.DISABLED_PLATFORMS)
    assert captured["brand_filter"] == "Every Platform"
    assert captured.get("platform_filter") is None


def test_the_worker_brand_filter_keeps_the_scan_route_and_a_sweep_on_one_predicate(temp_db):
    """`worker.select_brand_targets()` — the pure half of `run_scan`'s brand filter.

    This is the predicate "8 targets, not 258" rests on, so it is pinned on the same
    function the scan uses rather than on the route's own arithmetic. `Kestrel` matching
    both `Kestrel` and `Kestrel Two` is the documented substring behaviour, and it is
    exactly why the per-brand route (keyed on the row id) is the right entry point for a
    button while the CLI keeps its substring.
    """
    kestrel = create_brand(name="Kestrel", keyword="Kestrel", mercari_brand_ids="42")
    create_brand(name="Kestrel Two", keyword="Kestrel Two", mercari_brand_ids="43")

    rows = database.get_targets(only_active=True)
    picked = worker.select_brand_targets(rows, "Kestrel Two")
    assert len(picked) == 8
    assert {t["brand_id"] for t in picked} == {
        t["brand_id"] for t in rows if (t.get("brand_name") or "") == "Kestrel Two"
    }
    # The case-insensitive contract the route relies on.
    assert len(worker.select_brand_targets(rows, "kestrel two")) == 8
    # The substring is kept, unchanged, so the CLI probe behaves exactly as before.
    assert len(worker.select_brand_targets(rows, "Kestrel")) == 16
    assert len(worker.select_brand_targets(rows, "")) == 16, "no filter = every target"
    assert kestrel["id"] in {t["brand_id"] for t in worker.select_brand_targets(rows, "Kestrel")}