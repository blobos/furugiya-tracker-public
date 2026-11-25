"""The `brands` knob round trip: what the picker stores is what the matcher must match (§T55).

Reported symptom (2026-11-11): *"i'm getting notification through test, but not getting real
notifications, specifically new item in brands, i haven't tested the other ones yet."*

The diagnosis was that the notification path was **working**. Rule id 4 existed, enabled, on
`discord`, its `knobs.brands` held four brands the sweep had produced, and it had fired —
`notifier_log` 851, `status` `sent`, `http_status` 204, `dedupe_key`
`rule:4:trefac:4521906:discord`. Seven scans produced 2,460 new listings and exactly **one** of
them carried one of those four brands, so one match was one notification.
`_brand_selected()` folds both sides (`_fold()`), so a display spelling and its
case variants are already one brand to it.

What that leaves is the *input*: a free-text field, where a truncated spelling, a trailing
space or a stray `!` is stored happily and matches nothing, silently. §T55 replaces it with a checkbox picker sourced
from the `brands` table and adds an escape hatch for a brand the catalogue has not got yet.

This module pins the **server half** of that contract, on the real code:

1. a picked brand is stored and matches a real listing of that brand — `rule.match()` and
   `_brand_selected()` directly, because that is the function the worker dispatches through;
2. a free-text brand that is not in the catalogue is still accepted **and still matches**,
   which is what makes the escape hatch a feature rather than a nicer-looking trap;
3. a selected brand that the catalogue no longer carries is *reported*, not dropped: the
   stored value keeps it, and the row can name it.

The client half (the picker's pure functions — options from `/api/brands`, the search box,
`brandsFromPicker`'s "nothing selected is an absent knob") is pinned by
`src/utils/brandPicker.test.ts` in the `check` gate. No network, no live DB.

Run from the repo root: `uv run pytest python_app/tests -q`
"""
from typing import Any, Dict, List, Optional

import pytest

import app as app_module
import database
from alerts import rules
from bookmarks_parser import MASTER_CATALOG

#: The number of brands rule id 4 held on the live DB when the card was written, and
#: the same shape of list over curated rows: two multi-word, two single-word.
LIVE_RULE_BRANDS = ["Beautiful People", "Mihara Yasuhiro", "Yohji Yamamoto", "Comme des Garçons"]


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    """A per-test SQLite file, so the round trip goes through the real tables."""
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    return db_file


def _catalogue() -> List[Dict[str, Any]]:
    """`database.get_brands()`'s shape, built from the shipped catalogue."""
    return [
        {
            "id": index,
            "name": entry["name"],
            "japanese_name": entry.get("japanese_name") or "",
            "keyword": entry.get("keyword") or "",
            "aliases": entry.get("aliases") or "",
        }
        for index, entry in enumerate(MASTER_CATALOG, start=1)
    ]


def _stored_listing(item_key: str, brand_name: str, platform: str = "trefac") -> Dict[str, Any]:
    """A listing row as `worker.py` stores it (§T52: under the catalogue's spelling)."""
    return {
        "item_key": item_key,
        "platform": platform,
        "brand_name": brand_name,
        "title": f"{brand_name} denim sarouel",
        "price": 18000,
        "item_url": f"https://example.test/{item_key}",
    }


def _event(listing: Dict[str, Any]):
    return rules.ListingEvent(listing=listing, is_new=True)


def _brand_rule(brands: Optional[List[str]], rule_id: int = 4) -> Dict[str, Any]:
    """A `new_brand_item` rule shaped exactly like `GET /api/notifier/rules` returns it."""
    return {
        "id": rule_id,
        "trigger": "new_brand_item",
        "enabled": True,
        "channels": ["discord"],
        "dedupe_hours": 0,
        "knobs": {"brands": brands} if brands is not None else {},
    }

def _python_brand_candidates(text: str, catalogue: List[Dict[str, Any]]) -> List[str]:
    """`scrapers.base.brand_candidates()` — the server's "is this a catalogue brand?" answer."""
    from scrapers.base import brand_candidates

    return brand_candidates(text, catalogue)


# ---------------------------------------------------------------------------
# 1. test_a_brand_selected_in_the_picker_is_stored_and_matches_a_row
#
#    The chain the card exists for: pick a catalogue brand → the knob holds it → the
#    worker's matcher fires for a real listing of that brand. Each link is asserted, so a
#    break in the middle is attributable.
# ---------------------------------------------------------------------------


def test_a_brand_selected_in_the_picker_is_stored_and_matches_a_row(temp_db):
    options = [row["name"] for row in _catalogue()]

    # A) the picker offers the catalogue's own spelling: "Mihara Yasuhiro" is a tickable
    #    option, and it is spelled the way a stored row is filed (§T52) — that is what
    #    makes it useful.
    picked = next((name for name in options if name.lower() == "mihara yasuhiro"), None)
    assert picked is not None, "the catalogue must offer the brand a stored row is filed under"

    # B) pick it, post the matrix, read it back — the round trip through the real table.
    database.replace_notifier_rules([_brand_rule([picked])])
    stored = database.get_notifier_rules()
    assert len(stored) == 1
    # Stored verbatim: no lower-casing, no catalogue re-resolution. Case is the server's job.
    assert stored[0]["knobs"]["brands"] == [picked]

    # C) the dispatcher's own matcher fires for a real listing of that brand...
    match = rules.match(stored[0], _event(_stored_listing("trefac:4521906", picked)))
    assert match.dispatch is True, match.reason
    # ...and `_brand_selected()` — the function the report was blamed on — says so directly.
    assert rules._brand_selected(stored[0], _event(_stored_listing("trefac:1", picked))) is True

    # D) …and for nothing else. One match is one notification, which is what the live log
    #    showed: log 851 carried one of the rule's brands and that sweep had exactly one
    #    of them.
    other = rules.match(stored[0], _event(_stored_listing("trefac:2", "Beautiful People")))
    assert other.dispatch is False
    assert "is not in this rule's brand list" in other.reason


def test_the_catalogue_spelling_survives_being_stored_in_another_case(temp_db):
    """A display spelling and its case variants are one brand: `_brand_selected()` folds.

    That is why the picker stores what it selects without transformation — the matcher, not
    the client, owns case. The live rule 4 holds the lower-case spelling and must match rows
    filed under the display spelling (which §T52 is progressively rewriting the table to).
    """
    rule = _brand_rule(["mihara yasuhiro"])
    assert rules.match(rule, _event(_stored_listing("k:1", "Mihara Yasuhiro"))).dispatch is True
    assert rules.match(rule, _event(_stored_listing("k:2", "MIHARA YASUHIRO"))).dispatch is True
    assert rules.match(rule, _event(_stored_listing("k:3", "mihara yasuhiro"))).dispatch is True
    # A different brand that merely *contains* the letters is still a different brand.
    assert rules.match(rule, _event(_stored_listing("k:4", "Mihara Yasuhiro crew"))).dispatch is False


def test_the_live_knob_matches_exactly_the_brands_it_listed(temp_db):
    """Rule id 4 as stored on 2026-11-11, replayed against the brands it listed and the
    ones the sweep actually produced."""
    database.replace_notifier_rules([_brand_rule(LIVE_RULE_BRANDS)])
    rule = database.get_notifier_rules()[0]
    fired = []
    for brand in LIVE_RULE_BRANDS + ["Unwatched Label", "Another Label", "Unresolved"]:
        decision = rules.match(rule, _event(_stored_listing(f"k:{brand}", brand)))
        if decision.dispatch:
            fired.append(brand)
    assert fired == LIVE_RULE_BRANDS


# ---------------------------------------------------------------------------
# 2. test_a_free_text_brand_not_in_the_catalogue_is_still_accepted
#
#    The escape hatch. A picker with no free-text door becomes a new kind of trap: a brand
#    added to a shop but not yet to the catalogue could not be watched at all.
# ---------------------------------------------------------------------------


def test_a_free_text_brand_not_in_the_catalogue_is_still_accepted(temp_db):
    catalogue_names = {row["name"] for row in _catalogue()}
    unwatched = "A Label Not Scraped Yet"
    assert unwatched not in catalogue_names, "the fixture brand must really be absent"

    # A) the API accepts it — nothing rejects an unknown spelling.
    database.replace_notifier_rules([_brand_rule([unwatched])])
    stored = database.get_notifier_rules()
    assert stored[0]["knobs"]["brands"] == [unwatched]

    # B) and the matcher honours it: the day that brand's first row lands, the rule fires.
    decision = rules.match(stored[0], _event(_stored_listing("trefac:9", unwatched)))
    assert decision.dispatch is True, decision.reason
    assert rules._brand_selected(stored[0], _event(_stored_listing("x:9", unwatched))) is True

    # C) it mixes with catalogue brands without disturbing them.
    database.replace_notifier_rules([_brand_rule([unwatched, "Mihara Yasuhiro"])])
    stored = database.get_notifier_rules()
    assert stored[0]["knobs"]["brands"] == [unwatched, "Mihara Yasuhiro"]
    assert rules.match(stored[0], _event(_stored_listing("x:a", "Mihara Yasuhiro"))).dispatch is True


# ---------------------------------------------------------------------------
# 3. test_a_selected_brand_missing_from_the_catalogue_is_reported_not_dropped
#
#    A rule can reference a brand the catalogue no longer carries (renamed, retired, or a
#    typo typed through the escape hatch). It will never match. The one thing that must not
#    happen is for the value to disappear from the rule, because then nothing on screen
#    explains the silence.
# ---------------------------------------------------------------------------


def test_a_selected_brand_missing_from_the_catalogue_is_reported_not_dropped(temp_db):
    catalogue = _catalogue()
    catalogue_names = {row["name"] for row in catalogue}
    gone = "Discontinued Label"
    assert gone not in catalogue_names

    database.replace_notifier_rules([_brand_rule([gone, "Mihara Yasuhiro"])])
    stored = database.get_notifier_rules()

    # A) not dropped: the value is the one that was posted, in order.
    assert stored[0]["knobs"]["brands"] == [gone, "Mihara Yasuhiro"]

    # B) …and it is reportable. `brand_candidates()` is the server's "is this a catalogue
    #    brand?" answer and an empty list is exactly what the picker renders struck through.
    assert _python_brand_candidates(gone, catalogue) == []
    assert _python_brand_candidates("Mihara Yasuhiro", catalogue) == ["Mihara Yasuhiro"]

    # C) the honest consequence. `_brand_selected()` compares the **stored string**, not the
    #    catalogue, so an unknown entry is not inert: once a row is filed under that name it
    #    fires. What "never matched" means is the period before any such row exists — which
    #    is the whole of a rule whose brand the catalogue has dropped, and every € of the
    #    silence the report describes.
    assert rules.match(stored[0], _event(_stored_listing("x:1", gone))).dispatch is True
    assert rules.match(stored[0], _event(_stored_listing("x:3", "Beautiful People"))).dispatch is False
    # …and the known one on the same rule fires throughout, so the rule is not dead as a
    # whole: a dropped entry costs its own matches, never the rest of the rule.
    assert rules.match(stored[0], _event(_stored_listing("x:2", "Mihara Yasuhiro"))).dispatch is True


def test_an_unresolved_brand_row_is_still_reachable_by_its_rule(temp_db):
    """§T52 files unmappable rows under `Unresolved`, and a rule listing it matches them.

    That is the one *deliberate* unknown entry: it is a real stored `brand_name`, so it is a
    brand to `_brand_selected()` even though no `brands` row carries it. The picker shows it
    as unknown and the rule still works — the behaviour acceptance (d) protects.
    """
    from scrapers.base import UNRESOLVED_BRAND

    rule = _brand_rule([UNRESOLVED_BRAND])
    decision = rules.match(rule, _event(_stored_listing("x:u", UNRESOLVED_BRAND)))
    assert decision.dispatch is True, decision.reason