import asyncio
import urllib.parse
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Dict, List, Optional
from fastapi import FastAPI, Request, BackgroundTasks, Query, Body
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates

from config import (
    BASE_DIR, 
    MERCARI_BASE_URL, 
    RAKUTEN_BASE_URL, 
    RAKUTEN_USED_CATEGORY_ID,
    DISABLED_PLATFORMS,
    is_platform_disabled,
    VNC_URL,
    CAPTCHA_DISPLAY,
    CAPTCHA_WAIT_TIMEOUT_SEC,
)
from database import (
    init_db,
    get_brands,
    get_targets,
    get_recent_listings,
    count_feed_window,
    feed_window_age,
    get_price_drops,
    get_system_stats,
    get_platform_scan_states,
    upsert_brand,
    upsert_target,
    get_viewed_item_keys,
    toggle_item_viewed,
    mark_item_viewed,
    update_exchange_rate,
    get_exchange_rate,
    get_exchange_rate_status,
    reap_stale_scans,
    get_notifier_rules,
    replace_notifier_rules,
    delete_notifier_rule,
    get_notifier_log,
    count_notifier_log,
)
from retention import (
    run_retention_cleanup,
    dry_run as retention_dry_run,
    execute as retention_execute,
)
import settings as app_settings
import worker
from alerts import notifier as notifier_alerts
from alerts import rules as rules_engine
from alerts import settings as notifier_settings
from scrapers.base import (
    clear_pending_captcha,
    get_pending_captcha,
    get_waf_blocks,
    captcha_allowed,
    set_captcha_allowed,
    cancel_pending_captcha,
    resolve_scan_mode,
    REASON_NO_DISPLAY,
)

# Startup hooks live here, in a lifespan context manager: `@app.on_event("startup")`
# is deprecated in FastAPI and warned once per import (TASKS.md §T26). The body is
# unchanged; a shutdown hook would go after the `yield`.
@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    # `POST /api/scan` runs `worker.run_scan` *inside this process*, so the park list is
    # only honoured when this process imported config.py after the park landed. A uvicorn
    # started before that keeps the old module in memory and silently rescans the parked
    # platforms; printing the loaded value at boot makes that impossible to miss.
    print(
        "[config] parked platforms (never scanned): "
        f"{', '.join(sorted(DISABLED_PLATFORMS)) or '(none)'}"
    )
    # A freshly booted process cannot own a running scan, so any `scan_runs` row
    # still marked 'running' is an orphan from a crash/kill. Close it here, or the
    # UI keeps showing a phantom scan that can never finish.
    try:
        abandoned = reap_stale_scans()
        if abandoned:
            print(f"[scan] marked {abandoned} orphaned scan run(s) as abandoned")
    except Exception as exc:
        print(f"[scan] stale-run recovery skipped: {exc}")
    # Age out everything the retention windows have passed -- old listings and the
    # price/view rows hanging off them, old scan runs, old triage dumps -- then VACUUM
    # so the file on disk shrinks too (TASKS.md §T13.7/T15). The windows are the
    # `LISTING_RETENTION_DAYS` / `SCAN_RUN_RETENTION_DAYS` / `TRIAGE_RETENTION_DAYS`
    # knobs in config.py; a no-op pass logs nothing.
    try:
        run_retention_cleanup()
    except Exception as exc:  # never block startup on a prune failure
        print(f"[retention] skipped: {exc}")
    yield


app = FastAPI(
    title="Japanese Designer Fashion Tracker",
    version="1.0.0",
    lifespan=lifespan,
)

# Hard ceiling on one page of the feed (TASKS.md §T17). The UI asks for 600; a
# hand-written `?limit=50000` must not pull the whole retained window in one go
# (that is what paging is for), so anything above this is clamped, not rejected.
MAX_FEED_LIMIT = 2000


def _parse_days(value: Optional[str]) -> Optional[int]:
    """`days` as the feed API accepts it: a number, `all`, or nothing.

    `all` / `all-time` / `0` / empty -> None, i.e. "no date filter" (the retained
    window, `LISTING_RETENTION_DAYS`). A caller that sends junk keeps the old
    30-day default rather than silently receiving the entire table.
    """
    if value is None:
        return None
    text = str(value).strip().lower()
    if text in ("", "all", "all-time", "alltime", "all_time", "0"):
        return None
    try:
        return max(1, int(text))
    except ValueError:
        return 30

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Setup templates and static mounts
TEMPLATES_DIR = BASE_DIR / "templates"
STATIC_DIR = BASE_DIR / "static"
TEMPLATES_DIR.mkdir(parents=True, exist_ok=True)
STATIC_DIR.mkdir(parents=True, exist_ok=True)

# Built React dashboard. The Docker image runs `npm run build` in a Node stage and
# copies `dist/` to /app/web (see Dockerfile), so the container serves the same UI as
# `npm run dev` on :3001 -- from the same origin as the API, on :8080. Bare metal has
# no `web/` directory, so `/` keeps rendering the legacy Jinja dashboard there and the
# React app stays on Vite. `/legacy` always keeps the Jinja page reachable.
WEB_DIR = BASE_DIR / "web"
WEB_ASSETS_DIR = WEB_DIR / "assets"
WEB_INDEX = WEB_DIR / "index.html"

app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
if WEB_ASSETS_DIR.is_dir():
    app.mount("/assets", StaticFiles(directory=str(WEB_ASSETS_DIR)), name="web-assets")
templates = Jinja2Templates(directory=str(TEMPLATES_DIR))


def visible_targets(
    targets: List[Dict[str, Any]], include_disabled: bool = False
) -> List[Dict[str, Any]]:
    """Drop targets whose platform is parked in `config.DISABLED_PLATFORMS`.

    Parked platforms stay rows in `targets` on purpose (config.py parks in code, not by
    flipping `is_active`, because `bookmarks_parser.py` reseeds rows), so anything that
    lists targets has to filter them or the dashboard keeps advertising them as scannable.
    """
    if include_disabled:
        return list(targets)
    return [t for t in targets if not is_platform_disabled(t.get("platform", ""))]


def parked_scan_rejection(platform: Optional[str]) -> Optional[Dict[str, Any]]:
    """Body for a scan request whose `platform` filter is parked, else None.

    Without this a `?platform=ragtag` scan answers `started` while `run_scan` drops the
    target, so the UI reports a scan that could never have fetched anything.
    """
    if not platform or not is_platform_disabled(platform):
        return None
    return {
        "status": "skipped",
        "message": f"{platform} is parked in DISABLED_PLATFORMS and will not be scanned.",
        "platform": platform,
        "disabled_platforms": sorted(DISABLED_PLATFORMS),
    }


@app.get("/", response_class=HTMLResponse)
async def dashboard_view(request: Request):
    """React dashboard when a build is present (Docker), legacy Jinja page otherwise."""
    if WEB_INDEX.is_file():
        return FileResponse(WEB_INDEX)
    return await legacy_dashboard(request)


@app.get("/legacy", response_class=HTMLResponse)
async def legacy_dashboard(request: Request):
    stats = get_system_stats(exclude_platforms=DISABLED_PLATFORMS)
    brands = get_brands(only_active=True)
    # Starlette >= 0.29 uses the signature TemplateResponse(request, name, context)
    return templates.TemplateResponse(request, "index.html", {
        "stats": stats,
        "brands": brands
    })

@app.get("/api/stats")
async def api_stats():
    # Parked platforms (`config.DISABLED_PLATFORMS`) are hidden from the feed, so the
    # per-platform counters must not advertise rows the UI will never receive. The list
    # itself is echoed back so any client can mirror it instead of hardcoding it.
    stats = get_system_stats(exclude_platforms=DISABLED_PLATFORMS)
    stats["disabled_platforms"] = sorted(DISABLED_PLATFORMS)
    return stats

@app.get("/api/brands")
async def api_brands(active_only: bool = True):
    return get_brands(only_active=active_only)

@app.get("/api/targets")
async def api_targets(platform: Optional[str] = None, include_disabled: bool = False):
    """Active targets, minus parked platforms unless `include_disabled=true`."""
    return visible_targets(
        get_targets(platform=platform, only_active=True),
        include_disabled=include_disabled,
    )

@app.get("/api/listings")
async def api_listings(brand: Optional[str] = None, platform: Optional[str] = None, limit: int = 100, days: Optional[str] = "30", per_platform_limit: Optional[int] = None, offset: int = 0):
    # `per_platform_limit` keeps the mixed feed balanced; without it a single
    # high-volume platform fills the whole window and the others look broken.
    # `per_platform_limit=0` lifts that cap entirely (§T17) -- the UI pages
    # through the whole window and wants every platform's rows in it.
    #
    # `offset` skips whole rows of the fair union, so `offset=600&limit=600` is
    # page 2 and returns rows page 1 never showed (the ordering is a total order;
    # see `database.get_recent_listings()`).
    #
    # `days` accepts a number, `all`/`all-time` or nothing: no number means the
    # full retained window (`LISTING_RETENTION_DAYS`, 180), which is what the UI's
    # "All time" toggle asks for.
    #
    # `exclude_platforms` parks 2nd Street / RAGTAG (config.DISABLED_PLATFORMS): the DB
    # may still hold rows from before they were disabled, but the feed never serves them
    # -- an explicit `?platform=ragtag` comes back empty rather than leaking the row.
    return get_recent_listings(
        limit=max(1, min(int(limit), MAX_FEED_LIMIT)),
        brand=brand,
        platform=platform,
        days=_parse_days(days),
        per_platform_limit=per_platform_limit,
        exclude_platforms=DISABLED_PLATFORMS,
        offset=max(0, int(offset)),
    )


@app.get("/api/listings/count")
async def api_listings_count(brand: Optional[str] = None, platform: Optional[str] = None, days: Optional[str] = "30"):
    """How many rows the *same* filters could return: `page X of N`, loaded/available.

    `data` carries the age of the retained inventory as well (§T59) -- `oldest_first_seen_at`,
    `newest_first_seen_at`, `span_days` and `within_30_days`. It is filter-independent on
    purpose: it answers *"how much history exists at all"*, which is what tells the UI
    whether `Last 30 days` and `All time` can possibly differ. The counts above are
    unchanged in name and meaning, so every existing reader keeps working.
    """
    window = count_feed_window(
        brand=brand,
        platform=platform,
        days=_parse_days(days),
        exclude_platforms=DISABLED_PLATFORMS,
    )
    window["data"] = feed_window_age(exclude_platforms=DISABLED_PLATFORMS)
    return window

@app.get("/api/price-drops")
async def api_price_drops(limit: int = 50):
    return get_price_drops(limit=limit, exclude_platforms=DISABLED_PLATFORMS)

@app.get("/api/items/viewed")
async def api_get_viewed_items():
    """Returns a list of all item keys that the user has marked as seen / viewed."""
    return {"viewed_keys": get_viewed_item_keys()}

@app.post("/api/items/{item_key}/view")
async def api_mark_item_viewed(item_key: str):
    """Marks an item as seen/viewed in SQLite database."""
    mark_item_viewed(item_key)
    return {"status": "success", "item_key": item_key, "viewed": True}

@app.post("/api/items/{item_key}/toggle-view")
async def api_toggle_item_viewed(item_key: str):
    """Toggles the viewed status for an item in SQLite database."""
    is_now_viewed = toggle_item_viewed(item_key)
    return {"status": "success", "item_key": item_key, "viewed": is_now_viewed}

@app.get("/api/exchange-rate")
async def api_exchange_rate(target: str = "HKD", force_refresh: bool = False):
    """
    The **stored** JPY -> `target` exchange rate, with its age and provenance (§T57).

    The rate lives server-side (`app_settings`), so every client reads the same number
    instead of each browser caching its own. `run_scan()` refreshes it on every pull,
    before the browser opens, which is what makes a pull update it with no dashboard
    open at all. This endpoint is a read plus an explicit refresh path, not the owner
    of the schedule:

      * default (`force_refresh=false`) answers from the store and **never** touches
        the network -- it is polled by the UI, so it must stay cheap and offline-safe;
      * `force_refresh=true` runs the same `update_exchange_rate()` the worker's sweep
        runs. If the source is unreachable that call keeps the last known good rate
        and its timestamp and records why, and the fields below say so.

    `source` is `open.er-api` for a live number and `fallback` when **no live number
    has ever been stored** (`rate_known: false`, `stale: true`) -- a fallback is always
    labelled, never presented as a market rate. `age_seconds` is computed server-side
    from the stored fetch time, so two clients cannot disagree about how old it is.

    `target` defaults to HKD, the pair this endpoint has always answered; any currency
    in `CURRENCY_OPTIONS` may be named, and each pair keeps its own stored row.
    """
    wanted = (target or "HKD").upper()
    if force_refresh and wanted != "JPY":
        rate = update_exchange_rate(wanted)
        print(f"[FX] /api/exchange-rate refreshed on demand: 1 JPY = {rate:.6f} {wanted}")
    status = get_exchange_rate_status(wanted)
    rate = status["rate"]
    payload = {
        "base": "JPY",
        "target": wanted,
        "rates": {wanted: rate},
        "rate_known": status["rate_known"],
        "updated_at": status["updated_at"],
        "age_seconds": status["age_seconds"],
        "stale": status["stale"],
        "source": status["source"],
        "error": status["error"],
    }
    if wanted == "HKD":
        # The pre-§T57 shape, kept so an older client still works: `rate` was always
        # the HKD number and `source` always read "open.er-api.com". Those two now
        # tell the truth (a stored fallback says `fallback`), which is the point.
        payload["rate"] = rate
        if isinstance(rate, (int, float)):
            payload["sample_10000_jpy_in_hkd"] = round(10000 * rate)
    elif isinstance(rate, (int, float)):
        payload["sample_10000_jpy"] = round(10000 * rate)
    return payload

@app.get("/api/scan/status")
async def api_scan_status():
    progress = dict(worker.CURRENT_SCAN_PROGRESS)
    # Live human-in-the-loop / WAF state: the worker blocks inside a scraper
    # while waiting for a human, so CURRENT_SCAN_PROGRESS would be stale. Read
    # the authoritative pending-challenge + blocked-target state from base (it is
    # file-backed, so it also covers a scan running in a *separate* worker process).
    blocks = get_waf_blocks()
    progress["awaiting_captcha"] = get_pending_captcha()
    progress["blocked"] = len(blocks)
    progress["blocked_targets"] = blocks
    # Per-platform scan state (§T30), the numbers §T33 renders as words: "never
    # scanned" vs "scanned, 0 rows" vs "scanned and yielding". Counted here from
    # `targets.last_scanned_at` + `listings`, so it stays true for a scan running in a
    # separate `worker.py` process too. `blocked` is merged from this sweep's skip list
    # so a single store's chips never need a second parse of the same array.
    blocked_by_platform: Dict[str, int] = {}
    for block in blocks:
        name = (block.get("platform") or "").strip()
        if name:
            blocked_by_platform[name] = blocked_by_platform.get(name, 0) + 1
    return {
        "is_running": worker.IS_SCAN_RUNNING,
        "progress": progress,
        "platforms": get_platform_scan_states(blocked_by_platform),
        # Enough for the UI to offer the solve surface without a second round-trip.
        "captcha_policy": captcha_allowed(),
        "vnc_url": VNC_URL,
        "display": CAPTCHA_DISPLAY,
        # §T24: `display` is only a configuration value. A container with no Xvfb
        # and no published 6080 has CAPTCHA_DISPLAY=":99" and no socket, so report
        # the capability separately: the solve panel + CAPTCHA toggle are only
        # meaningful when this is true. Single-sourced from `resolve_scan_mode`, so
        # this can never disagree with what a headed request would actually do.
        "display_available": not resolve_scan_mode(True, CAPTCHA_DISPLAY)["headless"],
        # Parked platforms are never attempted, so a client can label them "parked"
        # instead of presenting them as blocked / awaiting a solve.
        "disabled_platforms": sorted(DISABLED_PLATFORMS),
    }

@app.post("/api/scan/ack")
async def api_scan_ack(token: str = Query(...)):
    """
    Human-in-the-loop: confirm that an interactive anti-bot challenge has been
    solved. Clears the pending challenge so the (blocked) scan resumes.
    """
    if not get_pending_captcha():
        return {"status": "no_pending", "message": "No pending CAPTCHA to acknowledge."}
    if clear_pending_captcha(token):
        return {"status": "acknowledged", "message": "Challenge resolved; scan will resume."}
    return JSONResponse(
        status_code=400,
        content={"status": "invalid_token", "message": "Token does not match the pending challenge."}
    )

@app.post("/api/scan")
async def api_trigger_scan(
    background_tasks: BackgroundTasks,
    brand: Optional[str] = None,
    platform: Optional[str] = None,
    allow_captcha: Optional[bool] = None,
    headed: bool = False,
):
    """
    Trigger an on-demand scan.

    `allow_captcha` (default: the current runtime policy) lets an interactive
    anti-bot challenge block and wait for a human. `headed` is a *request* for a
    visible window on CAPTCHA_DISPLAY — a headless browser renders nothing a human
    could look at, so the UI sends `allow_captcha` + `headed` together for the
    in-browser solve surface. §T24: when the box has no live X socket (the
    container), the request degrades to headless instead of launching a Chromium
    that dies with "Missing X server or $DISPLAY"; the answer reports the mode the
    scan will *actually* use plus `reason`.
    """
    if worker.IS_SCAN_RUNNING:
        return JSONResponse(status_code=409, content={"status": "busy", "message": "Scan is already in progress."})

    # A scan for a parked platform can never fetch anything (`worker.scannable_targets`
    # drops it), so answer that explicitly instead of reporting a scan that no-ops.
    parked = parked_scan_rejection(platform)
    if parked:
        return JSONResponse(status_code=409, content=parked)

    mode = resolve_scan_mode(headed, CAPTCHA_DISPLAY)
    message = "Scan initiated in background."
    if mode["reason"] == REASON_NO_DISPLAY:
        message += (
            f" Headed was requested but {CAPTCHA_DISPLAY} has no X server; running headless."
        )

    # Run in asyncio background task so the API responds instantly
    asyncio.create_task(worker.run_scan(
        brand_filter=brand,
        platform_filter=platform,
        headless=mode["headless"],
        allow_captcha=allow_captcha,
        display=mode["display"] or None,
    ))
    return {
        "status": "started",
        "message": message,
        # The mode the scan really runs in, not an echo of the request.
        "headed": not mode["headless"],
        "requested_headed": headed,
        "reason": mode["reason"],
        "allow_captcha": captcha_allowed() if allow_captcha is None else allow_captcha,
    }

# ---------------------------------------------------------------------------
# In-frontend CAPTCHA solve surface (Xvfb + x11vnc + noVNC, see python_app/vnc.sh)
# ---------------------------------------------------------------------------
@app.get("/api/captcha/policy")
async def api_get_captcha_policy():
    """Current human-in-the-loop policy + the noVNC solve-surface coordinates."""
    return {
        "allow_captcha": captcha_allowed(),
        "vnc_url": VNC_URL,
        "display": CAPTCHA_DISPLAY,
        "wait_timeout_sec": CAPTCHA_WAIT_TIMEOUT_SEC,
    }

@app.post("/api/captcha/policy")
async def api_set_captcha_policy(allow: bool = Query(...)):
    """
    Runtime toggle for the human-in-the-loop hand-off. Needed because the value is
    otherwise only read once at import (config.py -> ALLOW_INTERACTIVE_CAPTCHA), so
    the UI can turn the solve surface on/off without restarting the backend.
    """
    set_captcha_allowed(allow)
    print(f"[CAPTCHA] interactive solve policy set to {captcha_allowed()} via API.")
    return {
        "allow_captcha": captcha_allowed(),
        "vnc_url": VNC_URL,
        "display": CAPTCHA_DISPLAY,
        "wait_timeout_sec": CAPTCHA_WAIT_TIMEOUT_SEC,
    }

@app.post("/api/captcha/cancel")
async def api_cancel_captcha():
    """
    Give up on the pending challenge: the waiting scan stops immediately and the
    target is recorded as deliberately skipped, instead of re-navigating straight
    back into the same challenge for another full timeout.
    """
    token = cancel_pending_captcha()
    if not token:
        return {"status": "no_pending", "message": "No pending CAPTCHA to cancel."}
    return {"status": "cancelled", "message": "Challenge abandoned; the scan will skip this target."}

@app.post("/api/builder")
async def api_build_query(
    platform: str,
    brand_name: str,
    brand_id: Optional[str] = None,
    category_id: Optional[str] = None,
    keyword: Optional[str] = None,
    exclude: Optional[str] = None,
    sort_mode: str = "date"
):
    """
    Dynamically generates compliant search URLs for Mercari or Rakuten.
    """
    if platform == "mercari":
        params = {}
        if brand_id:
            params["brand_id"] = brand_id
        if category_id:
            params["category_id"] = category_id
        if keyword:
            params["keyword"] = keyword
        if exclude:
            params["exclude_keyword"] = exclude
        
        # Enforce sort parameter
        if sort_mode == "price":
            params["sort"] = "price"
            params["order"] = "asc"
        else:
            params["sort"] = "created_time"
            params["order"] = "desc"

        query_str = urllib.parse.urlencode(params)
        generated_url = f"{MERCARI_BASE_URL}?{query_str}"
        return {"platform": "mercari", "url": generated_url}

    elif platform == "rakuten":
        query_val = keyword or brand_name
        encoded_query = urllib.parse.quote(f'"{query_val}"')
        sort_code = "2" if sort_mode == "price" else "4"
        cat_id = category_id or RAKUTEN_USED_CATEGORY_ID
        generated_url = f"{RAKUTEN_BASE_URL}/{encoded_query}/{cat_id}/?s={sort_code}"
        return {"platform": "rakuten", "url": generated_url}

    return {"error": "Unsupported platform"}

# ---------------------------------------------------------------------------
# Notifier: channel config + test endpoint (TASKS.md §T12)
# ---------------------------------------------------------------------------
# This is the API contract §T18 (rules engine) and §T19 (React tab) build on:
#
#   GET  /api/notifier/settings -> channels + MASKED credentials (never a secret)
#   POST /api/notifier/settings -> save; an echoed mask is ignored, "" clears
#   POST /api/notifier/test     -> {channel, target?, chat_id?, listing?} ->
#                                  the transport's own HTTP status and latency
#
# `POST /api/notifier/test` answers **200 with `ok: false`** when the provider
# rejects the credential. A 500 (or even the provider's own 401) would throw away
# the one thing that makes the failure fixable: Discord's `Invalid Webhook Token`,
# Telegram's `description`, ntfy's `error`. Only a malformed *request* — unknown
# channel, body that is not an object — is a 4xx.
@app.get("/api/notifier/settings")
async def api_get_notifier_settings():
    """Every channel with its credentials masked, plus where each value came from.

    `source` is `"settings"` (saved here), `"env"` (the pre-§T12 variable) or null;
    `set` says whether a value exists at all. A saved value always wins over the
    environment variable, and clearing it with `""` hands the field back to env.
    """
    return notifier_settings.public_settings()


@app.post("/api/notifier/settings")
async def api_save_notifier_settings(payload: Dict[str, Any] = Body(...)):
    """Persist `{channel: {field: value, "enabled": bool}}`.

    A field sent back exactly as `GET` produced it (the mask) is ignored, so a form
    submit cannot overwrite a secret with its own placeholder.
    """
    if not isinstance(payload, dict):
        return JSONResponse(
            status_code=400,
            content={"error": "Body must be a JSON object keyed by channel."},
        )
    # Accept the `{"channels": {...}}` wrapper too, so the GET response can be
    # posted back unedited by a client that does not bother to unwrap it.
    channels = payload.get("channels") if isinstance(payload.get("channels"), dict) else payload
    try:
        return notifier_settings.save_channels(channels)
    except ValueError as exc:
        return JSONResponse(
            status_code=400,
            content={"error": str(exc), "supported": list(notifier_settings.CHANNEL_SPECS)},
        )


@app.post("/api/notifier/test")
async def api_test_notifier(payload: Dict[str, Any] = Body(...)):
    """Send one message to one channel and report what the provider said.

    `target` overrides the stored/env credential *for this call only* — the whole
    point of a Test button, and the reason the transports take explicit arguments.
    The transports block on `urllib`, so the call runs in a worker thread instead of
    stalling the event loop for up to the 10 s timeout.
    """
    if not isinstance(payload, dict):
        return JSONResponse(
            status_code=400, content={"ok": False, "error": "Body must be a JSON object."}
        )
    channel = str(payload.get("channel") or "").strip().lower()
    if channel not in notifier_settings.CHANNEL_SPECS:
        return JSONResponse(
            status_code=400,
            content={
                "ok": False,
                "channel": channel,
                "error": (
                    f"Unknown channel '{channel}'. "
                    f"Supported: {', '.join(notifier_settings.CHANNEL_SPECS)}."
                ),
                "supported": list(notifier_settings.CHANNEL_SPECS),
            },
        )

    result = await asyncio.to_thread(
        notifier_alerts.test_channel,
        channel=channel,
        target=payload.get("target"),
        chat_id=payload.get("chat_id"),
        listing=payload.get("listing"),
    )
    body = result.as_dict()
    body["message"] = result.summary()
    return body

# ---------------------------------------------------------------------------
# Notifier rules + dispatch log (TASKS.md §T18)
# ---------------------------------------------------------------------------
# The other four routes of the notifier contract §T12 opened. Same conventions on
# purpose, because one client (the §T19 tab) consumes all seven:
#
#   GET    /api/notifier/rules     -> {rules: [...], triggers: [...], supported: [...]}
#   POST   /api/notifier/rules     -> save; the whole matrix as one document
#   DELETE /api/notifier/rules     -> {id} clears one rule (404 when it never existed)
#   GET    /api/notifier/log       -> {entries: [...], log: [...], total: n}
#
# Two shapes per read route (`rules`/`triggers`, `entries`/`log`) look redundant, but
# §T19's readers accept either and a hand-written `curl` reads better with the plural
# form. Nothing secret is here — a rule holds knobs and channel ids, no credentials.
__NOTIFIER_RULE_TRIGGERS = set(rules_engine.TRIGGERS)


def _rule_error(status_code: int, message: str, **extra: Any) -> JSONResponse:
    """The one error shape for these four routes: `{"error": ..., "supported": ...}`.

    Same body `POST /api/notifier/settings` returns for a bad channel (§T12), so a
    client can render every notifier 4xx with one branch.
    """
    content: Dict[str, Any] = {"error": message, "supported": list(rules_engine.TRIGGERS)}
    content.update(extra)
    return JSONResponse(status_code=status_code, content=content)


@app.get("/api/notifier/rules")
async def api_get_notifier_rules():
    """Every rule, plus the trigger vocabulary so the matrix renders without a rebuild."""
    return {
        "rules": get_notifier_rules(),
        "triggers": rules_engine.trigger_catalogue(),
        "supported": list(rules_engine.TRIGGERS),
    }


@app.post("/api/notifier/rules")
async def api_save_notifier_rules(payload: Any = Body(...)):
    """Save the matrix as **one document** (§T19 sends it back whole).

    Accepts `{"rules": [...]}` or a bare `[...]`. Rows the document omits are deleted —
    that is what makes removing a row in the UI actually remove it. An unknown trigger
    is a 400 before anything is written, so a typo cannot leave a half-saved matrix.

    **An empty document needs `confirm_clear` (§T48).** `{"rules": []}` used to reach
    `replace_notifier_rules()`'s unconditional `DELETE FROM notifier_rules`, so any client
    that posted an empty matrix — a tab that loads before `GET /api/notifier/rules`
    answers, a re-save after a failed refresh, a double submit — silently wiped every
    rule. Refused with **409** (the request is well-formed; it conflicts with the state it
    would destroy), and nothing is written. To clear the matrix on purpose, send::

        {"rules": [], "confirm_clear": true}

    A bare `[]` cannot carry the flag, so it is refused too — by this check (409), not by
    FastAPI's own validation: the body is typed `Any` precisely so both accepted shapes
    reach the same guard instead of a bare `[]` failing earlier as a 422 whose text says
    nothing about rules. A non-empty document is unaffected, including one that
    legitimately removes some rows: omitting a row still deletes that row.
    """
    if isinstance(payload, list):
        incoming = payload
        confirm_clear = False
    elif isinstance(payload, dict) and isinstance(payload.get("rules"), list):
        incoming = payload["rules"]
        confirm_clear = payload.get("confirm_clear") is True
    else:
        return _rule_error(400, "Body must be {\"rules\": [...]} or a JSON array of rules.")
    if not incoming and not confirm_clear:
        return _rule_error(
            409,
            "Refusing to clear the whole rule matrix: {\"rules\": []} would delete every "
            "rule. Send {\"rules\": [], \"confirm_clear\": true} to do that on purpose.",
            confirm_clear=False,
        )
    for index, rule in enumerate(incoming):
        if not isinstance(rule, dict):
            return _rule_error(400, f"Rule #{index} is not an object.")
        trigger = str(rule.get("trigger") or "").strip().lower()
        if trigger not in __NOTIFIER_RULE_TRIGGERS:
            return _rule_error(
                400,
                f"Rule #{index} has unknown trigger '{trigger}'. "
                f"Supported: {', '.join(rules_engine.TRIGGERS)}.",
            )
    try:
        saved = replace_notifier_rules(incoming, allow_clear=confirm_clear)
    except ValueError as exc:  # the database's own guard, should a caller bypass this one
        return _rule_error(409, str(exc))
    return {
        "rules": saved,
        "saved": [rule.get("id") for rule in saved],
        "triggers": rules_engine.trigger_catalogue(),
        "supported": list(rules_engine.TRIGGERS),
    }


@app.delete("/api/notifier/rules")
async def api_delete_notifier_rule(
    id: Optional[int] = None, payload: Optional[Dict[str, Any]] = Body(None)
):
    """Delete one rule by `?id=` (or `{"id": n}` in the body).

    Same shape as `POST /api/scan/ack`'s failure: a 404 with a message, not a silent
    success, so a client that double-deletes learns it the first time.
    """
    target = id
    if target is None and isinstance(payload, dict):
        try:
            target = int(payload.get("id"))
        except (TypeError, ValueError):
            target = None
    if target is None:
        return _rule_error(400, "Pass the rule to delete as ?id=<n> or {\"id\": n}.")
    if not delete_notifier_rule(target):
        return _rule_error(404, f"No notifier rule with id {target}.", rules=[])
    return {"deleted": target, "rules": get_notifier_rules()}


@app.get("/api/notifier/log")
async def api_get_notifier_log(
    limit: int = 50,
    rule_id: Optional[int] = None,
    channel: Optional[str] = None,
    status: Optional[str] = None,
):
    """Recent dispatches, newest first — including the ones quiet hours suppressed.

    A suppressed row is what answers "why did nothing arrive?" without a log dive, so
    it is kept in the same list (`suppressed: true`, `status: "suppressed"`) rather than
    filtered out behind a flag.
    """
    entries = get_notifier_log(
        limit=limit, rule_id=rule_id, channel=channel, status=status
    )
    return {
        "entries": entries,
        "log": entries,
        "total": count_notifier_log(
            rule_id=rule_id, channel=channel, status=status
        ),
    }


# ---------------------------------------------------------------------------
# Options page: stored settings (TASKS.md §T66)
# ---------------------------------------------------------------------------
# A sibling of the §T12 notifier endpoint above, deliberately:
#
#   GET  /api/settings              -> every `retention.*` field: effective value,
#                                      env default, overridden flag, live flag, words
#   POST /api/settings              -> {field: value}; null/"" hands the field to .env
#   POST /api/settings/retention/dry-run -> the counts a prune WOULD remove  (no delete)
#   POST /api/settings/retention/prune   -> the counts it DID remove, now
#
# The precedence answer this card had to make is `settings.py`'s and is echoed in
# every GET body: **a stored value overrides the .env default and is resolved at call
# time**, so it takes effect at the next prune and cannot be undone by a restart. A
# `scan.*` field is a 400 naming the namespace, never a write that does nothing.
#
# `POST` answers with the whole `GET` shape, so the page re-renders from the save
# rather than from a local guess. Both routes run the blocking SQLite work in a worker
# thread for the same reason `/api/notifier/test` does: the handlers are `async`.
@app.get("/api/settings")
async def api_get_settings():
    """Every stored setting the Options page owns, with its env default and provenance."""
    return await asyncio.to_thread(app_settings.describe_all)


@app.post("/api/settings")
async def api_save_settings(payload: Dict[str, Any] = Body(...)):
    """Save `{field: value}`. `null`/`""` clears (reverts to the env default)."""
    if not isinstance(payload, dict):
        return JSONResponse(
            status_code=400,
            content={"error": "Body must be a JSON object of field -> value."},
        )
    # Accept the `{"settings": {...}}` wrapper too, so the GET body can be posted back
    # unedited by a client that does not bother to unwrap it (§T12's precedent).
    values = payload.get("settings") if isinstance(payload.get("settings"), dict) else payload
    values = {k: v for k, v in values.items() if k != "settings"} or values
    try:
        return await asyncio.to_thread(app_settings.save, values)
    except (ValueError, TypeError) as exc:
        return JSONResponse(
            status_code=400,
            content={
                "error": str(exc),
                "known": list(app_settings.KNOWN_SETTINGS),
                "reserved": list(app_settings.RESERVED_SETTINGS),
            },
        )


@app.post("/api/settings/retention/dry-run")
async def api_retention_dry_run(payload: Dict[str, Any] = Body(default=None)) -> Any:
    """What a prune would delete for these windows — **nothing is deleted**.

    The body is an optional `{field: value}` of pending edits, so the page can preview
    "180 -> 90 days would delete N listings" before the user saves. A field left out —
    or sent empty — uses the value in force now (stored override, else `.env`).
    """
    pending = _retention_overrides(payload)
    if isinstance(pending, JSONResponse):
        return pending
    return await asyncio.to_thread(retention_dry_run, **pending)


@app.post("/api/settings/retention/prune")
async def api_retention_prune(payload: Dict[str, Any] = Body(default=None)) -> Any:
    """Prune now with the values in force (or the pending `{field: value}` in the body).

    Reports what was removed per table plus the `dry-` counts taken immediately
    before, so a user can compare the promise with the effect.
    """
    pending = _retention_overrides(payload)
    if isinstance(pending, JSONResponse):
        return pending
    return await asyncio.to_thread(retention_execute, **pending)


# The 4 windows `POST /api/settings/retention/*` accept as a pending preview. Not
# `vacuum`: a prune that rewrites the file but deletes nothing has no impact to preview.
_RETENTION_OVERRIDE_FIELDS = {
    "listings_days": "listing_days",
    "scan_run_days": "scan_run_days",
    "triage_days": "triage_days",
    "notifier_log_days": "notifier_log_days",
}


def _retention_overrides(payload: Any) -> Any:
    """`settings` field names -> `retention.*` keyword arguments, or a 400.

    Shared by the dry run and the prune so the two can never accept different bodies,
    and so a typo is the same 400 on both.
    """
    body = {} if payload is None else payload
    if not isinstance(body, dict):
        return JSONResponse(status_code=400, content={"error": "Body must be a JSON object."})
    body = body.get("settings") if isinstance(body.get("settings"), dict) else body
    kwargs: Dict[str, Any] = {}
    for name, value in body.items():
        if name in ("settings", "values"):
            continue
        if name not in _RETENTION_OVERRIDE_FIELDS:
            continue
        if value is None or (isinstance(value, str) and value.strip() == ""):
            continue  # "in force now" — a cleared field has no pending value
        try:
            kwargs[_RETENTION_OVERRIDE_FIELDS[name]] = app_settings.clamp(name, value)
        except ValueError as exc:
            return JSONResponse(
                status_code=400, content={"error": f"{name}: {exc}", "field": name}
            )
    return kwargs


if __name__ == "__main__":
    import uvicorn
    print("Starting Japanese Designer Fashion Tracker Dashboard on http://localhost:8080...")
    uvicorn.run("app:app", host="0.0.0.0", port=8080, reload=True)
