"""The notifier rules engine — a **pure** matcher (TASKS.md §T18).

The problem this solves: before §T18 `worker.py` called `notify_new_listing()` once
per new listing and once per price drop, for every platform and every brand, with no
threshold, no quiet hours and no memory. One sweep could push a hundred messages and
re-push the same listing on the next sweep.

Three deliberate properties, because they are what make the engine testable:

1. **No I/O.** Nothing here opens a database, reads `config.py`, touches the network
   or prints. It imports only the standard library, so `import alerts.rules` creates
   no files and has no side effects — the suite pins that (see
   `test_notifier_rules.py::test_rules_module_is_import_clean`).
2. **The decision is the return value.** `match()` answers *dispatch or not* plus
   *why*, and `render()` answers *what the message says*. The dispatcher
   (`alerts/dispatch.py`) owns everything with a side effect, including the log row
   that doubles as the dedupe key.
3. **Unknown knobs are inert, not fatal.** A rule saved by a newer UI must not crash a
   sweep: a knob this build does not understand is ignored, and a trigger this build
   does not know never dispatches (it cannot be evaluated, so silence is the only
   safe answer — see `match()`).

Wire shapes match §T19's `src/types.ts` / `src/utils/notifier.ts` exactly: trigger
ids and knob names are copied from `NOTIFIER_TRIGGERS` there, so a rule saved by the
React matrix is evaluated by this module with no translation layer.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

# ---------------------------------------------------------------------------
# Vocabulary — one entry per row of §T18's trigger table, in the matrix's order.
# ---------------------------------------------------------------------------

#: The triggers this build exposes. §T18 declared nine; §T82 added the tenth,
#: `watchlist_removed` (the other half of "notifications for price changes and removal").
#: Kept as a tuple so it can be echoed by `GET /api/notifier/rules` (`supported`) without a
#: client guessing.
TRIGGERS: Tuple[str, ...] = (
    "new_brand_item",
    "price_drop",
    "price_ceiling",
    "title_keywords",
    "watchlist_price_drop",
    "watchlist_removed",
    "attribute_match",
    "new_seller_item",
    "scan_health",
    "daily_digest",
)

#: Triggers that describe **one listing** and are therefore evaluated per item by the
#: worker. `scan_health` and `daily_digest` describe a run, not an item, so a listing
#: event never fires them.
LISTING_TRIGGERS: Tuple[str, ...] = (
    "new_brand_item",
    "price_drop",
    "price_ceiling",
    "title_keywords",
    "watchlist_price_drop",
    "watchlist_removed",
    "attribute_match",
    "new_seller_item",
)

#: The two price-drop flavours share their knobs, so one normaliser and one branch
#: serve both.
PRICE_DROP_TRIGGERS: Tuple[str, ...] = ("price_drop", "watchlist_price_drop")

#: The coarse buckets `categories.py` resolves to (§T19's `attribute_match` options).
CATEGORIES: Tuple[str, ...] = ("outerwear", "tops", "pants", "footwear", "accessories")

#: Timezone the sweep and the user live in. Quiet hours are expressed in JST (§T18).
JST = timezone(timedelta(hours=9), "JST")

#: A `22:00`–`08:00` window is the common case, so the comparison is modular rather
#: than an interval test.
DEFAULT_QUIET_HOURS: Dict[str, Any] = {
    "enabled": False,
    "start": "22:00",
    "end": "08:00",
    "tz": "Asia/Tokyo",
}

#: A rule with no explicit window never repeats: the dedupe key is
#: `(rule, item_key)`, so an item notifies once per rule. 0 means "no time expiry".
DEFAULT_DEDUPE_HOURS = 0

TRIGGER_LABELS: Dict[str, str] = {
    "new_brand_item": "New item in brand(s)",
    "price_drop": "Price drop",
    "price_ceiling": "New item under a price ceiling",
    "title_keywords": "Title keyword match",
    "watchlist_price_drop": "Watchlist-only price drops",
    "watchlist_removed": "Saved listing removed",
    "attribute_match": "Size / condition / category match",
    "new_seller_item": "New item from a seller",
    "scan_health": "Scan health alert",
    "daily_digest": "Daily digest",
}

_TIME_RE = re.compile(r"^\s*(\d{1,2})\s*[:.]?\s*(\d{2})?\s*$")
_SPLIT_RE = re.compile(r"[,\n;]+")


# ---------------------------------------------------------------------------
# Small coercion helpers — every one of them is total (never raises).
# ---------------------------------------------------------------------------


def _text(value: Any) -> str:
    """A trimmed string; `None`/absent becomes `""` (never the text `"None"`)."""
    if value is None:
        return ""
    return str(value).strip()


def _as_int(value: Any, default: Optional[int] = None) -> Optional[int]:
    """`"¥3,000"`, `"3000"`, `3000.0` → 3000. Junk → `default`."""
    if value is None or isinstance(value, bool):
        return default
    if isinstance(value, (int, float)):
        return int(value)
    raw = _text(value).replace(",", "").replace("¥", "").replace("￥", "")
    if not raw:
        return default
    try:
        return int(float(raw))
    except (TypeError, ValueError):
        return default


def _as_float(value: Any, default: Optional[float] = None) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return default
    if isinstance(value, (int, float)):
        return float(value)
    raw = _text(value).replace(",", "").replace("%", "")
    if not raw:
        return default
    try:
        return float(raw)
    except (TypeError, ValueError):
        return default


def _as_bool(value: Any, default: bool = False) -> bool:
    """`True`/`"true"`/`"1"`/`"on"`/`"yes"` are on; an explicit `False` is off."""
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    return _text(value).lower() in ("1", "true", "yes", "on", "enabled")


def _as_list(value: Any) -> List[str]:
    """`"A, B\\nC"`, `["A", "B"]`, or a scalar → trimmed, non-empty strings.

    The matrix sends a textarea's contents (`"Yohji Yamamoto, Mihara Yasuhiro"`), so accepting
    both the string and the list form is what lets one API serve the textarea and a
    script.
    """
    if value is None:
        return []
    if isinstance(value, (list, tuple, set)):
        out = [_text(entry) for entry in value]
    else:
        out = [_text(part) for part in _SPLIT_RE.split(str(value))]
    return [entry for entry in out if entry]


def parse_time(value: Any) -> Optional[int]:
    """`"22:00"` / `"22.00"` / `"2200"` / `"8"` → minutes since midnight, else `None`.

    Minutes-since-midnight is the comparable form; keeping the text would mean every
    comparison re-parses and a typo would silently mean 00:00.
    """
    raw = _text(value)
    if not raw:
        return None
    match = _TIME_RE.match(raw)
    if not match:
        return None
    hours = int(match.group(1))
    minutes = int(match.group(2) or 0)
    if not (0 <= hours <= 23 and 0 <= minutes <= 59):
        return None
    return hours * 60 + minutes


def format_time(minutes: Optional[int]) -> str:
    """`1320` → `"22:00"`; `None` → `""`."""
    if minutes is None:
        return ""
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def _fold(value: Any) -> str:
    """Comparison form for a brand / keyword / seller: casefolded, single-spaced.

    `"YOHJI  YAMAMOTO"` and `"yohji yamamoto"` must be the same brand, or a rule the
    user typed by hand would never fire against data a scraper labelled differently.
    """
    return " ".join(_text(value).casefold().split())


# ---------------------------------------------------------------------------
# Quiet hours
# ---------------------------------------------------------------------------


def normalise_quiet_hours(raw: Any) -> Dict[str, Any]:
    """Coerce a rule's `quiet_hours` block into `{enabled, start, end, tz}`.

    `{"start": "23:00"}` is enough to mean "on": a user who typed a window wants it
    used. An unparseable time falls back to the default boundary instead of silently
    becoming midnight, because a window that quietly moves is worse than a loud one.
    """
    block = raw if isinstance(raw, Mapping) else {}
    enabled = _as_bool(block.get("enabled"), default=bool(block))
    start = parse_time(block.get("start"))
    end = parse_time(block.get("end"))
    if "start" in block and start is None:
        start = parse_time(DEFAULT_QUIET_HOURS["start"])
    if "end" in block and end is None:
        end = parse_time(DEFAULT_QUIET_HOURS["end"])
    return {
        "enabled": enabled,
        "start": format_time(
            start if start is not None else parse_time(DEFAULT_QUIET_HOURS["start"])
        ),
        "end": format_time(end if end is not None else parse_time(DEFAULT_QUIET_HOURS["end"])),
        "tz": _text(block.get("tz")) or DEFAULT_QUIET_HOURS["tz"],
    }


def in_quiet_hours(quiet_hours: Any, now: Optional[datetime] = None) -> bool:
    """Is `now` (JST by default) inside the rule's quiet window?

    A window whose start equals its end is empty, not all-day: an accidental
    `22:00`–`22:00` must not mute the notifier forever. A window that crosses
    midnight (`22:00`–`08:00`) is the normal case and compares modularly.
    """
    window = normalise_quiet_hours(quiet_hours)
    if not window["enabled"]:
        return False
    start = parse_time(window["start"])
    end = parse_time(window["end"])
    if start is None or end is None or start == end:
        return False
    moment = now or datetime.now(JST)
    if moment.tzinfo is None:
        # A naive stamp is UTC by project convention (`database._utc_stamp`).
        moment = moment.replace(tzinfo=timezone.utc)
    local = moment.astimezone(JST)
    minute = local.hour * 60 + local.minute
    if start < end:
        return start <= minute < end
    return minute >= start or minute < end


# ---------------------------------------------------------------------------
# Rule normalisation
# ---------------------------------------------------------------------------


def normalise_knobs(trigger: str, knobs: Any) -> Dict[str, Any]:
    """Only the knobs `trigger` understands, coerced to the types the matcher needs.

    An unknown key is dropped here rather than carried into the log payload: the
    matcher's guarantee is "a knob I ignore cannot change a decision", and keeping it
    would only make a typo look like a setting that works.
    """
    source = knobs if isinstance(knobs, Mapping) else {}
    if trigger in ("new_brand_item", "price_ceiling"):
        out: Dict[str, Any] = {"brands": _as_list(source.get("brands"))}
        if trigger == "price_ceiling":
            out["max_price_yen"] = _as_int(source.get("max_price_yen"))
        return out
    if trigger in PRICE_DROP_TRIGGERS:
        # Blank / 0 means "this half is off"; both halves off means "any drop fires".
        # `0 > 0` is false, so treating 0 as "no threshold" has to be explicit.
        return {
            "min_drop_yen": _as_int(source.get("min_drop_yen"), 0) or 0,
            "min_drop_pct": _as_float(source.get("min_drop_pct"), 0.0) or 0.0,
        }
    if trigger == "title_keywords":
        return {
            "include": _as_list(source.get("include")),
            "exclude": _as_list(source.get("exclude")),
        }
    if trigger == "attribute_match":
        return {
            "category": [
                c for c in (_text(x).lower() for x in _as_list(source.get("category"))) if c
            ],
            # The matrix has one text input per field; a list is still accepted so a
            # script can OR several sizes ("M", "48").
            "size": _as_list(source.get("size")),
            "condition": _as_list(source.get("condition")),
        }
    if trigger == "new_seller_item":
        return {"seller_name": _text(source.get("seller_name"))}
    # `scan_health` / `daily_digest` are not listing triggers; keep the raw JSON so the
    # route round-trips what the UI saved.
    return dict(source)


def normalise_rule(raw: Any) -> Dict[str, Any]:
    """One rule in the shape the matcher and the API both use.

    Tolerant on purpose: this function is the API boundary *and* the read path for
    rows written by an older build, so it coerces rather than validates. The route
    rejects outright-unusable input (an unknown trigger, a non-object) with a 400
    before this is ever stored.
    """
    rule = dict(raw) if isinstance(raw, Mapping) else {}
    trigger = _text(rule.get("trigger")).lower()
    knobs = rule.get("knobs")
    if not isinstance(knobs, Mapping):
        knobs = {}

    normalised: Dict[str, Any] = {
        "id": rule.get("id"),
        "trigger": trigger,
        "enabled": _as_bool(rule.get("enabled"), default=False),
        "channels": [c for c in (_text(x).lower() for x in _as_list(rule.get("channels"))) if c],
        "label": _text(rule.get("label")),
        "knobs": dict(knobs),
        "dedupe_hours": _as_int(rule.get("dedupe_hours"), DEFAULT_DEDUPE_HOURS) or 0,
        "quiet_hours": normalise_quiet_hours(rule.get("quiet_hours")),
    }
    if not normalised["label"]:
        normalised["label"] = TRIGGER_LABELS.get(trigger, trigger or "unnamed trigger")

    if trigger in LISTING_TRIGGERS:
        normalised["knobs"] = normalise_knobs(trigger, knobs)
    return normalised


def trigger_catalogue() -> List[Dict[str, str]]:
    """The trigger vocabulary, for `GET /api/notifier/rules`'s `triggers` field."""
    return [{"trigger": t, "label": TRIGGER_LABELS[t]} for t in TRIGGERS]


# ---------------------------------------------------------------------------
# The listing event and the decision
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class ListingEvent:
    """One thing that happened to one listing, as the worker saw it.

    Immutable and free of DB objects: the worker builds it from the scraped item plus
    `upsert_listing()`'s result, and a test builds it from a dict. `is_new` and
    `is_price_drop` are exactly what `upsert_listing()` already reports, so no rule has
    to guess whether a row is new.
    """

    listing: Mapping[str, Any]
    is_new: bool = False
    is_price_drop: bool = False
    old_price: Optional[int] = None
    #: The item is in the user's watchlist (`watchlist`, §T82 — it was `viewed_items`
    #: from §T18 until §T82 wired the save button to a store of its own).
    watched: bool = False
    #: §T82: the watchlist pass could not see the item on its own page, for the
    #: `removed_misses`-th consecutive time. Set by `watchlist.run_watchlist_pass()` and
    #: only for the `watchlist_removed` trigger.
    is_removed: bool = False
    removed_misses: int = 0

    @property
    def item_key(self) -> str:
        return _text(self.listing.get("item_key"))

    @property
    def brand(self) -> str:
        return _text(self.listing.get("brand_name"))

    @property
    def title(self) -> str:
        return _text(self.listing.get("title"))

    @property
    def price(self) -> Optional[int]:
        return _as_int(self.listing.get("price"))

    @property
    def platform(self) -> str:
        return _text(self.listing.get("platform")).lower()

    @property
    def drop_yen(self) -> Optional[int]:
        """How much cheaper, in ¥. `None` when there is no drop to speak of."""
        price = self.price
        old = _as_int(self.old_price)
        if price is None or old is None:
            return None
        drop = old - price
        return drop if drop > 0 else None

    @property
    def drop_pct(self) -> Optional[float]:
        drop = self.drop_yen
        old = _as_int(self.old_price)
        if not drop or not old:
            return None
        return round(float(drop) / float(old) * 100.0, 2)


@dataclass
class Decision:
    """The matcher's whole output: dispatch or not, why, and the rendered message.

    `reason` is written for a human reading `GET /api/notifier/log` — it is what the
    log stores in its `reason` column, so the two can never disagree. `suppressed` is
    true when the rule *matched* but quiet hours stopped the send: that distinction is
    the difference between "quiet hours ate it" and "nothing matched", which is the
    debugging question this log exists to answer.
    """

    dispatch: bool
    rule_id: Optional[Any]
    trigger: str
    reason: str
    payload: Dict[str, Any] = field(default_factory=dict)
    suppressed: bool = False
    quiet_hours: bool = False
    channels: List[str] = field(default_factory=list)

    def as_dict(self) -> Dict[str, Any]:
        return {
            "dispatch": self.dispatch,
            "rule_id": self.rule_id,
            "trigger": self.trigger,
            "reason": self.reason,
            "suppressed": self.suppressed,
            "quiet_hours": self.quiet_hours,
            "channels": list(self.channels),
            "payload": dict(self.payload),
        }


def _no_match(rule: Mapping[str, Any], reason: str) -> Decision:
    return Decision(
        dispatch=False,
        rule_id=rule.get("id"),
        trigger=_text(rule.get("trigger")),
        reason=reason,
    )


def dedupe_key(rule_id: Any, event: ListingEvent) -> str:
    """The key `notifier_log.dedupe_key` is UNIQUE on — *the* §T18 dedupe.

    `(rule, item)` rather than `(item)`: two rules may legitimately want the same
    listing (a brand rule and a keyword rule), and per-rule keys are what let the
    user delete one rule's history without muting the other. Two different triggers of
    the same listing are also distinct for the same reason — a *new* ¥9,000 item and
    the same item dropping to ¥6,000 are two separate pieces of news.

    The key is stored in `notifier_log`, so it survives a process restart, which is
    exactly what §T18's second acceptance criterion asks for.
    """
    return f"rule:{rule_id}:{_text(event.item_key)}"


# ---------------------------------------------------------------------------
# Rendering — the message body, and nothing else
# ---------------------------------------------------------------------------


def render(rule: Any, event: ListingEvent) -> Dict[str, Any]:
    """The rendered payload for one matched rule: `headline`, `price_str`, URLs…

    Deliberately a **plain dict**, not a transport payload: §T12's transports already
    build a Discord embed / ntfy push / Telegram message from these fields, so building
    them here would give two places to keep in sync. `headline` is the one line every
    channel can print, and §T19's preview can render it without a second code path.
    """
    normalised = normalise_rule(rule)
    trigger = normalised["trigger"]
    listing = event.listing

    price = event.price
    old_price = _as_int(event.old_price)
    price_str = f"¥{price:,}" if price is not None else ""
    if trigger in PRICE_DROP_TRIGGERS and event.drop_yen and old_price is not None:
        price_str = f"~~¥{old_price:,}~~ ➔ ¥{price:,} (saved ¥{event.drop_yen:,}"
        if event.drop_pct is not None:
            # One decimal, not the raw float: the rendered payload is what the log
            # stores and what §T19's preview shows, so `-21.25%` in a user-facing
            # message is a formatting bug, not a precision feature.
            price_str += f", -{event.drop_pct:.1f}%"
        price_str += ")"

    if trigger in PRICE_DROP_TRIGGERS:
        prefix = "🚨 [PRICE DROP]"
    elif trigger == "watchlist_removed":
        prefix = "🗑 [REMOVED]"
    elif trigger == "price_ceiling":
        prefix = "💸 [UNDER CEILING]"
    elif trigger == "title_keywords":
        prefix = "🔎 [KEYWORD MATCH]"
    elif trigger == "new_seller_item":
        prefix = "👤 [SELLER]"
    else:
        prefix = "✨ [NEW ARRIVAL]"

    brand = event.brand or "Designer Fashion"
    platform = event.platform.upper()
    headline = f"{prefix} [{platform}] {brand}: {event.title}"
    if price_str:
        headline = f"{headline} — {price_str}"

    return {
        "rule_id": normalised["id"],
        "trigger": trigger,
        "label": normalised["label"],
        "prefix": prefix,
        "headline": headline,
        # §T12's field names, so the payload can be handed to a transport directly.
        "brand_name": event.brand,
        "title": event.title,
        "price": price,
        "old_price": old_price,
        "price_str": price_str,
        "platform": event.platform,
        "item_url": _text(listing.get("item_url")),
        "image_url": _text(listing.get("image_url")),
        "item_key": event.item_key,
        "seller_name": _text(listing.get("seller_name")),
        "size": _text(listing.get("size")),
        "condition": _text(listing.get("condition")),
        "category": _text(listing.get("category")),
    }


# ---------------------------------------------------------------------------
# The matcher
# ---------------------------------------------------------------------------


def _brand_selected(rule: Mapping[str, Any], event: ListingEvent) -> bool:
    """`True` when the rule's brand list is empty (every brand) or holds this brand."""
    brands = _as_list((rule.get("knobs") or {}).get("brands"))
    if not brands:
        return True
    wanted = {_fold(b) for b in brands}
    return _fold(event.brand) in wanted


def _price_drop_clears_threshold(
    rule: Mapping[str, Any], event: ListingEvent
) -> Tuple[bool, str]:
    """Both halves of the threshold are AND-ish: filling both means "past both".

    A rule that fills only the ¥ half fires on any ¥-drop past it; a rule with neither
    fires on any drop at all. Returns `(ok, why-not)`.
    """
    knobs = rule.get("knobs") or {}
    min_yen = _as_int(knobs.get("min_drop_yen"), 0) or 0
    min_pct = _as_float(knobs.get("min_drop_pct"), 0.0) or 0.0
    drop = event.drop_yen
    if drop is None:
        return False, "no price drop on this listing"
    if min_yen > 0 and drop < min_yen:
        return False, f"drop ¥{drop:,} is under the ¥{min_yen:,} minimum"
    if min_pct > 0:
        pct = event.drop_pct
        if pct is None:
            return False, "drop percentage unknown (no previous price)"
        if pct < min_pct:
            return False, f"drop {pct:g}% is under the {min_pct:g}% minimum"
    return True, ""


def _contains_any(haystack: str, needles: Sequence[str]) -> Optional[str]:
    """The first needle found in `haystack` (both casefolded), else `None`."""
    folded = _fold(haystack)
    for needle in needles:
        probe = _fold(needle)
        if probe and probe in folded:
            return needle
    return None


def match(rule: Any, event: ListingEvent) -> Decision:
    """Does `rule` fire for `event`? Pure: same inputs, same answer, no side effects.

    The reasons are user-facing text because the log shows them verbatim; that is also
    how a test pins "the brand rule rejected the other brand" without matching on a
    brittle internal code.
    """
    normalised = normalise_rule(rule)
    trigger = normalised["trigger"]

    if not trigger:
        return _no_match(normalised, "rule has no trigger")
    if trigger not in TRIGGERS:
        # A rule saved by a newer build: it cannot be evaluated, so it must not fire.
        return _no_match(normalised, f"trigger '{trigger}' is not supported by this build")
    if not normalised["enabled"]:
        return _no_match(normalised, "rule is disabled")
    if trigger not in LISTING_TRIGGERS:
        return _no_match(normalised, f"'{trigger}' is not a per-listing trigger")
    if not event.item_key:
        return _no_match(normalised, "listing has no item_key")

    knobs = normalised["knobs"]

    if trigger == "new_brand_item":
        if not event.is_new:
            return _no_match(normalised, "listing is not new")
        if not _brand_selected(normalised, event):
            return _no_match(
                normalised, f"brand '{event.brand}' is not in this rule's brand list"
            )

    elif trigger in PRICE_DROP_TRIGGERS:
        if not event.is_price_drop:
            return _no_match(normalised, "listing did not get cheaper")
        if trigger == "watchlist_price_drop" and not event.watched:
            return _no_match(normalised, "listing is not in the watchlist")
        clears, why = _price_drop_clears_threshold(normalised, event)
        if not clears:
            return _no_match(normalised, why)
        if trigger == "price_drop" and not _brand_selected(normalised, event):
            return _no_match(
                normalised, f"brand '{event.brand}' is not in this rule's brand list"
            )

    elif trigger == "watchlist_removed":
        # §T82: the *pass* decides removal (N consecutive misses, `watchlist.py`);
        # this trigger only says *which* saved items a removal about them is news.
        # So it needs an actual removal on a saved item, and nothing else.
        if not event.is_removed:
            return _no_match(normalised, "listing was not seen to be removed")
        if not event.watched:
            return _no_match(normalised, "listing is not in the watchlist")

    elif trigger == "price_ceiling":
        ceiling = _as_int(knobs.get("max_price_yen"))
        if ceiling is None:
            return _no_match(normalised, "rule has no price ceiling")
        if not _brand_selected(normalised, event):
            return _no_match(
                normalised, f"brand '{event.brand}' is not in this rule's brand list"
            )
        price = event.price
        if price is None:
            return _no_match(normalised, "listing has no price")
        if price > ceiling:
            return _no_match(normalised, f"¥{price:,} is over the ¥{ceiling:,} ceiling")

    elif trigger == "title_keywords":
        include = _as_list(knobs.get("include"))
        exclude = _as_list(knobs.get("exclude"))
        if not include:
            return _no_match(normalised, "rule has no include keyword")
        if not _contains_any(event.title, include):
            return _no_match(normalised, "title matches no include keyword")
        blocked = _contains_any(event.title, exclude)
        if blocked:
            return _no_match(normalised, f"title contains the excluded word '{blocked}'")

    elif trigger == "attribute_match":
        wanted_categories = [c.lower() for c in _as_list(knobs.get("category"))]
        sizes = _as_list(knobs.get("size"))
        conditions = _as_list(knobs.get("condition"))
        if not (wanted_categories or sizes or conditions):
            return _no_match(normalised, "rule has no attribute to match")
        listing = event.listing
        if wanted_categories:
            category = _text(listing.get("category")).lower()
            if category not in wanted_categories:
                return _no_match(
                    normalised,
                    f"category '{category or 'unknown'}' is not selected by this rule",
                )
        if sizes:
            size = _text(listing.get("size"))
            if not _contains_any(size, sizes):
                return _no_match(
                    normalised,
                    f"size '{size or 'unknown'}' matches none of {', '.join(sizes)}",
                )
        if conditions:
            condition = _text(listing.get("condition"))
            if not _contains_any(condition, conditions):
                return _no_match(
                    normalised,
                    f"condition '{condition or 'unknown'}' "
                    f"matches none of {', '.join(conditions)}",
                )

    elif trigger == "new_seller_item":
        wanted = _text(knobs.get("seller_name"))
        if not wanted:
            return _no_match(normalised, "rule names no seller")
        if not event.is_new:
            return _no_match(normalised, "listing is not new")
        seller = _text(event.listing.get("seller_name"))
        if _fold(seller) != _fold(wanted):
            return _no_match(normalised, f"seller '{seller or 'unknown'}' is not '{wanted}'")

    payload = render(normalised, event)
    if in_quiet_hours(normalised["quiet_hours"]):
        # Suppress, do not queue: §T18 says a quiet-hours item is *not* sent late, and it
        # *is* still logged. The payload is rendered anyway so the log shows exactly what
        # would have gone out.
        window = normalised["quiet_hours"]
        return Decision(
            dispatch=False,
            rule_id=normalised["id"],
            trigger=trigger,
            reason=f"quiet hours {window['start']}–{window['end']} JST",
            payload=payload,
            suppressed=True,
            quiet_hours=True,
            channels=list(normalised["channels"]),
        )

    return Decision(
        dispatch=True,
        rule_id=normalised["id"],
        trigger=trigger,
        reason="rule matched",
        payload=payload,
        channels=list(normalised["channels"]),
    )


def evaluate(rules: Iterable[Any], event: ListingEvent) -> List[Decision]:
    """Every rule that had something to say about `event`, in the order given.

    Only *eligible* decisions come back — a rule that did not match is not logged
    (`notifier_log` records dispatches and suppressions, not the absence of news, or the
    table would grow by "every rule × every listing" on each sweep). A matching rule
    that quiet hours suppressed **is** included, because the log is where the user finds
    out that is why nothing arrived.
    """
    out: List[Decision] = []
    for rule in rules:
        decision = match(rule, event)
        if decision.dispatch or decision.suppressed:
            out.append(decision)
    return out