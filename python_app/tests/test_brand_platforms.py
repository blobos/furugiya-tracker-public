"""A brand may be scanned on SOME platforms, and one pasted URL per platform (TASKS.md §T80).

The user's request, verbatim (2026-11-20): *"i'd like to be able to add sites without the
assistance of an agent. So i would paste existing search links that fit the brand and the
exclusions needed all in that 1 url per site. for example, in our current brandlist,
one brand only works on mercari and has no listings elsewhere."*

Why the old model was wrong, measured on the live `tracker_data` volume the day this card
was written: one brand / ワンサイトレーベル / keyword of its own name had **nine** active
targets (mercari + two rakuten + trefac + vector_park + kindal + bazzstore + 2ndstreet +
ragtag) and **one** of them had ever stored a row (mercari, 86; every other platform 0).
Eight targets scanned every sweep against stores that never stocked the brand. This module
keeps the same eight-platform shape with a neutral placeholder name so it ships.

Six properties, one per section below:

(a) a brand created with a subset writes ONE target and leaves the others **absent**;
(b) omitting `platforms` still derives all eight — the default is unchanged;
(c) a pasted URL is stored verbatim and wins over derivation;
(d) a pasted URL whose host does not match its platform row is rejected, visibly;
(e) a URL-level `exclude_keyword` demonstrably filters (`test_mercari_url_exclusions`);
(f) PATCH can add a platform to a brand that was created without it.

Everything is offline: a throwaway SQLite file per test and the route coroutines called
directly, the same harness `tests/test_brands_api.py` uses.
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
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    return db_file


def call(coro):
    return asyncio.run(coro)


def body_of(answer):
    if isinstance(answer, JSONResponse):
        return json.loads(answer.body)
    return answer


def ok_status(answer):
    if isinstance(answer, JSONResponse):
        return 200 <= answer.status_code < 300
    return True


def stored_platforms():
    return sorted(t["platform"] for t in database.get_targets(only_active=False))



# ---------------------------------------------------------------------------
# (a) a subset is a subset: ONE target, and the rest ABSENT
# ---------------------------------------------------------------------------

def test_a_brand_created_with_one_platform_gets_exactly_one_target(temp_db):
    """The measured case: Mercari only, and no row at all for the other seven.

    "Absent" is the assertion, not "inactive". A deactivated row is still in the Targets
    list and still counted (`count_brand_targets()`, `brand_deletion_impact()`), so it would
    keep advertising a scan that cannot happen — which is the complaint this card is about.
    The list is read twice, with `only_active=True` and `False`, so a row that exists but is
    switched off fails the test rather than hiding behind the default filter.
    """
    answer = call(app_module.api_create_brand({
        "name": "One Site Label", "japanese_name": "ワンサイトレーベル",
        "keyword": "One Site Label", "platforms": ["mercari"],
    }))
    body = body_of(answer)
    assert ok_status(answer), body

    brand = body["brand"]
    assert brand["platforms"] == ["mercari"], "the enabled set is stored on the brand"
    assert brand["target_count"] == 1

    assert stored_platforms() == ["mercari"]
    assert stored_platforms() == sorted(
        t["platform"] for t in database.get_targets(only_active=True)
    ), "the other platforms must be ABSENT, not merely inactive"

    # The 201 body reports the one row it wrote, and every other platform as not scanned
    # rather than as a failure — a narrowed brand is not a broken one.
    rows = {t["platform"]: t for t in body["targets"]}
    assert rows["mercari"]["state"] in ("derived", "pasted") and rows["mercari"]["ok"] is True
    assert body["created"]["targets"] == 1
    assert body["created"]["failed"] == 0
    assert body["not_scanned"] == len(bookmarks_parser.PLATFORMS) - 1
    assert rows["kindal"]["state"] == "not_scanned"
    assert rows["kindal"]["enabled"] is False
    assert rows["kindal"]["reason"], "a not-scanned row still says why it is not scanned"


def test_the_narrowed_brand_keeps_its_full_set_of_platform_names_for_the_form(temp_db):
    """The form needs every platform NAME even though only one is enabled.

    Otherwise there would be no Kindal row to press **Derive** on, and adding a platform
    back would need a hand-written URL. `platforms` stays the vocabulary; `enabled_platforms`
    is the subset.
    """
    body = body_of(call(app_module.api_create_brand({
        "name": "Mercari Only", "keyword": "Mercari Only", "platforms": ["mercari"],
    })))
    preview = body_of(call(app_module.api_preview_brand({"name": "Mercari Only"})))
    assert preview["platforms"] == list(bookmarks_parser.PLATFORMS)
    assert preview["enabled_platforms"] == list(bookmarks_parser.PLATFORMS), (
        "a draft with no platforms key means every platform, so Derive is available on all"
    )
    assert body["platforms"] == ["mercari"]
    # And the saved brand's own derived-targets route agrees with the create.
    saved = body_of(call(app_module.api_brand_derived_targets(body["brand"]["id"])))
    assert saved["enabled_platforms"] == ["mercari"]
    assert saved["not_scanned"] == len(bookmarks_parser.PLATFORMS) - 1


# ---------------------------------------------------------------------------
# (b) the default is unchanged: no `platforms` key = all eight
# ---------------------------------------------------------------------------

def test_omitting_platforms_still_derives_all_eight(temp_db):
    """The pre-§T80 behaviour, pinned by a test rather than assumed.

    This is the card's hard constraint — "omitting `platforms` behaves exactly as today
    (8 targets)" — and it has to hold for the create body, for a row that never had a set
    (`get_brand()` on a freshly-inserted brand), and for the seeder's call shape.
    """
    answer = call(app_module.api_create_brand({
        "name": "Every Platform", "keyword": "Every Platform", "mercari_brand_ids": "4242",
    }))
    body = body_of(answer)
    assert ok_status(answer), body
    assert set(bookmarks_parser.PLATFORMS) == set(stored_platforms())
    assert len(stored_platforms()) == 8
    assert body["brand"]["platforms"] == [], "an empty list is the stored spelling of 'all'"
    assert body["not_scanned"] == 0
    assert body["created"]["targets"] == 8

    # The database layer's own reading, not just the route's.
    row = database.get_brand(body["brand"]["id"])
    assert row["platforms"] == []
    assert bookmarks_parser.enabled_platforms(row) == list(bookmarks_parser.PLATFORMS)
    for platform in bookmarks_parser.PLATFORMS:
        assert bookmarks_parser.platform_enabled(row, platform) is True

    # And the seeder, which passes no `platforms=` at all, still derives every platform.
    database.delete_brand_targets(body["brand"]["id"])
    bookmarks_parser.write_brand_targets(database.get_brand(body["brand"]["id"]))
    assert set(bookmarks_parser.PLATFORMS) == set(stored_platforms())


def test_a_null_platforms_key_clears_a_subset_back_to_every_platform(temp_db):
    """`platforms: null` is how a narrowed brand is widened again — reversibility (a)."""
    created = body_of(call(app_module.api_create_brand({
        "name": "Widen Me", "keyword": "Widen Me", "platforms": ["mercari"],
    })))
    assert stored_platforms() == ["mercari"]

    widened = body_of(call(app_module.api_update_brand(
        created["brand"]["id"], {"platforms": None}
    )))
    assert widened["brand"]["platforms"] == []
    assert set(stored_platforms()) == set(bookmarks_parser.PLATFORMS)
    assert widened["targets"]["added"] == 7, "the seven previously-absent targets come back"


# ---------------------------------------------------------------------------
# (c) a pasted URL is stored verbatim and wins over derivation
# ---------------------------------------------------------------------------

PASTED = (
    "https://jp.mercari.com/search?keyword=One+Site+Label&exclude_keyword=%E3%83%AA%E3%83%B3"
    "%E3%82%B0&status=on_sale&sort=created_time&order=desc"
)


def test_a_pasted_url_is_stored_verbatim_and_wins_over_derivation(temp_db):
    """The user's model: the link IS the configuration, so nothing may rewrite it.

    Byte-for-byte equality is the assertion, because that is the property that matters: a
    re-appended `sort=`, a re-encoded space or a reordered query would change the search the
    user tested on the site. Derivation would have produced a DIFFERENT url for this brand
    (`?brand_id=999`), which is what makes "wins over derivation" testable at all.
    """
    created = body_of(call(app_module.api_create_brand({
        "name": "Pasted Brand", "keyword": "Pasted Brand", "mercari_brand_ids": "999",
        "platforms": ["mercari"], "overrides": {"mercari": PASTED},
    })))
    assert created["brand"]["target_url_overrides"] == {"mercari": PASTED}

    row = next(t for t in created["targets"] if t["platform"] == "mercari")
    assert row["state"] == "pasted"
    assert row["url"] == PASTED
    assert row["override"] is True and row["derived"] is False

    stored = database.get_targets(only_active=False)
    assert [t["url"] for t in stored] == [PASTED]
    assert "brand_id=999" not in stored[0]["url"], "the derived URL lost to the pasted one"

    # A re-seed keeps the pasted URL: the boot must not undo the user's work.
    database.delete_brand_targets(created["brand"]["id"])
    bookmarks_parser.write_brand_targets(
        database.get_brand(created["brand"]["id"]), platforms=("mercari",), source="seed"
    )
    assert [t["url"] for t in database.get_targets(only_active=False)] == [PASTED]


# ---------------------------------------------------------------------------
# (d) a pasted URL for the wrong host is rejected, visibly
# ---------------------------------------------------------------------------

def test_a_pasted_url_for_the_wrong_host_is_rejected(temp_db):
    """A Kindal search filed under `mercari` would silently scan the wrong store.

    The symptom would be a target that never yields, days later — the §T45 shape. So the row
    is `ok: false`, `state: "invalid"`, the sentence names the store the URL belongs to, and
    NOTHING is written for that platform.
    """
    kindal_url = "https://shop.kind.co.jp/search?q=One+Site+Label"
    answer = call(app_module.api_create_brand({
        "name": "Wrong Host", "keyword": "Wrong Host",
        "platforms": ["mercari"], "overrides": {"mercari": kindal_url},
    }))
    body = body_of(answer)
    assert ok_status(answer), "a mismatched URL is a row-level refusal, not a 400 body"

    row = next(t for t in body["targets"] if t["platform"] == "mercari")
    assert row["ok"] is False
    assert row["state"] == "invalid"
    assert "kindal" in row["reason"] and "mercari" in row["reason"], (
        "the sentence must name both stores so the row can be fixed"
    )
    assert row["derived"] is False
    assert database.get_targets(only_active=False) == [], "an invalid row writes no target"
    assert body["created"]["failed"] == 1

    preview = body_of(call(app_module.api_preview_brand({
        "name": "Wrong Host", "keyword": "Wrong Host",
        "platforms": ["mercari"], "overrides": {"mercari": kindal_url},
    })))
    preview_row = next(t for t in preview["targets"] if t["platform"] == "mercari")
    assert preview_row["state"] == "invalid"
    assert preview_row["reason"] == row["reason"], "the preview and the save agree"


def test_the_host_rule_names_the_three_distinct_failures():
    """Not-a-URL, not-a-store and the-wrong-store need three different fixes."""
    assert "absolute http" in bookmarks_parser.platform_host_mismatch("mercari", "/search?q=x")
    not_a_store = bookmarks_parser.platform_host_mismatch("mercari", "https://example.test/x")
    assert "not a search on any store" in not_a_store
    assert "Accepted hosts" in not_a_store
    wrong = bookmarks_parser.platform_host_mismatch(
        "mercari", "https://shop.kind.co.jp/search?q=x"
    )
    assert "paste it in the kindal row instead" in wrong
    # The rule accepts every real host, or it would reject the seeder's own URLs.
    for platform, builder in bookmarks_parser.CONSIGNMENT_URL_BUILDERS.items():
        url = builder("Test Brand")
        assert bookmarks_parser.platform_host_mismatch(platform, url) == "", (platform, url)
    assert bookmarks_parser.platform_host_mismatch(
        "mercari", "https://jp.mercari.com/search?brand_id=1"
    ) == ""
    assert bookmarks_parser.platform_host_mismatch(
        "rakuten", "https://search.rakuten.co.jp/search/mall/One+Site+Label/551177/"
    ) == ""


def test_an_unknown_platform_and_an_empty_list_are_rejected(temp_db):
    """The set is a vocabulary, and "no platforms" is what `is_active` is for."""
    unknown = call(app_module.api_create_brand({
        "name": "Unknown Kind", "platforms": ["amazon"],
    }))
    assert isinstance(unknown, JSONResponse) and unknown.status_code == 400
    assert "amazon" in body_of(unknown)["error"]
    assert "mercari" in body_of(unknown)["error"], "the refusal names the accepted set"

    empty = call(app_module.api_create_brand({"name": "No Platforms", "platforms": []}))
    assert isinstance(empty, JSONResponse) and empty.status_code == 400
    assert "is_active" in body_of(empty)["error"]
    assert database.get_brands(only_active=False) == [], "a rejected body writes nothing"


# ---------------------------------------------------------------------------
# (g) PATCH can add or remove a platform on an existing brand
# ---------------------------------------------------------------------------

def test_patch_can_add_a_platform_to_an_existing_brand(temp_db):
    """The card's own example: "they started stocking it on Kindal".

    Two halves, both asserted against the database: the platform named in the patch gains a
    target, and every platform NOT named is left alone — the set is replaced, not merged, so
    the platforms that were already on stay on.
    """
    created = body_of(call(app_module.api_create_brand({
        "name": "Starts On Mercari", "keyword": "Starts On Mercari",
        "mercari_brand_ids": "555", "platforms": ["mercari"],
    })))
    brand_id = created["brand"]["id"]
    assert stored_platforms() == ["mercari"]

    answer = call(app_module.api_update_brand(
        brand_id, {"platforms": ["mercari", "kindal"]}
    ))
    body = body_of(answer)
    assert ok_status(answer), body
    assert body["brand"]["platforms"] == ["mercari", "kindal"]
    assert stored_platforms() == ["kindal", "mercari"]
    assert body["platforms"] == ["mercari", "kindal"]
    assert body["targets"]["added"] == 1
    assert body["targets"]["removed"] == 0
    assert "platforms" in body["fields"], "the change is reported like an edited field"

    kindal = next(t for t in database.get_targets(only_active=False)
                  if t["platform"] == "kindal")
    assert kindal["brand_id"] == brand_id
    assert kindal["url"] == bookmarks_parser.build_consignment_url(
        "kindal", bookmarks_parser.search_term_for_brand(database.get_brand(brand_id))
    )


def test_patch_can_remove_a_platform_and_its_target_is_absent(temp_db):
    """Removing a platform deletes its managed target (absent, not deactivated)."""
    created = body_of(call(app_module.api_create_brand({
        "name": "Loses Kindal", "keyword": "Loses Kindal",
        "platforms": ["mercari", "kindal"],
    })))
    brand_id = created["brand"]["id"]
    assert stored_platforms() == ["kindal", "mercari"]

    body = body_of(call(app_module.api_update_brand(brand_id, {"platforms": ["mercari"]})))
    assert body["brand"]["platforms"] == ["mercari"]
    assert stored_platforms() == ["mercari"]
    assert body["targets"]["removed"] == 1
    assert database.brand_with_counts(database.get_brand(brand_id))["target_count"] == 1, (
        "the count the list shows is honest too, not just the targets table"
    )


def test_patch_removing_a_platform_keeps_a_curated_target_on_it(temp_db):
    """A hand-curated bookmark is not the API's to delete (§T75's rule, unchanged by §T80)."""
    created = body_of(call(app_module.api_create_brand({
        "name": "Curated Kindal", "keyword": "Curated Kindal", "platforms": ["mercari"],
    })))
    brand_id = created["brand"]["id"]
    curated = "https://shop.kind.co.jp/search?q=hand%20picked&sort=number-extra-sort1-descending"
    database.upsert_target(
        url=curated, platform="kindal", label="Hand picked (kindal)", brand_id=brand_id,
    )
    call(app_module.api_update_brand(brand_id, {"platforms": ["mercari", "kindal"]}))
    call(app_module.api_update_brand(brand_id, {"platforms": ["mercari"]}))
    urls = {t["url"] for t in database.get_targets(only_active=False)}
    assert curated in urls, "a curated target survives the platform being turned off"
    assert stored_platforms() == ["kindal", "mercari"]


def test_the_seeder_does_not_add_a_target_on_a_platform_the_brand_excludes(temp_db):
    """The boot path respects the set as well as the API — the DB is the writer's source.

    Without this, a restart would quietly undo a narrowed brand: the seeder walks every
    brand for six consignment stores, so nothing but this check keeps it off them.
    """
    created = body_of(call(app_module.api_create_brand({
        "name": "Off At Boot", "keyword": "Off At Boot", "platforms": ["mercari"],
    })))
    database.delete_brand_targets(created["brand"]["id"])
    summary = bookmarks_parser.seed_consignment_targets(database.get_brands(only_active=False))
    assert database.get_targets(only_active=False) == []
    assert all(counts["added"] == 0 for counts in summary.values())
    assert all(counts.get("off") == 1 for counts in summary.values()), summary
