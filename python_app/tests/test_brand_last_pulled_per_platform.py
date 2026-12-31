"""When was EACH platform of a brand last pulled? (TASKS.md §T105).

§T100 gave every brand in the Brand page one row per platform, each with its own PULL
button, so a row can be pulled **on its own**. Nothing on the page said when *that* row was
last pulled: the only age was the brand-wide `last_scanned_at` (§T85's `Last pulled`
column), which answers "when was this brand pulled" — not "is Kindal, which I did not pull,
a week stale".

**The number was already being computed and thrown away.**
`database.brand_scan_summary()` is one grouped statement:

    SELECT platform, COUNT(*) AS active,
           SUM(CASE WHEN last_scanned_at IS NOT NULL THEN 1 ELSE 0 END) AS stamped,
           MAX(last_scanned_at) AS last_scanned_at
    FROM targets WHERE brand_id = ? AND is_active = 1
    GROUP BY platform

so it already keeps `MAX(last_scanned_at)` **per platform** — and then collapsed the whole
thing to one brand-level `max(...)`. So this card is not a new query, a new column or a
migration: it is one dict that stops being discarded, one route field and one line per row.

What these four cases pin, in the order the card names them:

1. **the whole card** — two platforms stamped at different times come back under the right
   keys, and the brand-wide `last_scanned_at` is still the newest of them (unchanged);
2. **absence is absence** — a platform that has a target but has never been visited is
   *missing* from the map, not `"0"`/`""`, so the page renders `Never pulled` (a fact)
   rather than a fake date;
3. **the active-only rule** — a deactivated target's stamp does not appear, because the map
   is built from the same rows the existing counts read (`is_active = 1`);
4. **no drift** — the map's key set is exactly `scannable_platforms`, because both answers
   come out of one query and are filtered by one predicate; a parked platform's stamp
   cannot appear in one and not the other.

Everything is offline: a throwaway SQLite file per test (the fixture every other suite
uses), the brand created through the **real** route so its targets are the seeder's own,
the stamps written with direct SQL (the column is `mark_targets_scanned()`'s, and §T30's
meaning for it is out of scope here), and the route coroutine called directly — no HTTP
client is installed.
"""
import asyncio
import json
from datetime import UTC, datetime

import pytest
from fastapi.responses import JSONResponse

import app as app_module
import config
import database


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    """Point the whole database layer at a per-test SQLite file."""
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    return db_file


def call(coro):
    """Run a route coroutine — FastAPI's decorator returns the plain function."""
    return asyncio.run(coro)


def body_of(answer):
    """The JSON body of a `JSONResponse`, or the dict a route returned."""
    if isinstance(answer, JSONResponse):
        return json.loads(answer.body)
    return answer


def create_brand(**kwargs):
    """Create a brand through the real route, so its targets are the seeder's own."""
    answer = call(app_module.api_create_brand(kwargs))
    body = body_of(answer)
    assert getattr(answer, "status_code", 200) == 201, body
    return body["brand"]


def _stamp(moment: datetime) -> str:
    """The stored shape: naive UTC text, no offset (§T26) — what `_utc_stamp()` writes."""
    return moment.astimezone(UTC).strftime("%Y-%m-%d %H:%M:%S")


def stamp_platform(brand_id: int, platform: str, moment: datetime) -> None:
    """Write `targets.last_scanned_at` for one brand's one platform.

    The column belongs to `mark_targets_scanned()`, which stamps "now" for every target a
    sweep visited; that is not what this card is about, so the two different times the card
    needs are written directly.
    """
    with database.get_connection() as conn:
        changed = conn.execute(
            "UPDATE targets SET last_scanned_at = ? WHERE brand_id = ? AND platform = ?",
            (_stamp(moment), brand_id, platform),
        ).rowcount
    assert changed == 1, f"expected one {platform} target for brand {brand_id}, updated {changed}"


def brand_row(name: str) -> dict:
    """This brand's row from `GET /api/brands` — the exact shape the page reads."""
    rows = {row["name"]: row for row in call(app_module.api_brands())}
    assert name in rows, f"GET /api/brands did not serve {name!r}: {sorted(rows)}"
    return rows[name]


OLD = datetime(2026, 11, 20, 9, 0, 0, tzinfo=UTC)
NEW = datetime(2026, 11, 28, 18, 30, 0, tzinfo=UTC)


# ---------------------------------------------------------------------------
# 1. The brand list carries a stamp per platform — the whole card
# ---------------------------------------------------------------------------

def test_the_brand_list_carries_a_last_scanned_stamp_per_platform(temp_db):
    """Two platforms, two different times, both under the right key.

    Before this card the per-platform answer existed inside `brand_scan_summary()` and was
    discarded on the way out: `last_scanned_by_platform` was simply not in the dict, so the
    page could not print a per-row age at all. This is the assertion that fails on the
    parent with `KeyError: 'last_scanned_by_platform'`.
    """
    brand = create_brand(name="Per Platform", keyword="Per Platform")
    stamp_platform(brand["id"], "mercari", OLD)
    stamp_platform(brand["id"], "rakuten", NEW)

    row = brand_row("Per Platform")

    assert row["last_scanned_by_platform"]["mercari"] == _stamp(OLD)
    assert row["last_scanned_by_platform"]["rakuten"] == _stamp(NEW)
    assert set(row["last_scanned_by_platform"]) == {"mercari", "rakuten"}, (
        "only the two platforms that were actually visited carry a stamp"
    )
    # Acceptance (c): the brand-wide value keeps its exact meaning — the NEWEST stamp.
    assert row["last_scanned_at"] == _stamp(NEW)


# ---------------------------------------------------------------------------
# 2. An un-stamped platform is ABSENT, not zero and not blank
# ---------------------------------------------------------------------------

def test_a_platform_never_scanned_is_absent_from_the_map_rather_than_zero(temp_db):
    """A platform with a target but no visit is missing from the map.

    The page hands this value to `describeLastPulled()`, where an absent stamp reads
    `Never pulled` — a fact. A `"0"`, a `""` or a `null` *value* would be a key the page
    could paint as a date, and "pulled 0" is not a date.
    """
    brand = create_brand(name="Never There", keyword="Never There")
    stamp_platform(brand["id"], "mercari", OLD)

    row = brand_row("Never There")
    by_platform = row["last_scanned_by_platform"]

    assert "mercari" in by_platform, "the one platform that WAS visited is present"
    assert "rakuten" not in by_platform, (
        "a target with no stamp must be absent, not present-and-empty"
    )
    # The brand HAS a rakuten target on file — so this absence is a fact about visits, not
    # a platform the brand does not scan.
    assert "rakuten" in row["scannable_platforms"]
    assert all(value for value in by_platform.values()), (
        f"every value in the map must be a real stamp, got {by_platform!r}"
    )
    assert "" not in by_platform.values() and "0" not in by_platform.values()


# ---------------------------------------------------------------------------
# 3. An inactive target does not stamp its platform
# ---------------------------------------------------------------------------

def test_an_inactive_target_does_not_stamp_its_platform(temp_db):
    """The active-only rule: the map is built from the same `is_active = 1` rows the counts
    read, so a deactivated target cannot contribute an age no pull would ever move.
    """
    brand = create_brand(name="Inactive One", keyword="Inactive One")
    stamp_platform(brand["id"], "kindal", OLD)
    with database.get_connection() as conn:
        conn.execute(
            "UPDATE targets SET is_active = 0 WHERE brand_id = ? AND platform = ?",
            (brand["id"], "kindal"),
        )

    row = brand_row("Inactive One")

    assert "kindal" not in row["last_scanned_by_platform"], (
        "a deactivated target is not scanned, so its old stamp is not this platform's age"
    )
    # The brand-wide key keeps the meaning it always had (§T85: `MAX(last_scanned_at)` over
    # the SAME `is_active = 1` rows), so deactivating the only stamped row leaves it `None`.
    # This card does not touch that rule; the point here is that the map agrees with it.
    assert row["last_scanned_at"] is None
    assert row["last_scanned_by_platform"] == {}
    assert "kindal" not in row["scannable_platforms"]


# ---------------------------------------------------------------------------
# 4. The map agrees with the count it ships beside
# ---------------------------------------------------------------------------

def test_the_per_platform_map_agrees_with_the_count_it_ships_beside(temp_db):
    """The map's key set is exactly `scannable_platforms`.

    Both answers come out of ONE grouped query and are filtered by ONE predicate (the
    parked-platform check in `brand_scan_summary()`), so a platform cannot be listed as
    scannable and have no age slot, or carry an age for a platform a pull would skip. This
    is the case a second, hand-rolled query would fail the first time the two drifted.
    """
    brand = create_brand(name="Every Platform", keyword="Every Platform")
    with database.get_connection() as conn:
        targets = conn.execute(
            "SELECT platform FROM targets WHERE brand_id = ? AND is_active = 1",
            (brand["id"],),
        ).fetchall()
    # Stamp EVERY active target, parked platforms included: if the map did not apply the
    # same parked filter `scannable_platforms` does, the two key sets would differ here.
    for target in targets:
        stamp_platform(brand["id"], target["platform"], OLD)

    row = brand_row("Every Platform")

    assert set(row["last_scanned_by_platform"]) == set(row["scannable_platforms"]), (
        f"map {sorted(row['last_scanned_by_platform'])} vs "
        f"scannable {sorted(row['scannable_platforms'])}"
    )
    # And the parked platforms the fixture deliberately stamped are in neither answer.
    assert config.DISABLED_PLATFORMS, "this fixture is only meaningful while a platform is parked"
    assert set(row["last_scanned_by_platform"]).isdisjoint(config.DISABLED_PLATFORMS)
    # One row set behind both answers: every scannable platform was stamped above, so the
    # map is exactly as wide as the platform list and no wider than the target count.
    assert len(row["last_scanned_by_platform"]) == len(row["scannable_platforms"])
    assert row["scannable_target_count"] >= len(row["last_scanned_by_platform"])