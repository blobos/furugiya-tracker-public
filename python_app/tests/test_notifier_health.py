"""Does the notifier say when it CANNOT send? (§T95)

The user report, verbatim (2026-11-25):

    *"i just noticed that the webhook was missing so notifications didn't work... i
    reentered it so that's why it's working."*

The measured cause is a gap in the contract, not a user mistake: `alerts/settings.py`'s
`resolve()` calls a channel with **no saved flag** enabled — *"turning something off has to
be an explicit, saved choice"* — and `is_enabled()` never looked at the credential. So a
channel can be `enabled = 1` with an **empty** webhook, the notifier attempts sends that
cannot succeed, and nothing anywhere says so. Measured on the live DB that day:
`notifier.discord.enabled = '1'` beside `notifier.telegram.chat_id = ''` and
`notifier.telegram.enabled = '0'` — three channels, three states, one of them unable to send.

Properties, one per acceptance criterion, each named in the card:

- an **enabled** channel with no credential, or with **one required field** missing, is
  `unconfigured` and names the field (the exact live state: `enabled=1`, `webhook=''`);
- a **disabled** channel with no credential is **quiet** — `state="off"`, not a fault;
- the missing field is **named** in the payload, in the API's own `field`/`label` terms;
- the signal is **derived** from `resolve()` and cannot drift: change the stored value,
  the health changes with it, and nothing stores a copy;
- the **count** (the burger menu's badge) is the enabled-and-unconfigured channels only.

Offline, real SQLite (`app_settings` is the store), no HTTP client — the same shape as
`test_notifier_transports.py`, whose fixtures this module repeats rather than imports so a
change to that card's fixtures cannot silently move this one.

Run from the repo root inside the image: `docker run --rm furugiya-test`.
"""
import asyncio
import json

import pytest

import app as app_module
import config
import database
from alerts import settings as notifier_settings


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    """Every test gets its own SQLite file — `app_settings` is real, not mocked."""
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    return db_file


@pytest.fixture(autouse=True)
def no_ambient_credentials(monkeypatch):
    """A `.env` on the developer's box must not decide what these tests assert."""
    for var in ("DISCORD_WEBHOOK_URL", "NTFY_TOPIC", "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"):
        monkeypatch.delenv(var, raising=False)
        monkeypatch.setattr(config, var, "")


def settings_json():
    """`GET /api/notifier/settings` exactly as the server runs it (the decorator is a no-op)."""
    payload = asyncio.run(app_module.api_get_notifier_settings())
    return payload, json.dumps(payload, ensure_ascii=False)


def disable(*channels):
    """Turn the named channels OFF, so a test can assert on one channel in isolation.

    This is not cosmetic: `resolve()` enables a channel with no saved flag (the pre-§T12
    rule), so a bare test DB has **all three enabled and none configured** — the card's
    own finding, visible as soon as it runs. A test that asserts "only `discord` counts"
    has to say what the other two are, or it is asserting against a different live state.
    """
    for channel in channels:
        database.set_app_setting(f"notifier.{channel}.enabled", "0")


# ---------------------------------------------------------------------------
# 1. The exact live state: enabled=1 with an empty webhook.
# ---------------------------------------------------------------------------
def test_an_enabled_channel_with_no_webhook_reports_not_configured(temp_db):
    # The measured row: `notifier.discord.enabled = '1'` and no webhook anywhere.
    disable("ntfy", "telegram")
    database.set_app_setting("notifier.discord.enabled", "1")

    payload, _ = settings_json()
    discord = payload["channels"]["discord"]

    assert discord["enabled"] is True
    assert discord["configured"] is False
    # The explicit signal — a client must not have to infer it from the two flags above.
    assert discord["health"]["state"] == "unconfigured"
    assert discord["health"]["problem"] == "enabled_without_credential"
    # Rolled up where the badge and the banner read it.
    assert payload["health"]["unconfigured"] == ["discord"]
    assert payload["health"]["unconfigured_count"] == 1


def test_an_enabled_telegram_with_a_token_but_no_chat_id_reports_the_missing_field(temp_db):
    """The second measured row: a *partial* credential is still unable to send.

    Telegram needs both `bot_token` and `chat_id`; `notify_new_listing()` gates on both.
    """
    disable("discord", "ntfy")
    notifier_settings.save_channels(
        {"telegram": {"bot_token": "123456:AAHfakeTokenValue", "enabled": True}}
    )

    payload, _ = settings_json()
    telegram = payload["channels"]["telegram"]["health"]

    assert telegram["state"] == "unconfigured"
    assert [entry["field"] for entry in telegram["missing"]] == ["chat_id"]
    assert payload["health"]["unconfigured"] == ["telegram"]


# ---------------------------------------------------------------------------
# 2. A deliberately disabled channel stays quiet — the whole point of the card.
# ---------------------------------------------------------------------------
def test_a_disabled_channel_with_no_credential_is_not_reported(temp_db):
    # The measured row: `notifier.telegram.enabled = '0'`, `chat_id = ''`, no token.
    disable("discord", "ntfy")
    database.set_app_setting("notifier.telegram.enabled", "0")

    payload, _ = settings_json()
    telegram = payload["channels"]["telegram"]

    assert telegram["enabled"] is False
    assert telegram["health"]["state"] == "off"
    # Not a fault: `problem` and `missing` are empty even though fields are unset.
    assert telegram["health"]["problem"] is None
    assert telegram["health"]["missing"] == []
    # Nothing for a badge or a banner to count (§T95 acceptance e).
    assert payload["health"]["unconfigured"] == []
    assert payload["health"]["unconfigured_count"] == 0


# ---------------------------------------------------------------------------
# 3. The missing field is named, not just counted.
# ---------------------------------------------------------------------------
def test_the_missing_field_is_named_in_the_health_payload(temp_db):
    disable("ntfy", "telegram")
    database.set_app_setting("notifier.discord.enabled", "1")

    payload, text = settings_json()
    health = payload["channels"]["discord"]["health"]

    webhook = notifier_settings.CHANNEL_SPECS["discord"]["fields"]["webhook_url"]
    assert health["missing"] == [{"field": "webhook_url", "label": webhook["label"]}]
    # The words a banner renders come from this payload, not invented by the client.
    assert "webhook_url" in text
    assert "Webhook URL" in text


def test_a_fully_configured_enabled_channel_is_live_with_nothing_missing(temp_db):
    disable("ntfy", "telegram")
    notifier_settings.save_channels({"discord": {"webhook_url": "https://discord.com/api/webhooks/1/tok"}})

    payload, _ = settings_json()
    discord = payload["channels"]["discord"]

    assert discord["health"] == {"state": "live", "problem": None, "missing": []}
    assert payload["health"]["unconfigured_count"] == 0


# ---------------------------------------------------------------------------
# 4. Derived from `resolve()`, never stored — so it cannot drift.
# ---------------------------------------------------------------------------
def test_health_is_derived_and_cannot_drift_from_resolve(temp_db):
    database.set_app_setting("notifier.discord.enabled", "1")
    configured = "https://discord.com/api/webhooks/1/abc"

    # Unconfigured while empty …
    assert notifier_settings.health_for("discord")["state"] == "unconfigured"
    # … and live the moment `resolve()` sees a value. No second store was written.
    notifier_settings.save_channels({"discord": {"webhook_url": configured}})
    assert notifier_settings.health_for("discord")["state"] == "live"
    # … and unconfigured again when the value is cleared back to env (nothing there either).
    notifier_settings.save_channels({"discord": {"webhook_url": ""}})
    assert notifier_settings.health_for("discord")["state"] == "unconfigured"

    # Nothing named `health` is stored: a health key in `app_settings` would be a copy of
    # `resolve()`'s verdict and the only way this card could drift.
    stored_keys = database.get_app_settings("notifier.")
    assert [key for key in stored_keys if "health" in key] == []


def test_health_comes_from_the_same_resolve_call_the_payload_reports(temp_db):
    """The payload's health and a fresh `resolve()` agree — there is one source.

    `health_for()` is handed the `resolve()` result the payload is built from, so this
    asserts the two cannot disagree: what the API says about `telegram` is what `resolve()`
    says about `telegram`, computed independently right after.
    """
    notifier_settings.save_channels({"telegram": {"bot_token": "123:AA", "enabled": True}})

    payload, _ = settings_json()
    resolved = notifier_settings.resolve("telegram")
    missing_now = [
        name for name in notifier_settings.CHANNEL_SPECS["telegram"]["fields"]
        if not (resolved["fields"].get(name) or {}).get("value")
    ]

    health = payload["channels"]["telegram"]["health"]
    assert health["state"] == ("unconfigured" if missing_now else "live")
    assert [entry["field"] for entry in health["missing"]] == missing_now


# ---------------------------------------------------------------------------
# 5. The badge counts only enabled-and-unconfigured channels.
# ---------------------------------------------------------------------------
def test_the_badge_counts_only_enabled_and_unconfigured_channels(temp_db):
    """The live three-channel shape, in one test: 1 of 3 counts.

    `discord` enabled with a webhook → live; `ntfy` enabled, no topic → unconfigured;
    `telegram` disabled, no credentials → off, and it must not be counted.
    """
    notifier_settings.save_channels(
        {
            "discord": {"webhook_url": "https://discord.com/api/webhooks/1/abc", "enabled": True},
            "ntfy": {"enabled": True},
            "telegram": {"enabled": False},
        }
    )

    payload, _ = settings_json()

    assert payload["channels"]["discord"]["health"]["state"] == "live"
    assert payload["channels"]["ntfy"]["health"]["state"] == "unconfigured"
    assert payload["channels"]["telegram"]["health"]["state"] == "off"
    assert payload["health"]["unconfigured"] == ["ntfy"]
    assert payload["health"]["unconfigured_count"] == 1
    # The count is the list's length, by construction — never a second number to disagree.
    assert payload["health"]["unconfigured_count"] == len(payload["health"]["unconfigured"])


def test_two_unconfigured_channels_count_as_two(temp_db):
    notifier_settings.save_channels(
        {"discord": {"enabled": True}, "ntfy": {"enabled": True}, "telegram": {"enabled": False}}
    )

    report = notifier_settings.health_report()

    assert report["unconfigured"] == ["discord", "ntfy"]
    assert report["unconfigured_count"] == 2