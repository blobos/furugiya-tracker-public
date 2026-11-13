import asyncio
import argparse
import sys
from collections import Counter
from datetime import UTC, date, datetime, time as dtime
from time import monotonic
from typing import Optional, List, Dict, Any, Tuple

from config import (
    DAILY_SCAN_HOUR, 
    DAILY_SCAN_MINUTE, 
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
    get_exchange_rate_status,
    reap_stale_scans,
    mark_targets_scanned,
    get_notifier_rules,
    get_viewed_item_keys,
)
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


def should_full_resweep(last_full_sweep: Optional[date], today: date) -> bool:
    """True when `today` has not had a full resweep yet (TASKS.md §T13.5).

    The daemon's once-a-day exhaustive sweep. The known-key stop is what makes a
    repeat sweep cheap, but cheap is only safe while *something* still re-reads the
    stored rows: without a forced full sweep every sweep after the first would stop
    on the same known keys and a price drop or a sold flag would freeze at whatever
    the first incremental sweep saw.

    Pure so the schedule is testable without waiting a day: `None` means "no full
    sweep since this process started", so a daemon restart forfeits nothing -- its
    first sweep is a full one. `FULL_RESWEEP=1` still forces it for every sweep.
    """
    return last_full_sweep != today


# Global scanning lock so concurrent manual scans don't clash
IS_SCAN_RUNNING = False
CURRENT_SCAN_PROGRESS = {"status": "idle", "scanned": 0, "total": 0, "new": 0, "drops": 0, "blocked": 0, "awaiting_captcha": None}

async def run_scan(brand_filter: Optional[str] = None, platform_filter: Optional[str] = None, headless: bool = DEFAULT_HEADLESS, allow_captcha: Optional[bool] = None, display: Optional[str] = None, full_resweep: Optional[bool] = None) -> Dict[str, Any]:
    """
    Executes a scan over active targets.
    Can be called via CLI or directly via the FastAPI on-demand scan endpoint.

    `full_resweep` overrides `config.FULL_RESWEEP` for this one call: `None` keeps the
    env value (the CLI and the API path), `True` re-reads every page, and the daemon
    passes `True` once a day so a sweep the known-key stop made cheap never leaves the
    stored rows stale (TASKS.md §T13.5).
    """
    global IS_SCAN_RUNNING, CURRENT_SCAN_PROGRESS
    if IS_SCAN_RUNNING:
        return {"status": "busy", "message": "A scan is already running."}

    IS_SCAN_RUNNING = True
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
        try:
            watched_keys = set(get_viewed_item_keys())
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
            targets = [t for t in targets if brand_filter.lower() in (t.get("brand_name") or "").lower()]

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

        run_id = record_scan_start(platform=platform_filter or "all")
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
        try:
            live_fx = update_exchange_rate("HKD")
            fx_status = get_exchange_rate_status("HKD")
            age = fx_status.get("age_seconds")
            print(
                f"[FX] stored 1 JPY = {live_fx:.5f} HKD for this pull "
                f"(source: {fx_status.get('source')}, "
                f"age: {'unknown' if age is None else str(age) + 's'}"
                f"{', STALE' if fx_status.get('stale') else ''})"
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
                return {"status": "failed", "error": error_msg}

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
        return {
            "run_id": run_id,
            "total_targets": total_targets,
            "total_found": total_found,
            "new_items": new_items_count,
            "price_drops": price_drops_count,
            "status": status
        }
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
        return {"status": "failed", "error": str(exc)}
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



async def daemon_loop():
    """
    Background worker loop that triggers once daily at the designated DAILY_SCAN_HOUR.
    """
    print(f"[DAEMON] Daily scheduler active. Scheduled for {DAILY_SCAN_HOUR:02d}:{DAILY_SCAN_MINUTE:02d} local time.")
    # Retention once here and once after every scan below (TASKS.md §T15). A `--daemon`
    # worker can run for weeks without a restart, so without this hook the cleanup would
    # only ever happen on API boot -- i.e. never, in the container that actually writes
    # the rows. Pruning at start also clears a backlog left by a previous version.
    run_retention_safely()
    # One sweep a day is a full resweep (TASKS.md §T13.5). The known-key stop makes a
    # repeat sweep cheap, and only a forced full read keeps price drops and sold flags
    # from freezing at whatever the first incremental sweep saw. Held in memory on
    # purpose: a restart starts at `None`, i.e. its first sweep is exhaustive, which is
    # the safe direction to be wrong in.
    last_full_sweep: Optional[date] = None
    while True:
        now = datetime.now()
        target_time = now.replace(hour=DAILY_SCAN_HOUR, minute=DAILY_SCAN_MINUTE, second=0, microsecond=0)
        
        if now >= target_time:
            # If already passed today, schedule for tomorrow
            target_time = target_time.replace(day=now.day + 1)

        wait_seconds = (target_time - now).total_seconds()
        print(f"[DAEMON] Next daily scan in {wait_seconds / 3600:.2f} hours (at {target_time.strftime('%Y-%m-%d %H:%M:%S')}).")
        
        # Sleep in intervals so process remains responsive to Ctrl+C
        while wait_seconds > 0:
            sleep_chunk = min(wait_seconds, 600)
            await asyncio.sleep(sleep_chunk)
            wait_seconds -= sleep_chunk

        print("\n[DAEMON] Triggering daily fashion tracking scan...")
        today = datetime.now().date()
        full = should_full_resweep(last_full_sweep, today)
        if full:
            print("[DAEMON] first sweep of the day: every page of every target is re-read")
        else:
            print(
                "[DAEMON] a full resweep already ran today: the known-key stop is armed "
                "(set FULL_RESWEEP=1 to override)"
            )
        await run_scan(full_resweep=full)
        if full:
            last_full_sweep = today
        run_retention_safely()

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Japanese Designer Fashion Tracker Worker")
    parser.add_argument("--now", action="store_true", help="Run a full scan immediately")
    parser.add_argument("--brand", type=str, default=None, help="Scan only targets matching this brand name")
    parser.add_argument("--platform", type=str, default=None, help="Filter platform (mercari, rakuten, 2ndstreet, etc.)")
    parser.add_argument("--headed", action="store_true", help="Run with headed visual browser for debugging")
    parser.add_argument("--display", type=str, default=CAPTCHA_DISPLAY,
                        help="X display for the headed solve browser (default: CAPTCHA_DISPLAY, ':99' via python_app/vnc.sh). Use ':1' for the real desktop.")
    parser.add_argument("--daemon", action="store_true", help="Run continuously with once-daily automatic schedule")
    parser.add_argument("--allow-captcha", action="store_true",
                        help="Allow interactive anti-bot challenges to block and wait for a human ack (otherwise they are treated as blocked). Default: ALLOW_INTERACTIVE_CAPTCHA env.")
    parser.add_argument("--prune", action="store_true",
                        help="Run the retention cleanup once (old listings, price/view rows, scan runs, triage dumps) and exit")

    args = parser.parse_args()

    if args.prune:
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
