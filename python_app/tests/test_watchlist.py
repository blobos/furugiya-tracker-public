"""The watchlist: SERVER-side, keyed by `item_key`, re-checked per item (§T82).

Two user reports in one sentence each (2026-11-20):

    A. "I've saved a few listings, but clicking saved watchlist filter then back out."

    B. "I also want saved listings to be scanned regularly (2 days) and have
       notifications for price changes and removal."

**(A) was two defects, and both are pinned here.** The list lived in
`localStorage['fi_watchlist']` as **row ids** (`be-12`), seeded with `["lst-01", "lst-03"]`
— placeholder ids no table ever held — and `filteredListings` applied it over
`dedupedListings`, the rows of the **current page**. So a saved item on page 2 could not
match (the filter answered nothing and the user toggled back to what looked like an empty
grid), and nothing reached the server, so the list died with the browser profile. The fix is
not a client patch: the watchlist is a table keyed by `item_key` (stable across rescans,
unlike a row id) and the filter is a **server query** — `?watchlist=true` on `/api/listings`
**and** `/api/listings/count`, so the feed and the pager's denominator describe the same
rows (§T28's rule).

**(B) is a per-item pass, not a sweep.** Watching an item must not create a brand target or
a scan job: the daemon re-reads a saved listing's own page (one request per item, paced by
`politeness_delay_seconds()` and bounded by `WATCHLIST_MAX_CHECKS_PER_PASS`), writes a
`price_history` row when the price moved, and dispatches through the §T18 rules engine.

**Removal is defined, not guessed.** A listing that is absent from *one* page has not
necessarily been removed (a 404, a block, a layout change), so a time-out is **not** a
removal: it is a miss, and only `WATCHLIST_REMOVAL_MISSES` consecutive misses (default 2)
notify. Every check that saw the item resets the run to zero.

What this module pins, each one a failure mode the naive version has:

* a watched item is matched **outside the loaded page** — the Part A bug, stated exactly;
* the watchlist filter returns items from any page, and the count agrees with the rows;
* a price change writes `price_history` **and** fires `watchlist_price_drop` once (a second
  pass over the same unchanged page fires nothing);
* one miss fires nothing, and the item coming back clears the run;
* the rescan is **per item** — N watched items are N page loads and no target query;
* localStorage ids migrate to `item_key`s once and the key is then deleted (§T22's
  versioned-cache precedent);
* §T18's `watchlist_price_drop` was **declared** (trigger 5) and, before this card,
  **never fired** for anything the user saved: it read `viewed_items`, the Mark-all-seen
  store, which the save/star button never wrote. Pinned here so the card can say which.

No network: every browser is a fake, and the only "page load" recorded is the fake's own
call log — the count *is* the assertion.
"""
import asyncio
import sqlite3

import pytest

import app as app_module
import config
from conftest import TEST_USER_ID, seed_test_users
import database
import watchlist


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


def _seed(item_key: str, title: str, *, platform: str = "mercari", brand_name: str = "Yohji Yamamoto",
          price: int = 12000) -> None:
    database.upsert_listing(
        item_key=item_key,
        platform=platform,
        brand_name=brand_name,
        title=title,
        price=price,
        item_url=f"https://example.test/{item_key.replace(':', '/')}",
    )


def _feed(**kwargs):
    # §T193: the routes take the authenticated user through `Depends(current_user_id)`, which
    # is a marker object when the coroutine is called directly, so every helper here names
    # the test account explicitly.
    params = {"limit": 200, "per_platform_limit": 0, "user_id": TEST_USER_ID}
    params.update(kwargs)
    return asyncio.run(app_module.api_listings(**params))


def _count(**kwargs):
    kwargs.setdefault("user_id", TEST_USER_ID)
    return asyncio.run(app_module.api_listings_count(**kwargs))


def _keys(rows):
    return {row["item_key"] for row in rows}


# ---------------------------------------------------------------------------
# (A) the filter: server-side, item_key, any page
# ---------------------------------------------------------------------------


def test_a_watched_item_is_matched_outside_the_loaded_page(temp_db):
    """The Part A bug, stated exactly: a saved item that is NOT on the loaded page.

    30 rows with a 5-row page size is the real geometry in miniature. The **oldest** row
    (the one a page-1 walk cannot hold) is the one the user saved. The parent
    implementation filtered `dedupedListings` — page 1 only — and `?watchlist=` did not
    exist, so the watched row could not be found at all.
    """
    _seed("mercari:saved", "Yohji Yamamoto SAVED wool coat")
    for i in range(30):
        _seed(f"mercari:filler-{i}", f"Yohji Yamamoto filler {i}")
    watchlist.add_to_watchlist("mercari:saved", TEST_USER_ID)

    page1 = _feed(limit=5, offset=0, days="all")
    assert "mercari:saved" not in _keys(page1)  # it is not on the loaded page…

    watched = _feed(limit=5, offset=0, days="all", watchlist="true")
    assert _keys(watched) == {"mercari:saved"}  # …and the server still finds it


def test_the_watchlist_filter_returns_items_from_any_page(temp_db):
    """The filter is a server query over the whole window, and the count agrees (§T28).

    Two saved rows on two different pages, one unsaved row between them: the filter
    returns the two regardless of paging, and `/api/listings/count?watchlist=true` counts
    exactly those two, so the pager cannot promise a page the filter will not fill.
    """
    _seed("mercari:first", "Saved one", price=1000)
    for i in range(40):
        _seed(f"mercari:filler-{i}", f"Filler {i}", price=2000)
    _seed("rakuten:second", "Saved two", platform="rakuten", price=3000)
    watchlist.add_to_watchlist("mercari:first", TEST_USER_ID)
    watchlist.add_to_watchlist("rakuten:second", TEST_USER_ID)

    deep = _feed(limit=500, offset=0, days="all", watchlist="true")
    assert _keys(deep) == {"mercari:first", "rakuten:second"}
    assert _count(days="all", watchlist="true")["total"] == 2

    # Page 1 of the filter is the first saved row; there is no page the filter cannot fill.
    first_page = _feed(limit=1, offset=0, days="all", watchlist="true")
    assert len(first_page) == 1

    # Removing one narrows the filter and leaves the normal feed alone: the filter is an
    # extra predicate, never a replacement for the window.
    watchlist.remove_from_watchlist("rakuten:second", TEST_USER_ID)
    assert _keys(_feed(limit=500, days="all", watchlist="true")) == {"mercari:first"}
    assert _count(days="all")["total"] == 42


def test_watching_an_item_survives_a_reload_and_a_different_browser(temp_db):
    """(A)'s second half: the list is the SERVER's, so another client reads the same rows.

    Simulated the honest way: the browser that saved is gone (no localStorage here at all)
    and a fresh HTTP-level read answers with what was saved.
    """
    _seed("mercari:saved", "Saved wool coat")
    watchlist.add_to_watchlist("mercari:saved", TEST_USER_ID)

    body = asyncio.run(app_module.api_get_watchlist(user_id=TEST_USER_ID))
    assert body["item_keys"] == ["mercari:saved"]
    assert body["items"][0]["item_key"] == "mercari:saved"
    # And it is a row in a table, not a browser key.
    with database.get_connection() as conn:
        assert conn.execute("SELECT COUNT(*) FROM watchlist").fetchone()[0] == 1


def test_a_removed_save_is_reported_and_the_default_answer_is_unchanged(temp_db):
    """§T183: a save the removal rule marked gone (`is_active = 0`) is REPORTED, not hidden.

    The owner's report: *"My saved lists keeps disappearing… It should be in server so
    accessible/synced."* The list WAS on the server (§T82) — what made a save vanish was the
    removal rule (`watchlist.py`: absent from `WATCHLIST_REMOVAL_MISSES` consecutive passes),
    which sets `is_active = 0` and then `get_watchlist_rows(only_active=True)` stopped returning
    it, so `GET /api/watchlist` and `?watchlist=true` both dropped the row with no word on screen.

    Measured on the live database before this card: **48 rows, 40 with `is_active = 0`, every one
    with `missed_checks = 2`**. This pins the contract the card chose:

    - `item_keys` / `items` are unchanged by default (active only) — §T82's answer is byte-safe;
    - `removed` always carries the removed saves, joined to their listing rows, with a count;
    - `only_active=false` widens `items` to the whole table while `item_keys` stays active-only.
    """
    _seed("mercari:still", "Yohji Yamamoto still listed", price=9000)
    _seed("mercari:gone", "Yohji Yamamoto gone from the store", price=12000)
    watchlist.add_to_watchlist("mercari:still", TEST_USER_ID)
    watchlist.add_to_watchlist("mercari:gone", TEST_USER_ID)
    database.deactivate_watchlist_item("mercari:gone", TEST_USER_ID)

    body = asyncio.run(app_module.api_get_watchlist(user_id=TEST_USER_ID))

    # §T82's half is unchanged: the active save is the only item in the star's list.
    assert body["item_keys"] == ["mercari:still"]
    assert [item["item_key"] for item in body["items"]] == ["mercari:still"]
    # §T183's half: the removed save is reported beside it, with its listing joined.
    assert [entry["item_key"] for entry in body["removed"]] == ["mercari:gone"]
    assert body["removed"][0]["is_active"] is False
    assert body["removed"][0]["listing"]["title"] == "Yohji Yamamoto gone from the store"
    assert body["removed"][0]["last_price"] == 12000
    assert body["counts"] == {"saved": 1, "removed": 1}
    assert body["removed_item_keys"] == ["mercari:gone"]
    assert body["only_active"] is True

    # The widened read: `items` is the whole table, `item_keys` is still the star's list.
    wide = asyncio.run(app_module.api_get_watchlist(only_active=False, user_id=TEST_USER_ID))
    assert {entry["item_key"] for entry in wide["items"]} == {"mercari:still", "mercari:gone"}
    assert wide["item_keys"] == ["mercari:still"]
    assert [entry["item_key"] for entry in wide["removed"]] == ["mercari:gone"]
    assert wide["only_active"] is False

    # And the removal rule's own values are untouched by this card: 2 misses, 48 h.
    assert body["removal_rule"]["consecutive_misses"] == watchlist.removal_misses_threshold() == 2
    assert body["rescan_hours"] == watchlist.rescan_hours() == 48


def test_a_removed_save_is_not_served_by_the_saved_filter(temp_db):
    """The other half of "it vanished": the feed filter drops an inactive watch (§T183).

    `/api/listings?watchlist=true` joins through `_watchlist_clause()`, which requires
    `is_active = 1` — deliberately, because a removed listing is not one the user can browse to.
    This is asserted here so the card's claim is complete: the item disappears from BOTH the API
    payload's active list AND the saved filter, which is exactly why the banner is the fix.
    """
    _seed("mercari:still", "Still listed", price=9000)
    _seed("mercari:gone", "Gone", price=12000)
    watchlist.add_to_watchlist("mercari:still", TEST_USER_ID)
    watchlist.add_to_watchlist("mercari:gone", TEST_USER_ID)
    database.deactivate_watchlist_item("mercari:gone", TEST_USER_ID)

    assert _keys(_feed(limit=200, days="all", watchlist="true")) == {"mercari:still"}
    assert _count(days="all", watchlist="true")["total"] == 1


def test_watching_an_item_creates_no_brand_target_and_no_scan_job(temp_db):
    """HARD CONSTRAINT: a watch is a per-item check, never a target and never a scan."""
    _seed("mercari:saved", "Saved wool coat")
    before = database.get_targets(only_active=False)

    watchlist.add_to_watchlist("mercari:saved", TEST_USER_ID)

    assert database.get_targets(only_active=False) == before
    with database.get_connection() as conn:
        assert conn.execute("SELECT COUNT(*) FROM scan_runs").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM targets").fetchone()[0] == 0


# ---------------------------------------------------------------------------
# (B) the rescan: per item, paced, and it writes price_history
# ---------------------------------------------------------------------------


class FakeContext:
    """Records every page it opens — the page count IS the "per item, not per sweep" proof.

    `pages` maps an item url to a list of scripted answers, consumed one per visit:
    `{"price": 9000}` is an item page showing that price, `None` (exhausted) or
    `{"kind": "missing"}` is a page that answered without the listing.
    """

    def __init__(self, pages=None):
        self.pages = dict(pages or {})
        self.calls: list = []

    async def page_for(self, url: str):
        self.calls.append(url)
        return FakePage(url, self.pages.setdefault(url, []))

    async def new_page(self):
        raise AssertionError("the pass must open pages through `_open_item_page`")


class FakePage:
    """One item page. `{"kind": "missing"}` or an exhausted script means "could not see it".

    The script's head is consumed by `goto()` — exactly when a real page would answer —
    because `_open_item_page()` closes the page in its `finally` before the pass reads the
    verdict, so a page that only *pretended* to load would answer after being closed.
    """

    #: `_open_item_page()` reads `page.url` after `goto()` to spot a redirect to a 404.
    url = ""

    def __init__(self, url: str, script: list):
        self.url = url
        self._script = script
        self._answer = None

    async def goto(self, url, **_kwargs):
        self.url = url
        self._answer = self._script.pop(0) if self._script else {"kind": "missing"}
        return None  # no response object: "no status header", like a cached page

    async def wait_for_selector(self, _selector, **_kwargs):
        if not self._answer or self._answer.get("kind") == "missing":
            raise RuntimeError("detail container never rendered (removed listing)")
        return True

    async def evaluate(self, _js):
        answer = self._answer or {"kind": "missing"}
        # A real item page's `ITEM_DETAIL_JS` payload carries no price; the price comes
        # from `ITEM_PRICE_JS` as text. Mirroring that keeps `parse_item_page()` on its
        # real path (a formatted string), not on a pre-parsed integer.
        return {"price": f"¥{int(answer['price']):,}"} if answer.get("kind") == "price" else {}

    async def close(self):
        return None


def _fake_page_helpers(monkeypatch):
    """Make the per-item check read a fake page instead of a real Mercari one."""
    async def fake_open(context, platform, item_url):
        """Stand in for the real reader: open the fake page, then return its **verdict**.

        The real `_open_item_page()` returns `{"kind": ...}`, not a page — a stand-in that
        returned the page would be testing a signature no production caller has.
        """
        page = await context.page_for(item_url)
        await page.goto(item_url)
        if not page._answer or page._answer.get("kind") == "missing":
            return {"kind": "missing"}
        return {"kind": "price", "price": int(page._answer["price"])}

    async def no_pause():
        return None

    monkeypatch.setattr(watchlist, "_open_item_page", fake_open)
    monkeypatch.setattr(watchlist, "politeness_delay_seconds", no_pause)


def _price(price: int) -> dict:
    return {"price": price, "kind": "price"}


MISSING = {"kind": "missing"}


def test_a_price_change_on_a_watched_item_writes_price_history_and_fires_once(
    temp_db, monkeypatch
):
    """(d): a price drop on a watched item writes `price_history` and fires ONCE.

    The history row and the notification come from the same pass and the same numbers, so
    they cannot disagree. The second pass sees an unchanged page and fires nothing.
    """
    _seed("mercari:saved", "Yohji Yamamoto wool coat", price=12000)
    watchlist.add_to_watchlist("mercari:saved", TEST_USER_ID)
    database.upsert_notifier_rule(
        {"trigger": "watchlist_price_drop", "enabled": True, "channels": [], "knobs": {}}
    )
    sent: list = []

    def fake_dispatch(listing, **kwargs):
        sent.append((listing.get("item_key"), kwargs.get("old_price")))
        return [{"trigger": "watchlist_price_drop"}]

    monkeypatch.setattr(watchlist, "dispatch_listing_event", fake_dispatch)
    _fake_page_helpers(monkeypatch)
    url = "https://example.test/mercari/saved"
    context = FakeContext({url: [_price(9000), _price(9000)]})

    first = asyncio.run(watchlist.run_watchlist_pass(context))

    assert first["changed"] == 1
    assert sent == [("mercari:saved", 12000)]
    with database.get_connection() as conn:
        history = conn.execute(
            "SELECT item_key, old_price, new_price FROM price_history"
        ).fetchall()
    assert [tuple(row) for row in history] == [("mercari:saved", 12000, 9000)]
    assert database.get_listing_price("mercari:saved") == 9000
    assert database.get_watchlist_row("mercari:saved", TEST_USER_ID)["last_price"] == 9000

    # Second pass: same page, same price -> no history row, no dispatch.
    second = asyncio.run(watchlist.run_watchlist_pass(context))
    assert second["changed"] == 0
    assert len(sent) == 1
    with database.get_connection() as conn:
        assert conn.execute("SELECT COUNT(*) FROM price_history").fetchone()[0] == 1


def test_an_item_missing_once_does_not_fire_removal(temp_db, monkeypatch):
    """(e): the stated removal rule — `WATCHLIST_REMOVAL_MISSES` consecutive misses.

    One miss (a 404, a block, a layout change) is recorded and **not** notified. The item
    coming back on the next pass resets the run to zero, so a flaky store cannot
    accumulate two misses across a week of unrelated failures.
    """
    assert watchlist.REMOVAL_MISSES_DEFAULT == 2
    _seed("mercari:saved", "Yohji Yamamoto wool coat", price=12000)
    watchlist.add_to_watchlist("mercari:saved", TEST_USER_ID)
    sent: list = []

    def fake_dispatch(listing, **kwargs):
        sent.append((listing.get("item_key"), kwargs))
        return []

    monkeypatch.setattr(watchlist, "dispatch_listing_event", fake_dispatch)
    _fake_page_helpers(monkeypatch)
    url = "https://example.test/mercari/saved"
    context = FakeContext({url: [MISSING, _price(12000), MISSING, MISSING]})

    first = asyncio.run(watchlist.run_watchlist_pass(context))
    assert first["missing"] == 1
    assert database.get_watchlist_row("mercari:saved", TEST_USER_ID)["missed_checks"] == 1
    assert sent == []  # ONE miss: no removal notification

    second = asyncio.run(watchlist.run_watchlist_pass(context))
    assert second["found"] == 1
    assert database.get_watchlist_row("mercari:saved", TEST_USER_ID)["missed_checks"] == 0  # run cleared
    assert sent == []

    third = asyncio.run(watchlist.run_watchlist_pass(context))  # miss #1 again
    assert third["missing"] == 1
    assert sent == []

    fourth = asyncio.run(watchlist.run_watchlist_pass(context))  # miss #2 -> removal
    assert fourth["removed"] == 1
    assert [entry[0] for entry in sent] == ["mercari:saved"]
    assert sent[0][1]["is_removed"] is True
    assert sent[0][1]["removed_misses"] == 2
    assert sent[0][1]["watched"] is True
    assert database.get_watchlist_row("mercari:saved", TEST_USER_ID)["is_active"] == 0


def test_re_saving_a_removed_row_reactivates_it_instead_of_deleting_it(temp_db):
    """§T183 fixed a real trap: `toggle_watchlist()` on a removed row was a HARD DELETE.

    `toggle_watchlist()` tested the row's **existence**, not `is_active`. So a removed watch
    (`is_active = 0`, the row the removal rule deliberately keeps) — pressing the star to get it
    back — ran `remove_from_watchlist()` and answered `saved: false`: the saved row was gone from
    the table and NOTHING was saved. The two facts the table separates are the two answers: an
    active row toggles off, a removed or absent row toggles on.
    """
    _seed("mercari:gone", "Yohji Yamamoto wool coat", price=12000)
    watchlist.add_to_watchlist("mercari:gone", TEST_USER_ID)
    database.record_watchlist_check("mercari:gone", TEST_USER_ID, found=False)
    database.deactivate_watchlist_item("mercari:gone", TEST_USER_ID)
    assert database.get_watchlist_row("mercari:gone", TEST_USER_ID)["is_active"] is False

    saved = database.toggle_watchlist("mercari:gone", TEST_USER_ID)

    assert saved is True, "a removed row must re-save, not toggle off"
    row = database.get_watchlist_row("mercari:gone", TEST_USER_ID)
    assert row is not None, "the row was hard-deleted by the toggle"
    assert row["is_active"] is True
    assert row["missed_checks"] == 0
    assert row["last_price"] == 12000, "a re-save must not forget what the item last cost"

    # And the active-row half still behaves: toggling a saved row off removes it.
    assert database.toggle_watchlist("mercari:gone", TEST_USER_ID) is False
    assert database.get_watchlist_row("mercari:gone", TEST_USER_ID) is None


def test_the_banner_s_two_writes_are_the_existing_routes(temp_db):
    """§T183's two actions reuse `POST` and `DELETE /api/watchlist/{item_key}` — no new route.

    Re-save is `api_add_watchlist()` (idempotent; its `ON CONFLICT` clause reactivates and clears
    `missed_checks`) and forget is `api_delete_watchlist()` (a hard delete). Pinned at the route
    level, because the banner calls these two and nothing else.
    """
    from fastapi.responses import JSONResponse

    _seed("mercari:gone", "Yohji Yamamoto gone", price=12000)
    watchlist.add_to_watchlist("mercari:gone", TEST_USER_ID)
    database.deactivate_watchlist_item("mercari:gone", TEST_USER_ID)

    resaved = asyncio.run(app_module.api_add_watchlist("mercari:gone", user_id=TEST_USER_ID))
    assert resaved["status"] == "saved"
    assert database.get_watchlist_row("mercari:gone", TEST_USER_ID)["is_active"] is True
    assert asyncio.run(app_module.api_get_watchlist(user_id=TEST_USER_ID))["counts"]["removed"] == 0

    database.deactivate_watchlist_item("mercari:gone", TEST_USER_ID)
    forgotten = asyncio.run(app_module.api_delete_watchlist("mercari:gone", user_id=TEST_USER_ID))
    assert forgotten["status"] == "removed"
    assert database.get_watchlist_row("mercari:gone", TEST_USER_ID) is None
    assert asyncio.run(app_module.api_get_watchlist(user_id=TEST_USER_ID))["counts"] == {"saved": 0, "removed": 0}

    # A second forget is a 404, not a silent success (the route's existing contract).
    again = asyncio.run(app_module.api_delete_watchlist("mercari:gone", user_id=TEST_USER_ID))
    assert isinstance(again, JSONResponse) and again.status_code == 404


def test_removed_saves_are_kept_for_three_months_and_then_purgeable(temp_db):
    """§T183 (owner): *"lets just keep it for 3 months and a button in burger for purge"*.

    A removed save (`is_active = 0`) is KEPT for `WATCHLIST_REMOVED_RETENTION_DAYS` (90), so the
    user can still see it and re-save it; only past that window is it eligible for the purge.
    The window is measured from `last_seen_at` (the last successful sighting) — `added_at` would
    let a listing saved long ago and removed yesterday be purged at once.
    """
    assert config.WATCHLIST_REMOVED_RETENTION_DAYS == 90
    assert database.watchlist_removed_retention_days() == 90

    _seed("mercari:fresh", "Removed yesterday", price=12000)
    _seed("mercari:old", "Removed long ago", price=9000)
    watchlist.add_to_watchlist("mercari:fresh", TEST_USER_ID)
    watchlist.add_to_watchlist("mercari:old", TEST_USER_ID)
    database.deactivate_watchlist_item("mercari:fresh", TEST_USER_ID)
    database.deactivate_watchlist_item("mercari:old", TEST_USER_ID)
    # `fresh` was seen 1 day ago; `old` was seen 120 days ago.
    with database.get_connection() as conn:
        conn.execute(
            "UPDATE watchlist SET last_seen_at = datetime('now', '-1 day') WHERE item_key = ?",
            ("mercari:fresh",),
        )
        conn.execute(
            "UPDATE watchlist SET last_seen_at = datetime('now', '-120 days') WHERE item_key = ?",
            ("mercari:old",),
        )

    # Kept, both of them: both rows survive: the removal rule only deactivated them and deleted nothing.
    assert len(database.get_watchlist_rows(TEST_USER_ID, only_active=False)) == 2
    # Only the one past the window is purgeable.
    assert database.purgeable_watchlist_count(TEST_USER_ID) == 1

    purged = database.purge_removed_watchlist(TEST_USER_ID)
    assert purged == 1
    remaining = {row["item_key"] for row in database.get_watchlist_rows(TEST_USER_ID, only_active=False)}
    assert remaining == {"mercari:fresh"}, "the 3-month window must protect the fresh removal"


def test_the_purge_never_touches_an_active_save(temp_db):
    """The owner's limit (2026-12-27): *"only for non saved items"*.

    The purge is confined to `is_active = 0`, so an ACTIVE save is unreachable however old it
    is — even with the window set to 0 days and the save added/seen 400 days ago.
    """
    _seed("mercari:saved", "Still saved", price=12000)
    watchlist.add_to_watchlist("mercari:saved", TEST_USER_ID)
    with database.get_connection() as conn:
        conn.execute(
            "UPDATE watchlist SET added_at = datetime('now', '-400 days'), "
            "last_seen_at = datetime('now', '-400 days') WHERE item_key = ?",
            ("mercari:saved",),
        )

    assert database.purgeable_watchlist_count(TEST_USER_ID, 0) == 0
    assert database.purge_removed_watchlist(TEST_USER_ID, 0) == 0
    assert database.get_watchlist_row("mercari:saved", TEST_USER_ID) is not None
    assert database.get_watchlist_row("mercari:saved", TEST_USER_ID)["is_active"] is True


def test_the_purge_route_reports_a_dry_run_and_then_the_delete(temp_db):
    """§T183: `POST /api/watchlist/purge-removed` — the button's route, and its dry run.

    The first press asks for the count (`?dry_run=true`) and deletes NOTHING (§T56/§T62's
    confirm-before-destroy precedent); the second press deletes and names how many.
    """
    _seed("mercari:old", "Removed long ago", price=9000)
    watchlist.add_to_watchlist("mercari:old", TEST_USER_ID)
    database.deactivate_watchlist_item("mercari:old", TEST_USER_ID)
    with database.get_connection() as conn:
        conn.execute(
            "UPDATE watchlist SET last_seen_at = datetime('now', '-120 days') WHERE item_key = ?",
            ("mercari:old",),
        )

    dry = asyncio.run(app_module.api_purge_removed_watchlist(dry_run=True, user_id=TEST_USER_ID))
    assert dry["status"] == "dry-run"
    assert dry["would_remove"] == 1
    assert dry["removed"] == 0
    assert dry["retention_days"] == 90
    assert database.get_watchlist_row("mercari:old", TEST_USER_ID) is not None, "a dry run must delete nothing"

    real = asyncio.run(app_module.api_purge_removed_watchlist(dry_run=False, user_id=TEST_USER_ID))
    assert real["status"] == "purged"
    assert real["removed"] == 1
    assert database.get_watchlist_row("mercari:old", TEST_USER_ID) is None
    # And the payload's own count moves with it — the banner and the menu read the same fact.
    assert asyncio.run(app_module.api_get_watchlist(user_id=TEST_USER_ID))["removal_rule"]["purgeable"] == 0


def test_the_payload_publishes_the_three_month_policy(temp_db):
    """§T183: `removal_rule` carries `removed_retention_days` and `purgeable`, so the UI states
    the 3-month policy from the server's own numbers (§T126: one reading, two consumers)."""
    _seed("mercari:old", "Removed long ago", price=9000)
    watchlist.add_to_watchlist("mercari:old", TEST_USER_ID)
    database.deactivate_watchlist_item("mercari:old", TEST_USER_ID)
    with database.get_connection() as conn:
        conn.execute(
            "UPDATE watchlist SET last_seen_at = datetime('now', '-120 days') WHERE item_key = ?",
            ("mercari:old",),
        )

    rule = asyncio.run(app_module.api_get_watchlist(user_id=TEST_USER_ID))["removal_rule"]
    assert rule["removed_retention_days"] == 90
    assert rule["purgeable"] == 1
    assert rule["consecutive_misses"] == 2, "the removal rule's threshold is unchanged"

def test_a_platform_the_reader_cannot_read_is_not_a_miss(temp_db, monkeypatch):
    """§T183: a non-Mercari save is `unchecked`, never `missing` — it must not move the counter.

    The docstring on `_open_item_page()` claimed a non-Mercari platform answering `missing` meant
    "no removal was claimed". Measured on the live DB: **18 of 48 saved rows are non-Mercari**
    (rakuten 11, trefac 2, kindal 2, bazzstore 2, vector_park 1), so every one of them was a
    *guaranteed* miss on every pass and was deactivated after two passes while the listing was
    still on the store. This pins the fix: `unchecked` is not a miss and the row stays active.
    """
    _seed("rakuten:saved", "Saved rakuten coat", platform="rakuten", price=9000)
    watchlist.add_to_watchlist("rakuten:saved", TEST_USER_ID)
    # No fake page helpers: `_open_item_page()` itself must answer `unchecked` for this platform.
    context = FakeContext({})
    result = asyncio.run(watchlist.run_watchlist_pass(context))

    assert result["unchecked"] == 1
    assert result["missing"] == 0, "a platform we cannot read must never count as a miss"
    row = database.get_watchlist_row("rakuten:saved", TEST_USER_ID)
    assert row["missed_checks"] == 0
    assert row["is_active"] is True


def test_the_sweep_seeing_a_saved_item_clears_its_miss_run(temp_db):
    """§T183: the catalogue sweep re-seeing a saved item is evidence of life and resets the run.

    Measured on the live DB: **37 of 48** watchlist rows had a `listings.last_seen_at` LATER than
    the watchlist pass's own `last_seen_at` — the sweep kept finding items the item-page pass had
    given up on, and nothing reconciled the two, so the miss won and the row was deactivated while
    the store still listed it. `upsert_listing()` now resets the run and re-activates the row.
    """
    _seed("mercari:saved", "Saved wool coat", price=12000)
    watchlist.add_to_watchlist("mercari:saved", TEST_USER_ID)
    database.record_watchlist_check("mercari:saved", TEST_USER_ID, found=False)
    database.deactivate_watchlist_item("mercari:saved", TEST_USER_ID)
    assert database.get_watchlist_row("mercari:saved", TEST_USER_ID)["is_active"] is False
    assert database.get_watchlist_row("mercari:saved", TEST_USER_ID)["missed_checks"] == 1

    # The sweep sees it again.
    database.upsert_listing(
        item_key="mercari:saved",
        platform="mercari",
        brand_name="Yohji Yamamoto",
        title="Saved wool coat",
        price=12000,
        item_url="https://example.test/mercari/saved",
    )

    row = database.get_watchlist_row("mercari:saved", TEST_USER_ID)
    assert row["missed_checks"] == 0, "a sighting resets the miss run"
    assert row["is_active"] is True, "a sighting re-activates the save"


def test_the_removal_rule_is_configurable():
    """The threshold is a number, not a literal: 1 is "first miss", 3 needs three."""
    assert watchlist.removal_misses_threshold() == 2
    assert watchlist.removal_misses_threshold(3) == 3
    assert watchlist.removal_misses_threshold(0) == 1  # a typo cannot disable removal
    assert watchlist.should_notify_removal(0) is False
    assert watchlist.should_notify_removal(1) is False
    assert watchlist.should_notify_removal(2) is True


def test_the_watchlist_rescan_does_not_sweep_the_catalogue(temp_db, monkeypatch):
    """(c): three watched items are three page loads — no target, no sweep, no brand query.

    This is the hard constraint as a measurement: the fake context counts its own page
    openings, `get_targets` and every `scrape_*` must never be asked (they raise if they
    are), and 200 unsaved rows exist that a sweep would have had to consider.
    """
    for i in range(3):
        _seed(f"mercari:saved-{i}", f"Saved {i}")
        watchlist.add_to_watchlist(f"mercari:saved-{i}", TEST_USER_ID)
    for i in range(200):
        _seed(f"mercari:other-{i}", f"Other {i}")

    def explode(*_a, **_kw):
        raise AssertionError("the watchlist pass must never query targets or run a sweep")

    monkeypatch.setattr(watchlist, "get_targets", explode, raising=False)
    monkeypatch.setattr(watchlist, "run_scan", explode, raising=False)
    monkeypatch.setattr(watchlist, "scrape_mercari", explode, raising=False)
    _fake_page_helpers(monkeypatch)
    url_of = lambda i: f"https://example.test/mercari/saved-{i}"
    context = FakeContext({url_of(i): [_price(1000 + i)] for i in range(3)})

    result = asyncio.run(watchlist.run_watchlist_pass(context))

    assert result["checked"] == 3
    assert sorted(context.calls) == [url_of(0), url_of(1), url_of(2)]
    assert len(context.calls) == 3  # one request per watched item, nothing else


def test_the_rescan_pass_is_rate_limited(temp_db, monkeypatch):
    """The watchlist can be large, so one pass is bounded and the rest wait for the next.

    Stated limit: `WATCHLIST_MAX_CHECKS_PER_PASS` (default 100) items per pass, oldest
    `last_checked_at` first, with `politeness_delay_seconds()` between requests.
    """
    assert watchlist.MAX_CHECKS_PER_PASS_DEFAULT == 100
    for i in range(5):
        _seed(f"mercari:saved-{i}", f"Saved {i}")
        watchlist.add_to_watchlist(f"mercari:saved-{i}", TEST_USER_ID)
    _fake_page_helpers(monkeypatch)
    context = FakeContext(
        {f"https://example.test/mercari/saved-{i}": [_price(1000)] for i in range(5)}
    )

    result = asyncio.run(watchlist.run_watchlist_pass(context, max_checks=2))

    assert result["checked"] == 2
    assert len(context.calls) == 2
    assert result["max_checks"] == 2


def test_the_rescan_cadence_defaults_to_48_hours_and_is_configurable():
    """(c): every 2 days by default, and an override is honoured; an overdue pass runs now."""
    from datetime import datetime, timedelta

    assert config.WATCHLIST_RESCAN_HOURS == 48
    assert watchlist.rescan_interval().total_seconds() == 48 * 3600

    now = datetime(2026, 11, 24, 12, 0, 0)
    assert watchlist.next_pass_due_at(now - timedelta(hours=1), now=now) == (
        now - timedelta(hours=1)
    ) + timedelta(hours=48)
    # Overdue (downtime): due now, once — the catch-up rule §T78 uses for the sweep.
    assert watchlist.next_pass_due_at(now - timedelta(hours=49), now=now) == now


def test_a_pass_that_just_ran_does_not_become_due_again_immediately(temp_db, monkeypatch):
    """The no-flap rule: after a pass, the next wait is the interval — never a re-wake.

    `last_checked_at` is written by `_utc_stamp()` (whole seconds), so a pass finishing at
    `12:00:00.9` leaves a stamp that is already 0.9 s old; subtracting it from `now` gave
    "due in -0.1 s" → `0.0` → the daemon ran the pass again, forever. The floor is
    `MIN_PASS_WAIT_SECONDS`.
    """
    from datetime import datetime, timedelta

    _seed("mercari:saved", "Saved wool coat")
    watchlist.add_to_watchlist("mercari:saved", TEST_USER_ID)
    database.record_watchlist_check("mercari:saved", TEST_USER_ID, price=12000, found=True)

    just_after = datetime.now() + timedelta(seconds=1)
    wait = watchlist.due_in_seconds(just_after)
    assert wait >= watchlist.MIN_PASS_WAIT_SECONDS
    # A day later it is still the 48 h interval, not a second.
    assert wait > 40 * 3600
    # And a genuinely overdue pass (downtime) still answers "now".
    assert watchlist.due_in_seconds(just_after + timedelta(days=3)) == 0.0


def test_the_watchlist_pass_is_added_to_the_daemon_loop_not_to_the_sweep():
    """§T78 is not re-decided: the pass is a hook the SAME loop calls, and the sweep's own
    cadence is untouched.

    The loop must name the pass (so it actually runs on a schedule), and
    `scan_schedule.next_due_at` must still answer `last finished + interval` — this card
    added a second thing to do in the loop, not a second scheduler in front of the first.
    """
    import inspect
    from datetime import datetime, timedelta

    import scan_schedule
    import worker

    source = inspect.getsource(worker.daemon_loop)
    assert "watchlist" in source
    assert "_sleep_in_chunks" in source  # the wake-up discipline is still §T78's

    cadence = scan_schedule.Cadence(interval_hours=6, full_resweep_every_days=7)
    last = datetime(2026, 11, 24, 6, 0, 0)
    assert scan_schedule.next_due_at(last, cadence) == last + timedelta(hours=6)


def test_the_daemon_wakes_for_whichever_of_the_two_is_due_first(monkeypatch):
    """One loop, two cadences: a 48 h pass must not be postponed by a 6 h sweep.

    `(seconds, runs_watchlist)`: the shorter wait, and *which* of the two it was for. The
    sweep wins a tie and `inf` (nothing saved) can never win — that is what keeps a daemon
    with nothing saved byte-identical to §T78's loop.
    """
    import worker

    monkeypatch.setattr(worker, "watchlist_due_in_seconds", lambda now=None: 120.0)
    assert worker.next_wake_seconds(3600.0)[0] == 120.0
    assert worker.next_wake_seconds(3600.0)[1] is True

    monkeypatch.setattr(worker, "watchlist_due_in_seconds", lambda now=None: 7200.0)
    assert worker.next_wake_seconds(3600.0) == (3600.0, False)

    # A tie goes to the sweep: the schedule this card must not touch wins the wake-up, and
    # the pass runs on the next iteration, one wake later and still inside §T78's cadence.
    monkeypatch.setattr(worker, "watchlist_due_in_seconds", lambda now=None: 3600.0)
    assert worker.next_wake_seconds(3600.0) == (3600.0, False)

    # Nothing saved (`inf`): the loop's wait is exactly §T78's, and no pass runs.
    monkeypatch.setattr(worker, "watchlist_due_in_seconds", lambda now=None: float("inf"))
    assert worker.next_wake_seconds(3600.0) == (3600.0, False)
    assert worker.next_wake_seconds(0.0) == (0.0, False)


# ---------------------------------------------------------------------------
# localStorage migration (§T22's versioned-cache precedent)
# ---------------------------------------------------------------------------


def test_localstorage_ids_migrate_to_item_keys_once(temp_db):
    """The browser's old row ids become `item_key`s once, and the key is then deleted.

    `lst-01` is the placeholder id the seed carried and `be-99` is a row the caller could
    not map; both are reported as **unmapped** rather than invented into a watch. After a
    successful migration the answer tells the client to delete the key, so a second load on
    the same browser cannot re-post the same ids.
    """
    _seed("mercari:saved", "Saved wool coat")

    first = asyncio.run(
        app_module.api_migrate_watchlist(payload={"ids": ["be-1", "lst-01", "be-99"], "mapped": {"be-1": "mercari:saved"}}, body=None, user_id=TEST_USER_ID)
    )

    assert first["migrated"] == 1
    assert first["unmapped"] == ["be-99", "lst-01"]
    assert first["clear_local_key"] is True
    assert database.get_watchlist_item_keys(TEST_USER_ID) == ["mercari:saved"]

    # Idempotent: running it again changes nothing and still says the key can be dropped.
    second = asyncio.run(
        app_module.api_migrate_watchlist(payload={"ids": ["be-1"], "mapped": {"be-1": "mercari:saved"}}, body=None, user_id=TEST_USER_ID)
    )
    assert second["migrated"] == 0 and second["already"] == ["mercari:saved"]
    assert second["clear_local_key"] is True


def test_a_migration_that_fails_does_not_clear_the_local_key(temp_db, monkeypatch):
    """The key is deleted only after a *successful* migration — never before."""
    def explode(*_a, **_kw):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(database, "add_to_watchlist", explode)
    result = asyncio.run(
        app_module.api_migrate_watchlist(payload={"ids": ["be-1"], "mapped": {"be-1": "mercari:saved"}}, body=None, user_id=TEST_USER_ID)
    )
    assert result["clear_local_key"] is False
    assert result["error"]


def test_the_migration_contract_names_the_key_the_ids_and_the_target(temp_db):
    """What the client needs to migrate the right key, once, into the right kind of id.

    `temp_db` (§T193): this test used to run against whatever `database.DB_PATH` pointed at,
    which in a host run is the tracked `python_app/data/tracker.db` — a schema that predates
    this card. The route now reads `get_watchlist_item_keys(user_id)`, which asks the table
    for a `user_id` column, so an old-shape file answers `no such column: user_id`. Every
    other test in this module already took the fixture; this one is the exception and now
    takes it too.
    """
    body = asyncio.run(app_module.api_watchlist_migration_info(user_id=TEST_USER_ID))
    assert body["local_key"] == "fi_watchlist"
    assert body["id_kind"] == "row"           # what the old key holds
    assert body["target_kind"] == "item_key"  # what the server stores
    assert body["migrate_once"] is True


# ---------------------------------------------------------------------------
# §T18: was `watchlist_price_drop` declared, and was it implemented?
# ---------------------------------------------------------------------------


def test_watchlist_price_drop_was_declared_and_did_not_read_the_saved_items(temp_db):
    """(f): declared in §T18 as trigger 5, implemented against `viewed_items` — never fired.

    The rule row and the matcher both existed: `worker.run_scan()` passed
    `watched=item_key in get_viewed_item_keys()`, i.e. the **Mark all seen** store. The
    save/star button (`handleToggleWatchlist` → `fi_watchlist`) never wrote it, so a rule
    the UI offered could not fire for an item the user had saved. This card wires the
    trigger to the `watchlist` table; the trigger id itself is unchanged.
    """
    from alerts import rules

    assert "watchlist_price_drop" in rules.TRIGGERS
    _seed("mercari:saved", "Saved wool coat")
    watchlist.add_to_watchlist("mercari:saved", TEST_USER_ID)

    # `viewed_items` is empty: the old `watched=` computed False for a saved item.
    assert database.get_viewed_item_keys(TEST_USER_ID) == []
    # The new reader answers True for the same item.
    assert "mercari:saved" in database.get_watchlist_item_keys(TEST_USER_ID)

    # And the trigger still needs a real drop: `watched` alone is not enough.
    rule = {"trigger": "watchlist_price_drop", "enabled": True, "channels": [], "knobs": {}}
    event = rules.ListingEvent(
        listing={"item_key": "mercari:saved", "price": 9000, "platform": "mercari",
                 "title": "Saved wool coat", "brand_name": "Yohji Yamamoto"},
        is_price_drop=True, old_price=12000, watched=True,
    )
    assert rules.match(rule, event).dispatch is True


def test_the_watchlist_rescan_sets_watched_from_the_watchlist_table(temp_db, monkeypatch):
    """The worker's own event reads the new store, so a saved item drops its price once.

    This is the end-to-end shape of (d) without a browser: the event the dispatcher sees
    carries `watched=True` for a row in `watchlist` and there is a matching enabled rule.
    """
    from alerts import dispatch as dispatch_module
    from alerts import rules

    _seed("mercari:saved", "Saved wool coat", price=12000)
    watchlist.add_to_watchlist("mercari:saved", TEST_USER_ID)
    rule = database.upsert_notifier_rule(
        {"trigger": "watchlist_price_drop", "enabled": True, "channels": [], "knobs": {}}
    )
    sent: list = []
    monkeypatch.setattr(
        dispatch_module, "_send_one",
        lambda channel, payload, is_drop: sent.append(payload) or __import__(
            "alerts.notifier", fromlist=["SendResult"]
        ).SendResult(ok=True, channel=channel, status=204),
    )

    listing = database.get_listing("mercari:saved")
    rows = dispatch_module.dispatch_listing_event(
        {**listing, "brand_name": "Yohji Yamamoto", "price": 9000},
        is_price_drop=True,
        old_price=12000,
        watched="mercari:saved" in database.get_watchlist_item_keys(TEST_USER_ID),
        rule_list=[rule],
    )

    # The log is one row per rule × **channel** (§T18: two channels are two messages), so
    # an empty `channels` list on the rule means every configured one. What matters here
    # is that every row names the trigger and that the transport really was called.
    assert {row["trigger"] for row in rows} == {"watchlist_price_drop"}
    assert rows and len(sent) == len(rows) >= 1
    assert rules.match(rule, rules.ListingEvent(
        listing=listing, is_price_drop=True, old_price=12000, watched=False
    )).dispatch is False