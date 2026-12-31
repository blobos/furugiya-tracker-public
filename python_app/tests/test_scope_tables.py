"""``viewed_items`` and ``watchlist`` are per account, and every old row was kept (TASKS.md T193).

**The defect this module is written against.** Both tables were server-side and global: one
row-set for every device, because the app had no identity. T192 added ``users``, ``sessions``
and the ``require_user`` gate but deliberately left the two data tables alone. This card gives
them ``user_id`` and rebuilds them with ``UNIQUE (user_id, item_key)``, backfilling every
pre-existing row to ``user_id = 1`` (the owner's instruction, 2026-12-26:

    "Backfill: rebuild `viewed_items` and `watchlist` with `UNIQUE(user_id, item_key)` and
     backfill all existing rows to `user_id = 1`."

What is pinned here, and why each one is a failure mode the naive version has:

* **Two users, one item.** User A marks a listing seen and user B does not see it seen; user A
  saves a listing and user B's watchlist is empty. This is the test that catches a *route* that
  forgot to pass ``user_id``: a single-user test cannot see that mistake.
* **``clear_viewed_items`` is the caller's only.** An unscoped ``DELETE FROM viewed_items`` is
  the widest blast radius in the card - one press, everybody's history gone.
* **The count route counts this user's saves.** ``?watchlist=true`` on ``/api/listings/count``
  is the pager's denominator (T28), so it must agree with the rows the feed serves.
* **The migration keeps every row and is idempotent.** ``init_db()`` runs on every boot, so a
  second run has to be a no-op - and a row lost in the rebuild is the card failing.
* **``UNIQUE (user_id, item_key)``** permits the same item for two users and refuses a
  duplicate for one.

No network: the routes are called as coroutines, exactly as the rest of this suite does.
"""
import asyncio
import sqlite3

import pytest

from conftest import OTHER_USER_ID, TEST_USER_ID
import app as app_module
import database


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    """Point the whole database layer at a per-test SQLite file."""
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    return db_file


def _seed(item_key: str, title: str, *, platform: str = "mercari",
          brand_name: str = "Example Brand", price: int = 12000) -> None:
    database.upsert_listing(
        item_key=item_key,
        platform=platform,
        brand_name=brand_name,
        title=title,
        price=price,
        item_url=f"https://example.test/{item_key.replace(':', '/')}",
    )


def _user(user_id: int) -> None:
    """A `users` row for `user_id` - the FK both scoped tables now carry."""
    with database.get_connection() as conn:
        conn.execute(
            "INSERT OR IGNORE INTO users (id, username, password_hash) VALUES (?, ?, ?)",
            (int(user_id), f"user-{int(user_id)}", "!not-a-real-hash"),
        )
# ---------------------------------------------------------------------------
# (a) two users, one item - the isolation this card exists for
# ---------------------------------------------------------------------------


def test_one_users_seen_flag_is_not_another_users_seen_flag(temp_db):
    """User A marks it seen; user B's read of the same listing does not say seen.

    The assertion goes through the ROUTES, not the helpers, because the defect this catches is
    a route that forgot to pass ``user_id`` - and that forgetfulness is invisible in a
    single-user test.
    """
    _user(TEST_USER_ID)
    _user(OTHER_USER_ID)
    _seed("mercari:one", "Wool coat")

    asyncio.run(app_module.api_mark_item_viewed("mercari:one", user_id=TEST_USER_ID))

    a = asyncio.run(app_module.api_get_viewed_items(user_id=TEST_USER_ID))
    b = asyncio.run(app_module.api_get_viewed_items(user_id=OTHER_USER_ID))
    assert a["viewed_keys"] == ["mercari:one"]
    assert b["viewed_keys"] == [], "user B must not see user A's seen flag"
    # One row, owned by A: the seen set is per account, not one shared row.
    with database.get_connection() as conn:
        assert conn.execute("SELECT COUNT(*) FROM viewed_items").fetchone()[0] == 1

    asyncio.run(app_module.api_mark_item_viewed("mercari:one", user_id=OTHER_USER_ID))
    with database.get_connection() as conn:
        rows = conn.execute(
            "SELECT user_id FROM viewed_items WHERE item_key = ? ORDER BY user_id",
            ("mercari:one",),
        ).fetchall()
    assert [row["user_id"] for row in rows] == [TEST_USER_ID, OTHER_USER_ID]


def test_one_users_save_is_not_another_users_save(temp_db):
    """The watchlist half: a save is the saver's, and the other account's list stays empty."""
    _user(TEST_USER_ID)
    _user(OTHER_USER_ID)
    _seed("mercari:one", "Wool coat")

    saved = asyncio.run(app_module.api_add_watchlist("mercari:one", user_id=TEST_USER_ID))
    assert saved["status"] == "saved"

    a = asyncio.run(app_module.api_get_watchlist(user_id=TEST_USER_ID))
    b = asyncio.run(app_module.api_get_watchlist(user_id=OTHER_USER_ID))
    assert a["item_keys"] == ["mercari:one"]
    assert b["item_keys"] == [], "user B must not see user A's save"
    assert b["counts"] == {"saved": 0, "removed": 0}


def test_a_saved_item_is_scoped_in_the_feed_filter_too(temp_db):
    """`?watchlist=true` is a server predicate, so it has to be the CALLER's saves.

    This is the other half of the isolation claim: the feed join (`_watchlist_clause()`) is
    where a missing `AND w.user_id = ?` leaks one account's saves into the other's feed.
    """
    _user(TEST_USER_ID)
    _user(OTHER_USER_ID)
    _seed("mercari:one", "Wool coat")

    asyncio.run(app_module.api_add_watchlist("mercari:one", user_id=TEST_USER_ID))

    a = asyncio.run(app_module.api_listings(
        limit=50, days="all", per_platform_limit=0, watchlist="true", user_id=TEST_USER_ID,
    ))
    b = asyncio.run(app_module.api_listings(
        limit=50, days="all", per_platform_limit=0, watchlist="true", user_id=OTHER_USER_ID,
    ))
    assert [row["item_key"] for row in a] == ["mercari:one"]
    assert b == [], "user B's saved filter must not serve user A's save"


def test_the_unseen_first_order_reads_only_the_callers_seen_flag(temp_db):
    """`unseen-first` joins `viewed_items`; a missing `v.user_id = ?` leaks the seen flag.

    User A has marked the newest row seen, so for A it sinks; for B the same row is unseen and
    stays on top. One query, two accounts, two different orders.
    """
    _user(TEST_USER_ID)
    _user(OTHER_USER_ID)
    _seed("mercari:new", "Newest")
    _seed("mercari:old", "Older")
    with database.get_connection() as conn:
        conn.execute(
            "UPDATE listings SET first_seen_at = datetime('now', '-1 hour') WHERE item_key = ?",
            ("mercari:old",),
        )
    asyncio.run(app_module.api_mark_item_viewed("mercari:new", user_id=TEST_USER_ID))

    a = asyncio.run(app_module.api_listings(
        limit=10, days="all", per_platform_limit=0, sort="unseen-first", user_id=TEST_USER_ID,
    ))
    b = asyncio.run(app_module.api_listings(
        limit=10, days="all", per_platform_limit=0, sort="unseen-first",
        user_id=OTHER_USER_ID,
    ))
    assert [row["item_key"] for row in a] == ["mercari:old", "mercari:new"]
    assert [row["item_key"] for row in b] == ["mercari:new", "mercari:old"]
    assert b[0]["viewed"] is False, "user B's row must not carry user A's seen flag"
# ---------------------------------------------------------------------------
# (b) the clearing and counting writes are the caller's only
# ---------------------------------------------------------------------------


def test_clear_viewed_items_leaves_another_users_rows_intact(temp_db):
    """`DELETE FROM viewed_items` without a WHERE would empty every account's history."""
    _user(TEST_USER_ID)
    _user(OTHER_USER_ID)
    _seed("mercari:one", "One")
    _seed("mercari:two", "Two")

    for key in ("mercari:one", "mercari:two"):
        asyncio.run(app_module.api_mark_item_viewed(key, user_id=TEST_USER_ID))
        asyncio.run(app_module.api_mark_item_viewed(key, user_id=OTHER_USER_ID))

    cleared = asyncio.run(app_module.api_clear_viewed_items(user_id=TEST_USER_ID))
    assert cleared["removed"] == 2

    assert asyncio.run(
        app_module.api_get_viewed_items(user_id=TEST_USER_ID)
    )["viewed_keys"] == []
    assert asyncio.run(
        app_module.api_get_viewed_items(user_id=OTHER_USER_ID)
    )["viewed_keys"] == ["mercari:one", "mercari:two"], (
        "clearing one account's seen history must not touch another's"
    )


def test_the_count_route_counts_this_users_saves(temp_db):
    """`/api/listings/count?watchlist=true` is the pager's denominator, so it is per-user."""
    _user(TEST_USER_ID)
    _user(OTHER_USER_ID)
    _seed("mercari:one", "One")
    asyncio.run(app_module.api_add_watchlist("mercari:one", user_id=TEST_USER_ID))

    a = asyncio.run(app_module.api_listings_count(
        days="all", watchlist="true", user_id=TEST_USER_ID,
    )) 
    b = asyncio.run(app_module.api_listings_count(
        days="all", watchlist="true", user_id=OTHER_USER_ID,
    ))
    assert a["total"] == 1
    assert b["total"] == 0, "user B has no saves, so the pager's denominator is 0"
    # The unfiltered count is the same index for both - it is not a per-user number.
    assert asyncio.run(app_module.api_listings_count(
        days="all", user_id=TEST_USER_ID,
    ))["total"] == 1

# ---------------------------------------------------------------------------
# (c) the migration: every row kept, backfilled to user 1, and a no-op twice
# ---------------------------------------------------------------------------

OLD_SCHEMA = """
    CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        email TEXT UNIQUE,
        password_hash TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        is_active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE listings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        item_key TEXT UNIQUE NOT NULL,
        platform TEXT NOT NULL,
        brand_name TEXT NOT NULL,
        title TEXT NOT NULL,
        price INTEGER NOT NULL,
        item_url TEXT NOT NULL,
        first_seen_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE viewed_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        item_key TEXT UNIQUE NOT NULL,
        viewed_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE watchlist (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        item_key TEXT UNIQUE NOT NULL,
        platform TEXT NOT NULL,
        added_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        last_checked_at DATETIME,
        last_price INTEGER,
        last_seen_at DATETIME,
        missed_checks INTEGER NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX idx_watchlist_active ON watchlist(is_active, last_checked_at);
"""


def _old_shape_db(path):
    """A database in the pre-T193 global-row-set shape, with rows in both tables."""
    if path.exists():
        path.unlink()
    conn = sqlite3.connect(str(path))
    conn.executescript(OLD_SCHEMA)
    conn.execute("INSERT INTO users (username, password_hash) VALUES ('owner', 'x')")
    conn.executemany(
        "INSERT INTO viewed_items (item_key, viewed_at) VALUES (?, ?)",
        [("mercari:a", "2026-01-01 00:00:00"), ("mercari:b", "2026-01-02 00:00:00"),
         ("rakuten:c", "2026-01-03 00:00:00")],
    )
    conn.executemany(
        "INSERT INTO watchlist (item_key, platform, added_at, last_price, is_active)"
        " VALUES (?, ?, ?, ?, ?)",
        [("mercari:a", "mercari", "2026-01-01 00:00:00", 1000, 1),
         ("rakuten:c", "rakuten", "2026-01-02 00:00:00", 2000, 0)],
    )
    conn.commit()
    conn.close()
    return path


def _counts(path):
    conn = sqlite3.connect(str(path))
    try:
        return {
            table: conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
            for table in ("viewed_items", "watchlist")
        }
    finally:
        conn.close()


def test_the_migration_keeps_every_row_and_backfills_it_to_user_one(tmp_path, monkeypatch):
    """Acceptance: row counts before and after are equal, and every row is `user_id = 1`."""
    db_file = _old_shape_db(tmp_path / "old.db")
    monkeypatch.setattr(database, "DB_PATH", db_file)

    before = _counts(db_file)
    assert before == {"viewed_items": 3, "watchlist": 2}

    with database.get_connection() as conn:
        report = database.migrate_scope_tables(conn)

    after = _counts(db_file)
    assert after == before, "the rebuild lost a row - the card's acceptance test"
    assert report["viewed_items"]["rows_before"] == 3
    assert report["viewed_items"]["rows_after"] == 3
    assert report["watchlist"]["rows_before"] == 2
    assert report["watchlist"]["rows_after"] == 2

    conn = sqlite3.connect(str(db_file))
    try:
        assert [r[0] for r in conn.execute(
            "SELECT DISTINCT user_id FROM viewed_items"
        )] == [1], "every existing viewed row goes to user_id = 1"
        assert [r[0] for r in conn.execute(
            "SELECT DISTINCT user_id FROM watchlist"
        )] == [1], "every existing watchlist row goes to user_id = 1"
        # The ids survive too, so a row count is not the only thing that agreed.
        assert [r[0] for r in conn.execute(
            "SELECT item_key FROM viewed_items ORDER BY id"
        )] == ["mercari:a", "mercari:b", "rakuten:c"]
    finally:
        conn.close()


def test_a_second_migration_run_is_a_noop(tmp_path, monkeypatch):
    """`init_db()` runs on every boot, so the migration reads the shape, not a marker."""
    db_file = _old_shape_db(tmp_path / "old.db")
    monkeypatch.setattr(database, "DB_PATH", db_file)

    with database.get_connection() as conn:
        first = database.migrate_scope_tables(conn)
    assert set(first) == {"viewed_items", "watchlist"}

    with database.get_connection() as conn:
        second = database.migrate_scope_tables(conn)
    assert second == {}, f"the second run did work: {second}"
    assert _counts(db_file) == {"viewed_items": 3, "watchlist": 2}


def test_init_db_migrates_an_old_volume(tmp_path, monkeypatch):
    """The boot path does it: `init_db()` on an old-shape file leaves the new shape."""
    db_file = _old_shape_db(tmp_path / "old.db")
    monkeypatch.setattr(database, "DB_PATH", db_file)

    database.init_db()

    conn = sqlite3.connect(str(db_file))
    try:
        viewed_cols = {r[1] for r in conn.execute("PRAGMA table_info(viewed_items)")}
        watch_cols = {r[1] for r in conn.execute("PRAGMA table_info(watchlist)")}
    finally:
        conn.close()
    assert "user_id" in viewed_cols
    assert "user_id" in watch_cols
    assert _counts(db_file) == {"viewed_items": 3, "watchlist": 2}


def test_the_unique_index_permits_two_users_and_refuses_a_duplicate_for_one(temp_db):
    """`UNIQUE (user_id, item_key)`: the same item for two users, never twice for one."""
    _user(TEST_USER_ID)
    _user(OTHER_USER_ID)

    database.mark_item_viewed("mercari:one", TEST_USER_ID)
    database.mark_item_viewed("mercari:one", OTHER_USER_ID)  # allowed: a different user
    with pytest.raises(sqlite3.IntegrityError):
        with database.get_connection() as conn:
            conn.execute(
                "INSERT INTO viewed_items (user_id, item_key) VALUES (?, ?)",
                (TEST_USER_ID, "mercari:one"),
            )

    with database.get_connection() as conn:
        unique = [
            row["unique"]
            for row in conn.execute("PRAGMA index_list(viewed_items)").fetchall()
        ]
    assert any(unique), "viewed_items carries no UNIQUE index"

    database.add_to_watchlist("mercari:one", TEST_USER_ID)
    database.add_to_watchlist("mercari:one", OTHER_USER_ID)
    with pytest.raises(sqlite3.IntegrityError):
        with database.get_connection() as conn:
            conn.execute(
                "INSERT INTO watchlist (user_id, item_key, platform) VALUES (?, ?, ?)",
                (TEST_USER_ID, "mercari:one", "mercari"),
            )


def test_the_two_read_routes_answer_for_the_sessions_user(temp_db):
    """`GET /api/items/viewed` and `GET /api/watchlist` answer for the id they were given.

    A route that read a default of 1 (rather than the gate's id) would pass every single-user
    test in the suite and fail here.
    """
    _user(TEST_USER_ID)
    _user(OTHER_USER_ID)
    _seed("mercari:one", "One")
    asyncio.run(app_module.api_mark_item_viewed("mercari:one", user_id=OTHER_USER_ID))
    asyncio.run(app_module.api_add_watchlist("mercari:one", user_id=OTHER_USER_ID))

    assert asyncio.run(
        app_module.api_get_viewed_items(user_id=TEST_USER_ID)
    )["viewed_keys"] == []
    assert asyncio.run(
        app_module.api_get_watchlist(user_id=TEST_USER_ID)
    )["item_keys"] == []
    assert asyncio.run(
        app_module.api_get_viewed_items(user_id=OTHER_USER_ID)
    )["viewed_keys"] == ["mercari:one"]
    assert asyncio.run(
        app_module.api_get_watchlist(user_id=OTHER_USER_ID)
    )["item_keys"] == ["mercari:one"]
