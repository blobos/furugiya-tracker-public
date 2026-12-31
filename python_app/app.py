import asyncio
import urllib.parse
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Dict, List, Optional

from config import DEFAULT_HEADLESS
from scrapers.base import BrowserManager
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
    DEFAULT_HEADLESS,
)
# §T82's manual rescan route opens its own browser context (a pass is not a sweep, so it
# must not run inside `worker.run_scan()`'s). Imported as a module path below so the test
# suite can substitute one without a real browser.
from scrapers.base import BrowserManager
# `database` as a module as well as the names below: the §T73 brand routes call enough
# of its surface (find_brand_by_name, brand_with_counts, brand_deletion_impact, …) that
# a flat import would be a wall of names, and a module call is also what lets a test
# monkeypatch `database.DB_PATH` and have every path see it.
import database
import bookmarks_parser
from database import (
    init_db,
    get_brands,
    get_brands_with_counts,
    get_targets,
    get_recent_listings,
    # §T93: `?sort=` is normalised once, at the route, so the refusal for `unseen-first` (the
    # one key the server cannot answer) is an HTTP 400 with a reason rather than a silent
    # fallback. `get_recent_listings()` takes the already-normalised key.
    normalise_feed_sort,
    count_feed_window,
    feed_window_age,
    get_price_drops,
    get_system_stats,
    get_platform_scan_states,
    get_last_pull,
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
import watchlist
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
    title="FuruIndex",
    version="1.0.0",
    lifespan=lifespan,
)

# Hard ceiling on one page of the feed (TASKS.md §T17). The UI asks for 600; a
# hand-written `?limit=50000` must not pull the whole retained window in one go
# (that is what paging is for), so anything above this is clamped, not rejected.
MAX_FEED_LIMIT = 2000


def _parse_flag(value: Optional[Any]) -> bool:
    """A query-string boolean as the API accepts it: `true`/`1`/`on`/`yes`, else `False`.

    Stated once because §T82's `?watchlist=` is read by two routes that must agree, and
    because the alternative — `bool("false") is True` — would silently turn a filter OFF
    request into an ON one.
    """
    if isinstance(value, bool):
        return value
    return str(value or "").strip().lower() in ("1", "true", "yes", "on")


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


# §T176: the installable app's manifest, and the icons it points at.
#
# THREE THINGS HERE ARE ONE DECISION, and each of them is a way this silently fails:
#
# 1. **`/pwa` must be a real static mount, not a route that "should" work.** Vite copies
#    `public/` into `dist/`, and the Dockerfile copies `dist/` to `/app/web`, so the five
#    PNGs are at `/app/web/pwa/`. There is no mount that happens to cover them: `/` is a
#    single FileResponse and `/assets` is Vite's hashed bundle, so without this mount every
#    icon answers 404 and the manifest is a list of dead URLs.
# 2. **The Content-Type is the whole feature.** Browsers require
#    `application/manifest+json` and *silently ignore* anything else -- a manifest served
#    as `text/plain` produces no error, no console warning and no install prompt, which is
#    the failure mode that makes this card worth a route at all. That is why the media type
#    is stated here rather than left to `StaticFiles`' `mimetypes` guess: the guess is
#    right on the images today, and this one line cannot drift.
# 3. **`/manifest.webmanifest` is the one URL**, and `index.html`'s `<link rel="manifest">`
#    names exactly it. A second spelling (`.json`, `/pwa/manifest.webmanifest`) is a second
#    thing to keep in step.
MANIFEST_FILE = WEB_DIR / "manifest.webmanifest"
PWA_ICONS_DIR = WEB_DIR / "pwa"
if PWA_ICONS_DIR.is_dir():
    app.mount("/pwa", StaticFiles(directory=str(PWA_ICONS_DIR)), name="pwa-icons")


@app.get("/manifest.webmanifest")
async def web_manifest():
    """The web app manifest, with the media type that makes it count (§T176).

    A `FileResponse` is not used for the media type alone: it would call `mimetypes`, and
    while CPython 3.12 happens to answer `application/manifest+json` for `.webmanifest`,
    that table is host data and not a contract. The type is the route's, so verification is
    reading the code rather than trusting a machine's `/etc/mime.types`.

    A 404 when there is no build is deliberate: bare metal serves the legacy Jinja page
    and has no PWA, and a manifest pointing at icons that are not there is worse than none.
    """
    if not MANIFEST_FILE.is_file():
        return JSONResponse(status_code=404, content={"error": "no web manifest in this build"})
    return FileResponse(MANIFEST_FILE, media_type="application/manifest+json")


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

# ---------------------------------------------------------------------------
# A brand-scoped manual pull (TASKS.md §T85)
# ---------------------------------------------------------------------------
# What `POST /api/scan` accepts, read off its signature above: `brand` (a case-insensitive
# SUBSTRING on `targets.brand_name`), `platform`, `allow_captcha` and `headed`. There is no
# brand ID anywhere in it, so "pull THIS brand" was only expressible as a name — which is
# why this is a route, not a parameter:
#
#   POST /api/brands/{id}/scan -> 202 {status, brand, target_count, scanned_platforms, …}
#
# * It **reuses `worker.run_scan(brand_filter=...)`** — there is one scan implementation,
#   and the only thing this adds is `brand_id=`, which makes `run_scan()` record the pull's
#   own outcome so the row can show it.
# * It is **not a sweep**: the target count it reports is this brand's own active targets
#   after the parked-platform filter (`database.brand_scan_summary()`), the same rows
#   `run_scan()` will iterate.
# * It honours **the brand's platform set** for free and provably: §T80 deletes a disabled
#   platform's target, so "this brand's targets" already IS "this brand's platforms". The
#   route passes no `platform_filter` for that reason — a second filter here would be a
#   second source of truth for the set.
# * It **refuses while a scan is running** (409 `busy`), the same answer `POST /api/scan`
#   gives, and there is no queue: the worker holds one browser context, so a second pull
#   waiting its turn would open a second browser the moment the first finished. Pressing
#   two brands in a row therefore starts the first and refuses the second, with a sentence.
@app.post("/api/brands/{brand_id}/scan")
async def api_brand_scan(brand_id: int) -> Any:
    """Start a pull of exactly this brand's targets; answer 202 immediately.

    The status codes are the ones a button needs to be honest: 404 (no such brand), 409
    `busy` (a scan is running — it is NOT queued), 409 `skipped` / `nothing to scan` (the
    brand is retired, or every one of its targets is on a parked platform), and 202 for a
    pull that really started. The scan's outcome follows in
    `GET /api/brands`' `pull_state` / `pull_message` on this brand's row.
    """
    brand = await asyncio.to_thread(database.get_brand, brand_id, True)
    if brand is None:
        return _brand_error(404, f"No brand with id {brand_id}.", id=brand_id)
    name = str(brand.get("name") or "").strip()
    if brand.get("deleted") or not brand.get("is_active", 1):
        return _brand_error(
            409,
            f"'{name}' is not active, so there is nothing to pull. Reactivate it first.",
            id=brand_id, status="skipped",
        )

    # What a pull WOULD scan. Refuse explicitly rather than start a scan that can only
    # no-op — the §T85 counterpart of `parked_scan_rejection()` on `POST /api/scan`.
    summary = await asyncio.to_thread(database.brand_scan_summary, brand_id)
    if summary["scannable_target_count"] == 0:
        parked = sorted(DISABLED_PLATFORMS)
        return _brand_error(
            409,
            f"'{name}' has no scannable target"
            + (f" — all of them are on parked platform(s) {', '.join(parked)}." if parked
               else " — it has no active targets."),
            id=brand_id, status="skipped", disabled_platforms=parked,
        )

    # One scan at a time, refused not queued. Checked here so the answer is a 409 with a
    # sentence; `run_scan()` checks the same flag again (that is what makes a race a
    # recorded `failed` pull rather than two browsers).
    if worker.IS_SCAN_RUNNING or worker.brand_pull_running(brand_id):
        return JSONResponse(status_code=409, content={
            "status": "busy",
            "message": (
                "A scan is already running. Wait for it to finish, then pull this brand."
            ),
            "id": brand_id,
        })

    mode = resolve_scan_mode(True, CAPTCHA_DISPLAY)
    # Same background-task shape as `POST /api/scan`, so a pull never blocks the request.
    asyncio.create_task(worker.run_scan(
        brand_filter=name,
        brand_id=brand_id,
        headless=mode["headless"],
        display=mode["display"] or None,
    ))
    targets = summary["scannable_target_count"]
    return JSONResponse(status_code=202, content={
        "status": "started",
        "brand": {"id": brand_id, "name": name, "platforms": brand.get("platforms") or []},
        "target_count": targets,
        "scanned_platforms": summary["scannable_platforms"],
        "message": f"Pulling {name}: {targets} target(s).",
        "headed": not mode["headless"],
        "reason": mode["reason"],
    })


@app.get("/api/brands")
async def api_brands(active_only: bool = True, include_counts: bool = True):
    """The brand catalogue: one row per brand, each with `target_count`/`listing_count`.

    Deliberately the *same route* it has always been — §T55's brand picker reads
    `GET /api/brands?active_only=false` and only touches `name`/`japanese_name`, so the
    two counts are additive keys, not a new shape. `include_counts=false` is the escape
    hatch for a caller that wants the bare table (a diagnostics tool); the default is
    the enriched one, because §T73's list view needs the numbers to be useful.

    Deleted brands are absent. That is the whole point of the tombstone: a brand the
    user removed must not reappear in the picker, the filter or the count.

    §T85 adds the pull context, so a Pull button has something to say for itself:
    `last_scanned_at` / `scanned_target_count` (aggregated from `targets.last_scanned_at`),
    `scannable_target_count` / `scannable_platforms` (what a pull would actually scan), and
    `pull_state` / `pull_message` — the last pull started from *this* process. `pull_state`
    is `"running"` | `"done"` | `"failed"` | null, and it is read off
    `worker`'s own record rather than inferred, so a failed scan can never render as a
    green tick. It is process-local (the scan runs in this process); a pull the daemon
    started has no brand id and so no state here, which is honest: `last_scanned_at` still
    moves, and the header's own last-pull line covers the sweep.
    """
    if not include_counts:
        return await asyncio.to_thread(get_brands, only_active=active_only)
    rows = await asyncio.to_thread(get_brands_with_counts, only_active=active_only)
    for row in rows:
        pull = worker.brand_pull_state(row.get("id")) or {}
        row["pull_state"] = pull.get("state")
        row["pull_message"] = pull.get("message") or ""
        row["pull_started_at"] = pull.get("started_at")
        row["pull_finished_at"] = pull.get("finished_at")
        row["pull_new_items"] = int(pull.get("new_items") or 0)
        row["pull_total_targets"] = int(pull.get("total_targets") or 0)
    return rows


def _brand_error(status_code: int, message: str, **extra: Any) -> JSONResponse:
    """The one error shape for the §T73 routes — §T12/§T18's `{error, ...}` body.

    `supported` carries the platform vocabulary for the same reason the notifier
    routes carry the trigger list: a client that sent an unknown platform learns the
    set it may send instead of guessing.
    """
    content: Dict[str, Any] = {
        "error": message,
        "platforms": list(bookmarks_parser.PLATFORMS),
    }
    content.update(extra)
    return JSONResponse(status_code=status_code, content=content)


# The per-brand fields the API accepts. One list, so POST and PATCH cannot disagree
# about what a brand is, and so an unknown key is a 400 that names the accepted set
# rather than a silently ignored typo.
_BRAND_FIELDS = (
    "japanese_name",
    "mercari_brand_ids",
    "default_category_id",
    "keyword",
    "exclude_keywords",
    "aliases",
    "notes",
)


def _brand_payload(payload: Any, *, require_name: bool = False) -> Any:
    """Validate one `POST`/`PATCH /api/brands` body; returns a dict or a JSONResponse.

    Only *shapes* are checked here. The two judgement calls — is this name already on
    file, is this keyword a category — are the caller's, because the first differs
    between create and edit and the second has an escape hatch (`force`).
    """
    if not isinstance(payload, dict):
        return _brand_error(400, "Body must be a JSON object.")
    # Accept `{"brand": {...}}` too, so a GET row can be posted back (§T12's precedent).
    body = payload.get("brand") if isinstance(payload.get("brand"), dict) else payload
    name = str(body.get("name") or "").strip()
    if require_name and not name:
        return _brand_error(400, "`name` is required and cannot be blank.")
    cleaned: Dict[str, Any] = {}
    if name:
        cleaned["name"] = name
    for field in _BRAND_FIELDS:
        if field in body:
            value = body.get(field)
            cleaned[field] = "" if value is None else str(value).strip()
    if "is_active" in body:
        cleaned["is_active"] = bool(body.get("is_active"))
    # §T88: the umbrella link. Read as three shapes because they mean three different
    # things on PATCH — and, as with `platforms` below, absent must NOT be read as `null`:
    #   * key absent        -> no opinion; the brand keeps whatever parent it has;
    #   * `null` / `""`     -> explicitly a root (detach);
    #   * a number / digit string -> that parent.
    # The conversion to int happens here so `parent_id: "12"` (what a `<select>` sends) and
    # `parent_id: 12` are one value by the time any route or helper sees it. Whether the
    # parent is *allowed* is `brand_parent_error()`'s question, not this shape check's.

    **§T105 adds `last_scanned_by_platform`** — `{platform: stamp}` for the platforms of
    this brand that have an ACTIVE target which has actually been visited. It costs no
    statement: `get_brands_with_counts()` already calls `brand_scan_summary()` per brand on
    ONE connection, and the map is one of the keys that summary returns, so it arrives with
    the row exactly as `last_scanned_at` does. A platform with a target but no visit is
    **absent** from the map (the page then says `Never pulled`), and a parked platform is
    excluded by the same predicate `scannable_platforms` uses — so the map and the count
    next to it are two readings of one row set, never two queries that could drift.
    if "parent_id" in body:
        raw_parent = body.get("parent_id")
        if raw_parent is None or (isinstance(raw_parent, str) and not raw_parent.strip()):
            cleaned["parent_id"] = None
        else:
            try:
                cleaned["parent_id"] = int(raw_parent)
            except (TypeError, ValueError):
                return _brand_error(
                    400,
                    f"`parent_id` must be a brand id, or null for no parent. Got {raw_parent!r}.",
                )
    unknown = sorted(set(body) - set(_BRAND_FIELDS) - {"name", "is_active", "id",
                                                       "brand", "force", "overrides",
                                                       "target_url_overrides",
                                                       "platforms", "parent_id"})
    if unknown:
        return _brand_error(
            400,
            f"Unknown field(s): {', '.join(unknown)}. Accepted: name, is_active, "
            f"parent_id, {', '.join(_BRAND_FIELDS)}, overrides, platforms.",
            accepted=["name", "is_active", "parent_id", *_BRAND_FIELDS, "overrides",
                      "platforms"],
        )
    # §T80: the platforms this brand is scanned on. Three shapes mean the same thing and
    # all three are accepted because the clients that send them are all legitimate:
    #   * key absent        -> no opinion; the brand keeps whatever it has (POST: all);
    #   * `null`            -> explicitly "every platform", i.e. clear a subset;
    #   * a list            -> that subset (validated; an empty list is refused below).
    # The distinction matters on PATCH: absent must not silently widen a narrowed brand,
    # and `null` is the only way to say "widen it again" — which is exactly what makes the
    # deletion of the off platforms' targets reversible.
    if "platforms" in body:
        raw_platforms = body.get("platforms")
        if raw_platforms is None:
            cleaned["platforms"] = None
        else:
            if not isinstance(raw_platforms, (list, tuple)):
                return _brand_error(
                    400,
                    "`platforms` must be a list of platform names, or null for every "
                    f"platform. Accepted: {', '.join(bookmarks_parser.PLATFORMS)}.",
                )
            if len(raw_platforms) == 0:
                return _brand_error(
                    400,
                    "`platforms` cannot be empty: a brand with no platform scans nothing. "
                    "Use `is_active: false` to stop a brand, or list the platforms it does "
                    f"use ({', '.join(bookmarks_parser.PLATFORMS)}).",
                )
            try:
                cleaned["platforms"] = bookmarks_parser.normalise_platforms(raw_platforms)
            except ValueError as exc:
                return _brand_error(400, str(exc))
    overrides = body.get("overrides", body.get("target_url_overrides"))
    if overrides is not None:
        if not isinstance(overrides, dict):
            return _brand_error(400, "`overrides` must be an object of {platform: url}.")
        bad = [str(key) for key in overrides
               if str(key).strip().lower() not in bookmarks_parser.PLATFORMS]
        if bad:
            return _brand_error(
                400,
                f"Unknown override platform(s): {', '.join(sorted(bad))}. "
                f"Accepted: {', '.join(bookmarks_parser.PLATFORMS)}.",
            )
        for platform, url in overrides.items():
            text = str(url or "").strip()
            if text and not text.startswith(("http://", "https://")):
                return _brand_error(
                    400,
                    f"The {platform} override must be an absolute http(s) URL, got {text!r}.",
                )
        cleaned["overrides"] = {
            str(k).strip().lower(): str(v or "").strip() for k, v in overrides.items()
        }
        # …and again under the name the DERIVATION reads. `write_brand_targets()` and
        # `derive_brand_targets()` both read `brand["target_url_overrides"]` (the column
        # name), while the write path in this module reads `brand["overrides"]` (the body
        # name). `_brand_payload()` is the one function both paths go through, so the
        # translation belongs here rather than in each caller: without it
        # `POST /api/brands/preview` derived a URL that IGNORED the override the same body
        # would store — the preview said `brand_id=12345` while the save wrote 6981, which
        # is exactly the drift §T73 acceptance (c) exists to prevent (§T75 found it).
        cleaned["target_url_overrides"] = dict(cleaned["overrides"])
    return cleaned


def _derived_targets_response(brand: Dict[str, Any]) -> Dict[str, Any]:
    """`GET /api/brands/{id}/derived-targets` — the contract T74's form renders (§T73 (c)).

    One row per platform, each carrying the exact URL `seed_consignment_targets()` /
    `write_brand_targets()` would write and whether the derivation worked. This is the
    *only* answer to "what will seeding do", and it comes from the same function the
    seeder calls, so the form cannot lie.
    """
    brand_for_derivation = dict(brand)
    targets = bookmarks_parser.derive_brand_targets(brand_for_derivation)
    for entry in targets:
        entry["label"] = entry["label"]
    # §T80: a platform the brand does not scan is neither derived nor failed. Counting it
    # as `failed` would present a correctly narrowed brand (one platform only) as
    # six errors, which is the opposite of what the user asked for.
    failed = [t for t in targets if not t["ok"] and t.get("state") != "not_scanned"]
    return {
        "brand": brand,
        "brand_id": brand.get("id"),
        "platforms": list(bookmarks_parser.PLATFORMS),
        "enabled_platforms": bookmarks_parser.enabled_platforms(brand),
        "targets": targets,
        "derived": sum(1 for t in targets if t["ok"]),
        "failed": len(failed),
        "overridden": sum(1 for t in targets if t.get("override")),
        "not_scanned": sum(1 for t in targets if t.get("state") == "not_scanned"),
    }


# ---------------------------------------------------------------------------
# The add form's live preview (TASKS.md §T74)
# ---------------------------------------------------------------------------
# §T73's acceptance (c) made `derive_brand_targets()` the ONE place a brand row
# becomes a URL, and it guarded that with a test comparing the preview with what the
# seeder writes. §T74 then needs something T73 did not build: a preview for a brand
# that **does not exist yet**, because the add form has to show what each platform
# row WILL search before the user saves anything.
#
# `GET /api/brands/{id}/derived-targets` cannot serve that — it takes an id, and an
# unsaved brand has none. The only ways to get a server-derived URL for a draft are
# (1) to POST it (which writes six targets and a brand row, the exact thing the form
# is previewing), or (2) to re-derive it in the client. (2) is the drift §T73's test
# exists to prevent, so this route exists instead.
#
# It is **read-only**: it validates a body exactly as `POST` does, then calls the same
# `review_keyword()` and `derive_brand_targets()` `POST`/the seeder call, and returns
# their answers. Nothing is written — no brand row, no target, no `targets.source`.
@app.post("/api/brands/preview")
async def api_preview_brand(payload: Dict[str, Any] = Body(...)) -> Any:
    """What `POST /api/brands` would derive for this draft — and write nothing (§T74).

    Deliberately answers the same shape the 201 body carries for the parts a form
    renders (`targets`, `keyword_review`, `warning`, `derived`, `failed`), so the form
    has ONE rendering path for "before save" and "after save" and cannot show a
    different URL in the two states.

    `name` is **not** required here, unlike `POST`: the preview is called while the
    user is still typing, and refusing to preview a half-typed name would leave five
    of the six rows blank exactly when the user is looking at them. The `reason` on
    each target already says what is missing ("No usable search term…"), which is the
    same sentence the form needs.

    `force` is honoured the same way it is on `POST`, so the preview of a draft the
    user has chosen to force shows the URLs that save would actually write.
    """
    brand = _brand_payload(payload, require_name=False)
    if isinstance(brand, JSONResponse):
        return brand
    name = brand.get("name", "")
    review = bookmarks_parser.review_keyword(
        name, brand.get("keyword", ""), brand.get("japanese_name", "")
    )
    # `_brand_payload()` omits `platforms` entirely when the body did not carry it, and
    # `derive_brand_targets()` reads the brand's own set — so a draft with no `platforms`
    # key previews all eight, exactly as `POST` with no `platforms` would write. A draft
    # that DID carry a subset gets the same `not_scanned` rows the save would leave absent,
    # so the form shows the user which rows will not exist before they commit.
    targets = bookmarks_parser.derive_brand_targets(brand)
    # `_brand_payload()` drops `force` from `cleaned` (it is a control flag, not a
    # brand field), so it has to be read off the raw body — and it is read exactly as
    # `api_create_brand()` reads it, so the preview cannot say "blocked" about a save
    # the route would accept.
    forced = isinstance(payload, dict) and payload.get("force") is True
    not_scanned = sum(1 for t in targets if t.get("state") == "not_scanned")
    # §T80, the same rule `_derived_targets_response()` applies: a platform the draft
    # excludes is not a failure. The form renders it as `not_scanned`, and the API's own
    # `failed` number has to agree with what `POST` will actually write, or the 201 body
    # and this preview would report different totals for one save.
    failed = sum(1 for t in targets if not t["ok"] and t.get("state") != "not_scanned")
    return {
        "brand": brand,
        "platforms": list(bookmarks_parser.PLATFORMS),
        "enabled_platforms": bookmarks_parser.enabled_platforms(brand),
        "targets": targets,
        "derived": sum(1 for t in targets if t["ok"]),
        "failed": failed,
        "not_scanned": not_scanned,
        "keyword_review": review,
        "warning": review["message"] if review["level"] == "warning" else "",
        # Computed by the same predicate `POST` refuses with, so the form can disable
        # Save before it ever sends a request that would come back a 400. A forced
        # review is not blocking: `POST` accepts it, so the form must too.
        "blocking": review["level"] == "error" and not forced,
        "forced": forced,
    }


@app.get("/api/targets")
async def api_targets(platform: Optional[str] = None, include_disabled: bool = False):
    """Active targets, minus parked platforms unless `include_disabled=true`."""
    return visible_targets(
        get_targets(platform=platform, only_active=True),
        include_disabled=include_disabled,
    )

# ---------------------------------------------------------------------------
# Brands: the catalogue becomes a table the user owns (TASKS.md §T73)
# ---------------------------------------------------------------------------
# Styled after the §T12/§T18 notifier routes, deliberately, because that is the only
# write contract this project already has:
#
#   GET    /api/brands              -> [...], each with target_count + listing_count
#   POST   /api/brands              -> create; derives + writes the platform targets
#   PATCH  /api/brands/{id}         -> edit; re-derives, reports what changed
#   DELETE /api/brands/{id}         -> tombstone + drop its targets, report BOTH counts
#   GET    /api/brands/{id}/derived-targets -> per platform: the URL seeding would write
#
# Conventions carried over verbatim: a `{error, ...}` body on every 4xx (never a bare
# string), a 404 that names what was missing, the accepted vocabulary in the body
# (`platforms`, `accepted`), and the blocking SQLite work in a worker thread because
# the handlers are `async`.
#
# ONE shape decision worth writing down: **DELETE does not remove listings.** A
# listing's `brand_name` is a label on a stored row (§T52), not a foreign key, and the
# history of what was bought is not the catalogue. `?delete_listings=true` is the
# explicit opt-in, and the answer always reports both counts *before* acting, because
# the caller has to know what it is asking for.
@app.post("/api/brands")
async def api_create_brand(payload: Dict[str, Any] = Body(...), force: bool = False) -> Any:
    """Create a brand, then derive and write one target per platform.

    **The keyword is judged before anything is written (§T73 acceptance (f)).** A bare
    category word ("ベルト", "belt") is a **400** unless `?force=true`, because that
    keyword becomes six targets' search term and §T72 measured what it does: 235 rows
    of other brands' stock filed under one row. A keyword that simply is not in the
    name is a **warning** in the 201 body, never a refusal — see `review_keyword()`
    for why the two cases are decided differently.

    A name already on file is a 409, not a silent update: `POST` means create, and a
    client that meant "edit" has `PATCH`. A *tombstoned* name is revived on purpose
    here (`resurrect=True`) — the only path that can revive one, which is what keeps
    `parse_and_seed()` from doing it by accident.
    """
    brand = _brand_payload(payload, require_name=True)
    if isinstance(brand, JSONResponse):
        return brand
    name = brand["name"]
    existing = await asyncio.to_thread(database.find_brand_by_name, name, True)
    if existing is not None and not existing.get("deleted"):
        return _brand_error(
            409,
            f"A brand named '{existing['name']}' already exists (id {existing['id']}). "
            "PATCH it instead of creating a second row.",
            id=existing["id"],
        )

    review = bookmarks_parser.review_keyword(
        name, brand.get("keyword", ""), brand.get("japanese_name", "")
    )
    forced = bool(force or (isinstance(payload, dict) and payload.get("force") is True))
    if review["level"] == "error" and not forced:
        return _brand_error(
            400,
            review["message"] + " Send ?force=true to save it anyway.",
            keyword_review=review,
        )

    # §T88: the umbrella link is JUDGED BEFORE ANYTHING IS WRITTEN. `brand_parent_error()`
    # with `brand_id=0` asks the three questions that can be asked about a brand that does
    # not exist yet — does the parent exist, is it deleted, is it itself a child — and this
    # is the same function `set_brand_parent()` calls below, so the pre-check and the write
    # cannot disagree. Without it a refused `parent_id` would leave a brand row behind
    # (which is the §T73 shape this project keeps refusing: a 400 that still wrote).
    if "parent_id" in brand and brand["parent_id"] is not None:
        problem = await asyncio.to_thread(
            database.brand_parent_error, 0, brand["parent_id"]
        )
        if problem:
            return _brand_error(400, problem)

    brand_id = await asyncio.to_thread(
        database.upsert_brand,
        name=name,
        japanese_name=brand.get("japanese_name", ""),
        mercari_brand_ids=brand.get("mercari_brand_ids", ""),
        default_category_id=brand.get("default_category_id", ""),
        keyword=brand.get("keyword", ""),
        exclude_keywords=brand.get("exclude_keywords", ""),
        notes=brand.get("notes", ""),
        aliases=brand.get("aliases", ""),
        resurrect=True,
    )
    if not brand_id:
        return _brand_error(500, f"Could not write a brand row for '{name}'.")

    # §T88: the umbrella link, applied through the ONE setter (`set_brand_parent()`), whose
    # guard is `brand_parent_error()`. It is written BEFORE anything else can fail on the
    # relationship, and a refusal is a 400 with the guard's own sentence — never a brand row
    # with a `parent_id` nothing validated. A refused link is not rolled back by deleting the
    # brand (it is a legitimate row on its own); the error names what to fix, which is the
    # §T73 rule that a write either lands or says why.
    if "parent_id" in brand:
        try:
            await asyncio.to_thread(database.set_brand_parent, brand_id, brand["parent_id"])
        except ValueError as exc:
            return _brand_error(400, str(exc), id=brand_id)
    if "is_active" in brand:
        await asyncio.to_thread(database.set_brand_active, brand_id, brand["is_active"])
    if "overrides" in brand:
        await asyncio.to_thread(database.set_brand_overrides, brand_id, brand["overrides"])
    # §T80: the set is stored BEFORE the targets are derived, so `write_brand_targets()`
    # reads it off the row and writes exactly the platforms it names. Omitting the key
    # leaves the column NULL (= every platform), which is the unchanged behaviour.
    if "platforms" in brand:
        await asyncio.to_thread(database.set_brand_platforms, brand_id, brand["platforms"])

    stored = await asyncio.to_thread(database.get_brand, brand_id, True)
    summary = await asyncio.to_thread(bookmarks_parser.write_brand_targets, stored)
    enriched = await asyncio.to_thread(database.brand_with_counts, stored)
    return JSONResponse(
        status_code=201,
        content={
            "brand": enriched,
            "targets": summary["targets"],
            "created": {"targets": summary["added"], "failed": summary["failed"]},
            "platforms": bookmarks_parser.enabled_platforms(stored),
            "not_scanned": summary["not_scanned"],
            "keyword_review": review,
            "warning": review["message"] if review["level"] == "warning" else "",
        },
    )


@app.patch("/api/brands/{brand_id}")
async def api_update_brand(brand_id: int, payload: Dict[str, Any] = Body(...),
                           force: bool = False) -> Any:
    """Edit a brand in place, re-derive its targets, and report what changed.

    "What changed" is answered in two halves: `fields` (this brand row, old -> new) and
    `targets` (`added` / `removed` / `unchanged`, by URL). The removed half is not
    cosmetic — editing a keyword changes six search URLs, and leaving the old ones in
    `targets` would keep scanning for the old term under this brand for ever. Only rows
    with a managed `source` are removed, so a hand-curated bookmark URL survives.
    """
    existing = await asyncio.to_thread(database.get_brand, brand_id, True)
    if existing is None:
        return _brand_error(404, f"No brand with id {brand_id}.", id=brand_id)
    changes = _brand_payload(payload)
    if isinstance(changes, JSONResponse):
        return changes
    if not changes:
        return _brand_error(400, "Nothing to update: send at least one field.")

    new_name = changes.get("name") or existing["name"]
    next_keyword = changes.get("keyword", existing.get("keyword") or "")
    review = bookmarks_parser.review_keyword(
        new_name, next_keyword, changes.get("japanese_name", existing.get("japanese_name") or "")
    )
    forced = bool(force or (isinstance(payload, dict) and payload.get("force") is True))
    if review["level"] == "error" and not forced:
        return _brand_error(
            400,
            review["message"] + " Send ?force=true to save it anyway.",
            keyword_review=review,
        )

    # A rename has to stay UNIQUE. The catalogue's name is the join key §T52 writes and
    # §T40 filters on, so two rows with one name would make both ambiguous.
    if new_name != existing["name"]:
        clash = await asyncio.to_thread(database.find_brand_by_name, new_name, True)
        if clash is not None and clash["id"] != brand_id:
            return _brand_error(
                409,
                f"A brand named '{clash['name']}' already exists (id {clash['id']}).",
                id=clash["id"],
            )

    # `_BRAND_FIELDS` ONLY. `_brand_payload()` also returns `overrides` (the body name)
    # and `target_url_overrides` (the derivation name) once overrides are sent; neither is
    # a `upsert_brand()` parameter nor a field a user edits as text, so letting them into
    # `merged` would be a TypeError on the upsert and would report the overrides as a
    # changed *field* rather than through `set_brand_overrides()` below.
    merged = {field: existing.get(field) or "" for field in _BRAND_FIELDS}
    for field in _BRAND_FIELDS:
        if field in changes:
            merged[field] = changes[field]
    before = {field: existing.get(field) or "" for field in _BRAND_FIELDS}
    before["name"] = existing["name"]
    after = dict(merged)
    after["name"] = new_name

    await asyncio.to_thread(database.upsert_brand, name=new_name, resurrect=True, **merged)

    # §T88: the umbrella link, through the same setter `POST` uses. Checked BEFORE the
    # upsert's other halves are committed to nothing in particular — the guard is the
    # `database.brand_parent_error()` sentence, so a refused link is a 400 that says
    # which of the three rules fired ("its own parent", "deleted", "one level only").
    parent_before = existing.get("parent_id")
    if "parent_id" in changes:
        try:
            await asyncio.to_thread(database.set_brand_parent, brand_id, changes["parent_id"])
        except ValueError as exc:
            return _brand_error(400, str(exc), id=brand_id)

    if "is_active" in changes:
        await asyncio.to_thread(database.set_brand_active, brand_id, changes["is_active"])
    if "overrides" in changes:
        await asyncio.to_thread(database.set_brand_overrides, brand_id, changes["overrides"])
    # §T80 (g): PATCH can add or remove a platform. The set is written BEFORE the targets
    # are derived, so this same request both writes the newly-enabled platform's target and
    # (through `remove_stale_brand_targets()` below) deletes the now-disabled platform's.
    if "platforms" in changes:
        await asyncio.to_thread(database.set_brand_platforms, brand_id, changes["platforms"])

    stored = await asyncio.to_thread(database.get_brand, brand_id, True)
    summary = await asyncio.to_thread(bookmarks_parser.write_brand_targets, stored)
    wanted_urls = [t["url"] for t in summary["targets"] if t["ok"]]
    # `wanted_urls` is what the brand still wants scanned. A target whose platform was
    # turned off is by definition not in it, so it is removed here — absent, not deactivated
    # (see `bookmarks_parser`'s §T80 note for why absent). Only managed sources are touched,
    # so a hand-curated bookmark on a now-disabled platform survives, which is §T75's rule
    # and the reason this is the same call the keyword-edit path already made.
    removed = await asyncio.to_thread(
        bookmarks_parser.remove_stale_brand_targets, brand_id, wanted_urls
    )
    enriched = await asyncio.to_thread(database.brand_with_counts, stored)
    changed_fields = {
        key: {"from": before.get(key), "to": after.get(key)}
        for key in after
        if (before.get(key) or "") != (after.get(key) or "")
    }
    if "platforms" in changes:
        # Reported under `fields` as well, because the user edited it like a field and a
        # save that silently changed the platform set would be the §T72 shape.
        changed_fields["platforms"] = {
            "from": ", ".join(existing.get("platforms") or []) or "(every platform)",
            "to": ", ".join(stored.get("platforms") or []) or "(every platform)",
        }
    if "parent_id" in changes and (parent_before or None) != (stored.get("parent_id") or None):
        # §T88: named by the brands, not by the ids, because "12 -> 19" tells the user
        # nothing while "'a sub-label' -> 'its house'" is the change they made. `None` is spelled
        # "no parent" rather than an empty string, which would read as a missing value.
        changed_fields["parent_id"] = {
            "from": existing.get("parent_name") or "(no parent)",
            "to": stored.get("parent_name") or "(no parent)",
        }
    return {
        "brand": enriched,
        "fields": changed_fields,
        "targets": {
            "added": summary["added"],
            "unchanged": summary["unchanged"],
            "removed": removed,
            "failed": summary["failed"],
            "not_scanned": summary["not_scanned"],
            "rows": summary["targets"],
        },
        "platforms": bookmarks_parser.enabled_platforms(stored),
        "keyword_review": review,
        "warning": review["message"] if review["level"] == "warning" else "",
    }


@app.get("/api/brands/{brand_id}/derived-targets")
async def api_brand_derived_targets(brand_id: int) -> Any:
    """Per platform: the exact URL seeding would write, and whether it worked (§T73 (c)).

    The preview half of `test_the_derived_url_matches_what_the_seeder_writes`: the URLs
    here come from `derive_brand_targets()`, the same call `write_brand_targets()` makes,
    so a form rendering this cannot show a target the seeder will not write.
    """
    brand = await asyncio.to_thread(database.get_brand, brand_id, True)
    if brand is None:
        return _brand_error(404, f"No brand with id {brand_id}.", id=brand_id)
    stored = await asyncio.to_thread(
        lambda: [t for t in get_targets(only_active=False) if t.get("brand_id") == brand_id]
    )
    body = _derived_targets_response(brand)
    body["existing_targets"] = [
        {"platform": t["platform"], "url": t["url"], "source": t.get("source"),
         "label": t["label"]}
        for t in stored
    ]
    return body


@app.delete("/api/brands/{brand_id}")
async def api_delete_brand(
    brand_id: int,
    delete_targets: bool = True,
    delete_listings: bool = False,
    dry_run: bool = False,
) -> Any:
    """Tombstone a brand, drop its targets, and report what was affected.

    The counts come from `database.brand_deletion_impact()`, computed **before** any
    write, and the same numbers are returned afterwards — which is what lets a UI ask
    "this removes 6 targets and leaves 1,204 listings, continue?" without parsing a
    sentence. `?dry_run=true` stops after the counts.

    Defaults, and why:
      * `delete_targets=true` — a target pointing at a brand that no longer exists would
        keep scanning and filing rows under a deleted name. Its *listings* still say that
        name (§T52) and still show in the feed, which is history, not a target.
      * `delete_listings=false` — removing stored history is a purge (§T56/§T62's kind of
        tool), not a catalogue edit. `?delete_listings=true` does it, explicitly.
    """
    impact = await asyncio.to_thread(database.brand_deletion_impact, brand_id)
    if not impact:
        return _brand_error(404, f"No brand with id {brand_id}.", id=brand_id)

    report = {
        "brand_id": brand_id,
        "name": impact["brand"]["name"],
        "already_deleted": bool(impact["brand"].get("deleted")),
        "targets": impact["targets"],
        "derived_targets": impact["derived_targets"],
        "curated_targets": impact["curated_targets"],
        "listings": impact["listings"],
        # §T88: how many direct children this brand has, and how many were cut loose. The
        # first is the preview's number (the same read a dry run answers); the second is
        # what the write actually did, so the two can be compared and a second DELETE
        # honestly reports 0. Children are **detached, never deleted**.
        "children": impact.get("children", 0),
        "children_detached": 0,
        "targets_deleted": 0,
        "listings_deleted": 0,
        "listings_kept": impact["listings"],
        "delete_targets": bool(delete_targets),
        "delete_listings": bool(delete_listings),
    }
    # An already-tombstoned brand is not a 404: the numbers are still true, and a second
    # DELETE answering "0 targets, N listings, nothing removed" is a better answer than a
    # 404 that hides what the first call did.
    if impact["brand"].get("deleted"):
        return report
    if dry_run:
        report["dry_run"] = True
        report["deleted"] = False
        return report

    await asyncio.to_thread(database.soft_delete_brand, brand_id)
    # §T88: `soft_delete_brand()` detached every child in the same call. `impact["children"]`
    # was read BEFORE the tombstone and `count_brand_children(include_deleted=True)` reads 0
    # AFTER it, so the two together are the proof the detach happened — not a claim. The
    # number reported is the pre-write one, because that is how many rows changed.
    report["children_detached"] = impact.get("children", 0)
    if delete_targets:
        report["targets_deleted"] = await asyncio.to_thread(
            database.delete_brand_targets, brand_id
        )
    if delete_listings:
        report["listings_deleted"] = await asyncio.to_thread(
            database.delete_listings_by_brand, impact["brand"]["name"]
        )
        report["listings_kept"] = max(0, report["listings"] - report["listings_deleted"])
    report["deleted"] = True
    return report


@app.get("/api/listings")
async def api_listings(brand: Optional[str] = None, platform: Optional[str] = None, limit: int = 100, days: Optional[str] = "30", per_platform_limit: Optional[int] = None, offset: int = 0, q: Optional[str] = None, watchlist: Optional[str] = None, sort: Optional[str] = None):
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
    #
    # `q` is the free-text search (§T83): a case-insensitive substring over `title` and
    # `japanese_title`, applied inside the SAME WHERE as `brand`/`platform`/`days` (see
    # `database._search_clause()` for what is and is not searched, and why `LIKE` rather
    # than FTS5). An absent/blank `q` is no predicate at all, so clearing the box restores
    # the unsearched feed. `/api/listings/count` takes the same `q` and counts the same
    # rows, which is what makes the pager read `Page 1 of 1` for a narrow search.
    #
    # `watchlist=true` is §T82's saved-items filter. It is a **server** predicate, not a
    # client one, because the saved list is the server's and a saved item may be on any
    # page: filtering the loaded page could only ever match what happened to be in memory.
    # `/api/listings/count` takes the same parameter, so `Page X of N` is the pager of the
    # saved items (the §T28 rule), and clearing it serves the ordinary window again.
    #
    # `sort` is §T93's row order — `date-desc`, `price-asc`, `price-desc`, `listed-desc`,
    # `unseen-first`, or absent/`brand-roundrobin` for the default composition. It is a clause
    # of the SAME query as `brand` / `platform` / `q` / `watchlist`, applied over the whole
    # filtered window before `LIMIT`/`OFFSET` (see `database.get_recent_listings()`), so the
    # order is global instead of a re-sort of the page the client holds.
    #
    # **§T124 removed this route's last refusal.** §T93 answered `sort=unseen-first` with a 400
    # because the seen set was browser-local; §T96 moved it to `viewed_items` and §T124 joins
    # that table (`database._viewed_projection()`), so every key this route accepts is now an
    # order the server applies and there is no 400 left to return. The one key that is
    # deliberately **not** an order is `brand-roundrobin`: it is the §T23 page *composition*
    # (the default), recognised and answered as the default rather than folded into an
    # `ORDER BY`, which is why `sort=` absent and `sort=brand-roundrobin` are identical feeds.
    #
    # An unknown key is the default order, never a 500, and the value is only ever compared
    # against a fixed map (`database.normalise_feed_sort`), so it cannot reach the SQL.
    #
    # `/api/listings/count` takes **no** `sort` on purpose: the total is the number of rows the
    # filters match, which no order changes (§T93), so a second parameter there would be one
    # more place for the pager and the rows to disagree. §T124 did not change that — its join
    # is a `LEFT` one, so it cannot remove a row and the count needs no `viewed_items` clause.
    feed_sort = normalise_feed_sort(sort)
    return get_recent_listings(
        limit=max(1, min(int(limit), MAX_FEED_LIMIT)),
        brand=brand,
        platform=platform,
        days=_parse_days(days),
        per_platform_limit=per_platform_limit,
        exclude_platforms=DISABLED_PLATFORMS,
        offset=max(0, int(offset)),
        q=q,
        watchlist_only=_parse_flag(watchlist),
        sort=feed_sort,
    )


@app.get("/api/listings/count")
async def api_listings_count(brand: Optional[str] = None, platform: Optional[str] = None, days: Optional[str] = "30", q: Optional[str] = None, watchlist: Optional[str] = None):
    """How many rows the *same* filters could return: `page X of N`, loaded/available.

    `data` carries the age of the retained inventory as well (§T59) -- `oldest_first_seen_at`,
    `newest_first_seen_at`, `span_days` and `within_30_days`. It is filter-independent on
    purpose: it answers *"how much history exists at all"*, which is what tells the UI
    whether `Last 30 days` and `All time` can possibly differ. The counts above are
    unchanged in name and meaning, so every existing reader keeps working.

    `q` (§T83) makes those counts **search-scoped**: `total`, `by_platform` and `all_total`
    all describe the rows a search would serve, so a narrow search reads `Page 1 of 1`
    instead of `Page 1 of 12`. The `data` block is deliberately NOT search-scoped -- how
    much history exists does not depend on what is typed in the box.

    `watchlist` (§T82) makes the counts **saved-items-scoped**, the same way `q` makes them
    search-scoped: the pager of the saved filter reads `Page 1 of N` where N divides the
    saved rows the feed would serve (§T28's rule), not the 40,000-row window.
    """
    window = count_feed_window(
        brand=brand,
        platform=platform,
        days=_parse_days(days),
        exclude_platforms=DISABLED_PLATFORMS,
        q=q,
        watchlist_only=_parse_flag(watchlist),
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

# ---------------------------------------------------------------------------
# The watchlist (§T82) — server-side, keyed by `item_key`
# ---------------------------------------------------------------------------
# What these routes replace: `localStorage['fi_watchlist']`, an array of **row ids**
# (`be-12`) seeded with two placeholders (`lst-01`, `lst-03`) that no table ever held.
# The list died with the browser profile and could only match the page it was filtering,
# which is the "click the saved filter and back out" report. `item_key` is the identity
# that survives a rescan, so it is what the server stores and what the routes speak.

WATCHLIST_LOCAL_KEY = "fi_watchlist"


def _watchlist_payload(only_active: bool = True) -> Dict[str, Any]:
    """The saved items **joined to the listing row** each one names.

    The join is the point: a saved listing outside the loaded page comes back with its
    title, price and image, so the client never has to have the row in memory to show it.
    A saved item whose listing has aged out of retention is reported with `listing: null`
    rather than dropped — the user's save is still their save.
    """
    rows = database.get_watchlist_rows(only_active=only_active)
    items: List[Dict[str, Any]] = [
        {**row, "listing": database.get_listing(row["item_key"])} for row in rows
    ]
    return {
        "item_keys": [row["item_key"] for row in rows if row.get("is_active")],
        "items": items,
        "removal_rule": {
            "consecutive_misses": watchlist.removal_misses_threshold(),
            "note": (
                "A saved listing is reported removed only after this many consecutive "
                "re-checks could not see it; a single miss is never reported."
            ),
        },
        "rescan_hours": watchlist.rescan_hours(),
    }


@app.get("/api/watchlist")
async def api_get_watchlist():
    """Every saved item, with the listing row it names and the removal rule in force."""
    return _watchlist_payload()


@app.post("/api/watchlist/rescan")
async def api_watchlist_rescan(background: BackgroundTasks, max_checks: Optional[int] = None):
    """Run one watchlist pass now. The scheduled one is the daemon's; this is the manual one.

    Deliberately a **pass**, never a sweep: `max_checks` bounds it exactly as the daemon's
    does (`watchlist.max_checks_per_pass`), and nothing here touches `targets` or starts a
    scan. It runs in the background because up to 250 paced page loads is minutes, and the
    UI's button should not sit on one request for that long.
    """
    limit = watchlist.max_checks_per_pass(max_checks)
    background.add_task(_run_watchlist_pass_blocking, limit)
    return {
        "status": "started",
        "max_checks": limit,
        "rescan_hours": watchlist.rescan_hours(),
        "removal_rule": {"consecutive_misses": watchlist.removal_misses_threshold()},
    }


def _run_watchlist_pass_blocking(max_checks: int) -> Dict[str, Any]:
    """The pass, wrapped so a background task can never raise into the event loop."""
    async def _run() -> Dict[str, Any]:
        async with BrowserManager(headless=DEFAULT_HEADLESS) as context:
            if not context:
                print("[WATCHLIST] no browser context: pass skipped")
                return {"checked": 0, "error": "browser context unavailable"}
            return await watchlist.run_watchlist_pass(context, max_checks=max_checks)

    try:
        return asyncio.run(_run())
    except Exception as exc:
        print(f"[WARN] watchlist pass failed: {exc}")
        return {"error": str(exc)}


@app.get("/api/watchlist/migration")
async def api_watchlist_migration_info():
    """What a client needs to move the old localStorage ids over — **once**.

    §T22's versioned-cache precedent: the old key is read, migrated and **deleted**, so it
    cannot be re-posted by a stale tab. The contract is stated by the server (the key, the
    kind of id it holds, the kind the server stores) rather than hard-coded in the bundle.
    """
    return {
        "local_key": WATCHLIST_LOCAL_KEY,
        "id_kind": "row",
        "target_kind": "item_key",
        "migrate_once": True,
        "server_items": len(database.get_watchlist_item_keys(only_active=False)),
        "how": (
            "POST {ids: [...], mapped: {<id>: <item_key>}} to /api/watchlist/migrate; "
            "delete local_key when the answer says clear_local_key."
        ),
    }


@app.post("/api/watchlist/migrate")
async def api_migrate_watchlist(payload: Any = Body(None), body: Optional[Any] = None):
    """Migrate the browser's old row ids to server-side `item_key`s, once.

    `payload` is the FastAPI body; `body` exists only so a test can call this coroutine
    directly **and** honour the `isinstance(payload, dict) else body` sentinel that every
    body-taking route in `test_notifier_rules.py` already uses (`Body(...)` is a marker
    object when the route is called as a plain function, never the parsed body).

    `mapped` is the client's `{old id -> item_key}` translation, which only the client can
    build: the ids in `localStorage` were `be-<listings.id>` strings for rows that browser
    had loaded, and the mapping is "which item_key did that row turn out to be". The answer
    says **exactly which ids it could not map** instead of inventing a watch for them —
    `lst-01` / `lst-03` are the two placeholder ids the seed carried and no row ever had.

    `clear_local_key` is `True` only when **every** write succeeded: a failed migration must
    leave the old key alone so nothing is lost, which is why it is a field rather than
    something the client infers.
    """
    # `Body(None)`'s default is `None` and a plain-function call passes the dict as
    # `payload`; the `body` fallback covers a caller that used the test convention.
    payload = payload if isinstance(payload, dict) else body
    if not isinstance(payload, dict):
        return JSONResponse(status_code=400, content={"error": "Body must be an object."})
    ids = payload.get("ids") or []
    mapped = payload.get("mapped") or {}
    if not isinstance(ids, list) or not isinstance(mapped, dict):
        return JSONResponse(
            status_code=400,
            content={"error": "Expected {\"ids\": [...], \"mapped\": {id: item_key}}."},
        )
    migrated: List[str] = []
    already: List[str] = []
    unmapped: List[str] = []
    error = ""
    try:
        for raw_id in ids:
            old_id = str(raw_id)
            item_key = mapped.get(old_id)
            if not isinstance(item_key, str) or not item_key.strip():
                unmapped.append(old_id)
                continue
            if database.get_watchlist_row(item_key.strip()):
                already.append(item_key.strip())
                continue
            database.add_to_watchlist(item_key.strip())
            migrated.append(item_key.strip())
    except Exception as exc:
        # Never lose the browser's list because the server hiccuped: report it and leave
        # `clear_local_key` False, so the client keeps the key for the next load to retry.
        print(f"[WARN] watchlist migration failed: {exc}")
        error = str(exc)

    return {
        "migrated": len(migrated),
        "migrated_keys": migrated,
        "already": already,
        "unmapped": sorted(unmapped),
        "clear_local_key": not error,
        "error": error,
        "server_items": len(database.get_watchlist_item_keys(only_active=False)),
    }


# The `{item_key}` routes come **after** the three static paths above on purpose: Starlette
# matches in registration order, so `/api/watchlist/rescan` would otherwise be read as an
# item called "rescan". (A Mercari key contains a `:`, which is a legal path segment, so
# the shape `mercari:m123` is unambiguous.)
@app.post("/api/watchlist/{item_key}")
async def api_add_watchlist(item_key: str):
    """Save one item. Idempotent — saving twice is one row."""
    try:
        row = database.add_to_watchlist(item_key)
    except ValueError as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})
    return {"status": "saved", "item_key": row["item_key"], "watch": row}


@app.delete("/api/watchlist/{item_key}")
async def api_delete_watchlist(item_key: str):
    """Forget one saved item. A row that was never saved is a 404, not a silent success."""
    if not database.remove_from_watchlist(item_key):
        return JSONResponse(
            status_code=404, content={"error": f"{item_key} is not in the watchlist"}
        )
    return {"status": "removed", "item_key": item_key}


@app.post("/api/watchlist/{item_key}/toggle")
async def api_toggle_watchlist(item_key: str):
    """Save / unsave in one round trip — what the star button calls."""
    try:
        saved = database.toggle_watchlist(item_key)
    except ValueError as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})
    return {"status": "saved" if saved else "removed", "item_key": item_key, "saved": saved}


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
        # §T68: when the newest pull **finished**, globally and per platform, with the age
        # computed against a UTC clock on the server. `scan_runs` has recorded this all
        # along; the number the header showed before came from `Date.now()` in the browser
        # *and* parsed the stored naive-UTC text as local time, which is a plausible wrong
        # time rather than no time. `server_now` travels with it so the client advances the
        # clock from the server's reading, and `stale` is decided here (26 h) so two clients
        # cannot disagree about the same row.
        "last_pull": get_last_pull(),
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
    print("Starting FuruIndex Dashboard on http://localhost:8080...")
    uvicorn.run("app:app", host="0.0.0.0", port=8080, reload=True)
