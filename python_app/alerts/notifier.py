"""Notification transports (§T12).

Three channels — Discord webhook, ntfy, Telegram bot — each taking its credential
as an **argument** instead of reading `config.py` at import time. That is the whole
point of the refactor: a test ("does this webhook work?") has to send to a value
that is not saved anywhere yet, which an import-time constant cannot express.

`target=None` keeps the pre-§T12 behaviour: the value stored in `app_settings`, else
the environment variable, resolved at *call* time by `alerts/settings.py` (so a save
needs no container restart).

Failures are **returned**, not swallowed. `SendResult.error` carries the provider's
own words — Discord's `Invalid Webhook Token`, Telegram's `description`, ntfy's
`error` — and `status` the provider's HTTP code, because a generic "failed" is what
made this undebuggable. `notify_new_listing()` stays fire-and-forget so a wrong
webhook can never kill a scan.
"""
import json
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple

# Seconds. The old code used 10 for all three and swallowed the timeout; the value
# is unchanged, it is just visible now.
TIMEOUT_SEC = 10
# How much of a provider body is kept in `detail` — enough to debug, small enough
# that a huge HTML error page cannot bloat a JSON response.
DETAIL_CAP = 500

#: Discord accepts at most this many embeds in one webhook POST. It is also the hard
#: clamp on `config.NOTIFIER_EMBEDS_PER_POST`, so an env typo can never build a 400.
DISCORD_MAX_EMBEDS_PER_POST = 10

#: HTTP codes worth trying again. 429 is the rate limit this card exists for; 5xx is
#: the provider being briefly unavailable, which has the same "not the user's fault,
#: likely fine in a second" shape. Every other 4xx is a *configuration* error (401 bad
#: token, 404 deleted webhook, 400 malformed) and retrying it just multiplies the
#: noise — see `is_retryable()`.
RETRYABLE_STATUSES = frozenset({429, 500, 502, 503, 504})


def is_retryable(status: Optional[int]) -> bool:
    """Should a `status` be attempted again?

    Deliberately narrow: only a rate limit and a transient provider fault. A 401/404
    is a credential problem that a retry cannot fix, and retrying it would turn one
    dead webhook into `NOTIFIER_MAX_ATTEMPTS` dead webhook calls per item.
    """
    return bool(status in RETRYABLE_STATUSES)


def retry_after_seconds(headers: Any) -> Optional[float]:
    """The `Retry-After` value from a response's headers, in seconds.

    Discord sends an integer number of seconds (and a `X-RateLimit-Reset-After`
    float). Both the plain-integer form and an HTTP-date are legal per RFC 7231, so
    both are read; anything unparseable returns `None` and the caller falls back to
    its own backoff instead of guessing.
    """
    if headers is None:
        return None
    raw = None
    for getter in ("get", "__getitem__"):
        try:
            raw = getattr(headers, getter)("Retry-After")
        except Exception:
            raw = None
        if raw:
            break
    if not raw:
        return None
    text = str(raw).strip()
    if not text:
        return None
    try:
        return max(0.0, float(text))
    except (TypeError, ValueError):
        pass
    # HTTP-date form: `Retry-After: Wed, 21 Oct 2015 07:28:00 GMT`.
    try:
        from email.utils import parsedate_to_datetime

        when = parsedate_to_datetime(text)
        if when is None:
            return None
        return max(0.0, when.timestamp() - time.time())
    except Exception:
        return None


@dataclass
class SendResult:
    """One dispatch attempt: what happened, in the provider's own terms."""

    ok: bool
    channel: str
    status: Optional[int] = None
    latency_ms: int = 0
    error: Optional[str] = None
    detail: Optional[str] = None
    target_source: Optional[str] = None  # "argument" | "settings" | "env"
    #: How many HTTP attempts this result took (1 = no retry was needed). Set by
    #: `_post_with_retry()`, so `notifier_log.latency_ms` and this figure together say
    #: whether a delivery was instant or fought a rate limit.
    attempts: int = 1
    #: The `Retry-After` the provider asked for on the **last** attempt, in seconds
    #: (0.0 when it sent none). Kept so a log/runbook can tell "the provider told us
    #: to wait" from "we guessed".
    retry_after: float = 0.0
    #: Seconds actually slept between attempts, summed. A test asserts on this to
    #: prove the retry honoured the header rather than a fixed 1 s backoff.
    waited_sec: float = 0.0

    def as_dict(self) -> Dict[str, Any]:
        return {
            "ok": self.ok,
            "channel": self.channel,
            "status": self.status,
            "latency_ms": self.latency_ms,
            "error": self.error,
            "detail": self.detail,
            "target_source": self.target_source,
            "attempts": self.attempts,
            "retry_after": self.retry_after,
            "waited_sec": round(self.waited_sec, 3),
        }

    def summary(self) -> str:
        """One human line, used by `POST /api/notifier/test` and the worker log."""
        if self.ok:
            return f"{self.channel}: delivered (HTTP {self.status}, {self.latency_ms} ms)"
        if self.status:
            return f"{self.channel} rejected the request (HTTP {self.status}): {self.error}"
        return f"{self.channel}: {self.error}"


def _elapsed_ms(started: float) -> int:
    return int(round((time.monotonic() - started) * 1000))


def _read_body(exc: Exception) -> str:
    """The provider's response body from an `HTTPError`, or "" when it has none."""
    reader = getattr(exc, "read", None)
    if reader is None:
        return ""
    try:
        raw = reader()
    except Exception:
        return ""
    if isinstance(raw, bytes):
        return raw.decode("utf-8", "replace")
    return str(raw or "")


def provider_error(body: str) -> str:
    """Pull the provider's *own* message out of a response body.

    Discord: `{"message": "Invalid Webhook Token", "code": 50027}` ·
    Telegram: `{"ok": false, "error_code": 400, "description": "Bad Request: …"}` ·
    ntfy: `{"error": "invalid request: …"}`. A plain-text body (or HTML) is passed
    through truncated, so nothing is invented when the shape is unknown.
    """
    text = (body or "").strip()
    if not text:
        return ""
    try:
        data = json.loads(text)
    except (ValueError, TypeError):
        return text[:DETAIL_CAP]
    if isinstance(data, dict):
        for key in ("error", "description", "message", "detail", "reason"):
            value = data.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()
        # Discord's field-level validation errors live under `errors`.
        if data.get("errors"):
            return json.dumps(data["errors"])[:DETAIL_CAP]
    return text[:DETAIL_CAP]


def _unconfigured(channel: str, field: str, env_var: str) -> SendResult:
    """No credential anywhere: a config error, not a provider one (`status` stays None)."""
    return SendResult(
        ok=False,
        channel=channel,
        error=(
            f"no {channel} {field} configured — send a target, save one with "
            f"POST /api/notifier/settings, or set {env_var}"
        ),
    )


def _resolve(channel: str, target: Optional[str], field: str) -> Tuple[str, Optional[str]]:
    """`(value, source)` for one credential: the argument first, then stored/env."""
    text = (target or "").strip()
    if text:
        return text, "argument"
    from alerts import settings  # local: settings reads the DB, keep import order flat

    return settings.resolve_field(channel, field)


def _post(
    url: str,
    data: bytes,
    headers: Dict[str, str],
    channel: str,
    target_source: Optional[str],
) -> SendResult:
    """The single HTTP path every transport shares, with latency and error text."""
    started = time.monotonic()
    try:
        req = urllib.request.Request(url, data=data, headers=headers)
        with urllib.request.urlopen(req, timeout=TIMEOUT_SEC) as response:
            body = response.read().decode("utf-8", "replace")
            status = getattr(response, "status", None)
            if status is None:
                status = response.getcode()
            return SendResult(
                ok=200 <= int(status or 0) < 300,
                channel=channel,
                status=int(status) if status is not None else None,
                latency_ms=_elapsed_ms(started),
                detail=(body or "")[:DETAIL_CAP] or None,
                target_source=target_source,
            )
    except urllib.error.HTTPError as exc:
        body = _read_body(exc)
        asked = retry_after_seconds(getattr(exc, "headers", None))
        return SendResult(
            ok=False,
            channel=channel,
            status=exc.code,
            latency_ms=_elapsed_ms(started),
            error=provider_error(body) or f"HTTP {exc.code} {exc.reason}".strip(),
            detail=body[:DETAIL_CAP] or None,
            target_source=target_source,
            retry_after=float(asked or 0.0),
        )
    except urllib.error.URLError as exc:
        # DNS failure, refused connection, timeout: no HTTP status exists, so the
        # reason is the whole story.
        return SendResult(
            ok=False,
            channel=channel,
            latency_ms=_elapsed_ms(started),
            error=str(getattr(exc, "reason", exc)) or "connection failed",
            target_source=target_source,
        )
    except Exception as exc:  # a broken payload must never raise into the caller
        return SendResult(
            ok=False,
            channel=channel,
            latency_ms=_elapsed_ms(started),
            error=f"{type(exc).__name__}: {exc}",
            target_source=target_source,
        )


def _retry_wait(result: SendResult, attempt: int) -> Optional[float]:
    """How long to sleep before attempt `attempt + 1`, or `None` to stop trying.

    Order of preference, and the reason for each:

    1. **The provider's own `Retry-After`** — it knows when its window resets; guessing
       shorter just earns another 429. This is the §T36 requirement.
    2. A small exponential backoff (1 s, 2 s, 4 s …) when no header was sent, so a 5xx
       without guidance is still retried, politely.
    3. `None` — give up — when the wait exceeds `NOTIFIER_MAX_RETRY_WAIT_SEC`, or when
       the status is not retryable at all. Parking a sweep for minutes to deliver one
       alert is worse than letting the next sweep try: §T36's own acceptance says a
       failed dispatch must not silence the item forever, which is what releasing the
       dedupe key (see `alerts/dispatch.py`) provides.
    """
    if not is_retryable(result.status):
        return None
    import config  # local: keeps the import graph flat, mirrors `_resolve`

    cap = float(getattr(config, "NOTIFIER_MAX_RETRY_WAIT_SEC", 60) or 0)
    wait = result.retry_after if result.retry_after else float(2 ** (attempt - 1))
    if cap and wait > cap:
        return None
    return max(0.0, wait)


def _post_with_retry(
    url: str,
    data: bytes,
    headers: Dict[str, str],
    channel: str,
    target_source: Optional[str],
    sleep=None,
) -> SendResult:
    """`_post()`, retried on 429/5xx and honouring `Retry-After`.

    This is the §T36 fix. Before it, one 429 discarded a message that the dedupe key
    had already been claimed for, so the item could never be re-sent — the audit
    measured 25 of 106 live dispatches lost this way with zero retries.

    `sleep` is a parameter so a test can record the requested delay without actually
    waiting. It defaults to `None` and is resolved to `time.sleep` **at call time**
    rather than bound as a default argument: a default expression is evaluated once, at
    definition time, so `monkeypatch.setattr(time, "sleep", …)` would silently not
    apply and a test would sit through real 2-second backoffs.
    """
    import config  # local: `config` is not imported at module load

    waiter = sleep if sleep is not None else time.sleep
    max_attempts = max(1, int(getattr(config, "NOTIFIER_MAX_ATTEMPTS", 3) or 1))
    waited = 0.0
    asked = 0.0
    result = _post(url, data, headers, channel, target_source)
    asked = max(asked, result.retry_after)
    attempt = 1

    while attempt < max_attempts and not result.ok:
        wait = _retry_wait(result, attempt)
        if wait is None:
            break
        if wait:
            waiter(wait)
            waited += wait
        attempt += 1
        result = _post(url, data, headers, channel, target_source)
        asked = max(asked, result.retry_after)

    result.attempts = attempt
    result.waited_sec = waited
    # Keep the largest `Retry-After` anyone asked for, even when the **last** attempt
    # succeeded and therefore carried no header: "a 429 told us to wait 7 s" is the fact
    # a log/runbook wants, and the success response would otherwise erase it.
    result.retry_after = asked
    return result


def notify_new_listing(item: Dict[str, Any], is_price_drop: bool = False, old_price: Optional[int] = None):
    """Fan a new listing (or a price drop) out to every configured channel.

    Still fire-and-forget — `worker.py` calls this once per new row and must never
    die because a webhook 404s — but each failure now prints the provider's own
    text instead of a bare exception string.

    A channel fires when its credential resolves (stored setting, else the env var;
    §T12) **and** it is not switched off in `app_settings`. That flag is channel
    config, not a rule: the rules engine (brand filters, thresholds, quiet hours,
    dedupe) is §T18.
    """
    from alerts import settings  # local: keeps `import config` out of this module

    brand = item.get("brand_name", "Designer Fashion")
    title = item.get("title", "")
    price = item.get("price", 0)
    platform = item.get("platform", "").upper()
    url = item.get("item_url", "")
    image_url = item.get("image_url", "")

    prefix = "🚨 [PRICE DROP]" if is_price_drop else "✨ [NEW ARRIVAL]"
    price_str = f"¥{price:,}"
    if is_price_drop and old_price:
        price_str = f"~~¥{old_price:,}~~ ➔ **¥{price:,}** (Saved ¥{old_price - price:,})"

    print(f"\n{prefix} [{platform}] {brand}: {title} — {price_str}")
    print(f" -> Link: {url}")

    def _dispatch(result: SendResult) -> None:
        if not result.ok:
            print(f"[WARN] {result.summary()}")

    # 1. Discord Webhook
    if settings.resolve_primary("discord")[0] and settings.is_enabled("discord"):
        _dispatch(
            send_discord_alert(brand, title, price_str, platform, url, image_url, is_price_drop)
        )

    # 2. NTFY Push Notification
    if settings.resolve_primary("ntfy")[0] and settings.is_enabled("ntfy"):
        _dispatch(send_ntfy_alert(brand, title, price_str, platform, url))

    # 3. Telegram
    if (
        settings.resolve_primary("telegram")[0]
        and settings.resolve_field("telegram", "chat_id")[0]
        and settings.is_enabled("telegram")
    ):
        _dispatch(send_telegram_alert(brand, title, price_str, platform, url))

def discord_embed(
    brand: str,
    title: str,
    price_str: str,
    platform: str,
    url: str,
    image_url: str,
    is_price_drop: bool,
) -> Dict[str, Any]:
    """One Discord embed, built from §T12's field names.

    Extracted so the single-item sender and the §T36 batched sender cannot drift: a
    batch is literally a list of these, and each embed keeps its **own** `image.url`
    and its **own** `url`, which are the two properties the end-to-end tests assert.

    **§T71 — the link is visible, not merely present.** The user report was *"the
    notifications in discord don't have link, so i can't go to the listing directly"*,
    while `"url": url` had been in this dict all along and every stored row has an
    `item_url`. The reason is Discord's rendering: it turns an embed's **title** into a
    hyperlink and renders the description as plain Markdown. The title used to read
    `{brand} — {platform}`, so the only clickable text named the shop and nothing in the
    message looked like a product link. Both explicit options from the card are taken,
    because they fail differently: the title is the primary affordance (one click on the
    product name) and the description's `[View listing on …](url)` survives a client that
    shows the embed without its title, and survives a reader who does not know a title is
    a link. Markdown in the description is rendered by Discord, verified against the
    provider's own payload shape in `tests/test_notifier_links.py`.

    An empty `url` (a source that never reported one) omits the key entirely rather than
    sending `"url": ""`, which Discord renders as a link to the current page — a dead
    link the user would click. The brand/platform line is not lost either: it moves to
    the top of the description, so the message still says where the item came from.
    """
    color = 0xE02424 if is_price_drop else 0x1A56DB
    heading = f"**{brand} — {platform}**" if brand or platform else ""
    lines = [heading] if heading else []
    lines += [f"**{title}**" if title else "", "", f"**Price:** {price_str}"]
    if url:
        lines += ["", f"[View listing on {platform or 'the store'}]({url})"]
    embed: Dict[str, Any] = {
        # The clickable text is the product itself. `title` is never empty: an empty
        # embed title is not rendered at all, and a missing title on a 10-embed batch
        # would make the message scan worse than the brand line it replaced.
        "title": title or f"{brand} — {platform}".strip(" —"),
        "description": "\n".join(lines).strip(),
        # Per-embed, never a payload-level `url`: a batch is one POST carrying up to ten
        # embeds, and a body-level link would leave nine of them unclickable.
        **({"url": url} if url else {}),
        "color": color,
        # Per-embed, never a payload-level image: Discord renders 10 embeds in one
        # message and each one needs its own thumbnail.
        **({"image": {"url": image_url}} if image_url else {}),
        "footer": {"text": "Japanese Designer Fashion Tracker"},
    }
    return embed


DISCORD_HEADERS = {
    "Content-Type": "application/json",
    "User-Agent": "FashionTracker/1.0",
}


def send_discord_alert(
    brand: str,
    title: str,
    price_str: str,
    platform: str,
    url: str,
    image_url: str,
    is_price_drop: bool,
    target: Optional[str] = None,
    sleep=None,
) -> SendResult:
    """POST a single embed to Discord. `target` is the webhook URL itself.

    `target` is last and keyword-only by convention, so the pre-§T12 call sites
    (`worker.py` → `notify_new_listing`) keep working untouched.
    """
    webhook, source = _resolve("discord", target, "webhook_url")
    if not webhook:
        return _unconfigured("discord", "webhook_url", "DISCORD_WEBHOOK_URL")
    payload = {
        "embeds": [
            discord_embed(brand, title, price_str, platform, url, image_url, is_price_drop)
        ]
    }
    return _post_with_retry(
        webhook,
        json.dumps(payload).encode("utf-8"),
        DISCORD_HEADERS,
        "discord",
        source,
        sleep=sleep,
    )


def discord_batch_payload(alerts: List[Dict[str, Any]], per_post: Optional[int] = None) -> List[Dict[str, Any]]:
    """Split rendered alerts into Discord POST bodies of at most `per_post` embeds.

    Pure and testable without HTTP — this is what makes "N items ⇒ ceil(N/10) POSTs"
    an arithmetic fact rather than a claim about behaviour. Each alert is one embed,
    so `len(embeds) <= NOTIFIER_EMBEDS_PER_POST` holds for every body returned.

    An empty `alerts` list yields **no** bodies: sending an empty `embeds: []` would be
    a pointless request (and Discord rejects it).
    """
    if per_post is None:
        import config  # local: `config` is not imported at module load

        per_post = getattr(config, "NOTIFIER_EMBEDS_PER_POST", DISCORD_MAX_EMBEDS_PER_POST)
    size = max(1, min(int(per_post or 1), DISCORD_MAX_EMBEDS_PER_POST))

    embeds = [
        discord_embed(
            str(alert.get("brand_name") or "Designer Fashion"),
            str(alert.get("title") or ""),
            str(alert.get("price_str") or ""),
            str(alert.get("platform") or "").upper(),
            str(alert.get("item_url") or ""),
            str(alert.get("image_url") or ""),
            bool(alert.get("is_price_drop")),
        )
        for alert in alerts
    ]
    return [
        {"embeds": embeds[start:start + size]}
        for start in range(0, len(embeds), size)
    ]


def send_discord_batch(
    alerts: List[Dict[str, Any]],
    target: Optional[str] = None,
    per_post: Optional[int] = None,
    sleep=None,
) -> List[SendResult]:
    """Send many alerts as few Discord POSTs (§T36): one result per request made.

    Why this exists: Discord rate-limits per **request**, and a Mercari sweep stores
    ~100 new rows in a burst. One POST per item (the pre-§T36 behaviour) is exactly the
    shape that produced the audit's `sent 81 / failed 25`, every failure a 429. Batching
    10 embeds per request cuts the request count by 10×, and each request is retried
    with the provider's own `Retry-After` (`_post_with_retry`).

    Returns **one `SendResult` per POST**, not per alert, so a caller can count requests
    (`len(results)`) and total embeds separately. That asymmetry is deliberate: the
    thing worth asserting is the request count.
    """
    results: List[SendResult] = []
    bodies = discord_batch_payload(alerts, per_post)
    if not bodies:
        return results
    webhook, source = _resolve("discord", target, "webhook_url")
    if not webhook:
        return [_unconfigured("discord", "webhook_url", "DISCORD_WEBHOOK_URL")]
    for body in bodies:
        results.append(
            _post_with_retry(
                webhook,
                json.dumps(body).encode("utf-8"),
                DISCORD_HEADERS,
                "discord",
                source,
                sleep=sleep,
            )
        )
    return results


def send_ntfy_alert(
    brand: str,
    title: str,
    price_str: str,
    platform: str,
    url: str,
    target: Optional[str] = None,
) -> SendResult:
    """POST to ntfy. `target` is a topic name **or** a full `https://…` URL.

    Accepting a full URL is what lets a self-hosted ntfy be tested without a code
    change; a bare topic keeps the `https://ntfy.sh/<topic>` default.
    """
    topic, source = _resolve("ntfy", target, "topic")
    if not topic:
        return _unconfigured("ntfy", "topic", "NTFY_TOPIC")
    if topic.startswith(("http://", "https://")):
        ntfy_url = topic
    else:
        ntfy_url = f"https://ntfy.sh/{urllib.parse.quote(topic)}"
    data = f"{title}\nPrice: {price_str}\n{url}".encode("utf-8")
    # Retried like Discord: ntfy answers 429 under burst too, and the reason this card
    # exists is that a discarded 429 loses the message permanently.
    return _post_with_retry(
        ntfy_url,
        data,
        {
            "Title": urllib.parse.quote(f"[{platform}] {brand} {price_str}"),
            "Click": url,
            "Tags": "shopping_bags,japan",
        },
        "ntfy",
        source,
    )


def send_telegram_alert(
    brand: str,
    title: str,
    price_str: str,
    platform: str,
    url: str,
    target: Optional[str] = None,
    chat_id: Optional[str] = None,
) -> SendResult:
    """POST one Markdown message via the Bot API. `target` is the **bot token**."""
    token, source = _resolve("telegram", target, "bot_token")
    if not token:
        return _unconfigured("telegram", "bot_token", "TELEGRAM_BOT_TOKEN")
    chat = str(chat_id or "").strip()
    if not chat:
        from alerts import settings

        chat = settings.resolve_field("telegram", "chat_id")[0]
    if not chat:
        return _unconfigured("telegram", "chat_id", "TELEGRAM_CHAT_ID")
    text = f"*{brand} ({platform})*\n{title}\n\nPrice: {price_str}\n[View Listing]({url})"
    payload = {"chat_id": chat, "text": text, "parse_mode": "Markdown"}
    # Retried for the same reason as Discord/ntfy: Telegram answers 429 with a
    # `parameters.retry_after`, and a dropped message cannot be recovered.
    return _post_with_retry(
        f"https://api.telegram.org/bot{token}/sendMessage",
        json.dumps(payload).encode("utf-8"),
        {"Content-Type": "application/json"},
        "telegram",
        source,
    )


# What `POST /api/notifier/test` sends when the caller supplies no sample. A real
# shape (the same keys `worker.py` passes) so the rendered message looks like a real
# alert, including the image block a broken `image_url` would otherwise hide.
SAMPLE_LISTING: Dict[str, Any] = {
    "brand_name": "Mihara Yasuhiro",
    "title": "Test alert — this message came from the notifier test endpoint",
    "price": 12000,
    "platform": "mercari",
    "item_url": "https://example.com/test-listing",
    "image_url": "",
}


def test_channel(
    channel: str,
    target: Optional[str] = None,
    chat_id: Optional[str] = None,
    listing: Optional[Dict[str, Any]] = None,
) -> SendResult:
    """Send one message to `channel`, optionally to an **unsaved** `target`.

    This is the whole reason §T12 split transports out of `config.py`: the value
    under test does not have to be stored anywhere. Returns the transport's
    `SendResult` — provider status, latency, and the provider's own error text.
    """
    item = dict(SAMPLE_LISTING)
    if isinstance(listing, dict):
        item.update({k: v for k, v in listing.items() if v not in (None, "")})

    brand = item.get("brand_name") or "Designer Fashion"
    title = item.get("title") or "Test alert"
    if not str(title).startswith("🧪"):
        title = f"🧪 [TEST] {title}"
    price = item.get("price") or 0
    price_str = f"¥{price:,}" if isinstance(price, (int, float)) else str(price)
    platform = str(item.get("platform") or "test").upper()
    url = item.get("item_url") or ""
    image_url = item.get("image_url") or ""

    if channel == "discord":
        return send_discord_alert(
            brand, title, price_str, platform, url, image_url, False, target=target
        )
    if channel == "ntfy":
        return send_ntfy_alert(brand, title, price_str, platform, url, target=target)
    if channel == "telegram":
        return send_telegram_alert(
            brand, title, price_str, platform, url, target=target, chat_id=chat_id
        )
    return SendResult(
        ok=False,
        channel=str(channel),
        error=f"unknown channel '{channel}' — supported: discord, ntfy, telegram",
    )
