import asyncio
import argparse
import sys
from collections import Counter
from datetime import UTC, date, datetime, time as dtime, timedelta
from time import monotonic
from typing import Optional, List, Dict, Any, Tuple

# The module as well as the names: §T78's dials are re-read at every sweep
# (`daemon_cadence()`), so a value reloaded by a test or a settings change is seen
# rather than a copy frozen at import.
import config as config_module
from config import (
    DAILY_SCAN_HOUR, 
    DAILY_SCAN_MINUTE,
    FULL_PREFERRED_HOUR,
    INCREMENTAL_PREFERRED_HOUR,
    DEFAULT_HEADLESS,
    CAPTCHA_DISPLAY,
    VNC_URL,
    DISABLED_PLATFORMS,
    FULL_RESWEEP,
    is_platform_disabled,
    MAX_CONSIGNMENT_TARGETS_PER_PLATFORM,
    BUDGETED_PLATFORMS,
    MAX_SECONDS_PER_PLATFORM,
    NOTIFIER_EMBEDS_PER_POST,
    NOTIFIER_MAX_ATTEMPTS,
    NOTIFIER_MAX_RETRY_WAIT_SEC,
)
from database import (
    init_db, 
    get_targets, 
    get_brands,
    get_known_item_keys,
    upsert_listing, 
    record_scan_start, 
    record_scan_end,
    append_scan_error,
    update_exchange_rate,
    # §T126: the all-targets sweep. `update_exchange_rate` stays imported because §T123's
    # `force_refresh` path and the CLI still use it, and because this file must not be the only
    # place it is reachable from.
    update_exchange_rates,
    get_exchange_rate_status,
    reap_stale_scans,
    mark_targets_scanned,
    get_notifier_rules,
    get_viewed_item_keys,
    get_watchlist_item_keys,
    last_finished_sweep,
    recent_sweep_kinds,
)
import scan_schedule
# §T82: the saved items' own per-item re-check. Imported as a module so `daemon_loop()` can
# ask it when its next pass is due, and so a test can drive it without a browser.
import watchlist
from scrapers.base import BrowserManager, polite_sleep, reset_waf_blocks, get_waf_blocks, get_pending_captcha, force_clear_pending_captcha, set_captcha_allowed, captcha_allowed, aliases_for_target, brand_name_for_row
from scrapers.mercari import scrape_mercari
from scrapers.rakuten import scrape_rakuten
from scrapers.vector_park import scrape_vector_park
from scrapers.bazzstore import scrape_bazzstore
from scrapers.secondstreet import scrape_secondstreet
from scrapers.ragtag import scrape_ragtag
from scrapers.trefac import scrape_trefac
from scrapers.kindal import scrape_kindal
from scrapers.consignment import scrape_consignment_store
from alerts.dispatch import DiscordBatcher, dispatch_listing_event
from categories import resolve_category
from retention import run_retention_cleanup


def run_retention_safely() -> Optional[Dict[str, int]]:
    """Run the retention pass and never raise into a scan or the daemon loop.

    The daemon is the only process in a `--daemon` deployment that stays up long
    enough for rows to age out, so a failed cleanup must not kill the scheduler that
    would have retried it tomorrow (TASKS.md §T15).
    """
    try:
        # Retention is the first thing a fresh process can touch: at daemon start (before
        # the first run_scan(), which is what normally creates the schema) and in --prune
        # (which calls nothing else). sqlite3.connect() opens an empty DB without complaint,
        # so without this the first DELETE FROM listings raised "no such table: listings"
        # and the pass logged "skipped" -- an empty database reported as a cleanup failure.
        # init_db() is idempotent.
        init_db()
        return run_retention_cleanup()
    except Exception as exc:
        print(f"[retention] skipped: {exc}")
        return None

def resolve_stored_brand(
    brand_name: str,
    target_brand: str,
    brand_catalogue: Optional[List[Dict[str, Any]]],
) -> str:
    """§T48: the single label a row is stored under.

    `brand_name` is what the platform reader resolved (an alias / vendor, or the
    platform's own label) and `target_brand` is the brand the target searched for.
    The result is the catalogue's spelling of the first of them that resolves, else
    `scrapers.base.UNRESOLVED_BRAND`. Kept as its own function so
    `tools/probe_brand_labels.py` can ask the writer's own question about a stored
    row, and can never disagree with the sweep about what that row *should* say.
    """
    return brand_name_for_row({"brand_name": brand_name}, target_brand, brand_catalogue)


def canonicalise_stored_brands(
    items: List[Dict[str, Any]],
    target_brand: str,
    brand_catalogue: Optional[List[Dict[str, Any]]],
) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
    """§T48: the stored `brand_name` of a whole batch -> `(items, relabelled)`.

    One place, after every platform's gate and before `upsert_listing()`, so it
    applies to all of them: Mercari / Rakuten, which stamp the *target's* brand,
    and the consignment stores, which hand over the card's own spelling. The label
    becomes the catalogue's spelling (`commedesgarcons` -> "Comme des Garçons",
    `コムデギャルソン` -> "Comme des Garçons"); a value that names no catalogue
    brand and no target is filed as `Unresolved`, never as itself.

    **Nothing is dropped.** The feed counts `brand_name` and filters on it, so a
    row has to carry *some* name for its number and its listings to agree; the
    `Unresolved` group is visible rather than hidden. `relabelled` is the log line's
    evidence: one `"before -> after"` key per change with its row count, empty when
    every row already carried the right spelling.

    Without a catalogue the batch is returned untouched (pre-T48 behaviour, which
    is what the wrong answers above are -- tests and probes only; every production
    caller passes one).
    """
    relabelled: Counter = Counter()
    if brand_catalogue is None:
        return items, {}
    stored: List[Dict[str, Any]] = []
    for row in items:
        before = row.get("brand_name") or ""
        after = brand_name_for_row(row, target_brand, brand_catalogue)
        if after != before:
            relabelled[f"{before or '(blank)'} -> {after}"] += 1
        stored.append({**row, "brand_name": after})
    return stored, dict(relabelled)


def _batched_post_count(alert_count: int) -> int:
    """How many Discord POSTs `alert_count` alerts take — for the `[NOTIFY]` log line.

    Kept pure and separate so the number in the log is arithmetic, not an estimate: it
    is `ceil(n / NOTIFIER_EMBEDS_PER_POST)`, the same split
    `notifier.discord_batch_payload()` performs.
    """
    per_post = max(1, int(NOTIFIER_EMBEDS_PER_POST or 1))
    return (int(alert_count) + per_post - 1) // per_post


def scannable_targets(targets: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Drop targets whose platform is parked in `config.DISABLED_PLATFORMS` (§T10).

    Kept pure so the skip is unit-testable without launching a browser.
    """
    return [t for t in targets if not is_platform_disabled(t.get("platform", ""))]


def select_targets_for_scan(targets: List[Dict[str, Any]],
                            per_platform_cap: Optional[int] = None,
                            budgeted_platforms: Optional[set] = None) -> List[Dict[str, Any]]:
    """Cap a sweep's consignment targets per store, oldest-scanned first (§T2).

    The catalog now seeds one target per brand per consignment store (50 brands x
    4 scannable stores = 200 targets), which would otherwise add roughly an hour to
    every sweep (TASKS.md section T2). The cap is applied per platform and ordered
    by `last_scanned_at` ascending, never-scanned first, so every brand is still
    reached -- just spread over several sweeps. Mercari/Rakuten are never capped.

    Pure (no DB, no browser) so the rotation is unit-testable.
    `per_platform_cap=0` (or negative) means "scan everything".
    """
    cap = MAX_CONSIGNMENT_TARGETS_PER_PLATFORM if per_platform_cap is None else per_platform_cap
    capped = BUDGETED_PLATFORMS if budgeted_platforms is None else budgeted_platforms
    if cap <= 0:
        return list(targets)

    def platform_of(target: Dict[str, Any]) -> str:
        return (target.get("platform") or "").strip().lower()

    grouped: Dict[str, List[Dict[str, Any]]] = {}
    for target in targets:
        if platform_of(target) in capped:
            grouped.setdefault(platform_of(target), []).append(target)

    keep: List[Dict[str, Any]] = []
    for platform in sorted(grouped):
        ordered = sorted(
            grouped[platform],
            key=lambda t: ((t.get("last_scanned_at") or ""), t.get("id") or 0),
        )
        keep.extend(ordered[:cap])

    # Uncapped platforms keep their original (platform, brand) order; the capped
    # ones follow in rotation order. `run_scan()` then interleaves the result
    # (`interleave_platforms`), so this order decides *which* targets are scanned,
    # not the order the browser visits them in.
    return [t for t in targets if platform_of(t) not in capped] + keep


def interleave_platforms(targets: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Round-robin one target per platform, oldest-scanned first inside each (§T29).

    `get_targets()` returns the sweep in `platform ASC` order and
    `select_targets_for_scan()` appends the budgeted stores last, so every sweep used
    to begin with the same ~70 minutes of Mercari (88 targets) and Rakuten (141).
    Both full sweeps ever attempted were killed inside that window (2026-10-30 and
    2026-10-31, `status='abandoned'`), which is why the four consignment stores had
    never been scanned once while Mercari already held 23k rows. Interleaving means a
    sweep cut short anywhere has still advanced every platform by the same number of
    targets, instead of spending its whole budget on the first two.

    Pure (no DB, no browser) so the order is unit-testable.
    """
    queues: Dict[str, List[Dict[str, Any]]] = {}
    platforms: List[str] = []
    for target in targets:
        platform = (target.get("platform") or "").strip().lower()
        if platform not in queues:
            queues[platform] = []
            platforms.append(platform)
        queues[platform].append(target)

    for platform in platforms:
        queues[platform].sort(
            key=lambda t: ((t.get("last_scanned_at") or ""), t.get("id") or 0)
        )

    merged: List[Dict[str, Any]] = []
    round_index = 0
    while True:
        added = False
        for platform in platforms:
            queue = queues[platform]
            if round_index < len(queue):
                merged.append(queue[round_index])
                added = True
        if not added:
            return merged
        round_index += 1


def select_brand_targets(targets: List[Dict[str, Any]],
                         brand_filter: Optional[str]) -> List[Dict[str, Any]]:
    """Keep the targets `run_scan(brand_filter=...)` will scan (TASKS.md §T85).

    The predicate used to live inline in `run_scan()`; it is here so "a brand pull is that
    brand's targets, not a sweep" can be asserted without a browser. Unchanged in
    behaviour: a case-insensitive SUBSTRING on `brand_name`, so the CLI (`--brand <name>`)
    still finds every row naming the brand. An empty/absent filter keeps every target —
    that is a sweep, and it is what §T85's per-brand route must never produce.
    """
    wanted = (brand_filter or "").strip().lower()
    if not wanted:
        return list(targets)
    return [t for t in targets if wanted in (t.get("brand_name") or "").lower()]


# ---------------------------------------------------------------------------
# A brand pull's own state (TASKS.md §T85)
# ---------------------------------------------------------------------------
# `POST /api/brands/{id}/scan` answers straight away and the scan runs in the background,
# so the Brands page needs somewhere to read "what happened to my pull". `IS_SCAN_RUNNING`
# answers "is a scan going at all"; this answers "how did MY pull end", which is the
# difference between a green tick and a truthful one.
#
# Process-local on purpose, and that is a stated limitation rather than an oversight: the
# scan itself runs in the dashboard process (the route calls `run_scan()` in an asyncio
# task), so the state and the work live in the same place. A pull started there while the
# daemon container is sweeping cannot see the daemon's flag — the daemon is a separate
# process — which is why `IS_SCAN_RUNNING` is still checked inside `run_scan()` itself:
# the worst case is a pull that returns `{"status": "busy"}` and is recorded as failed,
# never two browsers racing for one context.
#
# Keyed by brand id. One entry is all the UI needs (a newer pull replaces an older one,
# and a pull in flight cannot be replaced at all — the route refuses while one runs).
_BRAND_PULLS: Dict[int, Dict[str, Any]] = {}

BRAND_PULL_STATES = ("running", "done", "failed")


def record_brand_pull_state(brand_id: int, *, state: str, name: str = "",
                            target_count: int = 0, message: str = "",
                            new_items: int = 0, price_drops: int = 0,
                            total_targets: int = 0,
                            started_at: Optional[str] = None,
                            finished_at: Optional[str] = None) -> Dict[str, Any]:
    """Store how one brand's newest pull stands; returns the stored entry (§T85)."""
    try:
        key = int(brand_id)
    except (TypeError, ValueError):
        return {}
    if state not in BRAND_PULL_STATES:
        # A typo must not invent a state the UI cannot render: refuse loudly.
        raise ValueError(f"unknown pull state {state!r}; expected one of {BRAND_PULL_STATES}")
    entry = dict(_BRAND_PULLS.get(key) or {})
    entry.update({
        "brand_id": key,
        "brand_name": name or entry.get("brand_name") or "",
        "state": state,
        "message": message,
        # 0 means "not stated here", so a later call never erases the count an earlier one
        # knew (the route sets it, then `_finish_brand_pull()` closes the pull without it).
        "target_count": int(target_count) if target_count else int(entry.get("target_count") or 0),
        "total_targets": int(total_targets),
        "new_items": int(new_items),
        "price_drops": int(price_drops),
        "started_at": started_at or entry.get("started_at"),
        "finished_at": finished_at,
    })
    _BRAND_PULLS[key] = entry
    return dict(entry)


def brand_pull_state(brand_id: int) -> Optional[Dict[str, Any]]:
    """The newest pull for one brand, or `None` when it was never pulled this process."""
    try:
        entry = _BRAND_PULLS.get(int(brand_id))
    except (TypeError, ValueError):
        return None
    return dict(entry) if entry else None


def brand_pull_running(brand_id: int) -> bool:
    """True when *this* brand has a pull in flight (a different brand may be running)."""
    entry = brand_pull_state(brand_id) or {}
    return entry.get("state") == "running"


def clear_brand_pull_state() -> None:
    """Drop every recorded pull. Used by the tests, and by nothing in production."""
    _BRAND_PULLS.clear()


def _utc_text(moment: Optional[datetime] = None) -> str:
    """`YYYY-MM-DD HH:MM:SS` in UTC, the spelling `targets.last_scanned_at` uses."""
    return (moment or datetime.now(UTC)).strftime("%Y-%m-%d %H:%M:%S")


def _finish_brand_pull(brand_id: Optional[int], result: Dict[str, Any]) -> None:
    """Turn `run_scan()`'s own answer into the state a brand's row renders (§T85).

    Only a `completed` / `completed_with_warnings` scan is `done`. Everything else —
    `busy` (another scan got the lock first), `failed` (a crash, or no browser) — is
    recorded `failed` with the reason `run_scan()` gave, which is the whole point: a green
    tick for a scan that did not finish is exactly the lie this card forbids.

    Never raises: this runs on the crash path too, and a bookkeeping error must not turn a
    recorded scan into an unhandled exception.
    """
    if not brand_id:
        return
    try:
        outcome = (result or {}).get("status")
        finished = _utc_text()
        if outcome in ("completed", "completed_with_warnings"):
            new_items = int((result or {}).get("new_items") or 0)
            found = int((result or {}).get("total_found") or 0)
            message = f"Pulled {int((result or {}).get('total_targets') or 0)} target(s): {found} found, {new_items} new."
            record_brand_pull_state(
                brand_id, state="done", message=message,
                total_targets=int((result or {}).get("total_targets") or 0),
                new_items=new_items,
                price_drops=int((result or {}).get("price_drops") or 0),
                finished_at=finished,
            )
            return
        reason = (result or {}).get("message") or (result or {}).get("error") or (
            f"the scan ended with status {outcome!r}"
        )
        record_brand_pull_state(
            brand_id, state="failed", message=str(reason), finished_at=finished,
        )
    except Exception as state_err:  # a bookkeeping bug must not mask the scan result
        print(f"[WARN] could not record the brand pull state: {state_err}")


class PlatformBudget:
    """Per-platform wall-clock slice for one sweep (TASKS.md §T30).

    `interleave_platforms()` gave every platform its *turn* (§T29); this gives every
    platform a *bounded* turn. At the measured ~19 s per target, Rakuten's 141 targets
    are ~45 minutes of a sweep whose clock is ~2 hours -- the §T29 failure in slow
    motion, where the stores queued behind one slow store never start.

    The clock is a parameter of every method (`now`), never an internal
    `time.monotonic()` call, so the slice is unit-testable without sleeping.

    Three semantics worth stating, because each one is a decision:

    - The slice starts at the platform's *first* target (`may_scan()` opens it), not
      at the sweep's start. A platform queued behind another must not lose its turn
      waiting for it -- that would re-create the unfairness this removes.
    - A target that has started always finishes; the check happens before the *next*
      target. Aborting a page walk mid-flight would store a partial page and call it a
      complete one, and the overshoot is bounded by one target anyway.
    - `max_seconds <= 0` never cuts (config default is 1800; `0` = unlimited, the same
      convention as `MAX_KEPT_PER_TARGET` and the consignment cap).
    """

    def __init__(self, max_seconds: Optional[int] = None):
        self.max_seconds = (
            MAX_SECONDS_PER_PLATFORM
            if max_seconds is None
            else max(0, int(max_seconds))
        )
        self._started: Dict[str, float] = {}
        self.spent_seconds: Dict[str, float] = {}

    def may_scan(self, platform: str, now: float) -> bool:
        """True when `platform` may start another target at `now` (opens its slice)."""
        if self.max_seconds <= 0:
            return True
        started = self._started.setdefault(platform, now)
        # Keep `spent()` honest at the moment of the check: this is the elapsed slice,
        # and it is the number the `[budget]` cut-off note prints.
        self.spent_seconds[platform] = max(0.0, now - started)
        return (now - started) < self.max_seconds

    def record(self, platform: str, now: float) -> None:
        """Book the clock for `platform` after a target (or its pacing sleep)."""
        started = self._started.setdefault(platform, now)
        self.spent_seconds[platform] = max(0.0, now - started)

    def spent(self, platform: str) -> float:
        return self.spent_seconds.get(platform, 0.0)


def close_platform_runs(platform_runs: Dict[str, int],
                        platform_totals: Dict[str, Dict[str, int]],
                        platform_errors: Dict[str, List[str]],
                        extra_error: Optional[str] = None) -> None:
    """Close the per-platform `scan_runs` rows opened by this sweep (§T30).

    One row per platform per sweep, each pointing at the sweep's own row through
    `sweep_id`, is what makes a platform's share of a sweep measurable instead of
    inferred from whatever `listings` happened to change. Never raises: this runs on
    the crash path too, where the caller already has an exception in hand.
    """
    for platform, child_id in platform_runs.items():
        totals = platform_totals.get(platform, {})
        lines = list(platform_errors.get(platform, []))
        if extra_error:
            lines.append(extra_error)
        try:
            record_scan_end(
                child_id,
                totals.get("found", 0),
                totals.get("new", 0),
                totals.get("drops", 0),
                status=(
                    "failed" if extra_error
                    else ("completed_with_warnings" if lines else "completed")
                ),
                error_log="\n".join(lines),
            )
        except Exception as close_err:
            print(f"[WARN] Could not close the {platform} scan run #{child_id}: {close_err}")


def known_keys_for_scan(targets: List[Dict[str, Any]],
                        full_resweep: Optional[bool] = None) -> Dict[str, set]:
    """Per-platform `item_key` sets for the known-key stop, or `{}` for a full sweep.

    The incremental stop of TASKS.md §T13.5: the scrapers hand these to
    `base.paginate(known_keys=...)`, which stops a target as soon as a page's cards
    are all already stored (every store is sorted newest-first, so the rest is older
    stock). `FULL_RESWEEP=1` -- or `full_resweep=True` from the daemon, which forces
    one exhaustive sweep a day -- returns nothing, so every page is re-read and price
    drops / sold flags are refreshed.
    """
    full = FULL_RESWEEP if full_resweep is None else full_resweep
    if full:
        print("[SWEEP] full resweep: every page of every target is re-read (FULL_RESWEEP=1)")
        return {}
    platforms = sorted({
        (t.get("platform") or "").strip().lower() for t in targets
    })
    # Only the platforms that walk pages through `paginate()` need a set; mercari's
    # token walk pages through its own hook and keeps its DOM fallback path.
    wanted = [p for p in platforms if p and p not in ("mercari", "2ndstreet", "ragtag")]
    known = {p: get_known_item_keys(p) for p in wanted}
    total = sum(len(v) for v in known.values())
    if total:
        print(
            "[SWEEP] known-key stop armed: "
            + ", ".join(f"{p} {len(v)}" for p, v in known.items() if v)
            + " (a target stops once a page is all-stored; FULL_RESWEEP=1 re-reads all)"
        )
    return {p: v for p, v in known.items() if v}


def should_full_resweep(sweeps_since_full: int,
                        cadence: Optional["scan_schedule.Cadence"] = None) -> bool:
    """True when the sweep due now should be the exhaustive one (§T13.5, §T78).

    The known-key stop is what makes a repeat sweep cheap, but cheap is only safe
    while *something* still re-reads the stored rows: without a forced full sweep every
    sweep after the first would stop on the same known keys and a price drop or a sold
    flag would freeze at whatever the first incremental sweep saw.

    Pre-§T78 this was `last_full_sweep != today` -- one full sweep per CALENDAR DAY,
    held in the process. That is wrong for an interval schedule in both directions: at
    6 h it made every sweep of the day after the first incremental for no reason, and
    a restart reset it, so a container restarted often made every sweep full. The
    cadence is now a COUNT (`scan_schedule.kind_for_next_sweep`), read back from
    `scan_runs`, so it is the same answer before and after a restart.
    """
    cadence = cadence or scan_schedule.Cadence.from_settings(
        getattr(config_module, "SCAN_INTERVAL_HOURS", None),
        getattr(config_module, "FULL_RESWEEP_EVERY_DAYS", None),
    )
    return scan_schedule.kind_for_next_sweep(int(sweeps_since_full or 0), cadence) == (
        scan_schedule.KIND_FULL
    )


# Global scanning lock so concurrent manual scans don't clash
IS_SCAN_RUNNING = False
CURRENT_SCAN_PROGRESS = {"status": "idle", "scanned": 0, "total": 0, "new": 0, "drops": 0, "blocked": 0, "awaiting_captcha": None}

async def run_scan(brand_filter: Optional[str] = None, platform_filter: Optional[str] = None, headless: bool = DEFAULT_HEADLESS, allow_captcha: Optional[bool] = None, display: Optional[str] = None, full_resweep: Optional[bool] = None, kind: Optional[str] = None, brand_id: Optional[int] = None) -> Dict[str, Any]:
    """
    Executes a scan over active targets.
    Can be called via CLI or directly via the FastAPI on-demand scan endpoint.

    `full_resweep` overrides `config.FULL_RESWEEP` for this one call: `None` keeps the
    env value (the CLI and the API path), `True` re-reads every page, and the daemon
    passes `True` on every `FULL_RESWEEP_EVERY_DAYS`-th sweep so a sweep the known-key
    stop made cheap never leaves the stored rows stale (TASKS.md §T13.5).

    `kind` (`incremental` / `full`, TASKS.md §T78) is recorded on the sweep's own
    `scan_runs` row so the cadence can be *proved* rather than inferred from a log
    line. `None` keeps the pre-§T78 NULL for a CLI or UI-triggered scan, which is not
    the schedule's business.

    `brand_id` (TASKS.md §T85) is for a caller that must *report* on one brand's pull:
    `POST /api/brands/{id}/scan` passes it, and this function records the pull's own
    outcome (`running` -> `done` / `failed`) under that id, so the Brands page can show
    what actually happened instead of a tick it hoped for. The scan itself is the same
    `brand_filter` scan; the id never selects a target, so a wrong id cannot widen one.
    """
    global IS_SCAN_RUNNING, CURRENT_SCAN_PROGRESS
    if IS_SCAN_RUNNING:
        # §T85: a pull that loses the race for the lock is a FAILED pull, not a queued one.
        # There is no queue on purpose: the browser context is single, and a second scan
        # waiting in the dark would open a second browser the moment the first released it.
        busy = {"status": "busy", "message": "A scan is already running."}
        _finish_brand_pull(brand_id, busy)
        return busy

    IS_SCAN_RUNNING = True
    # Bound before the filter runs so the crash handler can always close a pull that never
    # got as far as counting its targets.
    brand_pull_brand_id: Optional[int] = int(brand_id) if brand_id else None
    brand_pull_targets = 0
    # Initialised before the try so the crash handler below can always close
    # the scan run, even when the failure happens before they are assigned.
    run_id: Optional[int] = None
    total_found = 0
    new_items_count = 0
    price_drops_count = 0
    # Per-target failures, kept across the whole run so the crash handler below can
    # still close the row with everything that went wrong before the crash.
    errors: List[str] = []
    # One `scan_runs` row per platform per sweep (§T30), opened on that platform's
    # first target and closed by `close_platform_runs()` -- including on the crash
    # path, so a killed sweep leaves no per-platform row stuck on 'running'.
    platform_runs: Dict[str, int] = {}
    platform_totals: Dict[str, Dict[str, int]] = {}
    platform_errors: Dict[str, List[str]] = {}
    # §T36: bound here, not after the rules read, so the `finally` flush-before-exit
    # below cannot hit an unbound name when the scan fails before it gets that far.
    discord_batcher: Optional[DiscordBatcher] = None
    try:
        # Honour the human-in-the-loop toggle for this scan (worker flag / env default).
        if allow_captcha is not None:
            set_captcha_allowed(allow_captcha)
        # Display a headed (human-solvable) browser should appear on. A headless browser
        # renders nothing a human could look at, so only a headed scan needs this.
        solve_display = display if display is not None else CAPTCHA_DISPLAY
        if not headless:
            if captcha_allowed():
                print(
                    f"[CAPTCHA] interactive solve enabled -> headed browser on DISPLAY={solve_display} "
                    f"· solve surface: {VNC_URL}"
                )
            else:
                print(
                    f"[CAPTCHA] headed browser on DISPLAY={solve_display}, but interactive challenges "
                    "are disabled (no human hand-off): a challenge will be skipped. Pass "
                    "--allow-captcha (or enable it in the UI) to hand it to a human."
                )
        reset_waf_blocks()
        init_db()
        # Close any scan row left behind by a previous crashed run, so the UI can
        # never report two scans at once.
        try:
            reap_stale_scans("new scan started")
        except Exception as reap_err:
            print(f"[WARN] Stale scan cleanup skipped: {reap_err}")

        targets = get_targets(platform=platform_filter, only_active=True)
        # §T18: the notifier's two inputs are read **once per sweep**, not per listing.
        # `notifier_rules` is a handful of rows but the worker stores thousands of items
        # per scan, and a query per item would cost more than the scan itself. A rule
        # edited mid-sweep therefore takes effect on the next sweep — the same freshness
        # `notifier` credentials have had since §T12, and the reason editing a rule never
        # needs a restart.
        # §T48: loaded once, on the first target that stores rows (not here), so a
        # sweep that finds nothing never pays for it and a missing `brands` table
        # cannot break a scan. `None` = not loaded yet; `[]` = no catalogue, so the
        # labels are kept as the scrapers resolved them (the pre-T48 behaviour).
        brand_catalogue: Optional[List[Dict[str, Any]]] = None
        labelled = Counter()
        try:
            notify_rules = get_notifier_rules(only_enabled=True)
        except Exception as notify_err:
            # A rules read must never stop a scan from storing listings.
            print(f"[WARN] notifier rules unavailable, no alerts this sweep: {notify_err}")
            notify_rules = []
        # §T82: `watched=` now reads the **watchlist** table, not `viewed_items`. §T18 wired
        # trigger 5 to the Mark-all-seen store, which the save/star button never wrote — so a
        # rule a user enabled could not fire for an item a user had actually saved. The
        # sweep keeps the trigger working for saved items a sweep happens to re-read; the
        # watchlist pass (`watchlist.py`) is what re-reads them on its own 2-day cadence.
        try:
            watched_keys = set(get_watchlist_item_keys())
        except Exception as watched_err:
            print(f"[WARN] watchlist unavailable ('watchlist_price_drop' rules skip): {watched_err}")
            watched_keys = set()
        if notify_rules:
            print(
                f"[NOTIFY] {len(notify_rules)} enabled rule(s): "
                + ", ".join(f"#{rule.get('id')} {rule.get('trigger')}" for rule in notify_rules)
            )
            print(
                f"[NOTIFY] Discord batches: up to {NOTIFIER_EMBEDS_PER_POST} embed(s) per "
                f"POST, up to {NOTIFIER_MAX_ATTEMPTS} attempt(s) per POST "
                f"(retry honours Retry-After, capped at {NOTIFIER_MAX_RETRY_WAIT_SEC}s)"
            )
        else:
            print("[NOTIFY] no enabled rules: nothing will be pushed this sweep.")

        # §T36: one Discord buffer for the whole sweep, flushed per target. A Mercari
        # sweep stores ~100 new rows in a burst; one POST per item is exactly the shape
        # that lost 25 of 106 live dispatches to 429. Flushing per target (not per
        # sweep) bounds how much an interrupted run leaves queued, and each target's
        # items still share the fewest possible requests.
        discord_batcher = DiscordBatcher() if notify_rules else None
        # Parked platforms (§T10) are dropped before any browser starts, so a site that
        # only ever answers 403 now costs zero browser launches, WAF-block ticks and
        # rate-limit sleeps per scan instead of one per target.
        requested_targets = len(targets)
        targets = scannable_targets(targets)
        skipped_targets = requested_targets - len(targets)
        if skipped_targets:
            print(
                f"[SKIP] {skipped_targets} target(s) not scanned: disabled platform(s) "
                f"{', '.join(sorted(DISABLED_PLATFORMS))}"
            )
        if brand_filter:
            # §T85: the predicate is a function, so the per-brand route's "8 targets, not a
            # sweep" claim is pinned by a test on the same code the scan runs.
            targets = select_brand_targets(targets, brand_filter)
            # §T85: a caller that wants to report on ONE brand's pull says which row it is
            # (`POST /api/brands/{id}/scan`). Recorded here, after the filter, so the
            # outcome a row shows is the outcome of the scan that actually ran — including
            # `busy` and a crash, which are the two ways a real button can be lied to.
            if brand_pull_brand_id:
                brand_pull_targets = len(targets)
                record_brand_pull_state(
                    brand_pull_brand_id, state="running", name=brand_filter,
                    target_count=brand_pull_targets, message="Pulling…",
                    started_at=_utc_text(),
                )

        # Consignment budget: scan at most N targets per store per sweep, rotating
        # by `last_scanned_at` so a capped sweep still reaches every brand over a
        # couple of runs (TASKS.md section T2). Applied after the brand filter so an
        # explicit --brand probe is never budgeted away.
        unbudgeted_total = len(targets)
        targets = select_targets_for_scan(targets)
        if len(targets) < unbudgeted_total:
            print(
                f"[BUDGET] {len(targets)} of {unbudgeted_total} target(s) this sweep: "
                f"consignment cap {MAX_CONSIGNMENT_TARGETS_PER_PLATFORM}/platform, "
                "oldest-scanned first (MAX_CONSIGNMENT_TARGETS_PER_PLATFORM=0 scans all)"
            )
        # Round-robin the platforms (§T29). Without this a sweep spends its first hour
        # on Mercari and its next on Rakuten, and every sweep that was killed inside
        # that window left the consignment stores untouched.
        targets = interleave_platforms(targets)

        total_targets = len(targets)
        CURRENT_SCAN_PROGRESS = {
            "status": "running",
            "scanned": 0,
            "total": total_targets,
            "new": 0,
            "drops": 0,
            "blocked": 0,
            "awaiting_captcha": None,
            "started_at": datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S")
        }

        # Per-platform known keys for the incremental stop (TASKS.md §T13.5). Read
        # once per sweep, before the row is opened, so every target of this run sees
        # the same set and a target stored earlier in the run cannot cut a later
        # target short (two brands can share a store's stock).
        known_keys = known_keys_for_scan(targets, full_resweep)

        # §T78: `kind` records which cadence this sweep was, on the top-level row only
        # (the per-platform rows below inherit the sweep through `sweep_id`). The
        # daemon passes `incremental`/`full`; a CLI or UI-triggered scan passes nothing
        # and keeps the pre-§T78 NULL, because it is not the schedule's business.
        run_id = record_scan_start(platform=platform_filter or "all", kind=kind)
        print(f"=== Starting Scan Run #{run_id} ({total_targets} targets) ===")

        # Per-platform time slice (§T30): `interleave_platforms()` gave every platform
        # its turn, this bounds how long that turn may last. `queued_by_platform` is
        # only used to make the cut-off note state how much was left behind.
        budget = PlatformBudget()
        queued_by_platform: Dict[str, int] = {}
        attempted_by_platform: Dict[str, int] = {}
        cut_by_platform: Dict[str, int] = {}
        for target in targets:
            key = target["platform"]
            queued_by_platform[key] = queued_by_platform.get(key, 0) + 1
        if budget.max_seconds:
            print(
                f"[BUDGET] {budget.max_seconds}s per platform this sweep "
                f"(MAX_SECONDS_PER_PLATFORM; 0 = unlimited)"
            )

        # Refresh the STORED exchange rate for this pull (§T57). "Every pull" means
        # here, on the backend, before the browser opens: it used to be a side effect
        # of a dashboard tab being open, so a `docker compose` worker sweeping for days
        # with nobody watching left the rate as old as the last browser visit. The row
        # is shared (`app_settings`), so every client now reads one rate rather than
        # each browser caching its own.
        #
        # Failure is reported, never substituted: if the source is unreachable the
        # stored rate and its timestamp stay put, the error is recorded, and this line
        # says how old the kept rate now is. A scan must never fail because of FX.
        #
        # **§T126: every target, from ONE request.** This line used to be
        # `update_exchange_rate("HKD")` -- one currency, every sweep, forever -- so EUR, GBP,
        # CNY and TWD answered `rate_known: false` and the feed priced them off
        # `FALLBACK_RATES`, silently and up to ~13% wrong (CNY). The set of currencies that
        # *did* have a rate was a side effect of which ones a human had refreshed by hand
        # (measured 2026-12-08: HKD/USD/KRW known, EUR/GBP/CNY/TWD not), i.e. a consequence
        # of clicking rather than a policy, and it would drift.
        #
        # **Why `update_exchange_rates()` and not a loop over `update_exchange_rate()`.** That
        # function fetches the payload itself, and its docstring says it runs "on every pull" --
        # so seven calls per sweep would be seven HTTP requests per sweep. The provider's payload
        # already carries all seven targets (166 rates in one `latest/JPY` body, measured
        # 2026-12-08), so this is seven WRITES off one request: same HTTP cost as before, and the
        # whole point of the card. `update_exchange_rate(target)` is deliberately unchanged --
        # §T123's `force_refresh` control calls it for the one currency the user asked about.
        try:
            rates = update_exchange_rates()
            for target in sorted(rates):
                fx_status = get_exchange_rate_status(target)
                age = fx_status.get("age_seconds")
                print(
                    f"[FX] {target}: stored 1 JPY = {rates[target]:.5f} {target} for this pull "
                    f"(source: {fx_status.get('source')}, "
                    f"age: {'unknown' if age is None else str(age) + 's'}"
                    f"{', STALE' if fx_status.get('stale') else ''})"
                )
            unknown = [
                target
                for target in sorted(rates)
                if get_exchange_rate_status(target).get("rate_known") is not True
            ]
            if unknown:
                # Named, not counted: a currency the source cannot answer for is a fact the
                # operator has to see, because the feed will price it off the constant.
                print(
                    f"[FX] no live rate for {', '.join(unknown)} -- the feed prices "
                    f"{'it' if len(unknown) == 1 else 'them'} off the built-in fallback and says so"
                )
        except Exception as fx_e:
            print(f"[FX] FX rate query warning: {fx_e}")

        total_found = 0
        new_items_count = 0
        price_drops_count = 0
        errors = []

        async with BrowserManager(headless=headless, display=solve_display) as context:
            if not context:
                error_msg = "Could not initialize Playwright browser context."
                print(f"[FATAL] {error_msg}")
                record_scan_end(run_id, 0, 0, 0, status="failed", error_log=error_msg)
                IS_SCAN_RUNNING = False
                CURRENT_SCAN_PROGRESS["status"] = "failed"
                failed = {"status": "failed", "error": error_msg}
                _finish_brand_pull(brand_pull_brand_id, failed)
                return failed

            for idx, target in enumerate(targets, 1):
                platform = target["platform"]
                url = target["url"]
                brand_name = target.get("brand_name") or target.get("label") or ""
                excludes = target.get("exclude_keywords") or ""

                CURRENT_SCAN_PROGRESS["scanned"] = idx

                # Per-platform time slice (§T30). Checked *before* the target starts, so
                # a target already under way always finishes. A cut is recorded twice on
                # purpose: `append_scan_error()` survives a killed sweep, and the `errors`
                # list keeps the note in the `record_scan_end()` write, which overwrites
                # the column. The note says what was left, so nobody has to infer a cut
                # from a target count that does not add up.
                if not budget.may_scan(platform, monotonic()):
                    remaining = (
                        queued_by_platform.get(platform, 0)
                        - attempted_by_platform.get(platform, 0)
                    )
                    if platform not in cut_by_platform:
                        note = (
                            f"[budget] {platform}: time slice spent after "
                            f"{budget.spent(platform):.0f}s of {budget.max_seconds}s "
                            f"({attempted_by_platform.get(platform, 0)} target(s) scanned, "
                            f"{remaining} left for the next sweep; "
                            f"MAX_SECONDS_PER_PLATFORM)"
                        )
                        errors.append(note)
                        platform_errors.setdefault(platform, []).append(note)
                        print(note)
                        if run_id is not None:
                            append_scan_error(run_id, note)
                    cut_by_platform[platform] = cut_by_platform.get(platform, 0) + 1
                    continue

                # One `scan_runs` row per platform per sweep (§T30), opened lazily on the
                # platform's first target: a sweep that dies before this loop must still
                # leave exactly one row (the `test_scan_lifecycle` contract).
                if platform not in platform_runs:
                    platform_runs[platform] = record_scan_start(platform=platform, sweep_id=run_id)
                    platform_totals[platform] = {"found": 0, "new": 0, "drops": 0}
                attempted_by_platform[platform] = attempted_by_platform.get(platform, 0) + 1
                print(f"[{idx}/{total_targets}] Scanning {platform.upper()} for '{brand_name}'...")

                try:
                    if platform == "mercari":
                        # §T49: a `?keyword=` target is padded with other brands and is
                        # gated on the card title; a `brand_id=` facet target ignores the
                        # aliases entirely (see `mercari_target_is_keyword`).
                        items = await scrape_mercari(
                            context, url, brand_name=brand_name, exclude_keywords=excludes,
                            brand_aliases=aliases_for_target(target),
                        )
                    elif platform == "rakuten":
                        items = await scrape_rakuten(
                            context, url, brand_name=brand_name,
                            brand_aliases=aliases_for_target(target),
                            known_keys=known_keys.get("rakuten"),
                        )
                    elif platform == "vector_park":
                        items = await scrape_vector_park(
                            context, url, brand_name=brand_name,
                            brand_aliases=aliases_for_target(target),
                            known_keys=known_keys.get("vector_park"),
                        )
                    elif platform == "bazzstore":
                        items = await scrape_bazzstore(
                            context, url, brand_name=brand_name,
                            brand_aliases=aliases_for_target(target),
                            known_keys=known_keys.get("bazzstore"),
                        )
                    elif platform == "2ndstreet":
                        items = await scrape_secondstreet(context, url, brand_name=brand_name)
                    elif platform == "ragtag":
                        items = await scrape_ragtag(context, url, brand_name=brand_name)
                    elif platform == "trefac":
                        items = await scrape_trefac(
                            context, url, brand_name=brand_name,
                            brand_aliases=aliases_for_target(target),
                            known_keys=known_keys.get("trefac"),
                        )
                    elif platform == "kindal":
                        items = await scrape_kindal(
                            context, url, brand_name=brand_name,
                            brand_aliases=aliases_for_target(target),
                            known_keys=known_keys.get("kindal"),
                        )
                    else:
                        items = await scrape_consignment_store(context, url, platform=platform, brand_name=brand_name)

                    total_found += len(items)
                    totals = platform_totals[platform]
                    totals["found"] += len(items)
                    if brand_catalogue is None:
                        # §T48, first target that found rows: the `brands` table, read
                        # once per sweep like the notifier rules -- one query, not one
                        # per row, and a brand added mid-sweep is picked up next sweep.
                        # `only_active=False`: a parked brand still owns the rows
                        # already filed under it.
                        try:
                            brand_catalogue = get_brands(only_active=False)
                        except Exception as catalogue_err:
                            print(
                                f"[WARN] brand catalogue unavailable, rows keep the "
                                f"spelling their store used: {catalogue_err}"
                            )
                            brand_catalogue = []
                    for it in items:
                        # §T48: store the catalogue's spelling, never the card's own
                        # text. A label that cannot be mapped becomes `Unresolved` --
                        # a visible group -- and is never dropped, so the feed's count
                        # and its listing list keep agreeing. With no catalogue at all
                        # (an unseeded DB) the label is kept: "could not check" is not
                        # "not a brand", and renaming it would both invent a brand-less
                        # label and break a rule that matches the brand by name.
                        before = it.get("brand_name") or ""
                        resolved = before
                        if brand_catalogue:
                            resolved = resolve_stored_brand(before, brand_name, brand_catalogue)
                            if resolved != before:
                                labelled[f"{before or '(blank)'} -> {resolved}"] += 1
                        it = {**it, "brand_name": resolved}
                        category = resolve_category(
                            it.get("title", ""),
                            platform=platform,
                            category_id=target.get("category_id"),
                        )
                        res = upsert_listing(
                            item_key=it["item_key"],
                            platform=it["platform"],
                            brand_name=it["brand_name"],
                            title=it["title"],
                            price=it["price"],
                            item_url=it["item_url"],
                            image_url=it.get("image_url", ""),
                            condition=it.get("condition", ""),
                            size=it.get("size", ""),
                            category=category,
                            is_sold=it.get("is_sold", 0),
                            posted_at=it.get("posted_at", "") or "",
                            seller_name=it.get("seller_name", "") or "",
                            original_price=it.get("original_price"),
                            japanese_title=it.get("japanese_title", "") or it.get("title", "")
                        )

                        if res["is_new"]:
                            new_items_count += 1
                            totals["new"] += 1
                            # §T18: the rules decide, not the worker. Pre-§T18 this was
                            # an unconditional `notify_new_listing()`, which pushed one
                            # message per new listing on every platform. The dispatcher
                            # loads the enabled rules once per scan (first call), applies
                            # brand/price/quiet-hour filters, and writes `notifier_log`
                            # so a re-scan cannot re-notify the same item.
                            dispatch_listing_event(
                                {**it, "category": category},
                                is_new=True,
                                watched=it.get("item_key") in watched_keys,
                                rule_list=notify_rules,
                                batcher=discord_batcher,
                            )
                        elif res["is_price_drop"]:
                            price_drops_count += 1
                            totals["drops"] += 1
                            dispatch_listing_event(
                                {**it, "category": category},
                                is_price_drop=True,
                                old_price=res["old_price"],
                                watched=it.get("item_key") in watched_keys,
                                rule_list=notify_rules,
                                batcher=discord_batcher,
                            )

                    # §T36: send this target's queued Discord alerts as few POSTs as
                    # possible. Flushing here (not at the end of the sweep) means a
                    # sweep cut by the per-platform budget still delivered everything it
                    # found, and a burst is spread across requests instead of becoming
                    # one request per item.
                    if discord_batcher is not None and len(discord_batcher):
                        flushed = discord_batcher.flush()
                        failed = [row for row in flushed if not row.get("ok")]
                        print(
                            f"[NOTIFY] flushed {len(flushed)} Discord alert(s) in "
                            f"{_batched_post_count(len(flushed))} POST(s)"
                            + (
                                f", {len(failed)} row(s) failed (retryable ones released "
                                "for the next sweep)"
                                if failed
                                else ""
                            )
                        )

                    CURRENT_SCAN_PROGRESS["new"] = new_items_count
                    CURRENT_SCAN_PROGRESS["drops"] = price_drops_count
                    # Human-in-the-loop / WAF telemetry for the UI.
                    pending = get_pending_captcha()
                    CURRENT_SCAN_PROGRESS["awaiting_captcha"] = pending
                    CURRENT_SCAN_PROGRESS["blocked"] = len(get_waf_blocks())

                except Exception as e:
                    err = f"Failed {target['url']}: {e}"
                    errors.append(err)
                    # The platform's own row carries its own failures (§T30), so "which
                    # store was broken" is a query (`WHERE sweep_id = ?`) and not a
                    # guess from URLs.
                    platform_errors.setdefault(platform, []).append(err)
                    print(f"[ERROR] {err}")
                    # Persist the failure immediately: a killed sweep never reaches
                    # `record_scan_end()`, and that is exactly how the 2026-10-31
                    # Rakuten failure left no trace (TASKS.md §T29).
                    if run_id is not None:
                        append_scan_error(run_id, err)

                # Record progress per target (not once at the end) so a crash or a
                # killed process still advances the consignment rotation.
                if target.get("id"):
                    try:
                        mark_targets_scanned([target["id"]])
                    except Exception as mark_err:
                        print(f"[WARN] Could not record last_scanned_at for target {target['id']}: {mark_err}")

                await polite_sleep()
                # Charge the pacing sleep to the platform too: it is clock this sweep
                # spent on this store, and leaving it out would let a slow store's
                # slice outlast its own wall clock (§T30).
                budget.record(platform, monotonic())

        # Close one `scan_runs` row per platform before the sweep's own row (§T30).
        close_platform_runs(platform_runs, platform_totals, platform_errors)

        # §T48: one line for the whole sweep, so "how many rows were re-filed under
        # a catalogue spelling, and under which" is a fact in the log rather than a
        # guess from the feed. Silent when every row already carried the right
        # spelling, which is the normal case once the write path is canonical.
        if labelled:
            print(
                f"[BRAND] {sum(labelled.values())} row(s) stored under a catalogue "
                f"spelling this sweep: "
                + "; ".join(f"{label} ×{count}" for label, count in labelled.most_common(8))
                + (" …" if len(labelled) > 8 else "")
            )

        status = "completed" if not errors else "completed_with_warnings"
        record_scan_end(run_id, total_found, new_items_count, price_drops_count, status=status, error_log="\n".join(errors))

        # Never leave a dangling pending challenge after the scan finishes.
        force_clear_pending_captcha()
        CURRENT_SCAN_PROGRESS["awaiting_captcha"] = None

        CURRENT_SCAN_PROGRESS["status"] = "finished"
        CURRENT_SCAN_PROGRESS["blocked"] = len(get_waf_blocks())
        IS_SCAN_RUNNING = False

        print(f"\n=== Scan Finished! Found: {total_found} | New: {new_items_count} | Price Drops: {price_drops_count} ===")
        finished = {
            "run_id": run_id,
            "total_targets": total_targets,
            "total_found": total_found,
            "new_items": new_items_count,
            "price_drops": price_drops_count,
            "status": status
        }
        # §T85: the brand row's own outcome -- `done` only for a scan that really finished.
        _finish_brand_pull(brand_pull_brand_id, finished)
        return finished
    except Exception as exc:
        # An escaping error must never leave the busy lock set: that used to make
        # every later scan return 409 "busy" until the API was restarted.
        print(f"[FATAL] Scan crashed: {exc}")
        CURRENT_SCAN_PROGRESS["status"] = "failed"
        # Any per-platform row this sweep had already opened (§T30) is closed too:
        # the reaper would mark it 'abandoned', which reads like a dead process rather
        # than the crash that actually happened.
        close_platform_runs(
            platform_runs, platform_totals, platform_errors, extra_error=str(exc)
        )
        if run_id is not None:
            try:
                record_scan_end(
                    run_id, total_found, new_items_count, price_drops_count,
                    # Keep the per-target failures already persisted by
                    # `append_scan_error()`: a crash after 100 failed targets must not
                    # replace them with the single error that finally escaped.
                    status="failed", error_log="\n".join(errors + [str(exc)]),
                )
            except Exception as rec_err:
                print(f"[WARN] Could not close the crashed scan run: {rec_err}")
        crashed = {"status": "failed", "error": str(exc)}
        # §T85: a crashed pull is a FAILED pull on its brand's row, with the reason.
        _finish_brand_pull(brand_pull_brand_id, crashed)
        return crashed
    finally:
        # §T36: never leave Discord rows claimed-but-unsent. Anything still queued (a
        # crash mid-target, or a target whose own error skipped the per-target flush)
        # is sent here, so the sweep's last act is to deliver what it found. Wrapped
        # because a notifier problem must never mask the scan result.
        try:
            if discord_batcher is not None and len(discord_batcher):
                discord_batcher.flush()
        except Exception as notify_err:
            print(f"[WARN] could not flush queued Discord alerts: {notify_err}")
        # Always release the lock, including on a crash or a cancelled task.
        IS_SCAN_RUNNING = False
        force_clear_pending_captcha()
        CURRENT_SCAN_PROGRESS["awaiting_captcha"] = None



def daemon_cadence() -> "scan_schedule.Cadence":
    """The two dials, resolved **now** (TASKS.md §T78).

    Precedence is §T66's, unchanged: a value saved on the Options page (the `scan.*`
    namespace in `settings.py`, resolved at call time) overrides the `.env` default
    `config.py` parsed. Resolved per sweep rather than once at boot, so changing the
    interval on the Options page takes effect without restarting the container -- the
    same "live" contract the retention fields have.

    `settings` is imported here, not at module scope: `settings` imports `database`, and
    `worker` is imported by `app.py`, so a module-scope import would make that cycle real.
    """
    import settings as app_settings

    def dial(name: str, fallback: Any) -> Any:
        # A settings table that cannot be read (a fresh DB, a broken volume) must not
        # stop the daemon: the env default is a working schedule.
        try:
            return app_settings.resolve(name)
        except Exception as exc:
            print(f"[DAEMON] could not read {name} ({exc}); using .env default {fallback}")
            return fallback

    return scan_schedule.Cadence.from_settings(
        dial("scan_interval_hours", config_module.SCAN_INTERVAL_HOURS),
        dial("full_resweep_every_days", config_module.FULL_RESWEEP_EVERY_DAYS),
    )


def _preferred_hour_for(kind: str) -> Optional[int]:
    """The optional preferred hour for a sweep kind, read live like the dials.

    Separate schedules for the cheap and the full sweep is what the user asked for; the
    hour is a *preference*, so an unreadable one falls back to the `.env` value and a
    missing one means "run the moment the interval expires".
    """
    import settings as app_settings
    fallback = FULL_PREFERRED_HOUR if kind == scan_schedule.KIND_FULL else INCREMENTAL_PREFERRED_HOUR
    key = "full_preferred_hour" if kind == scan_schedule.KIND_FULL else "incremental_preferred_hour"
    try:
        configured = app_settings.resolve(key)
    except Exception:
        return fallback
    if configured is None:
        return None
    try:
        return int(configured)
    except (TypeError, ValueError):
        return fallback


def _as_datetime(stamp: Any) -> Optional[datetime]:
    """A stored `scan_runs` timestamp (naive UTC) -> a naive LOCAL `datetime`.

    The daemon's waits are local wall-clock (`asyncio.sleep` on a duration, formatted
    for a human), while `scan_runs` stores naive UTC (`database._utc_stamp()`), so the
    conversion is explicit here rather than a subtraction of two clocks that disagree.
    A value that does not parse is "no history", which makes the daemon run one sweep
    now instead of waiting for an unreadable timestamp -- the safe direction.
    """
    if isinstance(stamp, datetime):
        return stamp if stamp.tzinfo is None else stamp.astimezone().replace(tzinfo=None)
    text = str(stamp or "").strip()
    if not text:
        return None
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is not None:
        return parsed.astimezone().replace(tzinfo=None)
    return parsed.replace(tzinfo=UTC).astimezone().replace(tzinfo=None)


def daemon_schedule_state(cadence: Optional["scan_schedule.Cadence"] = None,
                          now: Optional[datetime] = None) -> "scan_schedule.BootPlan":
    """The boot plan **from the database**: the last finished sweep and its kind history.

    One function so `daemon_loop()` and the tests ask the same question of the same
    store -- which is the point of §T78 (b): the interval is anchored to a sweep that
    really happened, not to this process's boot. Never raises on a missing table: a
    daemon that cannot read its own history behaves like a first boot (one full sweep,
    then the interval).
    """
    cadence = cadence or daemon_cadence()
    last: Optional[Dict[str, Any]] = None
    kinds: List[Optional[str]] = []
    try:
        last = last_finished_sweep()
        kinds = recent_sweep_kinds()
    except Exception as exc:
        print(f"[DAEMON] could not read sweep history ({exc}); treating this as a first boot")
    anchor = None
    if last:
        anchor = _as_datetime(last.get("completed_at") or last.get("started_at"))
    return scan_schedule.plan_on_boot(anchor, kinds, cadence, now)


def next_wait_seconds(plan: "scan_schedule.BootPlan", now: Optional[datetime] = None,
                      preferred_hour: Optional[int] = None) -> float:
    """How long to sleep before `plan`'s sweep, honouring an optional preferred hour.

    The preferred hour only ever makes the wait **longer** (forward to the next
    occurrence of that local hour) -- never shorter -- so a preference cannot pull a
    sweep inside its interval. `0.0` for a catch-up, which runs immediately.
    """
    if plan.run_now:
        return 0.0
    now = now or datetime.now()
    target = plan.next_due_at
    if preferred_hour is not None:
        candidate = target.replace(hour=int(preferred_hour), minute=0, second=0, microsecond=0)
        if candidate < target:
            candidate = candidate + timedelta(days=1)
        target = candidate
    return max(0.0, (target - now).total_seconds())


# The daemon's longest single `await asyncio.sleep()`, in seconds. A six-hour wait is slept
# as 36 of these, so Ctrl+C / SIGTERM is handled within ten minutes instead of being
# swallowed by one long sleep. Named (not a literal) so a test can tell the loop's waits
# from its chunks -- and so the chunked sleep cannot silently become one long sleep.
_SLEEP_CHUNK_SECONDS = 600.0


async def _sleep_in_chunks(seconds: float, chunk: float = _SLEEP_CHUNK_SECONDS) -> None:
    """Sleep `seconds`, in chunks so Ctrl+C / SIGTERM is handled promptly."""
    remaining = max(0.0, float(seconds))
    while remaining > 0:
        step = min(remaining, chunk)
        await asyncio.sleep(step)
        remaining -= step


# ---------------------------------------------------------------------------
# The watchlist pass, inside the SAME loop (§T82)
# ---------------------------------------------------------------------------
# §T78 made one loop sleep until the next sweep. This card adds a *second* thing to do in
# that loop — the saved items' per-item re-check — without touching the sweep's cadence:
# the loop sleeps until whichever of the two is due first, and when it wakes it runs
# whatever came due. Nothing here re-decides §T78's schedule (`daemon_schedule_state`,
# `plan_on_boot`, `after_run`, `next_wait_seconds` are untouched).


def watchlist_due_in_seconds(now: Optional[datetime] = None) -> float:
    """Seconds until the next watchlist pass (0 when it is due now). Never raises."""
    try:
        return watchlist.due_in_seconds(now)
    except Exception as exc:
        # A broken watchlist read must not stop the sweep's own schedule.
        print(f"[WARN] could not compute the watchlist pass time ({exc})")
        return float("inf")


def next_wake_seconds(sweep_wait: float,
                      now: Optional[datetime] = None) -> Tuple[float, bool]:
    """The loop's sleep and what it wakes for: `(seconds, runs_watchlist)`.

    The sleep is the **shorter** of §T78's next sweep and §T82's next watchlist pass — so a
    48 h pass is not postponed by a 6 h sweep — and the second element says which of the
    two won, which is what the loop acts on.

    **The sweep wins a tie (`<=`)**: a pass due at the same moment is run by the *next*
    iteration, which is one wake-up later and still inside §T78's cadence. Deciding it the
    other way would let a watchlist pass (a set of item pages) delay the sweep it tied with,
    which is exactly what "do not touch the full-sweep schedule" forbids. A pass that is not
    due at all (`inf`) can never win, so a daemon with nothing saved behaves byte-identically
    to the pre-§T82 loop — which is what keeps §T78's own loop test honest.
    """
    watchlist_wait = watchlist_due_in_seconds(now)
    if watchlist_wait < float(sweep_wait):
        return max(0.0, watchlist_wait), True
    return max(0.0, float(sweep_wait)), False


async def run_watchlist_pass_safely() -> Optional[Dict[str, Any]]:
    """Run one watchlist pass in its own browser context; never raise into the daemon.

    A **separate** `BrowserManager` on purpose: a pass must not share the sweep's context
    (it is not part of the sweep, and the sweep may be about to open its own), and a pass
    that fails must not leave the sweep's browser in an unknown state.
    """
    try:
        async with BrowserManager(headless=DEFAULT_HEADLESS) as context:
            if not context:
                print("[WATCHLIST] could not open a browser context: pass skipped")
                return None
            return await watchlist.run_watchlist_pass(context)
    except Exception as exc:
        print(f"[WARN] watchlist pass skipped: {exc}")
        return None


async def daemon_loop():
    """The `--daemon` scheduler: an INTERVAL, restart-safe, with a full-resweep cadence.

    Pre-§T78 this triggered at `DAILY_SCAN_HOUR:DAILY_SCAN_MINUTE` every day and said
    *"Daily scheduler active"*, which read as "automated pulls" while the feed honestly
    said "1d ago" (measured 2026-11-11: every `scan_runs` sweep started at 09:00, one per
    day). Its `target_time.replace(day=now.day + 1)` would also have raised
    `ValueError` on the 31st. The loop is now:

    1. `daemon_schedule_state()` -- the cadence (live) and the last FINISHED sweep;
    2. `plan_on_boot()` says wait, or catch up **once** if the due time has passed;
    3. `run_scan(full_resweep=kind == 'full', kind=kind)` records which kind it was;
    4. `after_run()` -- the next due time is the END of that sweep + the interval.

    Every decision is a pure `scan_schedule` function, so the tests drive a clock
    instead of sleeping (CONTRIBUTING §5 item 5).
    """
    # Retention once here and once after every scan below (TASKS.md §T15). A `--daemon`
    # worker can run for weeks without a restart, so without this hook the cleanup would
    # only ever happen on API boot -- i.e. never, in the container that actually writes
    # the rows. Pruning at start also clears a backlog left by a previous version.
    run_retention_safely()
    # Creates the schema, which the first history read needs.
    init_db()
    if (DAILY_SCAN_HOUR, DAILY_SCAN_MINUTE) != (9, 0):
        print(
            f"[DAEMON] DAILY_SCAN_HOUR/DAILY_SCAN_MINUTE ({DAILY_SCAN_HOUR:02d}:"
            f"{DAILY_SCAN_MINUTE:02d}) no longer schedule anything: use "
            "SCAN_INTERVAL_HOURS / FULL_RESWEEP_EVERY_DAYS (Options page or .env)."
        )

    plan = daemon_schedule_state()
    # The startup line states the REAL cadence (§T78 (d)). It replaces
    # "[DAEMON] Daily scheduler active. Scheduled for 09:00 local time.", which is what
    # made a once-a-day sweep look like the automated pulls the user expected.
    print(f"[DAEMON] cadence: {scan_schedule.describe_cadence(plan)}.")
    # §T82: the saved items' re-check, stated at boot the same way §T78 states its cadence,
    # so "are my saved listings checked every 2 days" is answerable from `docker logs`.
    try:
        print(
            f"[DAEMON] watchlist: up to {watchlist.max_checks_per_pass()} saved item(s) every "
            f"{watchlist.rescan_hours():g} h (per item, not a sweep); removal after "
            f"{watchlist.removal_misses_threshold()} consecutive miss(es)."
        )
    except Exception as exc:
        print(f"[WARN] watchlist settings unreadable: {exc}")

    while True:
        if plan.missed:
            missed_hours = -plan.seconds_until_due / 3600
            print(
                f"[DAEMON] the next sweep was due {missed_hours:.2f} h ago (downtime): "
                "running ONE catch-up sweep now, then resuming the interval."
            )
        if plan.run_now:
            kind = plan.kind
            label = "FULL resweep" if kind == scan_schedule.KIND_FULL else "incremental sweep"
            print(
                f"\n[DAEMON] Triggering {label} "
                f"({plan.sweeps_since_full} sweep(s) since the last full resweep, "
                f"one every {plan.cadence.sweeps_per_full})."
            )
            if kind == scan_schedule.KIND_INCREMENTAL:
                print(
                    "[DAEMON] the known-key stop is armed; every page is re-read on the "
                    "next full resweep (set FULL_RESWEEP=1 to force one now)"
                )
            await run_scan(full_resweep=(kind == scan_schedule.KIND_FULL), kind=kind)
            run_retention_safely()
            plan = scan_schedule.after_run(
                kind, plan.sweeps_since_full, plan.cadence, datetime.now()
            )
            print(f"[DAEMON] cadence: {scan_schedule.describe_cadence(plan)}.")
            continue

        # §T78's sweep wait, with §T82's pass folded in: the loop sleeps until whichever is
        # due first, then runs whatever came due.
        sweep_wait = next_wait_seconds(plan, preferred_hour=_preferred_hour_for(plan.kind))
        wait, runs_watchlist = next_wake_seconds(sweep_wait)
        if runs_watchlist:
            print(
                f"[DAEMON] sleeping {wait / 3600:.2f} h until the watchlist pass "
                f"(the next {plan.kind} sweep is in {sweep_wait / 3600:.2f} h)."
            )
            await _sleep_in_chunks(wait)
            # Ran unconditionally, on purpose: the sleep that was just taken was ``the
            # pass is due``, and asking a SECOND clock whether it still is would make a
            # wait of 0 s re-plan itself forever (the first stamps are ~0 ms old, so the
            # answer flips between 0 and a whole interval). One wake, one pass.
            await run_watchlist_pass_safely()
            continue

        print(
            f"[DAEMON] sleeping {sweep_wait / 3600:.2f} h until the next {plan.kind} sweep "
            f"({plan.next_due_at.strftime('%Y-%m-%d %H:%M')})."
        )
        await _sleep_in_chunks(sweep_wait)
        # Re-plan rather than trust the sleep: the interval may have been changed on the
        # Options page while the daemon slept, and a manual sweep can have moved the
        # anchor. Re-reading is what makes a restart-equivalent (a changed 'last run')
        # behave exactly like a restart.
        plan = daemon_schedule_state()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Japanese Designer Fashion Tracker Worker")
    parser.add_argument("--now", action="store_true", help="Run a full scan immediately")
    parser.add_argument("--brand", type=str, default=None, help="Scan only targets matching this brand name")
    parser.add_argument("--platform", type=str, default=None, help="Filter platform (mercari, rakuten, 2ndstreet, etc.)")
    parser.add_argument("--headed", action="store_true", help="Run with headed visual browser for debugging")
    parser.add_argument("--display", type=str, default=CAPTCHA_DISPLAY,
                        help="X display for the headed solve browser (default: CAPTCHA_DISPLAY, ':99' via python_app/vnc.sh). Use ':1' for the real desktop.")
    parser.add_argument("--daemon", action="store_true", help="Run continuously: an incremental sweep every SCAN_INTERVAL_HOURS, a full resweep every FULL_RESWEEP_EVERY_DAYS days (TASKS.md §T78)")
    parser.add_argument("--allow-captcha", action="store_true",
                        help="Allow interactive anti-bot challenges to block and wait for a human ack (otherwise they are treated as blocked). Default: ALLOW_INTERACTIVE_CAPTCHA env.")
    parser.add_argument("--prune", action="store_true",
                        help="Run the retention cleanup once (old listings, price/view rows, scan runs, triage dumps) and exit")
    parser.add_argument("--watchlist", action="store_true",
                        help="Run one watchlist pass (re-read every saved listing's own page, per item) and exit (TASKS.md §T82)")

    args = parser.parse_args()

    if args.watchlist:
        # The manual equivalent of the daemon's scheduled pass: one bounded set of
        # per-item checks, not a sweep. Handy for proving the pass against live pages.
        outcome = asyncio.run(run_watchlist_pass_safely())
        print(f"[WATCHLIST] done: {outcome}")
    elif args.prune:
        # Manual trigger for the same pass the API boot and the daemon run (TASKS.md §T15).
        removed = run_retention_safely()
        if removed is not None:
            print(f"[retention] done: {removed}")
    elif args.daemon:
        asyncio.run(daemon_loop())
    else:
        if args.allow_captcha and not args.headed:
            print(
                "[CAPTCHA] --allow-captcha without --headed: the browser stays invisible, so a "
                "challenge can only be acknowledged, not solved. Pass --headed (with "
                "`bash python_app/vnc.sh` running) for the in-UI solve surface."
            )
        asyncio.run(run_scan(
            brand_filter=args.brand,
            platform_filter=args.platform,
            headless=not args.headed,
            allow_captcha=args.allow_captcha,
            display=args.display
        ))
