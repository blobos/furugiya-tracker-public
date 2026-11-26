import os
import re
from pathlib import Path
from typing import Optional

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
DATA_DIR.mkdir(parents=True, exist_ok=True)

# Database file location
DB_PATH = DATA_DIR / "tracker.db"

# Persistent browser profile location (saves cookies across daily scans)
BROWSER_PROFILE_DIR = DATA_DIR / "browser_profile"
BROWSER_PROFILE_DIR.mkdir(parents=True, exist_ok=True)

# Scraper Settings
DEFAULT_HEADLESS = True
DEFAULT_PAGE_TIMEOUT_MS = 30000
MIN_REQUEST_DELAY_SEC = 1.5
MAX_REQUEST_DELAY_SEC = 3.0

# Pagination (TASKS.md section T3). A search page renders one batch of cards while
# advertising far more matches than that -- a brand search on shop.kind.co.jp
# advertises 672 matches but renders 16 cards per page, so before this existed the
# scraper could only ever see page 1. Walking every page of every target is not
# free (Kindal alone would be 42 page loads per target, ~3 minutes), so each target
# stops at MAX_PAGES_PER_TARGET and every stop is logged with its reason.
# A platform can override the cap with MAX_PAGES_<PLATFORM> (e.g.
# MAX_PAGES_KINDAL=42 for a one-off full-crawl probe without touching the default).
MAX_PAGES_PER_TARGET = int(os.getenv("MAX_PAGES_PER_TARGET", "5"))

# --- Per-platform depth (TASKS.md section T13.2) ---
# `MAX_PAGES_<PLATFORM>` is the documented override, but nothing was setting it, so
# every store walked 5 pages. That is enough for three of them and wrong for the two
# big ones: Rakuten's used-clothing search advertises ~45 cards per page (one live
# target: 841 hits ≈ 19 pages), so a 5-page cap read ~27% of one brand. The two
# marketplace budgets below are the defaults the `[PAGE]` walk now starts from; an
# env value still wins, and `MAX_PAGES_PER_TARGET` still covers every other store.
# Measured cost of the first deep Rakuten sweep is in TASKS.md §T13.2.
DEFAULT_MAX_PAGES_BY_PLATFORM = {
    "rakuten": 20,
    "mercari": 10,
}
# Hard ceiling on a single platform override, so a typo (`MAX_PAGES_RAKUTEN=2000`)
# cannot turn one target into an hours-long walk of a rate-limited site.
MAX_PAGES_CEILING = 60


def max_pages_for(platform: Optional[str]) -> int:
    """Page cap for `platform`: `MAX_PAGES_<PLATFORM>` > per-platform default > global."""
    if platform:
        env_key = "MAX_PAGES_" + re.sub(r"[^A-Za-z0-9]+", "_", platform).upper().strip("_")
        raw = os.getenv(env_key, "").strip()
        if raw.isdigit() and int(raw) > 0:
            return min(int(raw), MAX_PAGES_CEILING)
        default = DEFAULT_MAX_PAGES_BY_PLATFORM.get(platform.strip().lower())
        if default:
            return min(default, MAX_PAGES_CEILING)
    return max(1, MAX_PAGES_PER_TARGET)


# --- Per-target kept budget and padding stop (TASKS.md section T13.2) ---
# Pages alone are the wrong budget: a store that answers a thin brand with its whole
# catalogue would let one target eat a sweep. `MAX_KEPT_PER_TARGET` caps how many rows
# one target may contribute (0 = unlimited, the default while the gate below settles).
MAX_KEPT_PER_TARGET = max(0, int(os.getenv("MAX_KEPT_PER_TARGET", "0")))

# A keyword-padded store keeps real cards at the top and fills the tail with other
# brands; past the padding line the walk only pays for page loads that cannot yield
# rows. `paginate()` stops with `padding_tail` when a page keeps less than this share
# of the cards it rendered (and at least PADDING_TAIL_MIN_PAGES pages were read, so a
# single odd page is not mistaken for the end). 0.0 disables the stop.
PADDING_TAIL_RATIO = float(os.getenv("PADDING_TAIL_RATIO", "0.2"))
PADDING_TAIL_MIN_PAGES = int(os.getenv("PADDING_TAIL_MIN_PAGES", "2"))


# --- Incremental sweep: known-key stop (TASKS.md section T13.5) ---
# A repeat sweep used to re-read every page of every target and then let `upsert_listing`
# throw the repeats away. With the stores sorted newest-first, a page whose cards are all
# already stored means everything deeper is older still -- so the walk can stop there.
# `FULL_RESWEEP=1` re-reads every page (needed to pick up price drops and re-check sold
# items); the daemon sets the same thing on every `FULL_RESWEEP_EVERY_DAYS`-th sweep
# (`worker.should_full_resweep()` over the counted cadence in §T78 below), so an
# incremental sweep can never be the only sweep.
FULL_RESWEEP = os.getenv("FULL_RESWEEP", "").strip().lower() in ("1", "true", "yes")

# --- Bazzstore JSON fallback probe (TASKS.md section T5) ---
# `scrapers/bazzstore.py` keeps the Searchanise widget as its primary path and
# reads the feed the widget itself calls when the widget produces nothing. Proving
# that fallback works needs the widget *absent*, and waiting out its 45 s poll on
# every probe is wasteful, so this switch skips the widget path entirely.
# Diagnostic only: it must never be set in a deployment (the widget path is the
# verified one and stays primary).
BAZZSTORE_FORCE_JSON = os.getenv("BAZZSTORE_FORCE_JSON", "").strip().lower() in (
    "1",
    "true",
    "yes",
)

# --- Data retention (TASKS.md sections T13.7 and T15) ---
# `retention.run_retention_cleanup()` runs on API boot, at daemon start and after every
# daemon scan, and deletes rows first seen longer ago than this, so the value is also the
# hard ceiling on what a deep backfill (13.1/13.2) can ever keep. It used to be a
# hardcoded 30 days, which would have deleted 1,047 of the 15,913 stored rows at the next
# restart -- before the deep crawl that produces those rows had even started. 180 days
# matches the window the paged "all time" feed is expected to reach after 13.4. Lower it
# to reclaim disk; a value below 1 is clamped so a typo cannot empty the table.
LISTING_RETENTION_DAYS = max(1, int(os.getenv("LISTING_RETENTION_DAYS", "180")))

# `scan_runs` keeps one row per platform per sweep (the API inserts one, the worker one
# per platform), so it grows by a few rows a day forever and nothing ever reads a run
# older than the "last run" card in the UI. 90 days is ~3 months of scan history.
# Clamped like the listing window so a `0` cannot wipe the history the UI just showed.
SCAN_RUN_RETENTION_DAYS = max(1, int(os.getenv("SCAN_RUN_RETENTION_DAYS", "90")))

# `tools/triage.py` dumps the first 2 KB of every probed page plus a report JSON under
# `data/triage/`; it is diagnostic scratch space, not product data, and a triage sweep
# leaves ~20 directories behind (one per probed target). Dumps are gitignored, so nothing
# outside the volume ever needed them. 14 days is long enough to compare two probes.
TRIAGE_RETENTION_DAYS = max(1, int(os.getenv("TRIAGE_RETENTION_DAYS", "14")))

# `notifier_log` (§T18) gains one row per rule × channel per notified item, and the
# dedupe key lives in it, so it must be long enough that a re-scan of the same stock
# still dedupes. 90 days matches the scan-run history; `0` keeps every record forever
# (which also means dedupe never re-arms).
NOTIFIER_LOG_RETENTION_DAYS = max(0, int(os.getenv("NOTIFIER_LOG_RETENTION_DAYS", "90")))

# --- Notification delivery: batching and retry (TASKS.md section T36) ---
# Discord's webhook API accepts **up to 10 embeds per POST** and rate-limits by
# request, so one POST per scraped item (the pre-§T36 behaviour) bursts past the limit
# and loses a measurable share of messages: `notifier_log` recorded 25 of 106 live
# dispatches as `discord 429` and none were retried. Batching turns N items into
# ceil(N / 10) requests, which is the whole fix for the burst.
#
# The value is clamped to Discord's own ceiling (1..10) rather than trusted: an 11-embed
# POST is a guaranteed 400, and a 0 would mean "never send". `1` is the pre-§T36
# behaviour (one item per request) and stays available for debugging.
NOTIFIER_EMBEDS_PER_POST = max(
    1, min(10, int(os.getenv("NOTIFIER_EMBEDS_PER_POST", "10")))
)

# How many times one message is attempted before it is given up on. 3 means the first
# try plus two retries. A `Retry-After` that would sleep longer than
# `NOTIFIER_MAX_RETRY_WAIT_SEC` ends the attempts early instead of stalling a sweep.
NOTIFIER_MAX_ATTEMPTS = max(1, int(os.getenv("NOTIFIER_MAX_ATTEMPTS", "3")))

# The ceiling on an honoured `Retry-After`, in seconds. Discord asks for ~1-2 s at the
# webhook limit, but a hostile/buggy header must never park a sweep for an hour: past
# this cap the attempt is abandoned and the message is released for the next sweep.
NOTIFIER_MAX_RETRY_WAIT_SEC = max(0, int(os.getenv("NOTIFIER_MAX_RETRY_WAIT_SEC", "60")))

# A DELETE frees pages for reuse but never shrinks the file, and the DB runs in WAL mode
# (`journal_mode=WAL`) so the -wal file holds the latest writes. When a prune actually
# removed rows, `database.compact_database()` checkpoints the WAL and VACUUMs, which is
# the only way the file size tracks the row count. Set to 0 to skip it (a VACUUM takes a
# write lock for the duration, which matters on a very large DB).
RETENTION_VACUUM = os.getenv("RETENTION_VACUUM", "1").strip().lower() in ("1", "true", "yes")

# Mercari item-detail enrichment. The search-page cards only expose title, price
# and image, so by default we also open each (new) item page to read the true
# condition, size, seller, listed date and original price. Cap the per-target
# number of detail fetches so a large flood of new arrivals never hammers Mercari
# or triggers extra anti-bot pressure.
MERCARI_FETCH_DETAILS = os.getenv("MERCARI_FETCH_DETAILS", "1").strip().lower() in ("1", "true", "yes")
# Item-page enrichment is what actually fills condition/size/seller, and each call
# now costs a real page load plus a wait for the detail block to hydrate (~3-6s).
# There are 88 active Mercari targets, so 15/target would add ~1,300 page loads
# (roughly an hour) to every scan. 5 keeps the feed informative for a fraction of
# that; raise it via MERCARI_DETAIL_LIMIT if you want more depth.
MERCARI_DETAIL_LIMIT = int(os.getenv("MERCARI_DETAIL_LIMIT", "5"))

# --- Scan schedule: the daemon's cadence (TASKS.md §T78) ---
# The daemon used to sweep once a day at `DAILY_SCAN_HOUR:DAILY_SCAN_MINUTE` and say
# so (`Daily scheduler active`), which read as "automated pulls" while the feed
# honestly said "1d ago" -- measured 2026-11-11: every `scan_runs` sweep started at
# 09:00, one per day. The schedule is now an **interval**, measured from the last
# sweep that FINISHED (`scan_schedule.next_due_at`), so a restart neither skips a
# sweep nor postpones one and a missed one is caught up exactly once on boot.
#
# `SCAN_INTERVAL_HOURS` is the CHEAP sweep: the §T13.5 known-key stop makes it stop
# as soon as a page's cards are all stored, so six hours is affordable.
SCAN_INTERVAL_HOURS = max(0.25, float(os.getenv("SCAN_INTERVAL_HOURS", "6")))
# `FULL_RESWEEP_EVERY_DAYS` is the FULL sweep: every page of every target is re-read,
# which is the only thing that refreshes a price drop or a sold flag (§T13.5). It is
# a *cadence* in days and is converted to a count of sweeps
# (`scan_schedule.sweeps_per_full_resweep`) because that is what a 6-hour schedule can
# actually keep: 7 days at 6 h is every 28th sweep, not "once a day".
FULL_RESWEEP_EVERY_DAYS = max(1.0, float(os.getenv("FULL_RESWEEP_EVERY_DAYS", "7")))
# The two schedules are separately configurable, which is what the user asked for
# ("cheap scan time/frequency" and "full scan time/frequency"): an optional preferred
# hour (0-23, LOCAL time) for each. Unset/empty means "no preferred hour", i.e. the
# sweep runs the moment the interval expires. A preferred hour only nudges a due
# sweep forward to the next occurrence of that hour -- it can never pull a sweep
# earlier than its interval, so it cannot make a cheap sweep expensive.
def _optional_hour(raw: Optional[str]) -> Optional[int]:
    """`""` -> `None` (no preference); `"9"` -> `9`; anything else -> `None`.

    Clamped rather than raising: a bad hour in `.env` must not stop the daemon from
    booting, and "no preferred hour" is a working schedule.
    """
    text = (raw or "").strip()
    if not text:
        return None
    try:
        hour = int(text)
    except ValueError:
        return None
    return hour if 0 <= hour <= 23 else None


INCREMENTAL_PREFERRED_HOUR = _optional_hour(os.getenv("INCREMENTAL_PREFERRED_HOUR", ""))
FULL_PREFERRED_HOUR = _optional_hour(os.getenv("FULL_PREFERRED_HOUR", ""))
# Legacy fixed-hour knobs. Nothing schedules on them any more; they stay because
# `DAILY_SCAN_HOUR` is documented (§T38's environment reference, README) and a
# deployment may still set them. `daemon_loop()` logs one line when they are present
# so the change is visible rather than silent.
DAILY_SCAN_HOUR = 9
DAILY_SCAN_MINUTE = 0

# --- The watched items' own re-check (TASKS.md §T82) ---
# A saved listing is re-read **per item**: one page load of that listing's own URL, to
# learn whether its price moved and whether it is still listed. This is deliberately NOT
# a sweep -- it creates no target and no scan job, because a watch is a per-item fact and
# the watchlist can be large. The work is bounded in three ways, each its own number so a
# deployment can slow it down without touching the sweep's schedule (§T78 is untouched):
#
#   WATCHLIST_RESCAN_HOURS          how often the pass runs (the user asked for 2 days)
#   WATCHLIST_MAX_CHECKS_PER_PASS   at most this many items per pass (the rate limit)
#   WATCHLIST_REMOVAL_MISSES        consecutive misses before "removed" is believed
#
# The interval is measured from the END of the last finished pass (`watchlist.next_pass_due_at`),
# exactly the rule §T78 gave the sweep, so a restart neither skips a pass nor replays one.
WATCHLIST_RESCAN_HOURS = max(0.25, float(os.getenv("WATCHLIST_RESCAN_HOURS", "48")))
# 100 items is a few minutes of paced requests (politeness_delay_seconds() between each),
# and a 2-day interval gives that plenty of room. A bigger watchlist is covered over
# several passes rather than in one long burst -- the oldest `last_checked_at` goes first.
WATCHLIST_MAX_CHECKS_PER_PASS = max(1, int(os.getenv("WATCHLIST_MAX_CHECKS_PER_PASS", "100")))
# "Removal" needs a definition: a listing that vanishes from ONE page load has not
# necessarily been removed (a 404, a block, a layout change). Two consecutive misses is the
# default; 1 means "notify on the first miss", which config.py lets a deployment choose but
# never defaults to, because a single miss is not evidence (TASKS.md §T82 acceptance (e)).
WATCHLIST_REMOVAL_MISSES = max(1, int(os.getenv("WATCHLIST_REMOVAL_MISSES", "2")))

# Notifications (Leave empty or set via environment variable)
DISCORD_WEBHOOK_URL = os.getenv("DISCORD_WEBHOOK_URL", "")
TELEGRAM_BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN", "")
TELEGRAM_CHAT_ID = os.getenv("TELEGRAM_CHAT_ID", "")
NTFY_TOPIC = os.getenv("NTFY_TOPIC", "") # e.g. "my_designer_finds" (https://ntfy.sh/my_designer_finds)

# Taxonomy Constants
RAKUTEN_USED_CATEGORY_ID = "551177"  # Used brand apparel
MERCARI_BASE_URL = "https://jp.mercari.com/search"
RAKUTEN_BASE_URL = "https://search.rakuten.co.jp/search/mall"

# --- Anti-bot / CAPTCHA handling (PLAN.md section 9) ---
# Opt-in: allow the worker to block on an interactive anti-bot challenge and hand
# it off to a human (headed browser, or challenge-URL + /api/scan/ack). Off by
# default so the unattended daemon never silently hangs on a challenge.
ALLOW_INTERACTIVE_CAPTCHA = os.getenv("ALLOW_INTERACTIVE_CAPTCHA", "").strip().lower() in ("1", "true", "yes")
# Seconds to wait for a human to finish a CAPTCHA before giving up and treating
# the target as blocked.
CAPTCHA_WAIT_TIMEOUT_SEC = int(os.getenv("CAPTCHA_WAIT_TIMEOUT_SEC", "600"))
# Optional proxy for the Playwright browser context: http(s):// or socks5:// URLs.
# Empty string means direct connection (current behaviour).
#
# Accepted but NOT wired to any browser context since §T45: `BrowserManager` no
# longer falls back to this value, so setting it routes nothing. It was a global
# egress switch -- one sweep opens one context (`worker.run_scan()`), so a proxy
# set here applied to all seven platforms, including the six that need direct
# egress. The knob stays (the 25-key contract in docs/release/environment.md) and
# a caller can still pass `BrowserManager(proxy_url=...)`; per-platform egress
# needs a *second* context with its own cookie profile, which is §T1's work.
PROXY_URL = os.getenv("PROXY_URL", "").strip()

# --- In-UI CAPTCHA solve surface (Xvfb + x11vnc + noVNC) ---
# URL the *browser* opens to reach the virtual display. The frontend embeds it in
# an iframe, so repoint it for forwarded / remote setups (see python_app/vnc.sh).
VNC_URL = os.getenv("VNC_URL", "http://localhost:6080/vnc.html?autoconnect=1&resize=scale")

# X display the headed solve-browser is launched on:
#   ":99" -> the Xvfb virtual display started by python_app/vnc.sh (default)
#   ":1"  -> this machine's real desktop session (no VNC needed)
CAPTCHA_DISPLAY = os.getenv("CAPTCHA_DISPLAY", ":99")

# Cross-process bridge for the pending human-in-the-loop challenge. A challenge can
# be raised by a scan running in *any* process (the uvicorn API process for
# UI-triggered scans, or a separate `worker.py` CLI / daemon run), so the pending
# state and any "user gave up" marker are stored as small JSON files here instead of
# only in module globals. That is what lets the UI see + solve a challenge raised by
# a terminal scan.
CAPTCHA_STATE_DIR = DATA_DIR / "captcha_state"
CAPTCHA_STATE_DIR.mkdir(parents=True, exist_ok=True)

# Platforms whose scans are switched off. 2ndstreet and ragtag sit behind the same
# Akamai edge that answers this host with HTTP 403 (TASKS.md §T1): a sweep of either
# one still costs a browser launch, a WAF-block counter tick and rate-limit sleeps,
# yet can store zero rows. The skip lives here rather than as `is_active = 0` in the DB
# because bookmark re-seeding writes target rows and this list shows up in git review;
# drop an entry once the T1 egress work makes the platform reachable again.
# Set DISABLED_PLATFORMS="" to scan everything for a one-off probe (e.g. checking
# whether the block has lifted).
DISABLED_PLATFORMS = {
    name.strip().lower()
    for name in os.getenv("DISABLED_PLATFORMS", "2ndstreet,ragtag").split(",")
    if name.strip()
}


def is_platform_disabled(platform: Optional[str]) -> bool:
    """True when `platform` is parked in DISABLED_PLATFORMS and must not be scanned."""
    return (platform or "").strip().lower() in DISABLED_PLATFORMS


# --- Consignment target generation (TASKS.md section T2) ---
# `bookmarks.html` used to carry five hand-curated brand searches per consignment
# store, so a store could only ever surface those five brands. The brand catalog
# now generates one search target per active brand per store: 50 brands x 4
# scannable stores = 200 targets (up from 20).
#
# That is not free: a full sweep was measured at 74-80 min for 249 targets
# (~19 s/target), and the consignment additions would push it past two hours.
# The cap below keeps a sweep bounded by scanning at most N consignment targets
# per store, oldest `last_scanned_at` first, so every brand still gets covered --
# just spread over several sweeps (25/store = all 50 brands every 2 sweeps).
# Mercari and Rakuten are never capped. Set 0 to scan every target every sweep.
MAX_CONSIGNMENT_TARGETS_PER_PLATFORM = int(os.getenv("MAX_CONSIGNMENT_TARGETS_PER_PLATFORM", "25"))

# The platforms the cap applies to. Kept explicit (like DISABLED_PLATFORMS) so a
# future store cannot be silently budgeted, and so the rotation is reviewable.
BUDGETED_PLATFORMS = {"trefac", "vector_park", "bazzstore", "kindal"}

# --- Per-platform time slice inside one sweep (TASKS.md section T30) ---
# `interleave_platforms()` made the sweep's *order* fair (§T29): every platform gets
# one turn before any platform gets a second. That is not the same as fair *time* --
# measured ~19 s per target, Rakuten's 141 targets are ~45 min of a sweep whose whole
# clock is ~2 hours, so one slow store can still starve the stores queued behind it.
# This caps the wall clock one platform may spend in a single sweep: once the slice is
# gone the sweep stops *starting* new targets for that platform, says so in the run's
# `error_log`, and the next sweep resumes it from the oldest-scanned target
# (`select_targets_for_scan()`), so a cut target is deferred, never dropped.
#
# 1800 s = 30 min: Rakuten is the platform that gets cut; a normal Mercari pass
# (~88 targets, ~28 min) still fits inside one slice. 0 disables the slice.
MAX_SECONDS_PER_PLATFORM = max(0, int(os.getenv("MAX_SECONDS_PER_PLATFORM", "1800")))

