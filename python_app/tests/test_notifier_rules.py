"""The rules engine and the dispatch log (§T18).

Five things have to hold, and each has a section below:

- **(a)** a brand rule filters out every other brand — pinned on the **pure matcher**,
  which is the whole point of `alerts/rules.py` having no I/O;
- **(b)** a price-drop rule fires only past its threshold;
- **(c)** the same listing never notifies twice — the dedupe key lives in
  `notifier_log`, so it survives a process restart, and the test proves it by
  re-reading the DB rather than a module global;
- **(d)** quiet hours suppress the send but **keep the log record**, and do not queue
  the item to fire late;
- **(e)** the four routes work, and `GET /api/notifier/log` shows the dispatch with its
  rule.

Everything is offline. Transports are replaced (`alerts.dispatch._send_one`), so the
suite never touches discord.com / ntfy.sh / api.telegram.org — the same rule §T12's
tests follow. Route coroutines are called directly because no HTTP client is installed;
FastAPI's decorator returns the original function, which is the code path the server
runs.

Run from the repo root: `uv run pytest python_app/tests -q`
"""
import asyncio
import json
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

import pytest
from fastapi.responses import JSONResponse

import app as app_module
import database
from alerts import dispatch, rules, notifier

PYTHON_APP_DIR = Path(__file__).resolve().parents[1]


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    """Every test gets its own SQLite file — the rules and the log are real, not mocked."""
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    return db_file


@pytest.fixture(autouse=True)
def restore_real_transports(monkeypatch):
    """`_send_one` is patched per test; this keeps a leaked patch out of the next one."""
    original = dispatch._send_one
    yield
    monkeypatch.setattr(dispatch, "_send_one", original)


class Sender:
    """Records every transport call and replays a verdict."""

    def __init__(self, ok=True, status=200, error=None, latency_ms=5):
        self.calls = []
        self.ok = ok
        self.status = status
        self.error = error
        self.latency_ms = latency_ms

    def __call__(self, channel, payload, is_price_drop):
        self.calls.append({"channel": channel, "payload": payload, "drop": is_price_drop})
        return notifier.SendResult(
            ok=self.ok,
            channel=channel,
            status=self.status,
            latency_ms=self.latency_ms,
            error=self.error,
        )

    def install(self, monkeypatch):
        monkeypatch.setattr(dispatch, "_send_one", self)
        return self

    @property
    def titles(self):
        return [call["payload"]["title"] for call in self.calls]


def listing(**overrides):
    """A Mercari-shaped listing as `worker.py` builds it for the dispatcher."""
    item = {
        "item_key": "mercari:m1",
        "platform": "mercari",
        "brand_name": "miharayasuhiro",
        "title": "Mihara Yasuhiro graphic tee",
        "price": 9000,
        "item_url": "https://example.com/m1",
        "image_url": "",
        "category": "tops",
        "size": "M",
        "condition": "good",
        "seller_name": "shop-one",
    }
    item.update(overrides)
    return item


def brand_rule(**knobs):
    return {
        "id": 1,
        "trigger": "new_brand_item",
        "enabled": True,
        "channels": [],
        "knobs": {"brands": knobs.pop("brands", "miharayasuhiro"), **knobs},
    }


# ---------------------------------------------------------------------------
# The module is import-clean — the test style the scrapers already establish.
# ---------------------------------------------------------------------------


def test_rules_module_is_import_clean():
    """`alerts.rules` imports nothing from this project and no network module.

    Run in a **fresh interpreter** so the assertion is about this module only: a
    sibling import in the same process (pytest, `conftest`) would otherwise hide the
    fact that `import config` — which creates `data/` at import time — is reachable
    from `alerts/rules.py`. That is exactly the side effect a pure matcher must not
    have.
    """
    script = (
        "import sys;"
        "sys.path.insert(0, {path!r});"
        "before = set(sys.modules);"
        "import alerts.rules as r;"
        "new = {{m for m in set(sys.modules) - before if not m.startswith('alerts')}};"
        "bad = sorted(m for m in new if m.split('.')[0] in "
        "('config', 'database', 'app', 'worker', 'scrapers', 'retention', 'categories'));"
        "net = sorted(m for m in new if m.startswith(('urllib', 'http', 'socket')));"
        # Labelled lines, not bare empties: `str.strip()` on the capture would drop a
        # blank line and shift every assertion by one.
        "print('module=' + r.__name__);"
        "print('project=' + ','.join(bad));"
        "print('network=' + ','.join(net))"
    ).format(path=str(PYTHON_APP_DIR))
    result = subprocess.run(
        [sys.executable, "-c", script], capture_output=True, text=True, timeout=120
    )
    assert result.returncode == 0, result.stderr
    report = dict(line.split("=", 1) for line in result.stdout.strip().splitlines())
    assert report["module"] == "alerts.rules"
    assert report["project"] == "", f"alerts.rules imports project modules: {report['project']}"
    assert report["network"] == "", f"alerts.rules imports network modules: {report['network']}"


def test_matcher_is_pure():
    """Same rule + same event = same decision, and the input rule is not mutated."""
    rule = brand_rule(brands="miharayasuhiro")
    event = rules.ListingEvent(listing=listing(), is_new=True)
    assert rules.match(rule, event).as_dict() == rules.match(rule, event).as_dict()
    assert rule["knobs"]["brands"] == "miharayasuhiro"  # normalisation built a new dict


# ---------------------------------------------------------------------------
# (a) a brand rule filters out every other brand
# ---------------------------------------------------------------------------


def test_brand_rule_dispatches_only_for_its_brand():
    rule = brand_rule(brands="miharayasuhiro")

    matched = rules.match(
        rule, rules.ListingEvent(listing=listing(brand_name="miharayasuhiro"), is_new=True)
    )
    assert matched.dispatch is True
    assert matched.trigger == "new_brand_item"

    rejected = rules.match(
        rule, rules.ListingEvent(listing=listing(brand_name="Yohji Yamamoto"), is_new=True)
    )
    assert rejected.dispatch is False
    assert "not in this rule's brand list" in rejected.reason


def test_brand_rule_matches_case_and_whitespace_insensitively():
    """The label a scraper stores and the label a user types rarely agree (§T16)."""
    rule = brand_rule(brands="Yohji  Yamamoto, miharayasuhiro")
    event = rules.ListingEvent(listing=listing(brand_name="YOHJI YAMAMOTO"), is_new=True)
    assert rules.match(rule, event).dispatch is True


def test_brand_rule_with_no_brands_matches_every_brand():
    event = rules.ListingEvent(listing=listing(brand_name="anything at all"), is_new=True)
    assert rules.match(brand_rule(brands=""), event).dispatch is True


def test_disabled_rule_never_dispatches():
    rule = dict(brand_rule(), enabled=False)
    decision = rules.match(rule, rules.ListingEvent(listing=listing(), is_new=True))
    assert decision.dispatch is False
    assert decision.reason == "rule is disabled"


def test_unknown_trigger_never_dispatches():
    """A rule saved by a newer build cannot be evaluated, so it must not fire."""
    rule = {"id": 9, "trigger": "from_the_future", "enabled": True}
    decision = rules.match(rule, rules.ListingEvent(listing=listing(), is_new=True))
    assert decision.dispatch is False
    assert "not supported by this build" in decision.reason


def test_evaluate_returns_only_eligible_decisions():
    """A rule that did not match is not logged — the log is news, not noise."""
    brand = brand_rule(brands="miharayasuhiro")
    other = brand_rule(brands="raf simons")
    other["id"] = 2
    decisions = rules.evaluate(
        [brand, other], rules.ListingEvent(listing=listing(), is_new=True)
    )
    assert [d.rule_id for d in decisions] == [1]


# ---------------------------------------------------------------------------
# (b) a price-drop rule fires only past its threshold
# ---------------------------------------------------------------------------


def price_drop_rule(**knobs):
    return {"id": 3, "trigger": "price_drop", "enabled": True, "channels": [], "knobs": knobs}


def drop(old_price, price=8000, **overrides):
    return rules.ListingEvent(
        listing=listing(price=price, **overrides), is_price_drop=True, old_price=old_price
    )


def test_price_drop_below_the_yen_threshold_does_not_fire():
    rule = price_drop_rule(min_drop_yen=3000)
    decision = rules.match(rule, drop(old_price=10000))  # ¥2,000 drop
    assert decision.dispatch is False
    assert "under the ¥3,000 minimum" in decision.reason


def test_price_drop_at_or_past_the_yen_threshold_fires():
    rule = price_drop_rule(min_drop_yen=3000)
    assert rules.match(rule, drop(old_price=11000)).dispatch is True  # exactly ¥3,000
    assert rules.match(rule, drop(old_price=15000)).dispatch is True  # ¥7,000


def test_price_drop_percentage_threshold_is_honoured():
    rule = price_drop_rule(min_drop_pct=40)
    assert rules.match(rule, drop(old_price=10000)).dispatch is False  # 20%
    assert rules.match(rule, drop(old_price=15000)).dispatch is True  # 46.7%


def test_price_drop_with_no_threshold_fires_on_any_drop():
    assert rules.match(price_drop_rule(), drop(old_price=8001)).dispatch is True


def test_price_drop_rule_ignores_a_listing_that_got_more_expensive():
    decision = rules.match(
        price_drop_rule(min_drop_yen=1), rules.ListingEvent(listing=listing(), old_price=None)
    )
    assert decision.dispatch is False
    assert decision.reason == "listing did not get cheaper"


def test_price_drop_thresholds_are_anded_when_both_are_filled():
    """Filling both halves means "past both"; the ¥ half alone is not enough."""
    rule = price_drop_rule(min_drop_yen=1000, min_drop_pct=50)
    # ¥2,000 off ¥10,000 = 20%: past the ¥ half, short of the % half.
    decision = rules.match(rule, drop(old_price=10000))
    assert decision.dispatch is False
    assert "under the 50% minimum" in decision.reason


def test_the_rendered_price_is_human_formatted():
    """The payload is the message (§T19 renders it), so no raw floats may leak.

    `render()` is the single source the log stores and the preview displays; a
    `-21.25%` here would show up verbatim in a Discord embed.
    """
    payload = rules.render(price_drop_rule(), drop(old_price=24000, price=18900))
    assert payload["price_str"] == "~~¥24,000~~ ➔ ¥18,900 (saved ¥5,100, -21.2%)"
    assert payload["headline"].startswith("🚨 [PRICE DROP] [MERCARI] miharayasuhiro")
    assert payload["brand_name"] == "miharayasuhiro"
    assert payload["item_url"] == "https://example.com/m1"


def test_an_ordinary_new_item_renders_no_strikethrough():
    payload = rules.render(brand_rule(), rules.ListingEvent(listing=listing(), is_new=True))
    assert payload["price_str"] == "¥9,000"
    assert payload["headline"].startswith("✨ [NEW ARRIVAL] [MERCARI] miharayasuhiro")


# ---------------------------------------------------------------------------
# (c) the same listing never notifies twice
# ---------------------------------------------------------------------------


def test_first_dispatch_is_logged_and_sent(temp_db, monkeypatch):
    sender = Sender().install(monkeypatch)
    database.upsert_notifier_rule(brand_rule())

    written = dispatch.dispatch_listing_event(listing(), is_new=True)

    assert len(written) == len(dispatch.CHANNELS)
    assert sorted(call["channel"] for call in sender.calls) == sorted(dispatch.CHANNELS)
    logged = database.get_notifier_log(limit=50)
    assert {row["status"] for row in logged} == {"sent"}
    assert {row["trigger"] for row in logged} == {"new_brand_item"}
    assert all(row["ok"] and not row["suppressed"] for row in logged)


def test_the_same_listing_never_notifies_twice(temp_db, monkeypatch):
    """Re-running a scan over the same listing writes **zero** new rows and sends nothing."""
    sender = Sender().install(monkeypatch)
    database.upsert_notifier_rule(brand_rule())

    dispatch.dispatch_listing_event(listing(), is_new=True)
    sends_after_first = len(sender.calls)

    written = dispatch.dispatch_listing_event(listing(), is_new=True)

    assert written == []
    assert len(sender.calls) == sends_after_first, "a deduped item must not be re-sent"
    assert database.count_notifier_log() == sends_after_first


def test_dedupe_key_lives_in_the_log_not_in_memory(temp_db, monkeypatch):
    """The claim is a UNIQUE column, so the next process sees it too.

    Simulated by asserting against a fresh connection rather than any in-process state:
    the dispatcher holds none, which is exactly why a restart cannot re-notify.
    """
    Sender().install(monkeypatch)
    rule = database.upsert_notifier_rule(brand_rule())
    event = rules.ListingEvent(listing=listing(), is_new=True)
    dispatch.dispatch_listing_event(listing(), is_new=True, rule_list=[rule])

    for channel in dispatch.CHANNELS:
        assert database.notifier_dispatch_exists(
            f"{rules.dedupe_key(rule['id'], event)}:{channel}"
        )
    assert database.get_notifier_log(limit=1)[0]["payload"]["item_key"] == "mercari:m1"


def test_a_different_rule_may_notify_the_same_listing(temp_db, monkeypatch):
    """Dedupe is per (rule, item): a keyword rule is separate news from a brand rule."""
    sender = Sender().install(monkeypatch)
    database.upsert_notifier_rule(brand_rule())
    dispatch.dispatch_listing_event(listing(), is_new=True)
    first = len(sender.calls)

    database.upsert_notifier_rule(
        {
            "trigger": "title_keywords",
            "enabled": True,
            "channels": ["ntfy"],
            "knobs": {"include": "graphic tee"},
        }
    )
    dispatch.dispatch_listing_event(listing(), is_new=True)

    assert len(sender.calls) == first + 1
    assert sender.calls[-1]["channel"] == "ntfy"
    assert database.count_notifier_log() == first + 1


def test_a_disabled_rule_writes_nothing(temp_db, monkeypatch):
    sender = Sender().install(monkeypatch)
    database.upsert_notifier_rule(dict(brand_rule(), enabled=False))

    written = dispatch.dispatch_listing_event(listing(), is_new=True)

    assert written == []
    assert sender.calls == []
    assert database.count_notifier_log() == 0


def test_rule_channel_routing_is_respected(temp_db, monkeypatch):
    sender = Sender().install(monkeypatch)
    database.upsert_notifier_rule(dict(brand_rule(), channels=["ntfy"]))

    written = dispatch.dispatch_listing_event(listing(), is_new=True)

    assert [row["channel"] for row in written] == ["ntfy"]
    assert [call["channel"] for call in sender.calls] == ["ntfy"]


def test_a_brand_rule_sends_nothing_for_another_brand(temp_db, monkeypatch):
    """(a) end to end: the rejection also means no transport call and no log row."""
    sender = Sender().install(monkeypatch)
    database.upsert_notifier_rule(brand_rule(brands="miharayasuhiro"))

    written = dispatch.dispatch_listing_event(
        listing(item_key="mercari:m2", brand_name="Raf Simons"), is_new=True
    )

    assert written == []
    assert sender.calls == []
    assert database.count_notifier_log() == 0


def test_transport_failure_is_logged_with_the_providers_own_text(temp_db, monkeypatch):
    """"sent" must be impossible when Discord answered 401 (§T12's whole lesson)."""
    Sender(ok=False, status=401, error="Invalid Webhook Token").install(monkeypatch)
    database.upsert_notifier_rule(dict(brand_rule(), channels=["discord"]))

    written = dispatch.dispatch_listing_event(listing(), is_new=True)

    assert written[0]["status"] == "failed"
    stored = database.get_notifier_log(limit=1)[0]
    assert stored["ok"] is False
    assert stored["http_status"] == 401
    assert stored["error"] == "Invalid Webhook Token"


# ---------------------------------------------------------------------------
# (d) quiet hours suppress the send but keep the log record
# ---------------------------------------------------------------------------


def all_day_quiet_hours():
    """A window in force whenever the test runs, whatever the host's clock says."""
    return {"enabled": True, "start": "00:00", "end": "23:59"}


def test_quiet_hours_suppress_dispatch_without_losing_the_log(temp_db, monkeypatch):
    sender = Sender().install(monkeypatch)
    database.upsert_notifier_rule(
        dict(brand_rule(), quiet_hours=all_day_quiet_hours(), channels=["discord"])
    )

    written = dispatch.dispatch_listing_event(listing(), is_new=True)

    assert sender.calls == [], "quiet hours must not send"
    assert len(written) == 1
    stored = database.get_notifier_log(limit=1)[0]
    assert stored["suppressed"] is True
    assert stored["ok"] is False
    assert stored["status"] == "suppressed"
    assert "quiet hours" in stored["reason"]
    # The payload is kept, so the log shows exactly what would have gone out.
    assert stored["payload"]["title"] == "Mihara Yasuhiro graphic tee"


def test_a_suppressed_item_does_not_fire_later(temp_db, monkeypatch):
    """Suppress, do not queue (§T18): once quiet hours end the item is not owed a push."""
    sender = Sender().install(monkeypatch)
    rule = database.upsert_notifier_rule(
        dict(brand_rule(), quiet_hours=all_day_quiet_hours(), channels=["discord"])
    )
    dispatch.dispatch_listing_event(listing(), is_new=True, rule_list=[rule])

    # Quiet hours over: same item, same rule, no suppression this time.
    awake = dict(rule, quiet_hours={"enabled": False})
    written = dispatch.dispatch_listing_event(listing(), is_new=True, rule_list=[awake])

    assert written == []
    assert sender.calls == []


def test_quiet_hours_do_not_change_the_match_itself():
    """The matcher still reports "matched", so the log can say *why* nothing arrived."""
    rule = dict(brand_rule(), quiet_hours=all_day_quiet_hours())
    decision = rules.match(rule, rules.ListingEvent(listing=listing(), is_new=True))
    assert decision.dispatch is False
    assert decision.suppressed is True
    assert decision.quiet_hours is True
    assert decision.payload["item_key"] == "mercari:m1"


def test_quiet_hours_are_evaluated_in_jst():
    """22:00–08:00 JST is 13:00–23:00 UTC; 15:00 UTC is 00:00 JST, inside the window."""
    window = {"enabled": True, "start": "22:00", "end": "08:00"}
    assert rules.in_quiet_hours(window, datetime(2026, 11, 5, 15, 0, tzinfo=timezone.utc))
    # 03:00 UTC = 12:00 JST: outside.
    assert not rules.in_quiet_hours(window, datetime(2026, 11, 5, 3, 0, tzinfo=timezone.utc))


def test_a_zero_width_quiet_window_is_empty_not_all_day():
    window = {"enabled": True, "start": "22:00", "end": "22:00"}
    assert rules.in_quiet_hours(window, datetime(2026, 11, 5, 13, 0, tzinfo=timezone.utc)) is False


def test_quiet_hours_disabled_does_not_suppress():
    rule = dict(brand_rule(), quiet_hours={"enabled": False, "start": "00:00", "end": "23:59"})
    decision = rules.match(rule, rules.ListingEvent(listing=listing(), is_new=True))
    assert decision.dispatch is True
    assert decision.suppressed is False


# ---------------------------------------------------------------------------
# (e) the four routes
# ---------------------------------------------------------------------------


def call(coro):
    """Run a route coroutine — FastAPI's decorator returns the plain function."""
    return asyncio.run(coro)


def test_get_rules_is_an_empty_matrix_with_the_trigger_vocabulary(temp_db):
    answer = call(app_module.api_get_notifier_rules())
    assert answer["rules"] == []  # a real "no rules yet", not a missing endpoint
    assert [t["trigger"] for t in answer["triggers"]] == list(rules.TRIGGERS)
    assert answer["supported"] == list(rules.TRIGGERS)


def test_post_rules_saves_the_matrix_and_get_reads_it_back(temp_db):
    posted = call(
        app_module.api_save_notifier_rules(
            {
                "rules": [
                    {
                        "trigger": "new_brand_item",
                        "enabled": True,
                        "channels": ["discord", "ntfy"],
                        "knobs": {"brands": "miharayasuhiro, Yohji Yamamoto"},
                        "quiet_hours": {"start": "23:00", "end": "07:00"},
                    },
                    {"trigger": "price_drop", "enabled": False, "knobs": {"min_drop_yen": 5000}},
                ]
            }
        )
    )
    assert len(posted["rules"]) == 2
    assert all(rule["id"] for rule in posted["rules"])
    assert posted["saved"] == [rule["id"] for rule in posted["rules"]]

    read_back = call(app_module.api_get_notifier_rules())["rules"]
    assert [r["trigger"] for r in read_back] == ["new_brand_item", "price_drop"]
    assert read_back[0]["channels"] == ["discord", "ntfy"]
    assert read_back[0]["knobs"]["brands"] == "miharayasuhiro, Yohji Yamamoto"
    assert read_back[0]["quiet_hours"] == {
        "enabled": True,
        "start": "23:00",
        "end": "07:00",
        "tz": "Asia/Tokyo",
    }
    assert read_back[1]["enabled"] is False


def test_post_rules_deletes_rows_the_document_leaves_out(temp_db):
    """The matrix is a document (§T19 sends it whole): a removed row must disappear."""
    first = call(
        app_module.api_save_notifier_rules({"rules": [{"trigger": "new_brand_item"}, {"trigger": "price_drop"}]})
    )
    keep = first["rules"][0]
    call(app_module.api_save_notifier_rules({"rules": [keep]}))
    remaining = call(app_module.api_get_notifier_rules())["rules"]
    assert [r["id"] for r in remaining] == [keep["id"]]


def test_post_rules_rejects_an_unknown_trigger_with_t12_error_style(temp_db):
    answer = call(app_module.api_save_notifier_rules({"rules": [{"trigger": "nope"}]}))
    assert isinstance(answer, JSONResponse)
    assert answer.status_code == 400
    body = json.loads(answer.body)
    assert "unknown trigger 'nope'" in body["error"]
    assert body["supported"] == list(rules.TRIGGERS)
    assert call(app_module.api_get_notifier_rules())["rules"] == []


def test_post_rules_rejects_a_non_object_body(temp_db):
    answer = call(app_module.api_save_notifier_rules({"nope": True}))
    assert answer.status_code == 400


def test_saving_an_empty_matrix_does_not_delete_existing_rules(temp_db):
    """§T48: an empty document is refused unless it says, out loud, that it means it.

    The matrix is a *document* (§T18/§T19): the whole array comes back on every save, so a
    row the document omits is deleted — that behaviour is correct and stays. What was wrong
    is the one case where the document omits **everything**: a tab that posts before
    `GET /api/notifier/rules` has answered, a retry after a failed refresh, a double submit,
    or an accidental Save on an empty matrix all sent `{"rules": []}` and silently wiped the
    user's whole notification setup. The symptom arrives days later as an absence of
    notifications, which is the failure mode §T35 was written about.

    So an empty document is an *unconfirmed* clear and must be refused with a 4xx, leaving
    every row in place; only `confirm_clear: true` performs it. Both halves are asserted,
    because a guard that also refuses the confirmed clear would have made clearing
    impossible rather than explicit.
    """
    call(app_module.api_save_notifier_rules({"rules": [{"trigger": "new_brand_item"}, {"trigger": "price_drop"}]}))
    before = call(app_module.api_get_notifier_rules())["rules"]
    assert len(before) == 2  # the seed really happened, so "still there" means something

    refused = call(app_module.api_save_notifier_rules({"rules": []}))

    assert isinstance(refused, JSONResponse), "an empty document must be refused, not accepted"
    assert 400 <= refused.status_code < 500
    body = json.loads(refused.body)
    assert "confirm_clear" in body["error"], "the refusal must name the flag that performs it"
    assert body["supported"] == list(rules.TRIGGERS)  # §T12's error shape, as the other 4xx use

    after = call(app_module.api_get_notifier_rules())["rules"]
    assert [r["id"] for r in after] == [r["id"] for r in before], "a refused clear must delete nothing"

    cleared = call(app_module.api_save_notifier_rules({"rules": [], "confirm_clear": True}))

    assert not isinstance(cleared, JSONResponse), "the confirmed clear must be accepted"
    assert call(app_module.api_get_notifier_rules())["rules"] == []


def test_delete_rule_removes_it_and_404s_the_second_time(temp_db):
    saved = call(app_module.api_save_notifier_rules({"rules": [{"trigger": "new_brand_item"}]}))
    rule_id = saved["rules"][0]["id"]

    deleted = call(app_module.api_delete_notifier_rule(id=rule_id))
    assert deleted["deleted"] == rule_id
    assert deleted["rules"] == []

    again = call(app_module.api_delete_notifier_rule(id=rule_id))
    assert again.status_code == 404


def test_delete_rule_without_an_id_is_a_400(temp_db):
    assert call(app_module.api_delete_notifier_rule()).status_code == 400


def test_get_log_shows_the_dispatch_with_its_rule(temp_db, monkeypatch):
    """(e): the log names the rule and trigger that produced each message."""
    Sender().install(monkeypatch)
    saved = call(
        app_module.api_save_notifier_rules(
            {"rules": [dict(brand_rule(), channels=["ntfy"], quiet_hours={})]}
        )
    )
    rule_id = saved["rules"][0]["id"]

    dispatch.dispatch_listing_event(listing(), is_new=True)

    answer = call(app_module.api_get_notifier_log(limit=10))
    assert answer["total"] == 1
    assert answer["entries"] == answer["log"]  # both read shapes §T19 accepts
    entry = answer["entries"][0]
    assert entry["rule_id"] == rule_id
    assert entry["trigger"] == "new_brand_item"
    assert entry["channel"] == "ntfy"
    assert entry["status"] == "sent"
    assert entry["item_key"] == "mercari:m1"
    assert entry["brand_name"] == "miharayasuhiro"
    assert entry["title"] == "Mihara Yasuhiro graphic tee"
    assert entry["created_at"]
    assert database.get_notifier_rule(rule_id)["trigger"] == "new_brand_item"


def test_get_log_filters_by_status_so_suppressed_rows_are_findable(temp_db, monkeypatch):
    Sender().install(monkeypatch)
    call(
        app_module.api_save_notifier_rules(
            {
                "rules": [
                    dict(brand_rule(), channels=["discord"], quiet_hours=all_day_quiet_hours())
                ]
            }
        )
    )
    dispatch.dispatch_listing_event(listing(), is_new=True)

    suppressed = call(app_module.api_get_notifier_log(limit=10, status="suppressed"))
    assert suppressed["total"] == 1
    assert suppressed["entries"][0]["suppressed"] is True
    assert call(app_module.api_get_notifier_log(limit=10, status="sent"))["total"] == 0


def test_get_log_is_empty_on_a_fresh_install(temp_db):
    answer = call(app_module.api_get_notifier_log())
    assert answer == {"entries": [], "log": [], "total": 0}