"""The notifier contract: transports, masked settings, and the test endpoint (§T12).

Three things have to hold at the API layer, not just inside a helper:

- `GET /api/notifier/settings` never returns a usable secret (acceptance (a));
- `POST /api/notifier/test` reports **the provider's own** error text — a Discord
  401 body must not arrive as a generic 500 or a bare `ok: false` (acceptance (b));
- with nothing saved, the environment variable still drives the transport, so the
  pre-§T12 wiring keeps working (acceptance (c)).

Everything here is offline: `urllib.request.urlopen` is replaced, so the suite never
touches discord.com / ntfy.sh / api.telegram.org. No HTTP client is installed (no
`httpx`), so route coroutines are called directly — FastAPI's decorator returns the
original function, which is the same code path the server runs.

Run from the repo root: `uv run pytest python_app/tests -q`
"""
import asyncio
import io
import json
import urllib.error

import pytest
from fastapi.responses import JSONResponse

import app as app_module
import config
import database
from alerts import notifier, settings as notifier_settings

SECRET = "https://discord.com/api/webhooks/1234567890/AbCdEfGhIjKlMnOpQrStUvWx"
ENV_SECRET = "https://discord.com/api/webhooks/999/envOnlyTokenXYZ"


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


class Recorder:
    """Stands in for `urllib.request.urlopen`: records the call, replays a result."""

    def __init__(self):
        self.calls = []

    def install(self, monkeypatch, response=None, error=None):
        def fake_urlopen(req, timeout=None):
            self.calls.append(
                {
                    "url": req.full_url,
                    "headers": dict(req.header_items()),
                    "data": req.data,
                    "timeout": timeout,
                }
            )
            if error is not None:
                raise error
            return response

        monkeypatch.setattr(notifier.urllib.request, "urlopen", fake_urlopen)
        return self


class FakeResponse:
    def __init__(self, status=200, body=b""):
        self.status = status
        self._body = body

    def read(self):
        return self._body

    def getcode(self):
        return self.status

    def __enter__(self):
        return self

    def __exit__(self, *exc_info):
        return False


def http_error(url, code, body, reason="error"):
    return urllib.error.HTTPError(url, code, reason, {}, io.BytesIO(body.encode("utf-8")))


def settings_json():
    payload = asyncio.run(app_module.api_get_notifier_settings())
    return payload, json.dumps(payload, ensure_ascii=False)


# ---------------------------------------------------------------------------
# (a) GET never returns a secret
# ---------------------------------------------------------------------------
def test_get_settings_masks_the_stored_webhook(temp_db):
    notifier_settings.save_channels({"discord": {"webhook_url": SECRET}})

    payload, text = settings_json()

    # The whole point: the value cannot be read back, not even a fragment of it.
    assert SECRET not in text
    assert "AbCdEfGhIjKlMnOpQrStUvWx" not in text

    field = payload["channels"]["discord"]["fields"]["webhook_url"]
    assert field["value"] == f"{notifier_settings.MASK}{SECRET[-4:]}"
    assert field["value"] != SECRET
    assert field["set"] is True
    assert field["secret"] is True
    assert field["source"] == "settings"


def test_get_settings_keeps_the_chat_id_readable_but_masks_the_token(temp_db):
    notifier_settings.save_channels(
        {"telegram": {"bot_token": "123456:AAHfakeTokenValue", "chat_id": "-1001234567890"}}
    )

    payload, text = settings_json()

    telegram = payload["channels"]["telegram"]
    assert "AAHfakeTokenValue" not in text
    assert telegram["fields"]["bot_token"]["set"] is True
    # A chat id is not a credential, and the UI has to show it to make it editable.
    assert telegram["fields"]["chat_id"]["value"] == "-1001234567890"
    assert telegram["fields"]["chat_id"]["secret"] is False
    assert telegram["configured"] is True


def test_a_short_secret_is_masked_entirely(temp_db):
    """`last four chars` of a 6-character ntfy topic *is* the topic."""
    notifier_settings.save_channels({"ntfy": {"topic": "secret"}})

    field = notifier_settings.public_settings()["channels"]["ntfy"]["fields"]["topic"]

    assert field["value"] == notifier_settings.MASK
    assert field["set"] is True


# ---------------------------------------------------------------------------
# (c) the environment variable is the first-run seed, and env still works
# ---------------------------------------------------------------------------
def test_env_var_answers_when_nothing_is_stored(temp_db, monkeypatch):
    monkeypatch.setenv("DISCORD_WEBHOOK_URL", ENV_SECRET)

    payload, text = settings_json()

    field = payload["channels"]["discord"]["fields"]["webhook_url"]
    assert field["source"] == "env"
    assert field["set"] is True
    assert ENV_SECRET not in text


def test_a_saved_value_beats_the_environment_and_clearing_hands_it_back(temp_db, monkeypatch):
    monkeypatch.setenv("DISCORD_WEBHOOK_URL", ENV_SECRET)

    notifier_settings.save_channels({"discord": {"webhook_url": SECRET}})
    assert notifier_settings.resolve_primary("discord") == (SECRET, "settings")

    # "" means "forget my override", so the env var takes over again.
    notifier_settings.save_channels({"discord": {"webhook_url": ""}})

    assert notifier_settings.resolve_primary("discord") == (ENV_SECRET, "env")


def test_an_echoed_mask_does_not_overwrite_the_stored_secret(temp_db):
    notifier_settings.save_channels({"discord": {"webhook_url": SECRET}})
    masked = notifier_settings.public_settings()["channels"]["discord"]["fields"]["webhook_url"]["value"]

    # A form that posts back what it was shown must not erase the credential.
    result = asyncio.run(
        app_module.api_save_notifier_settings({"discord": {"webhook_url": masked}})
    )

    assert result["channels"]["discord"]["fields"]["webhook_url"]["set"] is True
    assert notifier_settings.resolve_primary("discord") == (SECRET, "settings")


def test_notify_new_listing_still_uses_the_env_webhook(temp_db, monkeypatch):
    """The pre-§T12 path: `worker.py` calls this with no target argument at all."""
    monkeypatch.setenv("DISCORD_WEBHOOK_URL", ENV_SECRET)
    recorder = Recorder().install(monkeypatch, response=FakeResponse(204))

    notifier.notify_new_listing(
        {
            "brand_name": "miharayasuhiro",
            "title": "MA-1 bomber",
            "price": 45000,
            "platform": "mercari",
            "item_url": "https://example.test/x",
        }
    )

    assert [call["url"] for call in recorder.calls] == [ENV_SECRET]
    payload = json.loads(recorder.calls[0]["data"])
    # §T71 moved the clickable text from `brand — platform` to the product title (Discord
    # hyperlinks the embed TITLE, which is the whole reason the notification had no visible
    # link); the brand/platform line is still the first line of the description.
    assert payload["embeds"][0]["title"] == "MA-1 bomber"
    assert payload["embeds"][0]["description"].startswith("**miharayasuhiro — MERCARI**")
    assert payload["embeds"][0]["url"] == "https://example.test/x"


def test_a_disabled_channel_is_not_dispatched(temp_db, monkeypatch):
    monkeypatch.setenv("DISCORD_WEBHOOK_URL", ENV_SECRET)
    recorder = Recorder().install(monkeypatch, response=FakeResponse(204))
    notifier_settings.save_channels({"discord": {"enabled": False}})

    notifier.notify_new_listing({"title": "x", "price": 1, "platform": "mercari"})

    assert recorder.calls == []
    assert notifier_settings.is_enabled("discord") is False


# ---------------------------------------------------------------------------
# (b) `POST /api/notifier/test` carries the provider's own error text
# ---------------------------------------------------------------------------
def test_a_discord_401_arrives_as_the_provider_text_not_a_generic_failure(temp_db, monkeypatch):
    Recorder().install(
        monkeypatch,
        error=http_error(
            SECRET,
            401,
            '{"message": "Invalid Webhook Token", "code": 50027}',
            reason="Unauthorized",
        ),
    )

    result = asyncio.run(
        app_module.api_test_notifier(
            {"channel": "discord", "target": "https://discord.com/api/webhooks/1/bogus"}
        )
    )

    assert result["ok"] is False
    assert result["status"] == 401
    assert result["error"] == "Invalid Webhook Token"
    assert "50027" in result["detail"]
    assert result["target_source"] == "argument"
    # The one-line summary the UI shows carries both the status and the reason.
    assert "HTTP 401" in result["message"] and "Invalid Webhook Token" in result["message"]


def test_a_good_ntfy_target_reports_2xx_and_a_latency(temp_db, monkeypatch):
    recorder = Recorder().install(
        monkeypatch, response=FakeResponse(200, b'{"id":"AbCdEf","time":1700000000}')
    )

    result = asyncio.run(
        app_module.api_test_notifier(
            {"channel": "ntfy", "target": "https://ntfy.sh/furugiya-test-topic"}
        )
    )

    assert result["ok"] is True
    assert result["status"] == 200
    assert isinstance(result["latency_ms"], int) and result["latency_ms"] >= 0
    assert result["error"] is None
    assert recorder.calls[0]["url"] == "https://ntfy.sh/furugiya-test-topic"
    # A bare topic keeps the ntfy.sh default; a full URL is used as given.
    assert recipient_is_test_marker(recorder.calls[0]["data"])


def recipient_is_test_marker(body: bytes) -> bool:
    """The probe message says it is a test, so a human receiving it is not misled."""
    return "🧪 [TEST]" in body.decode("utf-8")


def test_telegram_failure_uses_the_bot_apis_description(temp_db, monkeypatch):
    Recorder().install(
        monkeypatch,
        error=http_error(
            "https://api.telegram.org",
            400,
            '{"ok":false,"error_code":400,"description":"Bad Request: chat not found"}',
        ),
    )

    result = asyncio.run(
        app_module.api_test_notifier(
            {"channel": "telegram", "target": "123:fake", "chat_id": "-100999"}
        )
    )

    assert result["ok"] is False
    assert result["status"] == 400
    assert result["error"] == "Bad Request: chat not found"


def test_a_network_failure_has_no_http_status(temp_db, monkeypatch):
    Recorder().install(
        monkeypatch, error=urllib.error.URLError("Name or service not known")
    )

    result = asyncio.run(
        app_module.api_test_notifier({"channel": "discord", "target": SECRET})
    )

    assert result["ok"] is False
    assert result["status"] is None
    assert "Name or service not known" in result["error"]


def test_an_unconfigured_channel_says_which_variable_is_missing(temp_db):
    result = asyncio.run(app_module.api_test_notifier({"channel": "discord"}))

    assert result["ok"] is False
    assert result["status"] is None
    assert "DISCORD_WEBHOOK_URL" in result["error"]


def test_the_test_endpoint_does_not_persist_the_target_it_was_given(temp_db, monkeypatch):
    Recorder().install(monkeypatch, response=FakeResponse(204))

    asyncio.run(
        app_module.api_test_notifier({"channel": "discord", "target": "https://example.test/hook"})
    )

    assert notifier_settings.resolve_primary("discord") == ("", None)


def test_an_unknown_channel_is_a_400(temp_db):
    response = asyncio.run(app_module.api_test_notifier({"channel": "carrier_pigeon"}))

    assert isinstance(response, JSONResponse)
    assert response.status_code == 400
    assert b"Unknown channel" in response.body


def test_an_unknown_field_is_a_400_not_a_silent_write(temp_db):
    response = asyncio.run(
        app_module.api_save_notifier_settings({"discord": {"webhook": "x"}})
    )

    assert isinstance(response, JSONResponse)
    assert response.status_code == 400
    assert b"no field 'webhook'" in response.body


def test_provider_error_falls_back_to_plain_text():
    assert notifier.provider_error("invalid request: topic name is too long") == (
        "invalid request: topic name is too long"
    )
    assert notifier.provider_error("") == ""