"""The seen set is the SERVER's, keyed by `item_key`, and it outlives the browser (TASKS.md §T96).

The user's report, verbatim (2026-11-25):

    "is viewed stored in browser cache? can we store it db and purge every 6 months instead
     if this is true? switching browser/reinstalling it seems to have lost my viewed flag"

**Yes, it was, and yes, it can.** Before this card the "seen" flag lived only in
`localStorage['fi_seen_items']` — an array of `be-<row id>` strings written by
`App.handleToggleSeen()` and re-read on the next load — so a new browser, a reinstall or a
cleared cache lost it. The backend had the whole store already: the `viewed_items` table
(3 columns, `item_key TEXT UNIQUE NOT NULL`), `GET /api/items/viewed`,
`POST /api/items/{item_key}/view` and `POST .../toggle-view` — and **nothing in `src/` called
any of it**. This module pins the read/write surface the client now uses.

What is pinned here, and why each one is a failure mode the naive version has:

* **A marked item survives a new browser.** Write through the API, read through the API, with
  no localStorage anywhere in the test — that is the user's sentence stated as an assertion.
* **Mark-all-seen is one request, and it is every row.** §T93 part 2 kept the button
  page-scoped; this card only moves *where* it writes. The count the answer reports must equal
  the rows the caller sent, or the button's label and its write would part company again.
* **The migration runs once.** Row ids become `item_key`s, the answer says the browser's key
  can be deleted, and a second run inserts nothing (`already`) — `viewed_items.item_key` is
  UNIQUE, which is why idempotence is a property of the schema rather than a promise in prose.
* **A failed migration keeps the local key.** `clear_local_key` is `False` when a write raised:
  the browser's list is the only copy of a user's history and a 500 must not eat it.
* **Retention is the listing's, not a second clock.** A seen row dies when its listing ages out
  of `LISTING_RETENTION_DAYS` (180 by default — the user's six months), and a seen row whose
  listing is still present is **kept**, because ageing the flag off a row the feed can still
  serve would make something the user has already read come back as new.

No HTTP client is installed (no `httpx`), so the FastAPI route coroutines are called directly,
exactly as `test_feed_api.py` / `test_watchlist.py` do — the same code path the server runs,
minus request parsing. The `{ids, mapped}` body convention (passing the dict as `payload` with
`body=None`) is §T82's, reused rather than re-invented.
"""
import asyncio
import sqlite3

import pytest

import app as app_module
from conftest import TEST_USER_ID, seed_test_users
import database
import retention


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    """Point the whole database layer at a per-test SQLite file."""
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    # §T193: the per-user tables reference `users(id)`, so a test that writes one
    # needs that row; `seed_test_users()` inserts the two test accounts.
    seed_test_users()
    return db_file


def _seed(item_key: str, title: str, *, platform: str = "mercari", age_days: int = 0) -> None:
    database.upsert_listing(
        item_key=item_key,
        platform=platform,
        # A neutral placeholder, not a catalogue brand: this suite is about the seen set's
        # identity, and a fixture naming a private brand would have to be overlaid in
        # `showcase/` for the public mirror (`docs/showcase.md` §3).
        brand_name="Example Brand",
        title=title,
        price=12000,
        item_url=f"https://example.test/{item_key.replace(':', '/')}",
    )
    if age_days:
        with database.get_connection() as conn:
            conn.execute(
                "UPDATE listings SET first_seen_at = datetime('now', ?) WHERE item_key = ?",
                (f"-{age_days} days", item_key),
            )


def _viewed():
    return asyncio.run(app_module.api_get_viewed_items(user_id=TEST_USER_ID))


def _mark(item_key: str):
    return asyncio.run(app_module.api_mark_item_viewed(item_key, user_id=TEST_USER_ID))


def _mark_many(item_keys):
    return asyncio.run(
        app_module.api_mark_items_viewed(payload={"item_keys": list(item_keys)}, body=None, user_id=TEST_USER_ID)
    )


def _migrate(ids, mapped):
    return asyncio.run(
        app_module.api_migrate_viewed_items(payload={"ids": list(ids), "mapped": mapped}, body=None, user_id=TEST_USER_ID)
    )


# ---------------------------------------------------------------------------
# (a) the flag is the server's — a new browser reads the same set
# ---------------------------------------------------------------------------


def test_a_marked_item_survives_a_new_browser(temp_db):
    """THE user report, as an assertion: mark via the API, read via the API.

    There is no `localStorage` in this test and there cannot be: pytest has no browser. If the
    seen set were still browser-local, `_viewed()` would answer `[]` no matter what was marked
    — which is exactly what a second browser showed the user.
    """
    _seed("mercari:m1", "Wool gabardine trousers")
    _seed("mercari:m2", "Cotton overshirt")

    assert _viewed() == {"viewed_keys": []}

    _mark("mercari:m1")

    assert _viewed() == {"viewed_keys": ["mercari:m1"]}
    # Marking a second item is not a global switch: the first stays seen.
    _mark("mercari:m2")
    assert set(_viewed()["viewed_keys"]) == {"mercari:m1", "mercari:m2"}


def test_a_mark_is_idempotent_and_does_not_redate_the_row(temp_db):
    """Marking twice is one row, and the first `viewed_at` survives.

    `INSERT OR IGNORE` is why: the column is UNIQUE, so the second write is a no-op rather
    than a re-stamp. That matters beyond tidiness — the migration's "already" count and the
    bulk route's `already` are both read off this, and a re-date would make "when did I first
    see this" move every time Mark-all-seen was pressed.
    """
    _mark("mercari:m1")
    with database.get_connection() as conn:
        first = conn.execute(
            "SELECT viewed_at FROM viewed_items WHERE item_key = ?", ("mercari:m1",)
        ).fetchone()["viewed_at"]

    assert database.mark_item_viewed("mercari:m1", TEST_USER_ID) is False  # already there
    with database.get_connection() as conn:
        again = conn.execute(
            "SELECT viewed_at FROM viewed_items WHERE item_key = ?", ("mercari:m1",)
        ).fetchone()["viewed_at"]
        count = conn.execute("SELECT COUNT(*) FROM viewed_items").fetchone()[0]

    assert count == 1
    assert again == first


def test_the_viewed_table_keys_on_item_key_and_refuses_a_duplicate(temp_db):
    """`item_key` is UNIQUE **in the schema**, not by convention.

    This is the card's idempotence claim stated where it is enforced. A `UNIQUE` constraint
    means no client mistake, race or replayed migration can produce two seen rows for one
    listing — the database refuses it, so the property does not depend on any caller.
    """
    _mark("mercari:m1")
    with pytest.raises(sqlite3.IntegrityError):
        with database.get_connection() as conn:
            conn.execute("INSERT INTO viewed_items (item_key) VALUES (?)", ("mercari:m1",))

    with database.get_connection() as conn:
        indexes = [
            row["unique"] for row in conn.execute("PRAGMA index_list(viewed_items)").fetchall()
        ]
    assert any(indexes), f"no unique index on viewed_items: {indexes}"


def test_the_read_is_ordered_so_two_reads_can_be_compared(temp_db):
    """A stable order, oldest first — a set with no order is a flaky assertion.

    `viewed_at` is `CURRENT_TIMESTAMP`, so a bulk write stamps many rows in one second and only
    `id` breaks the tie. Without a total order SQLite may answer in any order, which would turn
    "the set did not change" into a coin flip.
    """
    for key in ("mercari:a", "mercari:b", "mercari:c"):
        _mark(key)
    assert _viewed()["viewed_keys"] == ["mercari:a", "mercari:b", "mercari:c"]
    # A second read is identical — not merely equal as a set.
    assert _viewed()["viewed_keys"] == _viewed()["viewed_keys"]
# ---------------------------------------------------------------------------
# (e) Mark all seen writes every row, in one request
# ---------------------------------------------------------------------------


def test_mark_all_seen_writes_every_row_to_the_server(temp_db):
    """§T96 acceptance (e): the bulk route writes what it was given and reports it.

    §T93 part 2 decided the button's **scope** (the page) and this card does not touch it; what
    this pins is the **storage**: the same ids the handler used to hand to `setSeenIds()` now
    reach the server, in one request, and a second press adds nothing.
    """
    page = [f"mercari:p{i}" for i in range(50)]
    for key in page:
        _seed(key, f"Listing {key}")

    first = _mark_many(page)
    assert first["marked"] == 50
    assert first["already"] == 0
    assert set(first["marked_keys"]) == set(page)
    assert len(first["viewed_keys"]) == 50

    # Pressed again: nothing new, nothing lost, and the answer still carries the whole set.
    second = _mark_many(page)
    assert second["marked"] == 0
    assert second["already"] == 50
    assert second["already_keys"] == page
    assert len(second["viewed_keys"]) == 50


def test_mark_all_seen_tolerates_junk_and_duplicates_without_lying(temp_db):
    """Blank keys are not identities, duplicates are one row, and the counts say so.

    A card whose `itemKey` is empty must not become a seen row called `""` — that would be a
    flag shared by every malformed row. And a page holding the same key twice is one write, but
    the answer must not report two.
    """
    result = _mark_many(["mercari:a", "mercari:a", "", "   ", "mercari:b"])
    assert result["marked"] == 2
    assert result["marked_keys"] == ["mercari:a", "mercari:b"]
    assert _viewed()["viewed_keys"] == ["mercari:a", "mercari:b"]


def test_the_bulk_route_refuses_a_body_it_cannot_read(temp_db):
    """A 400 that names the shape — never a silent "marked nothing, success"."""
    from fastapi.responses import JSONResponse

    for bad in (None, {}, {"item_keys": "mercari:a"}, {"item_keys": 5}):
        refused = asyncio.run(app_module.api_mark_items_viewed(payload=bad, body=None, user_id=TEST_USER_ID))
        assert isinstance(refused, JSONResponse), f"{bad!r} was accepted"
        assert refused.status_code == 400
        assert "item_keys" in str(bytes(refused.body).decode())
    assert _viewed()["viewed_keys"] == []


# ---------------------------------------------------------------------------
# (b) + (d) the one-shot migration of localStorage['fi_seen_items']
# ---------------------------------------------------------------------------


def test_localstorage_ids_migrate_to_the_server_once(temp_db):
    """Acceptance (b) and (d): ids migrate, the key may be deleted, and twice is a no-op.

    The ids are `be-<listings.id>` strings — what `syncListingsFromBackend()` writes into
    `seenIds` — so only the browser can say which `item_key` each one became. An id nothing can
    resolve (`lst-01` is the demo seed's) is reported **unmapped**, never invented into a seen
    row: a made-up key would mark the wrong listing seen forever.
    """
    _seed("mercari:saved", "Saved wool coat")

    first = _migrate(["be-1", "lst-01", "be-99"], {"be-1": "mercari:saved"})

    assert first["migrated"] == 1
    assert first["migrated_keys"] == ["mercari:saved"]
    assert first["already"] == []
    assert first["unmapped"] == ["be-99", "lst-01"]
    assert first["clear_local_key"] is True
    assert _viewed()["viewed_keys"] == ["mercari:saved"]

    # **Twice is a no-op.** Same body, same server state: nothing inserted, still clearable.
    second = _migrate(["be-1"], {"be-1": "mercari:saved"})
    assert second["migrated"] == 0
    assert second["already"] == ["mercari:saved"]
    assert second["clear_local_key"] is True
    with database.get_connection() as conn:
        rows = conn.execute("SELECT COUNT(*) FROM viewed_items").fetchone()[0]
    assert rows == 1, "the second migration duplicated a row"


def test_a_failed_migration_keeps_the_local_key(temp_db, monkeypatch):
    """Acceptance (c): **do not destroy the only copy.**

    A transient 500, a locked database, a bug — whatever the cause, the browser's array is the
    user's history and the answer must say "keep it" so the next load retries. This is §T82's
    contract (`clear_local_key` is the server's verdict) applied to the same problem.
    """
    _seed("mercari:saved", "Saved wool coat")

    def explode(*_args, **_kwargs):
        raise sqlite3.OperationalError("database is locked")

    # `app.py` imported the name directly, so patch the binding the route actually calls.
    monkeypatch.setattr(app_module, "mark_item_viewed", explode)

    result = _migrate(["be-1"], {"be-1": "mercari:saved"})

    assert result["clear_local_key"] is False, "a failed migration must not authorise the delete"
    assert result["error"], "the failure has to be reported, not swallowed"
    assert result["migrated"] == 0


def test_the_migration_route_refuses_a_body_it_cannot_read(temp_db):
    """A 400 for a body whose *fields* are the wrong shape; nothing is written.

    An absent body and `{}` are **not** errors: they say "there is nothing to migrate", which
    is exactly what a browser with no legacy key sends, and the answer still has to carry
    `clear_local_key` so the client knows what to do with its key. What is refused is a field
    of the wrong type — `"ids": "be-1"` would silently iterate the string's characters and
    invent one item key per letter.
    """
    from fastapi.responses import JSONResponse

    for bad in ({"ids": "be-1", "mapped": {}}, {"ids": [], "mapped": []}, {"ids": [1], "mapped": 5}):
        refused = asyncio.run(app_module.api_migrate_viewed_items(payload=bad, body=None, user_id=TEST_USER_ID))
        assert isinstance(refused, JSONResponse), f"{bad!r} was accepted"
        assert refused.status_code == 400
    assert _viewed()["viewed_keys"] == []

    # Nothing to migrate is an answer, not a refusal — and it authorises the delete.
    for empty in (None, {}):
        noop = asyncio.run(app_module.api_migrate_viewed_items(payload=empty, body=None, user_id=TEST_USER_ID))
        assert noop["migrated"] == 0
        assert noop["unmapped"] == []
        assert noop["clear_local_key"] is True


def test_the_migration_contract_is_stated_by_the_server(temp_db):
    """`GET /api/items/viewed/migration` names the key and the kind of id it holds.

    §T82's rule, applied to the seen set: the bundle must not hard-code a contract the server
    can state — otherwise the two drift and a stale tab re-posts an already-migrated list.
    """
    body = asyncio.run(app_module.api_viewed_migration_info(user_id=TEST_USER_ID))
    assert body["local_key"] == "fi_seen_items"
    assert body["id_kind"] == "row"
    assert body["target_kind"] == "item_key"
    assert body["migrate_once"] is True
    assert body["server_items"] == 0


# ---------------------------------------------------------------------------
# the two write/forget routes the client needs beside the toggle
# ---------------------------------------------------------------------------


def test_unmark_forgets_one_flag_and_clear_forgets_them_all(temp_db):
    """"Mark unseen" and "Clear Seen" need a write each, not one overloaded toggle.

    The old per-card click wrote to `POST /api/items/{id}/view` with the **row id**, which is
    not an `item_key` — so the table gained rows nothing could ever match and the client's own
    array was the only thing that flipped. These two routes are the explicit pair.
    """
    for key in ("mercari:a", "mercari:b", "mercari:c"):
        _mark(key)

    unmarked = asyncio.run(app_module.api_unmark_item_viewed("mercari:b", user_id=TEST_USER_ID))
    assert unmarked["viewed"] is False
    assert unmarked["removed"] is True
    assert set(_viewed()["viewed_keys"]) == {"mercari:a", "mercari:c"}

    # Unmarking something that is not marked is a no-op, not an error.
    assert asyncio.run(app_module.api_unmark_item_viewed("mercari:b", user_id=TEST_USER_ID))["removed"] is False

    cleared = asyncio.run(app_module.api_clear_viewed_items(user_id=TEST_USER_ID))
    assert cleared["removed"] == 2
    assert _viewed()["viewed_keys"] == []


# ---------------------------------------------------------------------------
# (f) retention — measured, not assumed
# ---------------------------------------------------------------------------


def test_retention_prunes_a_seen_row_when_its_listing_ages_out(temp_db):
    """The user's "purge every 6 months", measured: it is the listing's window, and it works.

    `LISTING_RETENTION_DAYS` is **180** by default — six months, the number the user asked for
    — and `apply_retention()` deletes a `viewed_items` row when its listing goes. This test
    proves the path end to end rather than quoting the constant.
    """
    import config

    assert config.LISTING_RETENTION_DAYS == 180, "the user asked for six months; this is it"

    _seed("mercari:fresh", "Fresh listing", age_days=10)
    _seed("mercari:stale", "Stale listing", age_days=400)
    _mark("mercari:fresh")
    _mark("mercari:stale")

    removed = retention.run_retention_cleanup()

    assert removed["viewed_items"] == 1
    assert _viewed()["viewed_keys"] == ["mercari:fresh"]


def test_a_seen_row_whose_listing_is_still_present_is_kept_forever(temp_db):
    """**No second clock.** `viewed_at` is deliberately not a retention rule, and this pins it.

    Ageing a flag off a listing the feed can still serve would resurrect a row the user has
    already read as "new" — a worse defect than a large flag. So a seen row is kept exactly as
    long as its listing is, which is what the listing window already means.
    """
    _seed("mercari:old-but-kept", "Old listing still in window", age_days=175)
    _mark("mercari:old-but-kept")

    # Move the seen timestamp far into the past: 400 days old, older than any window in play.
    with database.get_connection() as conn:
        conn.execute(
            "UPDATE viewed_items SET viewed_at = datetime('now', '-400 days') WHERE item_key = ?",
            ("mercari:old-but-kept",),
        )

    removed = retention.run_retention_cleanup()

    assert removed["viewed_items"] == 0
    assert _viewed()["viewed_keys"] == ["mercari:old-but-kept"]