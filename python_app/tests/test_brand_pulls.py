"""A pull's outcome outlives the process that recorded it (TASKS.md §T104).

`python_app/worker.py:280` declared `_BRAND_PULLS: Dict[int, Dict[str, Any]] = {}` and
`record_brand_pull_state()` / `brand_pull_state()` read and wrote that module global, so
the sentence under the PULL button — *"Pulled 1 target(s): 12 found, 3 new."* — survived
exactly as long as the uvicorn process. Press Pull, reload the page: the button was back
to `Pull now` with no sentence. Restart the container: every brand forgot its last pull.
That was a **stated** §T85 limitation (*"process-local on purpose"*), not a regression;
this card removes it and reopens nothing else.

`scan_runs` could not answer the question instead: it has **no `brand_id` column**
(`python_app/database.py`, `init_db()`), so a per-brand pull's outcome could not be
recovered from the run log at all. There was nothing to read, hence a table:
`brand_pulls`, one row per `(brand_id, platform)`, written through
`worker.record_brand_pull_state()` (the ONE writer, unchanged signature) and read by
`worker.brand_pull_state()`.

**Every case below reads `brand_pulls` directly as its first act**, so on the parent
commit (which has no such table) every one of them fails with
`sqlite3.OperationalError: no such table: brand_pulls` — the stated reason — instead of
with a secondary assertion another fix could also produce. The transcript is in
`TASKS.md` §4.

Four properties are load-bearing, and each has its own case:

1. **The outcome survives a new process** — a `done` pull with its counts is still `done`
   with the same counts once nothing in memory remembers it.
2. **`NULL` does not collide in a SQLite UNIQUE index**, so `''` is the stored spelling of
   "whole brand" and `null` is what the API serves. Without that decision a brand-wide
   pull would insert a fresh row on every press while `UNIQUE (brand_id, platform)`
   looked like it was holding — the one silent defect available in this card.
3. **An upsert, not a history** — a second pull of the same key replaces the first.
4. **`running` is not sticky** — a row left by a killed process is closed as `failed`
   with a sentence, the way `reap_stale_scans()` already does it for `scan_runs`.

Everything runs offline against a throwaway SQLite file per test.
"""
import asyncio
import json
import sqlite3

import pytest
from fastapi.responses import JSONResponse

import app as app_module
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
    """A failing test must never leak the scan lock into the next one."""
    worker.IS_SCAN_RUNNING = False
    yield
    worker.IS_SCAN_RUNNING = False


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


def pull_rows(brand_id):
    """Every `brand_pulls` row for one brand, oldest key first. Raises on the parent.

    Deliberately the first statement of every case:
    `sqlite3.OperationalError: no such table: brand_pulls` is the stated red-on-parent
    reason, and asserting it here means each case cannot pass for an unrelated reason.
    """
    with sqlite3.connect(str(database.DB_PATH)) as conn:
        conn.row_factory = sqlite3.Row
        return [
            dict(row)
            for row in conn.execute(
                "SELECT * FROM brand_pulls WHERE brand_id = ? ORDER BY platform ASC",
                (int(brand_id),),
            ).fetchall()
        ]


def there_is_a_table(brand_id):
    """The red-on-parent probe: `brand_pulls` exists and holds nothing yet."""
    rows = pull_rows(brand_id)
    assert rows == [], rows


def forget_the_process_memory():
    """Act like a new process: drop any in-memory cache of the pull state.

    Before §T104 the store **was** the module global `_BRAND_PULLS`, so a real restart
    emptied it; after §T104 there is no cache at all and this is a no-op. Written this
    way so the test measures "does the answer survive forgetting", not "does a dict have
    the key".
    """
    cache = getattr(worker, "_BRAND_PULLS", None)
    if isinstance(cache, dict):
        cache.clear()


# ---------------------------------------------------------------------------
# 1. The outcome survives a new process
# ---------------------------------------------------------------------------

def test_a_pull_outcome_survives_a_new_process(temp_db):
    """A `done` pull is still `done`, with its counts and sentence, after a "restart"."""
    brand = create_brand(name="Survivor", keyword="Survivor")
    there_is_a_table(brand["id"])

    sentence = "Pulled 1 target(s): 12 found, 3 new."
    worker.record_brand_pull_state(
        brand["id"], state="done", name="Survivor", message=sentence,
        target_count=1, total_targets=1, new_items=3, total_found=12,
        price_drops=1,
        started_at="2026-11-27 10:00:00", finished_at="2026-11-27 10:00:09",
    )

    # The row is the record -- the statement a dict-only parent cannot satisfy.
    rows = pull_rows(brand["id"])
    assert len(rows) == 1, rows
    assert rows[0]["state"] == "done"
    assert rows[0]["new_items"] == 3 and rows[0]["total_found"] == 12

    forget_the_process_memory()

    state = worker.brand_pull_state(brand["id"])
    assert state is not None, "a done pull must not die with the process that recorded it"
    assert state["state"] == "done"
    assert state["message"] == sentence
    assert state["new_items"] == 3
    assert state["total_found"] == 12
    assert state["target_count"] == 1
    assert state["started_at"] == "2026-11-27 10:00:00"
    assert state["finished_at"] == "2026-11-27 10:00:09"
    # A brand-wide pull is stored as `''` and SERVED as `None`.
    assert state["platform"] is None


# ---------------------------------------------------------------------------
# 2. The NULL trap: a brand-wide pull and a platform pull are separate rows
# ---------------------------------------------------------------------------

def test_a_brand_wide_pull_and_a_platform_pull_keep_separate_rows(temp_db):
    """`platform = ''` for "whole brand": two keys, two rows, and neither press duplicates.

    This is the card's one silent defect. With `platform` nullable, `UNIQUE (brand_id,
    platform)` would **not** collide for two `NULL`s (SQLite treats them as distinct), so
    a brand-wide pull would insert a new row on every press and the table would grow
    without bound while the constraint looked satisfied. `''` makes the second press an
    upsert, and the read path still serves `null` so `pull_platform` means what §T100's
    `?platform=` means.
    """
    brand = create_brand(name="Two Scopes", keyword="Two Scopes", mercari_brand_ids="42")
    there_is_a_table(brand["id"])

    worker.record_brand_pull_state(
        brand["id"], state="done", name="Two Scopes",
        message="whole brand", new_items=1,
    )
    worker.record_brand_pull_state(
        brand["id"], state="done", name="Two Scopes", platform="mercari",
        message="mercari only", new_items=2,
    )

    rows = pull_rows(brand["id"])
    assert [row["platform"] for row in rows] == ["", "mercari"], rows
    assert len(rows) == 2

    # Neither erases the other, in either direction.
    assert worker.brand_pull_state(brand["id"], platform="mercari")["new_items"] == 2
    whole = database.get_brand_pull_row(brand["id"], None)
    # With no platform the row reader is "whole brand": the `''` row, served as `None`.
    assert whole["platform"] is None and whole["new_items"] == 1
    # `worker.brand_pull_state(brand_id)` with no argument is a different question --
    # "the brand's newest pull, whichever platform" -- which is what one row of the
    # Brands page shows. It must still say which pull it is.
    newest = worker.brand_pull_state(brand["id"])
    assert newest["platform"] == "mercari" and newest["new_items"] == 2

    # Pressing either one again does not add a row (which is what a NULL key would do).
    worker.record_brand_pull_state(
        brand["id"], state="done", name="Two Scopes", message="whole brand again",
    )
    worker.record_brand_pull_state(
        brand["id"], state="done", name="Two Scopes", platform="mercari",
        message="mercari again",
    )
    assert len(pull_rows(brand["id"])) == 2, pull_rows(brand["id"])
    assert worker.brand_pull_state(brand["id"], platform="mercari")["message"] == "mercari again"


# ---------------------------------------------------------------------------
# 3. The upsert: a second pull of the same key replaces the first
# ---------------------------------------------------------------------------

def test_a_second_pull_of_the_same_key_replaces_the_first(temp_db):
    """One row, the newer counts. Not a history -- the page asks for the newest pull."""
    brand = create_brand(name="Replaced", keyword="Replaced")
    there_is_a_table(brand["id"])

    worker.record_brand_pull_state(
        brand["id"], state="done", name="Replaced", message="first",
        new_items=1, total_found=5, total_targets=1, target_count=1,
    )
    # The second call does NOT restate `target_count` -- exactly the shape
    # `_finish_brand_pull()` produces (the route counted the targets; the closer did not).
    worker.record_brand_pull_state(
        brand["id"], state="done", name="Replaced", message="second",
        new_items=4, total_found=9, total_targets=2,
    )

    rows = pull_rows(brand["id"])
    assert len(rows) == 1, rows
    assert rows[0]["message"] == "second"
    assert rows[0]["new_items"] == 4
    assert rows[0]["total_found"] == 9

    state = worker.brand_pull_state(brand["id"])
    assert state["message"] == "second" and state["new_items"] == 4
    # A count the second call did not state is carried forward, not zeroed -- §T85's own
    # rule (`_finish_brand_pull()` closes a pull without re-stating `target_count`).
    assert state["target_count"] == 1


# ---------------------------------------------------------------------------
# 4. `GET /api/brands` keeps its keys, and they survive a restart
# ---------------------------------------------------------------------------

def test_get_brands_still_carries_pull_state_after_a_restart(temp_db):
    """The route's keys are unchanged, one is added, and the values now outlive the process."""
    brand = create_brand(name="Routed", keyword="Routed")
    there_is_a_table(brand["id"])

    worker.record_brand_pull_state(
        brand["id"], state="done", name="Routed", platform="rakuten",
        message="Pulled 1 target(s): 7 found, 2 new.", total_found=7, new_items=2,
        target_count=1,
    )
    # The store, before the route is asked anything.
    assert len(pull_rows(brand["id"])) == 1

    forget_the_process_memory()
    rows = {row["name"]: row for row in call(app_module.api_brands())}
    row = rows["Routed"]

    # The keys §T85 established, with the meanings they had.
    for key in ("pull_state", "pull_message", "pull_started_at", "pull_finished_at",
                "pull_new_items", "pull_total_targets"):
        assert key in row, f"GET /api/brands must keep {key}"
    assert row["pull_state"] == "done"
    assert row["pull_message"] == "Pulled 1 target(s): 7 found, 2 new."
    assert row["pull_new_items"] == 2

    # §T104 adds exactly one key, and it says WHICH platform that pull was scoped to.
    assert "pull_platform" in row
    assert row["pull_platform"] == "rakuten"

    # A brand never pulled still answers, with the same keys and no invention.
    other = create_brand(name="Never Pulled", keyword="Never Pulled")
    assert pull_rows(other["id"]) == []
    row = {r["name"]: r for r in call(app_module.api_brands())}["Never Pulled"]
    assert row["pull_state"] is None
    assert row["pull_platform"] is None

# ---------------------------------------------------------------------------
# 5. A `running` row from a dead process is closed on boot
# ---------------------------------------------------------------------------

def test_a_running_pull_from_a_dead_process_is_closed_on_boot(temp_db):
    """`running` must not be sticky: the boot reaper makes it `failed`, with a sentence."""
    brand = create_brand(name="Killed Mid Pull", keyword="Killed Mid Pull")
    there_is_a_table(brand["id"])

    worker.record_brand_pull_state(
        brand["id"], state="running", name="Killed Mid Pull", message="Pulling...",
        target_count=4, started_at="2026-11-27 09:00:00",
    )
    assert pull_rows(brand["id"])[0]["state"] == "running"

    # Boot: nothing from a previous process can still be alive, so every running row goes.
    closed = database.reap_stale_brand_pulls("process restarted")
    assert closed == 1

    state = worker.brand_pull_state(brand["id"])
    assert state["state"] == "failed", "a stuck pull must not spin the button for ever"
    assert "restarted" in state["message"].lower()
    assert "did not finish" in state["message"].lower(), (
        "the row has to say WHY it is failed, not just that it is"
    )
    assert state["finished_at"], "a closed row carries the moment it was closed"

    # Idempotent: a second boot finds nothing to close, and a finished pull is untouched.
    worker.record_brand_pull_state(
        brand["id"], state="done", name="Killed Mid Pull", message="fine",
        platform="mercari",
    )
    assert database.reap_stale_brand_pulls("process restarted") == 0
    assert worker.brand_pull_state(brand["id"], platform="mercari")["state"] == "done"


def test_the_mid_life_reaper_leaves_a_fresh_running_row_alone(temp_db):
    """The bounded form must not close a pull this process really has in flight."""
    fresh = create_brand(name="In Flight", keyword="In Flight")
    there_is_a_table(fresh["id"])
    old = create_brand(name="Long Dead", keyword="Long Dead")

    worker.record_brand_pull_state(
        fresh["id"], state="running", name="In Flight", started_at=worker._utc_text(),
    )
    worker.record_brand_pull_state(
        old["id"], state="running", name="Long Dead", started_at="2026-01-01 00:00:00",
    )

    closed = database.reap_stale_brand_pulls(
        "a newer scan started", max_age_seconds=database.BRAND_PULL_STALE_AFTER_SECONDS
    )
    assert closed == 1
    assert worker.brand_pull_state(fresh["id"])["state"] == "running"
    assert worker.brand_pull_state(old["id"])["state"] == "failed"


# ---------------------------------------------------------------------------
# 6. Deleting a brand leaves no orphan
# ---------------------------------------------------------------------------

def test_deleting_a_brand_deletes_its_pull_rows(temp_db):
    """The cascade, and the explicit delete a tombstone needs (T73 fires no FK action)."""
    brand = create_brand(name="Doomed", keyword="Doomed", mercari_brand_ids="42")
    there_is_a_table(brand["id"])

    worker.record_brand_pull_state(brand["id"], state="done", name="Doomed", new_items=1)
    worker.record_brand_pull_state(
        brand["id"], state="done", name="Doomed", platform="mercari", new_items=2,
    )
    assert len(pull_rows(brand["id"])) == 2

    # T73's delete is a TOMBSTONE (`UPDATE ... SET deleted_at`), which fires no
    # foreign-key action at all, so `soft_delete_brand()` removes the rows explicitly.
    assert database.soft_delete_brand(brand["id"]) is True
    assert pull_rows(brand["id"]) == [], "a tombstoned brand must leave no orphan"

    # ...and the declared `ON DELETE CASCADE` really is on the table, for a hard delete
    # (a tool script, a test, the future). `PRAGMA foreign_keys=ON` is set by
    # `get_connection()`, so this is the FK doing the work with no helper involved.
    other = create_brand(name="Hard Deleted", keyword="Hard Deleted")
    worker.record_brand_pull_state(other["id"], state="done", name="Hard Deleted")
    assert len(pull_rows(other["id"])) == 1
    with database.get_connection() as conn:
        conn.execute("DELETE FROM brands WHERE id = ?", (other["id"],))
    assert pull_rows(other["id"]) == [], (
        "the cascade must remove a hard-deleted brand's rows"
    )
