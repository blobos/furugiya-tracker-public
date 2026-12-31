"""The watched items: a **per-item** re-check, on a 2-day cadence (§T82).

The user's second half of the report:

    "I also want saved listings to be scanned regularly (2 days) and have notifications
     for price changes and removal."

This module is that pass, and the word *scanned* is the trap it exists to avoid. A saved
listing is **one page**: the item's own URL, re-read to learn two things — the price it
shows now, and whether it is still there. It is not a sweep:

- **no target, no scan job.** `targets` is untouched, `scan_runs` is untouched, and
  `run_scan()` is never called. A watch is a fact about one listing, and the constraint on
  this card is explicit: watching an item must not create a brand target or a scan job.
- **bounded.** `WATCHLIST_MAX_CHECKS_PER_PASS` items per pass, oldest `last_checked_at`
  first (a never-checked item goes first), with `scrapers.base.politeness_delay_seconds()`
  between requests. 100 items by default; a bigger watchlist is covered over several
  passes rather than in one burst.
- **attached to the daemon's existing loop, not a second scheduler.** `worker.daemon_loop()`
  (§T78) already sleeps until the next sweep; it now sleeps until the earlier of the next
  sweep and the next watchlist pass, and runs this one when that is what came due. The
  sweep's own cadence is untouched.

**A price change writes `price_history`, by the same rule the sweep already follows.**
`database.upsert_listing()` records a drop; this pass also writes the row for a *rise*,
because the history is the record of what the item cost, not only of the good news. The
event handed to the dispatcher carries the old and new price, so the
`watchlist_price_drop` alert and the history row can never disagree — they are the same
two numbers.

**Removal is defined here, in one sentence:** *a saved listing is removed when it is absent
from `WATCHLIST_REMOVAL_MISSES` consecutive passes (default 2).* A single miss is not
evidence — a 404, a WAF block or a layout change all look exactly like a removal for one
page load — so it only increments a counter; seeing the item again resets it to zero. When
the run reaches the threshold the item is deactivated (`is_active = 0`, so the feed filter
stops serving it while the API still shows *what* was removed) and `watchlist_removed` is
dispatched through the §T18 rules like any other event.

Nothing here sleeps except the politeness delay, and that one is a module-level name a test
can replace; the clock used for the schedule is a parameter (`next_pass_due_at(now=…)`), so
the cadence is pinnable without waiting two days.
"""
from __future__ import annotations

import re
from datetime import UTC, datetime, timedelta
from typing import Any, Dict, Optional

import config
import database
from alerts.dispatch import dispatch_listing_event
from alert_triggers import TRIGGER_WATCHLIST_REMOVED
from scrapers.base import polite_sleep
from scrapers.mercari import DETAIL_WAIT_MS, ITEM_DETAIL_JS, ITEM_DETAIL_SELECTOR

# The storage verbs are `database.py`'s (§T82 keeps SQL out of this module), but every
# caller of "the watchlist" — a route, a test, a script — should not have to know that.
# These are re-exported names, not wrappers: one implementation, two doors, no drift.
from database import (  # noqa: F401  (re-exported on purpose)
    add_to_watchlist,
    deactivate_watchlist_item,
    due_watchlist_rows,
    get_watchlist_item_keys,
    get_watchlist_row,
    get_watchlist_rows,
    record_watchlist_check,
    remove_from_watchlist,
    toggle_watchlist,
)


async def politeness_delay_seconds() -> None:
    """The pause between two item pages — the sweeps' own pacing, reused, not copied.

    §T82's rate limit is `polite_sleep()` (a randomised 1.5–3.0 s from `config.py`), the
    same call every scraper makes between requests. It is wrapped in a named async function
    so the *pass* can be tested without waiting seconds per item: a test replaces this one
    name with a no-op, exactly as it replaces `_open_item_page`.
    """
    await polite_sleep()

#: The removal rule's default (§T82 acceptance (e)). `config.WATCHLIST_REMOVAL_MISSES`
#: is the deployment's value; this constant is the documented default the card states.
REMOVAL_MISSES_DEFAULT = 2

#: One pass's rate limit's default, mirrored from `config.py` for the same reason.
MAX_CHECKS_PER_PASS_DEFAULT = 100

#: The pass never opens more than this many pages per pass even if `config.py` is raised
#: to something absurd: politeness is the whole point, and 1,000 page loads is not one
#: pass. Stated, so "uncapped" is never an accident of a typo.
MAX_CHECKS_PER_PASS_CEILING = 250


def rescan_hours() -> float:
    """`WATCHLIST_RESCAN_HOURS` resolved **now**: the Options override, else `.env`.

    `settings` is imported here rather than at module scope for §T78's reason: `settings`
    imports `database`, and `worker` imports both, so a module-scope import would make the
    cycle real. A settings table that cannot be read is not fatal — the `.env` default is
    a working schedule.
    """
    fallback = float(getattr(config, "WATCHLIST_RESCAN_HOURS", 48))
    try:
        import settings as app_settings

        value = float(app_settings.resolve("watchlist_rescan_hours"))
    except Exception:
        return max(0.25, fallback)
    return max(0.25, value)


def rescan_interval() -> timedelta:
    """The pass's interval as a `timedelta` (2 days by default)."""
    return timedelta(hours=rescan_hours())


def removal_misses_threshold(value: Optional[int] = None) -> int:
    """How many **consecutive** misses mean "removed". Never below 1.

    `0` is coerced to 1 rather than to "never": a number that silently disables removal
    would make the trigger look declared-but-dead, which is exactly the §T18 finding this
    card had to write down. A deployment that does not want removal alerts disables the
    rule, not the evidence.
    """
    if value is None:
        value = getattr(config, "WATCHLIST_REMOVAL_MISSES", REMOVAL_MISSES_DEFAULT)
    try:
        return max(1, int(value))
    except (TypeError, ValueError):
        return REMOVAL_MISSES_DEFAULT


def max_checks_per_pass(value: Optional[int] = None) -> int:
    """One pass's rate limit, clamped to `MAX_CHECKS_PER_PASS_CEILING`."""
    if value is None:
        value = getattr(config, "WATCHLIST_MAX_CHECKS_PER_PASS", MAX_CHECKS_PER_PASS_DEFAULT)
    try:
        resolved = int(value)
    except (TypeError, ValueError):
        resolved = MAX_CHECKS_PER_PASS_DEFAULT
    return max(1, min(resolved, MAX_CHECKS_PER_PASS_CEILING))


def should_notify_removal(misses: int, threshold: Optional[int] = None) -> bool:
    """True only once the miss run reaches the threshold — one miss is never a removal."""
    return int(misses or 0) >= removal_misses_threshold(threshold)


# ---------------------------------------------------------------------------
# The schedule — pure, so the cadence is testable without waiting two days
# ---------------------------------------------------------------------------


def next_pass_due_at(last_finished: Optional[datetime], now: Optional[datetime] = None) -> datetime:
    """When the next pass is due: `last_finished + interval`, or **now** if overdue.

    The same rule §T78 gave the sweep: the interval is measured from the end of the last
    pass, and a due time already in the past (downtime, a restart) means "run once now,
    then resume" rather than a replay of every pass that was missed.
    """
    now = now or datetime.now()
    if last_finished is None:
        return now
    due = last_finished + rescan_interval()
    return now if due <= now else due


def parse_stamp(value: Any) -> Optional[datetime]:
    """A stored naive-UTC text stamp → a naive local `datetime` (§T78's `_as_datetime`)."""
    if isinstance(value, datetime):
        return value if value.tzinfo is None else value.astimezone().replace(tzinfo=None)
    text = str(value or "").strip()
    if not text:
        return None
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is not None:
        return parsed.astimezone().replace(tzinfo=None)
    return parsed.replace(tzinfo=UTC).astimezone().replace(tzinfo=None)


def last_pass_at() -> Optional[datetime]:
    """When the last pass finished, from the newest `watchlist.last_checked_at`.

    No separate state row: the pass stamps every item it checks, so the newest stamp *is*
    the end of the last pass — with one honest caveat, that a pass with nothing to check
    leaves no stamp and therefore the interval keeps its anchor. That is the right
    direction (the schedule does not drift because the watchlist was empty).

    §T193: the schedule is **one daemon, every account** — the pass is due when *any* saved
    row anywhere has gone stale, so this reads across users on purpose. That is the one read
    in this module that is deliberately not scoped, and it is a timestamp, not a user's data:
    `get_watchlist_rows()` requires a `user_id`, so this walks the rows via the helper
    `all_watchlist_last_checked_at()` below rather than inventing a user id here.
    """
    try:
        stamps = [
            parse_stamp(stamp) for stamp in database.all_watchlist_last_checked_at()
        ]
    except Exception:
        return None
    stamps = [stamp for stamp in stamps if stamp is not None]
    return max(stamps) if stamps else None


#: A pass that has just run leaves stamps a fraction of a second old, so a purely computed
#: "due in 0.4 s" would make the daemon wake, run a pass, and wake again forever. A wait is
#: therefore either "now" (a minuable 0) or at least this long: one minute is the smallest
#: gap a fixed-authority stamp can resolve, and it costs nothing on a 48 h interval.
MIN_PASS_WAIT_SECONDS = 60.0


def due_in_seconds(now: Optional[datetime] = None) -> float:
    """Seconds until the next watchlist pass — what `worker.next_wake_seconds()` asks.

    `0.0` means "due now" and a **positive** answer is never below
    `MIN_PASS_WAIT_SECONDS`: without that floor the daemon would book a 0 s wait, run a
    pass, and book another, because the pass it just ran left `last_checked_at` a moment
    old and the next due time is those *whole seconds* + the interval (SQLite text has no
    sub-second part).
    """
    now = now or datetime.now()
    wait = (next_pass_due_at(last_pass_at(), now) - now).total_seconds()
    if wait <= 0.0:
        return 0.0
    return max(MIN_PASS_WAIT_SECONDS, wait)


# ---------------------------------------------------------------------------
# Reading one item page
# ---------------------------------------------------------------------------

_PRICE_RE = re.compile(r"[¥￥]\s*([0-9][0-9,]*)|([0-9][0-9,]*)\s*円")

#: How the pass decides an item's page no longer holds it. Two independent signals,
#: because a layout change must not read as a removal: the detail container never rendered
#: within `DETAIL_WAIT_MS`, or the URL redirected to a 404 / "not found" page, or the page
#: rendered with no price. All three are a **miss**, and the miss rule above is what makes
#: a false positive harmless — which is why it exists.
_MISSING_URL_HINTS = ("/404", "/error", "not-found", "notfound")


def parse_item_page(payload: Any) -> Dict[str, Any]:
    """A page's own answer → `{"kind": "price", "price": n}` or `{"kind": "missing"}`.

    The payload is whatever `ITEM_DETAIL_JS` returned, plus the price text the page exposes
    (`¥1,234` / `1,234円` / an `itemprop=price` content attribute). Parsing is separated
    from fetching so the decision is a pure function a test can pin with dictionaries — the
    pattern `scrapers/mercari.py` established with `_item_from_api()`.
    """
    if not isinstance(payload, dict):
        return {"kind": "missing"}
    raw = payload.get("price")
    price: Optional[int] = None
    if isinstance(raw, bool):
        price = None
    elif isinstance(raw, (int, float)):
        price = int(raw) if raw > 0 else None
    elif isinstance(raw, str):
        match = _PRICE_RE.search(raw)
        if match:
            digits = (match.group(1) or match.group(2) or "").replace(",", "")
            if digits.isdigit() and int(digits) > 0:
                price = int(digits)
    if price is None:
        return {"kind": "missing"}
    return {"kind": "price", "price": price}


#: JS that reads the price a listing page is showing. Mercari's item pages render the price
#: inside `[data-testid=price]`; `itemprop=price` is the schema.org fallback most store
#: front-ends also emit. `content` first, because a meta/attribute form cannot be
#: confused with a crossed-out original price rendered beside it.
ITEM_PRICE_JS = r"""
    () => {
        const pick = (el) => el ? (el.getAttribute('content') || el.innerText || el.textContent || '') : '';
        const node = document.querySelector('[data-testid=price]') ||
                     document.querySelector('[itemprop=price]') ||
                     document.querySelector('meta[property="product:price:amount"]');
        const text = pick(node);
        const meta = document.querySelector('meta[property="og:price:amount"]');
        return text || pick(meta);
    }
"""


async def _open_item_page(context, platform: str, item_url: str):
    """Open the item's own page and return what it shows, or `{"kind": "missing"}`.

    One request, to the platform's own listing URL (`listings.item_url`). The detail
    selectors and JS are **Mercari's** (`ITEM_DETAIL_SELECTOR`, `ITEM_DETAIL_JS`); another
    platform is answered **`{"kind": "unchecked"}`** — NOT `missing`.

    **§T183: "unchecked" is not a miss, and this was a real defect.** The docstring here used
    to say another platform answered `missing` and that "the miss rule turns into no removal
    was claimed — an honest could not check". That was false: `missing` is the same verdict a
    genuinely-removed page gives, so the pass counted it as a miss. Measured on the live DB:
    **18 of 48 saved rows are non-Mercari** (rakuten 11, trefac 2, kindal 2, bazzstore 2,
    vector_park 1), so every one of them was a **guaranteed** miss on every pass and was
    marked removed after `WATCHLIST_REMOVAL_MISSES` passes — while the listing was still on
    the store and the sweep was still re-seeing it (that reconciliation is the other half of
    this fix). A platform the reader cannot read is an honest "could not check", which must
    never move the miss counter.

    A failed load never raises out of here: it *is* "could not see it", which is exactly
    what the miss counter exists for.
    """
    if (platform or "").strip().lower() != "mercari":
        return {"kind": "unchecked"}
    page = await context.new_page()
    try:
        response = await page.goto(item_url, wait_until="domcontentloaded", timeout=40000)
        final_url = str(getattr(page, "url", item_url) or item_url)
        status = getattr(response, "status", None)
        if status in (404, 410) or any(hint in final_url for hint in _MISSING_URL_HINTS):
            return {"kind": "missing"}
        try:
            await page.wait_for_selector(ITEM_DETAIL_SELECTOR, timeout=DETAIL_WAIT_MS)
        except Exception:
            return {"kind": "missing"}
        detail = await page.evaluate(ITEM_DETAIL_JS) or {}
        price_text = await page.evaluate(ITEM_PRICE_JS)
        payload = dict(detail) if isinstance(detail, dict) else {}
        if price_text:
            payload["price"] = price_text
        return parse_item_page(payload)
    except Exception:
        return {"kind": "missing"}
    finally:
        try:
            await page.close()
        except Exception:
            pass


# ---------------------------------------------------------------------------
# The pass
# ---------------------------------------------------------------------------


def _history_row_if_needed(item_key: str, old: Optional[int], new: int) -> bool:
    """Write the `price_history` row for a change the sweep's writer did not already record.

    The sweep's `upsert_listing()` writes a row for a *drop*; this pass writes one for any
    change, so a rise is in the history too. Duplicates are avoided by asking the table
    whether this exact `(old, new)` pair is already the item's newest row rather than by
    keeping state: the pass may run when a sweep has just recorded the same drop.
    """
    if old is None or int(old) == int(new):
        return False
    with database.get_connection() as conn:
        newest = conn.execute(
            "SELECT old_price, new_price FROM price_history WHERE item_key = ? "
            "ORDER BY id DESC LIMIT 1",
            (item_key,),
        ).fetchone()
    if newest and int(newest["old_price"]) == int(old) and int(newest["new_price"]) == int(new):
        return False
    with database.get_connection() as conn:
        conn.execute(
            "INSERT INTO price_history (item_key, old_price, new_price, recorded_at) "
            "VALUES (?, ?, ?, ?)",
            (item_key, int(old), int(new), database._utc_stamp()),
        )
    return True


def _dispatch_price(listing: Dict[str, Any], old_price: int, new_price: int,
                    rules: list, batcher) -> None:
    """Hand one price change to the §T18 dispatcher as a `watched` price-drop event.

    `is_price_drop` is true only when the price fell — `watchlist_price_drop` is a *drop*
    rule, and a rise recorded in the history must not fire it. `watched=True` because the
    row is, by construction, in the watchlist.
    """
    dispatch_listing_event(
        {**listing, "price": new_price},
        is_price_drop=new_price < old_price,
        old_price=old_price,
        watched=True,
        rule_list=rules,
        batcher=batcher,
    )


def _dispatch_removed(row: Dict[str, Any], listing: Optional[Dict[str, Any]],
                      misses: int, rules: list) -> None:
    """Hand one removed watch to the §T18 dispatcher as a `watchlist_removed` event."""
    payload = dict(listing or {})
    payload.update(
        item_key=row.get("item_key"),
        platform=payload.get("platform") or row.get("platform") or "",
        title=payload.get("title") or f"Saved listing {row.get('item_key')}",
        brand_name=payload.get("brand_name") or "Designer Fashion",
    )
    dispatch_listing_event(
        payload,
        is_removed=True,
        removed_misses=misses,
        watched=True,
        rule_list=rules,
    )


def _apply_price(row: Dict[str, Any], listing: Optional[Dict[str, Any]],
                 new_price: int) -> Dict[str, Any]:
    """Record a price the rescan saw, in `listings`, `price_history` and the watch row.

    `listings` first, through `upsert_listing()` — the sweep's own writer — so the feed, the
    price-drop pill and the history all move together and a later sweep cannot
    "re-discover" a price this pass already stored. It is handed the **stored** row's
    identity and descriptive fields, because the pass only learned a price; that writer
    `COALESCE`-protects an empty `image_url`, so this cannot erase enrichment.
    Returns the stored row after the write (what the dispatcher's event is built from).
    """
    stored = dict(listing or {})
    old_price = stored.get("price")
    database.upsert_listing(
        item_key=row["item_key"],
        platform=stored.get("platform") or row.get("platform") or "",
        brand_name=stored.get("brand_name") or "",
        title=stored.get("title") or "",
        price=int(new_price),
        item_url=stored.get("item_url") or "",
        is_sold=stored.get("is_sold") or 0,
    )
    old = int(old_price) if old_price is not None else None
    _history_row_if_needed(row["item_key"], old, int(new_price))
    return database.get_listing(row["item_key"]) or {
        **stored, "item_key": row["item_key"], "price": int(new_price)
    }


async def run_watchlist_pass(context, *, max_checks: Optional[int] = None,
                             now: Optional[datetime] = None,
                             user_id: Optional[int] = None) -> Dict[str, Any]:
    """One pass over the saved items: re-read each one's own page, then notify.

    The whole pass is described by its return value, which is also its log line:

        {"checked": n, "found": n, "changed": n, "missing": n, "removed": n,
         "failed": n, "max_checks": n, "interval_hours": 48}

    Three properties the daemon loop depends on:

    - **per item.** `database.due_watchlist_rows(limit)` is the entire work list — one row,
      one page load, one verdict. No target is queried and no sweep is started, which is
      what `test_the_watchlist_rescan_does_not_sweep_the_catalogue` measures.
    - **bounded.** `max_checks` (default `WATCHLIST_MAX_CHECKS_PER_PASS`, ceiling 250),
      oldest `last_checked_at` first, `politeness_delay_seconds()` between requests.
    - **never fatal.** One item's failure (a timeout, a navigation error, a notifier
      blow-up) is booked and the pass continues; the daemon must not lose a whole pass to
      one bad listing.

    **§T193 — `user_id` scopes the pass, and `None` means "every account".** The daemon's
    scheduled pass (`worker.run_watchlist_pass_safely`) checks every account's due rows and
    the manual `POST /api/watchlist/rescan` route passes the caller's own id, so a user
    re-checking their saves cannot make the server load somebody else's pages. `user_id=None`
    is the daemon's "all accounts" form; it is never a route's default — the route always
    passes a real id.
    """
    from alerts.dispatch import DiscordBatcher

    checks = max_checks_per_pass(max_checks)
    interval_hours = rescan_hours()
    result: Dict[str, Any] = {
        "checked": 0, "found": 0, "changed": 0, "missing": 0, "removed": 0,
        "failed": 0, "unchecked": 0, "max_checks": checks, "interval_hours": interval_hours,
    }

    rows = database.due_watchlist_rows(checks, user_id)
    # §T193: every write below carries the row's own `user_id`, so one account's verdict
    # cannot touch another's row for the same listing. `user_id` is `None` only for the
    # daemon's all-accounts pass; the manual route always passes a real id.
    if not rows:
        print("[WATCHLIST] nothing saved: pass skipped (no request, no target)")
        return result

    # §T18's rule, applied here: the rules are read ONCE per pass, not per item.
    try:
        rules = database.get_notifier_rules(only_enabled=True)
    except Exception as exc:
        print(f"[WARN] watchlist rules unavailable, history still written: {exc}")
        rules = []
    batcher = DiscordBatcher() if rules else None

    threshold = removal_misses_threshold()
    print(
        f"[WATCHLIST] checking {len(rows)} saved item(s) (at most {checks} per pass, "
        f"every {interval_hours:g} h; removal after {threshold} consecutive miss(es))"
    )

    for index, row in enumerate(rows):
        if index:
            await politeness_delay_seconds()
        item_key = row.get("item_key") or ""
        # §T193: the row's OWN owner, not the pass's argument. The daemon's all-accounts pass
        # has no user in hand, so each row carries its own `user_id` and every write below is
        # scoped by THAT — a verdict can only ever land on the row it was reached from.
        row_user_id = row.get("user_id")
        listing = database.get_listing(item_key)
        if not listing or not listing.get("item_url"):
            # The row aged out of `listings` (retention): there is no URL to read. Not a
            # miss — nothing was looked at, so nothing is claimed.
            print(f"[WATCHLIST] {item_key}: no stored URL, skipped (not counted as a miss)")
            continue

        result["checked"] += 1
        try:
            seen = await _open_item_page(
                context,
                listing.get("platform") or row.get("platform"),
                listing["item_url"],
            )
        except Exception as exc:
            print(f"[WATCHLIST] {item_key}: could not check ({exc})")
            seen = {"kind": "missing"}

        if seen.get("kind") == "price":
            price = int(seen["price"])
            old_price = row.get("last_price")
            database.record_watchlist_check(item_key, row_user_id, price=price, found=True)
            result["found"] += 1
            if old_price is None:
                continue  # the first check of an unpriced row: now it has a baseline
            if int(old_price) == price:
                continue
            result["changed"] += 1
            stored = _apply_price(row, listing, price)
            print(f"[WATCHLIST] {item_key}: ¥{int(old_price):,} -> ¥{price:,}")
            try:
                _dispatch_price(stored, int(old_price), price, rules, batcher)
            except Exception as exc:
                print(f"[WARN] watchlist price alert failed for {item_key}: {exc}")
            continue

        if seen.get("kind") == "unchecked":
            # §T183: the reader cannot read this platform's page (only Mercari's selectors are
            # known). Not a miss — nothing was looked at, so nothing is claimed. Counting this
            # was the measured defect: 18 of 48 live saves are non-Mercari and every one was a
            # guaranteed miss on every pass.
            result["unchecked"] = int(result.get("unchecked") or 0) + 1
            print(f"[WATCHLIST] {item_key}: no reader for this platform, skipped (not a miss)")
            continue

        result["missing"] += 1
        updated = database.record_watchlist_check(item_key, row_user_id, found=False)
        misses = int(updated.get("missed_checks") or 0)
        print(f"[WATCHLIST] {item_key}: could not see it (miss {misses}/{threshold})")
        if not should_notify_removal(misses, threshold):
            continue
        result["removed"] += 1
        database.deactivate_watchlist_item(item_key, row_user_id)
        print(f"[WATCHLIST] {item_key}: REMOVED after {misses} consecutive missed pass(es)")
        try:
            _dispatch_removed(row, listing, misses, rules)
        except Exception as exc:
            print(f"[WARN] watchlist removal alert failed for {item_key}: {exc}")

    try:
        if batcher is not None and len(batcher):
            batcher.flush()
    except Exception as exc:
        print(f"[WARN] could not flush queued watchlist alerts: {exc}")

    print(
        f"[WATCHLIST] pass finished: {result['checked']} checked, {result['found']} still "
        f"listed, {result['changed']} price change(s), {result['missing']} miss(es), "
        f"{result['removed']} removed"
    )
    return result