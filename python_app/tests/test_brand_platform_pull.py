"""A brand pull scoped to ONE platform: `POST /api/brands/{id}/scan?platform=<p>` (§T100).

The user's decision, verbatim (2026-11-26): *"Maybe we can actually keep the brand page, but it
needs to include all the link not just mercari and rakuten. I would also like to add buttons to
pull listings from that particular brand from that particular platform."*

**What this card adds, and what it does not.** `POST /api/brands/{id}/scan` (§T85) already pulls
one brand on all of the platforms it is set up for, and `worker.run_scan()` has always accepted
`platform_filter`. §T100 is the wiring between them: one optional query parameter, forwarded to
`run_scan(platform_filter=...)`, on the same route with the same status codes. Nothing about the
route's existing behaviour moves — the cases below are the *new* ones, and the pre-§T100
behaviour is pinned, unchanged, by `tests/test_brand_scan.py`.

The four properties a per-platform button makes load-bearing:

1. **It scans only that platform.** `run_scan` receives `brand_filter=<brand>` **and**
   `platform_filter=<platform>`, and the 202 body's counts are that platform's targets rather
   than the brand's — a button that said "6 targets" for a Mercari-only pull would be a lie
   even when the scan is right.
2. **A parked platform is refused with the existing `409 skipped` shape**, naming the
   platform. §T10 parks a store by leaving it in `DISABLED_PLATFORMS`, and `run_scan()` would
   drop the target before any browser launch — so starting a scan could only no-op.
3. **A platform the brand has no target for is refused the same way, and named.** This is the
   common case for the page that calls it: a Mercari-only brand and the Kindal button.
   §T80 writes *absent* targets for a narrowed brand, so "no row" is the normal state and has
   to be a sentence, not a dead button.
4. **One scan at a time, refused not queued — unchanged.** The per-platform route checks the
   same `IS_SCAN_RUNNING` / `brand_pull_running()` pair the pre-§T100 route checks, in the
   same place, and a refusal starts nothing.

Everything is offline: a throwaway SQLite file per test, the route coroutine called directly
(the `tests/test_brand_scan.py` harness), and `worker.run_scan` substituted where a pull is
started so `platform_filter` can be read off the kwargs.
"""
import asyncio
import json

import pytest
from fastapi.responses import JSONResponse

import app as app_module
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
def _reset_worker_state(temp_db):
    """A failing test must never leak the scan lock or a pull state into the next one.

    §T104: the pull state is a table now, so the reset **must** run after `temp_db` has
    pointed `database.DB_PATH` at a throwaway file -- otherwise this fixture would clear
    rows out of whatever database the process happens to be configured with.
    """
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


def capture_scan(monkeypatch):
    """Substitute `worker.run_scan` and record exactly what the route handed it."""
    captured = {}

    async def fake_run_scan(**kwargs):
        captured.update(kwargs)
        captured["called"] = True
        result = {"status": "completed", "total_targets": 0, "new_items": 0}
        worker._finish_brand_pull(kwargs.get("brand_id"), result)
        return result

    monkeypatch.setattr(worker, "run_scan", fake_run_scan)
    return captured


# ---------------------------------------------------------------------------
# 1. A platform-scoped pull runs only that platform
# ---------------------------------------------------------------------------

def test_a_platform_scoped_brand_pull_runs_only_that_platform(temp_db, monkeypatch):
    """`?platform=rakuten` scans this brand on Rakuten — and says so in its own numbers.

    Two brands on file, and a brand with every platform enabled, so a route that quietly
    ignored the parameter would report six targets and hand `run_scan` no platform filter —
    both of which this asserts against.
    """
    brand = create_brand(name="Scoped", keyword="Scoped", mercari_brand_ids="42")
    create_brand(name="Bystander", keyword="Bystander", mercari_brand_ids="43")

    # The substitute is installed AFTER the brands exist: `create_brand()` runs the real
    # routes, and `mock` captures the kwargs of EVERY coroutine call it sees.
    captured = capture_scan(monkeypatch)
    answer = call(app_module.api_brand_scan(brand["id"], platform="rakuten"))
    body = body_of(answer)

    assert status_of(answer) == 202, body
    assert body["status"] == "started"
    assert captured["called"] is True
    assert captured["brand_filter"] == "Scoped"
    # The one thing this card is: the platform reaches the one scan implementation.
    assert captured["platform_filter"] == "rakuten"
    # A brand pull is not a sweep, and it is still not the scheduler's business.
    assert captured.get("kind") is None

    # The numbers are that platform's, not the brand's: one target row for the pair
    # (brand, rakuten), while the brand has six scannable targets in total.
    rows = [
        t for t in database.get_targets(only_active=True)
        if t.get("brand_id") == brand["id"] and t["platform"] == "rakuten"
    ]
    assert len(rows) == 1
    assert body["target_count"] == 1
    assert body["scanned_platforms"] == ["rakuten"]
    assert "Scoped" in body["message"] and "rakuten" in body["message"]

    # The spelling is normalised the same way `run_scan`/`get_targets` read it.
    upper = capture_scan(monkeypatch)
    again = call(app_module.api_brand_scan(brand["id"], platform="  Rakuten "))
    assert status_of(again) == 202
    assert upper["platform_filter"] == "rakuten"

    # No parameter is the pre-§T100 pull, unchanged: no platform filter at all.
    plain = capture_scan(monkeypatch)
    call(app_module.api_brand_scan(brand["id"]))
    assert plain.get("platform_filter") is None


def test_a_platform_scoped_pull_records_the_pull_for_the_brand(temp_db, monkeypatch):
    """The row the button renders still gets a state — the scope does not change that."""
    brand = create_brand(name="Recorded", keyword="Recorded", mercari_brand_ids="42")
    capture_scan(monkeypatch)
    call(app_module.api_brand_scan(brand["id"], platform="mercari"))

    async def _drain():
        for _ in range(200):
            pending = [t for t in asyncio.all_tasks() if t is not asyncio.current_task()]
            if not pending:
                return
            await asyncio.gather(*pending, return_exceptions=True)
        raise AssertionError("pull tasks never finished")

    asyncio.run(_drain())
    state = worker.brand_pull_state(brand["id"])
    assert state is not None and state["state"] == "done", state


def test_an_unknown_platform_is_a_400_that_names_the_accepted_set(temp_db, monkeypatch):
    brand = create_brand(name="Typo", keyword="Typo", mercari_brand_ids="42")
    captured = capture_scan(monkeypatch)
    answer = call(app_module.api_brand_scan(brand["id"], platform="mercarijapan"))
    body = body_of(answer)

    assert status_of(answer) == 400, body
    assert "mercarijapan" in body["error"]
    for name in ("mercari", "rakuten", "kindal", "vector_park", "trefac", "bazzstore"):
        assert name in body["error"], "the sentence must name the accepted set"
    assert "called" not in captured


# ---------------------------------------------------------------------------
# 2. A parked platform is refused, with the existing `skipped` shape
# ---------------------------------------------------------------------------

def test_a_parked_platform_is_refused_with_the_existing_skipped_shape(temp_db, monkeypatch):
    """§T10's `DISABLED_PLATFORMS` is refused before a browser could be launched.

    The brand has a target on the parked platform (written by the deriver), so this is not
    the no-target case — it is the "a scan here can only no-op" case, and it has to be
    refused with the sentence rather than started.
    """
    parked = sorted(config.DISABLED_PLATFORMS)[0]
    brand = create_brand(name="Parked Row", keyword="Parked Row", mercari_brand_ids="42")
    assert any(
        t["platform"] == parked for t in database.get_targets(only_active=True)
        if t.get("brand_id") == brand["id"]
    ), "the fixture needs a target row on the parked platform"

    captured = capture_scan(monkeypatch)
    answer = call(app_module.api_brand_scan(brand["id"], platform=parked))
    body = body_of(answer)

    assert status_of(answer) == 409, body
    # The §T85 shape, unchanged: the same `skipped` status and the same `error` key.
    assert body["status"] == "skipped"
    assert parked in body["error"]
    assert "called" not in captured, "nothing may start for a parked platform"
    captured = {}

    async def fake_run_scan(**kwargs):
        captured.update(kwargs)
        captured["called"] = True
        result = {"status": "completed", "total_targets": 0, "new_items": 0}
        worker._finish_brand_pull(kwargs.get("brand_id"), result)
        return result

# ---------------------------------------------------------------------------
# 3. A platform the brand has no target for is refused, and named
# ---------------------------------------------------------------------------

def test_a_platform_the_brand_has_no_target_for_is_refused_and_named(temp_db, monkeypatch):
    """A Mercari-only brand and the Kindal button (§T80: the row is absent, not disabled)."""
    brand = create_brand(name="Mercari Only", keyword="Mercari Only", platforms=["mercari"])
    assert brand["platforms"] == ["mercari"]
    rows = [
        t for t in database.get_targets(only_active=True) if t.get("brand_id") == brand["id"]
    ]
    assert [t["platform"] for t in rows] == ["mercari"], "no Kindal row exists, by §T80"

    captured = capture_scan(monkeypatch)
    answer = call(app_module.api_brand_scan(brand["id"], platform="kindal"))
    body = body_of(answer)

    assert status_of(answer) == 409, body
    assert body["status"] == "skipped"
    assert "kindal" in body["error"]
    assert "no target" in body["error"].lower()
    assert "Mercari Only" in body["error"], "the sentence names the brand too"
    assert "called" not in captured

    # The same brand's own platform is still pullable — the refusal is about kindal only.
    allowed = capture_scan(monkeypatch)
    ok = body_of(call(app_module.api_brand_scan(brand["id"], platform="mercari")))
    assert ok["status"] == "started"
    assert allowed["platform_filter"] == "mercari"


def test_an_inactive_target_on_the_platform_is_refused_too(temp_db, monkeypatch):
    """A target row that is switched off is not a target a scan would visit."""
    branded = create_brand(name="Off Target", keyword="Off Target", mercari_brand_ids="42")
    target = next(
        t for t in database.get_targets(only_active=True)
        if t.get("brand_id") == branded["id"] and t["platform"] == "rakuten"
    )
    with database.get_connection() as conn:
        conn.execute("UPDATE targets SET is_active = 0 WHERE id = ?", (target["id"],))

    captured = capture_scan(monkeypatch)
    answer = call(app_module.api_brand_scan(branded["id"], platform="rakuten"))
    body = body_of(answer)
    assert status_of(answer) == 409, body
    assert body["status"] == "skipped"
    assert "rakuten" in body["error"]
    assert "called" not in captured


# ---------------------------------------------------------------------------
# 4. Refused, not queued, while a scan runs — the §T85 rule, unchanged
# ---------------------------------------------------------------------------

def test_a_platform_pull_is_refused_not_queued_while_a_scan_runs(temp_db, monkeypatch):
    """The lock is the same one, and a refused platform pull leaves nothing behind.

    `IS_SCAN_RUNNING` is set rather than raced for (the §T85 test's own note on why): it is
    the flag `run_scan()` reads, and the route must answer before it ever gets there.
    """
    brand = create_brand(name="Busy Pull", keyword="Busy Pull", mercari_brand_ids="42")
    captured = capture_scan(monkeypatch)
    worker.IS_SCAN_RUNNING = True

    answer = call(app_module.api_brand_scan(brand["id"], platform="mercari"))
    body = body_of(answer)
    worker.IS_SCAN_RUNNING = False

    assert status_of(answer) == 409, body
    assert body["status"] == "busy"
    assert "already" in body["message"].lower()
    assert "called" not in captured, "a refused pull starts nothing"
    assert worker.brand_pull_state(brand["id"]) is None, "and queues nothing"


def test_a_second_press_on_the_same_platform_is_refused_too(temp_db, monkeypatch):
    """Double-clicking the Mercari button must not start a second Mercari scan."""
    brand = create_brand(name="Double Platform", keyword="Double Platform", mercari_brand_ids="42")
    captured = capture_scan(monkeypatch)
    first = body_of(call(app_module.api_brand_scan(brand["id"], platform="mercari")))
    assert first["status"] == "started"
    assert captured["called"] is True

    worker.record_brand_pull_state(brand["id"], state="running", name="Double Platform")
    again = call(app_module.api_brand_scan(brand["id"], platform="mercari"))
    assert status_of(again) == 409
    assert body_of(again)["status"] == "busy"


# ---------------------------------------------------------------------------
# 5. The URL the page links to is the URL the scanner fetches
# ---------------------------------------------------------------------------

def test_the_derived_targets_route_can_serve_the_stored_target_rows(temp_db):
    """`?targets=true` answers with the stored `targets` URL, not only the derived one.

    The page's row must link to what the scan will actually request (§T100 (a)), and a
    brand can carry a hand-curated or pasted target whose URL is not what pure derivation
    would produce. Without this the page could link one URL and the scan fetch another.
    """
    brand = create_brand(name="Stored Url", keyword="Stored Url", mercari_brand_ids="42")
    hand = "https://search.rakuten.co.jp/search/mall/%22Stored+Url%22/551177/?s=2"
    database.upsert_target(
        hand, "rakuten", "Stored Url (hand-written)", brand_id=brand["id"], source=None,
    )
    stored = {
        t["platform"]: t["url"] for t in database.get_targets(only_active=True)
        if t.get("brand_id") == brand["id"]
    }
    assert stored["rakuten"] == hand, "the hand-written row is the one a scan reads"

    answer = call(app_module.api_brand_derived_targets(brand["id"], targets=True))
    body = body_of(answer)
    rows = {row["platform"]: row for row in body["targets"]}
    for platform, url in stored.items():
        assert rows[platform]["url"] == url, (
            f"{platform}: the page would link {rows[platform]['url']!r} while the scanner "
            f"fetches {url!r}"
        )
        assert rows[platform]["stored"] is True
    assert body["stores_targets"] is True

    # The default answer is unchanged: the derivation, plus `existing_targets`.
    plain = body_of(call(app_module.api_brand_derived_targets(brand["id"])))
    assert all("stored" not in row for row in plain["targets"])
    assert plain["stores_targets"] is False
    assert plain["existing_targets"], "the pre-§T100 contract still carries its rows"
