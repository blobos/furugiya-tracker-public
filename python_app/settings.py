"""The Options page's stored settings — the storage + resolution layer (§T66).

Why this exists: every retention window in `config.py` is read with `os.getenv(...)`
**at import time**, so a value typed into an Options page would be written, ignored,
and silently replaced by the env default on the next restart. That is exactly the
class of bug §T45 fixed (`PROXY_URL` accepted but unwired), and the card that builds
this page is forbidden from recreating it. So the precedence rule is decided here,
in one place, and written down:

    **`app_settings` OVERRIDES the environment default, and the effective value is
    resolved at CALL time, not at import.**

A stored value therefore takes effect on the very next prune — `retention.effective_
windows()` calls `resolve()` every time it runs — and survives a restart because it
lives in the `tracker_data` volume, not in the process. Clearing a field (`null` or
`""` on `POST /api/settings`) deletes the row and hands the field back to `.env`,
which is the same "clear it to revert" contract §T12 gave the notifier credentials.

Two namespaces, one shape:

- `retention.*` — the five knobs the Options page's Retention card owns (§T66). Each
  one is **live**: nothing needs a restart, which every field reports explicitly
  (`live: true`) so "a setting that silently does nothing" cannot happen again.
- `scan.*` — reserved for the card that owns the scanning knobs (§T67). It is
  **declared and listed but not implemented**: the table below is the extension
  point, and `resolve()` raises `UnknownSetting` for it rather than inventing an
  endpoint that would appear to work and would never be read.

No field is a secret (they are integer day counts and a boolean), so unlike
`alerts/settings.py` nothing is masked; the counterpart of its `mask()` is
`clamp()`, which keeps a saved value inside the range the prune can survive — an
`app_settings` row edited by hand must not be able to empty the table either.
"""
import os
from typing import Any, Dict, List, Optional

import config
import database

# The `app_settings` key prefix this module owns. `get_app_settings(prefix)` is the
# one bulk reader; nothing outside this module writes a key under it.
PREFIX = "retention."


class UnknownSetting(ValueError):
    """A field name no spec knows: a 400, never a silently ignored write."""


def _int_within(raw: Any, minimum: int, maximum: Optional[int] = None) -> int:
    """`raw` as an int inside `[minimum, maximum]`; raises `ValueError` on junk.

    Deliberately strict about *type* (a bool is not a day count) and tolerant about
    the *text* a form sends (`"90"`, `" 90 "`), because a 400 that names the field is
    far better than a write the prune later interprets differently.
    """
    if isinstance(raw, bool):
        raise ValueError("expected a whole number, not a boolean")
    if isinstance(raw, float) and not raw.is_integer():
        raise ValueError("expected a whole number of days")
    try:
        value = int(raw) if isinstance(raw, int) else int(str(raw).strip())
    except (TypeError, ValueError):
        raise ValueError(f"expected a whole number, got {raw!r}") from None
    if value < minimum:
        raise ValueError(f"must be at least {minimum}, got {value}")
    if maximum is not None and value > maximum:
        raise ValueError(f"must be at most {maximum}, got {value}")
    return value


def _bool(raw: Any) -> int:
    """A checkbox/JSON boolean as `0`/`1`. Same vocabulary `config.py` parses."""
    if isinstance(raw, bool):
        return 1 if raw else 0
    if isinstance(raw, (int, float)) and raw in (0, 1):
        return int(raw)
    text = str(raw).strip().lower()
    if text in ("1", "true", "yes", "on"):
        return 1
    if text in ("0", "false", "no", "off", ""):
        return 0
    raise ValueError(f"expected a boolean, got {raw!r}")


# ---------------------------------------------------------------------------
# The spec table — one row per field, and the row is the whole contract
# ---------------------------------------------------------------------------
# `key`      the `app_settings` key (always `retention.<name>`)
# `env`      the `config.py` constant that seeds it, i.e. the env default
# `kind`     `days` (a whole number) or `bool`
# `minimum` / `maximum`  what a *saved* value is clamped to. The floors mirror
#            `config.py`'s own clamps (`max(1, …)`), so a stored 0 cannot wipe a
#            `listings` table that `.env` refused to let a typo empty. `None`
#            maximum means "no ceiling".
# `zero_means_forever`  the one knob where 0 is a value, not a typo (§T15/§T18).
# `card`     the `apply_retention()` key the field's impact preview counts
# `label`, `unit`, `deletes`, `scope`  the words the Options page renders; they live
#            here rather than in the bundle because they describe the *prune*, and
#            the prune is here.
SPECS: Dict[str, Dict[str, Any]] = {
    "listings_days": {
        "key": "retention.listings_days",
        "env": "LISTING_RETENTION_DAYS",
        "kind": "days",
        "minimum": 1,
        "maximum": None,
        "card": "listings",
        "label": "Listing retention",
        "unit": "days",
        "deletes": (
            "listings first seen longer ago than this, plus the price-history and "
            "viewed-flag rows that hang off them"
        ),
        "scope": "applies at the next prune (API boot, daemon start, after every scan)",
    },
    "scan_run_days": {
        "key": "retention.scan_run_days",
        "env": "SCAN_RUN_RETENTION_DAYS",
        "kind": "days",
        "minimum": 1,
        "maximum": None,
        "card": "scan_runs",
        "label": "Scan history retention",
        "unit": "days",
        "deletes": "scan_runs rows — the per-platform sweep history behind the scan banner",
        "scope": "applies at the next prune",
    },
    "triage_days": {
        "key": "retention.triage_days",
        "env": "TRIAGE_RETENTION_DAYS",
        "kind": "days",
        "minimum": 1,
        "maximum": None,
        "card": "triage_files",
        "label": "Triage dump retention",
        "unit": "days",
        "deletes": "data/triage/ probe dumps — diagnostic scratch space, not product data",
        "scope": "applies at the next prune",
    },
    "notifier_log_days": {
        "key": "retention.notifier_log_days",
        "env": "NOTIFIER_LOG_RETENTION_DAYS",
        "kind": "days",
        "minimum": 0,
        "maximum": None,
        "zero_means_forever": True,
        "card": "notifier_log",
        "label": "Notifier log retention",
        "unit": "days",
        "deletes": (
            "notifier_log rows — the dispatch history AND the dedupe keys, so "
            "pruning is what lets \"the same item notifies again\""
        ),
        "scope": "applies at the next prune",
    },
    "vacuum": {
        "key": "retention.vacuum",
        "env": "RETENTION_VACUUM",
        "kind": "bool",
        "minimum": 0,
        "maximum": 1,
        "card": "compacted",
        "label": "VACUUM after a prune",
        "unit": "",
        "deletes": (
            "nothing — it rewrites the SQLite file so the space a prune freed is "
            "actually returned to the disk"
        ),
        "scope": "applies at the next prune",
    },
}

# Declared for the page's shape, deliberately **not** implemented (§T67 owns that
# card): the scanning knobs. A name here is intentionally absent from `SPECS`, so
# `POST /api/settings {"scan.interval_days": 2}` is a 400 that names the namespace
# instead of a write that would look like it worked and would never be read.
RESERVED_SETTINGS: Dict[str, Dict[str, Any]] = {
    "scan.interval_minutes": {"owner": "T67", "label": "Scan interval"},
    "scan.crawl_depth": {"owner": "T67", "label": "Crawl depth"},
    "scan.max_pages_per_target": {"owner": "T67", "label": "Pages per target"},
}

# Everything a client may see the *name* of: the implemented fields and the reserved
# namespace. `GET /api/settings` reports `implemented: False` for the reserved ones.
KNOWN_SETTINGS: List[str] = list(SPECS) + list(RESERVED_SETTINGS)


def namespaces() -> Dict[str, List[str]]:
    """The namespace this module serves, and the one it only reserves."""
    return {"retention": list(SPECS), "scan": list(RESERVED_SETTINGS)}


# ---------------------------------------------------------------------------
# Read path — env default, stored override, effective value
# ---------------------------------------------------------------------------


def _spec(name: str) -> Dict[str, Any]:
    spec = SPECS.get(name)
    if spec is None:
        raise UnknownSetting(
            f"Unknown setting '{name}'. Known: {', '.join(KNOWN_SETTINGS)}"
            f" (scan.* is reserved for a later card and cannot be set yet)."
        )
    return spec


def env_default(name: str) -> Any:
    """The `.env` value for `name` — the "env default" every field reports.

    Read **now**, through `os.getenv` with the `config.py` constant as the fallback,
    for two reasons. `config` is reloaded by tests (`reload_config_with` in
    `tests/test_retention.py`), so a captured copy would describe a value the process
    no longer holds. And `.env` is the thing a user *means* when they say "the
    default": `config.py` clamps a typo there (`LISTING_RETENTION_DAYS=0` becomes 1),
    which would make the page claim an `.env` of `1` that nobody wrote. The clamp is
    applied when reading `.env` too, so a stored value can never be compared against
    an unclamped env string.
    """
    spec = _spec(name)
    raw = os.getenv(spec["env"])
    if raw is None or not str(raw).strip():
        return getattr(config, spec["env"])
    try:
        return clamp(name, raw)
    except ValueError:
        # `.env` holds junk: `config.py` would have refused to start or clamped it, so
        # the running constant is the honest answer.
        return getattr(config, spec["env"])


def clamp(name: str, raw: Any) -> Any:
    """Validate/coerce one value for `name` into what the prune can survive.

    Raises `ValueError` (with the field named) for junk or an out-of-range day
    count, and `UnknownSetting` for a field that is not implemented — the caller
    turns both into a 400.
    """
    spec = _spec(name)
    if spec["kind"] == "bool":
        return _bool(raw)
    return _int_within(raw, spec["minimum"], spec["maximum"])


def stored(name: str) -> Optional[str]:
    """The raw stored value, or `None` when the field has never been overridden."""
    raw = database.get_app_setting(_spec(name)["key"], None)
    if raw is None or str(raw).strip() == "":
        return None
    return str(raw).strip()


def resolve(name: str) -> Any:
    """The **effective** value: the stored override if there is one, else the env default.

    Read at call time on every invocation — that is the design decision this module
    exists to make explicit. A stored value that no longer parses (a hand-edited DB)
    is logged and ignored rather than raising, because a boot-time prune must not
    fail over a typo in a settings row; the env default then answers.
    """
    spec = _spec(name)
    raw = stored(name)
    if raw is None:
        return env_default(name)
    try:
        return clamp(name, raw)
    except ValueError as exc:
        print(
            f"[settings] ignoring stored {spec['key']}={raw!r}: {exc}; "
            f"using {spec['env']}={env_default(name)}"
        )
        return env_default(name)


def is_overridden(name: str) -> bool:
    """True when a stored value exists *and* differs from the env default.

    "Differs" compares the coerced values (`"090"` stored against a `90` env default
    is not an override a user made), so the badge on the page means "you changed
    this", not "a row exists".
    """
    raw = stored(name)
    if raw is None:
        return False
    try:
        return clamp(name, raw) != env_default(name)
    except ValueError:
        return True  # an unreadable row is still not the env default


def describe(name: str) -> Dict[str, Any]:
    """One field, in the shape the Options page renders.

    Every field carries `live` and `scope`, because acceptance (c) is that a user can
    tell whether a change takes effect now or after a restart — and "silently does
    nothing" is the failure this whole card is about.
    """
    spec = _spec(name)
    return {
        "name": name,
        "key": spec["key"],
        "namespace": "retention",
        "implemented": True,
        "label": spec["label"],
        "unit": spec["unit"],
        "kind": spec["kind"],
        "deletes": spec["deletes"],
        "class": spec["card"],
        "minimum": spec["minimum"],
        "maximum": spec["maximum"],
        "zero_means_forever": bool(spec.get("zero_means_forever", False)),
        "value": resolve(name),
        "env_default": env_default(name),
        "env_var": spec["env"],
        "overridden": is_overridden(name),
        # Every retention field is resolved at call time, so none of them needs a
        # restart. Stated per field rather than left to a comment: a future field
        # that is *not* live must say so here, and the page will render the badge.
        "live": True,
        "scope": spec["scope"],
    }


def describe_all() -> Dict[str, Any]:
    """`GET /api/settings` — every retention field plus the reserved namespace."""
    reserved = {
        name: {
            "name": name,
            "namespace": "scan",
            "implemented": False,
            "owner": info["owner"],
            "label": info["label"],
            "note": "Reserved — this field is not editable yet and is never read.",
        }
        for name, info in RESERVED_SETTINGS.items()
    }
    return {
        "namespaces": namespaces(),
        "fields": {name: describe(name) for name in SPECS},
        "reserved": reserved,
        # The precedence rule, stated in the payload so no client has to guess it.
        "precedence": (
            "A value saved here overrides the .env default (config.py) and is "
            "resolved at call time, so it takes effect at the next prune and "
            "survives a restart. Clear a field to hand it back to .env."
        ),
    }


# ---------------------------------------------------------------------------
# Write path
# ---------------------------------------------------------------------------


def save(values: Dict[str, Any]) -> Dict[str, Any]:
    """Persist `{field: value}` — `null`/`""` clears (hands the field back to env).

    **Validates every field before writing any of them**: a body with one good and
    one bad value must not half-apply, which is the §T48 failure (a partial write
    the user cannot see). Returns `describe_all()`, so the answer to a save is the
    same shape `GET` produced — the UI re-renders from the save, not from a guess.
    """
    if not isinstance(values, dict):
        raise ValueError("Body must be a JSON object of field -> value.")
    cleaned: Dict[str, Any] = {}
    for name, raw in values.items():
        if name not in SPECS:
            # This also answers the reserved namespace, so a card-2 client gets a
            # message it can act on rather than a silent no-op.
            raise UnknownSetting(
                f"Unknown setting '{name}'. Known: {', '.join(KNOWN_SETTINGS)}"
                f" (scan.* is reserved for a later card and cannot be set yet)."
            )
        if raw is None or (isinstance(raw, str) and raw.strip() == ""):
            cleaned[name] = None
            continue
        try:
            cleaned[name] = clamp(name, raw)
        except ValueError as exc:
            # The field is named in the message because a form that posts five fields
            # gets one 400: "listings_days: must be at least 1, got 0" is the whole
            # value of the answer. Nothing has been written at this point.
            raise ValueError(f"{name}: {exc}") from None

    for name, value in cleaned.items():
        key = SPECS[name]["key"]
        if value is None:
            database.delete_app_setting(key)
        else:
            database.set_app_setting(key, str(value))
    return describe_all()


# ---------------------------------------------------------------------------
# What the prune reads, and what it shows a user *before* it deletes
# ---------------------------------------------------------------------------


def effective_windows() -> Dict[str, int]:
    """The four day windows the prune uses, resolved **now**.

    `retention.effective_windows()` delegates here, so there is exactly one
    resolution path from an Options-page save to a `DELETE`.
    """
    return {
        "listing_days": int(resolve("listings_days")),
        "scan_run_days": int(resolve("scan_run_days")),
        "triage_days": int(resolve("triage_days")),
        "notifier_log_days": int(resolve("notifier_log_days")),
    }


def effective_vacuum() -> bool:
    """`RETENTION_VACUUM` as the prune reads it, resolved now."""
    return bool(resolve("vacuum"))


def candidates(overrides: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """What a prune would delete, computed with **reads only**.

    `overrides` are *pending* values (field -> value) so the page can preview a
    change before it is saved; a missing field resolves through `resolve()`, and a
    cleared one (`null` / `""`) resolves through the env default, exactly as it
    would after a save.

    The counts come from `database.retention_counts()` — the same predicates
    `apply_retention()` deletes with, minus the DELETE — and the file count from
    `retention.count_triage_dumps()`, so the preview cannot drift from the prune.
    `duplicates` counts listings whose `item_key` sits on two platforms: the schema
    allows it, a prune deletes both rows while `apply_retention()` reports one, so
    the preview reports it rather than promising two. It is a *caveat*, not a row
    count, and is therefore left out of `total`.

    The orphan sweeps (`price_history`, `viewed_items`) are **not** part of
    `total` either, and for a sharper reason: `apply_retention()` deletes listings
    first, so an orphan that exists *now* cannot survive to be swept, and one that
    the about-to-be-deleted listings would leave behind is not visible yet. They are
    reported because the page should be able to mention them, but a "N rows would be
    deleted" that counted them would overstate — measured: three listings (1, 30 and
    400 days old) answered `listings: 1` and `total: 1` only with them excluded.

    `candidates` is what a prune with these windows removes **overall**. It is not the
    impact of the change: a row already older than the current window is removed on
    every prune, whatever the setting. The page subtracts
    `src/utils/retentionSettings.ts`).
    """
    # Late import: `retention` imports `database` and resolves its windows through
    # *this* module, so importing it at module scope would make the pair a cycle.
    import retention

    pending = dict(overrides or {})
    values: Dict[str, Any] = {}
    for name in SPECS:
        if name in pending:
            raw = pending[name]
            values[name] = None if raw is None or str(raw).strip() == "" else clamp(name, raw)
        else:
            values[name] = resolve(name)
    for name, value in values.items():
        if value is None:  # a cleared pending field falls back to the env default
            values[name] = env_default(name)

    current_values = {name: resolve(name) for name in SPECS}
    counts = database.retention_counts(
        listing_days=values["listings_days"],
        scan_run_days=values["scan_run_days"],
        notifier_log_days=values["notifier_log_days"],
    )
    counts["triage_files"] = retention.count_triage_dumps(days=values["triage_days"])
    current = database.retention_counts(
        listing_days=current_values["listings_days"],
        scan_run_days=current_values["scan_run_days"],
        notifier_log_days=current_values["notifier_log_days"],
    )
    current["triage_files"] = retention.count_triage_dumps(days=current_values["triage_days"])
    return {
        "values": values,
        "current_values": current_values,
        "candidates": counts,
        "current_candidates": current,
        # Rows a prune would delete: the four age-windowed counts plus the triage
        # files. `duplicates` is a caveat (rows already inside `listings`), and the two
        # orphan sweeps follow the listing delete rather than preceding it — neither is
        # an additional row a user is about to lose.
        "total": counts["listings"]
        + counts["scan_runs"]
        + counts["notifier_log"]
        + counts["triage_files"],
        "vacuum": bool(values["vacuum"]),
    }