"""The notifier dispatcher — everything §T18 does that is *not* pure (TASKS.md §T18).

`alerts/rules.py` decides; this module acts. It is the only place that:

1. loads the enabled rules from `notifier_rules` (one query per scan, not per item),
2. asks the matcher about a listing event, and
3. writes the `notifier_log` row — **before** the transport is called, using
   `INSERT OR IGNORE` on the UNIQUE `dedupe_key`. That order is what makes dedupe
   correct: a provider timeout still counts as "we told the user", so a re-run sweep
   cannot double-push the same listing. If the insert is ignored, the key already
   existed and this call is a no-op.

Why the split matters to `worker.py`: the pre-§T18 code called `notify_new_listing()`
unconditionally, so a brand filter could only be added by editing the worker's hot
loop. Now the worker passes the event and the rules decide, and the whole decision
path is unit-testable without a network or a browser.

Every transport call goes through `_send_one()` (or `DiscordBatcher`), so a test can
monkeypatch one function and assert on `notifier_log` rather than on HTTP.

§T36 added the delivery half of the picture, in two places:

- **Batching.** `worker.py` hands a sweep-scoped `DiscordBatcher` down, so N matching
  items become `ceil(N / NOTIFIER_EMBEDS_PER_POST)` POSTs instead of N. Discord
  rate-limits per request, and one-POST-per-item is what produced 25 lost dispatches.
- **Retry, then release.** `alerts/notifier.py` retries a 429/5xx honouring
  `Retry-After`; if it still fails, the claimed `dedupe_key` is **released** so the next
  sweep can try again. Dedupe stays at-most-once per successful send — a failure is not
  a delivery.
"""
from __future__ import annotations

from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence

import database
from alerts import notifier
from alerts import rules as rules_engine

#: Every channel §T12 knows, in the order the fan-out tries them.
CHANNELS: Sequence[str] = ("discord", "ntfy", "telegram")


def _send_one(
    channel: str, payload: Mapping[str, Any], is_price_drop: bool
) -> notifier.SendResult:
    """One transport call, built from the matcher's rendered payload.

    `payload` is `alerts/rules.render()`'s dict, whose field names are already §T12's
    (`brand_name`, `title`, `price_str`, `platform`, `item_url`, `image_url`), so the
    message a rule sends is byte-identical to what the pre-§T18 path sent — the only
    change is *whether* and *how often* it is sent.
    """
    brand = str(payload.get("brand_name") or "Designer Fashion")
    title = str(payload.get("title") or "")
    price_str = str(payload.get("price_str") or "")
    platform = str(payload.get("platform") or "").upper()
    url = str(payload.get("item_url") or "")
    image_url = str(payload.get("image_url") or "")

    if channel == "discord":
        return notifier.send_discord_alert(
            brand, title, price_str, platform, url, image_url, is_price_drop
        )
    if channel == "ntfy":
        return notifier.send_ntfy_alert(brand, title, price_str, platform, url)
    if channel == "telegram":
        return notifier.send_telegram_alert(brand, title, price_str, platform, url)
    return notifier.SendResult(
        ok=False, channel=str(channel), error=f"unknown channel '{channel}'"
    )


#: The channel(s) whose transport can carry several alerts in one HTTP request. Only
#: Discord has that shape (up to 10 embeds per webhook POST); ntfy and Telegram are one
#: message per request, so batching them would mean inventing a digest format — a
#: different feature, and §T18 already reserves `daily_digest` for it.
BATCHED_CHANNELS: Sequence[str] = ("discord",)


def _default_per_post() -> int:
    import config

    return getattr(config, "NOTIFIER_EMBEDS_PER_POST", notifier.DISCORD_MAX_EMBEDS_PER_POST)


class DiscordBatcher:
    """Collects Discord alerts across a sweep and sends them as few POSTs (§T36).

    Why a buffer exists at all: the worker calls the dispatcher **once per listing**, so
    a per-call send is structurally one request per item. Discord rate-limits per
    request, and a Mercari sweep stores ~100 rows in a burst — which is precisely the
    shape that produced the audit's `sent 81 / failed 25`, every failure a 429. Ten
    embeds per POST cuts the request count 10×; that is the fix, and it has to happen
    above the transport because only the caller knows the sweep's scope.

    Each queued row is already claimed in `notifier_log` (`status="sending"`), so a crash
    before `flush()` leaves visible `sending` rows rather than silent losses. `flush()`
    settles every one of them:

    - a POST that succeeded marks **all** its rows `sent`;
    - a POST that failed (after its own retries) marks all its rows `failed` **and
      releases their dedupe keys** for a retryable status, so the next sweep tries again
      instead of the item being muted forever. One POST covering ten alerts means those
      ten share a fate, which is the honest semantic — they were one request.

    Bounded memory: `per_post` is at most 10, so a sweep of 1,000 new rows queues 1,000
    small dicts. Nothing is held for longer than the sweep.
    """

    def __init__(self, per_post: Optional[int] = None, sleep=None):
        self.per_post = per_post
        self._sleep = sleep
        #: `[{"row": …, "alert": …}, …]` in arrival order — the order embeds will appear.
        self._queue: List[Dict[str, Any]] = []

    def __len__(self) -> int:
        return len(self._queue)

    def add(self, row: Mapping[str, Any], payload: Mapping[str, Any], is_price_drop: bool) -> None:
        """Queue one already-claimed `notifier_log` row for the next POST."""
        self._queue.append(
            {
                "row": row,
                "alert": {
                    "brand_name": payload.get("brand_name"),
                    "title": payload.get("title"),
                    "price_str": payload.get("price_str"),
                    "platform": payload.get("platform"),
                    "item_url": payload.get("item_url"),
                    "image_url": payload.get("image_url"),
                    "is_price_drop": is_price_drop,
                },
            }
        )

    def flush(self) -> List[Dict[str, Any]]:
        """Send everything queued; settle every row. Returns the settled rows.

        Safe on an empty buffer (returns `[]`, makes no request) and safe to call twice
        (the second is a no-op because the queue was drained).
        """
        if not self._queue:
            return []
        queued, self._queue = self._queue, []

        per_post = max(
            1,
            min(
                int(self.per_post if self.per_post is not None else _default_per_post()),
                notifier.DISCORD_MAX_EMBEDS_PER_POST,
            ),
        )
        kwargs: Dict[str, Any] = {"per_post": per_post}
        if self._sleep is not None:
            kwargs["sleep"] = self._sleep
        results = notifier.send_discord_batch(
            [entry["alert"] for entry in queued], **kwargs
        )

        settled: List[Dict[str, Any]] = []
        for index, entry in enumerate(queued):
            seat = index // per_post
            # Fewer results than posts only happens when nothing could be sent at all
            # (no webhook): then the single config-error result speaks for every row.
            result = results[seat] if seat < len(results) else results[-1]
            settled.append(self._settle(entry, result))
        return settled

    def _settle(
        self, entry: Mapping[str, Any], result: notifier.SendResult
    ) -> Dict[str, Any]:
        """Write the POST's verdict onto one queued row (releasing the key if it failed)."""
        row = dict(entry["row"])
        status = "sent" if result.ok else "failed"
        reason = result.error or ("delivered" if result.ok else "send failed")
        try:
            database.finish_notifier_dispatch(
                int(row["id"]),
                status=status,
                ok=result.ok,
                error=result.error,
                http_status=result.status,
                latency_ms=result.latency_ms,
                reason=reason,
            )
            if not result.ok and notifier.is_retryable(result.status):
                # §T36: a rate limit is not the user's news to lose. Handing the key
                # back lets the next sweep re-attempt; a 401/404 stays claimed, because
                # retrying a broken credential every sweep helps nobody.
                database.release_notifier_dispatch(
                    int(row["id"]), reason="retry after a retryable failure"
                )
        except Exception as exc:  # a log write must never kill a scan
            print(f"[WARN] could not finalise notifier_log row {row['id']}: {exc}")
        row.update(
            status=status,
            ok=result.ok,
            error=result.error,
            http_status=result.status,
            latency_ms=result.latency_ms,
        )
        return row


def _route_channels(
    decision: rules_engine.Decision, available: Optional[Iterable[str]] = None
) -> List[str]:
    """Which channels this decision goes to.

    A rule with an empty `channels` list means "every configured channel" — the
    pre-§T18 behaviour, and the friendlier default for a rule the user has just
    enabled. A rule that names channels is *not* widened to the others when one of them
    is unavailable (that would push somewhere the user did not pick); it just sends to
    the ones it named.
    """
    available_list = list(available) if available is not None else list(CHANNELS)
    if not decision.channels:
        return available_list
    return [c for c in decision.channels if c in available_list]


def dispatch_event(
    event: rules_engine.ListingEvent,
    rule_list: Optional[Sequence[Mapping[str, Any]]] = None,
    send: bool = True,
    available_channels: Optional[Iterable[str]] = None,
    batcher: Optional[DiscordBatcher] = None,
) -> List[Dict[str, Any]]:
    """Evaluate every rule against `event`, log each decision, send what survives.

    Returns the log rows written (one per rule × channel that had something to say),
    which is what makes the worker's behaviour assertable from a test and what
    `GET /api/notifier/log` shows.

    - **Dedupe:** the log row is inserted *first*, keyed on
      `(rule, item_key, channel)`. A `None` back means the key already existed, so that
      channel is skipped without a transport call. A second scan over the same listings
      therefore writes **zero** new rows.
    - **Quiet hours:** `decision.suppressed` is logged with `status="suppressed"` and
      never sent. Its key is consumed, so the item cannot fire later either — §T18's
      "suppress rather than queue" requirement, stated and tested.
    - **`send=False`** logs without touching a transport: the dry run a test (or a
      debugging session) uses to see what *would* go out.
    - **`batcher`** (§T36) is the caller's sweep-scoped Discord buffer. When one is
      passed, a Discord row is *claimed and queued* instead of sent, and the caller's
      `flush()` does the HTTP. That is what turns "one POST per listing" into
      "ceil(N / 10) POSTs per sweep" without changing a single rule.
    """
    if rule_list is None:
        rule_list = database.get_notifier_rules(only_enabled=True)
    written: List[Dict[str, Any]] = []

    for decision in rules_engine.evaluate(rule_list, event):
        payload = decision.payload
        is_price_drop = decision.trigger in rules_engine.PRICE_DROP_TRIGGERS

        for channel in _route_channels(decision, available_channels):
            base_entry: Dict[str, Any] = {
                "rule_id": decision.rule_id,
                "trigger": decision.trigger,
                "channel": channel,
                "item_key": event.item_key,
                "title": payload.get("title"),
                "brand_name": payload.get("brand_name"),
                "platform": payload.get("platform"),
                "price": payload.get("price"),
                "item_url": payload.get("item_url"),
                "payload": {**payload, "channel": channel},
                # The per-channel key: two channels are two messages, and a rule
                # re-routed to a new channel must still fire there once.
                "dedupe_key": f"{rules_engine.dedupe_key(decision.rule_id, event)}:{channel}",
            }

            if decision.suppressed:
                row = database.log_notifier_dispatch(
                    dict(
                        base_entry,
                        status="suppressed",
                        ok=False,
                        suppressed=True,
                        reason=decision.reason,
                    )
                )
                if row:
                    written.append(row)
                continue

            if not send:
                # A dry run must not burn the dedupe key, or the real dispatch of this
                # listing could never happen. `None` stores a repeatable NULL key.
                row = database.log_notifier_dispatch(
                    dict(
                        base_entry,
                        dedupe_key=None,
                        status="dry_run",
                        ok=False,
                        reason="dry run: not sent",
                    )
                )
                if row:
                    written.append(row)
                continue

            # Claim the key *before* sending. `None` back = already claimed = deduped.
            row = database.log_notifier_dispatch(
                dict(base_entry, status="sending", ok=False, reason=decision.reason)
            )
            if row is None:
                continue

            if batcher is not None and channel in BATCHED_CHANNELS:
                # §T36: queue and let the sweep send it with its neighbours. The row is
                # already `sending` (key claimed), so nothing can slip a duplicate in
                # while it waits; `flush()` writes the verdict.
                batcher.add(row, payload, is_price_drop)
                written.append(row)
                continue

            result = _send_one(channel, payload, is_price_drop)
            status = "sent" if result.ok else "failed"
            try:
                database.finish_notifier_dispatch(
                    int(row["id"]),
                    status=status,
                    ok=result.ok,
                    # The provider's own words, not a boolean: "sent" with a 401 in
                    # `error` is impossible, and the log says which one it was.
                    error=result.error,
                    http_status=result.status,
                    latency_ms=result.latency_ms,
                    reason=decision.reason if result.ok else (result.error or decision.reason),
                )
                if not result.ok and notifier.is_retryable(result.status):
                    # §T36: the transport already retried; it still failed. Hand the key
                    # back so the next sweep can try again instead of the item being
                    # muted forever. A non-retryable status (401/404) keeps the key.
                    database.release_notifier_dispatch(
                        int(row["id"]), reason="retry after a retryable failure"
                    )
            except Exception as exc:  # a log write must never kill a scan
                print(f"[WARN] could not finalise notifier_log row {row['id']}: {exc}")
            row.update(
                status=status,
                ok=result.ok,
                error=result.error,
                http_status=result.status,
                latency_ms=result.latency_ms,
            )
            written.append(row)

    return written


def dispatch_listing_event(
    listing: Mapping[str, Any],
    is_new: bool = False,
    is_price_drop: bool = False,
    old_price: Optional[int] = None,
    watched: bool = False,
    send: bool = True,
    rule_list: Optional[Sequence[Mapping[str, Any]]] = None,
    batcher: Optional[DiscordBatcher] = None,
    is_removed: bool = False,
    removed_misses: int = 0,
) -> List[Dict[str, Any]]:
    """The worker's entry point: one listing, every enabled rule (§T18).

    `is_removed` / `removed_misses` are §T82's `watchlist_removed` event: the saved item's
    own page could not see it for `removed_misses` consecutive passes. The pass decides
    that (`watchlist.py`); this function only carries the fact to the matcher, which is
    what keeps the removal rule in one place.

    `rule_list` is the rules the sweep already loaded: the worker reads them **once per
    scan** and passes them here, because a query per listing would cost more than the
    scan. `None` falls back to reading them, so a script or a test can call this with no
    setup.

    Never raises on a rule/log/transport problem — it is called once per scraped item
    inside a sweep, and §T12's contract is that the notifier can never kill a scan. A
    failure is printed with the item key so the cause is still findable in the log.
    """
    try:
        event = rules_engine.ListingEvent(
            listing=listing,
            is_new=is_new,
            is_price_drop=is_price_drop,
            old_price=old_price,
            watched=watched,
            is_removed=is_removed,
            removed_misses=int(removed_misses or 0),
        )
        return dispatch_event(
            event, rule_list=rule_list, send=send, batcher=batcher
        )
    except Exception as exc:
        print(f"[WARN] notifier rules skipped for {listing.get('item_key')}: {exc}")
        return []