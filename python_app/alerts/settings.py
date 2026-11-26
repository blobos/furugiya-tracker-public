"""Notifier channel configuration — the storage layer behind §T12.

Why this exists: `alerts/notifier.py` used to read `config.DISCORD_WEBHOOK_URL` and
friends **at import time**, so changing a webhook meant editing `.env` and
restarting the container, and a "Test" button could not exist at all — a test has
to send to a value that is not saved anywhere yet.

Two rules decide everything here:

1. **Precedence is DB → env.** The first run has no setting, so the environment
   variable answers (the pre-§T12 behaviour, backwards compatible by construction);
   once a value is saved it wins until it is cleared with `""`. That is the
   recommendation §T12 asked for: env is a *seed*, not a permanent authority.
2. **A secret never leaves in clear.** `public_settings()` is the only shape the API
   returns and it carries `mask()`ed values plus `set`/`source`, so a client can
   show "••••4f2a · from .env" without being able to read the credential back. Saving
   therefore has to tolerate the mask being echoed (see `save_channels`).

Every read hits `app_settings` at *call* time — no caching — because that is what
makes a saved credential take effect without a restart.
"""
import os
from typing import Any, Dict, Iterable, Optional, Tuple

import config
import database

# One entry per channel the transports know. `env` is the seed variable, `secret`
# decides whether the read path masks it, `label` is what the §T19 form renders.
CHANNEL_SPECS: Dict[str, Dict[str, Any]] = {
    "discord": {
        "label": "Discord webhook",
        "fields": {
            "webhook_url": {
                "label": "Webhook URL",
                "env": "DISCORD_WEBHOOK_URL",
                "secret": True,
            },
        },
    },
    "ntfy": {
        "label": "ntfy push",
        "fields": {
            "topic": {
                "label": "Topic (or a full https://ntfy.sh/<topic> URL)",
                "env": "NTFY_TOPIC",
                "secret": True,
            },
        },
    },
    "telegram": {
        "label": "Telegram bot",
        "fields": {
            "bot_token": {
                "label": "Bot token",
                "env": "TELEGRAM_BOT_TOKEN",
                "secret": True,
            },
            "chat_id": {
                "label": "Chat ID",
                "env": "TELEGRAM_CHAT_ID",
                # Not a credential: it names a chat and is useless without the
                # token, and the UI has to show it to make it editable.
                "secret": False,
            },
        },
    },
}

# The field a `target` argument maps to, so `POST /api/notifier/test` and the
# transports resolve an unsaved value the same way.
PRIMARY_FIELD = {"discord": "webhook_url", "ntfy": "topic", "telegram": "bot_token"}

MASK = "••••"


def _key(channel: str, field: str) -> str:
    return f"notifier.{channel}.{field}"


def _truthy(value: Any) -> bool:
    return str(value).strip().lower() in ("1", "true", "yes", "on")


def mask(value: str) -> str:
    """Enough to recognise a credential, never enough to use it.

    Short values are masked entirely (`len <= 8`), because "the last four chars" of
    a 6-character ntfy topic *is* the topic.
    """
    text = (value or "").strip()
    if not text:
        return ""
    if len(text) <= 8:
        return MASK
    return f"{MASK}{text[-4:]}"


def _env_value(var: str) -> str:
    """The environment variable, read now rather than at import.

    `os.getenv` first (a live shell / compose override) and the `config.py`
    constant as the fallback, so both the pre-§T12 wiring and a test that sets the
    variable actually reach the transport.
    """
    live = os.getenv(var)
    if live:
        return live.strip()
    return str(getattr(config, var, "") or "").strip()


def resolve(channel: str) -> Dict[str, Any]:
    """Real (unmasked) config for one channel: DB first, env as the fallback.

    Returns `fields[name] = {"value", "source"}` where `source` is `"settings"`,
    `"env"` or `None`. The transports consume this; the API never echoes it —
    `public_settings()` is the only outward shape.
    """
    if channel not in CHANNEL_SPECS:
        raise ValueError(
            f"Unknown channel '{channel}'. Supported: {', '.join(CHANNEL_SPECS)}."
        )
    spec = CHANNEL_SPECS[channel]
    stored = database.get_app_settings(f"notifier.{channel}.")

    fields: Dict[str, Dict[str, Any]] = {}
    for name, field_spec in spec["fields"].items():
        db_value = (stored.get(_key(channel, name)) or "").strip()
        if db_value:
            fields[name] = {"value": db_value, "source": "settings"}
            continue
        env_value = _env_value(field_spec["env"])
        fields[name] = {"value": env_value, "source": "env" if env_value else None}

    # A channel with no saved flag stays on: that is the pre-§T12 behaviour (the
    # transport fires whenever its credential exists), and turning something off
    # has to be an explicit, saved choice.
    enabled_raw = stored.get(_key(channel, "enabled"))
    enabled = True if enabled_raw is None or enabled_raw == "" else _truthy(enabled_raw)
    return {
        "channel": channel,
        "label": spec["label"],
        "enabled": enabled,
        "fields": fields,
    }


def resolve_field(channel: str, field: str) -> Tuple[str, Optional[str]]:
    """`(value, source)` for one field — the transports' single lookup."""
    info = resolve(channel)["fields"].get(field) or {"value": "", "source": None}
    return info["value"], info["source"]


def resolve_primary(channel: str) -> Tuple[str, Optional[str]]:
    """`(value, source)` for the main credential (webhook / topic / bot token)."""
    return resolve_field(channel, PRIMARY_FIELD[channel])


def is_enabled(channel: str) -> bool:
    return bool(resolve(channel)["enabled"])


def health_for(channel: str, resolved: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Is this channel *live*, *off*, or **ON but unable to send**? (§T95)

    The state this exists for was measured on the live DB on 2026-11-25:
    ``notifier.discord.enabled = '1'`` with an empty webhook, ``notifier.telegram.chat_id
    = ''`` beside ``notifier.telegram.enabled = '0'`` — three channels, three different
    states, one of them switched on with a required field missing, and **nothing anywhere
    said so**. The user found out days later because notifications simply stopped.

    Two rules decide the answer, and both come from `resolve()`:

    - **`enabled == False` is not a fault.** A disabled channel with no credential is a
      deliberate choice (clearing the value with ``""`` is how "revert to .env" is
      expressed, and ``enabled=0`` is how "do not send" is). Reporting it would train the
      user to dismiss the banner (the §T57 *"always red, so never read"* lesson).
    - **A missing field is any REQUIRED field with no value from either source.** Every
      field in `CHANNEL_SPECS` is required — Telegram needs both ``bot_token`` and
      ``chat_id`` — so ``missing`` is every field whose ``resolve()`` source is ``None``,
      in the spec's order so the report is stable.

    Derived, never stored: the answer is computed from `resolve()` on every call, so there
    is no second place that can drift from it. ``resolved`` lets a caller that already
    called `resolve()` hand the dict in instead of reading the DB twice.

    The shape is what `public_settings()` embeds per channel, so the API and any other
    reader agree by construction:

        {"state": "live" | "off" | "unconfigured",
         "problem": None | "enabled_without_credential",
         "missing": [{"field": "webhook_url", "label": "Webhook URL"}, ...]}
    """
    resolved = resolved if resolved is not None else resolve(channel)
    spec = CHANNEL_SPECS[channel]
    enabled = bool(resolved["enabled"])
    missing = [
        {"field": name, "label": field_spec["label"]}
        for name, field_spec in spec["fields"].items()
        if not (resolved["fields"].get(name) or {}).get("value")
    ]

    if not enabled:
        return {"state": "off", "problem": None, "missing": []}
    if missing:
        return {"state": "unconfigured", "problem": "enabled_without_credential", "missing": missing}
    return {"state": "live", "problem": None, "missing": []}


def health_report() -> Dict[str, Any]:
    """Every channel's `health_for()`, plus the count a badge and a banner both need.

    ``unconfigured`` is the list of channel ids that are **enabled and missing a required
    field** — the only thing that should raise a badge or a banner (§T95 acceptance d/e).
    The count is derived from the same loop, so the number and the list cannot disagree.
    """
    channels = {channel: health_for(channel) for channel in CHANNEL_SPECS}
    unconfigured = [channel for channel, health in channels.items() if health["state"] == "unconfigured"]
    return {
        "channels": channels,
        "unconfigured": unconfigured,
        "unconfigured_count": len(unconfigured),
    }


def _roll_up(channels: Dict[str, Dict[str, Any]]) -> Dict[str, Any]:
    """The top-level `health` block from health dicts a caller already has.

    `public_settings()` goes through this rather than calling `health_report()`, because
    that would call `resolve()` a second time for each channel: two reads of the DB could
    report one channel's health in `channels[..].health` and a different answer in the
    roll-up — exactly the drift this card exists to remove. One read, one answer.
    """
    unconfigured = [channel for channel, health in channels.items() if health["state"] == "unconfigured"]
    return {"unconfigured": unconfigured, "unconfigured_count": len(unconfigured)}


def public_settings(channels: Optional[Iterable[str]] = None) -> Dict[str, Any]:
    """The GET shape: masked values, `set` flags and where each value came from."""
    wanted = list(channels) if channels is not None else list(CHANNEL_SPECS)
    out: Dict[str, Any] = {}
    health: Dict[str, Dict[str, Any]] = {}
    for channel in wanted:
        spec = CHANNEL_SPECS[channel]
        resolved = resolve(channel)
        fields: Dict[str, Any] = {}
        for name, field_spec in spec["fields"].items():
            info = resolved["fields"][name]
            value = info["value"]
            fields[name] = {
                "label": field_spec["label"],
                "value": mask(value) if field_spec["secret"] else value,
                "set": bool(value),
                "secret": bool(field_spec["secret"]),
                "source": info["source"],
            }
        # §T95: the explicit signal a client renders a banner and a badge from, so
        # nothing has to infer "enabled but unconfigured" from the two flags above.
        # DERIVED from the same `resolve()` call — never a stored copy.
        health[channel] = health_for(channel, resolved)
        out[channel] = {
            "label": spec["label"],
            "enabled": resolved["enabled"],
            # `configured` means "every field has a value", i.e. the transport would
            # actually send. A Test button can still fire on a typed target while
            # this is false.
            "configured": all(f["set"] for f in fields.values()),
            "health": health[channel],
            "fields": fields,
        }
    return {
        "channels": out,
        "supported": list(CHANNEL_SPECS),
        # §T95 top-level roll-up: the burger badge's count and the feed banner's list, so
        # both read one number instead of re-deriving it from `channels`.
        "health": _roll_up(health),
    }


def save_channels(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Persist `{channel: {field: value, "enabled": bool}}`.

    Three behaviours the UI depends on:

    - an echoed **mask** (`"••••4f2a"`, i.e. exactly what `public_settings()`
      handed out) is ignored, so a form submit cannot overwrite a secret with its
      own mask;
    - `""` / `null` **clears** the stored value, which hands the field back to the
      environment variable — that is how "revert to .env" is expressed;
    - an unknown channel or field raises `ValueError`, so a typo is a 400 and not a
      silently ignored write.
    """
    saved = []
    for channel, values in (payload or {}).items():
        if channel not in CHANNEL_SPECS:
            raise ValueError(
                f"Unknown channel '{channel}'. Supported: {', '.join(CHANNEL_SPECS)}."
            )
        if not isinstance(values, dict):
            raise ValueError(f"'{channel}' must map to an object of field -> value.")
        spec = CHANNEL_SPECS[channel]
        current = public_settings([channel])["channels"][channel]

        for name, raw in values.items():
            if name == "enabled":
                database.set_app_setting(
                    _key(channel, "enabled"), "1" if _truthy(raw) else "0"
                )
                continue
            if name not in spec["fields"]:
                raise ValueError(
                    f"'{channel}' has no field '{name}'. "
                    f"Fields: {', '.join(spec['fields'])}, enabled."
                )
            text = "" if raw is None else str(raw).strip()
            if text and text == current["fields"][name]["value"]:
                continue  # the mask came back; the stored secret stays as it is
            database.set_app_setting(_key(channel, name), text)
        saved.append(channel)

    result = public_settings()
    result["saved"] = saved
    return result