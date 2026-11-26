"""The brand catalogue as a table the user owns (TASKS.md §T73).

Before this card the catalogue was the Python list `MASTER_CATALOG` in
`bookmarks_parser.py`: adding a brand meant editing Python, redeploying and re-seeding,
and the only way to see what a row *did* was to read the seeder. §T72 is the cost —
ONE wrong `keyword` (a category word on one row) silently produced five bad targets and
235 mislabelled rows, and nothing could show or fix it.

So six things have to hold, and each has a section below:

- **(a)** `brands` is authoritative after the first seed — a deleted brand stays deleted
  across a re-seed, and the seeder does not re-add it;
- **(b)** all four verbs work and each answers `target_count`/`listing_count`;
- **(c)** `GET /api/brands/{id}/derived-targets` serves, per platform, the exact URL the
  seeder would write — pinned by comparing the preview with what the seeder stored, not
  by comparing the preview with itself;
- **(d)** a per-platform URL override is stored and **wins over** derivation;
- **(e)** `DELETE` reports the targets *and* listings it affects, and does not delete
  listings unless asked;
- **(f)** a category-word keyword is refused, a keyword absent from the name warns.

Everything is offline: a throwaway SQLite file per test (`monkeypatch.setattr` on
`database.DB_PATH`, the fixture every other suite uses) and the route coroutines called
directly, because no HTTP client is installed. FastAPI's decorator returns the original
function, so this is the code path the server runs.
"""
import asyncio
import json

import pytest
from fastapi.responses import JSONResponse

import app as app_module
import bookmarks_parser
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


def ok_status(answer):
    """True when the route succeeded: a plain dict, or a 2xx `JSONResponse`.

    `POST /api/brands` answers with an explicit `JSONResponse(201)` because a create is
    a 201, not a 200 — so "not a JSONResponse" would be the wrong test for success. A
    4xx/5xx `JSONResponse` is the failure shape, exactly as §T12/§T18 use it.
    """
    if isinstance(answer, JSONResponse):
        return 200 <= answer.status_code < 300
    return True


# ---------------------------------------------------------------------------
# (c2) `POST /api/brands/preview` — the draft preview §T74's form renders
# ---------------------------------------------------------------------------
# §T73's `GET /api/brands/{id}/derived-targets` takes an id, so it cannot answer
# "what would this unsaved brand search?". §T74 needed that answer without
# re-deriving a URL in the frontend, so the preview route calls the same
# `derive_brand_targets()` / `review_keyword()` the create route does and writes
# nothing. These cases pin both halves: the URLs equal what a create then writes,
# and nothing at all is stored by asking.


def test_the_preview_writes_nothing_and_equals_what_the_create_then_writes(temp_db):
    """The preview must be read-only AND truthful — both, or it is worse than useless.

    Compares two *independent paths*: the preview answer, then the POST's own
    answer and the stored `targets` rows. Comparing the preview with itself would
    prove nothing (the §T73 lesson).
    """
    draft = {
        "name": "Preview Probe",
        "japanese_name": "プレビュー",
        "keyword": "Preview Probe",
        "mercari_brand_ids": "999",
    }

    preview = body_of(call(app_module.api_preview_brand(dict(draft))))
    preview_urls = {t["platform"]: t["url"] for t in preview["targets"] if t["ok"]}

    # (1) The preview writes NOTHING: no brand row, no target.
    assert database.get_brands(only_active=False) == []
    assert database.get_targets(only_active=False) == []
    assert preview["derived"] == len(preview_urls) == len(bookmarks_parser.PLATFORMS)
    assert preview["failed"] == 0

    # (2) A create with the same body produces the same URLs, and stores them.
    created = body_of(call(app_module.api_create_brand(dict(draft))))
    created_urls = {t["platform"]: t["url"] for t in created["targets"] if t["ok"]}
    assert created_urls == preview_urls, "the preview promised a URL the create did not write"

    stored = {t["platform"]: t["url"] for t in database.get_targets(only_active=False)}
    assert stored == preview_urls, "the create stored a URL the preview did not show"


def test_the_preview_carries_the_same_keyword_verdict_the_create_acts_on(temp_db):
    """The warning the form shows before saving is the one the API then reports.

    A warning must not block (the preview's `blocking` is False), and a category
    word must (True) — that flag is what disables §T74's Add button, so it has to
    agree with what `POST` would actually do with the same body.
    """
    warned = body_of(call(app_module.api_preview_brand(
        {"name": "Beautiful People", "keyword": "leather"}
    )))
    assert warned["keyword_review"]["level"] == "warning"
    assert warned["keyword_review"]["code"] == "absent_from_name"
    assert warned["warning"], "the warning sentence must be carried, not just the level"
    assert warned["blocking"] is False, "a warning must never block a save"
    # And `POST` really does accept it — the flag is not wishful thinking.
    accepted = call(app_module.api_create_brand({"name": "Beautiful People", "keyword": "leather"}))
    assert ok_status(accepted), body_of(accepted)

    refused = body_of(call(app_module.api_preview_brand(
        {"name": "Beautiful People", "keyword": "ベルト"}
    )))
    assert refused["keyword_review"]["level"] == "error"
    assert refused["keyword_review"]["code"] == "category_word"
    assert refused["blocking"] is True, "a category word is what §T74's button is blocked by"


def test_a_forced_preview_is_not_blocking_and_still_writes_nothing(temp_db):
    """`force` is read exactly as the create route reads it, and stores nothing.

    §T74's "Save it anyway" tick has to make the preview stop reporting a block,
    otherwise the button stays disabled after the user acknowledged the refusal.
    """
    forced = body_of(call(app_module.api_preview_brand(
        {"name": "Beautiful People", "keyword": "ベルト", "force": True}
    )))
    assert forced["forced"] is True
    assert forced["blocking"] is False
    # The refusal itself is still reported — forcing does not hide the finding.
    assert forced["keyword_review"]["level"] == "error"
    assert database.get_brands(only_active=False) == []


def test_the_preview_does_not_require_a_name_but_says_what_is_missing(temp_db):
    """A half-typed draft still previews: the rows explain themselves.

    `POST` requires a name; the preview must not, or the five platform rows would
    be blank exactly while the user is typing. A blank draft derives nothing and
    every row carries the server's own reason.
    """
    answer = call(app_module.api_preview_brand({}))
    preview = body_of(answer)
    assert ok_status(answer), preview
    assert [t["platform"] for t in preview["targets"]] == list(bookmarks_parser.PLATFORMS)
    assert preview["derived"] == 0
    assert preview["failed"] == len(bookmarks_parser.PLATFORMS)
    assert all(t["reason"] for t in preview["targets"]), "a blocked row must say why"
    assert preview["keyword_review"]["code"] == "empty"
    assert database.get_brands(only_active=False) == []


def seed_listings(brand_name, count, platform="mercari"):
    for i in range(count):
        database.upsert_listing(
            item_key=f"{platform}:{brand_name}:{i}",
            platform=platform,
            brand_name=brand_name,
            title=f"{brand_name} item {i}",
            price=1000 + i,
            item_url=f"https://example.test/{platform}/{brand_name}/{i}",
        )


# ---------------------------------------------------------------------------
# (b) create derives a target per platform
# ---------------------------------------------------------------------------

def test_creating_a_brand_derives_a_target_per_platform(temp_db):
    """POST writes the brand AND one target per platform, and says so.

    The expected set is the platform vocabulary itself rather than a literal 6, so
    adding a platform to `PLATFORMS` cannot leave this test quietly wrong: every
    platform that has a derivation rule must produce a row, and any that cannot must
    say why instead of inventing a URL.
    """
    answer = call(app_module.api_create_brand(
        {"name": "Test Brand", "keyword": "Test Brand", "mercari_brand_ids": "12345",
         "japanese_name": "テストブランド"}
    ))
    body = body_of(answer)
    assert ok_status(answer), body
    assert answer.status_code == 201

    created = body["brand"]
    assert created["name"] == "Test Brand"
    assert created["id"] > 0

    targets = body["targets"]
    assert [t["platform"] for t in targets] == list(bookmarks_parser.PLATFORMS)
    ok = [t for t in targets if t["ok"]]
    assert {t["platform"] for t in ok} == set(bookmarks_parser.PLATFORMS)
    assert [t for t in targets if not t["ok"]] == []
    for entry in ok:
        assert entry["url"].startswith("https://"), entry

    # Every derived row really landed in `targets`, bound to this brand.
    stored = database.get_targets(only_active=False)
    assert len(stored) == len(ok)
    assert {t["platform"] for t in stored} == {t["platform"] for t in ok}
    assert all(t["brand_id"] == created["id"] for t in stored)
    # `source` is what a later DELETE uses to tell a derived row from a curated bookmark.
    assert {t["source"] for t in stored} == {"brand_api"}

    # (b) the row carries both counts, and they are honest.
    assert created["target_count"] == len(ok)
    assert created["listing_count"] == 0

    listed = call(app_module.api_brands(active_only=False))
    assert [b["name"] for b in listed] == ["Test Brand"]
    assert listed[0]["target_count"] == len(ok)


def test_creating_a_brand_with_no_mercari_target_says_why(temp_db):
    """A brand with nothing to search on still gets the other platforms, and a reason.

    Acceptance (c) requires an entry per platform with `ok: false` and a usable
    `reason` — an empty URL with no explanation is exactly the silence §T72 was about.
    """
    body = body_of(call(app_module.api_create_brand({"name": "No Mercari Id"})))
    mercari = next(t for t in body["targets"] if t["platform"] == "mercari")
    assert mercari["ok"] is False
    assert mercari["url"] == ""
    assert "brand_id" in mercari["reason"]
    # The consignment stores and Rakuten can search the name, so they still derived.
    assert next(t for t in body["targets"] if t["platform"] == "kindal")["ok"] is True


def test_get_brands_serves_counts_and_hides_deleted(temp_db):
    database.upsert_brand(name="Visible", keyword="Visible", mercari_brand_ids="1")
    gone = database.upsert_brand(name="Gone", keyword="Gone", mercari_brand_ids="2")
    database.soft_delete_brand(gone)

    listed = call(app_module.api_brands(active_only=False))
    assert [b["name"] for b in listed] == ["Visible"]
    assert listed[0]["target_count"] == 0 and listed[0]["listing_count"] == 0

    bare = call(app_module.api_brands(active_only=False, include_counts=False))
    assert "target_count" not in bare[0]


# ---------------------------------------------------------------------------
# (c) the preview equals what the seeder writes — the contract T74 renders
# ---------------------------------------------------------------------------

def test_the_derived_url_matches_what_the_seeder_writes(temp_db):
    """The preview and the seeder must produce byte-identical URLs.

    This is the pin acceptance (c) asks for. It is written as a comparison of two
    *independent paths to the database*, not a comparison of the preview with itself:
    `GET /api/brands/{id}/derived-targets` is called first, then the targets the POST
    wrote are deleted and `seed_consignment_targets()` plus the seeder's
    Mercari/Rakuten step run instead, and the stored URLs are read back out of
    `targets`. If the two ever drift, T74's form lies — the one thing this card exists
    to prevent.
    """
    created = body_of(call(app_module.api_create_brand(
        {"name": "Seeder Parity", "keyword": "Seeder Parity", "mercari_brand_ids": "999",
         "default_category_id": "2"}
    )))
    brand_id = created["brand"]["id"]

    preview = body_of(call(app_module.api_brand_derived_targets(brand_id)))
    preview_urls = {t["platform"]: t["url"] for t in preview["targets"] if t["ok"]}
    assert preview["derived"] == len(preview_urls) == len(bookmarks_parser.PLATFORMS)

    # Wipe what the POST wrote, then let the SEEDER write them again. Anything stored
    # from here on came from the seeder's own code path, not from the POST.
    database.delete_brand_targets(brand_id)
    assert database.get_targets(only_active=False) == []

    bookmarks_parser.seed_consignment_targets(database.get_brands(only_active=False))
    bookmarks_parser.write_brand_targets(
        database.get_brand(brand_id), platforms=("mercari", "rakuten"), source="seed"
    )

    seeded = {t["platform"]: t["url"] for t in database.get_targets(only_active=False)}
    assert seeded == preview_urls, "the preview and the seeder disagree about a URL"

    # The concrete Mercari shape too, so a change to the query order is caught by name.
    assert "brand_id=999" in seeded["mercari"]
    assert "category_id=2" in seeded["mercari"]
    assert seeded["rakuten"].endswith("/Seeder%20Parity/551177/")
    assert seeded["kindal"] == (
        "https://shop.kind.co.jp/search?q=Seeder%20Parity"
        "&sort=number-extra-sort1-descending"
    )


def test_the_seeder_writes_the_same_urls_as_the_preview_for_every_catalog_row(temp_db):
    """The same pin across all 50 catalogue rows.

    The comparison is on the **URL set per platform**, not per brand, and that is the
    honest form of the claim: `targets.url` is UNIQUE, so two catalogue rows that share
    one store search term (Yohji Yamamoto and its POUR HOMME line both search "Yohji
    Yamamoto") can only produce one row and one owner. What must be true for every row
    is that the URL the preview promises is a URL the seeder actually wrote — for every
    platform, for every brand, with nothing missing and nothing extra.
    """
    bookmarks_parser.seed_master_catalog()
    brands = database.get_brands(only_active=False)
    assert len(brands) == len(bookmarks_parser.MASTER_CATALOG)

    for brand in brands:
        bookmarks_parser.write_brand_targets(
            brand, platforms=("mercari", "rakuten"), source="seed"
        )

    seeded = {}
    for target in database.get_targets(only_active=False):
        seeded.setdefault(target["platform"], set()).add(target["url"])

    previewed = {}
    checked = 0
    for brand in brands:
        row = database.get_brand(brand["id"])
        for entry in bookmarks_parser.derive_brand_targets(
            row, platforms=("mercari", "rakuten")
        ):
            if not entry["ok"]:
                continue
            previewed.setdefault(entry["platform"], set()).add(entry["url"])
            checked += 1
    assert checked > 60, "the catalogue should derive at least one target for most rows"

    assert previewed == seeded, "the preview promised a URL the seeder did not write"

    # The preview endpoint agrees with the seeder for one row, end to end.
    sampled = next(b for b in brands if b["name"] == "Mihara Yasuhiro")
    api_preview = body_of(call(app_module.api_brand_derived_targets(sampled["id"])))
    api_mercari = next(t for t in api_preview["targets"] if t["platform"] == "mercari")
    assert api_mercari["url"] in seeded["mercari"]
    assert api_mercari["url"] == bookmarks_parser.build_mercari_url(sampled)


def test_two_brands_sharing_a_search_url_keep_one_owner(temp_db):
    """A shared URL belongs to the brand that claimed it first, and nothing churns.

    `targets.url` is UNIQUE, so "Yohji Yamamoto" and "Yohji Yamamoto POUR HOMME" cannot
    both own the same store search. `seed_consignment_targets()` documents the rule (the
    first brand to claim the URL owns the target); `write_brand_targets()` has to apply
    it too, or a re-seed would move the target — and every listing it files — between
    the two brands on every boot.
    """
    parent = database.upsert_brand(name="Yohji Yamamoto", keyword="", mercari_brand_ids="1")
    line = database.upsert_brand(
        name="Yohji Yamamoto POUR HOMME", keyword="", mercari_brand_ids="2"
    )
    assert parent != line

    bookmarks_parser.write_brand_targets(database.get_brand(parent))
    owned = {t["url"]: t["brand_id"] for t in database.get_targets(only_active=False)}

    summary = bookmarks_parser.write_brand_targets(database.get_brand(line))
    skipped = [t for t in summary["targets"] if t.get("owner_brand_id")]
    assert skipped, "the shared-URL case must be reported, not silently rewritten"
    assert any(t["platform"] == "kindal" for t in skipped)

    after = {t["url"]: t["brand_id"] for t in database.get_targets(only_active=False)}
    for url, owner in owned.items():
        assert after[url] == owner, f"{url} changed owner on the second seed"
    # The line's Mercari id is its own, so that one target really is new.
    assert len(after) == len(owned) + 1


# ---------------------------------------------------------------------------
# (d) a per-platform override is stored and wins over derivation
# ---------------------------------------------------------------------------

def test_a_per_platform_override_is_stored_and_wins_over_derivation(temp_db):
    """Mercari's `brand_id` is a number a user looks up; no rule can derive it.

    So the override has to (1) survive a round trip through the API, (2) win over
    whatever derivation would have produced, (3) be what the seeder writes on the next
    re-seed (or the boot would quietly undo the user's work), and (4) be visible as
    `override: true` / `derived: false` in the preview, so T74 can show which rows are
    hand-set and which are automatic.
    """
    hand_set = "https://jp.mercari.com/search?brand_id=424242&order=desc&sort=created_time"
    created = body_of(call(app_module.api_create_brand(
        {"name": "Override Brand", "keyword": "Override Brand",
         "mercari_brand_ids": "12345", "overrides": {"mercari": hand_set}}
    )))
    brand_id = created["brand"]["id"]

    # (1) stored on the row, and served back
    assert database.get_brand(brand_id)["target_url_overrides"] == {"mercari": hand_set}
    assert body_of(call(app_module.api_brands(active_only=False)))[0][
        "target_url_overrides"] == {"mercari": hand_set}

    # (2) it wins: derivation would have carried brand_id=12345, not 424242
    mercari = next(t for t in created["targets"] if t["platform"] == "mercari")
    assert mercari["url"] == hand_set
    assert mercari["override"] is True
    assert mercari["derived"] is False
    assert "12345" not in mercari["url"]

    # (3) the target actually written is the override, and a re-seed keeps it
    database.delete_brand_targets(brand_id)
    bookmarks_parser.write_brand_targets(
        database.get_brand(brand_id), platforms=("mercari",), source="seed"
    )
    seeded = database.get_targets(platform="mercari", only_active=False)
    assert [t["url"] for t in seeded] == [hand_set]

    # (4) the preview agrees, and the other platforms are untouched
    preview = body_of(call(app_module.api_brand_derived_targets(brand_id)))
    assert next(t for t in preview["targets"] if t["platform"] == "mercari")["url"] == hand_set
    assert preview["overridden"] == 1
    kindal = next(t for t in preview["targets"] if t["platform"] == "kindal")
    assert kindal["override"] is False and kindal["derived"] is True


def test_the_preview_honours_an_override_the_save_would_store(temp_db):
    """A draft preview must show the OVERRIDE's URL, not the derived one (§T75 found this).

    `_brand_payload()` returned `overrides` (the body name) while `derive_brand_targets()`
    reads `target_url_overrides` (the column name), so `POST /api/brands/preview` derived a
    URL that ignored the override the same body would store: the form showed
    `brand_id=12345` and the save wrote 6981. That is the preview-vs-save drift §T73
    acceptance (c) exists to prevent, so it is asserted the way (c) is — by comparing two
    INDEPENDENT paths (the preview, then a real `PATCH` and the stored rows), never the
    preview with itself.

    The Mercari `brand_id` is the motivating case: it is a number a user has to look up,
    and no rule can derive it.
    """
    hand_set = "https://jp.mercari.com/search?brand_id=6981&sort=created_time&order=desc"
    draft = {"name": "Preview Override", "keyword": "Preview Override",
             "mercari_brand_ids": "12345", "overrides": {"mercari": hand_set}}

    preview = body_of(call(app_module.api_preview_brand(dict(draft))))
    mercari = next(t for t in preview["targets"] if t["platform"] == "mercari")
    assert mercari["url"] == hand_set, "the preview showed the derived URL, not the override"
    assert mercari["override"] is True
    assert mercari["derived"] is False
    assert "12345" not in mercari["url"]
    # And it wrote nothing, exactly as an override-free preview does.
    assert database.get_brands(only_active=False) == []

    # The independent path: a create, then a PATCH with the same override, must match.
    created = body_of(call(app_module.api_create_brand(
        {"name": "Preview Override", "keyword": "Preview Override", "mercari_brand_ids": "12345"}
    )))
    brand_id = created["brand"]["id"]
    patched = body_of(call(app_module.api_update_brand(
        brand_id, {"overrides": {"mercari": hand_set}}
    )))
    patched_urls = {t["platform"]: t["url"] for t in patched["targets"]["rows"] if t["ok"]}
    preview_urls = {t["platform"]: t["url"] for t in preview["targets"] if t["ok"]}
    assert patched_urls == preview_urls, "the preview promised a URL the save did not write"
    stored = {t["platform"]: t["url"] for t in database.get_targets(only_active=False)}
    assert stored == preview_urls, "the save stored a URL the preview did not show"

    # Clearing it: the preview derives again, and says so — this is what makes the UI's
    # "clearing returns this row to derivation" true rather than a wish (§T75 (d)).
    cleared = body_of(call(app_module.api_preview_brand(
        {"name": "Preview Override", "keyword": "Preview Override",
         "mercari_brand_ids": "12345", "overrides": {"mercari": ""}}
    )))
    cleared_mercari = next(t for t in cleared["targets"] if t["platform"] == "mercari")
    assert cleared_mercari["override"] is False
    assert cleared_mercari["derived"] is True
    assert cleared_mercari["url"] == next(
        t for t in created["targets"] if t["platform"] == "mercari"
    )["url"]


def test_an_override_must_be_an_absolute_url_for_a_known_platform(temp_db):
    """A typo'd platform or a relative URL is a 400 naming the accepted set.

    Storing either would produce a target the sweeper cannot open, and the failure would
    only show up as a scan error days later — the §T45 class of silent misconfiguration.
    """
    bad_platform = call(app_module.api_create_brand(
        {"name": "Bad Platform", "overrides": {"amazon": "https://example.test/x"}}
    ))
    assert isinstance(bad_platform, JSONResponse) and bad_platform.status_code == 400
    assert "amazon" in body_of(bad_platform)["error"]
    assert "mercari" in body_of(bad_platform)["platforms"]

    bad_url = call(app_module.api_create_brand(
        {"name": "Bad Url", "overrides": {"mercari": "/search?brand_id=1"}}
    ))
    assert isinstance(bad_url, JSONResponse) and bad_url.status_code == 400
    assert "absolute http" in body_of(bad_url)["error"]
    assert database.get_brands(only_active=False) == [], "a rejected body writes nothing"


def test_patch_replaces_the_override_and_reports_the_changed_target(temp_db):
    """PATCH re-derives, writes the new URLs, and reports exactly what moved."""
    created = body_of(call(app_module.api_create_brand(
        {"name": "Patch Target", "keyword": "Patch Target", "mercari_brand_ids": "777"}
    )))
    brand_id = created["brand"]["id"]
    old_kindal = next(t for t in created["targets"] if t["platform"] == "kindal")["url"]

    answer = call(app_module.api_update_brand(
        brand_id, {"keyword": "Patch Target Renamed"}
    ))
    body = body_of(answer)
    assert ok_status(answer), body

    assert body["fields"]["keyword"] == {"from": "Patch Target",
                                         "to": "Patch Target Renamed"}
    # The old keyword's six consignment URLs are gone, the new ones are stored: an edit
    # that left them behind would keep scanning the old term under this brand.
    stored = database.get_targets(only_active=False)
    urls = {t["url"] for t in stored}
    assert old_kindal not in urls
    assert len(stored) == len(bookmarks_parser.PLATFORMS)
    assert body["targets"]["removed"] == len(bookmarks_parser.PLATFORMS)
    assert body["targets"]["added"] == len(bookmarks_parser.PLATFORMS)
    assert body["targets"]["failed"] == 0
    assert body["brand"]["name"] == "Patch Target"


def test_patch_keeps_a_curated_target_that_the_brand_owns(temp_db):
    """A hand-curated bookmark URL is not the API's to delete.

    `remove_stale_brand_targets()` only touches rows with a managed `source`, so a
    bookmark target bound to the same brand survives an edit — which is what makes the
    "re-derives and reports what changed" promise safe to run against a live DB.
    """
    created = body_of(call(app_module.api_create_brand(
        {"name": "Curated Owner", "keyword": "Curated Owner", "mercari_brand_ids": "888"}
    )))
    brand_id = created["brand"]["id"]
    curated = "https://shop.kind.co.jp/search?q=hand%20picked"
    database.upsert_target(
        url=curated, platform="kindal", label="Hand picked (kindal)", brand_id=brand_id,
    )

    call(app_module.api_update_brand(brand_id, {"keyword": "Curated Owner Two"}))

    urls = {t["url"] for t in database.get_targets(only_active=False)}
    assert curated in urls, "an edit must not delete a hand-curated target"


def test_patch_rejects_an_unknown_field_and_a_duplicate_name(temp_db):
    call(app_module.api_create_brand({"name": "First Brand", "keyword": "First Brand"}))
    second = body_of(call(app_module.api_create_brand(
        {"name": "Second Brand", "keyword": "Second Brand"}
    )))
    brand_id = second["brand"]["id"]

    typo = call(app_module.api_update_brand(brand_id, {"keword": "x"}))
    assert isinstance(typo, JSONResponse) and typo.status_code == 400
    assert "keword" in body_of(typo)["error"]

    clash = call(app_module.api_update_brand(brand_id, {"name": "First Brand"}))
    assert isinstance(clash, JSONResponse) and clash.status_code == 409
    assert "already exists" in body_of(clash)["error"]
    # The failed rename changed nothing.
    assert database.get_brand(brand_id)["name"] == "Second Brand"


def test_creating_a_brand_twice_is_a_409_not_a_silent_overwrite(temp_db):
    first = body_of(call(app_module.api_create_brand(
        {"name": "Once Only", "keyword": "Once Only", "mercari_brand_ids": "1"}
    )))
    again = call(app_module.api_create_brand(
        {"name": "Once Only", "keyword": "Something Else", "mercari_brand_ids": "2"}
    ))
    assert isinstance(again, JSONResponse) and again.status_code == 409
    assert body_of(again)["id"] == first["brand"]["id"]
    # The original row is untouched: a POST that silently edited would be the §T48 shape.
    assert database.get_brand(first["brand"]["id"])["keyword"] == "Once Only"


# ---------------------------------------------------------------------------
# (e) DELETE reports its targets AND its listings, and keeps the listings
# ---------------------------------------------------------------------------

def test_deleting_a_brand_reports_its_targets_and_listings(temp_db):
    """The numbers are reported BEFORE acting, and the listings are kept by default.

    The hard constraint on this card: a delete that orphans targets or listings is a
    data-integrity bug. So the route reports both counts, `?dry_run=true` stops after
    them, the default removes the targets, and the listings — history, not catalogue —
    stay and stay reachable through `?brand=` (§T40's contains match).
    """
    created = body_of(call(app_module.api_create_brand(
        {"name": "Delete Me", "keyword": "Delete Me", "mercari_brand_ids": "54321"}
    )))
    brand_id = created["brand"]["id"]
    platform_targets = len(bookmarks_parser.PLATFORMS)
    assert len(database.get_targets(only_active=False)) == platform_targets

    seed_listings("Delete Me", 7)
    # A second brand's rows, to prove the delete does not reach across brands.
    seed_listings("Keep Me", 3)
    assert database.count_brand_listings("Delete Me") == 7

    # (1) the preview: counts only, nothing written
    preview = body_of(call(app_module.api_delete_brand(brand_id, dry_run=True)))
    assert preview["dry_run"] is True and preview["deleted"] is False
    assert preview["targets"] == platform_targets
    assert preview["listings"] == 7
    assert preview["targets_deleted"] == 0 and preview["listings_deleted"] == 0
    assert len(database.get_targets(only_active=False)) == platform_targets
    assert database.count_brand_listings("Delete Me") == 7

    # (2) the delete: targets go, listings stay
    report = body_of(call(app_module.api_delete_brand(brand_id)))
    assert report["deleted"] is True
    assert report["targets"] == platform_targets
    assert report["listings"] == 7
    assert report["targets_deleted"] == platform_targets
    assert report["listings_deleted"] == 0
    assert report["listings_kept"] == 7
    assert database.get_targets(only_active=False) == [], "targets must not be orphaned"
    assert database.count_brand_listings("Delete Me") == 7, "listings are history"
    assert database.count_brand_listings("Keep Me") == 3

    # The brand is gone from the catalogue but its id still resolves (a tombstone, so
    # `targets.brand_id` stays a valid foreign key).
    assert database.get_brands(only_active=False) == []
    tombstone = database.get_brand(brand_id, include_deleted=True)
    assert tombstone["deleted"] is True and tombstone["deleted_at"]

    # (3) a second DELETE answers with the truth instead of a 404
    again = body_of(call(app_module.api_delete_brand(brand_id)))
    assert again["already_deleted"] is True
    assert again["targets"] == 0 and again["targets_deleted"] == 0


def test_deleting_listings_needs_an_explicit_flag(temp_db):
    """`?delete_listings=true` is the only way stored history is removed."""
    created = body_of(call(app_module.api_create_brand(
        {"name": "Purge Me", "keyword": "Purge Me", "mercari_brand_ids": "111"}
    )))
    brand_id = created["brand"]["id"]
    seed_listings("Purge Me", 4)
    seed_listings("Other Brand", 2)

    report = body_of(call(app_module.api_delete_brand(
        brand_id, delete_targets=False, delete_listings=True
    )))
    assert report["listings"] == 4
    assert report["listings_deleted"] == 4
    assert report["listings_kept"] == 0
    # `delete_targets=false` leaves the targets where they are, and says so.
    assert report["targets_deleted"] == 0
    assert len(database.get_targets(only_active=False)) == len(bookmarks_parser.PLATFORMS)
    assert database.count_brand_listings("Purge Me") == 0
    assert database.count_brand_listings("Other Brand") == 2


def test_deleting_a_brand_that_never_existed_is_a_404(temp_db):
    missing = call(app_module.api_delete_brand(424242))
    assert isinstance(missing, JSONResponse) and missing.status_code == 404
    assert "424242" in body_of(missing)["error"]


# ---------------------------------------------------------------------------
# (f) the keyword review — reject a category word, warn about an absent one
# ---------------------------------------------------------------------------

def test_creating_a_brand_with_a_category_word_keyword_is_rejected_or_warned(temp_db):
    """A bare category word is refused, and `?force=true` is the deliberate override.

    This is §T72's measured case: `ベルト` (belt) as the measured row's keyword produced
    five bad targets and 235 rows filed under the wrong brand. Warning and saving anyway
    would knowingly write that bug, so the refusal is a 4xx and nothing is written.
    `force` exists because the judgement is a heuristic — and even then the response
    carries the review, so the user is told what they just saved.
    """
    refused = call(app_module.api_create_brand(
        {"name": "Beautiful People", "keyword": "ベルト", "mercari_brand_ids": "6981"}
    ))
    assert isinstance(refused, JSONResponse), "a category keyword must be refused"
    assert refused.status_code == 400
    payload = body_of(refused)
    assert payload["keyword_review"]["level"] == "error"
    assert payload["keyword_review"]["code"] == "category_word"
    assert "category word" in payload["error"]
    assert database.get_brands(only_active=False) == [], "a refused create writes nothing"

    # A Latin category word is the same finding.
    assert call(app_module.api_create_brand(
        {"name": "Some Brand", "keyword": "belt"}
    )).status_code == 400

    # `force=true` saves it and still says what happened.
    forced = call(app_module.api_create_brand(
        {"name": "Beautiful People", "keyword": "ベルト", "mercari_brand_ids": "6981"},
        force=True,
    ))
    assert ok_status(forced), body_of(forced)
    assert forced.status_code == 201
    forced_body = body_of(forced)
    assert forced_body["keyword_review"]["level"] == "error"
    assert forced_body["brand"]["name"] == "Beautiful People"

    # PATCH is guarded the same way.
    patched = call(app_module.api_update_brand(
        forced_body["brand"]["id"], {"keyword": "ベルト"}
    ))
    assert isinstance(patched, JSONResponse) and patched.status_code == 400


def test_a_keyword_absent_from_the_brand_name_warns(temp_db):
    """The warning that would have caught the measured row — and it never blocks.

    A keyword that is a spelling of the name (`beautifulpeople` for `Beautiful People`),
    a quoted exact-phrase term and a kana keyword are all legitimate words that need not
    equal the Latin name, so a warning is the strongest response that is still correct.
    Both halves are asserted: the warning is present in the 201, and the create happened.
    """
    answer = call(app_module.api_create_brand(
        {"name": "Beautiful People", "keyword": "leather", "mercari_brand_ids": "6981"}
    ))
    assert ok_status(answer), body_of(answer)
    assert answer.status_code == 201
    payload = body_of(answer)
    assert payload["keyword_review"]["level"] == "warning"
    assert payload["keyword_review"]["code"] == "absent_from_name"
    assert "does not appear in the brand name" in payload["warning"]
    assert payload["brand"]["name"] == "Beautiful People"  # it saved

    # A keyword that IS the name is silent — otherwise every create would warn.
    fine = body_of(call(app_module.api_create_brand(
        {"name": "Mihara Yasuhiro", "keyword": "miharayasuhiro"}
    )))
    assert fine["keyword_review"]["level"] == "ok"
    assert fine["keyword_review"]["code"] == "matches_name"
    assert fine["warning"] == ""

    # And an empty keyword is fine too: "no keyword" is a normal configuration.
    empty = body_of(call(app_module.api_create_brand({"name": "No Keyword Brand"})))
    assert empty["keyword_review"]["code"] == "empty"


def test_the_keyword_review_reads_a_quoted_keyword_and_a_japanese_name(temp_db):
    """The review compares comparable forms, not raw strings.

    A quoted exact-phrase keyword is an operator plus a term, not the raw name, and a kana
    keyword matches the *Japanese* name. A review that compared the raw Latin name would
    warn on both, which is the false positive that would make the warning worthless.
    """
    assert bookmarks_parser.review_keyword("Mihara Yasuhiro", '"mihara"')["level"] == "ok"
    assert bookmarks_parser.review_keyword(
        "Beautiful People", "ビューティフルピープル", "ビューティフルピープル"
    )["level"] == "ok"
    assert bookmarks_parser.review_keyword(
        "Yohji Yamamoto (All Lines)", "ヨウジヤマモト", "ヨウジヤマモト"
    )["level"] == "ok"
    # Without the Japanese name it *is* a warning — which is why the callers pass it.
    assert bookmarks_parser.review_keyword(
        "Beautiful People", "ビューティフルピープル"
    )["level"] == "warning"
    # A shortened form of the name is the same brand.
    assert bookmarks_parser.review_keyword(
        "Vivienne Westwood MAN", "westwood"
    )["level"] == "ok"
    assert bookmarks_parser.review_keyword("Mihara Yasuhiro", "ベルト")["code"] == "category_word"


# ---------------------------------------------------------------------------
# (a) the table is authoritative: a deleted brand stays deleted
# ---------------------------------------------------------------------------

def test_a_deleted_brand_is_not_resurrected_by_the_seeder(temp_db):
    """The whole point of the tombstone, proved by running the real seed twice.

    §T73 had to choose a guard: a `deleted_at` tombstone, or "only seed when the table is
    empty". The tombstone is the one implemented, and this test is the reason it is the
    right one — it survives a `POST /api/brands` (which a seed-only-when-empty rule
    cannot: one hand-added row makes the table non-empty for ever), and it is the only
    rule that can distinguish "the user removed this" from "this build has never seen it".
    """
    first = bookmarks_parser.seed_master_catalog()
    assert first["seeded"] == len(bookmarks_parser.MASTER_CATALOG)

    target_name = "Beautiful People"
    row = database.find_brand_by_name(target_name)
    assert row is not None and not row["deleted"]
    brand_id = row["id"]

    deleted = body_of(call(app_module.api_delete_brand(brand_id)))
    assert deleted["deleted"] is True

    # A hand-added brand, to prove the seed is additive and does not wipe the user's work.
    added = body_of(call(app_module.api_create_brand(
        {"name": "Hand Added Label", "keyword": "Hand Added Label"}
    )))
    assert added["brand"]["name"] == "Hand Added Label"

    # Re-seed exactly as a container restart would.
    again = bookmarks_parser.seed_master_catalog()
    assert again["seeded"] == 0, "a second seeder run must not add anything"
    assert again["tombstoned"] >= 1, "the deleted row is reported, never written"

    names = {b["name"] for b in database.get_brands(only_active=False)}
    assert target_name not in names, "a deleted brand must not come back"
    assert "Hand Added Label" in names

    # The tombstone still exists, and the id is still valid — that is what keeps
    # `targets.brand_id` a legal foreign key and lets an explicit POST revive the row.
    tombstone = database.get_brand(brand_id, include_deleted=True)
    assert tombstone is not None and tombstone["deleted"] is True

    # `upsert_brand` refuses it too, so the guard is not only in the loop above.
    assert bookmarks_parser.upsert_brand(name=target_name, keyword="ベルト") == 0
    assert target_name not in {b["name"] for b in database.get_brands(only_active=False)}

    # ...but an explicit POST with the same name does, deliberately, and says so.
    revived = body_of(call(app_module.api_create_brand(
        {"name": target_name, "keyword": "Beautiful People", "mercari_brand_ids": "6981"}
    )))
    assert revived["brand"]["id"] == brand_id, "the row keeps its id; nothing is orphaned"
    assert revived["brand"]["deleted"] is False


def test_the_seed_does_not_create_targets_for_a_deleted_brand(temp_db):
    """Deleting a brand also keeps its targets from coming back on a re-seed.

    `seed_consignment_targets()` walks `get_brands(only_active=False)`, which excludes
    tombstones, so the targets a DELETE removed are not re-derived at the next boot — the
    half of "a deleted brand stays deleted" that a brand-row-only check would miss.
    """
    bookmarks_parser.seed_master_catalog()
    bookmarks_parser.seed_consignment_targets(database.get_brands(only_active=False))
    total_before = len(database.get_targets(only_active=False))
    assert total_before > 0

    row = database.find_brand_by_name("Mihara Yasuhiro")
    body_of(call(app_module.api_delete_brand(row["id"])))
    remaining = database.get_targets(only_active=False)
    assert len(remaining) < total_before
    assert all(t["brand_id"] != row["id"] for t in remaining)

    bookmarks_parser.seed_consignment_targets(database.get_brands(only_active=False))
    resurrected = [t for t in database.get_targets(only_active=False)
                   if t["brand_id"] == row["id"]]
    assert resurrected == [], "a deleted brand's targets must not be re-derived"


# ---------------------------------------------------------------------------
# The migration: an existing database gains the columns in place
# ---------------------------------------------------------------------------

def test_existing_rows_survive_the_migration(tmp_path, monkeypatch):
    """A pre-§T73 database upgrades in place: no wipe, no re-seed, no lost row.

    The migration is the `ALTER TABLE` block at the bottom of `init_db()`. It is
    exercised the only way that proves anything: a file with the **old** schema and rows
    in it is opened by the new code, and the rows are still there with the new columns at
    their defaults. This is the card's "existing rows must survive the migration"
    requirement, not the same reasoning read back.
    """
    import sqlite3

    db_file = tmp_path / "old_tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)

    conn = sqlite3.connect(str(db_file))
    conn.executescript("""
        CREATE TABLE brands (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT UNIQUE NOT NULL,
            japanese_name TEXT, mercari_brand_ids TEXT, default_category_id TEXT,
            keyword TEXT, exclude_keywords TEXT, aliases TEXT, notes TEXT,
            is_active INTEGER DEFAULT 1,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE targets (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            brand_id INTEGER REFERENCES brands(id) ON DELETE SET NULL,
            platform TEXT NOT NULL, label TEXT NOT NULL, url TEXT UNIQUE NOT NULL,
            sort_mode TEXT DEFAULT 'date', category_id TEXT, is_active INTEGER DEFAULT 1,
            last_scanned_at DATETIME, created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        INSERT INTO brands (name, japanese_name, keyword)
            VALUES ('Legacy Brand', 'レガシー', 'Legacy Brand');
        INSERT INTO targets (brand_id, platform, label, url)
            VALUES (1, 'kindal', 'Legacy Brand (kindal)', 'https://example.test/legacy');
    """)
    conn.commit()
    conn.close()

    database.init_db()

    brands = database.get_brands(only_active=False)
    assert "Legacy Brand" in [b["name"] for b in brands], "the migration dropped a row"
    legacy = next(b for b in brands if b["name"] == "Legacy Brand")
    assert legacy["deleted"] is False
    assert legacy["target_url_overrides"] == {}

    targets = database.get_targets(only_active=False)
    assert [t["url"] for t in targets] == ["https://example.test/legacy"]
    assert targets[0]["brand_id"] == legacy["id"]
    assert targets[0]["source"] is None, "an old row is not retro-labelled"

    # And the migrated table now supports the new verbs.
    database.soft_delete_brand(legacy["id"])
    assert database.get_brands(only_active=False) == []
    assert database.brand_with_counts(
        database.get_brand(legacy["id"], include_deleted=True)
    )["target_count"] == 1
