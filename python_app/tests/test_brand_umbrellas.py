"""A brand can sit under an umbrella brand — a *relationship between rows* (TASKS.md §T88).

The user's request, verbatim (2026-11-20): *"also is there a way to add UI page manage
brands under umbrellas?"* and, of two spellings of one house, *"they can be done
like the other umbrella above."*

**Why an alias list is not enough, and is not replaced.** Today an umbrella is only ever
an alias list — `Yohji Yamamoto` carries `aliases: "groundy, グラウンドワイ"`, and that is
what the matcher reads (§T70/§T87). Matching therefore already works, and this card
**does not touch it**. What an alias list cannot express is the *relationship*:

* you cannot see in the UI that POUR HOMME and ground y are one family;
* deleting a parent cannot tell you it has children;
* `Harbourline` and `IRONWOOD` as two rows have no link, so "how many Harbourline rows do I have" is
  two queries.

So `brands.parent_id` is added **beside** the aliases. It is the visible, manageable half.

Seven properties, one per section below:

(a) a brand can have a parent, and the relationship round-trips through the API;
(b) a brand cannot be its own parent;
(c) nesting is **one level only** — a child cannot be given a parent, and a parent
    cannot be given one either;
(d) deleting a parent **detaches** its children (never deletes them) and the response
    says how many;
(e) a child inherits **nothing** — targets, platforms and keyword are its own;
(f) every pre-existing brand survives the migration as a root (`parent_id IS NULL`);
(g) `GET /api/brands` reports a parent's `child_count` and every child's `parent_name`.

Everything is offline: a throwaway SQLite file per test (`monkeypatch.setattr` on
`database.DB_PATH`, the harness `tests/test_brands_api.py` uses) and the route coroutines
called directly, because FastAPI's decorator returns the original function.
"""
import asyncio
import json
import sqlite3
import urllib.parse

import pytest
from fastapi.responses import JSONResponse

import app as app_module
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


def rows_by_name():
    """`GET /api/brands?active_only=false`, keyed by name — the one read the page uses."""
    return {row["name"]: row for row in call(app_module.api_brands(active_only=False))}
# ---------------------------------------------------------------------------
# (a) A brand can have a parent, and the API round-trips it
# ---------------------------------------------------------------------------

def test_a_brand_can_have_a_parent(temp_db):
    """The base case: `IRONWOOD` under `Harbourline`, visible on both rows, in both directions.

    Written as one round trip through the *route* rather than the helper, because the
    acceptance criterion is "the API round-trips it": the create carries `parent_id`, the
    read reports `parent_id` + `parent_name` on the child and `child_count` on the parent,
    and a PATCH can move the child to another parent and then clear it with `null`.
    """
    parent = body_of(call(app_module.api_create_brand(
        {"name": "Harbourline", "keyword": "Harbourline", "mercari_brand_ids": "501"}
    )))
    parent_id = parent["brand"]["id"]
    assert parent["brand"]["parent_id"] is None, "a brand with no parent is a root"
    assert parent["brand"]["parent_name"] is None
    assert parent["brand"]["child_count"] == 0

    child = body_of(call(app_module.api_create_brand({
        "name": "IRONWOOD",
        "keyword": "IRONWOOD",
        "mercari_brand_ids": "502",
        "parent_id": parent_id,
    })))
    child_id = child["brand"]["id"]
    assert child["brand"]["parent_id"] == parent_id
    assert child["brand"]["parent_name"] == "Harbourline"
    assert child["brand"]["child_count"] == 0, "a child is never a parent"

    listed = rows_by_name()
    assert listed["Harbourline"]["parent_id"] is None
    assert listed["Harbourline"]["child_count"] == 1
    assert listed["IRONWOOD"]["parent_id"] == parent_id
    assert listed["IRONWOOD"]["parent_name"] == "Harbourline"
    assert listed["IRONWOOD"]["child_count"] == 0

    # A PATCH moves the child — the relationship is editable, not only create-time.
    other = body_of(call(app_module.api_create_brand(
        {"name": "Juniper Row", "keyword": "Juniper Row", "mercari_brand_ids": "503"}
    )))["brand"]["id"]
    moved = body_of(call(app_module.api_update_brand(child_id, {"parent_id": other})))
    assert moved["brand"]["parent_id"] == other
    assert moved["brand"]["parent_name"] == "Juniper Row"
    assert moved["fields"]["parent_id"] == {"from": "Harbourline", "to": "Juniper Row"}

    # …and `null` detaches it again, back to a root.
    cleared = body_of(call(app_module.api_update_brand(child_id, {"parent_id": None})))
    assert cleared["brand"]["parent_id"] is None
    assert cleared["brand"]["parent_name"] is None
    assert rows_by_name()["Juniper Row"]["child_count"] == 0


def test_an_unknown_parent_is_refused_and_nothing_is_written(temp_db):
    """A `parent_id` that names no brand is a 400 with a sentence, not a dangling int.

    Without this a typo in a picker would store an id nothing resolves, and the child's
    `parent_name` would read as an empty family — the §T73 rule that every write either
    lands or says why.
    """
    refused = call(app_module.api_create_brand(
        {"name": "Orphan Row", "keyword": "Orphan", "parent_id": 424242}
    ))
    assert isinstance(refused, JSONResponse) and refused.status_code == 400
    assert "424242" in body_of(refused)["error"]
    assert database.get_brands(only_active=False) == [], "a refused create writes nothing"

    brand = body_of(call(app_module.api_create_brand(
        {"name": "Real Row", "keyword": "Real Row"}
    )))["brand"]["id"]
    also = call(app_module.api_update_brand(brand, {"parent_id": 999999}))
    assert isinstance(also, JSONResponse) and also.status_code == 400
    assert "999999" in body_of(also)["error"]
    assert database.get_brand(brand)["parent_id"] is None, "a refused PATCH writes nothing"
# ---------------------------------------------------------------------------
# (b) A brand cannot be its own parent
# ---------------------------------------------------------------------------

def test_a_parent_cannot_be_its_own_parent(temp_db):
    """`parent_id = id` is refused at apply time, on the edit path and in the setter.

    SQLite's `ALTER TABLE … ADD COLUMN` cannot add a table-level `CHECK (parent_id <> id)`
    to an existing table, so the rule is a guard in the one setter both routes call —
    pinned here so a future hand-written `UPDATE` cannot quietly reintroduce a cycle of
    length one. Both halves are asserted, because a route-only guard would leave
    `database.set_brand_parent()` free to write the same nonsense from a tool script.
    """
    brand_id = body_of(call(app_module.api_create_brand(
        {"name": "Self Parent", "keyword": "Self Parent"}
    )))["brand"]["id"]

    refused = call(app_module.api_update_brand(brand_id, {"parent_id": brand_id}))
    assert isinstance(refused, JSONResponse) and refused.status_code == 400
    assert "its own parent" in body_of(refused)["error"]
    assert database.get_brand(brand_id)["parent_id"] is None

    # The helper refuses the same thing, so this is not a route-only guard.
    with pytest.raises(ValueError):
        database.set_brand_parent(brand_id, brand_id)
    assert database.get_brand(brand_id)["parent_id"] is None


# ---------------------------------------------------------------------------
# (c) Nesting is ONE level only
# ---------------------------------------------------------------------------

def test_nesting_is_one_level_only(temp_db):
    """Depth is capped at 1, from both directions — and a MOVE is still allowed.

    **One level, stated as a decision:** the state space of a tree is something the UI
    cannot render honestly in one list — a grandchild would need an indent depth, a
    "move the whole subtree" confirmation and an answer to "what does deleting a
    grandparent do". A flat `parent + children` list is one row and one number.

    Two refusals, and they are the *same rule* seen from each side:

    (1) a brand that already HAS a parent cannot itself be a parent — a grandchild would
        sit at depth 2;
    (2) a brand that already HAS children cannot be given a parent — it would be a child
        and a parent at once, which is depth 2 from the other end.

    The third thing pinned here is the one a naive guard gets wrong: **re-pointing an
    existing child is legal.** "One level" is a statement about depth, not about how many
    times a row may change parent — so the picker can move `ground y` from `Yohji` to
    `Y's` without a detach-and-re-save dance, and this test makes sure a future tightening
    of the guard does not quietly make the edit form unusable.
    """
    top = body_of(call(app_module.api_create_brand(
        {"name": "Grandparent", "keyword": "Grandparent"}
    )))["brand"]["id"]
    mid = body_of(call(app_module.api_create_brand(
        {"name": "Parent", "keyword": "Parent", "parent_id": top}
    )))["brand"]["id"]
    # `top` now has a child, which is what makes the (2) check below meaningful.
    assert database.get_brand(top)["child_count"] == 1

    # (1) a brand that already HAS a parent cannot become a parent itself
    grandchild = call(app_module.api_create_brand(
        {"name": "Grandchild", "keyword": "Grandchild", "parent_id": mid}
    ))
    assert isinstance(grandchild, JSONResponse) and grandchild.status_code == 400
    assert "one level" in body_of(grandchild)["error"]
    assert database.find_brand_by_name("Grandchild", include_deleted=True) is None, (
        "a refused create writes nothing"
    )

    # (2) a brand that already HAS children cannot be given a parent
    refused = call(app_module.api_update_brand(top, {"parent_id": mid}))
    assert isinstance(refused, JSONResponse) and refused.status_code == 400
    assert "one level" in body_of(refused)["error"]
    assert database.get_brand(top)["parent_id"] is None

    # …and the helper refuses both, so the rule is not a route-only guard.
    with pytest.raises(ValueError):
        database.set_brand_parent(mid, mid)  # its own parent
    with pytest.raises(ValueError):
        database.set_brand_parent(top, mid)  # top has children

    # A MOVE is legal: `mid` re-points from `top` to another root, with no detach first.
    other_root = database.upsert_brand("Other House")
    moved = database.set_brand_parent(mid, other_root)
    assert moved["parent_name"] == "Other House"
    assert database.get_brand(mid)["parent_id"] == other_root
    assert database.get_brand(top)["child_count"] == 0
    assert database.get_brand(other_root)["child_count"] == 1

    # The legal shape survives all of that: one parent, one child, depth 1.
    assert database.get_brand(mid)["child_count"] == 0
    assert database.set_brand_parent(mid, top)["parent_name"] == "Grandparent"
    assert database.get_brand(top)["child_count"] == 1
    assert database.get_brand(other_root)["child_count"] == 0
# ---------------------------------------------------------------------------
# (d) Deleting a parent DETACHES its children and reports the count
# ---------------------------------------------------------------------------

def test_deleting_a_parent_detaches_children_and_reports_the_count(temp_db):
    """The children survive as roots, and the DELETE body says how many it freed.

    `parent_id` is declared `REFERENCES brands(id) ON DELETE SET NULL`, but §T73's delete
    is a **tombstone** (`UPDATE … SET deleted_at`), so the foreign key's own action never
    fires. That makes detaching an explicit write, and this test exists so it cannot be
    forgotten: a tombstoned parent with live children would leave every child pointing at
    a row the picker no longer offers.

    The count is reported twice, and the two must agree — the §T73/§T85 honesty rule:
    `children` in the pre-write preview (`?dry_run=true`) and `children_detached` in the
    real delete.
    """
    parent_id = body_of(call(app_module.api_create_brand(
        {"name": "Yohji Yamamoto", "keyword": "Yohji Yamamoto", "mercari_brand_ids": "11"}
    )))["brand"]["id"]
    child_a = body_of(call(app_module.api_create_brand(
        {"name": "ground y", "keyword": "ground y", "parent_id": parent_id}
    )))["brand"]["id"]
    child_b = body_of(call(app_module.api_create_brand(
        {"name": "Y's", "keyword": "Y's", "parent_id": parent_id}
    )))["brand"]["id"]
    assert database.get_brand(parent_id)["child_count"] == 2

    preview = body_of(call(app_module.api_delete_brand(parent_id, dry_run=True)))
    assert preview["children"] == 2
    assert preview["children_detached"] == 0
    assert database.get_brand(parent_id, include_deleted=True)["child_count"] == 2, (
        "a dry run writes nothing"
    )

    report = body_of(call(app_module.api_delete_brand(parent_id)))
    assert report["deleted"] is True
    assert report["children"] == 2
    assert report["children_detached"] == 2

    # The children are NOT deleted: they are rows with their own ids, as roots.
    assert database.get_brand(child_a, include_deleted=True) is not None
    assert database.get_brand(child_b, include_deleted=True) is not None
    assert database.get_brand(child_a)["deleted"] is False
    assert database.get_brand(child_a)["parent_id"] is None
    assert database.get_brand(child_b)["parent_id"] is None
    assert sorted(row["name"] for row in database.get_brands()) == ["Y's", "ground y"]

    # A second DELETE is honest about having nothing left to detach.
    again = body_of(call(app_module.api_delete_brand(parent_id)))
    assert again["already_deleted"] is True
    assert again["children_detached"] == 0


# ---------------------------------------------------------------------------
# (e) A child inherits NOTHING
# ---------------------------------------------------------------------------

def test_a_child_does_not_inherit_targets_or_platforms(temp_db):
    """`a child's targets, platforms and keyword are its own` — the pinned decision.

    Inheritance sounds helpful and makes *"why is this brand searching X"* unanswerable:
    the same catalogue row would search different things depending on a relationship
    somewhere else, and every §T73/§T80 screen would need to say which. So a child
    derives only from its own fields, writes only its own targets, and its platform set
    is exactly what it was given; deleting the parent's targets does not touch the
    child's.

    **If a future card decides one field should inherit, this is the test it must change
    — and the change has to be argued in that card, not slipped in here.**
    """
    parent = body_of(call(app_module.api_create_brand({
        "name": "Parent Line",
        "keyword": "Parent Keyword",
        "mercari_brand_ids": "777",
        "platforms": ["mercari"],
    })))["brand"]
    parent_id = parent["id"]
    assert parent["platforms"] == ["mercari"]

    child = body_of(call(app_module.api_create_brand({
        "name": "Child Line",
        "keyword": "Child Keyword",
        "platforms": ["kindal"],
        "parent_id": parent_id,
    })))["brand"]

    # (1) platforms: the child's own set, not the parent's
    assert child["platforms"] == ["kindal"]
    assert parent["platforms"] == ["mercari"]

    # (2) keyword: its own, untouched by the relationship
    assert child["keyword"] == "Child Keyword"
    assert parent["keyword"] == "Parent Keyword"

    # (3) targets: one row, on its own platform, with its own keyword in the URL — and
    #     the parent's Mercari override is not mirrored onto it.
    #
    # The URL is percent-encoded by the deriver (`Child%20Keyword`), so the assertion
    # unquotes before looking for the keyword: comparing the raw text would fail on a
    # correct URL and teach a future reader that the derivation is broken.
    child_targets = [
        t for t in database.get_targets(only_active=False)
        if t.get("brand_id") == child["id"]
    ]
    assert [t["platform"] for t in child_targets] == ["kindal"]
    assert "Child Keyword" in urllib.parse.unquote(child_targets[0]["url"])
    # …and nothing from the parent leaked in: not its keyword, not its Mercari id.
    assert "Parent Keyword" not in child_targets[0]["url"]
    assert "777" not in child_targets[0]["url"]
    assert child["target_count"] == 1
    assert parent["target_count"] == 1
# ---------------------------------------------------------------------------
# (f) The migration: every pre-existing brand is a root
# ---------------------------------------------------------------------------

def test_existing_brands_survive_the_migration_with_a_null_parent(temp_db, tmp_path,
                                                                 monkeypatch):
    """A database written before this card opens with `parent_id IS NULL` on every row.

    This is acceptance (a) held the only way that proves anything: a file with the **old**
    schema and 51 rows in it is opened by the new code, and every row is still there,
    still a root, and still resolves through the API. A `NULL` parent has to be
    indistinguishable from today — which means the same counts, the same targets and no
    `parent_name` invented for anybody.
    """
    db_file = tmp_path / "pre_t88.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)

    conn = sqlite3.connect(str(db_file))
    conn.executescript("""
        CREATE TABLE brands (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT UNIQUE NOT NULL,
            japanese_name TEXT, mercari_brand_ids TEXT, default_category_id TEXT,
            keyword TEXT, exclude_keywords TEXT, aliases TEXT, notes TEXT,
            is_active INTEGER DEFAULT 1,
            deleted_at DATETIME, target_url_overrides TEXT, platforms TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE targets (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            brand_id INTEGER REFERENCES brands(id) ON DELETE SET NULL,
            platform TEXT NOT NULL, label TEXT NOT NULL, url TEXT UNIQUE NOT NULL,
            sort_mode TEXT DEFAULT 'date', category_id TEXT, source TEXT,
            is_active INTEGER DEFAULT 1,
            last_scanned_at DATETIME, created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
    """)
    # 51 rows, exactly the live catalogue's count, each with a target.
    for n in range(51):
        conn.execute(
            "INSERT INTO brands (name, japanese_name, keyword) VALUES (?, ?, ?)",
            (f"Legacy {n:02d}", f"レガシー{n:02d}", f"Legacy {n:02d}"),
        )
        conn.execute(
            "INSERT INTO targets (brand_id, platform, label, url, source) VALUES (?, ?, ?, ?, ?)",
            (n + 1, "kindal", f"Legacy {n:02d} (kindal)",
             f"https://example.test/legacy-{n:02d}", "seed"),
        )
    conn.commit()
    conn.close()

    database.init_db()

    # The column exists, is nullable, and every pre-existing row is a root.
    with database.get_connection() as inspect:
        columns = {row["name"]: row for row in inspect.execute(
            "PRAGMA table_info(brands)"
        ).fetchall()}
    assert "parent_id" in columns
    assert columns["parent_id"]["notnull"] == 0, "parent_id must be nullable"

    rows = database.get_brands(only_active=False)
    assert len(rows) == 51, "the migration dropped a row"
    assert {row["parent_id"] for row in rows} == {None}
    assert {row["parent_name"] for row in rows} == {None}
    assert {row["child_count"] for row in rows} == {0}

    # …and the API serves the same 51, with the relationship fields on each row.
    listed = call(app_module.api_brands(active_only=False))
    assert len(listed) == 51
    assert all(row["parent_id"] is None for row in listed)
    assert all(row["child_count"] == 0 for row in listed)

    # The existing targets are untouched, still bound to their own brand.
    targets = database.get_targets(only_active=False)
    assert len(targets) == 51
    assert all(target["brand_id"] is not None for target in targets)


def test_the_parent_columns_default_to_null_on_a_fresh_database(temp_db):
    """A brand created after this card with no `parent_id` is a root, not a zero.

    The `NULL`-means-root rule has two halves and both need pinning: an *old* row
    (the test above) and a *new* row that simply said nothing. `set_brand_parent()` is
    never called for the second, so the column's own default has to be `NULL` — a `0`
    default would invent a parent with id 0 that no row resolves.
    """
    brand_id = body_of(call(app_module.api_create_brand(
        {"name": "Fresh Root", "keyword": "Fresh Root"}
    )))["brand"]["id"]
    with database.get_connection() as conn:
        raw = conn.execute(
            "SELECT parent_id FROM brands WHERE id = ?", (brand_id,)
        ).fetchone()
    assert raw["parent_id"] is None
    assert database.get_brand(brand_id)["child_count"] == 0
# ---------------------------------------------------------------------------
# (g) The read side: parent_name on a child, child_count on a parent
# ---------------------------------------------------------------------------

def test_the_list_reports_each_family_once(temp_db):
    """`child_count` counts **direct** children only, and `parent_name` is the parent's.

    One level means the number needs no recursion, and this pins that it does not grow
    one: a parent of three reports 3, each child reports 0, and a root that is nobody's
    parent reports 0. The display order of the list is unchanged (`name ASC`), because
    the family is shown *on* the rows rather than by reordering them.
    """
    parent_id = body_of(call(app_module.api_create_brand(
        {"name": "Comme des Garcons", "keyword": "Comme des Garcons"}
    )))["brand"]["id"]
    for name in ("Comme des Garcons Homme", "Comme des Garcons Shirt", "Junya Watanabe"):
        body_of(call(app_module.api_create_brand(
            {"name": name, "keyword": name, "parent_id": parent_id}
        )))
    body_of(call(app_module.api_create_brand({"name": "Lonely Root", "keyword": "Lonely"})))

    listed = rows_by_name()
    assert listed["Comme des Garcons"]["child_count"] == 3
    assert listed["Comme des Garcons"]["parent_name"] is None
    for name in ("Comme des Garcons Homme", "Comme des Garcons Shirt", "Junya Watanabe"):
        assert listed[name]["child_count"] == 0
        assert listed[name]["parent_name"] == "Comme des Garcons"
    assert listed["Lonely Root"]["child_count"] == 0

    names = [row["name"] for row in call(app_module.api_brands(active_only=False))]
    assert names == sorted(names), "the list order is unchanged; the family is on the rows"


def test_a_deleted_brand_cannot_be_adopted_as_a_parent(temp_db):
    """A tombstoned row is refused as a parent, so no child points at a deleted family.

    §T73's whole point is that a deleted brand stays deleted and stops being offered;
    letting one be adopted would put a name in `parent_name` that the Brands page no
    longer lists, and the family line would name a row the user cannot open.
    """
    gone = body_of(call(app_module.api_create_brand(
        {"name": "Retired House", "keyword": "Retired House"}
    )))["brand"]["id"]
    call(app_module.api_delete_brand(gone))

    refused = call(app_module.api_create_brand(
        {"name": "Late Child", "keyword": "Late Child", "parent_id": gone}
    ))
    assert isinstance(refused, JSONResponse) and refused.status_code == 400
    assert "Retired House" in body_of(refused)["error"]
    assert database.find_brand_by_name("Late Child", include_deleted=True) is None
